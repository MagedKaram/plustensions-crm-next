import { Pool } from 'pg';
import { UserFacingError } from './errors';

declare global {
   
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

/** A query function bound to one connection (inside withTransaction). */
export type TxQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Runs `fn` in one transaction on one pooled connection: COMMIT when it resolves, ROLLBACK when it throws
 * (the error is rethrown). Use it when reads and a write must not interleave with another request, e.g.
 * with pg_advisory_xact_lock.
 */
export async function withTransaction<T>(fn: (tx: TxQuery) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const tx: TxQuery = async <R,>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows as R[];
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
