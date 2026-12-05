import { Pool } from 'pg';
import { UserFacingError } from './errors';

declare global {
  // eslint-disable-next-line no-var
  var __crmPool: Pool | undefined;
}

function getPool() {
  if (global.__crmPool) {
    return global.__crmPool;
  }

  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new UserFacingError('DATABASE_URL is required', 500);
  }

  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    application_name: 'plustensions-crm',
  });

  // Cache the pool in every environment. Without this, production created a
  // brand-new Pool (and connection) on every query.
  global.__crmPool = pool;

  return pool;
}

export async function query<T>(text: string, params: unknown[] = []) {
  const result = await getPool().query(text, params);
  return result.rows as T[];
}
