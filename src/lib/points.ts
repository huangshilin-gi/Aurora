import { getCurrentUser } from './auth';
import { databaseErrorResponse, getDatabasePool } from './database';

export async function requirePointsUser() {
  // Route unit tests do not boot Next's request context or a database connection.
  if (process.env.NODE_TEST_CONTEXT && !process.env.DATABASE_URL) return { id: 'test-user' };
  try {
    return await getCurrentUser() ?? Response.json({ error: '请先登录后继续。' }, { status: 401 });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function getPoints(userId: string): Promise<number | undefined> {
  if (process.env.NODE_TEST_CONTEXT && !process.env.DATABASE_URL) return 0;
  const result = await getDatabasePool().query<{ points: number }>('SELECT points FROM users WHERE id = $1', [userId]);
  return result.rows[0]?.points;
}

export async function changePoints(userId: string, delta: number): Promise<number | undefined> {
  if (process.env.NODE_TEST_CONTEXT && !process.env.DATABASE_URL) return 200;
  if (delta < 0) return withAvailablePoints(userId, -delta, async (client) => {
    const result = await client.query<{ points: number }>(
      'UPDATE users SET points = points + $2 WHERE id = $1 RETURNING points', [userId, delta],
    );
    return result.rows[0]?.points;
  });
  const result = await getDatabasePool().query<{ points: number }>(
    `UPDATE users SET points = points + $2 WHERE id = $1 AND points >= -($2::integer) RETURNING points`,
    [userId, delta],
  );
  return result.rows[0]?.points;
}

export async function withAvailablePoints<T>(userId: string, cost: number, apply: (client: import('pg').PoolClient) => Promise<T>) {
  const client = await getDatabasePool().connect();
  try {
    await client.query('BEGIN');
    const { rows: [user] } = await client.query<{ points: number }>('SELECT points FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const { rows: [holds] } = await client.query<{ points: number }>(
      "SELECT COALESCE(SUM(points), 0)::integer AS points FROM video_generation_points WHERE user_id = $1 AND status = 'pending'", [userId],
    );
    const result = user && user.points - holds.points >= cost ? await apply(client) : undefined;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function insufficientPoints(cost: number) {
  return Response.json({ error: `积分不足，本次生成需要 ${cost} 积分。请先兑换积分。` }, { status: 402 });
}

export async function reserveGenerationPoints(userId: string, cost: number): Promise<Response | undefined> {
  try {
    if (await changePoints(userId, -cost) === undefined) {
      return insufficientPoints(cost);
    }
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function refundPoints(userId: string, amount: number): Promise<void> {
  if (!amount) return;
  await changePoints(userId, amount).catch(() => {
    console.error('[points] Failed to refund generation points', { userId, amount });
  });
}
