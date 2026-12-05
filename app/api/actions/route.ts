import { randomBytes } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { callReminderAction, type ReminderAction } from '@/lib/n8n';
import { query } from '@/lib/db';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { invoiceOptionalColumns, maxCustomerReminders, noEmailExpression } from '@/lib/schema';
import type { DbTimestamp } from '@/lib/types';

const allowedActions = new Set<ReminderAction>(['resend', 'snooze', 'paid']);
const ACTION_CONFIRM_TIMEOUT_MS = 45000;
const ACTION_CONFIRM_INTERVAL_MS = 750;
const SNOOZE_MIN_AHEAD_MS = 6 * 24 * 60 * 60 * 1000 - 2 * 60 * 60 * 1000;

type InvoiceActionState = {
  status: string | null;
  reminder_count: number | null;
  last_customer_reminder_at: DbTimestamp | null;
  next_admin_reminder_at: DbTimestamp | null;
  no_email: boolean | null;
};

/**
 * node-postgres returns timestamptz as a NEW Date object on every read, so comparing
 * two reads with === / !== is always 'different'. Compare epoch milliseconds instead.
 */
function timeMs(value: DbTimestamp | null | undefined) {
  if (value === null || value === undefined || value === '') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function reminderTimestampAdvanced(before: InvoiceActionState, after: InvoiceActionState) {
  const afterMs = timeMs(after.last_customer_reminder_at);
  if (afterMs === null) return false;
  const beforeMs = timeMs(before.last_customer_reminder_at);
  return beforeMs === null || afterMs > beforeMs;
}

function asCount(value: number | null | undefined) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

async function getInvoiceState(invoiceNumber: string) {
  const noEmail = noEmailExpression(await invoiceOptionalColumns());
  const rows = await query<InvoiceActionState>(
    `SELECT
       status,
       reminder_count,
       last_customer_reminder_at,
       next_admin_reminder_at,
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

function actionCompleted(
  action: ReminderAction,
  before: InvoiceActionState,
  after: InvoiceActionState,
) {
  if (action === 'paid') {
    return String(after.status || '').toLowerCase() === 'paid';
  }

  if (action === 'resend') {
    // Reminder v6 asks Mollie first: if the customer already paid, it marks the invoice
    // paid and sends no e-mail. That also ends the action.
    if (String(after.status || '').toLowerCase() === 'paid') return true;
    return (
      asCount(after.reminder_count) > asCount(before.reminder_count) ||
      reminderTimestampAdvanced(before, after)
    );
  }

  if (action === 'snooze') {
    // n8n sets next_admin_reminder_at to the start of the Amsterdam day + 7 days: 6-7 days
    // ahead (a bit less near midnight or across a DST change, hence the slack). A second
    // Snooze on the same day writes the same value, so "moved forward" (next > before) would
    // never become true; check the target instead. Prompt arming is < 25h ahead, so it never passes.
    const next = timeMs(after.next_admin_reminder_at) ?? 0;
    return next > Date.now() + SNOOZE_MIN_AHEAD_MS;
  }

  return false;
}

async function waitForActionResult(
  action: ReminderAction,
  invoiceNumber: string,
  before: InvoiceActionState,
) {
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

export async function GET(request: NextRequest) {
  try {
    const invoiceNumber = String(request.nextUrl.searchParams.get('invoice_number') || '').trim();

    if (!invoiceNumber) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    const state = await getInvoiceState(invoiceNumber);
    if (!state) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    return NextResponse.json({
      ok: true,
      invoice_number: invoiceNumber,
      ...state,
    });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not read the invoice state', 'api/actions GET') },
      { status: publicErrorStatus(error) },
    );
  }
}

export async function POST(request: NextRequest) {
  let invoiceNumber = '';
  let actionToken = '';
  let actionRaw = '';

  try {
    const body = (await request.json()) as { action?: string; invoice_number?: string };
    actionRaw = String(body.action || '').trim().toLowerCase();
    invoiceNumber = String(body.invoice_number || '').trim();

    if (!allowedActions.has(actionRaw as ReminderAction)) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    if (!invoiceNumber) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    const action = actionRaw as ReminderAction;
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
    // payment link, so Resend cannot work. Snooze and Mark paid do: Reminder v5 asks the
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

    // After the last automatic reminder the invoice goes to the accountant (Reminder v8 refuses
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
              'Reminder action columns are missing. Run/activate the Reminder v2 workflow once so it can create its action schema.',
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
      n8nResult = await callReminderAction(action, invoiceNumber, actionToken);
    } catch (error) {
      await clearTokenIfStillOwned(invoiceNumber, actionToken);
      throw error;
    }

    // Reminder v7 answers with what actually happened. A "not done" answer is final:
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
      const actionLabel =
        action === 'paid' ? 'Mark paid' : action === 'snooze' ? 'Snooze' : 'Resend';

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
    if (action === 'paid' && String(after.status || '').toLowerCase() !== 'paid') {
      return NextResponse.json(
        { error: 'Mark paid did not complete. The invoice is still pending.' },
        { status: 502 },
      );
    }

    if (action === 'resend') {
      const reminderAdvanced =
        asCount(after.reminder_count) > asCount(before.reminder_count) ||
        reminderTimestampAdvanced(before, after);

      // Reminder v6 found the payment in Mollie (or it was paid meanwhile) and sent nothing.
      if (!reminderAdvanced && String(after.status || '').toLowerCase() === 'paid') {
        return NextResponse.json({
          ok: true,
          action,
          invoice_number: invoiceNumber,
          already_paid: true,
          message: 'Invoice is already paid. No reminder was sent.',
        });
      }

      if (!reminderAdvanced) {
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

    return NextResponse.json({ ok: true, action, invoice_number: invoiceNumber });
  } catch (error) {
    if (invoiceNumber && actionToken) {
      await clearTokenIfStillOwned(invoiceNumber, actionToken);
    }

    // Crafted texts (n8n result message, config hints) are UserFacingError and keep status 500;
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
