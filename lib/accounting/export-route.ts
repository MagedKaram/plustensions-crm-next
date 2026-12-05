// GET handler shared by app/api/tax/export (goods) and app/api/bank/export (expenses).

import { NextResponse, type NextRequest } from 'next/server';

import { publicErrorMessage, publicErrorStatus } from '../errors';
import { requirePermission } from '../session-server';

import { exportCsv, exportFileName, readExportFilters, wantsFullIban } from './export';
import { accountingKind, type AccountingKind } from './kinds';
import { getExportRows } from './records';

/** GET handler body of both export routes. */
export async function handleAccountingExport(kind: AccountingKind, request: NextRequest): Promise<NextResponse> {
  const cfg = accountingKind(kind);
  try {
    await requirePermission('accounting.export');

    const params = request.nextUrl.searchParams;
    const fullIban = wantsFullIban(params);
    if (fullIban) await requirePermission('accounting.export_full_iban');

    const filters = readExportFilters(params);
    const rows = await getExportRows(cfg, filters);

    return new NextResponse(exportCsv(rows, fullIban), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(kind, filters)}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, 'Export failed', `${kind}-export`) },
      { status: publicErrorStatus(err), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
