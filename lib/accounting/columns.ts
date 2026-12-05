// Column probing for the accounting tables. Neither table has a migration in this repo and the
// two differ (Expenses lacks is_duplicate / review_reason; migration 002 adds voided_at, ...),
// so writes only touch columns that exist. The answer is cached briefly per kind, like
// lib/schema.ts does for `invoices`; the TTL still picks up columns added later.

import { accountingKind, type AccountingKind, type AccountingKindConfig } from './kinds';
import { buildColumnsQuery } from './sql';

export type RecordColumns = ReadonlySet<string>;

const COLUMN_CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map<string, { at: number; value: Promise<RecordColumns> }>();

async function loadColumns(cfg: AccountingKindConfig): Promise<RecordColumns> {
  const { text, params } = buildColumnsQuery(cfg);
  const rows = await cfg.query<{ column_name: string }>(text, params);
  return new Set(rows.map((row) => row.column_name));
}

/** Column names of the kind's table (cached for 5 minutes; failures are not cached). */
export function getRecordColumns(kind: AccountingKind | AccountingKindConfig): Promise<RecordColumns> {
  const cfg = accountingKind(kind);
  const key = `${cfg.kind}:${cfg.table}`;
  const hit = cache.get(key);

  if (hit && Date.now() - hit.at < COLUMN_CACHE_TTL_MS) {
    return hit.value;
  }

  const value = loadColumns(cfg);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });

  return value;
}

/** For tests, and after a migration when the new columns must be seen at once. */
export function clearRecordColumnCache() {
  cache.clear();
}
