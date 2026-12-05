import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { recordInvoiceEvent } from '@/lib/events';
import { invoiceListColumns, markSentSql, notStuckYetMessage, stuckSendingExpression } from '@/lib/invoice-list';
import {
  callDeleteInvoice,
  isDeletableInvoiceNumber,
  isDeleteUnconfirmedError,
  undeletableInvoiceNumberMessage,
} from '@/lib/n8n';
import { actorFor, requirePermission } from '@/lib/session-server';
import type { DbTimestamp } from '@/lib/types';

export const runtime = 'nodejs';

type InvoiceDeleteRow = {
  invoice_number: string;
  status: string | null;
};

type RouteContext = {
  params: Promise<{ invoiceNumber: string }>;
};

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function invoiceParam(context: RouteContext) {
  const { invoiceNumber } = await context.params;
  try {
    return decodeURIComponent(String(invoiceNumber || '')).trim();
  } catch {
    return String(invoiceNumber || '').trim();
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  let invoiceForAudit = '';
  let actor = 'crm';
  try {
    const user = await requirePermission('invoices.delete');
    actor = actorFor(user);
    const invoice = await invoiceParam(context);
    const confirm = String((await readBody(request)).confirm || '').trim();

    if (!invoice) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    if (confirm !== invoice) {
      return NextResponse.json({ error: 'Delete confirmation did not match the invoice number.' }, { status: 400 });
    }

    // Delete v7 refuses other numbers with 400 'Invalid invoice_number': say why here, before any call.
    if (!isDeletableInvoiceNumber(invoice)) {
      return NextResponse.json({ error: undeletableInvoiceNumberMessage(invoice) }, { status: 400 });
    }

    const rows = await query<InvoiceDeleteRow>(
      `
      SELECT invoice_number, status
      FROM invoices
      WHERE invoice_number = $1
      LIMIT 1
      `,
      [invoice],
    );

    const row = rows[0];
    if (!row) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    if (String(row.status || '').toLowerCase() === 'paid') {
      return NextResponse.json({ error: 'Paid invoices cannot be deleted from the CRM.' }, { status: 409 });
    }

    // n8n Delete writes the 'deleted' event (with a snapshot of the row) itself; v7 reads actor.
    invoiceForAudit = invoice;
    const result = await callDeleteInvoice(invoice, { actor });

    return NextResponse.json({
      ok: true,
      invoice_number: invoice,
      result,
    });
  } catch (error) {
    // The audit row keeps the full text (server-side); the browser only gets crafted text or a reference id.
    const message = error instanceof Error ? error.message : 'Delete failed';
    if (invoiceForAudit) {
      // A timeout is not a failure: n8n may still delete the invoice and write its own 'deleted'
      // event, so record the unknown outcome instead of contradicting that row.
      const eventType = isDeleteUnconfirmedError(error) ? 'delete_unconfirmed' : 'delete_failed';
      await recordInvoiceEvent(invoiceForAudit, eventType, { error: message.slice(0, 500) }, actor);
    }
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Delete failed', `api/invoices delete ${invoiceForAudit}`.trim()) },
      { status: publicErrorStatus(error) },
    );
  }
}

type MarkSentRow = {
  invoice_number: string;
  status: string | null;
  sent_at: DbTimestamp | null;
  sending_started_at: DbTimestamp | null;
};

type SendingStateRow = {
  status: string | null;
  sending_started_at: DbTimestamp | null;
  sending_stuck: boolean | null;
};

/**
 * PATCH {action: 'mark_sent'}: an invoice stuck in the 'sending' outbox (main v43 wrote the row but
 * did not finish the e-mail step within 15 minutes) is confirmed as sent by an admin after checking
 * the mailbox. It becomes a normal pending invoice (the reminder flow takes over from there), or
 * stays paid when it was paid upfront / paid meanwhile, the same as main v43 'Outbox: Mark Sent'.
 * A row that went into 'sending' less than 15 minutes ago is refused (409): v43 may still be sending.
 */
export async function PATCH(request: NextRequest, context: RouteContext) {
  let invoice = '';
  try {
    const user = await requirePermission('invoices.resolve_sending');
    invoice = await invoiceParam(context);
    const body = await readBody(request);

    if (!invoice) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }
    if (String(body.action || '') !== 'mark_sent') {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    const columns = await invoiceListColumns();
    const rows = await query<MarkSentRow>(markSentSql(columns), [invoice]);

    const row = rows[0];
    if (!row) {
      const current = await query<SendingStateRow>(
        `SELECT status,
           ${columns.sendingStartedAt ? 'sending_started_at' : 'NULL::timestamptz AS sending_started_at'},
           ${stuckSendingExpression(columns)} AS sending_stuck
         FROM invoices WHERE invoice_number = $1 LIMIT 1`,
        [invoice],
      );
      if (!current.length) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
      const state = current[0];
      if (String(state.status || '').toLowerCase() === 'sending' && columns.sendingStartedAt && !state.sending_stuck) {
        return NextResponse.json({ error: notStuckYetMessage(state.sending_started_at) }, { status: 409 });
      }
      return NextResponse.json(
        { error: `This invoice is not in the sending state (current status: ${state.status || 'unknown'}).` },
        { status: 409 },
      );
    }

    const newStatus = String(row.status || 'pending');
    const toIso = (value: DbTimestamp | null) => (value ? new Date(value).toISOString() : null);
    await recordInvoiceEvent(
      invoice,
      'sending_resolved',
      { resolution: 'mark_sent', new_status: newStatus, sent_at: toIso(row.sent_at), sending_started_at: toIso(row.sending_started_at) },
      actorFor(user),
    );

    return NextResponse.json({ ok: true, invoice_number: invoice, status: newStatus });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not update the invoice', `api/invoices patch ${invoice}`.trim()) },
      { status: publicErrorStatus(error) },
    );
  }
}
