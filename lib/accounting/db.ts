// Database access for the accounting tables (Goods = invoice_records, Expenses =
// bank_invoice_records). The two pools stay separate because their env fallbacks differ:
//   goods     TAX_DATABASE_URL, else DATABASE_URL
//   expenses  BANK_DATABASE_URL, else TAX_DATABASE_URL, else DATABASE_URL
// Both pools are cached on `global` in every environment (without that, production created a
// brand-new Pool, and connection, on every query).

import { Pool } from 'pg';
import type { QueryResultRow } from 'pg';

import { UserFacingError } from '../errors';

declare global {
  var __crmTaxPool: Pool | undefined;
  var __crmBankPool: Pool | undefined;
}

/** Runs one parameterised query and returns its rows. */
export type AccountingQueryFn = <T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
) => Promise<T[]>;

function newPool(connectionString: string) {
  return new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    application_name: 'plustensions-crm',
  });
}

function getTaxPool() {
  if (global.__crmTaxPool) {
    return global.__crmTaxPool;
  }

  const connectionString = process.env.TAX_DATABASE_URL || process.env.DATABASE_URL;

  if (!connectionString) {
    throw new UserFacingError('TAX_DATABASE_URL or DATABASE_URL is required', 500);
  }

  const pool = newPool(connectionString);
  global.__crmTaxPool = pool;
  return pool;
}

function getBankPool() {
  if (global.__crmBankPool) {
    return global.__crmBankPool;
  }

  const connectionString =
    process.env.BANK_DATABASE_URL || process.env.TAX_DATABASE_URL || process.env.DATABASE_URL;

  if (!connectionString) {
    throw new UserFacingError(
      'BANK_DATABASE_URL, TAX_DATABASE_URL, or DATABASE_URL is required',
      500,
    );
  }

  const pool = newPool(connectionString);
  global.__crmBankPool = pool;
  return pool;
}

/** Query the Goods (tax) database. Signature kept from the old lib/tax.ts export. */
export async function taxQuery<T>(text: string, params: unknown[] = []) {
  const result = await getTaxPool().query(text, params);
  return result.rows as T[];
}

/** Query the Expenses (bank) database. Signature kept from the old lib/bank.ts export. */
export async function bankQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
) {
  const result = await getBankPool().query(text, params);
  return result.rows as T[];
}
