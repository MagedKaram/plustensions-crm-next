// CSV download of the profit & loss report (Dutch Excel dialect, lib/csv.ts). Needs pnl.view.

import { NextRequest, NextResponse } from 'next/server';

import { EXCEL_NL_SEPARATOR, excelNlAmount, excelNlCell, excelNlDocument } from '@/lib/csv';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { getPnlReport, parsePnlBasis, parsePnlGranularity, parsePnlYear, pnlCsvLines } from '@/lib/pnl';
import { requirePermission } from '@/lib/session-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    await requirePermission('pnl.view');
    const params = request.nextUrl.searchParams;
    const year = parsePnlYear(params.get('year') ?? undefined);
    const granularity = parsePnlGranularity(params.get('by'));
    const basis = parsePnlBasis(params.get('basis'));
    const report = await getPnlReport(year, granularity, basis);
    const lines = pnlCsvLines(report, { separator: EXCEL_NL_SEPARATOR, text: excelNlCell, amount: excelNlAmount });
    return new NextResponse(excelNlDocument(lines), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="profit_and_loss_${year}_${granularity}_${basis}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, 'Export failed', 'pnl-export') },
      { status: publicErrorStatus(err), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
