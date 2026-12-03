import './index.css';

import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  CommunityStats,
  CompleteVaultResponse,
  InitResponse,
  LeaderboardEntry,
  LeaderboardResponse,
  ShareCommentResponse,
  UserStats,
} from '../shared/api';
import {
  buildVaultShareGrid,
  computeVaultRating,
  createVaultSession,
  formatShareComment,
  generateDailyVault,
  getTierBadge,
  getUtcDayKey,
  HEX_NODES,
  recordReplay,
  RING_LENGTHS,
  submitStep,
  type DailyVaultPuzzle,
  type RatingTier,
  type VaultSessionState,
} from '../shared/puzzle';

type PlayPhase = 'ready' | 'playing_cue' | 'input' | 'fault_pause' | 'ring_clear' | 'cracked';

const HEX_COORDS = [
  { x: 50, y: 14 }, // 0: Top
  { x: 82, y: 32 }, // 1: Top-Right
  { x: 82, y: 68 }, // 2: Bottom-Right
  { x: 50, y: 86 }, // 3: Bottom
  { x: 18, y: 68 }, // 4: Bottom-Left
  { x: 18, y: 32 }, // 5: Top-Left
] as const;

class SoundEngine {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new AudioCtor();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  playNode(nodeId: number, durationSec = 0.24, muted = false): void {
    if (muted) return;
    const spec = HEX_NODES[nodeId];
    if (!spec) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const oscMain = ctx.createOscillator();
      const oscHarm = ctx.createOscillator();
      const gain = ctx.createGain();

      oscMain.type = 'triangle';
      oscMain.frequency.setValueAtTime(spec.freqHz, now);

      oscHarm.type = 'sine';
      oscHarm.frequency.setValueAtTime(spec.freqHz * 2, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.14, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

      oscMain.connect(gain);
      oscHarm.connect(gain);
      gain.connect(ctx.destination);

      oscMain.start(now);
      oscHarm.start(now);
      oscMain.stop(now + durationSec + 0.02);
      oscHarm.stop(now + durationSec + 0.02);
    } catch {
      // ignore audio playback failures in restricted environments
    }
  }

  playFault(muted: boolean): void {
    if (muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(88, now + 0.24);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
    } catch {
      // ignore audio failures
    }
  }

  playRingUnlock(muted: boolean): void {
    if (muted) return;
    [523.25, 659.25].forEach((freq, i) => {
      window.setTimeout(() => this.playFreq(freq, 0.14, 'sine', 0.09), i * 75);
    });
  }

  playVaultUnlock(muted: boolean): void {
    if (muted) return;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      window.setTimeout(() => this.playFreq(freq, 0.22, 'triangle', 0.11), i * 95);
    });
  }

  private playFreq(freq: number, durationSec: number, type: OscillatorType, level: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(level, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    } catch {
      // ignore audio failures
    }
  }
}

const soundEngine = new SoundEngine();

const EMPTY_COMMUNITY: CommunityStats = {
  totalClears: 0,
  avgFaults: 0,
  tierHistogram: {
    'MASTER CRACKER': 0,
    'GHOST THIEF': 0,
    'ROOKIE': 0,
  },
};

export const App = () => {
  const [mode, setMode] = useState<'daily' | 'practice'>('daily');
  const [practiceNonce, setPracticeNonce] = useState(1);
  const [dayKey, setDayKey] = useState(() => getUtcDayKey());
  const [username, setUsername] = useState('redditor');
  const [solvedCountToday, setSolvedCountToday] = useState(0);
  const [userStats, setUserStats] = useState<UserStats>({
    streak: 0,
    bestStreak: 0,
    totalSolved: 0,
    masterCracks: 0,
    lastPlayedDay: null,
  });
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [communityStats, setCommunityStats] = useState<CommunityStats>(EMPTY_COMMUNITY);
  const [alreadySolvedDaily, setAlreadySolvedDaily] = useState(false);

  const [puzzle, setPuzzle] = useState<DailyVaultPuzzle>(() => generateDailyVault(getUtcDayKey()));
  const [session, setSession] = useState<VaultSessionState>(() =>
    createVaultSession(generateDailyVault(getUtcDayKey()))
  );
  const [phase, setPhase] = useState<PlayPhase>('ready');
  const [activeNode, setActiveNode] = useState<number | null>(null);
  const [faultNode, setFaultNode] = useState<number | null>(null);
  const [cueIndex, setCueIndex] = useState<number>(-1);
  const [boardShake, setBoardShake] = useState(false);

  const [elapsedMs, setElapsedMs] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const [finalTier, setFinalTier] = useState<RatingTier>('MASTER CRACKER');
  const [finalRank, setFinalRank] = useState<number | null>(null);

  const [muted, setMuted] = useState(false);
  const [fastSpeed, setFastSpeed] = useState(false);
  const [tab, setTab] = useState<'play' | 'leaderboard'>('play');
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  const submittedRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const mutedRef = useRef(muted);
  const fastSpeedRef = useRef(fastSpeed);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    fastSpeedRef.current = fastSpeed;
  }, [fastSpeed]);

  const clearScheduled = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  useEffect(() => {
    return () => clearScheduled();
  }, [clearScheduled]);

  // Play sequence for a given ring index
  const playRingSequence = useCallback(
    (targetPuzzle: DailyVaultPuzzle, ringIdx: number) => {
      clearScheduled();
      const ring = targetPuzzle.rings[ringIdx];
      if (!ring) return;

      setPhase('playing_cue');
      setActiveNode(null);
      setFaultNode(null);
      setCueIndex(-1);

      const stepGap = fastSpeedRef.current ? 360 : 500;
      const litDuration = fastSpeedRef.current ? 230 : 320;
      const leadDelay = 240;

      ring.sequence.forEach((nodeId, idx) => {
        const startMs = leadDelay + idx * stepGap;
        schedule(() => {
          setActiveNode(nodeId);
          setCueIndex(idx);
          soundEngine.playNode(nodeId, litDuration / 1000, mutedRef.current);
        }, startMs);

        schedule(() => {
          setActiveNode((cur) => (cur === nodeId ? null : cur));
        }, startMs + litDuration);
      });

      const finishMs = leadDelay + ring.sequence.length * stepGap + 80;
      schedule(() => {
        setActiveNode(null);
        setCueIndex(-1);
        setPhase('input');
      }, finishMs);
    },
    [clearScheduled, schedule]
  );

  // Load Devvit server state on mount
  useEffect(() => {
    let active = true;
    fetch('/api/init')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: InitResponse | null) => {
        if (!active || !d || d.type !== 'init') return;
        setDayKey(d.dayKey);
        setUsername(d.username);
        setSolvedCountToday(d.solvedCountToday);
        setUserStats(d.userStats);
        setLeaderboard(d.leaderboard);
        setCommunityStats(d.communityStats);

        const daily = generateDailyVault(d.dayKey);
        setPuzzle(daily);

        if (d.todayCompletion) {
          setAlreadySolvedDaily(true);
          const completedSession = createVaultSession(daily);
          completedSession.ringIndex = daily.rings.length - 1;
          completedSession.stepIndex = daily.rings[daily.rings.length - 1]!.sequence.length;
          completedSession.totalFaults = d.todayCompletion.totalFaults;
          completedSession.ringFaults = [
            d.todayCompletion.ringFaults[0] ?? 0,
            d.todayCompletion.ringFaults[1] ?? 0,
            d.todayCompletion.ringFaults[2] ?? 0,
            d.todayCompletion.ringFaults[3] ?? 0,
            d.todayCompletion.ringFaults[4] ?? 0,
          ];
          completedSession.replaysUsed = d.todayCompletion.replaysUsed;
          completedSession.cracked = true;
          setSession(completedSession);
          setElapsedMs(d.todayCompletion.elapsedMs);
          setFinalScore(d.todayCompletion.score);
          setFinalTier(d.todayCompletion.tier);
          setPhase('cracked');
          submittedRef.current = true;
        } else {
          setSession(createVaultSession(daily));
          setPhase('ready');
        }
      })
      .catch(() => {
        // Standalone local preview fallback
      });
    return () => {
      active = false;
    };
  }, []);

  // Live timer while cracking
  useEffect(() => {
    if (!startedAt || phase === 'cracked') return;
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(id);
  }, [startedAt, phase]);

  const startMode = useCallback(
    (nextMode: 'daily' | 'practice', nonce = practiceNonce, autoEcho = false) => {
      clearScheduled();
      const seed = nextMode === 'daily' ? dayKey : `practice-${dayKey}-${nonce}`;
      const nextPuzzle = generateDailyVault(seed);
      const nextSession = createVaultSession(nextPuzzle);

      setMode(nextMode);
      setPuzzle(nextPuzzle);
      setSession(nextSession);
      setActiveNode(null);
      setFaultNode(null);
      setCueIndex(-1);
      setBoardShake(false);
      setElapsedMs(0);
      setStartedAt(null);
      setFinalScore(null);
      setFinalRank(null);
      setShareStatus(null);
      submittedRef.current = false;
      setTab('play');

      if (autoEcho) {
        setStartedAt(Date.now());
        playRingSequence(nextPuzzle, 0);
      } else {
        setPhase('ready');
      }
    },
    [clearScheduled, dayKey, playRingSequence, practiceNonce]
  );

  const handleBeginOrReplay = useCallback(() => {
    if (phase === 'ready') {
      setStartedAt((prev) => prev ?? Date.now());
      playRingSequence(puzzle, session.ringIndex);
      return;
    }
    if (phase === 'input') {
      setSession((prev) => recordReplay(prev));
      playRingSequence(puzzle, session.ringIndex);
    }
  }, [phase, playRingSequence, puzzle, session.ringIndex]);

  const handleTapNode = useCallback(
    (nodeId: number) => {
      if (phase !== 'input') return;

      const now = Date.now();
      const effectiveStart = startedAt ?? now;
      if (!startedAt) setStartedAt(now);

      const outcome = submitStep(session, nodeId);
      if (outcome.result === 'ignored') return;

      setSession(outcome.nextState);

      if (outcome.result === 'fault') {
        soundEngine.playFault(muted);
        setFaultNode(nodeId);
        setActiveNode(null);
        setBoardShake(true);
        setPhase('fault_pause');

        schedule(() => {
          setBoardShake(false);
          setFaultNode(null);
        }, 420);

        schedule(() => {
          playRingSequence(puzzle, outcome.nextState.ringIndex);
        }, 720);
        return;
      }

      // Correct tap feedback
      setActiveNode(nodeId);
      soundEngine.playNode(nodeId, 0.2, muted);
      schedule(() => {
        setActiveNode((cur) => (cur === nodeId ? null : cur));
      }, 210);

      if (outcome.result === 'ring_cracked') {
        setPhase('ring_clear');
        schedule(() => soundEngine.playRingUnlock(muted), 120);
        schedule(() => {
          playRingSequence(puzzle, outcome.nextState.ringIndex);
        }, 760);
        return;
      }

      if (outcome.result === 'vault_cracked') {
        const finalElapsed = Math.max(500, now - effectiveStart);
        setElapsedMs(finalElapsed);
        setPhase('cracked');
        schedule(() => soundEngine.playVaultUnlock(muted), 140);

        const rating = computeVaultRating(
          outcome.nextState.totalFaults,
          finalElapsed,
          outcome.nextState.replaysUsed
        );
        setFinalScore(rating.score);
        setFinalTier(rating.tier);

        if (mode === 'daily' && !submittedRef.current) {
          submittedRef.current = true;
          const shareGrid = buildVaultShareGrid(outcome.nextState.ringFaults);
          fetch('/api/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              dayKey,
              totalFaults: outcome.nextState.totalFaults,
              ringFaults: outcome.nextState.ringFaults,
              elapsedMs: finalElapsed,
              replaysUsed: outcome.nextState.replaysUsed,
              shareGrid,
            }),
          })
            .then((res) => (res.ok ? res.json() : null))
            .then((d: CompleteVaultResponse | null) => {
              if (!d || d.type !== 'complete') return;
              setFinalScore(d.score);
              setFinalTier(d.tier);
              setFinalRank(d.rank);
              setSolvedCountToday(d.solvedCountToday);
              setUserStats(d.userStats);
              setLeaderboard(d.leaderboard);
              setCommunityStats(d.communityStats);
              setAlreadySolvedDaily(true);
            })
            .catch(() => {});
        }
      }
    },
    [phase, startedAt, session, muted, schedule, playRingSequence, puzzle, mode, dayKey]
  );

  // Keyboard shortcuts: 1-6 to tap nodes, Space to start/replay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (tab !== 'play') return;
      if (e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        handleTapNode(Number(e.key) - 1);
      } else if (e.key === ' ') {
        e.preventDefault();
        handleBeginOrReplay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, handleTapNode, handleBeginOrReplay]);

  const refreshLeaderboard = useCallback(() => {
    fetch(`/api/leaderboard?dayKey=${encodeURIComponent(dayKey)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((d: LeaderboardResponse | null) => {
        if (!d || d.type !== 'leaderboard') return;
        setLeaderboard(d.leaderboard);
        setSolvedCountToday(d.solvedCountToday);
        setCommunityStats(d.communityStats);
      })
      .catch(() => {});
  }, [dayKey]);

  const currentRing = puzzle.rings[session.ringIndex] ?? puzzle.rings[0]!;
  const shareGrid = useMemo(
    () => buildVaultShareGrid(session.ringFaults),
    [session.ringFaults]
  );

  const shareText = useMemo(() => {
    const fallbackRating = computeVaultRating(session.totalFaults, elapsedMs, session.replaysUsed);
    return formatShareComment({
      puzzleNumber: puzzle.puzzleNumber || 1,
      dayKey,
      tier: finalTier ?? fallbackRating.tier,
      score: finalScore ?? fallbackRating.score,
      totalFaults: session.totalFaults,
      elapsedMs,
      streak: Math.max(1, userStats.streak),
      shareGrid,
    });
  }, [
    session.totalFaults,
    session.replaysUsed,
    elapsedMs,
    puzzle.puzzleNumber,
    dayKey,
    finalTier,
    finalScore,
    userStats.streak,
    shareGrid,
  ]);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setShareStatus('Copied spoiler-free vault card to clipboard!');
    } catch {
      setShareStatus('Select and copy your vault card below.');
    }
  };

  const handlePostRedditComment = async () => {
    setSharing(true);
    setShareStatus(null);
    try {
      const res = await fetch('/api/share-comment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dayKey, commentText: shareText }),
      });
      const data = (await res.json()) as ShareCommentResponse;
      setShareStatus(data.message);
      if (!data.ok) {
        await navigator.clipboard.writeText(shareText).catch(() => {});
      }
    } catch {
      await navigator.clipboard.writeText(shareText).catch(() => {});
      setShareStatus('Copied card to clipboard — paste it in the comments!');
    } finally {
      setSharing(false);
    }
  };

  const tierColors: Record<RatingTier, string> = {
    'MASTER CRACKER': 'text-amber-300 border-amber-400/50 bg-amber-500/15',
    'GHOST THIEF': 'text-cyan-300 border-cyan-400/50 bg-cyan-500/15',
    'ROOKIE': 'text-emerald-300 border-emerald-400/50 bg-emerald-500/15',
  };

  return (
    <div className="min-h-screen w-full bg-slate-950 text-slate-100 flex flex-col items-center p-3 sm:p-4 select-none">
      {/* Top Bar */}
      <div className="w-full max-w-md flex items-center justify-between gap-2 mb-2.5">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="text-lg font-extrabold bg-gradient-to-r from-cyan-300 via-violet-300 to-orange-400 bg-clip-text text-transparent">
              🔐 EchoVault
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-900 text-cyan-300 border border-cyan-500/30">
              {mode === 'daily' ? `Daily #${puzzle.puzzleNumber || 1}` : `Practice #${practiceNonce}`}
            </span>
          </div>
          <div className="text-[11px] text-slate-400">
            u/{username} · 🔥 {userStats.streak}d streak · {solvedCountToday} cracked today
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => {
              const next = tab === 'play' ? 'leaderboard' : 'play';
              setTab(next);
              if (next === 'leaderboard') refreshLeaderboard();
            }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
              tab === 'leaderboard'
                ? 'bg-orange-500/20 border-orange-400 text-orange-300'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
            }`}
          >
            🏆 Ranks
          </button>
          <button
            onClick={() => setFastSpeed((f) => !f)}
            className={`px-2 py-1.5 rounded-lg text-[11px] font-mono font-bold border cursor-pointer ${
              fastSpeed
                ? 'bg-violet-500/20 border-violet-400 text-violet-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
            }`}
            title="Toggle playback speed"
          >
            {fastSpeed ? '1.4x' : '1x'}
          </button>
          <button
            onClick={() => setMuted((m) => !m)}
            className="px-2 py-1.5 rounded-lg text-xs bg-slate-900 border border-slate-700 text-slate-300 hover:border-slate-500 cursor-pointer"
            title={muted ? 'Unmute audio tones' : 'Mute audio tones'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="w-full max-w-md grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800 mb-3">
        <button
          onClick={() => {
            if (mode !== 'daily') startMode('daily');
          }}
          className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
            mode === 'daily'
              ? 'bg-[#FF4500] text-white shadow'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          📅 Daily Vault {alreadySolvedDaily ? '✓' : ''}
        </button>
        <button
          onClick={() => {
            const next = mode === 'practice' ? practiceNonce + 1 : practiceNonce;
            setPracticeNonce(next);
            startMode('practice', next, true);
          }}
          className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
            mode === 'practice'
              ? 'bg-cyan-600 text-white shadow'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          ♾️ {mode === 'practice' ? 'New Practice Vault' : 'Unlimited Practice'}
        </button>
      </div>

      {tab === 'leaderboard' ? (
        <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-100">
              🏆 Daily #{puzzle.puzzleNumber || 1} Vault Crackers
            </h2>
            <span className="text-xs text-slate-400">{dayKey}</span>
          </div>

          {/* Community Histogram */}
          <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Community Tier Distribution ({communityStats.totalClears} clears)</span>
              <span>Avg {communityStats.avgFaults} faults</span>
            </div>
            {(['MASTER CRACKER', 'GHOST THIEF', 'ROOKIE'] as const).map((tier) => {
              const count = communityStats.tierHistogram[tier] ?? 0;
              const pct =
                communityStats.totalClears > 0
                  ? Math.round((count / communityStats.totalClears) * 100)
                  : 0;
              return (
                <div key={tier} className="space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="font-semibold text-slate-200">{getTierBadge(tier)}</span>
                    <span className="font-mono text-slate-400">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        tier === 'MASTER CRACKER'
                          ? 'bg-amber-400'
                          : tier === 'GHOST THIEF'
                            ? 'bg-cyan-400'
                            : 'bg-emerald-400'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {leaderboard.length === 0 ? (
            <div className="text-center py-6 text-sm text-slate-400">
              No vaults cracked yet today — be the first Master Cracker! 🔐
            </div>
          ) : (
            <div className="space-y-1.5">
              {leaderboard.map((row, idx) => (
                <div
                  key={row.username}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                    row.username === username
                      ? 'bg-cyan-950/50 border-cyan-500/50'
                      : 'bg-slate-950/60 border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono font-bold text-slate-400 w-5">
                      {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                    </span>
                    <span className="font-semibold text-slate-100 truncate">u/{row.username}</span>
                    <span className="text-[10px] text-slate-400">
                      {row.tier === 'MASTER CRACKER'
                        ? '👑'
                        : row.tier === 'GHOST THIEF'
                          ? '🕶️'
                          : '🔓'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono shrink-0">
                    <span className="text-slate-400">
                      {row.totalFaults}f · {(row.elapsedMs / 1000).toFixed(1)}s
                    </span>
                    <span className="font-bold text-cyan-300">{row.score}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <button
            onClick={() => setTab('play')}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-100 cursor-pointer"
          >
            Back to Vault
          </button>
        </div>
      ) : (
        <div className="w-full max-w-md flex flex-col items-center gap-2.5">
          {/* HUD Strip */}
          <div className="w-full grid grid-cols-4 gap-1.5 text-center">
            <div className="rounded-xl bg-slate-900 border border-slate-800 py-1.5 px-1">
              <div className="text-[10px] uppercase text-slate-400">Ring</div>
              <div className="text-sm font-mono font-bold text-cyan-300">
                {phase === 'cracked' ? '5 / 5' : `${session.ringIndex + 1} / 5`}
              </div>
            </div>
            <div className="rounded-xl bg-slate-900 border border-slate-800 py-1.5 px-1">
              <div className="text-[10px] uppercase text-slate-400">Faults</div>
              <div
                className={`text-sm font-mono font-bold ${
                  session.totalFaults === 0
                    ? 'text-emerald-400'
                    : session.totalFaults <= 3
                      ? 'text-amber-300'
                      : 'text-rose-400'
                }`}
              >
                {session.totalFaults}
              </div>
            </div>
            <div className="rounded-xl bg-slate-900 border border-slate-800 py-1.5 px-1">
              <div className="text-[10px] uppercase text-slate-400">Time</div>
              <div className="text-sm font-mono font-bold text-slate-200">
                {(elapsedMs / 1000).toFixed(1)}s
              </div>
            </div>
            <div className="rounded-xl bg-slate-900 border border-slate-800 py-1.5 px-1">
              <div className="text-[10px] uppercase text-slate-400">Tier Pace</div>
              <div className="text-[11px] font-bold text-amber-300 truncate px-1 pt-0.5">
                {session.totalFaults === 0
                  ? 'MASTER'
                  : session.totalFaults <= 3
                    ? 'GHOST'
                    : 'ROOKIE'}
              </div>
            </div>
          </div>

          {/* 5 Escalating Rings Status Bar */}
          <div className="w-full grid grid-cols-5 gap-1.5">
            {RING_LENGTHS.map((len, idx) => {
              const crackedRing = phase === 'cracked' || idx < session.ringIndex;
              const isCurrent = phase !== 'cracked' && idx === session.ringIndex;
              const faults = session.ringFaults[idx] ?? 0;
              return (
                <div
                  key={idx}
                  className={`rounded-xl border px-1.5 py-1.5 text-center transition-colors ${
                    crackedRing
                      ? faults === 0
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                        : 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                      : isCurrent
                        ? 'bg-cyan-500/15 border-cyan-400 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.2)]'
                        : 'bg-slate-900/70 border-slate-800 text-slate-500'
                  }`}
                >
                  <div className="text-[10px] font-bold uppercase">R{idx + 1}</div>
                  <div className="text-[11px] font-mono">
                    {crackedRing ? (faults === 0 ? '✓' : `${faults}⚡`) : `${len} steps`}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 6-Node Neon Hex Pad */}
          <div
            className={`relative w-full max-w-[330px] aspect-square rounded-3xl bg-gradient-to-b from-slate-900 via-slate-950 to-slate-900 border border-slate-800 shadow-2xl overflow-hidden ${
              boardShake ? 'vault-shake border-rose-500/70' : ''
            }`}
          >
            {/* Subtle Hexagonal Guide Ring SVG */}
            <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full pointer-events-none">
              <polygon
                points="50,14 82,32 82,68 50,86 18,68 18,32"
                fill="none"
                stroke={
                  phase === 'fault_pause'
                    ? 'rgba(244,63,94,0.45)'
                    : phase === 'cracked'
                      ? 'rgba(52,211,153,0.45)'
                      : 'rgba(51,65,85,0.65)'
                }
                strokeWidth="0.7"
                strokeDasharray="2 2"
              />
              <circle
                cx="50"
                cy="50"
                r="22"
                fill="none"
                stroke="rgba(30,41,59,0.9)"
                strokeWidth="1"
              />
            </svg>

            {/* Center Vault Dial */}
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[38%] aspect-square rounded-full bg-slate-900/95 border border-slate-700/80 flex flex-col items-center justify-center text-center p-2 shadow-inner">
              {phase === 'ready' ? (
                <button
                  onClick={handleBeginOrReplay}
                  className="w-full h-full rounded-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-b from-cyan-500/20 to-violet-500/20 hover:from-cyan-500/30 hover:to-violet-500/30 border border-cyan-400/40 cursor-pointer transition-all"
                >
                  <span className="text-lg leading-none">▶</span>
                  <span className="text-[11px] font-extrabold text-cyan-200">START</span>
                  <span className="text-[9px] text-slate-400">Ring 1 (3)</span>
                </button>
              ) : phase === 'playing_cue' ? (
                <>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    Listen / Watch
                  </div>
                  <div className="text-xs font-extrabold text-slate-100 mt-0.5">
                    {currentRing.name}
                  </div>
                  <div className="flex gap-1 mt-1.5 flex-wrap justify-center max-w-[90%]">
                    {currentRing.sequence.map((_, i) => (
                      <span
                        key={i}
                        className={`w-2 h-2 rounded-full transition-all ${
                          i <= cueIndex ? 'bg-cyan-300 scale-110' : 'bg-slate-700'
                        }`}
                      />
                    ))}
                  </div>
                </>
              ) : phase === 'fault_pause' ? (
                <>
                  <div className="text-sm font-extrabold text-rose-400">FAULT!</div>
                  <div className="text-[10px] text-slate-300">Re-echoing Ring {session.ringIndex + 1}</div>
                </>
              ) : phase === 'ring_clear' ? (
                <>
                  <div className="text-sm font-extrabold text-emerald-400">UNLOCKED</div>
                  <div className="text-[10px] text-slate-300">
                    Ring {session.ringIndex + 1} Next
                  </div>
                </>
              ) : phase === 'cracked' ? (
                <>
                  <div className="text-lg leading-none">🔓</div>
                  <div className="text-[11px] font-extrabold text-emerald-300 mt-0.5">VAULT OPEN</div>
                  <div className="text-[10px] text-slate-400">
                    {session.totalFaults} faults
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    Your Turn
                  </div>
                  <div className="text-xs font-mono font-bold text-slate-100 mt-0.5">
                    {session.stepIndex} / {currentRing.sequence.length}
                  </div>
                  <div className="flex gap-1 mt-1.5 flex-wrap justify-center max-w-[90%]">
                    {currentRing.sequence.map((_, i) => (
                      <span
                        key={i}
                        className={`w-2 h-2 rounded-full transition-all ${
                          i < session.stepIndex
                            ? 'bg-emerald-400'
                            : i === session.stepIndex
                              ? 'bg-amber-300 animate-pulse'
                              : 'bg-slate-700'
                        }`}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* 6 Neon Hex Nodes */}
            {HEX_NODES.map((node, i) => {
              const pos = HEX_COORDS[i]!;
              const isLit = activeNode === node.id;
              const isFault = faultNode === node.id;
              const disabled = phase !== 'input';
              return (
                <button
                  key={node.id}
                  disabled={disabled}
                  onClick={() => handleTapNode(node.id)}
                  aria-label={`Hex Node ${node.code} ${node.note}`}
                  style={{
                    left: `${pos.x}%`,
                    top: `${pos.y}%`,
                    borderColor: isFault ? '#f43f5e' : isLit ? '#ffffff' : node.color,
                    backgroundColor: isFault
                      ? 'rgba(244, 63, 94, 0.35)'
                      : isLit
                        ? node.color
                        : 'rgba(15, 23, 42, 0.92)',
                    color: isLit ? '#020617' : node.color,
                    boxShadow: isFault
                      ? '0 0 26px rgba(244, 63, 94, 0.8)'
                      : isLit
                        ? `0 0 28px ${node.glowRgba}, 0 0 8px #ffffff`
                        : `0 0 10px rgba(15, 23, 42, 0.8)`,
                  }}
                  className={`hex-node-btn absolute -translate-x-1/2 -translate-y-1/2 w-[21%] aspect-square rounded-full border-2 flex flex-col items-center justify-center ${
                    disabled ? 'cursor-default' : 'cursor-pointer hover:brightness-125'
                  }`}
                >
                  {isLit && (
                    <span
                      style={{ borderColor: node.color }}
                      className="sonar-ripple pointer-events-none absolute inset-0 rounded-full border-2"
                    />
                  )}
                  <span className="text-lg font-black leading-none">{node.glyph}</span>
                  <span className="text-[9px] font-mono font-bold opacity-85 leading-none mt-0.5">
                    {node.code}·{node.note}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Controls or Victory Summary */}
          {phase !== 'cracked' ? (
            <div className="w-full max-w-[330px] flex items-center justify-between gap-2">
              <button
                disabled={phase !== 'input' && phase !== 'ready'}
                onClick={handleBeginOrReplay}
                className="flex-1 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-cyan-300 cursor-pointer disabled:opacity-40 disabled:cursor-default"
              >
                {phase === 'ready' ? '▶ Echo Ring 1' : '🔁 Re-Echo Ring (-25)'}
              </button>
              <button
                onClick={() => startMode(mode, practiceNonce, true)}
                className="py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-300 cursor-pointer"
              >
                ↺ Restart
              </button>
            </div>
          ) : (
            <div className="w-full max-w-[330px] rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 border border-emerald-500/40 p-3.5 space-y-2.5 shadow-xl">
              <div className="text-center space-y-1">
                <span
                  className={`inline-block text-[11px] font-extrabold tracking-wider px-3 py-0.5 rounded-full border ${tierColors[finalTier]}`}
                >
                  {getTierBadge(finalTier)}
                </span>
                <h3 className="text-base font-extrabold text-emerald-400">
                  All 5 Sonic Rings Unlocked!
                </h3>
                <p className="text-xs text-slate-300">
                  <strong className="text-cyan-300">{finalScore ?? 1500} pts</strong> ·{' '}
                  {session.totalFaults} faults · {(elapsedMs / 1000).toFixed(1)}s
                  {finalRank ? ` · Rank #${finalRank}` : ''}
                </p>
              </div>

              {/* Wordle-Style 5-Ring Emoji Grid */}
              <pre className="text-center text-sm leading-snug bg-slate-950/80 border border-slate-800 rounded-xl py-2 font-sans">
                {shareGrid}
              </pre>

              <div className="grid grid-cols-2 gap-2">
                {mode === 'daily' && (
                  <button
                    disabled={sharing}
                    onClick={handlePostRedditComment}
                    className="py-2 px-3 rounded-xl bg-[#FF4500] hover:bg-orange-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                  >
                    {sharing ? 'Posting…' : '💬 Post to Thread'}
                  </button>
                )}
                <button
                  onClick={handleCopyShare}
                  className={`${
                    mode === 'daily' ? '' : 'col-span-2'
                  } py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold cursor-pointer`}
                >
                  📋 Copy Emoji Card
                </button>
              </div>

              {shareStatus && (
                <div className="text-center text-[11px] text-cyan-300 font-medium">{shareStatus}</div>
              )}

              <button
                onClick={() => {
                  const next = practiceNonce + 1;
                  setPracticeNonce(next);
                  startMode('practice', next, true);
                }}
                className="w-full py-2 rounded-xl bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-300 text-xs font-bold cursor-pointer"
              >
                ♾️ Crack a Practice Vault
              </button>
            </div>
          )}

          <div className="text-[11px] text-slate-500 text-center">
            Tap pads or press keys <span className="font-mono text-slate-400">1–6</span> ·{' '}
            <span className="font-mono text-slate-400">Space</span> to echo · Sound optional
          </div>
        </div>
      )}
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
