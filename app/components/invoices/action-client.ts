// Browser helpers for the single-invoice API (POST /api/actions, DELETE/PATCH /api/invoices/<n>),
// shared by the per-row InvoiceActions and the bulk bar. interpretActionResponse is pure (unit-tested).

import { paidDetailsWarning, type PaidDetails, type StoredPaidDetails } from '@/lib/action-completion';

export type InvoiceActionName = 'resend' | 'snooze' | 'paid';

export type ActionOutcome =
  | { kind: 'ok'; message: string; alreadyPaid?: boolean; /** Done, but something the user asked for was not kept. */ warning?: string }
  | { kind: 'processing'; message: string }
  | { kind: 'error'; message: string; status?: number }
  | { kind: 'unauthorized'; message: string };

/** A proxy gave up while the server may still be working: not a final answer. */
const GATEWAY_STATUSES = new Set([502, 503, 504, 524]);

type ResponseBody = {
  ok?: unknown;
  error?: unknown;
  message?: unknown;
  processing?: unknown;
  already_paid?: unknown;
  warning?: unknown;
};

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '');

export function successMessage(action: InvoiceActionName): string {
  return action === 'paid' ? 'Marked paid' : action === 'snooze' ? 'Snoozed for 7 days' : 'Reminder sent';
}

/** What a /api/actions answer means for the user. `data` is the parsed JSON body ({} when it was not JSON). */
export function interpretActionResponse(action: InvoiceActionName, status: number, data: ResponseBody | null): ActionOutcome {
  const body = data ?? {};
  if (status === 401) return { kind: 'unauthorized', message: 'Your session has expired. Sign in again.' };
  if (status === 202 && body.processing) {
    return { kind: 'processing', message: text(body.message) || 'The action is still processing.' };
  }
  if (status < 200 || status >= 300) {
    const error = text(body.error);
    if (error) return { kind: 'error', message: error, status };
    if (status === 403) return { kind: 'error', message: 'You do not have permission to do this.', status };
    if (GATEWAY_STATUSES.has(status)) {
      return {
        kind: 'error',
        message: 'No answer in time. Refresh the page to see whether it went through before trying again.',
        status,
      };
    }
    return { kind: 'error', message: 'Action failed', status };
  }
  if (body.already_paid) {
    return { kind: 'ok', message: text(body.message) || 'Already paid in Mollie. Marked paid.', alreadyPaid: true };
  }
  const warning = text(body.warning);
  return warning ? { kind: 'ok', message: successMessage(action), warning } : { kind: 'ok', message: successMessage(action) };
}

async function readJson(response: Response): Promise<ResponseBody> {
  // A proxy timeout returns an HTML page, not JSON.
  return (await response.json().catch(() => ({}))) as ResponseBody;
}

/** POST /api/actions for one invoice. Never throws. */
export async function postInvoiceAction(
  action: InvoiceActionName,
  invoiceNumber: string,
  details: PaidDetails = {},
): Promise<ActionOutcome> {
  try {
    const response = await fetch('/api/actions', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, invoice_number: invoiceNumber, ...(action === 'paid' ? details : {}) }),
    });
    return interpretActionResponse(action, response.status, await readJson(response));
  } catch {
    return {
      kind: 'error',
      message: 'Network error. Refresh the page to see whether it went through before trying again.',
    };
  }
}

export type PaidWait =
  | { kind: 'paid'; /** Set when the paid date / method asked for were not stored (reminder v8). */ warning: string | null }
  | { kind: 'timeout' }
  | { kind: 'unauthorized' };

/** The GET /api/actions state of a paid row -> the not-stored warning for `requested` (null when kept or unknown). */
export function paidStateWarning(requested: PaidDetails, state: Record<string, unknown>): string | null {
  if (!('paid_day' in state) && !('payment_method' in state)) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const stored: StoredPaidDetails = { paid_day: str(state.paid_day), payment_method: str(state.payment_method) };
  return paidDetailsWarning(requested, stored);
}

/** Polls the invoice state until it is paid, the time is up or the session ended. */
export async function waitForPaid(invoiceNumber: string, requested: PaidDetails = {}, timeoutMs = 20000): Promise<PaidWait> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    try {
      const response = await fetch(`/api/actions?invoice_number=${encodeURIComponent(invoiceNumber)}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (response.status === 401) return { kind: 'unauthorized' };
      if (!response.ok) continue;
      const state = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (String(state.status || '').toLowerCase() === 'paid') return { kind: 'paid', warning: paidStateWarning(requested, state) };
    } catch {
      // Keep polling until the deadline.
    }
  }
  return { kind: 'timeout' };
}

/** Text after "Mark as sent", from the status the server actually set. */
export function markSentMessage(status: unknown): string {
  return String(status || '').toLowerCase() === 'paid'
    ? 'Marked as sent. The invoice stays paid (paid upfront or already paid).'
    : 'Marked as sent. The invoice is pending now.';
}

/** Generic JSON request for DELETE / PATCH /api/invoices/<n>. Never throws. */
export async function invoiceRequest(
  method: 'DELETE' | 'PATCH',
  invoiceNumber: string,
  body: Record<string, unknown>,
  timeoutText: string,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; unauthorized?: boolean; message: string }> {
  try {
    const response = await fetch(`/api/invoices/${encodeURIComponent(invoiceNumber)}`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return { ok: true, data };
    if (response.status === 401) return { ok: false, unauthorized: true, message: 'Your session has expired. Sign in again.' };
    const error = text(data.error);
    if (error) return { ok: false, message: error };
    if (response.status === 403) return { ok: false, message: 'You do not have permission to do this.' };
    if (GATEWAY_STATUSES.has(response.status)) return { ok: false, message: timeoutText };
    return { ok: false, message: 'The request failed.' };
  } catch {
    return { ok: false, message: timeoutText };
  }
}

// ------------------------------------------------------------------------------------------------
// Bulk actions (pure planning / summary helpers)
// ------------------------------------------------------------------------------------------------

/** A row that can be selected for bulk actions (pending invoices only). */
export type BulkItem = {
  invoiceNumber: string;
  /** false when Resend cannot run for this row; `resendReason` says why. */
  resendable: boolean;
  resendReason?: string | null;
};

export type BulkResultState = 'queued' | 'running' | 'ok' | 'processing' | 'error' | 'skipped';
export type BulkResult = {
  invoiceNumber: string;
  state: BulkResultState;
  message: string;
  /** state 'ok' with a warning in `message` (for example the paid date was not stored). */
  warning?: boolean;
};

/** The work list for `action` over the selected rows, in page order; rows Resend cannot handle are skipped up front. */
export function planBulkRun(action: InvoiceActionName, items: BulkItem[], selected: ReadonlySet<string>): BulkResult[] {
  return items
    .filter((item) => selected.has(item.invoiceNumber))
    .map((item) =>
      action === 'resend' && !item.resendable
        ? { invoiceNumber: item.invoiceNumber, state: 'skipped' as const, message: item.resendReason || 'Resend is not possible for this invoice' }
        : { invoiceNumber: item.invoiceNumber, state: 'queued' as const, message: '' },
    );
}

/** `selected` limited to the listed items; the same Set when nothing had to go (no re-render). */
export function pruneSelection(selected: ReadonlySet<string>, items: BulkItem[]): ReadonlySet<string> {
  const listed = new Set(items.map((item) => item.invoiceNumber));
  let changed = false;
  const next = new Set<string>();
  for (const invoiceNumber of selected) {
    if (listed.has(invoiceNumber)) next.add(invoiceNumber);
    else changed = true;
  }
  return changed ? next : selected;
}

/** How many of the listed items are selected (what a bulk run would work on). */
export function visibleSelectedCount(selected: ReadonlySet<string>, items: BulkItem[]): number {
  return items.filter((item) => selected.has(item.invoiceNumber)).length;
}

/** Result state of one finished bulk step. */
export function bulkResultFromOutcome(outcome: ActionOutcome): { state: BulkResultState; message: string; warning?: boolean } {
  if (outcome.kind === 'ok') {
    return outcome.warning ? { state: 'ok', message: outcome.warning, warning: true } : { state: 'ok', message: outcome.message };
  }
  if (outcome.kind === 'processing') return { state: 'processing', message: `${outcome.message} Check after the reload.` };
  return { state: 'error', message: outcome.message };
}

export function bulkCounts(results: BulkResult[]) {
  const count = (state: BulkResultState) => results.filter((r) => r.state === state).length;
  const finished = results.filter((r) => r.state !== 'queued' && r.state !== 'running').length;
  return {
    total: results.length,
    finished,
    ok: count('ok'),
    warnings: results.filter((r) => r.state === 'ok' && r.warning).length,
    processing: count('processing'),
    failed: count('error'),
    skipped: count('skipped'),
  };
}

// ------------------------------------------------------------------------------------------------
// Bulk results kept across the reload at the end of a run (sessionStorage), so failures stay readable
// ------------------------------------------------------------------------------------------------

export const BULK_RESULTS_STORAGE_KEY = 'crm:invoice-bulk-results';
/** Stored results older than this are ignored (a later visit should not show an old run). */
export const BULK_RESULTS_MAX_AGE_MS = 10 * 60 * 1000;

export type StoredBulkRun = { action: InvoiceActionName; results: BulkResult[]; savedAt: number };

const BULK_ACTIONS: readonly InvoiceActionName[] = ['resend', 'snooze', 'paid'];
const BULK_STATES: readonly BulkResultState[] = ['queued', 'running', 'ok', 'processing', 'error', 'skipped'];

export function serializeBulkRun(action: InvoiceActionName, results: BulkResult[], now = Date.now()): string {
  const run: StoredBulkRun = { action, results, savedAt: now };
  return JSON.stringify(run);
}

/** Parses what serializeBulkRun stored; null when it is missing, malformed or too old. */
export function parseStoredBulkRun(text: string | null, now = Date.now()): StoredBulkRun | null {
  if (!text) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { action, results, savedAt } = data as Record<string, unknown>;
  if (typeof action !== 'string' || !BULK_ACTIONS.includes(action as InvoiceActionName)) return null;
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
  if (savedAt > now || now - savedAt > BULK_RESULTS_MAX_AGE_MS) return null;
  if (!Array.isArray(results) || results.length > 1000) return null;
  const clean: BulkResult[] = [];
  for (const row of results) {
    if (!row || typeof row !== 'object') return null;
    const { invoiceNumber, state, message, warning } = row as Record<string, unknown>;
    if (typeof invoiceNumber !== 'string' || !invoiceNumber) return null;
    if (typeof state !== 'string' || !BULK_STATES.includes(state as BulkResultState)) return null;
    const item: BulkResult = { invoiceNumber, state: state as BulkResultState, message: typeof message === 'string' ? message.slice(0, 500) : '' };
    if (warning === true) item.warning = true;
    clean.push(item);
  }
  return { action: action as InvoiceActionName, results: clean, savedAt };
}
