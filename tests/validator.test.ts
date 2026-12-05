import { describe, expect, it, vi } from 'vitest';
import { OrderSessionValidator } from '../src/shared/validator.js';

const silentLogger = { log: vi.fn(), warn: vi.fn() };

describe('OrderSessionValidator — Sections 7, 8 & 10', () => {
  it('sets teaching target without confirming an order, rejects wrong order, accepts matching order', async () => {
    const v = new OrderSessionValidator('sess-1', { logger: silentLogger });

    // Test A: teaching target set on plain-English description
    v.recordTypedLearnerTurn('Coffee with milk, but not sweet at all.');
    const targetRes = v.handleSetTeachingTarget('Kopi-C kosong');
    expect(targetRes).toEqual({ accepted: true, order: 'Kopi-C kosong' });
    expect(v.getExpectedOrder()?.canonical).toBe('Kopi-C kosong');

    // Premature confirm_order during plain-English turn MUST be rejected
    const premature = await v.handleConfirmOrder('Kopi-C kosong');
    expect(premature.accepted).toBe(false);
    v.onModelTurnComplete();

    // Test B: valid order ("Kopi kosong") that does NOT match teaching target ("Kopi-C kosong")
    v.recordTypedLearnerTurn('Kopi kosong.');
    const wrongRes = await v.handleConfirmOrder('Kopi kosong');
    expect(wrongRes.accepted).toBe(false);
    expect(wrongRes.reason).toContain('teaching target');
    v.onModelTurnComplete();

    // Test C: matching order ("Kopi-C kosong") succeeds
    v.recordTypedLearnerTurn('Kopi-C kosong.');
    const okRes = await v.handleConfirmOrder('Kopi-C kosong');
    expect(okRes).toEqual({
      accepted: true,
      order: 'Kopi-C kosong',
      description: 'coffee, evaporated milk, no added sugar',
    });
  });

  it('accepts standalone valid order when no teaching target is set (Test D)', async () => {
    const v = new OrderSessionValidator('sess-2', { logger: silentLogger });
    v.recordTypedLearnerTurn('Kopi kosong.');
    const res = await v.handleConfirmOrder('Kopi kosong');
    expect(res).toEqual({
      accepted: true,
      order: 'Kopi kosong',
      description: 'coffee, condensed milk, no added sugar',
    });
  });

  it('rejects conflicting modifiers even if model tries to confirm a subset (Test E)', async () => {
    const v = new OrderSessionValidator('sess-3', { logger: silentLogger });
    v.recordTypedLearnerTurn('Kopi-C kosong siew dai.');
    const res = await v.handleConfirmOrder('Kopi-C kosong');
    expect(res.accepted).toBe(false);
  });

  it('waits up to 1.5s for late voice inputTranscription and rejects if conflict arrives during settle window', async () => {
    const v = new OrderSessionValidator('sess-4', {
      transcriptWaitTimeoutMs: 1500,
      transcriptSettleMs: 150,
      logger: silentLogger,
    });

    // confirm_order arrives BEFORE inputTranscription
    const confirmPromise = v.handleConfirmOrder('Kopi-C kosong');
    setTimeout(() => {
      v.appendVoiceTranscriptChunk('kopi c kosong', false);
    }, 60);
    setTimeout(() => {
      v.appendVoiceTranscriptChunk(' siew dai', true);
    }, 120);

    const res = await confirmPromise;
    expect(res.accepted).toBe(false);
  });

  it('waits for late voice inputTranscription and accepts when complete valid transcript arrives', async () => {
    const v = new OrderSessionValidator('sess-5', {
      transcriptWaitTimeoutMs: 1500,
      transcriptSettleMs: 120,
      logger: silentLogger,
    });

    const confirmPromise = v.handleConfirmOrder('Kopi-C kosong');
    setTimeout(() => {
      v.appendVoiceTranscriptChunk('kopi see ', false);
    }, 50);
    setTimeout(() => {
      v.appendVoiceTranscriptChunk('ko song', true);
    }, 100);

    const res = await confirmPromise;
    expect(res.accepted).toBe(true);
    expect(res.order).toBe('Kopi-C kosong');
  });

  it('never validates against an earlier learner turn or after invalidation (Restart isolation)', async () => {
    const v = new OrderSessionValidator('sess-6', {
      transcriptWaitTimeoutMs: 150,
      transcriptSettleMs: 50,
      logger: silentLogger,
    });
    v.recordTypedLearnerTurn('Kopi-C kosong');
    v.onModelTurnComplete();

    // No new learner turn occurred; confirming must fail after wait
    const stale = await v.handleConfirmOrder('Kopi-C kosong');
    expect(stale.accepted).toBe(false);

    // Invalidated session rejects everything immediately
    v.recordTypedLearnerTurn('Kopi-C kosong');
    v.invalidate();
    const afterReset = await v.handleConfirmOrder('Kopi-C kosong');
    expect(afterReset.accepted).toBe(false);
  });
});
