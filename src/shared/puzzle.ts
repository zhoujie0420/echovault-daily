export type RatingTier = 'MASTER CRACKER' | 'GHOST THIEF' | 'ROOKIE';

export type HexNodeSpec = {
  id: number;
  code: string;
  note: string;
  freqHz: number;
  glyph: string;
  color: string;
  glowRgba: string;
};

export const HEX_NODES: readonly HexNodeSpec[] = [
  {
    id: 0,
    code: '1',
    note: 'C4',
    freqHz: 261.63,
    glyph: '◈',
    color: '#22d3ee',
    glowRgba: 'rgba(34, 211, 238, 0.55)',
  },
  {
    id: 1,
    code: '2',
    note: 'D4',
    freqHz: 293.66,
    glyph: '△',
    color: '#34d399',
    glowRgba: 'rgba(52, 211, 153, 0.55)',
  },
  {
    id: 2,
    code: '3',
    note: 'E4',
    freqHz: 329.63,
    glyph: '⬡',
    color: '#fbbf24',
    glowRgba: 'rgba(251, 191, 36, 0.55)',
  },
  {
    id: 3,
    code: '4',
    note: 'G4',
    freqHz: 392.0,
    glyph: '◇',
    color: '#ff4500',
    glowRgba: 'rgba(255, 69, 0, 0.55)',
  },
  {
    id: 4,
    code: '5',
    note: 'A4',
    freqHz: 440.0,
    glyph: '▽',
    color: '#a78bfa',
    glowRgba: 'rgba(167, 139, 250, 0.55)',
  },
  {
    id: 5,
    code: '6',
    note: 'C5',
    freqHz: 523.25,
    glyph: '◎',
    color: '#fb7185',
    glowRgba: 'rgba(251, 113, 133, 0.55)',
  },
] as const;

export const RING_LENGTHS = [3, 4, 5, 6, 7] as const;

export const RING_NAMES = [
  'Outer Tumbler',
  'Harmonic Seal',
  'Resonance Lock',
  'Quantum Core',
  'Master Cipher',
] as const;

export type VaultRing = {
  ringIndex: number;
  ringNumber: number;
  name: string;
  sequence: number[];
};

export type DailyVaultPuzzle = {
  dayKey: string;
  puzzleNumber: number;
  nodeCount: number;
  totalSteps: number;
  rings: VaultRing[];
};

export type VaultSessionState = {
  puzzle: DailyVaultPuzzle;
  ringIndex: number;
  stepIndex: number;
  totalFaults: number;
  ringFaults: [number, number, number, number, number];
  replaysUsed: number;
  cracked: boolean;
};

export type StepResultKind =
  | 'correct'
  | 'ring_cracked'
  | 'vault_cracked'
  | 'fault'
  | 'ignored';

export type StepOutcome = {
  nextState: VaultSessionState;
  result: StepResultKind;
  expectedNode: number | null;
  crackedRingNumber: number | null;
};

const LAUNCH_EPOCH_UTC = Date.UTC(2026, 10, 15); // Nov 15, 2026

export function getUtcDayKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getPuzzleNumber(dayKey: string): number {
  const parts = dayKey.split('-').map(Number);
  const ts = Date.UTC(parts[0] ?? 2026, (parts[1] ?? 11) - 1, parts[2] ?? 15);
  return Math.max(1, Math.floor((ts - LAUNCH_EPOCH_UTC) / 86_400_000) + 1);
}

export function hashStringToSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic 5-ring daily sonic vault puzzle from any seedKey
 * (e.g., "2026-12-03" for Daily Mode or "practice-2026-12-03-1" for Practice Mode).
 */
export function generateDailyVault(seedKey: string): DailyVaultPuzzle {
  const rng = mulberry32(hashStringToSeed(`echovault-v1:${seedKey}`));
  const nodeCount = HEX_NODES.length;
  const rings: VaultRing[] = [];
  let totalSteps = 0;

  for (let r = 0; r < RING_LENGTHS.length; r++) {
    const len = RING_LENGTHS[r]!;
    const sequence: number[] = [];

    for (let s = 0; s < len; s++) {
      let pick = Math.floor(rng() * nodeCount);

      // Avoid immediate 3-in-a-row identical notes for musicality & visual clarity
      const prev1 = s >= 1 ? sequence[s - 1] : undefined;
      const prev2 = s >= 2 ? sequence[s - 2] : undefined;
      let guard = 0;
      while (prev1 !== undefined && prev2 !== undefined && pick === prev1 && pick === prev2 && guard < 12) {
        pick = (pick + 1 + Math.floor(rng() * (nodeCount - 1))) % nodeCount;
        guard++;
      }

      // Ensure at least 3 distinct nodes per ring by the final step
      if (s === len - 1) {
        const distinct = new Set(sequence);
        if (distinct.size < 2 || (distinct.size === 2 && distinct.has(pick))) {
          for (let candidate = 0; candidate < nodeCount; candidate++) {
            const alt = (pick + candidate) % nodeCount;
            if (!distinct.has(alt)) {
              pick = alt;
              break;
            }
          }
        }
      }

      sequence.push(pick);
    }

    totalSteps += len;
    rings.push({
      ringIndex: r,
      ringNumber: r + 1,
      name: RING_NAMES[r] ?? `Ring ${r + 1}`,
      sequence,
    });
  }

  return {
    dayKey: seedKey,
    puzzleNumber: /^\d{4}-\d{2}-\d{2}$/.test(seedKey) ? getPuzzleNumber(seedKey) : 0,
    nodeCount,
    totalSteps,
    rings,
  };
}

export function createVaultSession(puzzle: DailyVaultPuzzle): VaultSessionState {
  return {
    puzzle,
    ringIndex: 0,
    stepIndex: 0,
    totalFaults: 0,
    ringFaults: [0, 0, 0, 0, 0],
    replaysUsed: 0,
    cracked: false,
  };
}

export function submitStep(state: VaultSessionState, nodeId: number): StepOutcome {
  if (state.cracked || nodeId < 0 || nodeId >= state.puzzle.nodeCount) {
    return {
      nextState: state,
      result: 'ignored',
      expectedNode: null,
      crackedRingNumber: null,
    };
  }

  const currentRing = state.puzzle.rings[state.ringIndex];
  if (!currentRing) {
    return {
      nextState: state,
      result: 'ignored',
      expectedNode: null,
      crackedRingNumber: null,
    };
  }

  const expectedNode = currentRing.sequence[state.stepIndex] ?? null;
  if (expectedNode === null) {
    return {
      nextState: state,
      result: 'ignored',
      expectedNode: null,
      crackedRingNumber: null,
    };
  }

  if (nodeId === expectedNode) {
    const nextStep = state.stepIndex + 1;
    if (nextStep >= currentRing.sequence.length) {
      const nextRingIndex = state.ringIndex + 1;
      if (nextRingIndex >= state.puzzle.rings.length) {
        return {
          nextState: {
            ...state,
            stepIndex: nextStep,
            cracked: true,
          },
          result: 'vault_cracked',
          expectedNode,
          crackedRingNumber: currentRing.ringNumber,
        };
      }

      return {
        nextState: {
          ...state,
          ringIndex: nextRingIndex,
          stepIndex: 0,
        },
        result: 'ring_cracked',
        expectedNode,
        crackedRingNumber: currentRing.ringNumber,
      };
    }

    return {
      nextState: {
        ...state,
        stepIndex: nextStep,
      },
      result: 'correct',
      expectedNode,
      crackedRingNumber: null,
    };
  }

  // Fault: increment fault counters and reset current ring progress to step 0
  const nextRingFaults: [number, number, number, number, number] = [...state.ringFaults];
  nextRingFaults[state.ringIndex] = (nextRingFaults[state.ringIndex] ?? 0) + 1;

  return {
    nextState: {
      ...state,
      stepIndex: 0,
      totalFaults: state.totalFaults + 1,
      ringFaults: nextRingFaults,
    },
    result: 'fault',
    expectedNode,
    crackedRingNumber: null,
  };
}

export function recordReplay(state: VaultSessionState): VaultSessionState {
  if (state.cracked) return state;
  return {
    ...state,
    replaysUsed: state.replaysUsed + 1,
  };
}

export function computeVaultRating(
  totalFaults: number,
  elapsedMs: number,
  replaysUsed: number
): { tier: RatingTier; stars: number; score: number } {
  const safeFaults = Math.max(0, Math.round(totalFaults));
  const safeReplays = Math.max(0, Math.round(replaysUsed));
  const safeMs = Math.max(500, Math.round(elapsedMs));

  let tier: RatingTier = 'ROOKIE';
  let stars = 1;
  if (safeFaults === 0) {
    tier = 'MASTER CRACKER';
    stars = 3;
  } else if (safeFaults <= 3) {
    tier = 'GHOST THIEF';
    stars = 2;
  }

  const faultPenalty = safeFaults * 150;
  const replayPenalty = safeReplays * 25;
  const timePenalty = Math.min(300, Math.floor(safeMs / 1000) * 2);
  const score = Math.max(100, 1500 - faultPenalty - replayPenalty - timePenalty);

  return { tier, stars, score };
}

export function getTierBadge(tier: RatingTier): string {
  switch (tier) {
    case 'MASTER CRACKER':
      return '👑 MASTER CRACKER';
    case 'GHOST THIEF':
      return '🕶️ GHOST THIEF';
    case 'ROOKIE':
      return '🔓 ROOKIE';
  }
}

export function buildVaultShareGrid(
  ringFaults: readonly number[],
  ringLengths: readonly number[] = RING_LENGTHS
): string {
  return ringLengths
    .map((len, idx) => {
      const faults = ringFaults[idx] ?? 0;
      const cell = faults === 0 ? '🟩' : faults === 1 ? '🟨' : '🟧';
      return cell.repeat(len);
    })
    .join('\n');
}

export function formatShareComment(params: {
  puzzleNumber: number;
  dayKey: string;
  tier: RatingTier;
  score: number;
  totalFaults: number;
  elapsedMs: number;
  streak: number;
  shareGrid: string;
}): string {
  const sec = (params.elapsedMs / 1000).toFixed(1);
  const faultLabel = params.totalFaults === 1 ? '1 fault' : `${params.totalFaults} faults`;
  return [
    `🔐 **EchoVault Daily #${params.puzzleNumber}** (${params.dayKey})`,
    `${getTierBadge(params.tier)} · **${params.score} pts** · ${faultLabel} · ${sec}s · 🔥 ${params.streak}-day streak`,
    '',
    params.shareGrid,
    '',
    '5 sonic rings · 6 hex nodes · Can you crack today’s vault cleanly?',
  ].join('\n');
}
