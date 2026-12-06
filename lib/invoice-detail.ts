// Customer-invoice detail page (/invoices/<number>): the invoice row, its invoice_events timeline,
// and the pure helpers that turn events into labels, actors and short summaries.
//
// The CRM must keep working before migrations 001/002 ran, so every column that is not part of the
// original n8n table is probed (information_schema, cached) and replaced by a typed NULL when missing.

import { query } from './db';
import { publicErrorMessage } from './errors';
import { dateOnly, dateTime, money, toNumber } from './format';
import {
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceOptionalColumns,
  maxCustomerReminders,
  noEmailExpression,
  overdueExpression,
  CRM_TIME_ZONE,
  type InvoiceOptionalColumns,
} from './schema';
import type { DbTimestamp } from './types';

// ---------------------------------------------------------------------------------------------
// Schema probe
// ---------------------------------------------------------------------------------------------

export type InvoiceSchema = {
  /** Every column name of public.invoices. */
  columns: Set<string>;
  /** public.invoice_events exists (migration 001_phase1). */
  hasEvents: boolean;
};

const SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;
let schemaCache: { at: number; value: Promise<InvoiceSchema> } | null = null;

/** Columns of invoices and whether invoice_events exists; cached for 5 minutes like lib/schema.ts. */
export function invoiceSchema(): Promise<InvoiceSchema> {
  if (schemaCache && Date.now() - schemaCache.at < SCHEMA_CACHE_TTL_MS) return schemaCache.value;
  const value = loadInvoiceSchema();
  schemaCache = { at: Date.now(), value };
  value.catch(() => {
    if (schemaCache?.value === value) schemaCache = null;
  });
  return value;
}

async function loadInvoiceSchema(): Promise<InvoiceSchema> {
  const rows = await query<{ column_name: string; has_events: boolean }>(
    `SELECT c.column_name, to_regclass('public.invoice_events') IS NOT NULL AS has_events
     FROM information_schema.columns c
     WHERE c.table_schema = 'public' AND c.table_name = 'invoices'`,
  );
  let hasEvents = rows.length > 0 ? Boolean(rows[0].has_events) : false;
  if (!rows.length) {
    const probe = await query<{ has_events: boolean }>(
      `SELECT to_regclass('public.invoice_events') IS NOT NULL AS has_events`,
    );
    hasEvents = Boolean(probe[0]?.has_events);
  }
  return { columns: new Set(rows.map((r) => r.column_name)), hasEvents };
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** `name` when the column exists, else `NULL::type AS name`. Only fixed identifiers are accepted. */
export function optionalColumn(columns: Set<string>, name: string, type: string, alias = name): string {
  if (!IDENTIFIER.test(name) || !IDENTIFIER.test(alias) || !/^[a-z ]+$/.test(type)) {
    throw new Error(`invalid optional column ${name}`);
  }
  if (columns.has(name)) return name === alias ? name : `${name} AS ${alias}`;
  return `NULL::${type} AS ${alias}`;
}

// ---------------------------------------------------------------------------------------------
// Invoice row
// ---------------------------------------------------------------------------------------------

export type InvoiceDetail = {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_folder_id: string | null;
  total: string | number | null;
  currency: string | null;
  status: string | null;
  /** 'YYYY-MM-DD' */
  invoice_day: string | null;
  /** 'YYYY-MM-DD', the stored due_date */
  due_day: string | null;
  /** 'YYYY-MM-DD', due_date or the payment-term fallback */
  effective_due_date: string | null;
  due_date_source: string | null;
  subtotal_excl_vat: string | number | null;
  vat_amount: string | number | null;
  discount_amount: string | number | null;
  paid_at: DbTimestamp | null;
  payment_method: string | null;
  payment_note: string | null;
  mollie_checkout: string | null;
  mollie_payment_id: string | null;
  payment_link_created_at: DbTimestamp | null;
  payment_link_expires_at: DbTimestamp | null;
  payment_link_expired: boolean | null;
  drive_file_url: string | null;
  drive_file_id: string | null;
  drive_file_name: string | null;
  central_drive_file_url: string | null;
  central_drive_file_id: string | null;
  reminder_count: number | null;
  last_customer_reminder_at: DbTimestamp | null;
  next_admin_reminder_at: DbTimestamp | null;
  last_admin_reminder_at: DbTimestamp | null;
  accountant_handoff_at: DbTimestamp | null;
  sent_at: DbTimestamp | null;
  created_at: DbTimestamp | null;
  sending_started_at: DbTimestamp | null;
  delivery_status: string | null;
  no_email: boolean | null;
  is_overdue: boolean | null;
  days_overdue: number | null;
  /** status 'sending' for more than 15 minutes */
  sending_stuck: boolean | null;
};

/** The SELECT for one invoice ($1 = invoice_number). Pure, so it is unit-tested. */
export function invoiceDetailSql(columns: Set<string>, flags: InvoiceOptionalColumns): string {
  const o = (name: string, type: string, alias?: string) => optionalColumn(columns, name, type, alias);
  const day = (name: string, alias: string) =>
    columns.has(name) ? `to_char(${name}::date, 'YYYY-MM-DD') AS ${alias}` : `NULL::text AS ${alias}`;
  const sendingStuck = columns.has('sending_started_at')
    ? `COALESCE(status = 'sending' AND sending_started_at < now() - interval '15 minutes', false)`
    : 'false';
  const linkExpired = columns.has('payment_link_expires_at') ? 'payment_link_expires_at < now()' : 'NULL::boolean';
  const invoiceDay = columns.has('invoice_date')
    ? `to_char(invoice_date::date, 'YYYY-MM-DD')`
    : `to_char((${invoiceDateExpression(flags)}) AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')`;

  return `SELECT
    invoice_number,
    ${o('customer_name', 'text')},
    ${o('customer_code', 'text')},
    ${columns.has('customer_email') ? `NULLIF(btrim(customer_email), '')` : 'NULL::text'} AS customer_email,
    ${o('customer_phone', 'text')},
    ${o('customer_folder_id', 'text')},
    ${o('total', 'numeric')},
    ${columns.has('currency') ? `COALESCE(NULLIF(currency, ''), 'EUR')` : `'EUR'::text`} AS currency,
    ${o('status', 'text')},
    ${invoiceDay} AS invoice_day,
    ${day('due_date', 'due_day')},
    to_char(${effectiveDueDateExpression(flags)}, 'YYYY-MM-DD') AS effective_due_date,
    ${o('due_date_source', 'text')},
    ${o('subtotal_excl_vat', 'numeric')},
    ${o('vat_amount', 'numeric')},
    ${o('discount_amount', 'numeric')},
    ${o('paid_at', 'timestamptz')},
    ${o('payment_method', 'text')},
    ${o('payment_note', 'text')},
    ${o('mollie_checkout', 'text')},
    ${o('mollie_payment_id', 'text')},
    ${o('payment_link_created_at', 'timestamptz')},
    ${o('payment_link_expires_at', 'timestamptz')},
    ${linkExpired} AS payment_link_expired,
    ${o('drive_file_url', 'text')},
    ${o('drive_file_id', 'text')},
    ${o('drive_file_name', 'text')},
    ${o('central_drive_file_url', 'text')},
    ${o('central_drive_file_id', 'text')},
    ${columns.has('reminder_count') ? 'COALESCE(reminder_count, 0)::int' : '0'} AS reminder_count,
    ${o('last_customer_reminder_at', 'timestamptz')},
    ${o('next_admin_reminder_at', 'timestamptz')},
    ${o('last_admin_reminder_at', 'timestamptz')},
    ${o('accountant_handoff_at', 'timestamptz')},
    ${o('sent_at', 'timestamptz')},
    ${o('created_at', 'timestamptz')},
    ${o('sending_started_at', 'timestamptz')},
    ${o('delivery_status', 'text')},
    ${noEmailExpression(flags)} AS no_email,
    ${overdueExpression(flags)} AS is_overdue,
    ${daysOverdueExpression(flags)} AS days_overdue,
    ${sendingStuck} AS sending_stuck
  FROM invoices
  WHERE invoice_number = $1
  LIMIT 1`;
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

export type InvoiceEvent = {
  id: string;
  event_type: string;
  source: string | null;
  actor: string | null;
  details: unknown;
  created_at: DbTimestamp | null;
};

export type InvoiceDetailResult = {
  invoice: InvoiceDetail | null;
  /** null = invoice_events does not exist yet (migration 001 not applied) or could not be read. */
  events: InvoiceEvent[] | null;
  /** invoice_events exists but the query failed (timeout, permissions...): a safe, public message. */
  eventsError: string | null;
  maxReminders: number;
  /** invoices.accountant_handoff_at exists (migration 001), so the hand-off can be saved. */
  canTrackHandoff: boolean;
};

export async function getInvoiceDetail(invoiceNumber: string): Promise<InvoiceDetailResult> {
  const [schema, flags] = await Promise.all([invoiceSchema(), invoiceOptionalColumns()]);
  const rows = await query<InvoiceDetail>(invoiceDetailSql(schema.columns, flags), [invoiceNumber]);
  let events: InvoiceEvent[] | null = null;
  let eventsError: string | null = null;
  if (schema.hasEvents) {
    try {
      events = await query<InvoiceEvent>(
        `SELECT id::text AS id, event_type, source, actor, details, created_at
         FROM invoice_events
         WHERE invoice_number = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 500`,
        [invoiceNumber],
      );
    } catch (caught) {
      events = null;
      eventsError = publicErrorMessage(caught, 'The timeline could not be loaded', 'invoice_events for /invoices/[invoiceNumber]');
    }
  }
  return {
    invoice: rows[0] ?? null,
    events,
    eventsError,
    maxReminders: maxCustomerReminders(),
    canTrackHandoff: schema.columns.has('accountant_handoff_at'),
  };
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested in tests/customers-*.test.ts)
// ---------------------------------------------------------------------------------------------

export const EVENT_LABELS: Record<string, string> = {
  created_and_emailed: 'Created and emailed',
  created_no_email: 'Created (no email)',
  created_paid_upfront: 'Created (paid upfront)',
  pdf_repaired: 'PDF repaired',
  reminder_sent: 'Reminder sent',
  payment_link_replaced: 'Payment link replaced',
  snoozed: 'Snoozed',
  marked_paid_manually: 'Marked paid manually',
  paid_found_before_reminder: 'Paid (found before reminder)',
  paid_mollie: 'Paid via Mollie',
  refund_or_chargeback: 'Refund or chargeback',
  sending_resolved: 'Sending resolved',
  accountant_handoff: 'Sent to accountant',
  accountant_handoff_undone: 'Accountant hand-off undone',
  delete_failed: 'Delete failed',
  delete_unconfirmed: 'Delete not confirmed (n8n timeout)',
  deleted: 'Deleted',
};

/** Event types that mean the invoice got paid (a synthetic "Paid" entry is skipped when one exists). */
export const PAID_EVENT_TYPES = new Set([
  'created_paid_upfront',
  'marked_paid_manually',
  'paid_found_before_reminder',
  'paid_mollie',
]);

/** Human label of an event type; unknown types are shown as stored. */
export function eventLabel(eventType: string | null | undefined): string {
  const type = String(eventType ?? '').trim();
  if (!type) return 'Event';
  return Object.prototype.hasOwnProperty.call(EVENT_LABELS, type) ? EVENT_LABELS[type] : type;
}

/**
 * Who did it: telegram:<id> -> 'Telegram user <id>', crm:<user> -> '<user>', n8n:* -> 'Automation',
 * mollie -> 'Mollie'. Without an actor the source decides; anything else is shown as stored.
 */
export function actorLabel(actor: string | null | undefined, source?: string | null): string {
  const a = String(actor ?? '').trim();
  if (!a) {
    const s = String(source ?? '').trim().toLowerCase();
    if (s.startsWith('n8n')) return 'Automation';
    if (s.startsWith('mollie')) return 'Mollie';
    if (s === 'crm') return 'CRM';
    return 'Unknown';
  }
  const lower = a.toLowerCase();
  if (lower.startsWith('telegram:')) {
    const id = a.slice('telegram:'.length).trim();
    return id ? `Telegram user ${id}` : 'Telegram';
  }
  if (lower === 'telegram') return 'Telegram';
  if (lower.startsWith('crm:')) return a.slice('crm:'.length).trim() || 'CRM';
  if (lower === 'crm') return 'CRM';
  if (lower === 'n8n' || lower.startsWith('n8n:')) return 'Automation';
  if (lower === 'mollie' || lower.startsWith('mollie:')) return 'Mollie';
  return a;
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  mollie: 'Mollie',
  bank: 'Bank transfer',
  cash: 'Cash',
  upfront: 'Paid upfront',
  other: 'Other',
};

export function paymentMethodLabel(method: string | null | undefined): string | null {
  const m = String(method ?? '').trim().toLowerCase();
  if (!m) return null;
  return PAYMENT_METHOD_LABELS[m] ?? m;
}

/** due_date_source as text: 'invoice', 'invoice_term_<N>', 'default_<N>_days'. */
export function dueDateSourceLabel(source: string | null | undefined, hasStoredDueDate: boolean): string {
  const s = String(source ?? '').trim();
  if (s === 'invoice') return 'Due date printed on the invoice';
  let m = /^invoice_term_(\d{1,3})$/.exec(s);
  if (m) return `Payment term on the invoice (${Number(m[1])} days)`;
  m = /^default_(\d{1,3})_days$/.exec(s);
  if (m) return `Default payment term (${Number(m[1])} days)`;
  if (s) return s;
  return hasStoredDueDate ? 'Source not recorded' : 'Computed from the payment term';
}

function parseDetails(details: unknown): Record<string, unknown> {
  if (details && typeof details === 'object' && !Array.isArray(details)) return details as Record<string, unknown>;
  if (typeof details === 'string') {
    try {
      const parsed = JSON.parse(details) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // not JSON: ignore
    }
  }
  return {};
}

function scalar(value: unknown, max = 140): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'string' && typeof value !== 'number') return null; // never dump objects
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function when(value: unknown): string | null {
  const text = scalar(value, 40);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return dateOnly(text);
  const formatted = dateTime(text);
  return formatted === '—' ? text : formatted;
}

/**
 * An amount from event details: a plain number/string, or a Mollie amount object
 * `{ value: '12.50', currency: 'EUR' }` (n8n Mollie v12 / reminder v9). Anything else gives null.
 */
function amountOf(raw: unknown): { value: number | null; currency: string | null } {
  if (typeof raw === 'string' || typeof raw === 'number') return { value: toNumber(raw), currency: null };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const value = typeof obj.value === 'string' || typeof obj.value === 'number' ? toNumber(obj.value) : null;
    return { value, currency: scalar(obj.currency, 10) };
  }
  return { value: null, currency: null };
}

/** Short "Label: value" parts for an event's details (amount, method, note, stage, link, error...). */
export function eventSummary(eventType: string | null | undefined, rawDetails: unknown): string[] {
  const d = parseDetails(rawDetails);
  const parts: string[] = [];
  const type = String(eventType ?? '');

  // n8n stores Mollie amounts as Mollie objects ({ value, currency }); manual events use a plain number.
  const { value: amount, currency: amountCurrency } = amountOf(d.amount ?? d.total);
  const currency = scalar(d.currency, 10) ?? amountCurrency;
  if (amount !== null) {
    parts.push(`${type === 'refund_or_chargeback' ? 'Payment' : 'Amount'}: ${money(amount, currency)}`);
  }

  const refunded = amountOf(d.amount_refunded);
  if (refunded.value) parts.push(`Refunded: ${money(refunded.value, refunded.currency ?? currency)}`);
  const chargedBack = amountOf(d.amount_charged_back);
  if (chargedBack.value) parts.push(`Charged back: ${money(chargedBack.value, chargedBack.currency ?? currency)}`);

  const method = paymentMethodLabel(scalar(d.payment_method ?? d.method, 40));
  if (method) parts.push(`Method: ${method}`);

  const paidAt = when(d.paid_at);
  if (paidAt) parts.push(`Paid on: ${paidAt}`);

  const note = scalar(d.note ?? d.payment_note);
  if (note) parts.push(`Note: ${note}`);

  const stage = scalar(d.stage, 60);
  if (stage) parts.push(`Stage: ${stage}`);

  const link = scalar(d.link_status, 60);
  if (link) parts.push(`Link: ${link}`);

  const mollieStatus = scalar(d.mollie_status, 40);
  if (mollieStatus) parts.push(`Mollie status: ${mollieStatus}`);

  if (type === 'reminder_sent' || type === 'marked_paid_manually') {
    const count = scalar(d.reminder_count, 10);
    if (count) parts.push(`Reminders: ${count}`);
  }

  if (type === 'snoozed') {
    const until = when(d.next_admin_reminder_at);
    if (until) parts.push(`Next prompt: ${until}`);
  }

  if (type === 'created_and_emailed' || type === 'reminder_sent') {
    const email = scalar(d.email, 120);
    if (email) parts.push(`To: ${email}`);
  }

  if (type === 'payment_link_replaced' && scalar(d.new_mollie_payment_id, 80)) parts.push('New payment link created');

  const result = scalar(d.resolution ?? d.outcome ?? d.result, 80);
  if (result) parts.push(`Result: ${result}`);

  const reason = scalar(d.reason, 140);
  if (reason) parts.push(`Reason: ${reason}`);

  if (type === 'deleted') {
    const steps = parseDetails(d.steps);
    if (typeof steps.mollie_link_archived === 'boolean') {
      parts.push(steps.mollie_link_archived ? 'Mollie link archived' : 'Mollie link not archived');
    }
  }

  const error = scalar(d.error, 160);
  if (error) parts.push(`Error: ${error}`);

  return parts;
}

export type TimelineEntry = {
  key: string;
  type: string;
  label: string;
  actor: string;
  at: DbTimestamp | null;
  summary: string[];
  synthetic: boolean;
};

function timeOf(value: DbTimestamp | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * Timeline entries, newest first. When the invoice is paid (paid_at set) but no paid event exists
 * (Mollie v11 writes none), a synthetic "Paid" entry is added at paid_at.
 */
export function buildTimeline(
  events: InvoiceEvent[],
  invoice?: { status?: string | null; paid_at?: DbTimestamp | null; payment_method?: string | null } | null,
): TimelineEntry[] {
  const entries: TimelineEntry[] = events.map((event, index) => ({
    key: `e-${event.id ?? index}`,
    type: event.event_type,
    label: eventLabel(event.event_type),
    actor: actorLabel(event.actor, event.source),
    at: event.created_at,
    summary: eventSummary(event.event_type, event.details),
    synthetic: false,
  }));

  const hasPaidEvent = events.some((e) => PAID_EVENT_TYPES.has(String(e.event_type)));
  if (invoice?.paid_at && !hasPaidEvent) {
    const method = paymentMethodLabel(invoice.payment_method);
    entries.push({
      key: 'synthetic-paid',
      type: 'paid',
      label: 'Paid',
      actor: method === 'Mollie' || !method ? 'Mollie or manual (no event recorded)' : method,
      at: invoice.paid_at,
      summary: method ? [`Method: ${method}`] : ['Taken from the invoice paid date'],
      synthetic: true,
    });
  }

  // Stable sort: same timestamp keeps the DB order (id DESC).
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => timeOf(b.entry.at) - timeOf(a.entry.at) || a.index - b.index)
    .map(({ entry }) => entry);
}

export type BadgeTone = 'paid' | 'pending' | 'failed' | 'neutral';
export type StatusBadge = { label: string; tone: BadgeTone };

/** Status badges shown on the detail page (and anywhere a single invoice is summarised). */
export function invoiceStatusBadges(
  invoice: Pick<
    InvoiceDetail,
    'status' | 'is_overdue' | 'days_overdue' | 'no_email' | 'reminder_count' | 'accountant_handoff_at' | 'sending_stuck'
  >,
  maxReminders: number,
): StatusBadge[] {
  const status = String(invoice.status ?? '').toLowerCase();
  const badges: StatusBadge[] = [];
  if (status === 'paid') badges.push({ label: 'Paid', tone: 'paid' });
  else if (status === 'pending') badges.push({ label: 'Pending', tone: 'pending' });
  else if (status === 'sending') {
    badges.push({ label: 'Sending', tone: 'pending' });
    if (invoice.sending_stuck) badges.push({ label: 'Stuck in sending', tone: 'failed' });
  } else badges.push({ label: status || 'Unknown', tone: status === 'failed' ? 'failed' : 'neutral' });

  if (status === 'pending' && invoice.is_overdue) {
    const days = Number(invoice.days_overdue || 0);
    badges.push({ label: `Overdue, ${days} ${days === 1 ? 'day' : 'days'} late`, tone: 'failed' });
  }
  if (invoice.no_email) badges.push({ label: 'No email', tone: 'neutral' });
  if (invoice.accountant_handoff_at) badges.push({ label: 'Sent to accountant', tone: 'neutral' });
  else if (status === 'pending' && !invoice.no_email && Number(invoice.reminder_count || 0) >= maxReminders) {
    badges.push({ label: 'Accountant', tone: 'failed' });
  }
  return badges;
}

/** CSS class for a badge tone (classes in app/globals.css). */
export function badgeClass(tone: BadgeTone): string {
  return tone === 'neutral' ? 'badge' : `badge ${tone}`;
}

/** Drive link for a stored URL or, failing that, a file id. */
export function driveFileHref(url: string | null | undefined, fileId: string | null | undefined): string | null {
  const u = String(url ?? '').trim();
  if (/^https:\/\//i.test(u)) return u;
  const id = String(fileId ?? '').trim();
  return /^[A-Za-z0-9_-]{10,200}$/.test(id) ? `https://drive.google.com/file/d/${id}/view` : null;
}

/** Only http(s) URLs are rendered as links. */
export function safeHref(url: string | null | undefined): string | null {
  const u = String(url ?? '').trim();
  return /^https?:\/\//i.test(u) ? u : null;
}

export type DeletedSnapshot = {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  total: string | number | null;
  currency: string | null;
  status: string | null;
  invoice_date: string | null;
  due_date: string | null;
  deleted_at: DbTimestamp | null;
  deleted_by: string;
};

/** The invoice as it was when deleted (details.row of the newest 'deleted' event), or null. */
export function deletedSnapshot(invoiceNumber: string, events: InvoiceEvent[]): DeletedSnapshot | null {
  const event = events.find((e) => e.event_type === 'deleted');
  if (!event) return null;
  const row = parseDetails(parseDetails(event.details).row);
  const text = (key: string, max = 200) => scalar(row[key], max);
  const amount = row.total;
  return {
    invoice_number: text('invoice_number') ?? invoiceNumber,
    customer_name: text('customer_name'),
    customer_code: text('customer_code'),
    customer_email: text('customer_email'),
    total: typeof amount === 'string' || typeof amount === 'number' ? amount : null,
    currency: text('currency', 10),
    status: text('status', 40),
    invoice_date: text('invoice_date', 40),
    due_date: text('due_date', 40),
    deleted_at: event.created_at,
    deleted_by: actorLabel(event.actor, event.source),
  };
}

/**
 * A dynamic route segment as text. Next.js normally hands over the decoded value; a value that
 * still holds %XX escapes is decoded once more, and a malformed escape is kept as it is.
 */
export function decodeRouteParam(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw.join('/') : String(raw ?? '');
  if (!/%[0-9A-Fa-f]{2}/.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Path of the detail page for an invoice number. */
export function invoiceHref(invoiceNumber: string): string {
  return `/invoices/${encodeURIComponent(invoiceNumber)}`;
}

// ---------------------------------------------------------------------------------------------
// Display helpers for the refreshed detail page (read-only, pure)
// ---------------------------------------------------------------------------------------------

/** Plain sentences for the timeline of the detail page. eventLabel() stays the short, tested label. */
export const EVENT_SENTENCES: Record<string, string> = {
  created_and_emailed: 'Invoice created and emailed to the customer',
  created_no_email: 'Invoice created without an email',
  created_paid_upfront: 'Invoice created, paid upfront',
  pdf_repaired: 'Invoice PDF repaired',
  reminder_sent: 'Payment reminder emailed',
  payment_link_replaced: 'New payment link created',
  snoozed: 'Reminders paused for 7 days',
  marked_paid_manually: 'Marked as paid by hand',
  paid_found_before_reminder: 'Payment found before the next reminder',
  paid_mollie: 'Paid online through Mollie',
  refund_or_chargeback: 'Payment refunded or charged back',
  sending_resolved: 'Marked as sent after a stuck send',
  accountant_handoff: 'Sent to the accountant',
  accountant_handoff_undone: 'Hand-over to the accountant undone',
  delete_failed: 'Delete failed',
  delete_unconfirmed: 'Delete not confirmed',
  deleted: 'Invoice deleted',
  paid: 'Paid',
};

/** A sentence for an event type; unknown types become sentence case ('foo_bar' -> 'Foo bar'). */
export function eventSentence(eventType: string | null | undefined): string {
  const type = String(eventType ?? '').trim();
  if (!type) return 'Event';
  if (Object.prototype.hasOwnProperty.call(EVENT_SENTENCES, type)) return EVENT_SENTENCES[type];
  const words = type.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Event';
}

/** Tone of a timeline dot: good for payments, bad for failures and removals, neutral otherwise. */
export function eventTone(eventType: string | null | undefined): 'good' | 'bad' | 'neutral' {
  const type = String(eventType ?? '').trim();
  if (type === 'paid' || PAID_EVENT_TYPES.has(type)) return 'good';
  if (type === 'refund_or_chargeback' || type === 'delete_failed' || type === 'delete_unconfirmed' || type === 'deleted') return 'bad';
  return 'neutral';
}
