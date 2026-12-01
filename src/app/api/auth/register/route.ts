import { randomUUID } from 'node:crypto';
import { initialPoints } from '@/features/points/pricing';
import { createSession, hashPassword } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { isRecord } from '@/lib/database-records';

export const runtime = 'nodejs';

const invitationCode = '9999';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordPattern = /^[A-Za-z0-9]{8,128}$/;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请填写有效的注册信息。' }, { status: 400 });
  }

  const account = isRecord(body) && typeof body.account === 'string' ? body.account.trim().toLowerCase() : '';
  const password = isRecord(body) && typeof body.password === 'string' ? body.password : '';
  const submittedInvitationCode = isRecord(body) && typeof body.invitationCode === 'string'
    ? body.invitationCode.trim()
    : '';

  if (account.length > 254 || !emailPattern.test(account)) {
    return Response.json({ error: '请输入有效的邮箱地址。' }, { status: 400 });
  }
  if (!passwordPattern.test(password) || !/[A-Za-z]/.test(password)) {
    return Response.json({ error: '密码须为至少 8 位的英文字母和数字组合，并包含至少一个英文字母。' }, { status: 400 });
  }
  if (submittedInvitationCode !== invitationCode) {
    return Response.json({ error: '邀请码不正确。' }, { status: 400 });
  }

  const id = randomUUID();
  const username = account.split('@')[0].slice(0, 64) || 'user';

  try {
    const passwordHash = await hashPassword(password);
    const pool = getDatabasePool();
    const client = await pool.connect();
    let user: { id: string; username: string; account: string };

    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE users IN EXCLUSIVE MODE');
      const existingUsers = await client.query<{ has_users: boolean }>('SELECT EXISTS (SELECT 1 FROM users) AS has_users');
      const inserted = await client.query<{ id: string; username: string; account: string }>(
        `INSERT INTO users (id, username, account, password_hash, invitation_code, created_at_ms, points)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id::text AS id, username, account`,
        [id, username, account, passwordHash, invitationCode, Date.now(), initialPoints],
      );
      user = inserted.rows[0];

      if (!existingUsers.rows[0].has_users) {
        for (const table of ['canvases', 'creation_generations', 'canvas_assets']) {
          await client.query(`UPDATE ${table} SET owner_id = $1 WHERE owner_id = 'admin'`, [id]);
        }
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    await createSession(user.id);
    return Response.json({ user }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
    if (code === '23505') return Response.json({ error: '这个邮箱已经注册。' }, { status: 409 });
    return databaseErrorResponse(error);
  }
}
