import { UserFacingError } from './errors';

const webhookPath = '/webhook/invoice-reminder-action';

export type ReminderAction = 'resend' | 'snooze' | 'paid';

/**
 * What the reminder flow answers in CRM mode (reminder v9 "Invoice Reminder - v9 Paid Details +
 * Params", and the previous live version reminder v8, which uses the same {ok, outcome, message,
 * reason} shape). A body without that shape (for example an answer from a proxy) gives
 * `result = null`, and the caller falls back to polling the invoice row.
 */
export type ReminderActionResult = {
  ok: boolean;
  outcome:
    | 'sent'
    | 'snoozed'
    | 'paid'
    | 'already_paid'
    | 'blocked'
    | 'failed'
    | 'sent_db_failed'
    | 'invalid'
    | string;
  message: string | null;
  reason: string | null;
};

// Resend can wait on Mollie, Google Drive and SMTP; n8n answers when they are done.
// Kept under common proxy limits (~100 s), since the route polls up to 45 s after this.
const REMINDER_ACTION_TIMEOUT_MS = 80000;

// A proxy/gateway gave up while n8n may still be running the action. Not a final answer.
const GATEWAY_STATUSES = new Set([502, 503, 504, 524]);

/** Drops undefined, null and '' values, so optional webhook fields are only sent when set. */
export function definedOnly<T extends Record<string, unknown>>(value: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && item !== null && item !== '') out[key as keyof T] = item as T[keyof T];
  }
  return out;
}

function parseReminderResult(text: string): ReminderActionResult | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Partial<ReminderActionResult>;
    if (!data || typeof data !== 'object' || typeof data.outcome !== 'string' || typeof data.ok !== 'boolean') {
      return null;
    }
    return {
      ok: data.ok,
      outcome: data.outcome,
      message: typeof data.message === 'string' ? data.message : null,
      reason: data.reason === null || data.reason === undefined ? null : String(data.reason),
    };
  } catch {
    return null;
  }
}

/**
 * Optional fields of the reminder webhook body. Reminder v9 reads them (paid date, method and
 * note for Mark paid, and the CRM user as audit actor). Reminder v8 ignores them: with v8 live,
 * Mark paid stores paid_at = now() and no payment method, and app/api/actions/route.ts answers
 * with a warning when the stored values differ from the requested ones.
 */
export type ReminderActionExtras = {
  paid_at?: string;
  payment_method?: string;
  payment_note?: string;
  actor?: string;
};

export async function callReminderAction(
  action: ReminderAction,
  invoiceNumber: string,
  actionToken: string,
  extras: ReminderActionExtras = {},
) {
  const baseUrl = process.env.N8N_BASE_URL?.replace(/\/+$/, '');
  const secret = process.env.REMINDER_WEBHOOK_SECRET?.trim();

  if (!baseUrl || !secret) {
    throw new UserFacingError('N8N_BASE_URL and REMINDER_WEBHOOK_SECRET are required', 500);
  }

  if (secret.length < 16) {
    throw new UserFacingError('REMINDER_WEBHOOK_SECRET must be at least 16 characters', 500);
  }

  if (!actionToken) {
    throw new UserFacingError('Reminder action token is required', 500);
  }

  let response: Response;
  try {
    response = await fetch(baseUrl + webhookPath, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(REMINDER_ACTION_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'X-Reminder-Secret': secret,
      },
      body: JSON.stringify({
        action,
        invoice_number: invoiceNumber,
        action_token: actionToken,
        callback_chat_id: null,
        callback_from_user_id: null,
        ...definedOnly(extras),
      }),
    });
  } catch (error) {
    // n8n may still finish the action: let the caller fall back to watching the invoice row.
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { ok: true, response: null, result: null, timedOut: true };
    }
    throw error;
  }

  const text = await response.text();

  if (!response.ok) {
    const result = parseReminderResult(text);
    if (result?.message) {
      // The Reminder workflow's own result text ({ok, outcome, message, reason}): written for the operator.
      throw new UserFacingError(
        `n8n rejected the action: ${result.message}${result.reason ? ` (${result.reason})` : ''}`,
        500,
      );
    }
    if (GATEWAY_STATUSES.has(response.status)) {
      // Do not report a failure the user would "fix" by pressing Resend again: watch the row.
      return { ok: true, response: null, result: null, timedOut: true };
    }
    if (response.status >= 500) {
      throw new UserFacingError(
        `The n8n reminder workflow failed (HTTP ${response.status}). Check Telegram for the error alert before retrying.`,
        500,
      );
    }
    // Raw n8n body (for example "webhook not registered"): logged on the server, not shown.
    throw new Error(`n8n action failed: ${response.status} ${text.slice(0, 300)}`);
  }

  return { ok: true, response: text || null, result: parseReminderResult(text), timedOut: false };
}

// Customer-invoice delete. Receiver: n8n "CRM Delete Main Invoice v7 - Params" (delete v7) on
// /webhook/invoice-delete-everywhere, payload {invoice_number, confirm, actor?}. Delete v7 reads
// actor for its 'deleted' audit event (an invalid actor never blocks: it is stored as rejected_actor);
// the previous version, delete v6, accepts the same body and ignores actor (actor 'crm').
// Goods/Expense deletes use a different contract and URL (lib/delete-everywhere.ts).
const CUSTOMER_DELETE_PATH = '/webhook/invoice-delete-everywhere';

/** Invoice numbers delete v7 accepts (anything else: 400 'Invalid invoice_number'). */
export const DELETABLE_INVOICE_NUMBER = /^[A-Za-z0-9._-]+$/;

export function isDeletableInvoiceNumber(invoiceNumber: string): boolean {
  return DELETABLE_INVOICE_NUMBER.test(invoiceNumber);
}

/** 400 text for a number delete v7 would refuse; the number is quoted with JSON escaping. */
export function undeletableInvoiceNumberMessage(invoiceNumber: string): string {
  return (
    `Invoice number ${JSON.stringify(invoiceNumber.slice(0, 100))} contains characters the delete workflow does not accept ` +
    `(only letters, digits, '.', '_' and '-'), so this invoice cannot be deleted through the CRM. Nothing was changed.`
  );
}

export function customerDeleteUrl() {
  // N8N_DELETE_INVOICE_WEBHOOK_URL is the legacy name. It is still honoured so an
  // existing deployment keeps calling exactly the same receiver as before.
  const direct =
    process.env.N8N_CUSTOMER_DELETE_WEBHOOK_URL?.trim() ||
    process.env.N8N_DELETE_INVOICE_WEBHOOK_URL?.trim();
  if (direct) return direct;
  const baseUrl = process.env.N8N_BASE_URL?.trim().replace(/\/+$/, '');
  return baseUrl ? baseUrl + CUSTOMER_DELETE_PATH : '';
}

// n8n archives the Mollie link and deletes the Drive files before it answers; give it a minute.
export const CUSTOMER_DELETE_TIMEOUT_MS = 60000;

/**
 * The delete webhook gave no answer in time. The outcome is unknown (n8n may still finish the
 * delete and write its own 'deleted' event), so callers must not record it as a failure.
 */
export class DeleteUnconfirmedError extends UserFacingError {
  constructor() {
    super(
      'n8n gave no answer in time. Refresh the page to see whether the invoice was deleted before trying again.',
      504,
    );
    this.name = 'DeleteUnconfirmedError';
  }
}

export function isDeleteUnconfirmedError(error: unknown): error is DeleteUnconfirmedError {
  return error instanceof DeleteUnconfirmedError;
}

export async function callDeleteInvoice(
  invoiceNumber: string,
  options: { actor?: string; timeoutMs?: number } = {},
) {
  // Delete v6/v7 compare X-CRM-Token with N8N_WEBHOOK_TOKEN only, so the old REMINDER_WEBHOOK_SECRET
  // fallback could never succeed; it is gone. Trimmed like the goods/expense delete.
  const token = process.env.N8N_WEBHOOK_TOKEN?.trim();
  const url = customerDeleteUrl();

  if (!url || !token) {
    throw new UserFacingError(
      'N8N_CUSTOMER_DELETE_WEBHOOK_URL (or N8N_BASE_URL) plus N8N_WEBHOOK_TOKEN are required',
      500,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CUSTOMER_DELETE_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-CRM-Token': token,
      },
      body: JSON.stringify({
        invoice_number: invoiceNumber,
        confirm: invoiceNumber,
        ...definedOnly({ actor: options.actor }),
      }),
    });
    text = await response.text();
  } catch (error) {
    if (controller.signal.aborted) {
      // n8n may still finish the delete: say so instead of inviting a blind retry.
      throw new DeleteUnconfirmedError();
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!response.ok) {
    // The Delete workflow answers {ok: false, error} with text written for the operator
    // (for example "Paid invoices cannot be deleted."). Anything else is a raw n8n/proxy body.
    if (typeof data === 'object' && data && 'error' in data && typeof data.error === 'string' && data.error) {
      throw new UserFacingError(`n8n delete failed: ${response.status} ${data.error.slice(0, 300)}`, 500);
    }
    throw new Error(`n8n delete failed: ${response.status} ${text.slice(0, 300)}`);
  }

  return data || { ok: true };
}
