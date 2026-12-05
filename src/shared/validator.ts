import { describeOrder, parseOrder, type CanonicalOrder } from './parser.js';

export interface ToolValidationResponse {
  accepted: boolean;
  order?: string;
  reason?: string;
  description?: string;
}

export interface LearnerTurnState {
  id: number;
  text: string;
  source: 'voice' | 'typed';
  finished: boolean;
  consumedForConfirmation: boolean;
  startedAt: number;
  lastUpdatedAt: number;
}

export interface ValidatorOptions {
  /** Maximum time to wait for matching learner transcript on voice turns (default 1500ms). */
  transcriptWaitTimeoutMs?: number;
  /** Quiet window after last partial voice transcript chunk before treating it as settled (default 350ms). */
  transcriptSettleMs?: number;
  logger?: Pick<Console, 'log' | 'warn'>;
}

/**
 * Pure, testable session state & validation controller enforcing all Section 7, 8 & 10 rules:
 * - Single session ID isolation (stale callbacks ignored after invalidate/reset)
 * - Teaching target parsing & storage
 * - Mandatory 4-part confirmation validation in code
 * - Up to 1.5s wait for late-arriving learner input transcripts without accepting incomplete fragments
 * - Never validates against earlier turns, Uncle's transcript, or greeting triggers
 */
export class OrderSessionValidator {
  public readonly sessionId: string;
  private invalidated = false;
  private expectedOrder: CanonicalOrder | null = null;
  private nextTurnId = 1;
  private activeTurn: LearnerTurnState | null = null;
  private pendingWaiters: Array<() => void> = [];

  private readonly waitTimeoutMs: number;
  private readonly settleMs: number;
  private readonly logger: Pick<Console, 'log' | 'warn'>;

  constructor(sessionId: string, options: ValidatorOptions = {}) {
    this.sessionId = sessionId;
    this.waitTimeoutMs = options.transcriptWaitTimeoutMs ?? 1500;
    this.settleMs = options.transcriptSettleMs ?? 350;
    this.logger = options.logger ?? console;
  }

  public isActive(): boolean {
    return !this.invalidated;
  }

  public invalidate(): void {
    this.invalidated = true;
    this.expectedOrder = null;
    this.activeTurn = null;
    this.notifyWaiters();
  }

  public getExpectedOrder(): CanonicalOrder | null {
    return this.expectedOrder;
  }

  public getActiveTurn(): Readonly<LearnerTurnState> | null {
    return this.activeTurn ? { ...this.activeTurn } : null;
  }

  /**
   * Record a complete typed learner turn (used in ?test=1 test mode).
   */
  public recordTypedLearnerTurn(text: string): LearnerTurnState {
    const now = Date.now();
    this.activeTurn = {
      id: this.nextTurnId++,
      text: text.trim(),
      source: 'typed',
      finished: true,
      consumedForConfirmation: false,
      startedAt: now,
      lastUpdatedAt: now,
    };
    this.notifyWaiters();
    return { ...this.activeTurn };
  }

  /**
   * Append an incremental or final voice input transcription chunk from Gemini Live.
   */
  public appendVoiceTranscriptChunk(chunkText: string, finished = false): LearnerTurnState | null {
    if (this.invalidated) return null;
    const now = Date.now();

    if (!this.activeTurn || this.activeTurn.source !== 'voice' || this.activeTurn.consumedForConfirmation) {
      this.activeTurn = {
        id: this.nextTurnId++,
        text: '',
        source: 'voice',
        finished: false,
        consumedForConfirmation: false,
        startedAt: now,
        lastUpdatedAt: now,
      };
    }

    if (chunkText) {
      // Gemini Live inputTranscription usually sends incremental text fragments.
      // Join cleanly without breaking word boundaries if needed.
      this.activeTurn.text = mergeTranscriptChunk(this.activeTurn.text, chunkText);
      this.activeTurn.lastUpdatedAt = now;
    }

    if (finished) {
      this.activeTurn.finished = true;
      this.activeTurn.lastUpdatedAt = now;
    }

    this.notifyWaiters();
    return { ...this.activeTurn };
  }

  /**
   * Mark the current learner turn finished once Uncle finishes his model turn,
   * so an earlier learner turn can NEVER be reused for a later confirmation.
   */
  public onModelTurnComplete(): void {
    if (this.invalidated) return;
    this.activeTurn = null;
  }

  /**
   * Handle Tool 1: set_teaching_target(order)
   * Never displays an order card.
   */
  public handleSetTeachingTarget(rawOrder: unknown): ToolValidationResponse {
    if (this.invalidated) {
      return { accepted: false, reason: 'Session has been invalidated.' };
    }
    if (typeof rawOrder !== 'string' || !rawOrder.trim()) {
      const reason = 'Teaching target order must be a non-empty string.';
      this.logger.warn(`[set_teaching_target rejected] ${reason}`);
      return { accepted: false, reason };
    }

    const parsed = parseOrder(rawOrder);
    if (!parsed) {
      const reason = `Invalid menu order for teaching target: "${rawOrder}".`;
      this.logger.warn(`[set_teaching_target rejected] ${reason}`);
      return { accepted: false, reason };
    }

    this.expectedOrder = parsed;
    return {
      accepted: true,
      order: parsed.canonical,
    };
  }

  /**
   * Handle Tool 2: confirm_order(order)
   * Enforces ALL mandatory confirmation rules in code and waits up to 1.5s for late voice transcripts.
   */
  public async handleConfirmOrder(rawOrder: unknown): Promise<ToolValidationResponse> {
    if (this.invalidated) {
      return { accepted: false, reason: 'Session has been invalidated.' };
    }

    // Condition 1: tool-supplied order must parse into a valid canonical order.
    if (typeof rawOrder !== 'string' || !rawOrder.trim()) {
      const reason = 'Tool order argument is missing or invalid.';
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    const toolOrder = parseOrder(rawOrder);
    if (!toolOrder) {
      const reason = `Invalid order supplied to confirm_order: "${rawOrder}".`;
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    // Wait for matching learner transcript from the current turn (up to 1.5s).
    const turn = await this.waitForSettledLearnerTurn();

    if (this.invalidated) {
      return { accepted: false, reason: 'Session was restarted during confirmation.' };
    }

    if (!turn || !turn.text.trim()) {
      const reason = 'No matching learner transcript available for this turn.';
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    if (turn.consumedForConfirmation) {
      const reason = 'Learner turn was already validated.';
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    // Condition 2: learner transcript for this turn must parse into a single valid canonical order.
    const learnerOrder = parseOrder(turn.text);
    if (!learnerOrder) {
      const reason = `Learner transcript "${turn.text}" is not a single valid menu order.`;
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    // Condition 3: learner's parsed order must exactly equal the tool's parsed order.
    if (learnerOrder.canonical !== toolOrder.canonical) {
      const reason = `Learner said "${learnerOrder.canonical}", which does not match tool order "${toolOrder.canonical}".`;
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    // Condition 4: if expectedOrder is set, learner's parsed order must also exactly equal expectedOrder.
    if (this.expectedOrder && learnerOrder.canonical !== this.expectedOrder.canonical) {
      const reason = `Order "${learnerOrder.canonical}" does not match the teaching target "${this.expectedOrder.canonical}".`;
      this.logger.warn(`[confirm_order rejected] ${reason}`);
      return { accepted: false, reason };
    }

    // Mark turn consumed so it cannot be re-validated.
    if (this.activeTurn && this.activeTurn.id === turn.id) {
      this.activeTurn.consumedForConfirmation = true;
    }

    return {
      accepted: true,
      order: learnerOrder.canonical,
      description: describeOrder(learnerOrder),
    };
  }

  private async waitForSettledLearnerTurn(): Promise<LearnerTurnState | null> {
    const deadline = Date.now() + this.waitTimeoutMs;

    while (!this.invalidated) {
      const turn = this.activeTurn;
      const now = Date.now();

      if (turn && !turn.consumedForConfirmation && turn.text.trim().length > 0) {
        if (turn.source === 'typed' || turn.finished) {
          return { ...turn };
        }
        const quietFor = now - turn.lastUpdatedAt;
        if (quietFor >= this.settleMs) {
          return { ...turn };
        }
      }

      const remaining = deadline - now;
      if (remaining <= 0) {
        break;
      }

      const nextWakeMs =
        turn && !turn.consumedForConfirmation && turn.text.trim().length > 0
          ? Math.min(remaining, Math.max(10, this.settleMs - (now - turn.lastUpdatedAt)))
          : Math.min(remaining, 100);

      await this.sleepOrNotify(nextWakeMs);
    }

    if (this.invalidated) return null;
    return this.activeTurn ? { ...this.activeTurn } : null;
  }

  private sleepOrNotify(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const idx = this.pendingWaiters.indexOf(done);
        if (idx >= 0) this.pendingWaiters.splice(idx, 1);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.pendingWaiters.push(done);
    });
  }

  private notifyWaiters(): void {
    const waiters = this.pendingWaiters.splice(0, this.pendingWaiters.length);
    for (const wake of waiters) {
      wake();
    }
  }
}

export function mergeTranscriptChunk(existing: string, incoming: string): string {
  if (!existing) return incoming.trimStart();
  if (!incoming) return existing;

  // If the incoming chunk already contains the full existing text (cumulative mode), replace instead of duplicating.
  const normExisting = existing.trim();
  const normIncoming = incoming.trim();
  if (normIncoming.length > normExisting.length && normIncoming.toLowerCase().startsWith(normExisting.toLowerCase())) {
    return incoming.trimStart();
  }

  // Otherwise append incremental delta.
  if (existing.endsWith(' ') || incoming.startsWith(' ') || /^[.,!?;:]/.test(incoming)) {
    return existing + incoming;
  }
  return `${existing}${incoming}`;
}
