import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVaultShareGrid,
  computeVaultRating,
  createVaultSession,
  formatShareComment,
  generateDailyVault,
  getPuzzleNumber,
  recordReplay,
  RING_LENGTHS,
  submitStep,
} from '../src/shared/puzzle.ts';

describe('EchoVault Daily puzzle engine', () => {
  it('generates identical deterministic 5-ring daily vaults for the same UTC dayKey', () => {
    const a = generateDailyVault('2026-12-03');
    const b = generateDailyVault('2026-12-03');
    const otherDay = generateDailyVault('2026-12-04');

    assert.deepEqual(a, b);
    assert.notDeepEqual(a.rings, otherDay.rings);
    assert.equal(a.nodeCount, 6);
    assert.equal(a.rings.length, 5);
    assert.deepEqual(
      a.rings.map((r) => r.sequence.length),
      [...RING_LENGTHS]
    );
    assert.equal(a.totalSteps, 25);
    assert.equal(getPuzzleNumber('2026-12-03'), 19);

    for (const ring of a.rings) {
      for (const nodeId of ring.sequence) {
        assert.ok(nodeId >= 0 && nodeId < 6, `Node ${nodeId} must be in 0..5`);
      }
      assert.ok(new Set(ring.sequence).size >= 3, 'Each ring must span at least 3 distinct hex nodes');
    }
  });

  it('validates step progression, advances across all 5 rings, and unlocks the vault', () => {
    const vault = generateDailyVault('2026-12-03');
    let state = createVaultSession(vault);

    for (let r = 0; r < vault.rings.length; r++) {
      const ring = vault.rings[r]!;
      for (let s = 0; s < ring.sequence.length; s++) {
        const nodeId = ring.sequence[s]!;
        const outcome = submitStep(state, nodeId);
        state = outcome.nextState;

        if (r === vault.rings.length - 1 && s === ring.sequence.length - 1) {
          assert.equal(outcome.result, 'vault_cracked');
          assert.equal(outcome.crackedRingNumber, 5);
          assert.equal(state.cracked, true);
        } else if (s === ring.sequence.length - 1) {
          assert.equal(outcome.result, 'ring_cracked');
          assert.equal(outcome.crackedRingNumber, r + 1);
          assert.equal(state.ringIndex, r + 1);
          assert.equal(state.stepIndex, 0);
        } else {
          assert.equal(outcome.result, 'correct');
          assert.equal(state.ringIndex, r);
          assert.equal(state.stepIndex, s + 1);
        }
      }
    }

    assert.equal(state.totalFaults, 0);
    // Subsequent inputs after vault is cracked are ignored
    const afterWin = submitStep(state, 0);
    assert.equal(afterWin.result, 'ignored');
  });

  it('handles mistakes cleanly by incrementing ring faults and resetting current ring progress', () => {
    const vault = generateDailyVault('2026-12-05');
    let state = createVaultSession(vault);
    const ring1 = vault.rings[0]!;

    // Get first two steps right
    state = submitStep(state, ring1.sequence[0]!).nextState;
    state = submitStep(state, ring1.sequence[1]!).nextState;
    assert.equal(state.stepIndex, 2);

    // Intentionally press wrong node on step 3
    const wrongNode = (ring1.sequence[2]! + 1) % 6;
    const faultOutcome = submitStep(state, wrongNode);
    state = faultOutcome.nextState;

    assert.equal(faultOutcome.result, 'fault');
    assert.equal(faultOutcome.expectedNode, ring1.sequence[2]!);
    assert.equal(state.ringIndex, 0);
    assert.equal(state.stepIndex, 0);
    assert.equal(state.totalFaults, 1);
    assert.deepEqual(state.ringFaults, [1, 0, 0, 0, 0]);

    // Recording a replay increments replaysUsed
    state = recordReplay(state);
    assert.equal(state.replaysUsed, 1);
  });

  it('assigns MASTER CRACKER, GHOST THIEF, and ROOKIE tiers and builds spoiler-free emoji grids', () => {
    const master = computeVaultRating(0, 20_000, 0);
    assert.equal(master.tier, 'MASTER CRACKER');
    assert.equal(master.stars, 3);
    assert.equal(master.score, 1460);

    const ghost = computeVaultRating(2, 30_000, 1);
    assert.equal(ghost.tier, 'GHOST THIEF');
    assert.equal(ghost.stars, 2);
    assert.ok(ghost.score < master.score);

    const rookie = computeVaultRating(5, 45_000, 2);
    assert.equal(rookie.tier, 'ROOKIE');
    assert.equal(rookie.stars, 1);
    assert.ok(rookie.score < ghost.score);

    const grid = buildVaultShareGrid([0, 0, 1, 0, 2]);
    assert.deepEqual(grid.split('\n'), [
      '🟩🟩🟩',
      '🟩🟩🟩🟩',
      '🟨🟨🟨🟨🟨',
      '🟩🟩🟩🟩🟩🟩',
      '🟧🟧🟧🟧🟧🟧🟧',
    ]);

    const comment = formatShareComment({
      puzzleNumber: 19,
      dayKey: '2026-12-03',
      tier: ghost.tier,
      score: ghost.score,
      totalFaults: 2,
      elapsedMs: 30_000,
      streak: 4,
      shareGrid: grid,
    });
    assert.ok(comment.includes('EchoVault Daily #19'));
    assert.ok(comment.includes('GHOST THIEF'));
    assert.ok(comment.includes('🔥 4-day streak'));
  });
});
