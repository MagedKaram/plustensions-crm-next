// SQL builders of lib/accounting/sql.ts, lib/accounting/bookable.ts and lib/accounting/stats.ts:
// optional columns (voided_at, is_duplicate) are only referenced when they exist, values only go
// through $n parameters, and lists / exports / totals apply the bookable and void rules.

import { describe, expect, it } from 'vitest';

import { bookableSql, parseIncludeMode, totalsFilterSql, voidedSql } from '@/lib/accounting/bookable';
import { EXPENSES, GOODS, accountingTableName } from '@/lib/accounting/kinds';
import { currencyGroupSql } from '@/lib/format';
import {
  buildClearDuplicateQuery,
  buildColumnsQuery,
  buildExportQuery,
  buildListQuery,
  buildListSummaryQuery,
  buildRecordFilters,
  buildRestoreQuery,
  buildUndatedCountQuery,
  buildUpdateQuery,
  buildVoidQuery,
  EXPORT_COLUMNS,
} from '@/lib/accounting/sql';
import {
  buildCurrencyTotalsQuery,
  buildExcludedTotalsQuery,
  buildMonthlyTotalsQuery,
  buildQuarterTotalsQuery,
  buildRecordCountsQuery,
  buildStatusSummaryQuery,
  buildTopSuppliersQuery,
  duplicateSql,
} from '@/lib/accounting/stats';

function norm(sql: string) {
  return sql.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
}

const NONE = new Set<string>();
const GOODS_V2 = new Set(['id', 'status', 'is_duplicate', 'voided_at', 'voided_by', 'void_reason', 'updated_at', 'notes', 'invoice_date', 'total_amount']);
const EXPENSES_V2 = new Set(['id', 'status', 'voided_at', 'voided_by', 'void_reason', 'notes', 'invoice_date']);

describe('kind config', () => {
  it('keeps the default tables and the env validation', () => {
    expect(GOODS.table).toBe('invoice_records');
    expect(EXPENSES.table).toBe('bank_invoice_records');
    expect(accountingTableName('my_table_2', 'x')).toBe('my_table_2');
    expect(accountingTableName('bad; DROP TABLE x', 'invoice_records')).toBe('invoice_records');
    expect(EXPENSES.exportPath).toBe('/api/bank/export');
    expect(GOODS.deleteRevalidatePaths).toContain('/periods');
  });

  it('keeps the CSV export columns', () => {
    expect(EXPORT_COLUMNS).toHaveLength(20);
    expect(EXPORT_COLUMNS[0]).toBe('processed_at');
    expect(EXPORT_COLUMNS).toContain('iban');
  });
});

describe('bookable predicate', () => {
  it('without optional columns uses status only', () => {
    expect(bookableSql(NONE)).toBe(`(status IS DISTINCT FROM 'duplicate' AND status IS DISTINCT FROM 'manual_review')`);
    expect(voidedSql(NONE)).toBe('false');
    expect(totalsFilterSql(NONE, 'all')).toBe('true');
  });

  it('goods after migration 002: is_duplicate and voided_at', () => {
    expect(bookableSql(GOODS_V2, 'r')).toBe(
      `(r.status IS DISTINCT FROM 'duplicate' AND r.status IS DISTINCT FROM 'manual_review' AND COALESCE(r.is_duplicate, false) = false AND r.voided_at IS NULL)`,
    );
    expect(totalsFilterSql(GOODS_V2, 'all')).toBe('voided_at IS NULL');
  });

  it('expenses: no is_duplicate', () => {
    expect(bookableSql(EXPENSES_V2)).not.toContain('is_duplicate');
    expect(bookableSql(EXPENSES_V2)).toContain('voided_at IS NULL');
    expect(duplicateSql(EXPENSES_V2)).toBe(`status = 'duplicate'`);
    expect(duplicateSql(GOODS_V2)).toContain('is_duplicate');
  });

  it('parses the include toggle', () => {
    expect(parseIncludeMode('all')).toBe('all');
    expect(parseIncludeMode('ALL')).toBe('bookable');
    expect(parseIncludeMode(undefined)).toBe('bookable');
  });
});

describe('record filters', () => {
  it('appends to caller params, values only as parameters', () => {
    const params: unknown[] = ['first'];
    const { where } = buildRecordFilters({ q: "o'Brien", status: 'success', from: '2026-01-01', to: '2026-03-31' }, params);
    expect(norm(where)).toBe(
      'WHERE (company_name ILIKE $2 OR invoice_number ILIKE $2 OR vat_number ILIKE $2 OR processed_file_name ILIKE $2 OR source_file_name ILIKE $2) AND status = $3 AND invoice_date >= $4 AND invoice_date <= $5',
    );
    expect(params).toEqual(['first', "%o'Brien%", 'success', '2026-01-01', '2026-03-31']);
  });

  it('no filters and no columns: no WHERE', () => {
    expect(buildRecordFilters({}).where).toBe('');
    expect(buildRecordFilters({ undated: false, voided: true }).where).toBe('');
  });

  it('hides voided rows when the column exists, unless voided=true', () => {
    expect(buildRecordFilters({}, [], GOODS_V2).where).toBe('WHERE voided_at IS NULL');
    expect(buildRecordFilters({ voided: true }, [], GOODS_V2).where).toBe('');
  });

  it('undated queue', () => {
    expect(buildRecordFilters({ undated: true }, [], NONE).where).toBe('WHERE invoice_date IS NULL');
    expect(buildRecordFilters({ undated: true }, [], EXPENSES_V2).where).toBe('WHERE invoice_date IS NULL AND voided_at IS NULL');
  });

  it('include=bookable adds the bookable predicate (which already excludes voided)', () => {
    const { where } = buildRecordFilters({ include: 'bookable', voided: true }, [], GOODS_V2);
    expect(where).toBe(`WHERE ${bookableSql(GOODS_V2)}`);
    expect(buildRecordFilters({ include: 'all' }, [], GOODS_V2).where).toBe('WHERE voided_at IS NULL');
    expect(buildRecordFilters({ include: 'all', voided: true }, [], GOODS_V2).where).toBe('');
  });
});

describe('list query', () => {
  it('stable order with id tie-break, LIMIT/OFFSET from validated integers', () => {
    const q = buildListQuery(GOODS, { status: 'success' }, { limit: 25, offset: 50 });
    expect(norm(q.text)).toBe(
      'SELECT id, invoice_date, company_name, invoice_number, vat_number, currency, subtotal_excl_vat, vat_amount, total_amount, status, is_duplicate, google_drive_url FROM invoice_records WHERE status = $1 ORDER BY invoice_date DESC NULLS LAST, created_at DESC, id DESC LIMIT 25 OFFSET 50',
    );
    expect(q.params).toEqual(['success']);
    expect(norm(buildListQuery(EXPENSES, {}, { limit: -1, offset: 1.5 }).text)).toMatch(/created_at DESC NULLS LAST, id DESC LIMIT 50$/);
  });

  it('selects the void columns when they exist and hides voided rows', () => {
    const text = norm(buildListQuery(EXPENSES, {}, { limit: 50 }, EXPENSES_V2).text);
    expect(text).toContain('google_drive_url, voided_at, void_reason FROM bank_invoice_records WHERE voided_at IS NULL');
    expect(text).not.toContain('is_duplicate');
  });

  it('summary: per currency, bookable / other / voided totals, same filters', () => {
    const q = buildListSummaryQuery(GOODS, { q: 'x', undated: true }, GOODS_V2);
    const text = norm(q.text);
    expect(text).toContain(`SELECT ${currencyGroupSql('currency')} AS currency, COUNT(*)::int AS count`);
    expect(text).toContain(`FILTER (WHERE ${bookableSql(GOODS_V2)})`);
    // "other" never contains voided rows; voided rows are a group of their own.
    expect(text).toContain(`SUM(total_amount) FILTER (WHERE NOT ${bookableSql(GOODS_V2)} AND NOT (voided_at IS NOT NULL)), 0)::text AS other_total`);
    expect(text).toContain('SUM(total_amount) FILTER (WHERE voided_at IS NOT NULL), 0)::text AS voided_total');
    expect(text).toContain('AND invoice_date IS NULL AND voided_at IS NULL GROUP BY 1');
    expect(q.params).toEqual(['%x%']);
  });

  it('summary with "Show voided": voided rows are counted apart, never in other_total', () => {
    const text = norm(buildListSummaryQuery(GOODS, { voided: true }, GOODS_V2).text);
    expect(text).not.toContain('WHERE voided_at IS NULL GROUP BY');
    expect(text).toContain('(COUNT(*) FILTER (WHERE voided_at IS NOT NULL))::int AS voided_count');
  });

  it('summary before migration 002: voided group is empty (false)', () => {
    const text = norm(buildListSummaryQuery(EXPENSES, {}, NONE).text);
    expect(text).not.toContain('voided_at');
    expect(text).toContain('FILTER (WHERE false), 0)::text AS voided_total');
  });

  it('undated count skips voided rows when it can', () => {
    expect(buildUndatedCountQuery(GOODS, NONE).text).toBe('SELECT COUNT(*)::int AS count FROM invoice_records WHERE invoice_date IS NULL');
    expect(buildUndatedCountQuery(GOODS, GOODS_V2).text).toContain('invoice_date IS NULL AND voided_at IS NULL');
  });
});

describe('export query', () => {
  it('bookable by default, no LIMIT', () => {
    const q = buildExportQuery(EXPENSES, { include: 'bookable', from: '2026-01-01' }, EXPENSES_V2);
    const text = norm(q.text);
    expect(text).toContain(`SELECT ${EXPORT_COLUMNS.join(', ')} FROM bank_invoice_records`);
    expect(text).toContain(`WHERE invoice_date >= $1 AND ${bookableSql(EXPENSES_V2)}`);
    expect(text).not.toContain('LIMIT');
    expect(q.params).toEqual(['2026-01-01']);
  });

  it('include=all still drops voided rows', () => {
    expect(norm(buildExportQuery(GOODS, { include: 'all' }, GOODS_V2).text)).toContain('WHERE voided_at IS NULL ORDER BY');
  });
});

describe('write queries', () => {
  it('update: only existing fields, in order, plus updated_at', () => {
    const q = buildUpdateQuery(GOODS, 5, { total_amount: '10.00', status: 'success', invoice_date: null, company_name: 'A' }, GOODS_V2);
    expect(norm(q!.text)).toBe(
      'UPDATE invoice_records SET invoice_date = $1, total_amount = $2, status = $3, updated_at = now() WHERE id = $4 AND voided_at IS NULL RETURNING id',
    );
    // Before migration 002 there is no void guard.
    expect(norm(buildUpdateQuery(EXPENSES, 5, { notes: 'n' }, new Set(['notes']))!.text)).toBe(
      'UPDATE bank_invoice_records SET notes = $1 WHERE id = $2 RETURNING id',
    );
    expect(q!.params).toEqual([null, '10.00', 'success', 5]);
  });

  it('update: null when no field exists (updated_at alone is not a change)', () => {
    expect(buildUpdateQuery(GOODS, 5, { company_name: 'A' }, GOODS_V2)).toBeNull();
    expect(buildUpdateQuery(GOODS, 5, {}, GOODS_V2)).toBeNull();
  });

  it('clear duplicate: is_duplicate only when the column exists', () => {
    expect(buildClearDuplicateQuery(GOODS, 3, GOODS_V2)).toEqual({
      text: `UPDATE invoice_records SET status = CASE WHEN status = 'duplicate' THEN 'success' ELSE status END, is_duplicate = false, updated_at = now() WHERE id = $1 AND voided_at IS NULL RETURNING id`,
      params: [3],
    });
    expect(buildClearDuplicateQuery(EXPENSES, 3, EXPENSES_V2).text).not.toContain('is_duplicate');
  });

  it('void and restore only touch rows in the other state', () => {
    expect(buildVoidQuery(EXPENSES, 4, 'crm:ann', 'double scan', EXPENSES_V2)).toEqual({
      text: 'UPDATE bank_invoice_records SET voided_at = now(), voided_by = $1, void_reason = $2 WHERE id = $3 AND voided_at IS NULL RETURNING id',
      params: ['crm:ann', 'double scan', 4],
    });
    expect(buildRestoreQuery(GOODS, 4, GOODS_V2).text).toBe(
      'UPDATE invoice_records SET voided_at = NULL, voided_by = NULL, void_reason = NULL, updated_at = now() WHERE id = $1 AND voided_at IS NOT NULL RETURNING id',
    );
  });

  it('probes the lower-cased table name', () => {
    expect(buildColumnsQuery({ ...GOODS, table: 'Invoice_Records' }).params).toEqual(['invoice_records']);
  });
});

describe('totals queries', () => {
  it('per currency, bookable by default', () => {
    const text = norm(buildCurrencyTotalsQuery(GOODS, GOODS_V2, 'bookable').text);
    expect(text).toContain(`WHERE ${bookableSql(GOODS_V2)} GROUP BY 1`);
    expect(text).toContain(`${currencyGroupSql('currency')} AS currency`);
    expect(text).toContain(`Europe/Amsterdam`);
    expect(norm(buildCurrencyTotalsQuery(GOODS, GOODS_V2, 'all').text)).toContain('WHERE voided_at IS NULL GROUP BY 1');
  });

  it('excluded = not voided and not counted', () => {
    expect(norm(buildExcludedTotalsQuery(GOODS, GOODS_V2, 'bookable').text)).toContain(
      `WHERE NOT (voided_at IS NOT NULL) AND NOT (${bookableSql(GOODS_V2)})`,
    );
    expect(norm(buildExcludedTotalsQuery(GOODS, NONE, 'all').text)).toContain('WHERE NOT (false) AND NOT (true)');
  });

  it('counts, suppliers, months, statuses, quarters', () => {
    expect(norm(buildRecordCountsQuery(EXPENSES, EXPENSES_V2).text)).toContain(`(COUNT(*) FILTER (WHERE NOT (voided_at IS NOT NULL) AND status = 'duplicate'))::int AS duplicates`);
    expect(buildTopSuppliersQuery(GOODS, NONE, 'bookable').params).toEqual([8]);
    expect(norm(buildTopSuppliersQuery(GOODS, NONE, 'bookable').text)).toContain('GROUP BY 1, 2');
    expect(buildMonthlyTotalsQuery(GOODS, NONE, 'bookable').params).toEqual([6]);
    expect(norm(buildStatusSummaryQuery(GOODS, GOODS_V2, 'bookable').text)).toContain(`FILTER (WHERE ${bookableSql(GOODS_V2)})`);
    const quarter = buildQuarterTotalsQuery(EXPENSES, EXPENSES_V2, '2025-01-01', '2027-01-01');
    expect(norm(quarter.text)).toContain(`WHERE ${bookableSql(EXPENSES_V2)} AND invoice_date >= $1::date AND invoice_date < $2::date GROUP BY 1, 2, 3`);
    expect(quarter.params).toEqual(['2025-01-01', '2027-01-01']);
  });
});
