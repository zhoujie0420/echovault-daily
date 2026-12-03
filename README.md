# EchoVault Daily (`echovault-elk`)

**EchoVault Daily** is a daily sonic & pattern vault-cracking puzzle built for Reddit using **Devvit Web**, **Hono**, **React 19**, **Tailwind CSS v4**, and **Redis**.

## How to Play

1. Every UTC day (`YYYY-MM-DD`) generates a deterministic **5-Ring Vault** (`3 -> 4 -> 5 -> 6 -> 7` steps) on a neon **6-Node Hex Pad**.
2. Watch and listen to each ring's harmonic sequence (pure Web Audio API synthesis paired with vivid visual pulse cues so **sound is completely optional**).
3. Tap the hex nodes (or press keys `1`–`6`) in the exact sequence to unlock all 5 rings with as few faults and replays as possible.
4. Earn your daily rating tier:
   - **👑 MASTER CRACKER**: `0` faults
   - **🕶️ GHOST THIEF**: `1–3` faults
   - **🔓 ROOKIE**: `4+` faults
5. Share your spoiler-free 5-row Wordle-style emoji staircase directly to the Reddit comment thread or clipboard, and climb the daily Redis leaderboard.

## Architecture

- `src/shared/puzzle.ts` — Deterministic daily puzzle generator (`echovault-v1:YYYY-MM-DD`), 5-ring step state machine, fault handling, rating tier & score engine, and Wordle-style share formatter.
- `src/shared/api.ts` — Shared client/server API contracts.
- `src/server/` — Hono + `@devvit/web/server` backend with `/api/init`, `/api/complete`, `/api/leaderboard`, and `/api/share-comment` backed by Devvit Redis (streaks, daily solves, leaderboard, and community tier histogram).
- `src/client/` — `splash.tsx` inline Reddit feed card and `game.tsx` expanded interactive hex vault + Web Audio synthesizer.
- `tests/puzzle.test.ts` — `node:test` unit tests for puzzle determinism, step progression, fault handling, rating tiers, and share formatting.

## Local Development & Verification

```bash
npm install
npm test
npm run test:types
npm run lint
npm run build
```

## Devvit Deployment

```bash
npx devvit upload
```

## License

MIT License — Copyright (c) 2026 Jie Zhou
