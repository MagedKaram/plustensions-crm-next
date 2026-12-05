import { NextRequest, NextResponse } from 'next/server';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { getInvoicePage, parseInvoiceListQuery } from '@/lib/invoice-list';
import { requirePermission } from '@/lib/session-server';

export const runtime = 'nodejs';

/**
 * Same rows as the invoice list page for the same query string (status, search, customer, delivery,
 * aging, sort, dir, page, pageSize): both use lib/invoice-list.ts.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePermission('invoices.view');
    const q = parseInvoiceListQuery(request.nextUrl.searchParams);
    const result = await getInvoicePage(q);
    return NextResponse.json(
      {
        invoices: result.rows,
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        pageCount: result.pageCount,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not load invoices', 'api/invoices') },
      { status: publicErrorStatus(error) },
    );
  }
}
