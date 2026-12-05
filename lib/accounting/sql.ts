// Pure SQL builders for the accounting record tables (no DB access, so tests can compare the
// generated text and params directly). Only the validated table name and fixed column names are
// interpolated; every value goes through a $n parameter.
//
// Optional columns (voided_at, is_duplicate, ...) are only referenced when the probed column set
// (columns.ts) contains them, so every query works before migration 002 and on the Expenses table.

import { bookableSql, voidedSql, type IncludeMode } from './bookable';
import { EDITABLE_FIELDS, type RecordPatch } from './fields';
import type { AccountingKindConfig } from './kinds';
import { currencyGroupSql } from '../format';

export { EDITABLE_FIELDS, type RecordPatch } from './fields';

export type SqlQuery = {
  text: string;
  params: unknown[];
};

/** Probed column names of a table (see columns.ts). */
export type ColumnSet = ReadonlySet<string>;

const NO_COLUMNS: ColumnSet = new Set();

/** Filters of the list page and the CSV export (all optional, empty = off). */
export type RecordFilters = {
  q?: string;
  status?: string;
  /** invoice_date >= from (YYYY-MM-DD) */
  from?: string;
  /** invoice_date <= to (YYYY-MM-DD) */
  to?: string;
  /** Only records without an invoice_date (the needs-date queue). */
  undated?: boolean;
  /** Also show voided records (default: voided records are hidden). */
  voided?: boolean;
  /**
   * Exports and totals: 'bookable' keeps only bookable records (bookable.ts), 'all' every record
   * that is not voided. Unset (the list page): no bookable filter, every non-voided record.
   */
  include?: IncludeMode;
};

/** Columns searched by the free-text filter `q`. */
export const SEARCH_COLUMNS = [
  'company_name',
  'invoice_number',
  'vat_number',
  'processed_file_name',
  'source_file_name',
] as const;

/** Columns of the CSV exports (goods and expenses). Valid for both tables. */
export const EXPORT_COLUMNS = [
  'processed_at',
  'company_name',
  'invoice_number',
  'invoice_date',
  'vat_number',
  'currency',
  'subtotal_excl_vat',
  'shipping_amount',
  'discount_amount',
  'vat_rate',
  'vat_amount',
  'total_amount',
  'payment_method',
  'iban',
  'payment_reference',
  'google_drive_url',
  'processed_file_name',
  'source_file_name',
  'status',
  'notes',
];

/** The currency a row is counted in (never mix currencies in one sum). */
export const CURRENCY_SQL = currencyGroupSql('currency');

type Bind = (value: unknown) => string;

type FilterClause = (filters: RecordFilters, bind: Bind, columns: ColumnSet) => string | null;

// One entry per filter, in parameter order.
const FILTER_CLAUSES: readonly FilterClause[] = [
  (f, bind) => {
    if (!f.q) return null;
    const p = bind(`%${f.q}%`);
    return `(${SEARCH_COLUMNS.map((column) => `${column} ILIKE ${p}`).join(' OR ')})`;
  },
  (f, bind) => (f.status ? `status = ${bind(f.status)}` : null),
  (f, bind) => (f.from ? `invoice_date >= ${bind(f.from)}` : null),
  (f, bind) => (f.to ? `invoice_date <= ${bind(f.to)}` : null),
  (f) => (f.undated ? 'invoice_date IS NULL' : null),
  // Bookable already excludes voided records.
  (f, _bind, columns) => (f.include === 'bookable' ? bookableSql(columns) : null),
  (f, _bind, columns) =>
    columns.has('voided_at') && !f.voided && f.include !== 'bookable' ? 'voided_at IS NULL' : null,
];

/**
 * WHERE clause ('' when no filter is set) and its params. `params` is appended to, so a caller
 * can bind its own values first. Without `columns`, no optional column is referenced.
 */
export function buildRecordFilters(
  filters: RecordFilters,
  params: unknown[] = [],
  columns: ColumnSet = NO_COLUMNS,
) {
  const bind: Bind = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  const where = FILTER_CLAUSES.map((clause) => clause(filters, bind, columns)).filter(
    (sql): sql is string => sql !== null,
  );

  return {
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

/** Rows of one list page. */
export type ListPage = {
  limit: number;
  offset?: number;
};

export const DEFAULT_LIST_PAGE: ListPage = { limit: 50 };

function nonNegativeInt(value: number | undefined, fallback: number) {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fallback;
}

/** Optional columns the list shows when they exist. */
const OPTIONAL_LIST_COLUMNS = ['voided_at', 'void_reason'] as const;

/** ORDER BY of lists and exports, with id DESC as a final tie-break so pages are stable. */
export function listOrderBy(cfg: AccountingKindConfig) {
  return `${cfg.orderBy}, id DESC`;
}

/** One page of the list (filters as given, ordered, LIMIT/OFFSET). */
export function buildListQuery(
  cfg: AccountingKindConfig,
  filters: RecordFilters,
  page: ListPage = DEFAULT_LIST_PAGE,
  columns: ColumnSet = NO_COLUMNS,
): SqlQuery {
  const { where, params } = buildRecordFilters(filters, [], columns);
  const limit = nonNegativeInt(page.limit, DEFAULT_LIST_PAGE.limit);
  const offset = nonNegativeInt(page.offset, 0);
  const selected = [...cfg.listColumns, ...OPTIONAL_LIST_COLUMNS.filter((c) => columns.has(c))];

  return {
    text: `
    SELECT ${selected.join(', ')}
    FROM ${cfg.table}
    ${where}
    ORDER BY ${listOrderBy(cfg)}
    LIMIT ${limit}${offset ? ` OFFSET ${offset}` : ''}
    `,
    params,
  };
}

/**
 * Count and totals of everything the list filters match, per currency: the row count (for
 * pagination) and, for the summary line, three disjoint groups: bookable, other (duplicate /
 * manual review, not voided) and voided (only matched when "Show voided" is on). Voided amounts
 * are never part of bookable_total or other_total.
 */
export function buildListSummaryQuery(
  cfg: AccountingKindConfig,
  filters: RecordFilters,
  columns: ColumnSet = NO_COLUMNS,
): SqlQuery {
  const { where, params } = buildRecordFilters(filters, [], columns);
  const bookable = bookableSql(columns);
  const voided = voidedSql(columns);
  const other = `NOT ${bookable} AND NOT (${voided})`;

  return {
    text: `
    SELECT ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      (COUNT(*) FILTER (WHERE ${bookable}))::int AS bookable_count,
      COALESCE(SUM(total_amount) FILTER (WHERE ${bookable}), 0)::text AS bookable_total,
      (COUNT(*) FILTER (WHERE ${other}))::int AS other_count,
      COALESCE(SUM(total_amount) FILTER (WHERE ${other}), 0)::text AS other_total,
      (COUNT(*) FILTER (WHERE ${voided}))::int AS voided_count,
      COALESCE(SUM(total_amount) FILTER (WHERE ${voided}), 0)::text AS voided_total
    FROM ${cfg.table}
    ${where}
    GROUP BY 1
    ORDER BY 1
    `,
    params,
  };
}

/** Records without an invoice date (not voided): the needs-date queue. */
export function buildUndatedCountQuery(cfg: AccountingKindConfig, columns: ColumnSet = NO_COLUMNS): SqlQuery {
  const voided = columns.has('voided_at') ? ' AND voided_at IS NULL' : '';
  return {
    text: `SELECT COUNT(*)::int AS count FROM ${cfg.table} WHERE invoice_date IS NULL${voided}`,
    params: [],
  };
}

/** CSV export: same filters as the list, every row (no LIMIT). */
export function buildExportQuery(
  cfg: AccountingKindConfig,
  filters: RecordFilters,
  columns: ColumnSet = NO_COLUMNS,
): SqlQuery {
  const { where, params } = buildRecordFilters(filters, [], columns);

  return {
    text: `
    SELECT ${EXPORT_COLUMNS.join(', ')}
    FROM ${cfg.table}
    ${where}
    ORDER BY ${listOrderBy(cfg)}
    `,
    params,
  };
}

export function buildGetQuery(cfg: AccountingKindConfig, id: number): SqlQuery {
  return {
    text: `
    SELECT *
    FROM ${cfg.table}
    WHERE id = $1
    `,
    params: [id],
  };
}

/** dedupe_key of one row, sent with the id to the n8n delete flow. */
export function buildDedupeKeyQuery(cfg: AccountingKindConfig, id: number): SqlQuery {
  return {
    text: `SELECT dedupe_key FROM ${cfg.table} WHERE id = $1 LIMIT 1`,
    params: [id],
  };
}

/**
 * Column names of the kind's table (used by columns.ts, cached there). The table name is
 * lower-cased: it is always interpolated unquoted (accountingTableName only allows plain
 * identifiers), so Postgres folds `Invoice_Records` to `invoice_records`, and that is the
 * name information_schema holds.
 */
export function buildColumnsQuery(cfg: AccountingKindConfig): SqlQuery {
  return {
    text: `
    SELECT column_name
    FROM information_schema.columns
    WHERE table_name = $1
      AND table_schema = ANY (current_schemas(false))
    `,
    params: [cfg.table.toLowerCase()],
  };
}

/**
 * UPDATE for the fields in `patch` that exist in the table (in EDITABLE_FIELDS order), plus
 * `updated_at = now()` when that column exists. Returns null when no field is set. A voided row is
 * never changed (when voided_at exists); RETURNING id lets the caller detect that nothing matched
 * (someone else voided or deleted the record in the meantime).
 */
export function buildUpdateQuery(
  cfg: AccountingKindConfig,
  id: number,
  patch: RecordPatch,
  columns: ColumnSet,
): SqlQuery | null {
  const set: string[] = [];
  const params: unknown[] = [];

  for (const field of EDITABLE_FIELDS) {
    if (patch[field] === undefined || !columns.has(field)) continue;
    params.push(patch[field]);
    set.push(`${field} = $${params.length}`);
  }

  if (!set.length) {
    return null;
  }

  if (columns.has('updated_at')) {
    set.push('updated_at = now()');
  }

  params.push(id);

  return {
    text: `
    UPDATE ${cfg.table}
    SET ${set.join(', ')}
    WHERE id = $${params.length}${notVoided(columns)}
    RETURNING id
    `,
    params,
  };
}

function notVoided(columns: ColumnSet) {
  return columns.has('voided_at') ? ' AND voided_at IS NULL' : '';
}

function updatedAt(columns: ColumnSet) {
  return columns.has('updated_at') ? ', updated_at = now()' : '';
}

/**
 * "Clear duplicate": is_duplicate = false (when the column exists) and status 'duplicate' ->
 * 'success'. Other statuses are kept.
 */
export function buildClearDuplicateQuery(cfg: AccountingKindConfig, id: number, columns: ColumnSet): SqlQuery {
  const set = [`status = CASE WHEN status = 'duplicate' THEN 'success' ELSE status END`];
  if (columns.has('is_duplicate')) set.push('is_duplicate = false');
  return {
    text: `UPDATE ${cfg.table} SET ${set.join(', ')}${updatedAt(columns)} WHERE id = $1${notVoided(columns)} RETURNING id`,
    params: [id],
  };
}

/** Void (soft delete). Only touches a record that is not voided yet; needs migration 002. */
export function buildVoidQuery(
  cfg: AccountingKindConfig,
  id: number,
  actor: string,
  reason: string,
  columns: ColumnSet,
): SqlQuery {
  return {
    text: `UPDATE ${cfg.table} SET voided_at = now(), voided_by = $1, void_reason = $2${updatedAt(columns)} WHERE id = $3 AND voided_at IS NULL RETURNING id`,
    params: [actor, reason, id],
  };
}

/** Restore a voided record. */
export function buildRestoreQuery(cfg: AccountingKindConfig, id: number, columns: ColumnSet): SqlQuery {
  return {
    text: `UPDATE ${cfg.table} SET voided_at = NULL, voided_by = NULL, void_reason = NULL${updatedAt(columns)} WHERE id = $1 AND voided_at IS NOT NULL RETURNING id`,
    params: [id],
  };
}
