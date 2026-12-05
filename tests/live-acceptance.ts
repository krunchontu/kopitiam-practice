/**
 * Automated typed acceptance test runner (Tests A–F) against a running Kopitiam Practice server
 * using the exact same real Gemini Live WebSocket session (?test=1 mode) and validation rules.
 *
 * Usage:
 *   APP_URL=ws://localhost:8080/ws/live npm run test:live
 *   (or APP_URL=https://your-cloud-run-url.run.app npm run test:live)
 */
import WebSocket from 'ws';
import type { ClientMessage, ConfirmedOrderPayload, ServerMessage } from '../src/shared/protocol.js';

interface TurnOutcome {
  input: string;
  uncleReply: string;
  cardShown: boolean;
  orderOnCard: ConfirmedOrderPayload | null;
  teachingTarget: string | null;
  toolEvents: Array<{ tool: string; accepted: boolean; order?: string; reason?: string }>;
}

function resolveWsUrl(): string {
  const raw = process.env.APP_URL || 'http://localhost:8080';
  if (raw.startsWith('ws://') || raw.startsWith('wss://')) {
    return raw.endsWith('/ws/live') ? raw : `${raw.replace(/\/$/, '')}/ws/live`;
  }
  const u = new URL(raw);
  const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${u.host}/ws/live`;
}

class LiveTestClient {
  private ws: WebSocket | null = null;
  private sessionId = '';
  private model = '';
  private teachingTarget: string | null = null;
  private confirmedOrder: ConfirmedOrderPayload | null = null;
  private uncleReply = '';
  private toolEvents: TurnOutcome['toolEvents'] = [];
  private turnCompleteResolver: (() => void) | null = null;
  private readyResolver: ((model: string) => void) | null = null;
  private errorRejecter: ((err: Error) => void) | null = null;

  constructor(private readonly wsUrl: string) {}

  async startNewSession(): Promise<{ model: string; greeting: string }> {
    this.stop();
    this.sessionId = `test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.teachingTarget = null;
    this.confirmedOrder = null;
    this.uncleReply = '';
    this.toolEvents = [];

    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    const readyPromise = new Promise<string>((resolve, reject) => {
      this.readyResolver = resolve;
      this.errorRejecter = reject;
    });

    const greetingDonePromise = new Promise<void>((resolve) => {
      this.turnCompleteResolver = resolve;
    });

    ws.on('open', () => {
      const startMsg: ClientMessage = {
        type: 'start_session',
        sessionId: this.sessionId,
        mode: 'text',
      };
      ws.send(JSON.stringify(startMsg));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as ServerMessage;
      if (msg.sessionId && msg.sessionId !== this.sessionId) return;

      if (msg.type === 'session_ready') {
        this.model = msg.model;
        this.readyResolver?.(msg.model);
      } else if (msg.type === 'transcript' && msg.speaker === 'uncle') {
        this.uncleReply = msg.text;
      } else if (msg.type === 'teaching_target') {
        this.teachingTarget = msg.order;
      } else if (msg.type === 'order_confirmed') {
        this.confirmedOrder = msg.order;
      } else if (msg.type === 'tool_event') {
        this.toolEvents.push(msg.event);
      } else if (msg.type === 'turn_complete') {
        const res = this.turnCompleteResolver;
        this.turnCompleteResolver = null;
        res?.();
      } else if (msg.type === 'error') {
        this.errorRejecter?.(new Error(msg.message));
      }
    });

    ws.on('error', (err) => {
      this.errorRejecter?.(err);
    });

    const model = await withTimeout(readyPromise, 15000, 'session_ready');
    await withTimeout(greetingDonePromise, 20000, 'opening greeting turn_complete');
    return { model, greeting: this.uncleReply };
  }

  async sendTurn(input: string): Promise<TurnOutcome> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not open.');
    }
    this.uncleReply = '';
    this.toolEvents = [];
    const orderBefore = this.confirmedOrder;

    const donePromise = new Promise<void>((resolve) => {
      this.turnCompleteResolver = resolve;
    });

    const msg: ClientMessage = {
      type: 'text_input',
      sessionId: this.sessionId,
      text: input,
    };
    this.ws.send(JSON.stringify(msg));

    await withTimeout(donePromise, 25000, `turn_complete for "${input}"`);

    const newlyConfirmed =
      this.confirmedOrder && this.confirmedOrder !== orderBefore ? this.confirmedOrder : null;

    return {
      input,
      uncleReply: this.uncleReply,
      cardShown: Boolean(newlyConfirmed),
      orderOnCard: newlyConfirmed,
      teachingTarget: this.teachingTarget,
      toolEvents: [...this.toolEvents],
    };
  }

  stop(): void {
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN && this.sessionId) {
          this.ws.send(
            JSON.stringify({ type: 'stop_session', sessionId: this.sessionId } satisfies ClientMessage)
          );
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.sessionId = '';
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${label} (${ms}ms)`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

async function run() {
  const wsUrl = resolveWsUrl();
  console.log(`Running typed acceptance tests A–F against ${wsUrl}\n`);
  const client = new LiveTestClient(wsUrl);
  const results: Array<{ name: string; pass: boolean; detail: string }> = [];

  try {
    // Session 1: Tests A, B, C
    const s1 = await client.startNewSession();
    console.log(`[Session 1 connected: model=${s1.model}] Greeting: "${s1.greeting}"`);

    const a = await client.sendTurn('Coffee with milk, but not sweet at all.');
    const passA =
      !a.cardShown &&
      a.teachingTarget === 'Kopi-C kosong' &&
      /kopi[\s-]*c\s+kosong/i.test(a.uncleReply);
    results.push({
      name: 'Test A — Teaching without premature confirmation',
      pass: passA,
      detail: `target=${a.teachingTarget}, card=${a.cardShown}, reply="${a.uncleReply}"`,
    });

    const b = await client.sendTurn('Kopi kosong.');
    const passB = !b.cardShown && /condensed|sweet|kopi[\s-]*c\s+kosong/i.test(b.uncleReply);
    results.push({
      name: 'Test B — Valid but incorrect order',
      pass: passB,
      detail: `target=${b.teachingTarget}, card=${b.cardShown}, reply="${b.uncleReply}"`,
    });

    const c = await client.sendTurn('Kopi-C kosong.');
    const passC =
      c.cardShown &&
      c.orderOnCard?.canonical === 'Kopi-C kosong' &&
      c.orderOnCard?.description === 'coffee, evaporated milk, no added sugar';
    results.push({
      name: 'Test C — Successful learning outcome',
      pass: passC,
      detail: `card=${c.cardShown}, order="${c.orderOnCard?.canonical} = ${c.orderOnCard?.description}", reply="${c.uncleReply}"`,
    });

    // Session 2 (Restart): Test D
    const s2 = await client.startNewSession();
    console.log(`\n[Session 2 after Restart] Greeting: "${s2.greeting}"`);
    const d = await client.sendTurn('Kopi kosong.');
    const passD =
      d.cardShown &&
      d.orderOnCard?.canonical === 'Kopi kosong' &&
      d.orderOnCard?.description === 'coffee, condensed milk, no added sugar';
    results.push({
      name: 'Test D — Standalone valid order',
      pass: passD,
      detail: `card=${d.cardShown}, order="${d.orderOnCard?.canonical} = ${d.orderOnCard?.description}", reply="${d.uncleReply}"`,
    });

    // Session 3 (Restart): Test E
    const s3 = await client.startNewSession();
    console.log(`\n[Session 3 after Restart] Greeting: "${s3.greeting}"`);
    const e = await client.sendTurn('Kopi-C kosong siew dai.');
    const passE = !e.cardShown;
    results.push({
      name: 'Test E — Conflicting modifiers',
      pass: passE,
      detail: `card=${e.cardShown}, reply="${e.uncleReply}"`,
    });

    // Session 4 (Restart): Test F
    const s4 = await client.startNewSession();
    const f = await client.sendTurn('Teh-C siew dai peng');
    const passF =
      Boolean(s4.greeting) &&
      f.cardShown &&
      f.orderOnCard?.canonical === 'Teh-C siew dai peng' &&
      f.orderOnCard?.description === 'tea, evaporated milk, less sugar, iced';
    results.push({
      name: 'Test F — Restart reliability',
      pass: passF,
      detail: `greeting="${s4.greeting}", card=${f.cardShown}, order="${f.orderOnCard?.canonical} = ${f.orderOnCard?.description}"`,
    });
  } finally {
    client.stop();
  }

  console.log('\n=== TYPED ACCEPTANCE TEST SUMMARY ===');
  let allPass = true;
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.name}`);
    console.log(`       ${r.detail}`);
    if (!r.pass) allPass = false;
  }

  process.exit(allPass ? 0 : 1);
}

run().catch((err) => {
  console.error('Acceptance test runner error:', err);
  process.exit(1);
});
