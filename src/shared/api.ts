import type { RatingTier } from './puzzle';

export type LeaderboardEntry = {
  username: string;
  score: number;
  tier: RatingTier;
  totalFaults: number;
  elapsedMs: number;
  stars: number;
};

export type CommunityStats = {
  totalClears: number;
  avgFaults: number;
  tierHistogram: Record<RatingTier, number>;
};

export type UserStats = {
  streak: number;
  bestStreak: number;
  totalSolved: number;
  masterCracks: number;
  lastPlayedDay: string | null;
};

export type DailyCompletion = {
  score: number;
  tier: RatingTier;
  stars: number;
  totalFaults: number;
  ringFaults: number[];
  elapsedMs: number;
  replaysUsed: number;
  shareGrid: string;
};

export type InitResponse = {
  type: 'init';
  postId: string;
  username: string;
  dayKey: string;
  puzzleNumber: number;
  solvedCountToday: number;
  userStats: UserStats;
  todayCompletion: DailyCompletion | null;
  leaderboard: LeaderboardEntry[];
  communityStats: CommunityStats;
};

export type CompleteVaultRequest = {
  dayKey: string;
  totalFaults: number;
  ringFaults: number[];
  elapsedMs: number;
  replaysUsed: number;
  shareGrid: string;
};

export type CompleteVaultResponse = {
  type: 'complete';
  score: number;
  tier: RatingTier;
  stars: number;
  rank: number;
  solvedCountToday: number;
  userStats: UserStats;
  leaderboard: LeaderboardEntry[];
  communityStats: CommunityStats;
};

export type LeaderboardResponse = {
  type: 'leaderboard';
  dayKey: string;
  solvedCountToday: number;
  leaderboard: LeaderboardEntry[];
  communityStats: CommunityStats;
};

export type ShareCommentRequest = {
  dayKey: string;
  commentText: string;
};

export type ShareCommentResponse = {
  type: 'share-comment';
  ok: boolean;
  commentId?: string;
  message: string;
};
