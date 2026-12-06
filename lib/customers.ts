import { query } from './db';
import { sumByCurrency, todayIso, type CurrencyAmount, currencyGroupSql } from './format';
import { invoiceSchema } from './invoice-detail';
import {
  CRM_TIME_ZONE,
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceNumberSortExpression,
  invoiceOptionalColumns,
  maxCustomerReminders,
  noEmailExpression,
  overdueExpression,
  type InvoiceOptionalColumns,
} from './schema';
import type { Customer, DbTimestamp } from './types';

/**
 * SQL text 'YYYY-MM-DD': the invoice's calendar day. invoice_date first (a DATE: no time-zone shift),
 * else the Europe/Amsterdam day of sent_at, else of created_at; each part only when its column exists.
 * Used for the "Invoice date" of the customer statement and the accountant list / export.
 */
export function invoiceDayExpression(
  columns: Pick<InvoiceOptionalColumns, 'invoiceDate' | 'sentAt' | 'createdAt'>,
): string {
  const parts: string[] = [];
  if (columns.invoiceDate) parts.push(`to_char(invoice_date::date, 'YYYY-MM-DD')`);
  if (columns.sentAt) parts.push(`to_char(sent_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')`);
  if (columns.createdAt) parts.push(`to_char(created_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')`);
  if (!parts.length) return 'NULL::text';
  return parts.length === 1 ? parts[0] : `COALESCE(${parts.join(', ')})`;
}

/**
 * Link to a customer's page from any invoice-like row. The key is the row's customer_code, else
 * its e-mail, else its name (the same order as customer_key below); the customer page resolves a
 * key that matches a code, e-mail or name to that customer's whole group.
 */
export function customerHref(row: {
  customer_code?: string | null;
  customer_email?: string | null;
  customer_name?: string | null;
  invoice_number?: string | null;
}): string | null {
  const key = [row.customer_code, row.customer_email, row.customer_name, row.invoice_number]
    .map((v) => String(v ?? '').trim())
    .find((v) => v.length > 0);
  return key ? `/customers/${encodeURIComponent(key)}` : null;
}

/** SQL currency code of a row: the stored code, 'EUR' when empty (never mixed into another currency). */
export const CURRENCY_SQL = currencyGroupSql('currency');

/**
 * The shared customer grouping, as two CTEs (`base`, `normalized`) to put after WITH.
 *
 * Grouping key (customer_key): customer_code, else e-mail, else name. Invoices saved WITHOUT an
 * e-mail (n8n v41 'no_email') borrow the e-mail used by another invoice of the same salon name,
 * so a salon is not split into an "e-mail" row and a "name" row. Used by both the customer list
 * and the customer page, so a key from the list always resolves to the same group.
 */
export function customerCtes(columns: InvoiceOptionalColumns): string {
  return `base AS (
      SELECT
        invoice_number, customer_code, customer_name,
        NULLIF(btrim(customer_email), '') AS customer_email,
        ${columns.customerPhone ? 'customer_phone,' : 'NULL::text AS customer_phone,'}
        ${columns.customerFolderId ? 'customer_folder_id,' : 'NULL::text AS customer_folder_id,'}
        total, ${CURRENCY_SQL} AS currency, status,
        ${invoiceDateExpression(columns)} AS sort_date,
        ${overdueExpression(columns)} AS is_overdue
      FROM invoices
    ),
    normalized AS (
      SELECT
        COALESCE(
          NULLIF(customer_code, ''),
          customer_email,
          MAX(customer_email) OVER (PARTITION BY lower(btrim(customer_name))),
          NULLIF(customer_name, ''),
          invoice_number
        ) AS customer_key,
        *
      FROM base
    )`;
}

/**
 * WITH clause that resolves a customer key ($1) to the customer_key groups it names, as CTE
 * `customer_keys`: the union of the group whose customer_key equals the key AND every group that
 * has an invoice whose code, e-mail (case-insensitive) or name (case-insensitive, trimmed) equals
 * the key. So an e-mail key also brings in the same customer's invoices that carry a code.
 * Invoices with no code, e-mail or name are matched by invoice number (customerHref's last fallback).
 */
export function customerKeyResolutionSql(columns: InvoiceOptionalColumns): string {
  return `WITH ${customerCtes(columns)},
    direct_keys AS (
      SELECT DISTINCT customer_key FROM normalized WHERE customer_key = $1
    ),
    indirect_keys AS (
      SELECT DISTINCT customer_key FROM normalized
      WHERE btrim(customer_code) = btrim($1)
        OR lower(customer_email) = lower(btrim($1))
        OR lower(btrim(customer_name)) = lower(btrim($1))
        OR (
          invoice_number = $1
          AND COALESCE(btrim(customer_code), '') = ''
          AND customer_email IS NULL
          AND COALESCE(btrim(customer_name), '') = ''
        )
    ),
    customer_keys AS (
      SELECT customer_key FROM direct_keys
      UNION
      SELECT customer_key FROM indirect_keys
    )`;
}

/** Escapes % _ and \ for a LIKE/ILIKE pattern (default escape character). */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export type CustomerSummary = Customer & {
  customer_key: string;
  /** Open (pending) amount per currency; 'sending' rows are not counted. */
  pending_totals: CurrencyAmount[];
  overdue_count: number;
};

/**
 * One row per customer, used by /customers and /api/customers.
 *
 * Contact e-mail is the latest NON-empty one, so a newer no-email invoice does not hide the
 * address. Open amounts are grouped by currency (pending_totals); total_pending is only filled
 * when all open invoices share one currency (NULL otherwise, never a mixed sum).
 */
export async function getCustomers(limit = 300, search = ''): Promise<CustomerSummary[]> {
  const columns = await invoiceOptionalColumns();
  const phoneSelect = columns.customerPhone ? 'latest.customer_phone' : 'NULL::text';
  const folderSelect = columns.customerFolderId ? 'latest.customer_folder_id' : 'NULL::text';
  const sortInvoiceNumber = invoiceNumberSortExpression();
  const q = search.trim().slice(0, 200);

  const rows = await query<CustomerSummary>(
    `
    WITH ${customerCtes(columns)},
    summary AS (
      SELECT customer_key, COUNT(*)::int AS invoice_count,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
        COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_count,
        COUNT(*) FILTER (WHERE is_overdue)::int AS overdue_count
      FROM normalized GROUP BY customer_key
    ),
    pending_currency AS (
      SELECT customer_key, currency, COALESCE(SUM(total), 0) AS amount
      FROM normalized WHERE status = 'pending'
      GROUP BY customer_key, currency
    ),
    pending_totals AS (
      SELECT customer_key,
        json_agg(json_build_object('currency', currency, 'amount', amount) ORDER BY currency) AS pending_totals,
        CASE WHEN COUNT(*) = 1 THEN MAX(amount) END AS total_pending
      FROM pending_currency GROUP BY customer_key
    ),
    latest AS (
      SELECT DISTINCT ON (customer_key)
        customer_key, customer_code, customer_name, customer_phone, customer_folder_id
      FROM normalized ORDER BY customer_key, ${sortInvoiceNumber} DESC NULLS LAST, invoice_number DESC
    ),
    latest_email AS (
      SELECT DISTINCT ON (customer_key) customer_key, customer_email
      FROM normalized
      WHERE customer_email IS NOT NULL
      ORDER BY customer_key, ${sortInvoiceNumber} DESC NULLS LAST, invoice_number DESC
    )
    SELECT summary.customer_key, latest.customer_code, latest.customer_name, latest_email.customer_email,
      ${phoneSelect} AS customer_phone, ${folderSelect} AS customer_folder_id,
      summary.invoice_count, summary.pending_count, summary.paid_count, summary.overdue_count,
      COALESCE(pending_totals.pending_totals, '[]'::json) AS pending_totals,
      CASE WHEN pending_totals.customer_key IS NULL THEN 0 ELSE pending_totals.total_pending END AS total_pending
    FROM summary
    JOIN latest ON latest.customer_key = summary.customer_key
    LEFT JOIN latest_email ON latest_email.customer_key = summary.customer_key
    LEFT JOIN pending_totals ON pending_totals.customer_key = summary.customer_key
    WHERE $2::text IS NULL
      OR summary.customer_key ILIKE $2
      OR latest.customer_name ILIKE $2
      OR latest.customer_code ILIKE $2
      OR latest_email.customer_email ILIKE $2
    ORDER BY latest.customer_name ASC NULLS LAST
    LIMIT $1
    `,
    [limit, q ? likePattern(q) : null],
  );
  return rows.map((row) => ({ ...row, pending_totals: Array.isArray(row.pending_totals) ? row.pending_totals : [] }));
}

// ---------------------------------------------------------------------------------------------
// Customer page and statement
// ---------------------------------------------------------------------------------------------

export type CustomerInvoice = {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_folder_id: string | null;
  total: string | number | null;
  currency: string;
  status: string | null;
  /** 'YYYY-MM-DD' (Amsterdam calendar day) */
  invoice_day: string | null;
  /** 'YYYY-MM-DD' */
  effective_due_date: string | null;
  is_overdue: boolean | null;
  days_overdue: number | null;
  paid_at: DbTimestamp | null;
  /** 'YYYY-MM-DD' (Amsterdam calendar day of paid_at) */
  paid_day: string | null;
  no_email: boolean | null;
  reminder_count: number | null;
  accountant_handoff_at: DbTimestamp | null;
  /** status 'sending' for more than 15 minutes */
  sending_stuck: boolean | null;
};

export type CustomerContact = {
  customer_key: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_folder_id: string | null;
};

export type CustomerDetail = {
  contact: CustomerContact;
  invoices: CustomerInvoice[];
  maxReminders: number;
  /** Number of invoices in the group(s); more than invoices.length when the history was cut. */
  totalCount: number;
  /** Older history was left out (see MAX_CUSTOMER_INVOICES). Open items are never left out. */
  truncated: boolean;
};

/** Newest invoices always listed; older ones only when still open or paid this year. */
export const MAX_CUSTOMER_INVOICES = 2000;
/** Safety cap on the rows of one customer page. */
const HARD_CAP_CUSTOMER_INVOICES = 20000;

/**
 * Invoices of the customer group(s) a key resolves to, newest first; null when nothing matches.
 * The newest MAX_CUSTOMER_INVOICES invoices are listed, plus every older invoice that is still open
 * (pending) or was paid this year, so the KPIs and the statement always cover the whole group.
 */
export async function getCustomerDetail(key: string): Promise<CustomerDetail | null> {
  const wanted = String(key ?? '').trim();
  if (!wanted || wanted.length > 300) return null;
  const [columns, schema] = await Promise.all([invoiceOptionalColumns(), invoiceSchema()]);
  const has = (name: string) => schema.columns.has(name);
  const paidAt = has('paid_at') ? 'paid_at' : 'NULL::timestamptz';
  const invoiceDay = invoiceDayExpression(columns);

  const sendingStuck = has('sending_started_at')
    ? `COALESCE(status = 'sending' AND sending_started_at < now() - interval '15 minutes', false)`
    : 'false';

  const rows = await query<CustomerInvoice & { customer_key: string; total_count: number }>(
    `${customerKeyResolutionSql(columns)},
    members AS (
      SELECT invoice_number, customer_key FROM normalized
      WHERE customer_key IN (SELECT customer_key FROM customer_keys)
    ),
    ranked AS (
    SELECT
      i.invoice_number,
      members.customer_key,
      i.customer_name,
      i.customer_code,
      NULLIF(btrim(i.customer_email), '') AS customer_email,
      ${columns.customerPhone ? 'i.customer_phone' : 'NULL::text'} AS customer_phone,
      ${columns.customerFolderId ? 'i.customer_folder_id' : 'NULL::text'} AS customer_folder_id,
      i.total,
      i.currency,
      i.status,
      i.invoice_day,
      i.effective_due_date,
      i.is_overdue,
      i.days_overdue,
      i.paid_at,
      to_char(i.paid_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD') AS paid_day,
      i.no_email,
      i.reminder_count,
      i.accountant_handoff_at,
      i.sending_stuck,
      row_number() OVER (ORDER BY i.number_sort DESC NULLS LAST, i.invoice_number DESC) AS rn,
      COUNT(*) OVER ()::int AS total_count
    FROM (
      SELECT
        invoice_number, customer_name, customer_code, customer_email,
        ${columns.customerPhone ? 'customer_phone,' : ''}
        ${columns.customerFolderId ? 'customer_folder_id,' : ''}
        total,
        ${CURRENCY_SQL} AS currency,
        status,
        ${invoiceDay} AS invoice_day,
        to_char(${effectiveDueDateExpression(columns)}, 'YYYY-MM-DD') AS effective_due_date,
        ${overdueExpression(columns)} AS is_overdue,
        ${daysOverdueExpression(columns)} AS days_overdue,
        ${paidAt} AS paid_at,
        ${noEmailExpression(columns)} AS no_email,
        ${has('reminder_count') ? 'COALESCE(reminder_count, 0)::int' : '0'} AS reminder_count,
        ${columns.accountantHandoffAt ? 'accountant_handoff_at' : 'NULL::timestamptz'} AS accountant_handoff_at,
        ${sendingStuck} AS sending_stuck,
        ${invoiceNumberSortExpression()} AS number_sort
      FROM invoices
    ) i
    JOIN members ON members.invoice_number = i.invoice_number
    )
    SELECT * FROM ranked
    WHERE rn <= ${MAX_CUSTOMER_INVOICES}
      OR lower(status) = 'pending'
      OR (
        lower(status) = 'paid'
        AND left(COALESCE(paid_day, invoice_day), 4) = to_char(now() AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY')
      )
    ORDER BY rn
    LIMIT ${HARD_CAP_CUSTOMER_INVOICES}`,
    [wanted],
  );

  if (!rows.length) return null;
  const totalCount = Number(rows[0].total_count) || rows.length;
  return {
    contact: customerContact(rows, rows[0].customer_key || wanted),
    invoices: rows,
    maxReminders: maxCustomerReminders(),
    totalCount,
    truncated: totalCount > rows.length,
  };
}

type ContactSource = Pick<
  CustomerInvoice,
  'customer_name' | 'customer_code' | 'customer_email' | 'customer_phone' | 'customer_folder_id'
>;

/** Contact block from invoices sorted newest first: the latest non-empty value of each field. */
export function customerContact(rows: ContactSource[], key: string): CustomerContact {
  const first = (pick: (r: ContactSource) => string | null | undefined) => {
    for (const row of rows) {
      const v = String(pick(row) ?? '').trim();
      if (v) return v;
    }
    return null;
  };
  return {
    customer_key: key,
    customer_name: first((r) => r.customer_name),
    customer_code: first((r) => r.customer_code),
    customer_email: first((r) => r.customer_email),
    customer_phone: first((r) => r.customer_phone),
    customer_folder_id: first((r) => r.customer_folder_id),
  };
}

type KpiSource = Pick<CustomerInvoice, 'status' | 'total' | 'currency' | 'is_overdue' | 'paid_day' | 'invoice_day'>;

export type CustomerKpis = {
  open: { count: number; totals: Array<{ currency: string; amount: number }> };
  overdue: { count: number; totals: Array<{ currency: string; amount: number }> };
  paidThisYear: { count: number; totals: Array<{ currency: string; amount: number }> };
};

const isStatus = (row: { status: string | null }, status: string) => String(row.status ?? '').toLowerCase() === status;

/**
 * Per-currency KPIs for one customer. Open = pending (never 'sending'), overdue = pending and past
 * due, paid this year = paid with paid_at (else the invoice date) in the current Amsterdam year.
 */
export function customerKpis(rows: KpiSource[], today: string = todayIso()): CustomerKpis {
  const year = today.slice(0, 4);
  const open = rows.filter((r) => isStatus(r, 'pending'));
  const overdue = open.filter((r) => Boolean(r.is_overdue));
  const paid = rows.filter((r) => isStatus(r, 'paid') && String(r.paid_day ?? r.invoice_day ?? '').slice(0, 4) === year);
  const group = (list: KpiSource[]) => ({
    count: list.length,
    totals: sumByCurrency(list.map((r) => ({ currency: r.currency, amount: r.total }))),
  });
  return { open: group(open), overdue: group(overdue), paidThisYear: group(paid) };
}

/** Open items of a statement: pending invoices only ('sending' rows are not on the customer's bill yet). */
export function statementItems<T extends { status: string | null }>(rows: T[]): T[] {
  return rows.filter((r) => isStatus(r, 'pending'));
}

/** Statement totals per currency, EUR first; never adds different currencies together. */
export function statementTotals(rows: Array<{ status: string | null; currency: string | null; total: string | number | null }>) {
  return sumByCurrency(statementItems(rows).map((r) => ({ currency: r.currency, amount: r.total })));
}

// ---------------------------------------------------------------------------------------------
// Read-only helpers for the refreshed customer pages (UI refresh)
// ---------------------------------------------------------------------------------------------

export type CustomerListExtra = {
  customer_key: string;
  /** Newest invoice date of the group (sent_at, invoice_date or created_at; see invoiceDateExpression). */
  last_invoice_at: DbTimestamp | null;
  /** Overdue (pending and past due) amount per currency. */
  overdue_totals: CurrencyAmount[];
};

/**
 * Last invoice date and overdue amounts per currency for the given customer keys (the keys of a
 * getCustomers() page). Same grouping as getCustomers (customerCtes), so the keys line up.
 */
export async function getCustomerListExtras(keys: string[]): Promise<Map<string, CustomerListExtra>> {
  const wanted = [...new Set(keys.map((k) => String(k ?? '')).filter(Boolean))].slice(0, 1000);
  const result = new Map<string, CustomerListExtra>();
  if (!wanted.length) return result;
  const columns = await invoiceOptionalColumns();
  const rows = await query<CustomerListExtra>(
    `
    WITH ${customerCtes(columns)},
    overdue_currency AS (
      SELECT customer_key, currency, COALESCE(SUM(total), 0) AS amount
      FROM normalized WHERE is_overdue
      GROUP BY customer_key, currency
    ),
    latest_date AS (
      SELECT customer_key, MAX(sort_date) AS last_invoice_at
      FROM normalized GROUP BY customer_key
    )
    SELECT latest_date.customer_key, latest_date.last_invoice_at,
      COALESCE((
        SELECT json_agg(json_build_object('currency', o.currency, 'amount', o.amount) ORDER BY o.currency)
        FROM overdue_currency o WHERE o.customer_key = latest_date.customer_key
      ), '[]'::json) AS overdue_totals
    FROM latest_date
    WHERE latest_date.customer_key = ANY($1::text[])
    `,
    [wanted],
  );
  for (const row of rows) {
    result.set(row.customer_key, { ...row, overdue_totals: Array.isArray(row.overdue_totals) ? row.overdue_totals : [] });
  }
  return result;
}

type TotalsSource = Pick<CustomerInvoice, 'status' | 'total' | 'currency'>;

export type CustomerTotals = {
  /** Every listed invoice except those still being sent. */
  invoiced: { count: number; totals: Array<{ currency: string; amount: number }> };
  /** Paid invoices, any year. */
  paid: { count: number; totals: Array<{ currency: string; amount: number }> };
};

/** Invoiced and paid per currency for one customer's listed invoices ('sending' rows are not counted). */
export function customerTotals(rows: TotalsSource[]): CustomerTotals {
  const counted = rows.filter((r) => !isStatus(r, 'sending'));
  const paid = counted.filter((r) => isStatus(r, 'paid'));
  const group = (list: TotalsSource[]) => ({
    count: list.length,
    totals: sumByCurrency(list.map((r) => ({ currency: r.currency, amount: r.total }))),
  });
  return { invoiced: group(counted), paid: group(paid) };
}

export type CustomerMonth = { monthKey: string; paid: number; open: number; overdue: number; count: number };

type MonthSource = Pick<CustomerInvoice, 'status' | 'total' | 'currency' | 'is_overdue' | 'invoice_day'>;

/**
 * One customer's invoices per month ('YYYY-MM' keys given, oldest first) in one currency, split by
 * where they stand today: paid, open (pending, not due yet) and overdue. Other statuses are left out.
 */
export function customerMonthlySplit(rows: MonthSource[], currency: string, monthKeys: string[]): CustomerMonth[] {
  const byMonth = new Map(monthKeys.map((key) => [key, { monthKey: key, paid: 0, open: 0, overdue: 0, count: 0 }]));
  for (const row of rows) {
    if (String(row.currency ?? '') !== currency) continue;
    const month = byMonth.get(String(row.invoice_day ?? '').slice(0, 7));
    if (!month) continue;
    const amount = Number(row.total ?? 0) || 0;
    if (isStatus(row, 'paid')) month.paid += amount;
    else if (isStatus(row, 'pending')) {
      if (row.is_overdue) month.overdue += amount;
      else month.open += amount;
    } else continue;
    month.count += 1;
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  return [...byMonth.values()].map((m) => ({ ...m, paid: round(m.paid), open: round(m.open), overdue: round(m.overdue) }));
}

export type CustomerCounts = { customers: number; withOpen: number; withOverdue: number };

/**
 * Number of customers, and how many of them have open (pending) or overdue invoices, over ALL
 * customers (not capped like getCustomers). Same grouping as getCustomers (customerCtes).
 */
export async function getCustomerCounts(): Promise<CustomerCounts> {
  const columns = await invoiceOptionalColumns();
  const rows = await query<{ customers: number; with_open: number; with_overdue: number }>(
    `
    WITH ${customerCtes(columns)},
    summary AS (
      SELECT customer_key,
        BOOL_OR(status = 'pending') AS has_open,
        BOOL_OR(is_overdue) AS has_overdue
      FROM normalized GROUP BY customer_key
    )
    SELECT COUNT(*)::int AS customers,
      COUNT(*) FILTER (WHERE has_open)::int AS with_open,
      COUNT(*) FILTER (WHERE has_overdue)::int AS with_overdue
    FROM summary
    `,
  );
  const row = rows[0];
  return { customers: Number(row?.customers ?? 0), withOpen: Number(row?.with_open ?? 0), withOverdue: Number(row?.with_overdue ?? 0) };
}
