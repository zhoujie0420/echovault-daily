import { reddit } from '@devvit/web/server';
import { getPuzzleNumber, getUtcDayKey } from '../../shared/puzzle';

export const createPost = async () => {
  const dayKey = getUtcDayKey();
  const num = getPuzzleNumber(dayKey);
  return await reddit.submitCustomPost({
    title: `🔐 EchoVault Daily #${num} — Crack the 5 Sonic Rings! (${dayKey})`,
  });
};
