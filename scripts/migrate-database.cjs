const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

function loadEnvironmentFiles() {
  if (typeof process.loadEnvFile !== 'function') return;
  for (const fileName of ['.env.local', '.env']) {
    const filePath = path.join(__dirname, '..', fileName);
    if (fs.existsSync(filePath)) process.loadEnvFile(filePath);
  }
}

function getLocalDatabaseUrl() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is missing.');

  const url = new URL(connectionString);
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw new Error('DATABASE_URL must use PostgreSQL.');
  if (url.hostname !== '127.0.0.1' || (url.port !== '5432' && url.port !== '15432') || databaseName !== 'aurora_sql') {
    throw new Error('DATABASE_URL must use 127.0.0.1:5432/aurora_sql or 127.0.0.1:15432/aurora_sql.');
  }
  if (url.searchParams.has('sslmode') && url.searchParams.get('sslmode') !== 'disable') {
    throw new Error('Remove sslmode from DATABASE_URL. The loopback connection does not use PostgreSQL SSL.');
  }

  return connectionString;
}

async function migrate() {
  let client;
  let transactionStarted = false;

  try {
    loadEnvironmentFiles();
    client = new Client({ connectionString: getLocalDatabaseUrl(), ssl: false, connectionTimeoutMillis: 5000 });
    await client.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const migrationDirectory = path.join(__dirname, '..', 'migrations');
    const migrationFiles = fs.readdirSync(migrationDirectory)
      .filter((fileName) => /^\d{4}_[a-z0-9_-]+\.sql$/.test(fileName))
      .sort();
    const applied = await client.query('SELECT name FROM schema_migrations');
    const appliedNames = new Set(applied.rows.map((row) => row.name));

    for (const fileName of migrationFiles) {
      if (appliedNames.has(fileName)) continue;

      if (fileName === '0001_initial.sql') {
        const existingTables = await client.query(`
          SELECT
            to_regclass('public.canvases') IS NOT NULL AS canvases,
            to_regclass('public.creation_generations') IS NOT NULL AS creations,
            to_regclass('public.canvas_assets') IS NOT NULL AS assets
        `);
        const baselineAlreadyExists = Object.values(existingTables.rows[0]).every(Boolean);
        if (baselineAlreadyExists) {
          await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [fileName]);
          process.stdout.write(`Recorded ${fileName} as already applied.\n`);
          continue;
        }
      }

      const migration = fs.readFileSync(path.join(migrationDirectory, fileName), 'utf8');
      await client.query(migration);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [fileName]);
      process.stdout.write(`Applied ${fileName}.\n`);
    }

    await client.query('COMMIT');
    transactionStarted = false;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
    const details = error instanceof Error ? error.message.toLowerCase() : '';
    if (transactionStarted && client) await client.query('ROLLBACK').catch(() => {});
    const messages = {
      '28000': 'PostgreSQL rejected the configured role, database, or connection source (SQLSTATE 28000).',
      '28P01': 'PostgreSQL rejected the configured password (SQLSTATE 28P01).',
      '3D000': 'The configured PostgreSQL database does not exist (SQLSTATE 3D000).',
      '42501': 'The role connected but does not have permission to create tables (SQLSTATE 42501).',
    };
    let authorizationMessage;
    if (code === '28000' && details.includes('no pg_hba.conf entry')) {
      authorizationMessage = 'PostgreSQL rejected the connection under its existing host-based access rules (SQLSTATE 28000).';
    } else if (code === '28000' && (details.includes('role') || details.includes('user'))) {
      authorizationMessage = 'PostgreSQL rejected the configured login role (SQLSTATE 28000).';
    }
    const message = authorizationMessage ?? messages[code] ?? `Database migration failed${code ? ` (${code})` : ''}. Check DATABASE_URL and the local database port.`;
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

void migrate();
