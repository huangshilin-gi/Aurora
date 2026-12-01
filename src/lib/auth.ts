import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { getDatabasePool } from '@/lib/database';

const sessionCookieName = 'aurora_session';
const sessionDurationMs = 14 * 24 * 60 * 60 * 1000;
const passwordHashBytes = 64;
const passwordScryptCost = 16_384;

export type AuthenticatedUser = {
  id: string;
  username: string;
  account: string;
};

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, passwordHashBytes, {
      N: passwordScryptCost,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    }, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(Buffer.from(derivedKey));
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derivePasswordKey(password, salt);
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [algorithm, encodedSalt, encodedKey, extra] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !encodedSalt || !encodedKey || extra !== undefined) return false;

  const salt = Buffer.from(encodedSalt, 'base64url');
  const expectedKey = Buffer.from(encodedKey, 'base64url');
  if (salt.length !== 16 || expectedKey.length !== passwordHashBytes) return false;

  const actualKey = await derivePasswordKey(password, salt);
  return timingSafeEqual(expectedKey, actualKey);
}

export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const tokenHash = createHash('sha256').update(token).digest('hex');
  const result = await getDatabasePool().query<AuthenticatedUser>(
    `SELECT users.id::text AS id, users.username, users.account
     FROM auth_sessions AS sessions
     INNER JOIN users ON users.id = sessions.user_id
     WHERE sessions.token_hash = $1 AND sessions.expires_at > NOW()`,
    [tokenHash],
  );
  return result.rows[0] ?? null;
}

export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + sessionDurationMs);

  await getDatabasePool().query('DELETE FROM auth_sessions WHERE expires_at <= NOW()');
  await getDatabasePool().query(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), userId, tokenHash, expiresAt],
  );

  const cookieStore = await cookies();
  cookieStore.set(sessionCookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName)?.value;

  try {
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      await getDatabasePool().query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]);
    }
  } finally {
    cookieStore.set(sessionCookieName, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  }
}
