import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClientMessage,
  ConfirmedOrderPayload,
  ServerMessage,
  SessionStatus,
} from '../shared/protocol.js';
import { AudioManager } from './audio/audioManager.js';
import { Backdrop } from './components/Backdrop.js';
import { OrderCard } from './components/OrderCard.js';
import { TestModePanel, type TestResultRow } from './components/TestModePanel.js';
import { TranscriptPanel, type TranscriptEntry } from './components/TranscriptPanel.js';

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function getWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/live`;
}

export function App() {
  const isTestMode = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('test') === '1';
  }, []);

  const [status, setStatus] = useState<SessionStatus>('disconnected');
  const [sessionMode, setSessionMode] = useState<'voice' | 'text'>('voice');
  const [uncleSpeaking, setUncleSpeaking] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrderPayload | null>(null);
  const [teachingTarget, setTeachingTarget] = useState<string | null>(null);
  const [connectedModel, setConnectedModel] = useState<string | null>(null);

  // Preserved across session restarts (Section 11).
  const [testResults, setTestResults] = useState<TestResultRow[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const audioRef = useRef<AudioManager | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const activeTestRowIdRef = useRef<number | null>(null);
  const nextTestRowIdRef = useRef<number>(1);

  const sendWs = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const teardownConnection = useCallback(async () => {
    const prevSessionId = activeSessionIdRef.current;
    activeSessionIdRef.current = null;
    activeTestRowIdRef.current = null;

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN && prevSessionId) {
          ws.send(JSON.stringify({ type: 'stop_session', sessionId: prevSessionId } satisfies ClientMessage));
        }
      } catch {
        // ignore send errors during teardown
      }
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }

    if (audioRef.current) {
      await audioRef.current.stopAll();
      audioRef.current = null;
    }

    setUncleSpeaking(false);
    setStatus('disconnected');
  }, []);

  useEffect(() => {
    return () => {
      void teardownConnection();
    };
  }, [teardownConnection]);

  const upsertTranscript = useCallback(
    (speaker: 'you' | 'uncle', turnId: number, text: string) => {
      const entryId = `${speaker}-${turnId}`;
      setTranscripts((prev) => {
        const idx = prev.findIndex((item) => item.id === entryId);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = { ...next[idx], text };
          return next;
        }
        return [...prev, { id: entryId, speaker, text }];
      });
    },
    []
  );

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      // Strictly ignore delayed events belonging to any invalidated/previous session.
      if (msg.sessionId && msg.sessionId !== activeSessionIdRef.current) {
        return;
      }

      switch (msg.type) {
        case 'session_ready': {
          setStatus('active');
          setConnectedModel(msg.model);
          setErrorMessage(null);
          return;
        }

        case 'audio_out': {
          audioRef.current?.enqueuePcmAudio(msg.data, msg.mimeType);
          return;
        }

        case 'interrupted': {
          audioRef.current?.stopPlayback();
          return;
        }

        case 'transcript': {
          upsertTranscript(msg.speaker, msg.turnId, msg.text);

          // In ?test=1 mode, capture Uncle's reply into the active test result row.
          if (msg.speaker === 'uncle' && activeTestRowIdRef.current !== null) {
            const rowId = activeTestRowIdRef.current;
            setTestResults((prev) =>
              prev.map((row) => (row.id === rowId ? { ...row, uncleReply: msg.text } : row))
            );
          }
          return;
        }

        case 'teaching_target': {
          setTeachingTarget(msg.order);
          return;
        }

        case 'order_confirmed': {
          setConfirmedOrder(msg.order);
          if (activeTestRowIdRef.current !== null) {
            const rowId = activeTestRowIdRef.current;
            const orderText = `${msg.order.canonical} = ${msg.order.description}`;
            setTestResults((prev) =>
              prev.map((row) =>
                row.id === rowId ? { ...row, cardShown: true, orderOnCard: orderText } : row
              )
            );
          }
          return;
        }

        case 'tool_event': {
          if (!msg.event.accepted) {
            console.warn(
              `[Kopitiam Validation Rejected] ${msg.event.tool}("${msg.event.requestedOrder}"): ${msg.event.reason}`
            );
          } else {
            console.log(
              `[Kopitiam Tool Accepted] ${msg.event.tool} -> ${msg.event.order ?? msg.event.requestedOrder}`
            );
          }
          return;
        }

        case 'error': {
          console.error('[Kopitiam Live Error]', msg.message);
          setErrorMessage(msg.message);
          return;
        }

        case 'session_closed': {
          if (msg.sessionId === activeSessionIdRef.current) {
            void teardownConnection();
          }
          return;
        }

        case 'turn_complete': {
          return;
        }
      }
    },
    [teardownConnection, upsertTranscript]
  );

  const startSession = useCallback(
    async (mode: 'voice' | 'text') => {
      await teardownConnection();
      setErrorMessage(null);
      setStatus('connecting');
      setSessionMode(mode);

      const sessionId = createSessionId();
      activeSessionIdRef.current = sessionId;

      const audio = new AudioManager({
        onMicChunk: (base64Pcm16) => {
          if (activeSessionIdRef.current !== sessionId) return;
          sendWs({
            type: 'audio_chunk',
            sessionId,
            data: base64Pcm16,
            mimeType: 'audio/pcm;rate=16000',
          });
        },
        onSpeakingStateChange: (speaking) => {
          if (activeSessionIdRef.current !== sessionId) return;
          setUncleSpeaking(speaking);
        },
      });
      audioRef.current = audio;

      if (mode === 'voice') {
        audio.setMicDisabledExternally(false);
        try {
          await audio.startMicrophone();
        } catch (err) {
          const message =
            err instanceof Error
              ? `Microphone permission error: ${err.message}`
              : 'Microphone access was denied.';
          setErrorMessage(message);
          await teardownConnection();
          return;
        }
      } else {
        // Typed test mode: disable microphone transmission completely.
        audio.setMicDisabledExternally(true);
        try {
          await audio.startPlaybackContext();
        } catch {
          // Audio playback is optional in automated headless test mode.
        }
      }

      // Guard in case Restart was clicked while awaiting mic permission.
      if (activeSessionIdRef.current !== sessionId) {
        await audio.stopAll();
        return;
      }

      const ws = new WebSocket(getWebSocketUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (activeSessionIdRef.current !== sessionId) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'start_session',
            sessionId,
            mode,
          } satisfies ClientMessage)
        );
      };

      ws.onmessage = (event) => {
        if (activeSessionIdRef.current !== sessionId) return;
        try {
          const parsed = JSON.parse(String(event.data)) as ServerMessage;
          handleServerMessage(parsed);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        if (activeSessionIdRef.current !== sessionId) return;
        setErrorMessage('Connection to server lost. Please press Restart and try again.');
      };

      ws.onclose = () => {
        if (activeSessionIdRef.current !== sessionId) return;
        void teardownConnection();
      };
    },
    [handleServerMessage, sendWs, teardownConnection]
  );

  const handleTalkToggle = useCallback(() => {
    if (status === 'disconnected') {
      void startSession('voice');
    } else {
      void teardownConnection();
    }
  }, [startSession, status, teardownConnection]);

  const handleRestart = useCallback(() => {
    // Synchronously clear all UI state immediately (< 50ms, well within 2s requirement).
    setTranscripts([]);
    setConfirmedOrder(null);
    setTeachingTarget(null);
    setErrorMessage(null);
    setConnectedModel(null);
    void teardownConnection();
  }, [teardownConnection]);

  const handleSendTypedInput = useCallback(
    (text: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId || status !== 'active') return;

      // Ensure microphone stays disabled whenever testing typed input.
      audioRef.current?.setMicDisabledExternally(true);
      audioRef.current?.stopPlayback();

      const rowId = nextTestRowIdRef.current++;
      activeTestRowIdRef.current = rowId;
      setTestResults((prev) => [
        ...prev,
        {
          id: rowId,
          input: text,
          uncleReply: '',
          cardShown: false,
          orderOnCard: '',
        },
      ]);

      sendWs({
        type: 'text_input',
        sessionId,
        text,
      });
    },
    [sendWs, status]
  );

  const uiPhase: 'ready' | 'connecting' | 'listening' | 'speaking' | 'confirmed' | 'test' =
    status === 'connecting'
      ? 'connecting'
      : status === 'active'
        ? sessionMode === 'text'
          ? 'test'
          : uncleSpeaking
            ? 'speaking'
            : 'listening'
        : confirmedOrder
          ? 'confirmed'
          : 'ready';

  const statusLabel =
    uiPhase === 'connecting'
      ? 'Connecting to Uncle...'
      : uiPhase === 'speaking'
        ? 'Uncle is speaking (mic paused)'
        : uiPhase === 'listening'
          ? 'Listening to you...'
          : uiPhase === 'test'
            ? 'Typed test mode — ready'
            : uiPhase === 'confirmed'
              ? 'Order confirmed'
              : 'Ready to order';

  return (
    <div className="app-shell">
      <Backdrop />

      <main className="main-content">
        <section className="controls-bar" aria-label="Session controls">
          <div className="controls-buttons">
            <button
              type="button"
              className={`btn btn-talk ${status === 'active' ? 'btn-talk-active' : ''}`}
              onClick={handleTalkToggle}
              disabled={status === 'connecting'}
              data-testid="talk-btn"
            >
              {status === 'connecting'
                ? 'Connecting...'
                : status === 'active'
                  ? 'Stop Talking'
                  : 'Talk to Uncle'}
            </button>

            <button
              type="button"
              className="btn btn-restart"
              onClick={handleRestart}
              data-testid="restart-btn"
            >
              Restart
            </button>
          </div>

          <div
            className={`status-pill status-${status} phase-${uiPhase}`}
            data-testid="session-status"
          >
            {uiPhase === 'listening' ? (
              <span className="mic-indicator" aria-hidden="true">
                <span className="mic-ring" />
                <span className="mic-core" />
              </span>
            ) : uiPhase === 'speaking' ? (
              <span className="voice-bars" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
            ) : (
              <span className="status-dot" />
            )}
            <span>{statusLabel}</span>
            {isTestMode && connectedModel && status === 'active' && (
              <span className="status-model">({connectedModel})</span>
            )}
          </div>
        </section>

        {errorMessage && (
          <div className="error-banner" role="alert" data-testid="error-banner">
            {errorMessage}
          </div>
        )}

        <OrderCard order={confirmedOrder} />

        <TranscriptPanel entries={transcripts} />

        {isTestMode && (
          <TestModePanel
            status={status}
            teachingTarget={teachingTarget}
            results={testResults}
            onConnectTextSession={() => void startSession('text')}
            onSendTypedInput={handleSendTypedInput}
            onClearResults={() => setTestResults([])}
          />
        )}
      </main>
    </div>
  );
}
