const webhookPath = '/webhook/invoice-reminder-action';

export type ReminderAction = 'resend' | 'snooze' | 'paid';

/**
 * What Reminder v7 answers. Older versions answer "started" right away, so `result` is null
 * and the caller falls back to polling the invoice row.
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

export async function callReminderAction(
  action: ReminderAction,
  invoiceNumber: string,
  actionToken: string,
) {
  const baseUrl = process.env.N8N_BASE_URL?.replace(/\/+$/, '');
  const secret = process.env.REMINDER_WEBHOOK_SECRET?.trim();

  if (!baseUrl || !secret) {
    throw new Error('N8N_BASE_URL and REMINDER_WEBHOOK_SECRET are required');
  }

  if (secret.length < 16) {
    throw new Error('REMINDER_WEBHOOK_SECRET must be at least 16 characters');
  }

  if (!actionToken) {
    throw new Error('Reminder action token is required');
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
      throw new Error(`n8n rejected the action: ${result.message}${result.reason ? ` (${result.reason})` : ''}`);
    }
    if (GATEWAY_STATUSES.has(response.status)) {
      // Do not report a failure the user would "fix" by pressing Resend again: watch the row.
      return { ok: true, response: null, result: null, timedOut: true };
    }
    if (response.status >= 500) {
      throw new Error(
        `The n8n reminder workflow failed (HTTP ${response.status}). Check Telegram for the error alert before retrying.`,
      );
    }
    throw new Error(`n8n action failed: ${response.status} ${text.slice(0, 300)}`);
  }

  return { ok: true, response: text || null, result: parseReminderResult(text), timedOut: false };
}

// Customer-invoice delete. Receiver: n8n "CRM Delete Main Invoice v4" on
// /webhook/invoice-delete-everywhere, payload {invoice_number, confirm}.
// Goods/Expense deletes use a different contract and URL (lib/delete-everywhere.ts).
const CUSTOMER_DELETE_PATH = '/webhook/invoice-delete-everywhere';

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

export async function callDeleteInvoice(invoiceNumber: string) {
  const token = process.env.N8N_WEBHOOK_TOKEN || process.env.REMINDER_WEBHOOK_SECRET;
  const url = customerDeleteUrl();

  if (!url || !token) {
    throw new Error('N8N_CUSTOMER_DELETE_WEBHOOK_URL (or N8N_BASE_URL) plus N8N_WEBHOOK_TOKEN are required');
  }

  const response = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-CRM-Token': token,
    },
    body: JSON.stringify({
      invoice_number: invoiceNumber,
      confirm: invoiceNumber,
    }),
  });

  let data: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!response.ok) {
    const detail = typeof data === 'object' && data && 'error' in data ? String(data.error) : text;
    throw new Error(`n8n delete failed: ${response.status} ${detail.slice(0, 300)}`);
  }

  return data || { ok: true };
}
