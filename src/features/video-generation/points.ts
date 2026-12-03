import { getDatabasePool } from '@/lib/database';
import { withAvailablePoints } from '@/lib/points';
import type { VideoTask } from './types';

const withoutDatabase = () => Boolean(process.env.NODE_TEST_CONTEXT && !process.env.DATABASE_URL);
export const isTrackedVideoTask = (id: string) => id.startsWith('aurora-');

export async function holdVideoPoints(id: string, userId: string, cost: number) {
  if (withoutDatabase()) return true;
  return withAvailablePoints(userId, cost, async (client) => {
    await client.query('INSERT INTO video_generation_points (id, user_id, points) VALUES ($1, $2, $3)', [id, userId, cost]);
    return true;
  });
}

export async function linkVideoTask(id: string, providerId: string) {
  if (!withoutDatabase()) await getDatabasePool().query('UPDATE video_generation_points SET provider_task_id = $2 WHERE id = $1', [id, providerId]);
}

export async function getTrackedVideoTask(id: string, userId: string) {
  const result = await getDatabasePool().query<{ provider_task_id: string; points: number }>(
    'SELECT provider_task_id, points FROM video_generation_points WHERE id = $1 AND user_id = $2', [id, userId],
  );
  return result.rows[0];
}

export async function settleVideoPoints(id: string, status: 'succeeded' | 'failed') {
  if (withoutDatabase()) return;
  await getDatabasePool().query(`
    WITH settled AS (
      UPDATE video_generation_points SET status = $2
      WHERE id = $1 AND status = 'pending' RETURNING user_id, points
    )
    UPDATE users SET points = users.points - settled.points
    FROM settled WHERE users.id = settled.user_id AND $2 = 'succeeded'
  `, [id, status]);
}

export async function reportVideoTask(task: VideoTask, id: string, points: number): Promise<VideoTask> {
  if (task.status === 'succeeded' && !task.videoUrl) task = { ...task, status: 'failed', error: '任务未返回可播放的视频。' };
  if (task.status === 'succeeded' || task.status === 'failed') await settleVideoPoints(id, task.status);
  return { ...task, id: withoutDatabase() ? task.id : `aurora-${id}`, ...(task.status === 'succeeded' ? { pointsSpent: points } : {}) };
}
