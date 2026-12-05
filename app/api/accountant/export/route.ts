import { NextRequest, NextResponse } from 'next/server';
import { getAccountantFollowUps, handoffFilterValue } from '@/lib/accountant';
import { CRM_TIME_ZONE } from '@/lib/schema';
import type { DbTimestamp } from '@/lib/types';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';

export const runtime = 'nodejs';

// Semicolon CSV with a UTF-8 BOM and decimal commas: opens directly in Dutch Excel.
const SEP = ';';

function cell(value: unknown) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  // Neutralise spreadsheet formulas in customer-supplied text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// Phone numbers (+31612345678 / 0612345678) and numeric customer codes as text formulas
// (="0612345678"): Excel then keeps the leading 0 and shows no apostrophe. Only digits and a
// leading + pass this check (ASCII 0-9 only), so nothing here can be turned into a real formula;
// any other value goes through cell() and its formula guard.
function textCell(value: unknown) {
  const s = String(value ?? '').trim().replace(/[\s\-().]/g, '');
  return /^\+?[0-9]{1,20}$/.test(s) ? `"=""${s}"""` : cell(value);
}

const dateFormat = new Intl.DateTimeFormat('nl-NL', { timeZone: CRM_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

function day(value: DbTimestamp | null) {
  if (!value) return '';
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : dateFormat.format(parsed);
}

function ymd(value: string | null) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

function amount(value: string | number | null) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '';
}

export async function GET(request: NextRequest) {
  try {
    const show = handoffFilterValue(request.nextUrl.searchParams.get('show') || undefined);
    const { rows } = await getAccountantFollowUps(show);
    const header = [
      'Invoice', 'Customer', 'Customer code', 'Phone', 'Email', 'Amount', 'Currency', 'Invoice date',
      'Due date', 'Days overdue', 'Reminders sent', 'Last reminder', 'Payment link', 'Sent to accountant',
    ];
    const lines = [header.join(SEP)];
    for (const r of rows) {
      lines.push([
        cell(r.invoice_number), cell(r.customer_name), textCell(r.customer_code), textCell(r.customer_phone), cell(r.customer_email),
        amount(r.total), cell(r.currency || 'EUR'), day(r.invoice_date), ymd(r.due_date), String(r.days_overdue ?? ''),
        String(r.reminder_count ?? ''), day(r.last_customer_reminder_at), cell(r.mollie_checkout), day(r.accountant_handoff_at),
      ].join(SEP));
    }
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: CRM_TIME_ZONE });
    return new NextResponse('﻿' + lines.join('\r\n'), {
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
