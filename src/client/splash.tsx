import './index.css';

import { context, requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InitResponse } from '../shared/api';
import {
  getPuzzleNumber,
  getTierBadge,
  getUtcDayKey,
  HEX_NODES,
} from '../shared/puzzle';

const PREVIEW_COORDS = [
  { x: 50, y: 14 },
  { x: 82, y: 32 },
  { x: 82, y: 68 },
  { x: 50, y: 86 },
  { x: 18, y: 68 },
  { x: 18, y: 32 },
] as const;

export const Splash = () => {
  const [data, setData] = useState<InitResponse | null>(null);
  const [pulseIdx, setPulseIdx] = useState(0);

  useEffect(() => {
    let active = true;
    fetch('/api/init')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: InitResponse | null) => {
        if (active && d && d.type === 'init') setData(d);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setPulseIdx((prev) => (prev + 1) % HEX_NODES.length);
    }, 650);
    return () => window.clearInterval(id);
  }, []);

  const dayKey = data?.dayKey ?? getUtcDayKey();
  const puzzleNumber = data?.puzzleNumber ?? getPuzzleNumber(dayKey);
  const username = data?.username ?? context.username ?? 'redditor';
  const streak = data?.userStats.streak ?? 0;
  const solvedToday = data?.solvedCountToday ?? 0;
  const completed = data?.todayCompletion ?? null;

  return (
    <div className="min-h-screen w-full bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-2.5 relative overflow-hidden">
      <div className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-96 h-96 rounded-full bg-cyan-500/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 right-1/4 w-80 h-80 rounded-full bg-violet-500/15 blur-3xl" />

      <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 backdrop-blur-md p-3.5 shadow-2xl flex flex-col items-center gap-2.5">
        <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider uppercase text-cyan-300 bg-cyan-950/60 border border-cyan-500/30 px-2.5 py-0.5 rounded-full">
          <span>🔐 Daily Vault #{puzzleNumber}</span>
          <span className="text-slate-500">•</span>
          <span className="text-slate-300">{dayKey}</span>
        </div>

        <div className="text-center space-y-0.5">
          <h1 className="text-2xl font-extrabold tracking-tight bg-gradient-to-r from-cyan-300 via-violet-300 to-orange-400 bg-clip-text text-transparent">
            EchoVault Daily
          </h1>
          <p className="text-xs text-slate-400">
            Watch &amp; hear the 5 harmonic rings on the{' '}
            <span className="text-cyan-300 font-semibold">6-Node Hex Pad</span>. Sound optional.
          </p>
        </div>

        {/* Mini Animated 6-Node Hex Vault Preview */}
        <div className="relative w-32 h-32 rounded-2xl bg-slate-950/85 border border-slate-800 flex items-center justify-center">
          <div className="w-10 h-10 rounded-full border border-slate-700 bg-slate-900 flex items-center justify-center text-[11px] font-bold text-slate-300">
            5 RINGS
          </div>
          {HEX_NODES.map((node, i) => {
            const pos = PREVIEW_COORDS[i]!;
            const lit = i === pulseIdx;
            return (
              <div
                key={node.id}
                style={{
                  left: `${pos.x}%`,
                  top: `${pos.y}%`,
                  borderColor: lit ? node.color : '#334155',
                  color: lit ? '#ffffff' : node.color,
                  backgroundColor: lit ? node.color : '#0f172a',
                  boxShadow: lit ? `0 0 16px ${node.glowRgba}` : 'none',
                }}
                className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border flex items-center justify-center text-xs font-bold transition-all duration-200"
              >
                {node.glyph}
              </div>
            );
          })}
        </div>

        {/* Stats Strip */}
        <div className="w-full grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-slate-950/70 border border-slate-800 py-1.5 px-1">
            <div className="text-[10px] text-slate-400">Agent</div>
            <div className="text-xs font-bold text-slate-100 truncate px-1">u/{username}</div>
          </div>
          <div className="rounded-xl bg-slate-950/70 border border-slate-800 py-1.5 px-1">
            <div className="text-[10px] text-slate-400">Streak</div>
            <div className="text-xs font-extrabold text-orange-400">🔥 {streak}d</div>
          </div>
          <div className="rounded-xl bg-slate-950/70 border border-slate-800 py-1.5 px-1">
            <div className="text-[10px] text-slate-400">Cracked Today</div>
            <div className="text-xs font-extrabold text-cyan-400">{solvedToday}</div>
          </div>
        </div>

        <button
          className="w-full py-2.5 px-5 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-[#FF4500] to-orange-500 hover:from-orange-500 hover:to-amber-500 shadow-lg shadow-orange-600/30 cursor-pointer transition-all active:scale-[0.98]"
          onClick={(e) => requestExpandedMode(e.nativeEvent, 'game')}
        >
          {completed
            ? `View Result (${getTierBadge(completed.tier)}) & Practice`
            : `🔐 Crack Daily Vault #${puzzleNumber}`}
        </button>

        {data && data.leaderboard.length > 0 && (
          <div className="w-full rounded-xl bg-slate-950/60 border border-slate-800/80 p-2.5 text-xs">
            <div className="text-slate-400 font-semibold mb-1.5 flex justify-between">
              <span>🏆 Today&apos;s Top Vault Crackers</span>
              <span>Score</span>
            </div>
            <div className="space-y-1">
              {data.leaderboard.slice(0, 3).map((row, i) => (
                <div key={row.username} className="flex justify-between items-center text-slate-200">
                  <span className="truncate">
                    {i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'} u/{row.username}
                  </span>
                  <span className="font-mono text-cyan-300 font-semibold">
                    {row.score} pts ({row.totalFaults}f)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
