// LOCAL DEVELOPMENT ONLY: runs SQL files against DATABASE_URL from .env.local, and only when that URL
// points at a local Postgres (127.0.0.1 / localhost). Each file is sent as one simple query, the same
// way the n8n "DB Migrations" workflows send a migration.
//
//   node db/dev/run-sql.mjs db/dev/base-schema.sql db/migrations/001_phase1.sql ...
//   node db/dev/run-sql.mjs --migrate     base schema + every migration not yet in schema_migrations
//                                         (003, 004 and 005 always: they are idempotent) + db/dev/seed-sales.sql

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function databaseUrl() {
  const env = readFileSync(resolve(repo, '.env.local'), 'utf8');
  const line = env.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('DATABASE_URL is missing in .env.local');
  const value = line.slice('DATABASE_URL='.length).trim();
  const host = new URL(value).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`Refusing to run: DATABASE_URL host is ${host}, not a local database.`);
  }
  return value;
}

async function recorded(client) {
  const { rows } = await client.query(
    `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok`,
  );
  if (!rows[0].ok) return new Set();
  const res = await client.query('SELECT version FROM schema_migrations');
  return new Set(res.rows.map((r) => r.version));
}

async function main() {
  const args = process.argv.slice(2);
  const client = new pg.Client({ connectionString: databaseUrl(), application_name: 'crm-dev-run-sql' });
  await client.connect();
  try {
    let files = args;
    if (args[0] === '--migrate') {
      const done = await recorded(client);
      files = ['db/dev/base-schema.sql'];
      if (!done.has('001_phase1')) files.push('db/migrations/001_phase1.sql');
      if (!done.has('002_phase3')) files.push('db/migrations/002_phase3.sql');
      files.push(
        'db/migrations/003_sales_lines.sql',
        'db/migrations/004_customer_contacts.sql',
        'db/migrations/005_contact_messaged.sql',
        'db/dev/seed-sales.sql',
      );
    }
    if (!files.length) throw new Error('Give one or more .sql files, or --migrate.');
    for (const file of files) {
      const sql = readFileSync(resolve(repo, file), 'utf8');
      const started = Date.now();
      const result = await client.query(sql);
      const last = Array.isArray(result) ? result[result.length - 1] : result;
      const summary = last?.rows?.length ? JSON.stringify(last.rows.slice(0, 5)) : '';
      console.log(`ok  ${file}  (${Date.now() - started} ms) ${summary}`);
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
