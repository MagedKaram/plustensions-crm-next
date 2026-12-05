import { NextRequest, NextResponse } from 'next/server';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { EXPORT_ROW_LIMIT, getInvoiceExportRows, invoiceExportCsv, parseInvoiceListQuery } from '@/lib/invoice-list';
import { requirePermission } from '@/lib/session-server';

export const runtime = 'nodejs';

/**
 * Customer invoices as CSV with the same filters and sort as the list page (no paging, at most
 * 20000 rows). Semicolon CSV with a UTF-8 BOM and decimal commas: opens directly in Dutch Excel.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePermission('invoices.export');
    const q = parseInvoiceListQuery(request.nextUrl.searchParams);
    const rows = await getInvoiceExportRows(q, EXPORT_ROW_LIMIT);
    return new NextResponse(invoiceExportCsv(rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="invoices_${todayIso().replace(/[^0-9-]/g, '')}.csv"`,
        'Cache-Control': 'no-store',
        'X-Row-Count': String(rows.length),
        ...(rows.length >= EXPORT_ROW_LIMIT ? { 'X-Row-Limit-Reached': 'true' } : {}),
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Export failed', 'api/invoices/export') },
      { status: publicErrorStatus(error), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
