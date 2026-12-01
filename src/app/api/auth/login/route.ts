import { createSession, verifyPassword } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { isRecord } from '@/lib/database-records';

export const runtime = 'nodejs';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请填写有效的登录信息。' }, { status: 400 });
  }

  const account = isRecord(body) && typeof body.account === 'string' ? body.account.trim().toLowerCase() : '';
  const password = isRecord(body) && typeof body.password === 'string' ? body.password : '';
  if (account.length > 254 || !emailPattern.test(account) || !password || password.length > 128) {
    return Response.json({ error: '邮箱或密码错误，请检查后重试。' }, { status: 400 });
  }

  try {
    const result = await getDatabasePool().query<{
      id: string;
      username: string;
      account: string;
      password_hash: string;
    }>(
      `SELECT id::text AS id, username, account, password_hash
       FROM users WHERE account = $1`,
      [account],
    );
    const user = result.rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return Response.json({ error: '邮箱或密码错误，请检查后重试。' }, { status: 401 });
    }

    const publicUser = { id: user.id, username: user.username, account: user.account };
    await createSession(user.id);
    return Response.json({ user: publicUser }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
