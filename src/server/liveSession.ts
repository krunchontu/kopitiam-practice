import { GoogleGenAI, Modality, Type, type LiveServerMessage, type Session } from '@google/genai';
import { buildUncleSystemPrompt, UNCLE_TOOL_DECLARATIONS } from '../shared/menu.js';
import type { ServerMessage } from '../shared/protocol.js';
import { mergeTranscriptChunk, OrderSessionValidator } from '../shared/validator.js';

const DEFAULT_MODEL_CANDIDATES = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-live-2.5-flash-preview',
];

function getModelCandidates(): string[] {
  const configured = process.env.GEMINI_LIVE_MODEL?.trim();
  if (configured) {
    return [configured, ...DEFAULT_MODEL_CANDIDATES.filter((m) => m !== configured)];
  }
  return DEFAULT_MODEL_CANDIDATES;
}

export interface LiveSessionBridgeOptions {
  apiKey: string;
  sessionId: string;
  mode: 'voice' | 'text';
  sendToClient: (msg: ServerMessage) => void;
}

/**
 * Manages one isolated Gemini Live API session for a single Kopitiam Practice attempt.
 * Invalidating/closing this bridge guarantees delayed callbacks never leak to newer sessions.
 */
export class LiveSessionBridge {
  public readonly sessionId: string;
  private readonly mode: 'voice' | 'text';
  private readonly apiKey: string;
  private readonly sendToClient: (msg: ServerMessage) => void;
  private readonly validator: OrderSessionValidator;

  private session: Session | null = null;
  private closed = false;
  private connectedModel = '';
  private greetingSent = false;

  private uncleTurnId = 1;
  private currentUncleText = '';
  private sawOutputTranscriptionThisTurn = false;
  private pendingToolCalls = 0;
  private awaitingPostToolReply = false;
  private cancelledToolCallIds = new Set<string>();

  constructor(options: LiveSessionBridgeOptions) {
    this.sessionId = options.sessionId;
    this.mode = options.mode;
    this.apiKey = options.apiKey;
    this.sendToClient = options.sendToClient;
    this.validator = new OrderSessionValidator(options.sessionId);
  }

  public async connect(): Promise<void> {
    const candidates = getModelCandidates();
    let lastError: unknown = null;

    for (const model of candidates) {
      if (this.closed) return;
      try {
        await this.connectWithModel(model);
        this.connectedModel = model;
        console.log(`[session ${this.sessionId}] Connected to Gemini Live model: ${model}`);
        this.onSetupComplete(model);
        return;
      } catch (err) {
        lastError = err;
        console.warn(
          `[session ${this.sessionId}] Model "${model}" failed during setup:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    if (!this.closed) {
      const msg =
        lastError instanceof Error
          ? lastError.message
          : 'Unable to connect to any Gemini Live model.';
      this.emit({ type: 'error', sessionId: this.sessionId, message: msg });
      this.close('connect_failed');
    }
  }

  private connectWithModel(model: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let setupDone = false;
      let sessionReady = false;
      let setupTimer: NodeJS.Timeout | null = null;

      const tryResolve = () => {
        if (!settled && setupDone && sessionReady) {
          settled = true;
          if (setupTimer) clearTimeout(setupTimer);
          resolve();
        }
      };

      const ai = new GoogleGenAI({
        apiKey: this.apiKey,
        httpOptions: { apiVersion: 'v1beta' },
      });

      const tools = [
        {
          functionDeclarations: UNCLE_TOOL_DECLARATIONS.map((decl) => ({
            name: decl.name,
            description: decl.description,
            parameters: {
              type: Type.OBJECT,
              properties: {
                order: {
                  type: Type.STRING,
                  description: decl.parameters.properties.order.description,
                },
              },
              required: ['order'],
            },
          })),
        },
      ];

      setupTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            this.session?.close();
          } catch {
            // ignore
          }
          reject(new Error(`Timed out waiting for setupComplete from model ${model}`));
        }
      }, 10000);

      ai.live
        .connect({
          model,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction: buildUncleSystemPrompt(),
            tools,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: 'Charon',
                },
              },
            },
          },
          callbacks: {
            onopen: () => {
              // Wait for setupComplete before resolving so model errors surface cleanly.
            },
            onmessage: (message: LiveServerMessage) => {
              if (this.closed || !this.validator.isActive()) return;

              if (message.setupComplete && !setupDone) {
                setupDone = true;
                tryResolve();
                return;
              }

              this.handleLiveMessage(message);
            },
            onerror: (err) => {
              const errMsg = err?.message || 'Gemini Live WebSocket error';
              if (!settled) {
                settled = true;
                if (setupTimer) clearTimeout(setupTimer);
                reject(new Error(errMsg));
                return;
              }
              if (!this.closed) {
                console.error(`[session ${this.sessionId}] Live error:`, errMsg);
                this.emit({ type: 'error', sessionId: this.sessionId, message: errMsg });
              }
            },
            onclose: (event) => {
              const reason = event?.reason || `code ${event?.code ?? 'unknown'}`;
              if (!settled) {
                settled = true;
                if (setupTimer) clearTimeout(setupTimer);
                reject(new Error(`Closed before setupComplete (${reason})`));
                return;
              }
              if (!this.closed) {
                console.log(`[session ${this.sessionId}] Live session closed: ${reason}`);
                this.close(reason);
              }
            },
          },
        })
        .then((session) => {
          if (this.closed) {
            try {
              session.close();
            } catch {
              // ignore
            }
            if (!settled) {
              settled = true;
              if (setupTimer) clearTimeout(setupTimer);
              resolve();
            }
            return;
          }
          this.session = session;
          sessionReady = true;
          tryResolve();
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            if (setupTimer) clearTimeout(setupTimer);
            reject(err);
          }
        });
    });
  }

  private onSetupComplete(model: string): void {
    if (this.closed) return;
    this.emit({ type: 'session_ready', sessionId: this.sessionId, model });

    // Clarification #3: Uncle speaks first via a hidden client-side start message
    // that NEVER counts as a learner turn or appears in learner transcript.
    if (!this.greetingSent && this.session) {
      this.greetingSent = true;
      try {
        this.session.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: 'A customer just walked up to your stall. Greet them now with your opening line.',
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } catch (err) {
        console.error(`[session ${this.sessionId}] Failed to send opening greeting trigger:`, err);
      }
    }
  }

  public sendAudioChunk(base64Pcm16: string, mimeType = 'audio/pcm;rate=16000'): void {
    if (this.closed || !this.session || this.mode !== 'voice') return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: base64Pcm16,
          mimeType,
        },
      });
    } catch (err) {
      console.error(`[session ${this.sessionId}] sendRealtimeInput failed:`, err);
    }
  }

  public sendTypedLearnerMessage(text: string): void {
    if (this.closed || !this.session) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    // Typed text counts as the exact learner transcript for this turn.
    const turn = this.validator.recordTypedLearnerTurn(trimmed);
    this.emit({
      type: 'transcript',
      sessionId: this.sessionId,
      speaker: 'you',
      text: turn.text,
      turnId: turn.id,
      final: true,
    });

    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [{ text: trimmed }],
          },
        ],
        turnComplete: true,
      });
    } catch (err) {
      console.error(`[session ${this.sessionId}] sendClientContent failed:`, err);
      this.emit({
        type: 'error',
        sessionId: this.sessionId,
        message: 'Failed to send typed input to Gemini Live.',
      });
    }
  }

  public close(reason = 'client_closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.validator.invalidate();

    const sess = this.session;
    this.session = null;
    if (sess) {
      try {
        sess.close();
      } catch {
        // ignore close errors
      }
    }

    this.emit({ type: 'session_closed', sessionId: this.sessionId, reason });
  }

  private handleLiveMessage(message: LiveServerMessage): void {
    if (this.closed || !this.validator.isActive()) return;

    // 1. Handle cancelled tool calls
    if (message.toolCallCancellation?.ids) {
      for (const id of message.toolCallCancellation.ids) {
        this.cancelledToolCallIds.add(id);
      }
    }

    // 2. Handle serverContent (audio, transcriptions, interruption, turnComplete)
    const content = message.serverContent;
    if (content) {
      if (content.interrupted) {
        this.emit({ type: 'interrupted', sessionId: this.sessionId });
      }

      // Learner voice input transcription (only in voice mode)
      if (content.inputTranscription && this.mode === 'voice') {
        const chunkText = content.inputTranscription.text ?? '';
        const finished = Boolean(content.inputTranscription.finished);
        if (chunkText || finished) {
          const turn = this.validator.appendVoiceTranscriptChunk(chunkText, finished);
          if (turn && turn.text.trim()) {
            this.emit({
              type: 'transcript',
              sessionId: this.sessionId,
              speaker: 'you',
              text: turn.text.trim(),
              turnId: turn.id,
              final: turn.finished,
            });
          }
        }
      }

      // Uncle's audio & optional non-thought text parts
      if (content.modelTurn?.parts) {
        for (const part of content.modelTurn.parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
            this.emit({
              type: 'audio_out',
              sessionId: this.sessionId,
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType,
            });
          } else if (
            part.text &&
            !this.sawOutputTranscriptionThisTurn &&
            !(part as { thought?: boolean }).thought
          ) {
            // Fallback only if outputTranscription wasn't emitted for this turn
            this.currentUncleText = mergeTranscriptChunk(this.currentUncleText, part.text);
            this.emit({
              type: 'transcript',
              sessionId: this.sessionId,
              speaker: 'uncle',
              text: this.currentUncleText.trim(),
              turnId: this.uncleTurnId,
              final: false,
            });
          }
        }
      }

      // Uncle's audio output transcription (preferred source of Uncle transcript)
      if (content.outputTranscription) {
        const chunkText = content.outputTranscription.text ?? '';
        const finished = Boolean(content.outputTranscription.finished);
        if (chunkText) {
          if (!this.sawOutputTranscriptionThisTurn) {
            this.sawOutputTranscriptionThisTurn = true;
            this.currentUncleText = '';
          }
          this.currentUncleText = mergeTranscriptChunk(this.currentUncleText, chunkText);
          this.emit({
            type: 'transcript',
            sessionId: this.sessionId,
            speaker: 'uncle',
            text: this.currentUncleText.trim(),
            turnId: this.uncleTurnId,
            final: finished,
          });
        } else if (finished && this.currentUncleText.trim()) {
          this.emit({
            type: 'transcript',
            sessionId: this.sessionId,
            speaker: 'uncle',
            text: this.currentUncleText.trim(),
            turnId: this.uncleTurnId,
            final: true,
          });
        }
      }

      // End of Uncle's turn
      if (content.turnComplete) {
        const hasSpokenText = this.currentUncleText.trim().length > 0;

        // Gemini 3.8 Live emits an empty turnComplete immediately after a toolCall
        // before generating Uncle's spoken reply to the toolResponse. Do not emit
        // turn_complete until Uncle's spoken reply arrives.
        if (!hasSpokenText && (this.pendingToolCalls > 0 || this.awaitingPostToolReply)) {
          return;
        }

        if (hasSpokenText) {
          this.emit({
            type: 'transcript',
            sessionId: this.sessionId,
            speaker: 'uncle',
            text: this.currentUncleText.trim(),
            turnId: this.uncleTurnId,
            final: true,
          });
        }
        const completedTurnId = this.uncleTurnId;
        this.uncleTurnId += 1;
        this.currentUncleText = '';
        this.sawOutputTranscriptionThisTurn = false;
        this.awaitingPostToolReply = false;

        if (this.pendingToolCalls === 0) {
          this.validator.onModelTurnComplete();
        }

        this.emit({
          type: 'turn_complete',
          sessionId: this.sessionId,
          turnId: completedTurnId,
        });
      }
    }

    // 3. Handle Gemini Live function calls (set_teaching_target, confirm_order)
    if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
      for (const fc of message.toolCall.functionCalls) {
        void this.handleFunctionCall(fc.id ?? '', fc.name ?? '', fc.args ?? {});
      }
    }
  }

  private async handleFunctionCall(
    callId: string,
    name: string,
    args: Record<string, unknown>
  ): Promise<void> {
    if (this.closed || !this.validator.isActive()) return;
    this.pendingToolCalls += 1;

    try {
      const requestedOrder = typeof args.order === 'string' ? args.order : '';

      if (name === 'set_teaching_target') {
        if (!this.currentUncleText.trim()) {
          this.awaitingPostToolReply = true;
        }
        const result = this.validator.handleSetTeachingTarget(args.order);
        if (this.closed || !this.validator.isActive() || (callId && this.cancelledToolCallIds.has(callId))) {
          return;
        }

        this.sendToolResponseSafe(callId, name, {
          accepted: result.accepted,
          ...(result.order ? { order: result.order } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
        });

        this.emit({
          type: 'tool_event',
          sessionId: this.sessionId,
          event: {
            tool: 'set_teaching_target',
            requestedOrder,
            accepted: result.accepted,
            order: result.order,
            reason: result.reason,
          },
        });

        if (result.accepted && result.order) {
          this.emit({
            type: 'teaching_target',
            sessionId: this.sessionId,
            order: result.order,
          });
        }
        return;
      }

      if (name === 'confirm_order') {
        // Expect Uncle to speak after receiving the confirm_order toolResponse.
        this.awaitingPostToolReply = true;
        const result = await this.validator.handleConfirmOrder(args.order);
        if (this.closed || !this.validator.isActive() || (callId && this.cancelledToolCallIds.has(callId))) {
          return;
        }

        this.sendToolResponseSafe(callId, name, {
          accepted: result.accepted,
          ...(result.order ? { order: result.order } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
        });

        this.emit({
          type: 'tool_event',
          sessionId: this.sessionId,
          event: {
            tool: 'confirm_order',
            requestedOrder,
            accepted: result.accepted,
            order: result.order,
            reason: result.reason,
          },
        });

        if (result.accepted && result.order && result.description) {
          this.emit({
            type: 'order_confirmed',
            sessionId: this.sessionId,
            order: {
              canonical: result.order,
              description: result.description,
            },
          });
        }
        return;
      }

      // Unknown tool safety response
      this.sendToolResponseSafe(callId, name, {
        accepted: false,
        reason: `Unknown tool "${name}".`,
      });
    } finally {
      this.pendingToolCalls = Math.max(0, this.pendingToolCalls - 1);
    }
  }

  private sendToolResponseSafe(
    id: string,
    name: string,
    response: Record<string, unknown>
  ): void {
    if (this.closed || !this.session) return;
    try {
      this.session.sendToolResponse({
        functionResponses: [
          {
            id,
            name,
            response,
          },
        ],
      });
    } catch (err) {
      console.error(`[session ${this.sessionId}] sendToolResponse failed:`, err);
    }
  }

  private emit(msg: ServerMessage): void {
    if (this.closed && msg.type !== 'session_closed') return;
    this.sendToClient(msg);
  }

  public getConnectedModel(): string {
    return this.connectedModel;
  }
}
