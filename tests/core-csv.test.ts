import { describe, expect, it } from 'vitest';
import {
  csvTextCell,
  excelNlAmount,
  excelNlCell,
  excelNlDigitsCell,
  excelNlDocument,
  EXCEL_NL_SEPARATOR,
  guardFormula,
  maskIban,
  plainCsvCell,
  plainCsvDocument,
  plainCsvNumberCell,
  PLAIN_CSV_SEPARATOR,
  quoteCsv,
  readTaxExportFilters,
  taxExportCell,
  validDate,
} from '@/lib/csv';
import { UserFacingError } from '@/lib/errors';

// ---------------------------------------------------------------------------------------------
// Reference implementation: the private helpers of the two export routes before they moved to
// lib/csv.ts, copied verbatim. The new helpers must produce byte-identical output.
// ---------------------------------------------------------------------------------------------

const ref = {
  accountant: {
    SEP: ';',
    cell(value: unknown) {
      if (value === null || value === undefined) return '';
      const s = String(value);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    },
    textCell(value: unknown): string {
      const s = String(value ?? '').trim().replace(/[\s\-().]/g, '');
      return /^\+?[0-9]{1,20}$/.test(s) ? `"=""${s}"""` : ref.accountant.cell(value);
    },
    amount(value: string | number | null) {
      const n = Number(value);
      return Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '';
    },
    document(lines: string[]) {
      return '﻿' + lines.join('\r\n');
    },
  },
  tax: {
    NUMERIC_COLUMNS: new Set(['subtotal_excl_vat', 'shipping_amount', 'discount_amount', 'vat_rate', 'vat_amount', 'total_amount']),
    IBAN_COLUMNS: new Set(['iban']),
    quote(s: string) {
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    },
    textCell(value: unknown) {
      if (value === null || value === undefined) return '';
      const s = String(value);
      return ref.tax.quote(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
    },
    numberCell(value: unknown) {
      if (value === null || value === undefined) return '';
      const s = String(value).trim();
      return /^-?\d+(\.\d+)?$/.test(s) ? s : ref.tax.textCell(value);
    },
    maskIban(value: unknown) {
      if (value === null || value === undefined) return '';
      const s = String(value).replace(/\s+/g, '').toUpperCase();
      if (!s) return '';
      if (s.length < 12) return '****';
      return `${s.slice(0, 4)} **** **** **** ${s.slice(-4)}`;
    },
    cellFor(c: string, value: unknown, fullIban: boolean) {
      if (ref.tax.NUMERIC_COLUMNS.has(c)) return ref.tax.numberCell(value);
      if (ref.tax.IBAN_COLUMNS.has(c) && !fullIban) return ref.tax.textCell(ref.tax.maskIban(value));
      return ref.tax.textCell(value);
    },
    validDate(value: string, label: string) {
      if (!value) return '';
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
      if (!m || !d || d.toISOString().slice(0, 10) !== value) {
        throw new UserFacingError(`${label} must be a date as YYYY-MM-DD.`);
      }
      return value;
    },
    readFilters(params: URLSearchParams) {
      const q = (params.get('q') || '').trim();
      const status = (params.get('status') || '').trim();
      const from = ref.tax.validDate((params.get('from') || '').trim(), 'From');
      const to = ref.tax.validDate((params.get('to') || '').trim(), 'To');
      if (q.length > 200) throw new UserFacingError('Search text is too long.');
      if (status && !/^[A-Za-z0-9_-]{1,50}$/.test(status)) throw new UserFacingError('Unknown status.');
      if (from && to && from > to) throw new UserFacingError('From date is after To date.');
      return { q, status, from, to };
    },
  },
};

const fixedDate = new Date(Date.UTC(2024, 0, 31, 23, 30, 0));

const TRICKY: unknown[] = [
  '=1+1',
  '+31612345678',
  '+31 6 1234 5678',
  '06-12345678',
  '(020) 123.4567',
  '0612345678',
  '00123',
  '+',
  '123456789012345678901',
  '-5',
  '-5.25',
  '5.',
  '.5',
  '1e3',
  '0x10',
  '@x',
  '@SUM(A1:A2)',
  '\tTab start',
  'tab\tinside',
  '\rCR start',
  'line1\nline2',
  'line1\r\nline2',
  'CR\rinside',
  'say "hi"',
  '"',
  '""',
  'a;b',
  'a,b',
  'a;b,c',
  ' =leading space',
  '  12.50  ',
  '12,50',
  '',
  ' ',
  'Café Zoë – 東京 🚀',
  ' =nbsp',
  '﻿bom',
  'NL91ABNA0417164300',
  'nl91 abna 0417 1643 00',
  'NL91ABNA041',
  'NL91ABNA0417',
  null,
  undefined,
  0,
  -0,
  12,
  -12.345,
  12.5,
  1e21,
  NaN,
  Infinity,
  -Infinity,
  true,
  false,
  fixedDate,
  new Date('invalid'),
  { a: 1 },
  ['x', 'y'],
  123456789012,
  BigInt(42),
];

const label = (v: unknown) => {
  if (typeof v === 'bigint') return `${v}n`;
  if (v instanceof Date) return `Date(${Number.isNaN(v.getTime()) ? 'invalid' : v.toISOString()})`;
  return JSON.stringify(v) ?? String(v);
};

describe('lib/csv: byte-identical to the old route helpers', () => {
  it.each(TRICKY.map((v) => [label(v), v]))('accountant cell %s', (_name, value) => {
    expect(excelNlCell(value)).toBe(ref.accountant.cell(value));
  });

  it.each(TRICKY.map((v) => [label(v), v]))('accountant digits/text cell %s', (_name, value) => {
    expect(excelNlDigitsCell(value)).toBe(ref.accountant.textCell(value));
  });

  it.each(TRICKY.map((v) => [label(v), v]))('tax text cell %s', (_name, value) => {
    expect(plainCsvCell(value)).toBe(ref.tax.textCell(value));
  });

  it.each(TRICKY.map((v) => [label(v), v]))('tax number cell %s', (_name, value) => {
    expect(plainCsvNumberCell(value)).toBe(ref.tax.numberCell(value));
  });

  it.each(TRICKY.map((v) => [label(v), v]))('maskIban %s', (_name, value) => {
    expect(maskIban(value)).toBe(ref.tax.maskIban(value));
  });

  it('accountant amount on numbers, strings and junk', () => {
    const values: (string | number | null)[] = [
      0, 1, -1, 12.5, 12.345, 12.355, -0.005, 1e21, NaN, Infinity, '12.5', ' 7 ', '', '12,50', 'abc', null, '1e3', '-5',
    ];
    for (const v of values) expect(excelNlAmount(v)).toBe(ref.accountant.amount(v));
  });

  it('tax export cell per column, masked and full IBAN', () => {
    const columns = ['invoice_number', 'supplier_name', 'iban', 'total_amount', 'vat_rate', 'subtotal_excl_vat',
      'shipping_amount', 'discount_amount', 'vat_amount', 'notes'];
    for (const c of columns) {
      for (const v of TRICKY) {
        for (const full of [false, true]) {
          expect(taxExportCell(c, v, full)).toBe(ref.tax.cellFor(c, v, full));
        }
      }
    }
  });

  it('full accountant document (header + rows) is identical', () => {
    const header = ['Invoice', 'Customer', 'Phone', 'Amount', 'Currency'];
    const rows = [
      ['INV-1', '=HYPERLINK("http://x")', '+31 6 12345678', '12.5', 'EUR'],
      ['INV-2', 'Jansen; "De Boer"', '06-1234 5678', null, null],
      ['INV-3', '-5', '@x', '-0.004', 'usd'],
      ['INV-4', 'line\r\nbreak', '\t0612', 'abc', ''],
    ];
    const build = (
      sep: string,
      cell: (v: unknown) => string,
      text: (v: unknown) => string,
      amount: (v: string | number | null) => string,
    ) => [
      header.join(sep),
      ...rows.map((r) => [cell(r[0]), cell(r[1]), text(r[2]), amount(r[3]), cell(r[4] || 'EUR')].join(sep)),
    ];
    const oldDoc = ref.accountant.document(build(ref.accountant.SEP, ref.accountant.cell, ref.accountant.textCell, ref.accountant.amount));
    const newDoc = excelNlDocument(build(EXCEL_NL_SEPARATOR, excelNlCell, excelNlDigitsCell, excelNlAmount));
    expect(newDoc).toBe(oldDoc);
    expect(newDoc.charCodeAt(0)).toBe(0xfeff);
    expect(newDoc).toContain('\r\n');
  });

  it('full tax document is identical', () => {
    const columns = ['invoice_number', 'supplier_name', 'iban', 'total_amount', 'vat_rate', 'notes'];
    const rows: Record<string, unknown>[] = [
      { invoice_number: 'A-1', supplier_name: 'Foo, Bar & "Co"', iban: 'NL91 ABNA 0417 1643 00', total_amount: '121.00', vat_rate: '21', notes: '=cmd|calc' },
      { invoice_number: '+31', supplier_name: null, iban: 'short', total_amount: '-5', vat_rate: '21%', notes: 'multi\nline' },
      { invoice_number: undefined, supplier_name: 'Zoë', iban: null, total_amount: 'n/a', vat_rate: null, notes: '' },
    ];
    for (const full of [false, true]) {
      const oldLines = [columns.join(','), ...rows.map((r) => columns.map((c) => ref.tax.cellFor(c, r[c], full)).join(','))];
      const newLines = [columns.join(PLAIN_CSV_SEPARATOR), ...rows.map((r) => columns.map((c) => taxExportCell(c, r[c], full)).join(PLAIN_CSV_SEPARATOR))];
      expect(plainCsvDocument(newLines)).toBe(oldLines.join('\n'));
    }
  });
});

describe('lib/csv: pinned behaviour', () => {
  it('formula guard prefixes = + - @ tab CR only', () => {
    expect(guardFormula('=1+1')).toBe("'=1+1");
    expect(guardFormula('+31')).toBe("'+31");
    expect(guardFormula('-5')).toBe("'-5");
    expect(guardFormula('@x')).toBe("'@x");
    expect(guardFormula('\tx')).toBe("'\tx");
    expect(guardFormula('\rx')).toBe("'\rx");
    expect(guardFormula('\nx')).toBe('\nx');
    expect(guardFormula(' =x')).toBe(' =x');
    expect(guardFormula('a=b')).toBe('a=b');
  });

  it('quoting depends on the separator', () => {
    expect(quoteCsv('a;b', ';')).toBe('"a;b"');
    expect(quoteCsv('a;b', ',')).toBe('a;b');
    expect(quoteCsv('a,b', ',')).toBe('"a,b"');
    expect(quoteCsv('a,b', ';')).toBe('a,b');
    expect(quoteCsv('say "hi"', ',')).toBe('"say ""hi"""');
    expect(quoteCsv('x\ny', ';')).toBe('"x\ny"');
    expect(csvTextCell(null, ',')).toBe('');
    expect(csvTextCell('=1', ';')).toBe("'=1");
    expect(csvTextCell('=a;b', ';')).toBe(`"'=a;b"`);
  });

  it('Dutch dialect: digits wrapper, decimal comma, BOM + CRLF', () => {
    expect(excelNlDigitsCell('+31 6-1234 5678')).toBe('"=""+31612345678"""');
    expect(excelNlDigitsCell('0612345678')).toBe('"=""0612345678"""');
    expect(excelNlDigitsCell('=1+1')).toBe("'=1+1");
    expect(excelNlDigitsCell(null)).toBe('');
    expect(excelNlAmount('12.5')).toBe('12,50');
    expect(excelNlAmount('abc')).toBe('');
    expect(excelNlDocument(['a;b', 'c;d'])).toBe('﻿a;b\r\nc;d');
  });

  it('plain dialect: numbers stay numeric, IBAN masked', () => {
    expect(plainCsvNumberCell('-5')).toBe('-5');
    expect(plainCsvNumberCell(' 12.50 ')).toBe('12.50');
    expect(plainCsvNumberCell('1e3')).toBe('1e3');
    expect(plainCsvNumberCell('+5')).toBe("'+5");
    expect(maskIban('nl91 abna 0417 1643 00')).toBe('NL91 **** **** **** 4300');
    expect(maskIban('NL91ABNA041')).toBe('****');
    expect(maskIban('   ')).toBe('');
    expect(taxExportCell('iban', 'NL91ABNA0417164300', false)).toBe('NL91 **** **** **** 4300');
    expect(taxExportCell('iban', 'NL91ABNA0417164300', true)).toBe('NL91ABNA0417164300');
    expect(plainCsvDocument(['a,b', 'c,d'])).toBe('a,b\nc,d');
  });
});

describe('lib/csv: tax export filters', () => {
  const messageOf = (fn: () => unknown) => {
    try {
      return { value: fn() };
    } catch (err) {
      return { error: err instanceof UserFacingError ? `UserFacingError:${err.status}:${err.message}` : String(err) };
    }
  };

  it.each([
    '', '2024-02-29', '2023-02-29', '2024-13-01', '2024-1-01', '2024-01-01T00:00', ' 2024-01-01', '0000-01-01', 'abc',
  ])('validDate(%j) matches the old route', (value) => {
    expect(messageOf(() => validDate(value, 'From'))).toEqual(messageOf(() => ref.tax.validDate(value, 'From')));
  });

  it.each([
    '',
    'q=hello&status=pending',
    'q=%20%20padded%20%20&status=%20paid%20',
    `q=${'x'.repeat(201)}`,
    `q=${'x'.repeat(200)}`,
    'status=bad%20status',
    `status=${'a'.repeat(51)}`,
    'from=2024-01-01&to=2024-12-31',
    'from=2024-12-31&to=2024-01-01',
    'from=2024-02-30',
    'to=yesterday',
    'from=%202024-01-01%20',
  ])('readTaxExportFilters(%j) matches the old route', (query) => {
    const params = new URLSearchParams(query);
    expect(messageOf(() => readTaxExportFilters(params))).toEqual(messageOf(() => ref.tax.readFilters(params)));
  });

  it('throws UserFacingError with status 400', () => {
    expect(() => validDate('2024-02-30', 'To')).toThrowError(new UserFacingError('To must be a date as YYYY-MM-DD.'));
    try {
      readTaxExportFilters(new URLSearchParams('from=2024-02-01&to=2024-01-01'));
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(UserFacingError);
      expect((err as UserFacingError).status).toBe(400);
      expect((err as Error).message).toBe('From date is after To date.');
    }
  });
});
