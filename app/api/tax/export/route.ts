import { NextRequest, NextResponse } from 'next/server';
import { EXPORT_COLUMNS, getTaxExportRows } from '@/lib/tax';
import { publicErrorMessage, UserFacingError, publicErrorStatus } from '@/lib/errors';

export const runtime = 'nodejs';

// Amount columns: written as plain numbers so spreadsheets keep them numeric (and negative values work).
const NUMERIC_COLUMNS = new Set([
  'subtotal_excl_vat',
  'shipping_amount',
  'discount_amount',
  'vat_rate',
  'vat_amount',
  'total_amount',
]);

const IBAN_COLUMNS = new Set(['iban']);

function quote(s: string) {
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Text from invoices (supplier names, notes, file names...) can start with = + - @ and would run
// as a formula in Excel/LibreOffice. A leading ' makes the spreadsheet treat it as text.
function textCell(value: unknown) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return quote(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
}

function numberCell(value: unknown) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  // Anything that is not a plain number is handled as text (guarded).
  return /^-?\d+(\.\d+)?$/.test(s) ? s : textCell(value);
}

/** NL91ABNA0417164300 -> "NL91 **** **** **** 4300": country code, check digits and last 4 only. */
function maskIban(value: unknown) {
  if (value === null || value === undefined) return '';
  const s = String(value).replace(/\s+/g, '').toUpperCase();
  if (!s) return '';
  if (s.length < 12) return '****';
  return `${s.slice(0, 4)} **** **** **** ${s.slice(-4)}`;
}

function validDate(value: string, label: string) {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== value) {
    throw new UserFacingError(`${label} must be a date as YYYY-MM-DD.`);
  }
  return value;
}

function readFilters(params: URLSearchParams) {
  const q = (params.get('q') || '').trim();
  const status = (params.get('status') || '').trim();
  const from = validDate((params.get('from') || '').trim(), 'From');
  const to = validDate((params.get('to') || '').trim(), 'To');
  if (q.length > 200) throw new UserFacingError('Search text is too long.');
  if (status && !/^[A-Za-z0-9_-]{1,50}$/.test(status)) throw new UserFacingError('Unknown status.');
  if (from && to && from > to) throw new UserFacingError('From date is after To date.');
  return { q, status, from, to };
}

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const filters = readFilters(params);
    const fullIban = params.get('iban') === 'full';

    const rows = await getTaxExportRows(filters);
    const lines = [EXPORT_COLUMNS.join(',')];
    for (const row of rows) {
      lines.push(
        EXPORT_COLUMNS.map((c) => {
          if (NUMERIC_COLUMNS.has(c)) return numberCell(row[c]);
          if (IBAN_COLUMNS.has(c) && !fullIban) return textCell(maskIban(row[c]));
          return textCell(row[c]);
        }).join(','),
      );
    }

    // Only validated YYYY-MM-DD values go into the file name.
    const range = filters.from || filters.to ? `_${filters.from || 'start'}_${filters.to || 'end'}` : '';
    return new NextResponse(lines.join('\n'), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tax_invoice_records${range}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, 'Export failed', 'tax-export') },
      { status: publicErrorStatus(err), headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
