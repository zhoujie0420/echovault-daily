import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  CommunityStats,
  CompleteVaultRequest,
  CompleteVaultResponse,
  DailyCompletion,
  InitResponse,
  LeaderboardEntry,
  LeaderboardResponse,
  ShareCommentRequest,
  ShareCommentResponse,
  UserStats,
} from '../../shared/api';
import {
  computeVaultRating,
  getPuzzleNumber,
  getUtcDayKey,
  RING_LENGTHS,
  type RatingTier,
} from '../../shared/puzzle';

type ErrorResponse = {
  status: 'error';
  message: string;
};

export const api = new Hono();

function prevDayKey(dayKey: string): string {
  const parts = dayKey.split('-').map(Number);
  const ts = Date.UTC(parts[0] ?? 2026, (parts[1] ?? 11) - 1, parts[2] ?? 15) - 86_400_000;
  return getUtcDayKey(new Date(ts));
}

async function loadUserStats(username: string): Promise<UserStats> {
  const raw = await redis.hGetAll(`ev:user:${username}`);
  return {
    streak: Number(raw?.streak ?? 0),
    bestStreak: Number(raw?.bestStreak ?? 0),
    totalSolved: Number(raw?.totalSolved ?? 0),
    masterCracks: Number(raw?.masterCracks ?? 0),
    lastPlayedDay: raw?.lastPlayedDay || null,
  };
}

async function loadLeaderboard(dayKey: string): Promise<LeaderboardEntry[]> {
  const top = await redis.zRange(`ev:lb:${dayKey}`, 0, 9, {
    by: 'rank',
    reverse: true,
  });
  if (!top || top.length === 0) return [];

  const metaAll = await redis.hGetAll(`ev:lbmeta:${dayKey}`);
  return top.map((entry) => {
    let meta: Partial<LeaderboardEntry> = {};
    const raw = metaAll?.[entry.member];
    if (raw) {
      try {
        meta = JSON.parse(raw) as Partial<LeaderboardEntry>;
      } catch {
        // ignore malformed metadata
      }
    }
    return {
      username: entry.member,
      score: Math.round(entry.score),
      tier: meta.tier ?? 'ROOKIE',
      totalFaults: meta.totalFaults ?? 0,
      elapsedMs: meta.elapsedMs ?? 0,
      stars: meta.stars ?? 1,
    };
  });
}

async function loadCommunityStats(dayKey: string): Promise<CommunityStats> {
  const raw = await redis.hGetAll(`ev:hist:${dayKey}`);
  const master = Number(raw?.master ?? 0);
  const ghost = Number(raw?.ghost ?? 0);
  const rookie = Number(raw?.rookie ?? 0);
  const totalClears = Number(raw?.totalClears ?? master + ghost + rookie);
  const totalFaultsSum = Number(raw?.totalFaultsSum ?? 0);
  const avgFaults = totalClears > 0 ? Number((totalFaultsSum / totalClears).toFixed(1)) : 0;

  return {
    totalClears,
    avgFaults,
    tierHistogram: {
      'MASTER CRACKER': master,
      'GHOST THIEF': ghost,
      'ROOKIE': rookie,
    },
  };
}

function tierFieldKey(tier: RatingTier): 'master' | 'ghost' | 'rookie' {
  if (tier === 'MASTER CRACKER') return 'master';
  if (tier === 'GHOST THIEF') return 'ghost';
  return 'rookie';
}

api.get('/init', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'postId is required but missing from context' },
      400
    );
  }

  try {
    const dayKey = getUtcDayKey();
    const puzzleNumber = getPuzzleNumber(dayKey);
    const username = (await reddit.getCurrentUsername()) ?? 'redditor';

    const [userStats, todayRaw, solvedCountRaw, leaderboard, communityStats] = await Promise.all([
      loadUserStats(username),
      redis.get(`ev:done:${dayKey}:${username}`),
      redis.zCard(`ev:lb:${dayKey}`),
      loadLeaderboard(dayKey),
      loadCommunityStats(dayKey),
    ]);

    let todayCompletion: DailyCompletion | null = null;
    if (todayRaw) {
      try {
        todayCompletion = JSON.parse(todayRaw) as DailyCompletion;
      } catch {
        todayCompletion = null;
      }
    }

    return c.json<InitResponse>({
      type: 'init',
      postId,
      username,
      dayKey,
      puzzleNumber,
      solvedCountToday: Number(solvedCountRaw ?? 0),
      userStats,
      todayCompletion,
      leaderboard,
      communityStats,
    });
  } catch (error) {
    console.error('API Init Error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Initialization failed',
      },
      500
    );
  }
});

api.post('/complete', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }

  try {
    const body = (await c.req.json()) as CompleteVaultRequest;
    const dayKey = body.dayKey || getUtcDayKey();
    const username = (await reddit.getCurrentUsername()) ?? 'redditor';

    const totalFaults = Math.max(0, Math.min(200, Math.round(Number(body.totalFaults) || 0)));
    const elapsedMs = Math.max(
      500,
      Math.min(3_600_000, Math.round(Number(body.elapsedMs) || 1000))
    );
    const replaysUsed = Math.max(0, Math.min(100, Math.round(Number(body.replaysUsed) || 0)));
    const ringFaults = RING_LENGTHS.map((_, idx) =>
      Math.max(0, Math.min(99, Math.round(Number(body.ringFaults?.[idx]) || 0)))
    );

    const { tier, stars, score } = computeVaultRating(totalFaults, elapsedMs, replaysUsed);

    const existingRaw = await redis.get(`ev:done:${dayKey}:${username}`);
    const stats = await loadUserStats(username);

    let finalScore = score;
    let finalTier = tier;
    let finalStars = stars;

    if (!existingRaw) {
      const yesterday = prevDayKey(dayKey);
      const nextStreak =
        stats.lastPlayedDay === yesterday
          ? stats.streak + 1
          : stats.lastPlayedDay === dayKey
            ? Math.max(1, stats.streak)
            : 1;
      const nextBest = Math.max(stats.bestStreak, nextStreak);
      const nextTotal = stats.totalSolved + 1;
      const nextMasters = stats.masterCracks + (tier === 'MASTER CRACKER' ? 1 : 0);

      const completion: DailyCompletion = {
        score,
        tier,
        stars,
        totalFaults,
        ringFaults,
        elapsedMs,
        replaysUsed,
        shareGrid: body.shareGrid ?? '',
      };

      const field = tierFieldKey(tier);
      await Promise.all([
        redis.hSet(`ev:user:${username}`, {
          streak: String(nextStreak),
          bestStreak: String(nextBest),
          totalSolved: String(nextTotal),
          masterCracks: String(nextMasters),
          lastPlayedDay: dayKey,
        }),
        redis.set(`ev:done:${dayKey}:${username}`, JSON.stringify(completion)),
        redis.zAdd(`ev:lb:${dayKey}`, { member: username, score }),
        redis.hSet(`ev:lbmeta:${dayKey}`, {
          [username]: JSON.stringify({ tier, totalFaults, elapsedMs, stars }),
        }),
        redis.hIncrBy(`ev:hist:${dayKey}`, field, 1),
        redis.hIncrBy(`ev:hist:${dayKey}`, 'totalClears', 1),
        redis.hIncrBy(`ev:hist:${dayKey}`, 'totalFaultsSum', totalFaults),
      ]);
    } else {
      try {
        const parsed = JSON.parse(existingRaw) as DailyCompletion;
        finalScore = parsed.score;
        finalTier = parsed.tier;
        finalStars = parsed.stars;
      } catch {
        // ignore malformed existing completion
      }
    }

    const [updatedStats, leaderboard, solvedCountRaw, communityStats] = await Promise.all([
      loadUserStats(username),
      loadLeaderboard(dayKey),
      redis.zCard(`ev:lb:${dayKey}`),
      loadCommunityStats(dayKey),
    ]);

    const rankIdx = leaderboard.findIndex((e) => e.username === username);
    const rank = rankIdx >= 0 ? rankIdx + 1 : Math.max(1, Number(solvedCountRaw ?? 1));

    return c.json<CompleteVaultResponse>({
      type: 'complete',
      score: finalScore,
      tier: finalTier,
      stars: finalStars,
      rank,
      solvedCountToday: Number(solvedCountRaw ?? 1),
      userStats: updatedStats,
      leaderboard,
      communityStats,
    });
  } catch (error) {
    console.error('API Complete Error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Vault completion failed',
      },
      500
    );
  }
});

api.get('/leaderboard', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }

  try {
    const dayKey = c.req.query('dayKey') || getUtcDayKey();
    const [leaderboard, solvedCountRaw, communityStats] = await Promise.all([
      loadLeaderboard(dayKey),
      redis.zCard(`ev:lb:${dayKey}`),
      loadCommunityStats(dayKey),
    ]);

    return c.json<LeaderboardResponse>({
      type: 'leaderboard',
      dayKey,
      solvedCountToday: Number(solvedCountRaw ?? 0),
      leaderboard,
      communityStats,
    });
  } catch (error) {
    console.error('API Leaderboard Error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Leaderboard fetch failed',
      },
      500
    );
  }
});

api.post('/share-comment', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>({ status: 'error', message: 'postId is required' }, 400);
  }

  try {
    const body = (await c.req.json()) as ShareCommentRequest;
    const text = (body.commentText ?? '').trim().slice(0, 1200);
    if (!text) {
      return c.json<ShareCommentResponse>(
        { type: 'share-comment', ok: false, message: 'Comment text is empty.' },
        400
      );
    }

    const comment = await reddit.submitComment({
      id: postId,
      text,
      runAs: 'USER',
    });

    return c.json<ShareCommentResponse>({
      type: 'share-comment',
      ok: true,
      commentId: comment.id,
      message: 'Posted your spoiler-free vault card to the thread!',
    });
  } catch (error) {
    console.error('Share comment failed:', error);
    return c.json<ShareCommentResponse>({
      type: 'share-comment',
      ok: false,
      message: 'Could not auto-post comment — copied to clipboard instead!',
    });
  }
});
