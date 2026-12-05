import { randomBytes } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { callReminderAction, type ReminderAction, type ReminderActionExtras } from '@/lib/n8n';
import { query } from '@/lib/db';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { dateTime } from '@/lib/format';
import { invoicePhase3Columns } from '@/lib/invoice-list';
import { CRM_TIME_ZONE, invoiceOptionalColumns, maxCustomerReminders, noEmailExpression } from '@/lib/schema';
import { actorFor, requirePermission } from '@/lib/session-server';
import {
  actionCompleted,
  isPaidStatus,
  paidDetailsWarning,
  reminderAdvanced,
  resendBlockedUntil,
  resendCooldownHours,
  timeMs,
  validatePaidDetails,
  type InvoiceActionState,
  type PaidDetails,
  type StoredPaidDetails,
} from '@/lib/action-completion';

const allowedActions = new Set<ReminderAction>(['resend', 'snooze', 'paid']);
const ACTION_CONFIRM_TIMEOUT_MS = 45000;
const ACTION_CONFIRM_INTERVAL_MS = 750;

async function getInvoiceState(invoiceNumber: string) {
  const columns = await invoiceOptionalColumns();
  const noEmail = noEmailExpression(columns);
  const rows = await query<InvoiceActionState>(
    `SELECT
       status,
       reminder_count,
       ${columns.lastCustomerReminderAt ? 'last_customer_reminder_at' : 'NULL::timestamptz AS last_customer_reminder_at'},
       ${columns.nextAdminReminderAt ? 'next_admin_reminder_at' : 'NULL::timestamptz AS next_admin_reminder_at'},
       ${noEmail} AS no_email
     FROM invoices
     WHERE invoice_number = $1
     LIMIT 1`,
    [invoiceNumber],
  );

  return rows[0] || null;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForActionResult(action: ReminderAction, invoiceNumber: string, before: InvoiceActionState) {
  // n8n can return HTTP 2xx before the workflow finishes its DB update.
  // Poll briefly so the CRM doesn't show a false failure while the action is still running.
  const deadline = Date.now() + ACTION_CONFIRM_TIMEOUT_MS;

  let latest = await getInvoiceState(invoiceNumber);

  while (latest && !actionCompleted(action, before, latest) && Date.now() < deadline) {
    await sleep(ACTION_CONFIRM_INTERVAL_MS);
    latest = await getInvoiceState(invoiceNumber);
  }

  return {
    state: latest,
    completed: Boolean(latest && actionCompleted(action, before, latest)),
  };
}

async function clearTokenIfStillOwned(invoiceNumber: string, actionToken: string) {
  try {
    await query(
      `UPDATE invoices
       SET reminder_action_token = NULL,
           reminder_action_token_expires_at = NULL
       WHERE invoice_number = $1
         AND reminder_action_token = $2`,
      [invoiceNumber, actionToken],
    );
  } catch {
    // Best-effort cleanup only. The token also expires automatically.
  }
}

/**
 * paid_at (Amsterdam day) and payment_method of the row; missing columns read as NULL. Best effort:
 * null when the read fails, so a confirmed action never turns into an error because of it.
 */
async function readStoredPaidDetails(invoiceNumber: string): Promise<StoredPaidDetails | null> {
  try {
    const columns = await invoicePhase3Columns();
    const rows = await query<StoredPaidDetails>(
      `SELECT
         ${columns.paidAt ? `to_char(paid_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')` : 'NULL::text'} AS paid_day,
         ${columns.paymentMethod ? 'payment_method' : 'NULL::text AS payment_method'}
       FROM invoices
       WHERE invoice_number = $1
       LIMIT 1`,
      [invoiceNumber],
    );
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * After a confirmed Mark paid: the warning text when the request carried a paid date or method that
 * the row does not hold (reminder v8 stores paid_at = now() and no method), else null.
 */
async function paidDetailsNotStored(invoiceNumber: string, requested: PaidDetails): Promise<string | null> {
  if (!requested.paid_at && !requested.payment_method) return null;
  const stored = await readStoredPaidDetails(invoiceNumber);
  return stored ? paidDetailsWarning(requested, stored) : null;
}

export async function GET(request: NextRequest) {
  try {
    await requirePermission('invoices.view');
    const invoiceNumber = String(request.nextUrl.searchParams.get('invoice_number') || '').trim();

    if (!invoiceNumber) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    const state = await getInvoiceState(invoiceNumber);
    if (!state) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    // For a paid row also the stored paid day / method, so the browser that waited for a slow
    // Mark paid can tell whether its paid date and method were kept (see paidDetailsWarning).
    const stored = isPaidStatus(state.status) ? await readStoredPaidDetails(invoiceNumber) : null;

    return NextResponse.json({
      ok: true,
      invoice_number: invoiceNumber,
      ...state,
      ...(stored ?? {}),
    });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not read the invoice state', 'api/actions GET') },
      { status: publicErrorStatus(error) },
    );
  }
}

type ActionBody = {
  action?: unknown;
  invoice_number?: unknown;
  paid_at?: unknown;
  payment_method?: unknown;
  payment_note?: unknown;
};

export async function POST(request: NextRequest) {
  let invoiceNumber = '';
  let actionToken = '';
  let actionRaw = '';

  try {
    const user = await requirePermission('invoices.act');

    let body: ActionBody;
    try {
      body = (await request.json()) as ActionBody;
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    actionRaw = String(body?.action || '').trim().toLowerCase();
    invoiceNumber = String(body?.invoice_number || '').trim();

    if (!allowedActions.has(actionRaw as ReminderAction)) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    if (!invoiceNumber) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    const action = actionRaw as ReminderAction;
    const extras: ReminderActionExtras = { actor: actorFor(user) };
    let paidDetails: PaidDetails = {};

    if (action === 'paid') {
      const paid = validatePaidDetails(body);
      if (!paid.ok) return NextResponse.json({ error: paid.error }, { status: 400 });
      paidDetails = paid.value;
      Object.assign(extras, paid.value);
    }

    const before = await getInvoiceState(invoiceNumber);

    if (!before) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    if (String(before.status || '').toLowerCase() !== 'pending') {
      return NextResponse.json(
        { error: `Only pending invoices accept CRM actions (current status: ${before.status || 'unknown'})` },
        { status: 409 },
      );
    }

    // Invoices saved without a customer e-mail (n8n v41) have no e-mail address and no
    // payment link, so Resend cannot work. Snooze and Mark paid do: the reminder flow asks the
    // owner in Telegram "paid or not?" for these invoices after the due date.
    if (before.no_email && action === 'resend') {
      return NextResponse.json(
        {
          error:
            'This invoice was saved without a customer email, so a reminder cannot be sent. Use Snooze or Mark paid.',
        },
        { status: 409 },
      );
    }

    // After the last automatic reminder the invoice goes to the accountant (the reminder flow refuses
    // a further Resend too). Snooze and Mark paid still work.
    const maxReminders = maxCustomerReminders();
    if (action === 'resend' && Number(before.reminder_count || 0) >= maxReminders) {
      return NextResponse.json(
        {
          error: `This invoice already got ${maxReminders} reminders. No more reminders are sent: hand it to the accountant (Accountant follow-up).`,
        },
        { status: 409 },
      );
    }

    // Resend cooldown (RESEND_COOLDOWN_HOURS, default 24, 0 = off): do not mail the same customer twice
    // in a short time, for example from a double click in two tabs or a bulk resend after a manual one.
    if (action === 'resend') {
      const hours = resendCooldownHours();
      const until = resendBlockedUntil(before.last_customer_reminder_at, hours);
      if (until) {
        return NextResponse.json(
          {
            error: `A reminder was sent on ${dateTime(before.last_customer_reminder_at)}. The next Resend is possible from ${dateTime(until)} (cooldown ${hours} h).`,
            resend_blocked_until: until.toISOString(),
          },
          { status: 409 },
        );
      }
    }

    // The reminder workflow requires a one-time action token. CRM actions arm their
    // own short-lived token in the same columns used by Telegram buttons.
    // Overwriting an older token deliberately invalidates stale Telegram buttons.
    actionToken = randomBytes(18).toString('base64url');

    let armed: Array<{ invoice_number: string }>;
    try {
      armed = await query<{ invoice_number: string }>(
        `UPDATE invoices
         SET reminder_action_token = $2,
             reminder_action_token_expires_at = now() + interval '5 minutes'
         WHERE invoice_number = $1
           AND lower(COALESCE(status, '')) = 'pending'
         RETURNING invoice_number`,
        [invoiceNumber, actionToken],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/reminder_action_token/i.test(message)) {
        return NextResponse.json(
          {
            error:
              'Reminder action columns (reminder_action_token) are missing. They come from DB migration 001: run the n8n "DB Migrations v1" workflow (db/migrations/001_phase1.sql) first.',
          },
          { status: 500 },
        );
      }
      throw error;
    }

    if (!armed.length) {
      return NextResponse.json(
        { error: 'Invoice is no longer pending. Refresh the page and try again.' },
        { status: 409 },
      );
    }

    let n8nResult: Awaited<ReturnType<typeof callReminderAction>>;
    try {
      n8nResult = await callReminderAction(action, invoiceNumber, actionToken, extras);
    } catch (error) {
      await clearTokenIfStillOwned(invoiceNumber, actionToken);
      throw error;
    }

    // The reminder flow answers with what actually happened. A "not done" answer is final:
    // show its reason now instead of polling for a change that will never come.
    const result = n8nResult.result;
    if (result && !result.ok) {
      await clearTokenIfStillOwned(invoiceNumber, actionToken);
      const message = result.message || `The ${action} action did not complete.`;
      return NextResponse.json(
        {
          error: result.reason ? `${message} (${result.reason})` : message,
          outcome: result.outcome,
          reason: result.reason,
        },
        { status: result.outcome === 'blocked' ? 409 : 502 },
      );
    }

    const confirmation = await waitForActionResult(action, invoiceNumber, before);
    const after = confirmation.state;

    if (!after) {
      return NextResponse.json({ error: 'Invoice disappeared after action execution' }, { status: 502 });
    }

    // n8n acknowledges the webhook before every downstream node has necessarily
    // completed. If the expected DB change is not visible yet, report PROCESSING
    // instead of a false failure. The UI will keep checking the invoice state.
    if (!confirmation.completed) {
      const actionLabel = action === 'paid' ? 'Mark paid' : action === 'snooze' ? 'Snooze' : 'Resend';

      return NextResponse.json(
        {
          ok: false,
          processing: true,
          action,
          invoice_number: invoiceNumber,
          current_status: after.status,
          message: `${actionLabel} is still processing. The CRM will keep checking automatically.`,
        },
        { status: 202 },
      );
    }

    // Do not trust a generic HTTP 2xx from n8n alone. Verify the expected DB state.
    if (action === 'paid' && !isPaidStatus(after.status)) {
      return NextResponse.json({ error: 'Mark paid did not complete. The invoice is still pending.' }, { status: 502 });
    }

    if (action === 'resend') {
      const advanced = reminderAdvanced(before, after);

      // The flow found the payment in Mollie (or it was paid meanwhile) and sent nothing.
      if (!advanced && isPaidStatus(after.status)) {
        return NextResponse.json({
          ok: true,
          action,
          invoice_number: invoiceNumber,
          already_paid: true,
          message: 'Invoice is already paid. No reminder was sent.',
        });
      }

      if (!advanced) {
        return NextResponse.json(
          {
            error:
              'Reminder was not recorded as sent. Check the n8n execution / Telegram error message before retrying.',
          },
          { status: 502 },
        );
      }
    }

    if (action === 'snooze') {
      const next = timeMs(after.next_admin_reminder_at) ?? 0;
      if (next <= Date.now()) {
        return NextResponse.json(
          { error: 'Snooze did not complete. next_admin_reminder_at was not moved forward.' },
          { status: 502 },
        );
      }
    }

    // Reminder v8 (live until the v9 swap) ignores the paid date / method: still a success, but say so.
    if (action === 'paid') {
      const warning = await paidDetailsNotStored(invoiceNumber, paidDetails);
      if (warning) return NextResponse.json({ ok: true, action, invoice_number: invoiceNumber, warning });
    }

    return NextResponse.json({ ok: true, action, invoice_number: invoiceNumber });
  } catch (error) {
    if (invoiceNumber && actionToken) {
      await clearTokenIfStillOwned(invoiceNumber, actionToken);
    }

    // Crafted texts (n8n result message, config hints, 401/403) are UserFacingError and keep their status;
    // raw pg/fetch errors are logged here and replaced with a reference id.
    return NextResponse.json(
      {
        error: publicErrorMessage(
          error,
          'The action failed. Refresh the page to see whether it went through before trying again',
          `api/actions ${actionRaw || 'POST'} ${invoiceNumber}`.trim(),
        ),
      },
      { status: publicErrorStatus(error) },
    );
  }
}
