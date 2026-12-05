import { NextRequest, NextResponse } from 'next/server';
import { getCustomers } from '@/lib/customers';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { requirePermission } from '@/lib/session-server';

/**
 * GET /api/customers?q=<search>: one row per customer. Open amounts are per currency
 * (pending_totals); total_pending is only set when a customer's open invoices share one currency.
 */
export async function GET(request: NextRequest) {
  try {
    await requirePermission('customers.view');
    const q = (request.nextUrl.searchParams.get('q') || '').trim().slice(0, 200);
    const rows = await getCustomers(300, q);

    return NextResponse.json({ customers: rows }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not load customers', 'api/customers') },
      { status: publicErrorStatus(error), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
