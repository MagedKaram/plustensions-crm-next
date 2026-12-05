import { query } from './db';

type InvoiceColumnName =
  | 'customer_phone'
  | 'customer_folder_id'
  | 'drive_file_url'
  | 'drive_file_id'
  | 'payment_link_expires_at'
  | 'next_admin_reminder_at'
  | 'last_customer_reminder_at'
  | 'due_date'
  | 'sent_at'
  | 'invoice_date'
  | 'created_at'
  | 'delivery_status'
  | 'accountant_handoff_at';

type ColumnNameRow = {
  column_name: InvoiceColumnName;
};

// information_schema was queried on every request. Cache the answer briefly; the
// short TTL still picks up columns that n8n adds later (e.g. delivery_status).
const COLUMN_CACHE_TTL_MS = 5 * 60 * 1000;
let columnCache: { at: number; value: Promise<InvoiceOptionalColumnFlags> } | null = null;

export function invoiceOptionalColumns(): Promise<InvoiceOptionalColumnFlags> {
  if (columnCache && Date.now() - columnCache.at < COLUMN_CACHE_TTL_MS) {
    return columnCache.value;
  }
  const value = loadInvoiceOptionalColumns();
  columnCache = { at: Date.now(), value };
  value.catch(() => {
    if (columnCache?.value === value) columnCache = null;
  });
  return value;
}

async function loadInvoiceOptionalColumns() {
  const names: InvoiceColumnName[] = [
    'customer_phone',
    'customer_folder_id',
    'drive_file_url',
    'drive_file_id',
    'payment_link_expires_at',
    'next_admin_reminder_at',
    'last_customer_reminder_at',
    'due_date',
    'sent_at',
    'invoice_date',
    'created_at',
    'delivery_status',
    'accountant_handoff_at',
  ];

  const rows = await query<ColumnNameRow>(
    `
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'invoices'
      AND column_name = ANY($1::text[])
    `,
    [names],
  );

  const found = new Set(rows.map((row) => row.column_name));

  return {
    customerPhone: found.has('customer_phone'),
    customerFolderId: found.has('customer_folder_id'),
    driveFileUrl: found.has('drive_file_url'),
    driveFileId: found.has('drive_file_id'),
    paymentLinkExpiresAt: found.has('payment_link_expires_at'),
    nextAdminReminderAt: found.has('next_admin_reminder_at'),
    lastCustomerReminderAt: found.has('last_customer_reminder_at'),
    dueDate: found.has('due_date'),
    sentAt: found.has('sent_at'),
    invoiceDate: found.has('invoice_date'),
    createdAt: found.has('created_at'),
    deliveryStatus: found.has('delivery_status'),
    // Added by migration 001_phase1 (n8n "DB Migrations v1").
    accountantHandoffAt: found.has('accountant_handoff_at'),
  };
}

type InvoiceOptionalColumnFlags = Awaited<ReturnType<typeof loadInvoiceOptionalColumns>>;
export type InvoiceOptionalColumns = InvoiceOptionalColumnFlags;

/**
 * SQL boolean: the invoice was saved WITHOUT a customer e-mail (n8n v41 'no_email' path),
 * so no e-mail and no payment link were ever sent. Rows without any e-mail address are
 * treated the same way, because Resend/Snooze can never work for them.
 */
export function noEmailExpression(columns: InvoiceOptionalColumns) {
  const missingEmail = "COALESCE(btrim(customer_email), '') = ''";
  return columns.deliveryStatus
    ? // COALESCE: legacy rows have delivery_status NULL, and `NULL OR false` is NULL,
      // which would make `NOT <expr>` drop them from the "Emailed" filter.
      `(COALESCE(delivery_status = 'no_email', false) OR ${missingEmail})`
    : `(${missingEmail})`;
}

/**
 * Customer reminders before an invoice goes to the accountant (REMINDER_MAX_CUSTOMER_REMINDERS,
 * integer 1..10, default 3). Reminder v8 in n8n reads the same variable: after this many
 * reminders it stops the daily Telegram prompt, and the CRM lists the invoice for the accountant.
 */
export function maxCustomerReminders(): number {
  const raw = String(process.env.REMINDER_MAX_CUSTOMER_REMINDERS ?? '').trim();
  // Same parsing as the n8n reminder workflow (v8), so both sides agree on the limit.
  const n = Number(raw);
  return raw !== '' && Number.isInteger(n) && n >= 1 && n <= 10 ? n : 3;
}

/** Business time zone: all "today", due-date and month calculations use it. */
export const CRM_TIME_ZONE = 'Europe/Amsterdam';

const DEFAULT_PAYMENT_TERM_DAYS = 14;

/**
 * Payment term in days (PAYMENT_TERM_DAYS, integer 1..90, default 14). The result is
 * always a plain integer, so it is safe to interpolate into SQL.
 */
export function paymentTermDays(): number {
  const raw = String(process.env.PAYMENT_TERM_DAYS ?? '').trim();
  if (!/^\d{1,2}$/.test(raw)) return DEFAULT_PAYMENT_TERM_DAYS;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 1 && days <= 90 ? days : DEFAULT_PAYMENT_TERM_DAYS;
}

/** SQL date: today's calendar date in the business time zone (not the DB session zone). */
export function todayExpression() {
  return `(now() AT TIME ZONE '${CRM_TIME_ZONE}')::date`;
}

/**
 * SQL date: the effective due date = due_date, else invoice_date + payment term, else
 * the Amsterdam calendar day of sent_at + payment term (same fallback chain as the
 * Invoice Reminder v8/v9 workflow, so undated but e-mailed invoices are judged the same
 * way in both places). Only existing columns are used; NULL::date when none exists.
 */
export function effectiveDueDateExpression(columns: InvoiceOptionalColumns) {
  const term = paymentTermDays();
  const parts: string[] = [];
  if (columns.dueDate) parts.push('due_date::date');
  if (columns.invoiceDate) parts.push(`invoice_date::date + ${term}`);
  if (columns.sentAt) parts.push(`(sent_at AT TIME ZONE '${CRM_TIME_ZONE}')::date + ${term}`);
  if (!parts.length) return 'NULL::date';
  return parts.length === 1 ? `(${parts[0]})` : `COALESCE(${parts.join(', ')})`;
}

/**
 * SQL boolean (never NULL): pending and today (Europe/Amsterdam) is after the effective
 * due date. Applies to no-email invoices too.
 */
export function overdueExpression(columns: InvoiceOptionalColumns) {
  return `COALESCE(status = 'pending' AND ${todayExpression()} > ${effectiveDueDateExpression(columns)}, false)`;
}

/** SQL integer: whole days past the effective due date for overdue rows, else 0. */
export function daysOverdueExpression(columns: InvoiceOptionalColumns) {
  return `CASE WHEN ${overdueExpression(columns)} THEN ${todayExpression()} - ${effectiveDueDateExpression(columns)} ELSE 0 END`;
}

/** SQL timestamptz used for sorting and monthly volume. */
export function invoiceDateExpression(columns: InvoiceOptionalColumns) {
  const parts: string[] = [];

  if (columns.sentAt) parts.push('sent_at');
  // A DATE is a calendar day in the business zone: anchor it at Amsterdam midnight
  // instead of the DB session zone so month buckets do not shift.
  if (columns.invoiceDate) parts.push(`(invoice_date::date::timestamp AT TIME ZONE '${CRM_TIME_ZONE}')`);
  if (columns.createdAt) parts.push('created_at');

  return parts.length ? `COALESCE(${parts.join(', ')})` : 'NULL::timestamptz';
}

export function invoiceNumberSortExpression() {
  return `NULLIF(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint`;
}
