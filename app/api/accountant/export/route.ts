import { NextRequest, NextResponse } from 'next/server';
import { getAccountantFollowUps, handoffFilterValue } from '@/lib/accountant';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { EXCEL_NL_SEPARATOR, excelNlAmount, excelNlCell, excelNlDigitsCell, excelNlDocument } from '@/lib/csv';
import { dateOnly, normalizeCurrency, todayIso } from '@/lib/format';
import { requirePermission } from '@/lib/session-server';

export const runtime = 'nodejs';

// Semicolon CSV with a UTF-8 BOM and decimal commas: opens directly in Dutch Excel (see lib/csv.ts).

/** dd-mm-yyyy for a 'YYYY-MM-DD' calendar day, '' when there is none. */
function day(value: string | null | undefined) {
  return value ? dateOnly(value).replace('—', '') : '';
}

export async function GET(request: NextRequest) {
  try {
    await requirePermission('accountant.view');
    const show = handoffFilterValue(request.nextUrl.searchParams.get('show') || undefined);
    const { rows } = await getAccountantFollowUps(show);
    const header = [
      'Invoice', 'Customer', 'Customer code', 'Phone', 'Email', 'Amount', 'Currency', 'Invoice date',
      'Due date', 'Days overdue', 'Reminders sent', 'Last reminder', 'Payment link', 'Sent to accountant',
    ];
    const lines = [header.join(EXCEL_NL_SEPARATOR)];
    for (const r of rows) {
      lines.push([
        excelNlCell(r.invoice_number), excelNlCell(r.customer_name), excelNlDigitsCell(r.customer_code),
        excelNlDigitsCell(r.customer_phone), excelNlCell(r.customer_email), excelNlAmount(r.total),
        excelNlCell(normalizeCurrency(r.currency)), day(r.invoice_day), day(r.due_date), String(r.days_overdue ?? ''),
        String(r.reminder_count ?? ''), day(r.last_customer_reminder_day), excelNlCell(r.mollie_checkout),
        day(r.accountant_handoff_day),
      ].join(EXCEL_NL_SEPARATOR));
    }
    const today = todayIso();
    return new NextResponse(excelNlDocument(lines), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="accountant_follow_up_${today.replace(/[^0-9-]/g, '')}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, 'Export failed', 'accountant-export') },
      { status: publicErrorStatus(err), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
