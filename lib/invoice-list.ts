// Customer-invoice list: query-string parsing, filters, sorting, page, KPI/aging/status/monthly
// stats and the CSV export rows. Used by app/page.tsx, GET /api/invoices and GET /api/invoices/export,
// so all three show exactly the same rows for the same query string.
//
// Rules:
// - SQL text is built only from whitelisted keys and the lib/schema.ts helpers; user input is always
//   a bound parameter.
// - Rows with status 'sending' (outbox of main v43: written before the customer e-mail went out) are
//   listed, but never counted in KPIs, aging, status overview or monthly volume.
// - Money is never added across currencies: every aggregate is grouped by currency.

import { query } from './db';
import { EXCEL_NL_SEPARATOR, excelNlAmount, excelNlCell, excelNlDigitsCell, excelNlDocument } from './csv';
import { DEFAULT_CURRENCY, currencyGroup, dateOnly, dateTime, normalizeCurrency, sumByCurrency, type CurrencyAmount, currencyGroupSql } from './format';
import {
  CRM_TIME_ZONE,
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceNumberSortExpression,
  invoiceOptionalColumns,
  noEmailExpression,
  overdueExpression,
  paymentTermDays,
  type InvoiceOptionalColumns,
} from './schema';
import type { DbTimestamp, Invoice } from './types';

// ------------------------------------------------------------------------------------------------
// Optional columns added by migration 002 (probed here: lib/schema.ts does not track them)
// ------------------------------------------------------------------------------------------------

const PHASE3_COLUMNS = [
  'sending_started_at',
  'subtotal_excl_vat',
  'vat_amount',
  'payment_method',
  'payment_note',
  'due_date_source',
  'paid_at',
] as const;
type Phase3ColumnName = (typeof PHASE3_COLUMNS)[number];

export type InvoicePhase3Columns = {
  sendingStartedAt: boolean;
  subtotalExclVat: boolean;
  vatAmount: boolean;
  paymentMethod: boolean;
  paymentNote: boolean;
  dueDateSource: boolean;
  paidAt: boolean;
};

export type InvoiceListColumns = InvoiceOptionalColumns & InvoicePhase3Columns;

const PHASE3_CACHE_TTL_MS = 5 * 60 * 1000;
let phase3Cache: { at: number; value: Promise<InvoicePhase3Columns> } | null = null;

async function loadPhase3Columns(): Promise<InvoicePhase3Columns> {
  const rows = await query<{ column_name: Phase3ColumnName }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'invoices'
       AND column_name = ANY($1::text[])`,
    [[...PHASE3_COLUMNS]],
  );
  const found = new Set(rows.map((row) => row.column_name));
  return {
    sendingStartedAt: found.has('sending_started_at'),
    subtotalExclVat: found.has('subtotal_excl_vat'),
    vatAmount: found.has('vat_amount'),
    paymentMethod: found.has('payment_method'),
    paymentNote: found.has('payment_note'),
    dueDateSource: found.has('due_date_source'),
    paidAt: found.has('paid_at'),
  };
}

/** Migration-002 columns of invoices, cached for 5 minutes (same idea as invoiceOptionalColumns). */
export function invoicePhase3Columns(): Promise<InvoicePhase3Columns> {
  if (phase3Cache && Date.now() - phase3Cache.at < PHASE3_CACHE_TTL_MS) return phase3Cache.value;
  const value = loadPhase3Columns();
  phase3Cache = { at: Date.now(), value };
  value.catch(() => {
    if (phase3Cache?.value === value) phase3Cache = null;
  });
  return value;
}

export async function invoiceListColumns(): Promise<InvoiceListColumns> {
  const [base, phase3] = await Promise.all([invoiceOptionalColumns(), invoicePhase3Columns()]);
  return { ...base, ...phase3 };
}

// ------------------------------------------------------------------------------------------------
// Query string
// ------------------------------------------------------------------------------------------------

export const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'overdue', label: 'Overdue (pending, past due)' },
  { value: 'sending', label: 'Sending (outbox)' },
  { value: 'paid', label: 'Paid' },
  { value: 'failed', label: 'Failed' },
  { value: 'manual_review', label: 'Manual review' },
];

export type DeliveryFilter = 'all' | 'emailed' | 'no_email';

export const AGING_BUCKETS = ['not_due', '1-30', '31-60', '61-90', '90+'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABELS: Record<AgingBucket, string> = {
  not_due: 'Not due',
  '1-30': '1-30 days',
  '31-60': '31-60 days',
  '61-90': '61-90 days',
  '90+': '90+ days',
};

export const SORT_KEYS = ['number', 'date', 'due', 'customer', 'total', 'status', 'overdue'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortDir = 'asc' | 'desc';
export const SORT_LABELS: Record<SortKey, string> = {
  number: 'Invoice number',
  date: 'Invoice date',
  due: 'Due date',
  customer: 'Customer',
  total: 'Total',
  status: 'Status',
  overdue: 'Days overdue',
};
/** Direction used when a column is first chosen. */
export const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  number: 'desc',
  date: 'desc',
  due: 'asc',
  customer: 'asc',
  total: 'desc',
  status: 'asc',
  overdue: 'desc',
};

export const PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_PAGE_SIZE = 10;
export const SEARCH_MAX_LENGTH = 200;

export type InvoiceListFilters = {
  status: string;
  search: string;
  customer: string;
  delivery: DeliveryFilter;
  aging: AgingBucket | '';
  /** Currency group ('EUR', 'USD', ...; same grouping as currencyGroup()), '' = all currencies. */
  currency: string;
  sort: SortKey;
  dir: SortDir;
};

export type InvoiceListQuery = InvoiceListFilters & { page: number; pageSize: number };

export type ParamSource = URLSearchParams | Record<string, string | string[] | undefined>;

function readParam(source: ParamSource, key: string): string {
  if (source instanceof URLSearchParams) return (source.get(key) ?? '').trim();
  const value = source[key];
  return (Array.isArray(value) ? value[0] ?? '' : value ?? '').trim();
}

/** Longest accepted ?currency= value (after trimming); longer input means "all currencies". */
export const CURRENCY_FILTER_MAX_LENGTH = 12;

/**
 * ?currency= -> the currency group it names (currencyGroup(): trimmed, upper-cased, symbols mapped
 * to their ISO code), or '' for "all". Empty, too long, whitespace or control-character input is
 * ignored. The value is only ever a bound parameter compared with CURRENCY_SQL.
 */
export function parseCurrencyFilter(raw: string | null | undefined): string {
  const text = String(raw ?? '').trim();
  if (!text || text.length > CURRENCY_FILTER_MAX_LENGTH || /\s/.test(text)) return '';
  if ([...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return '';
  return currencyGroup(text);
}

/** Validated list query: unknown values fall back to the defaults (never an error, never raw SQL). */
export function parseInvoiceListQuery(source: ParamSource): InvoiceListQuery {
  const statusRaw = readParam(source, 'status').toLowerCase();
  const status = statusRaw && /^[a-z_]{1,40}$/.test(statusRaw) ? statusRaw : 'all';
  const search = readParam(source, 'search').slice(0, SEARCH_MAX_LENGTH);
  const customer = readParam(source, 'customer').slice(0, SEARCH_MAX_LENGTH);
  const deliveryRaw = readParam(source, 'delivery');
  const delivery: DeliveryFilter = deliveryRaw === 'emailed' || deliveryRaw === 'no_email' ? deliveryRaw : 'all';
  const agingRaw = readParam(source, 'aging');
  const aging = (AGING_BUCKETS as readonly string[]).includes(agingRaw) ? (agingRaw as AgingBucket) : '';
  const currency = parseCurrencyFilter(readParam(source, 'currency'));
  const sortRaw = readParam(source, 'sort');
  const sort = (SORT_KEYS as readonly string[]).includes(sortRaw) ? (sortRaw as SortKey) : 'number';
  const dirRaw = readParam(source, 'dir');
  const dir: SortDir = dirRaw === 'asc' || dirRaw === 'desc' ? dirRaw : DEFAULT_SORT_DIR[sort];
  const size = Number(readParam(source, 'pageSize') || DEFAULT_PAGE_SIZE);
  const pageSize = (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_PAGE_SIZE;
  const pageNum = Math.floor(Number(readParam(source, 'page') || 1));
  const page = Number.isFinite(pageNum) && pageNum >= 1 ? Math.min(pageNum, 1_000_000) : 1;
  return { status, search, customer, delivery, aging, currency, sort, dir, page, pageSize };
}

/** Query string for `q` (only non-default values), with `overrides` applied. */
export function invoiceListSearchParams(
  q: InvoiceListQuery,
  overrides: Partial<InvoiceListQuery> = {},
  options: { withPaging?: boolean } = {},
): URLSearchParams {
  const v = { ...q, ...overrides };
  const out = new URLSearchParams();
  if (v.status && v.status !== 'all') out.set('status', v.status);
  if (v.search) out.set('search', v.search);
  if (v.customer) out.set('customer', v.customer);
  if (v.delivery !== 'all') out.set('delivery', v.delivery);
  if (v.aging) out.set('aging', v.aging);
  if (v.currency) out.set('currency', v.currency);
  if (v.sort !== 'number' || v.dir !== DEFAULT_SORT_DIR.number) {
    out.set('sort', v.sort);
    out.set('dir', v.dir);
  }
  if (options.withPaging !== false) {
    if (v.pageSize !== DEFAULT_PAGE_SIZE) out.set('pageSize', String(v.pageSize));
    if (v.page > 1) out.set('page', String(v.page));
  }
  return out;
}

/** Link to the list page with the current filters plus `overrides`. */
export function listHref(q: InvoiceListQuery, overrides: Partial<InvoiceListQuery> = {}): string {
  const qs = invoiceListSearchParams(q, overrides).toString();
  return qs ? `/?${qs}` : '/';
}

/** Header link: the active column flips direction, another column starts with its default; back to page 1. */
export function sortHref(q: InvoiceListQuery, key: SortKey): string {
  const dir: SortDir = q.sort === key ? (q.dir === 'asc' ? 'desc' : 'asc') : DEFAULT_SORT_DIR[key];
  return listHref(q, { sort: key, dir, page: 1 });
}

/** CSV export with the same filters and sort as the list (no paging). */
export function exportHref(q: InvoiceListQuery): string {
  const qs = invoiceListSearchParams(q, {}, { withPaging: false }).toString();
  return qs ? `/api/invoices/export?${qs}` : '/api/invoices/export';
}

/**
 * Aging bucket link: overdue buckets filter status=overdue, "not due" filters pending. With a
 * currency (the aging panel has one line per currency) the list shows only that currency's rows,
 * so the link leads to exactly the invoices the cell counted.
 */
export function agingHref(bucket: AgingBucket, currency = ''): string {
  const params = new URLSearchParams({ status: bucket === 'not_due' ? 'pending' : 'overdue', aging: bucket });
  const group = parseCurrencyFilter(currency);
  if (group) params.set('currency', group);
  return `/?${params.toString()}`;
}

/** Screen-reader text of an aging bucket link ('2 pending invoices not yet due in EUR'). */
export function agingLinkLabel(bucket: AgingBucket, count: number, currency: string): string {
  const what = `${count} pending invoice${count === 1 ? '' : 's'}`;
  const when = bucket === 'not_due' ? 'not yet due' : `${AGING_LABELS[bucket]} overdue`;
  return `${what} ${when} in ${currency}`;
}

/** List of every 'sending' row, oldest first (the stuck panel links here when it is cut off). */
export const SENDING_LIST_HREF = '/?status=sending&sort=date&dir=asc';

/** Heading of the stuck-sending panel; says when the listed rows are only part of the total. */
export function stuckSendingHeading(listed: number, total: number): string {
  const all = Math.max(total, listed);
  const verb = all === 1 ? 'invoice is' : 'invoices are';
  return listed < all
    ? `${all} ${verb} stuck in sending (oldest ${listed} shown)`
    : `${all} ${verb} stuck in sending`;
}

/** Page numbers to show around `page` (always inside 1..pageCount). */
export function pageWindow(page: number, pageCount: number, radius = 2): number[] {
  const count = Math.max(1, pageCount);
  const current = Math.min(Math.max(1, page), count);
  let start = Math.max(1, current - radius);
  let end = Math.min(count, current + radius);
  const width = radius * 2 + 1;
  if (end - start + 1 < width) {
    if (start === 1) end = Math.min(count, start + width - 1);
    else if (end === count) start = Math.max(1, end - width + 1);
  }
  const pages: number[] = [];
  for (let p = start; p <= end; p += 1) pages.push(p);
  return pages;
}

// ------------------------------------------------------------------------------------------------
// SQL pieces (pure: column flags in, SQL text out)
// ------------------------------------------------------------------------------------------------

/** Currency of a row, normalised the way lib/format.ts shows it ('' / NULL -> EUR). */
export const CURRENCY_SQL = currencyGroupSql('currency');
/** Rows that count in KPIs and aggregates: everything except the 'sending' outbox state. */
export const COUNTED_SQL = `status IS DISTINCT FROM 'sending'`;
/** A 'sending' row is stuck when the e-mail step has not finished after this many minutes. */
export const STUCK_SENDING_MINUTES = 15;

/** Currency order used everywhere on the page: EUR first, then alphabetical. */
export function compareCurrency(a: string, b: string): number {
  if (a === b) return 0;
  if (a === DEFAULT_CURRENCY) return -1;
  if (b === DEFAULT_CURRENCY) return 1;
  return a.localeCompare(b);
}

export function stuckSendingExpression(columns: Pick<InvoiceListColumns, 'sendingStartedAt'>): string {
  return columns.sendingStartedAt
    ? `COALESCE(status = 'sending' AND sending_started_at < now() - interval '${STUCK_SENDING_MINUTES} minutes', false)`
    : 'false';
}

// ------------------------------------------------------------------------------------------------
// Mark as sent (PATCH /api/invoices/<n> {action:'mark_sent'})
// ------------------------------------------------------------------------------------------------

export type MarkSentColumns = Pick<
  InvoiceListColumns,
  'sentAt' | 'sendingStartedAt' | 'paymentMethod' | 'paidAt' | 'deliveryStatus'
>;

/** delivery_status of a row whose e-mail went out (what main v43 'Outbox: Mark Sent' writes). */
export const DELIVERY_STATUS_EMAILED = 'emailed';

/**
 * SQL: the status a confirmed 'sending' row gets. Paid-upfront invoices (payment_method 'upfront')
 * and rows that already have a paid date (Mollie paid it while it was 'sending') stay 'paid', like
 * main v43 'Outbox: Mark Sent' does; everything else becomes 'pending'. Missing columns (before 002)
 * fall back to 'pending'.
 */
export function resolvedSendingStatusExpression(columns: Pick<MarkSentColumns, 'paymentMethod' | 'paidAt'>): string {
  const paid: string[] = [];
  if (columns.paymentMethod) paid.push(`lower(btrim(COALESCE(payment_method, ''))) = 'upfront'`);
  if (columns.paidAt) paid.push('paid_at IS NOT NULL');
  return paid.length ? `CASE WHEN ${paid.join(' OR ')} THEN 'paid' ELSE 'pending' END` : `'pending'`;
}

/**
 * The single UPDATE behind "Mark as sent" ($1 = invoice number). Only a row that is still 'sending'
 * and, when sending_started_at exists, stuck for more than STUCK_SENDING_MINUTES is changed: a
 * younger row may still be handled by main v43 (its 'Outbox: Mark Sent' would then find no
 * 'sending' row). Sets sent_at (when missing) and delivery_status = 'emailed' as v43 does after the
 * e-mail. RETURNING the new status.
 */
export function markSentSql(columns: MarkSentColumns): string {
  const set = [`status = ${resolvedSendingStatusExpression(columns)}`];
  if (columns.sentAt) set.push(`sent_at = COALESCE(sent_at, ${columns.sendingStartedAt ? 'sending_started_at, ' : ''}now())`);
  if (columns.deliveryStatus) set.push(`delivery_status = '${DELIVERY_STATUS_EMAILED}'`);
  const where = ['invoice_number = $1', `status = 'sending'`];
  if (columns.sendingStartedAt) where.push(stuckSendingExpression(columns));
  return `UPDATE invoices
       SET ${set.join(',\n           ')}
       WHERE ${where.join('\n         AND ')}
       RETURNING invoice_number, status,
         ${columns.sentAt ? 'sent_at' : 'NULL::timestamptz AS sent_at'},
         ${columns.sendingStartedAt ? 'sending_started_at' : 'NULL::timestamptz AS sending_started_at'}`;
}

/** Why a 'sending' row that is not stuck yet cannot be marked as sent (409 text). */
export function notStuckYetMessage(sendingStartedAt: DbTimestamp | null, now: number = Date.now()): string {
  const started = sendingStartedAt ? new Date(sendingStartedAt) : null;
  if (!started || Number.isNaN(started.getTime())) {
    return 'The time this invoice went into sending is not recorded, so the CRM cannot tell whether main v43 is still sending it. It cannot be marked as sent here.';
  }
  const from = new Date(Math.max(started.getTime() + STUCK_SENDING_MINUTES * 60 * 1000, now));
  return `This invoice went into sending at ${dateTime(started)}, less than ${STUCK_SENDING_MINUTES} minutes ago: the invoice flow (main v43) may still be sending the e-mail. Mark as sent is possible from ${dateTime(from)} if it is still stuck then.`;
}

/** SQL text bucket ('not_due', '1-30', ...) of a row; meaningful for pending rows. */
export function agingBucketExpression(columns: InvoiceOptionalColumns): string {
  const overdue = overdueExpression(columns);
  const days = daysOverdueExpression(columns);
  return `CASE WHEN NOT ${overdue} THEN 'not_due'
    WHEN ${days} <= 30 THEN '1-30'
    WHEN ${days} <= 60 THEN '31-60'
    WHEN ${days} <= 90 THEN '61-90'
    ELSE '90+' END`;
}

/** SQL boolean: a pending row in `bucket`. */
export function agingCondition(bucket: AgingBucket, columns: InvoiceOptionalColumns): string {
  const overdue = overdueExpression(columns);
  const days = daysOverdueExpression(columns);
  switch (bucket) {
    case 'not_due':
      return `(status = 'pending' AND NOT ${overdue})`;
    case '1-30':
      return `(${overdue} AND ${days} BETWEEN 1 AND 30)`;
    case '31-60':
      return `(${overdue} AND ${days} BETWEEN 31 AND 60)`;
    case '61-90':
      return `(${overdue} AND ${days} BETWEEN 61 AND 90)`;
    case '90+':
      return `(${overdue} AND ${days} > 90)`;
  }
}

/** WHERE clause (with leading 'WHERE ', or '') and its parameters for the list filters. */
export function buildInvoiceWhere(
  filters: Pick<InvoiceListFilters, 'status' | 'search' | 'customer' | 'delivery' | 'aging'> & { currency?: string },
  columns: InvoiceOptionalColumns,
): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const noEmail = noEmailExpression(columns);

  if (filters.status === 'overdue') {
    where.push(overdueExpression(columns));
  } else if (filters.status && filters.status !== 'all') {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters.aging) where.push(agingCondition(filters.aging, columns));
  if (filters.search) {
    params.push(`%${filters.search}%`);
    const p = `$${params.length}`;
    where.push(`(invoice_number ILIKE ${p} OR customer_name ILIKE ${p} OR customer_code ILIKE ${p} OR customer_email ILIKE ${p})`);
  }
  if (filters.customer) {
    params.push(filters.customer);
    where.push(`customer_code = $${params.length}`);
  }
  if (filters.delivery === 'no_email') where.push(noEmail);
  if (filters.delivery === 'emailed') where.push(`NOT ${noEmail}`);
  const currency = parseCurrencyFilter(filters.currency);
  if (currency) {
    params.push(currency);
    where.push(`${CURRENCY_SQL} = $${params.length}`);
  }

  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

/** SQL expression for a whitelisted sort key. */
export function sortExpression(key: SortKey, columns: InvoiceOptionalColumns): string {
  switch (key) {
    case 'number':
      return invoiceNumberSortExpression();
    case 'date':
      return invoiceDateExpression(columns);
    case 'due':
      return effectiveDueDateExpression(columns);
    case 'customer':
      return `lower(COALESCE(customer_name, ''))`;
    case 'total':
      return 'total';
    case 'status':
      return `COALESCE(status, '')`;
    case 'overdue':
      return daysOverdueExpression(columns);
  }
}

/** ORDER BY text: the chosen key, then the invoice number as a stable tie-break. */
export function orderByClause(sort: SortKey, dir: SortDir, columns: InvoiceOptionalColumns): string {
  const d = dir === 'asc' ? 'ASC' : 'DESC';
  const number = invoiceNumberSortExpression();
  const parts = sort === 'number' ? [] : [`${sortExpression(sort, columns)} ${d} NULLS LAST`];
  parts.push(`${number} ${d} NULLS LAST`, `invoice_number ${d}`);
  return `ORDER BY ${parts.join(', ')}`;
}

function optional(enabled: boolean, column: string, fallback: string, alias = column) {
  return enabled ? `${column} AS ${alias}` : `${fallback} AS ${alias}`;
}

/** SELECT list of a list row (and the base of an export row). */
export function listSelectColumns(columns: InvoiceListColumns): string {
  return [
    'invoice_number',
    'customer_name',
    'customer_code',
    'customer_email',
    optional(columns.customerPhone, 'customer_phone', 'NULL::text'),
    'total',
    'currency',
    'status',
    `${columns.invoiceDate ? `to_char(invoice_date::date, 'YYYY-MM-DD')` : 'NULL::text'} AS invoice_date`,
    `${columns.dueDate ? `to_char(due_date::date, 'YYYY-MM-DD')` : 'NULL::text'} AS due_date`,
    `to_char(${effectiveDueDateExpression(columns)}, 'YYYY-MM-DD') AS effective_due_date`,
    optional(columns.dueDateSource, 'due_date_source', 'NULL::text'),
    `${overdueExpression(columns)} AS is_overdue`,
    `${daysOverdueExpression(columns)} AS days_overdue`,
    'mollie_checkout',
    optional(columns.driveFileUrl, 'drive_file_url', 'NULL::text'),
    optional(columns.driveFileId, 'drive_file_id', 'NULL::text'),
    optional(columns.customerFolderId, 'customer_folder_id', 'NULL::text'),
    optional(columns.paymentLinkExpiresAt, 'payment_link_expires_at', 'NULL::timestamptz'),
    optional(columns.sentAt, 'sent_at', 'NULL::timestamptz'),
    'reminder_count',
    optional(columns.lastCustomerReminderAt, 'last_customer_reminder_at', 'NULL::timestamptz'),
    optional(columns.nextAdminReminderAt, 'next_admin_reminder_at', 'NULL::timestamptz'),
    `${noEmailExpression(columns)} AS no_email`,
    optional(columns.sendingStartedAt, 'sending_started_at', 'NULL::timestamptz'),
    `${stuckSendingExpression(columns)} AS sending_stuck`,
    optional(columns.paidAt, 'paid_at', 'NULL::timestamptz'),
    optional(columns.paymentMethod, 'payment_method', 'NULL::text'),
  ].join(',\n      ');
}

// ------------------------------------------------------------------------------------------------
// Rows
// ------------------------------------------------------------------------------------------------

export type InvoiceListRow = Invoice & {
  due_date_source: string | null;
  sending_started_at: DbTimestamp | null;
  sending_stuck: boolean | null;
  paid_at: DbTimestamp | null;
  payment_method: string | null;
};

export type InvoiceExportRow = InvoiceListRow & {
  subtotal_excl_vat: string | number | null;
  vat_amount: string | number | null;
  accountant_handoff_at: DbTimestamp | null;
};

export type InvoicePage = {
  rows: InvoiceListRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

/** One page of the list. A page past the end is clamped to the last page. */
export async function getInvoicePage(q: InvoiceListQuery): Promise<InvoicePage> {
  const columns = await invoiceListColumns();
  const where = buildInvoiceWhere(q, columns);
  const countRows = await query<{ count: string }>(`SELECT COUNT(*) AS count FROM invoices ${where.sql}`, where.params);
  const total = Number(countRows[0]?.count || 0);
  const pageCount = Math.max(1, Math.ceil(total / q.pageSize));
  const page = Math.min(q.page, pageCount);
  const params = [...where.params, q.pageSize, (page - 1) * q.pageSize];
  const rows = total
    ? await query<InvoiceListRow>(
        `SELECT
      ${listSelectColumns(columns)}
    FROM invoices
    ${where.sql}
    ${orderByClause(q.sort, q.dir, columns)}
    LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      )
    : [];
  return { rows, total, page, pageSize: q.pageSize, pageCount };
}

export const EXPORT_ROW_LIMIT = 20000;

/** All rows matching the list filters and sort (no paging), capped at EXPORT_ROW_LIMIT. */
export async function getInvoiceExportRows(
  filters: InvoiceListFilters,
  limit = EXPORT_ROW_LIMIT,
): Promise<InvoiceExportRow[]> {
  const columns = await invoiceListColumns();
  const where = buildInvoiceWhere(filters, columns);
  const params = [...where.params, Math.max(1, Math.min(limit, EXPORT_ROW_LIMIT))];
  return query<InvoiceExportRow>(
    `SELECT
      ${listSelectColumns(columns)},
      ${optional(columns.subtotalExclVat, 'subtotal_excl_vat', 'NULL::numeric')},
      ${optional(columns.vatAmount, 'vat_amount', 'NULL::numeric')},
      ${optional(columns.accountantHandoffAt, 'accountant_handoff_at', 'NULL::timestamptz')}
    FROM invoices
    ${where.sql}
    ${orderByClause(filters.sort, filters.dir, columns)}
    LIMIT $${params.length}`,
    params,
  );
}

// ------------------------------------------------------------------------------------------------
// Stats (status 'sending' excluded everywhere)
// ------------------------------------------------------------------------------------------------

export type CurrencyStatRow = {
  currency: string;
  total: string;
  pending: string;
  paid: string;
  pending_no_email: string;
  pending_amount: string | null;
  paid_amount: string | null;
  overdue: string;
  overdue_amount: string | null;
  overdue_no_email: string;
};

export type InvoiceStats = {
  total: number;
  pending: number;
  paid: number;
  pendingNoEmail: number;
  overdue: number;
  overdueNoEmail: number;
  pendingAmounts: Array<{ currency: string; amount: number }>;
  paidAmounts: Array<{ currency: string; amount: number }>;
  overdueAmounts: Array<{ currency: string; amount: number }>;
};

/** Adds up the per-currency stat rows: counts across currencies, amounts per currency. */
export function summarizeStats(rows: CurrencyStatRow[]): InvoiceStats {
  const n = (v: string | number | null | undefined) => Number(v || 0) || 0;
  const amounts = (key: 'pending_amount' | 'paid_amount' | 'overdue_amount', countKey: 'pending' | 'paid' | 'overdue') =>
    sumByCurrency(rows.filter((r) => n(r[countKey]) > 0).map((r) => ({ currency: r.currency, amount: r[key] })));
  return {
    total: rows.reduce((s, r) => s + n(r.total), 0),
    pending: rows.reduce((s, r) => s + n(r.pending), 0),
    paid: rows.reduce((s, r) => s + n(r.paid), 0),
    pendingNoEmail: rows.reduce((s, r) => s + n(r.pending_no_email), 0),
    overdue: rows.reduce((s, r) => s + n(r.overdue), 0),
    overdueNoEmail: rows.reduce((s, r) => s + n(r.overdue_no_email), 0),
    pendingAmounts: amounts('pending_amount', 'pending'),
    paidAmounts: amounts('paid_amount', 'paid'),
    overdueAmounts: amounts('overdue_amount', 'overdue'),
  };
}

export const EMPTY_STATS: InvoiceStats = summarizeStats([]);

export async function getInvoiceStats(): Promise<InvoiceStats> {
  const columns = await invoiceOptionalColumns();
  const noEmail = noEmailExpression(columns);
  const overdue = overdueExpression(columns);
  const rows = await query<CurrencyStatRow>(`
    SELECT ${CURRENCY_SQL} AS currency,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status = 'pending') AS pending,
      COUNT(*) FILTER (WHERE status = 'paid') AS paid,
      COUNT(*) FILTER (WHERE status = 'pending' AND ${noEmail}) AS pending_no_email,
      COALESCE(SUM(total) FILTER (WHERE status = 'pending'), 0) AS pending_amount,
      COALESCE(SUM(total) FILTER (WHERE status = 'paid'), 0) AS paid_amount,
      COUNT(*) FILTER (WHERE ${overdue}) AS overdue,
      COALESCE(SUM(total) FILTER (WHERE ${overdue}), 0) AS overdue_amount,
      COUNT(*) FILTER (WHERE ${overdue} AND ${noEmail}) AS overdue_no_email
    FROM invoices
    WHERE ${COUNTED_SQL}
    GROUP BY 1
    ORDER BY 1
  `);
  return summarizeStats(rows);
}

export type AgingRow = { currency: string; bucket: string; count: string; amount: string | null };
export type AgingCell = { count: number; amount: number };
export type AgingByCurrency = { currency: string; buckets: Record<AgingBucket, AgingCell>; total: AgingCell };

/** Aging rows -> one line per currency with all five buckets (EUR first). */
export function agingTable(rows: AgingRow[]): AgingByCurrency[] {
  const map = new Map<string, AgingByCurrency>();
  for (const row of rows) {
    if (!(AGING_BUCKETS as readonly string[]).includes(row.bucket)) continue;
    const currency = normalizeCurrency(row.currency);
    let line = map.get(currency);
    if (!line) {
      const buckets = Object.fromEntries(AGING_BUCKETS.map((b) => [b, { count: 0, amount: 0 }])) as Record<AgingBucket, AgingCell>;
      line = { currency, buckets, total: { count: 0, amount: 0 } };
      map.set(currency, line);
    }
    const count = Number(row.count || 0) || 0;
    const amount = Number(row.amount || 0) || 0;
    const cell = line.buckets[row.bucket as AgingBucket];
    cell.count += count;
    cell.amount = Math.round((cell.amount + amount) * 100) / 100;
    line.total.count += count;
    line.total.amount = Math.round((line.total.amount + amount) * 100) / 100;
  }
  const order = [...map.keys()].sort(compareCurrency);
  return order.map((c) => map.get(c)!).filter(Boolean);
}

export async function getAgingStats(): Promise<AgingByCurrency[]> {
  const columns = await invoiceOptionalColumns();
  const rows = await query<AgingRow>(`
    SELECT currency, bucket, COUNT(*) AS count, COALESCE(SUM(total), 0) AS amount
    FROM (
      SELECT ${CURRENCY_SQL} AS currency, ${agingBucketExpression(columns)} AS bucket, total
      FROM invoices
      WHERE status = 'pending'
    ) aged
    GROUP BY currency, bucket
  `);
  return agingTable(rows);
}

export type StatusCurrencyRow = { status: string; currency: string; count: string; amount: string | null };
export type StatusStat = { status: string; count: number; amounts: Array<{ currency: string; amount: number }> };

/** Status x currency rows -> one line per status (count over all currencies, amount per currency), most first. */
export function statusTable(rows: StatusCurrencyRow[]): StatusStat[] {
  const map = new Map<string, { count: number; amounts: CurrencyAmount[] }>();
  for (const row of rows) {
    const key = row.status || 'unknown';
    const line = map.get(key) ?? { count: 0, amounts: [] };
    line.count += Number(row.count || 0) || 0;
    line.amounts.push({ currency: row.currency, amount: row.amount });
    map.set(key, line);
  }
  return [...map.entries()]
    .map(([status, line]) => ({ status, count: line.count, amounts: sumByCurrency(line.amounts) }))
    .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
}

export async function getStatusStats(): Promise<StatusStat[]> {
  const rows = await query<StatusCurrencyRow>(`
    SELECT COALESCE(status, 'unknown') AS status, ${CURRENCY_SQL} AS currency,
      COUNT(*) AS count, COALESCE(SUM(total), 0) AS amount
    FROM invoices
    WHERE ${COUNTED_SQL}
    GROUP BY 1, 2
  `);
  return statusTable(rows);
}

/** Row counts behind the status tabs of the list. */
export type InvoiceStatusCounts = {
  /** Every row the list shows with status 'all' (status 'sending' included, as in the list). */
  all: number;
  /** Pending and past the due date (the 'overdue' tab). */
  overdue: number;
  /** Rows per stored status ('pending', 'paid', 'sending', 'failed', ...). */
  byStatus: Record<string, number>;
};

/**
 * Status tab counts that follow the list's other filters (search, customer, aging, delivery,
 * currency): the same WHERE as getInvoicePage, minus the status condition, so every tab shows
 * how many rows it would list.
 */
export async function getInvoiceStatusCounts(
  filters: Pick<InvoiceListFilters, 'search' | 'customer' | 'delivery' | 'aging'> & { currency?: string },
): Promise<InvoiceStatusCounts> {
  const columns = await invoiceOptionalColumns();
  const where = buildInvoiceWhere({ ...filters, status: 'all' }, columns);
  const rows = await query<{ status: string | null; count: string; overdue: string }>(
    `SELECT status, COUNT(*) AS count, COUNT(*) FILTER (WHERE ${overdueExpression(columns)}) AS overdue
    FROM invoices
    ${where.sql}
    GROUP BY 1`,
    where.params,
  );
  const counts: InvoiceStatusCounts = { all: 0, overdue: 0, byStatus: {} };
  for (const row of rows) {
    const count = Number(row.count || 0) || 0;
    const key = String(row.status ?? '').toLowerCase();
    counts.all += count;
    counts.overdue += Number(row.overdue || 0) || 0;
    if (key) counts.byStatus[key] = (counts.byStatus[key] ?? 0) + count;
  }
  return counts;
}

export type MonthCurrencyRow = { month_key: string; month: string; currency: string; total_amount: string | null; invoice_count: string };
export type MonthStat = { monthKey: string; month: string; currency: string; amount: number; count: number; percent: number };

/** Monthly rows with a bar width (0-100) relative to the largest month OF THE SAME CURRENCY. */
export function monthlyBars(rows: MonthCurrencyRow[]): MonthStat[] {
  const items = rows.map((row) => ({
    monthKey: row.month_key,
    month: row.month,
    currency: normalizeCurrency(row.currency),
    amount: Number(row.total_amount || 0) || 0,
    count: Number(row.invoice_count || 0) || 0,
  }));
  const max = new Map<string, number>();
  for (const item of items) max.set(item.currency, Math.max(max.get(item.currency) ?? 0, item.amount));
  const currencyOrder = [...max.keys()].sort(compareCurrency);
  return items
    .map((item) => {
      const top = max.get(item.currency) ?? 0;
      return { ...item, percent: top > 0 ? Math.max(0, Math.min(100, (item.amount / top) * 100)) : 0 };
    })
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey) || currencyOrder.indexOf(a.currency) - currencyOrder.indexOf(b.currency));
}

export async function getMonthlyStats(): Promise<MonthStat[]> {
  const columns = await invoiceOptionalColumns();
  if (!columns.sentAt && !columns.invoiceDate && !columns.createdAt) return [];
  // The date is timestamptz: convert to Amsterdam wall time before bucketing, so an invoice sent at
  // 00:30 local on the 1st lands in the right month. Window: this month plus the 5 before it.
  const local = `(${invoiceDateExpression(columns)})::timestamptz AT TIME ZONE '${CRM_TIME_ZONE}'`;
  const month = `date_trunc('month', ${local})`;
  const rows = await query<MonthCurrencyRow>(`
    SELECT to_char(${month}, 'YYYY-MM') AS month_key, to_char(${month}, 'Mon YYYY') AS month,
      ${CURRENCY_SQL} AS currency,
      COALESCE(SUM(total), 0) AS total_amount, COUNT(*) AS invoice_count
    FROM invoices
    WHERE ${COUNTED_SQL}
      AND ${local} >= date_trunc('month', now() AT TIME ZONE '${CRM_TIME_ZONE}') - interval '5 months'
    GROUP BY ${month}, 3
  `);
  return monthlyBars(rows);
}

export type CustomerOption = { customer_code: string; customer_name: string | null };

export async function getCustomerOptions(): Promise<CustomerOption[]> {
  return query<CustomerOption>(`
    SELECT customer_code, MAX(customer_name) AS customer_name
    FROM invoices
    WHERE customer_code IS NOT NULL AND customer_code <> ''
    GROUP BY customer_code
    ORDER BY MAX(customer_name) ASC NULLS LAST, customer_code ASC
  `);
}

export type StuckSendingRow = {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  total: string | number | null;
  currency: string | null;
  sending_started_at: DbTimestamp | null;
};

/** How many stuck rows the warning panel lists; stuckCount says how many there are in total. */
export const STUCK_SENDING_LIST_LIMIT = 50;

export type SendingSummary = {
  /** Rows in the 'sending' outbox. */
  count: number;
  /** Rows stuck there for more than 15 minutes (the real total, not capped). */
  stuckCount: number;
  /** The oldest stuck rows, at most STUCK_SENDING_LIST_LIMIT. */
  stuck: StuckSendingRow[];
};

/** How many rows are in the 'sending' outbox, and the ones stuck there for more than 15 minutes. */
export async function getSendingSummary(): Promise<SendingSummary> {
  const columns = await invoiceListColumns();
  const stuckSql = stuckSendingExpression(columns);
  const countRows = await query<{ count: string; stuck_count: string }>(`
    SELECT COUNT(*) AS count, COUNT(*) FILTER (WHERE ${stuckSql}) AS stuck_count
    FROM invoices
    WHERE status = 'sending'
  `);
  const count = Number(countRows[0]?.count || 0);
  const stuckCount = Number(countRows[0]?.stuck_count || 0);
  if (!stuckCount) return { count, stuckCount: 0, stuck: [] };
  const stuck = await query<StuckSendingRow>(`
    SELECT invoice_number, customer_name, customer_code, customer_email, total, currency, sending_started_at
    FROM invoices
    WHERE ${stuckSql}
    ORDER BY sending_started_at ASC, invoice_number ASC
    LIMIT ${STUCK_SENDING_LIST_LIMIT}
  `);
  return { count, stuckCount, stuck };
}

// ------------------------------------------------------------------------------------------------
// Display helpers
// ------------------------------------------------------------------------------------------------

/**
 * Where the effective due date came from, for the Due column. due_date_source (main v43):
 * 'invoice', 'invoice_term_<N>', 'default_<N>_days'. Without it: no due_date stored means the
 * CRM computed it from the payment term. null when unknown.
 */
export function dueSourceLabel(row: {
  due_date_source?: string | null;
  due_date?: DbTimestamp | null;
  effective_due_date?: string | null;
}, termDays: number = paymentTermDays()): string | null {
  const source = String(row.due_date_source ?? '').trim();
  if (source === 'invoice') return 'From invoice';
  let m = /^invoice_term_(\d{1,3})$/.exec(source);
  if (m) return `Invoice terms (${Number(m[1])} days)`;
  m = /^default_(\d{1,3})_days$/.exec(source);
  if (m) return `Default term (${Number(m[1])} days)`;
  if (source) return source.slice(0, 40);
  if (!row.due_date && row.effective_due_date) return `Default term (${termDays} days)`;
  return null;
}

// ------------------------------------------------------------------------------------------------
// CSV export (Dutch Excel dialect of lib/csv.ts: ';', BOM, CRLF, decimal comma)
// ------------------------------------------------------------------------------------------------

export const INVOICE_EXPORT_HEADER = [
  'Invoice number', 'Invoice date', 'Due date', 'Customer code', 'Customer name', 'Email', 'Phone',
  'Currency', 'Subtotal excl VAT', 'VAT', 'Total', 'Status', 'Paid at', 'Payment method',
  'Reminders sent', 'Last reminder', 'Accountant handoff', 'Mollie link',
];

const dashToBlank = (text: string) => (text === '—' ? '' : text);

/** The whole CSV document for `rows` (VAT and payment columns stay empty when unknown / not migrated). */
export function invoiceExportCsv(rows: InvoiceExportRow[]): string {
  const lines = [INVOICE_EXPORT_HEADER.join(EXCEL_NL_SEPARATOR)];
  for (const r of rows) {
    lines.push(
      [
        excelNlCell(r.invoice_number),
        dashToBlank(dateOnly(r.invoice_date)),
        dashToBlank(dateOnly(r.effective_due_date ?? r.due_date)),
        excelNlDigitsCell(r.customer_code),
        excelNlCell(r.customer_name),
        excelNlCell(r.customer_email),
        excelNlDigitsCell(r.customer_phone),
        excelNlCell(normalizeCurrency(r.currency)),
        r.subtotal_excl_vat === null || r.subtotal_excl_vat === undefined ? '' : excelNlAmount(r.subtotal_excl_vat),
        r.vat_amount === null || r.vat_amount === undefined ? '' : excelNlAmount(r.vat_amount),
        r.total === null || r.total === undefined ? '' : excelNlAmount(r.total),
        excelNlCell(r.status),
        dashToBlank(dateTime(r.paid_at)),
        excelNlCell(r.payment_method),
        String(r.reminder_count ?? ''),
        dashToBlank(dateTime(r.last_customer_reminder_at)),
        dashToBlank(dateTime(r.accountant_handoff_at)),
        excelNlCell(r.mollie_checkout),
      ].join(EXCEL_NL_SEPARATOR),
    );
  }
  return excelNlDocument(lines);
}
