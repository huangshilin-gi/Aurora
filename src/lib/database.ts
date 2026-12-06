import { Pool } from 'pg';

const databasePoolKey = '__auroraLocalDatabasePool';
type GlobalWithDatabasePool = typeof globalThis & { [databasePoolKey]?: Pool };

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

function getLocalDatabaseUrl() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new DatabaseConfigurationError('DATABASE_URL is not configured.');

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new DatabaseConfigurationError('DATABASE_URL is invalid.');
  }

  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if ((url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') || url.hostname !== '127.0.0.1'
    || (url.port !== '5432' && url.port !== '15432') || databaseName !== 'aurora_sql') {
    throw new DatabaseConfigurationError('DATABASE_URL must use 127.0.0.1:5432/aurora_sql or 127.0.0.1:15432/aurora_sql.');
  }
  if (url.searchParams.has('sslmode') && url.searchParams.get('sslmode') !== 'disable') {
    throw new DatabaseConfigurationError('Remove sslmode from DATABASE_URL. The loopback connection does not use PostgreSQL SSL.');
  }

  return connectionString;
}

export function getDatabasePool() {
  const globalWithPool = globalThis as GlobalWithDatabasePool;
  if (!globalWithPool[databasePoolKey]) {
    globalWithPool[databasePoolKey] = new Pool({
      connectionString: getLocalDatabaseUrl(),
      ssl: false,
      max: 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      application_name: 'aurora-local-dev',
    });
  }
  return globalWithPool[databasePoolKey]!;
}

export function databaseErrorResponse(error: unknown) {
  if (error instanceof DatabaseConfigurationError) {
    return Response.json({ error: 'Database configuration is invalid. Check DATABASE_URL.' }, { status: 503 });
  }

  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
  console.error('[database] Request failed', code ? { code } : { error: 'unknown' });

  if (code === '23505') return Response.json({ error: 'A record with this ID already exists.' }, { status: 409 });
  if (code === '42P01' || code === '42703') {
    return Response.json({ error: 'Database schema is outdated. Run npm run db:migrate.' }, { status: 503 });
  }
  if (code === '22P02' || code === '23502' || code === '23514' || code === '22023') {
    return Response.json({ error: 'The record is invalid.' }, { status: 400 });
  }
  if (code === '28000') return Response.json({ error: 'PostgreSQL rejected the configured login role or connection rule.' }, { status: 503 });
  if (code === '28P01') return Response.json({ error: 'PostgreSQL rejected the configured password.' }, { status: 503 });
  return Response.json({ error: 'PostgreSQL is unavailable. Check DATABASE_URL and the local database port.' }, { status: 503 });
}
