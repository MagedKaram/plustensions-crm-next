import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { recordInvoiceEvent } from '@/lib/events';
import { callDeleteInvoice } from '@/lib/n8n';

export const runtime = 'nodejs';

type InvoiceDeleteRow = {
  invoice_number: string;
  status: string | null;
};

type DeleteContext = {
  params: Promise<{ invoiceNumber: string }>;
};

async function readConfirm(request: NextRequest) {
  try {
    const body = (await request.json()) as { confirm?: unknown };
    return String(body.confirm || '').trim();
  } catch {
    return '';
  }
}

export async function DELETE(request: NextRequest, context: DeleteContext) {
  let invoiceForAudit = '';
  try {
    const { invoiceNumber } = await context.params;
    const invoice = decodeURIComponent(String(invoiceNumber || '')).trim();
    const confirm = await readConfirm(request);

    if (!invoice) {
      return NextResponse.json({ error: 'invoice_number is required' }, { status: 400 });
    }

    if (confirm !== invoice) {
      return NextResponse.json({ error: 'Delete confirmation did not match the invoice number.' }, { status: 400 });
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

    // n8n Delete v6 writes the 'deleted' event (with a snapshot of the row) itself.
    invoiceForAudit = invoice;
    const result = await callDeleteInvoice(invoice);

    return NextResponse.json({
      ok: true,
      invoice_number: invoice,
      result,
    });
  } catch (error) {
    // The audit row keeps the full text (server-side); the browser only gets crafted text or a reference id.
    const message = error instanceof Error ? error.message : 'Delete failed';
    if (invoiceForAudit) await recordInvoiceEvent(invoiceForAudit, 'delete_failed', { error: message.slice(0, 500) });
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Delete failed', `api/invoices delete ${invoiceForAudit}`.trim()) },
      { status: publicErrorStatus(error) },
    );
  }
}
