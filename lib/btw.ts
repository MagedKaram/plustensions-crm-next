// BTW (Dutch VAT) summary per rate for goods/expense reports. Pure module (no DB), unit-tested in
// tests/reports-btw.test.ts.
//
// vat_rate is free text written by the intake flow ('21%', '21', '0.21', '21,0', 'vrij', ...).
// Per record the split comes from:
//   1. line_items, when every line has a known rate and amounts and the line VAT adds up to the
//      record's vat_amount (within a few cents);
//   2. otherwise the record-level vat_rate with base = recordNetAmount (total - VAT, else subtotal
//      + shipping - discount; the same rule as the P&L costs) and vat_amount, when the rate is
//      known and fits the amounts;
//   3. otherwise "unknown rate" with the record's own VAT.
// Totals are per currency (never mixed) and are reconciled with the period VAT total of the report.

import { DEFAULT_CURRENCY, currencyGroup, currencyGroupSql, isCurrencyCode, money } from './format';

// ---------------------------------------------------------------------------------------------
// Report currency groups
// ---------------------------------------------------------------------------------------------
//
// Reports and the P&L group by currency and never add different currencies together. Empty or
// NULL counts as EUR (as everywhere in the app); a few unambiguous symbols are mapped to their ISO
// code; every other value keeps its own (upper-cased) group, so '$' or 'XYZ' never lands in EUR.
// The SQL and the TS versions below must give the same result (tests/reports-btw.test.ts).

/** The currency group of a raw value (currencyGroup in lib/format.ts). */
export const reportCurrency = currencyGroup;
export { isCurrencyCode };
/** SQL expression that gives the same group as reportCurrency() for a text column. */
export const reportCurrencySql = currencyGroupSql;

/**
 * money() for a report currency group: 'EUR 1.234,50'. A group that is not a 3-letter code keeps
 * its own label ('$ 12,00') instead of being printed as EUR.
 */
export function reportMoney(value: string | number | null | undefined, currency: string | null | undefined): string {
  const code = reportCurrency(currency);
  if (isCurrencyCode(code)) return money(value, code);
  return `${code} ${money(value, DEFAULT_CURRENCY).slice(DEFAULT_CURRENCY.length + 1)}`;
}

/** Order of currency groups: EUR first, then alphabetical. */
export function compareCurrencies(a: string, b: string): number {
  if (a === b) return 0;
  if (a === DEFAULT_CURRENCY) return -1;
  if (b === DEFAULT_CURRENCY) return 1;
  return a.localeCompare(b);
}

// ---------------------------------------------------------------------------------------------
// VAT rates
// ---------------------------------------------------------------------------------------------

/** Canonical rate key: a percentage like '21', '9', '0', '5.5', or 'exempt', 'reverse_charge', 'unknown'. */
export type VatRateKey = string;

export const UNKNOWN_RATE: VatRateKey = 'unknown';
export const EXEMPT_RATE: VatRateKey = 'exempt';
export const REVERSE_CHARGE_RATE: VatRateKey = 'reverse_charge';

const EXEMPT_WORDS = /(vrij|exempt)/;
const REVERSE_WORDS = /(verlegd|reverse)/;

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/**
 * Normalises a free-text VAT rate. '21%', '21', '0.21', '21,0', ' 21 % ' -> '21'; '9%' -> '9';
 * '0' -> '0'; 'vrij' / 'vrijgesteld' / 'exempt' -> 'exempt'; 'verlegd' / 'reverse charge' ->
 * 'reverse_charge'; null, '', text and out-of-range numbers -> 'unknown'. A bare fraction below 1
 * without a % sign is read as a fraction (0.21 -> 21).
 */
export function normalizeVatRate(raw: unknown): VatRateKey {
  if (raw === null || raw === undefined) return UNKNOWN_RATE;

  let n: number;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return UNKNOWN_RATE;
    n = raw > 0 && raw < 1 ? raw * 100 : raw;
  } else {
    const text = String(raw).trim().toLowerCase();
    if (!text) return UNKNOWN_RATE;
    if (REVERSE_WORDS.test(text)) return REVERSE_CHARGE_RATE;
    if (EXEMPT_WORDS.test(text)) return EXEMPT_RATE;

    const hasPercent = text.includes('%');
    const cleaned = text.replace(/%|btw|vat|tarief|rate|\s/g, '');
    if (!/^\d+(?:[.,]\d+)?$/.test(cleaned)) return UNKNOWN_RATE;
    n = Number(cleaned.replace(',', '.'));
    if (!hasPercent && n > 0 && n < 1) n *= 100;
  }

  n = round2(n);
  if (!Number.isFinite(n) || n < 0 || n > 100) return UNKNOWN_RATE;
  return String(n);
}

/** Percentage of a numeric rate key; null for exempt / reverse charge / unknown. */
export function ratePercent(key: VatRateKey): number | null {
  return /^\d+(\.\d+)?$/.test(key) ? Number(key) : null;
}

/** Rate keys whose VAT is zero by definition. */
function isZeroVatRate(key: VatRateKey) {
  return key === EXEMPT_RATE || key === REVERSE_CHARGE_RATE || ratePercent(key) === 0;
}

/** '21%', 'Exempt', 'Reverse charge', 'Unknown rate'. */
export function vatRateLabel(key: VatRateKey): string {
  const pct = ratePercent(key);
  if (pct !== null) return `${key}%`;
  if (key === EXEMPT_RATE) return 'Exempt';
  if (key === REVERSE_CHARGE_RATE) return 'Reverse charge';
  return 'Unknown rate';
}

/** Sort: highest percentage first, then exempt, reverse charge, unknown. */
export function compareRateKeys(a: VatRateKey, b: VatRateKey): number {
  const order = (key: VatRateKey) => {
    const pct = ratePercent(key);
    if (pct !== null) return -pct;
    if (key === EXEMPT_RATE) return 1000;
    if (key === REVERSE_CHARGE_RATE) return 1001;
    return 1002;
  };
  return order(a) - order(b);
}

/**
 * A money amount from a DB value or line-item JSON: numbers (kept as they are), numeric text
 * ('12.50', '1.125' from a numeric column), a decimal comma ('12,50'), Dutch grouping with a
 * decimal comma or several groups ('1.234,50', '1.234.567'), English grouping ('1,234.50') and a
 * currency-marked value ('€ 12.50'). A single dot group without a comma ('1.125', '12.345') is a
 * decimal point, never a thousands separator. null when missing/unreadable.
 */
export function amountOf(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let text = String(value).trim();
  if (!text) return null;
  text = text.replace(/[^0-9.,-]/g, '');
  if (!text || text === '-') return null;
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(text) || /^-?\d{1,3}(\.\d{3}){2,}$/.test(text)) {
    // 1.234,50 or 1.234.567
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d+,\d+$/.test(text)) {
    // 12,50
    text = text.replace(',', '.');
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) {
    // 1,234.50
    text = text.replace(/,/g, '');
  }
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** One line of line_items with its raw values (a JSON number stays a number). */
export type RawLineItem = { vat_rate: unknown; net: unknown; vat: unknown; gross: unknown };

function firstValue(item: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const v = item[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

/**
 * The line_items column (jsonb, JSON text, an object with `items` / `line_items`, or a single
 * object) as raw lines. Same field names as parseLineItems in lib/accounting/format.ts, but numbers
 * stay numbers (parseLineItems makes display text, which loses the difference between the JSON
 * number 1.125 and the text '1.125'). Empty when the value is missing or not readable JSON.
 */
export function rawLineItems(value: unknown): RawLineItem[] {
  if (value === null || value === undefined) return [];
  let data: unknown = value;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return [];
    }
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    data = obj.items || obj.line_items || [obj];
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      vat_rate: firstValue(item, ['line_vat_rate', 'vat_rate']),
      net: firstValue(item, ['line_subtotal_excl_vat', 'net_amount', 'subtotal_excl_vat']),
      vat: firstValue(item, ['line_vat_amount', 'vat_amount']),
      gross: firstValue(item, ['line_total', 'gross_amount', 'total']),
    }));
}

/** The fields of a goods/expense record that the BTW split reads. */
export type BtwRecordInput = {
  currency?: string | null;
  vat_rate?: unknown;
  subtotal_excl_vat?: unknown;
  vat_amount?: unknown;
  total_amount?: unknown;
  /** Optional: counted as 0 when the caller does not select them. */
  shipping_amount?: unknown;
  discount_amount?: unknown;
  line_items?: unknown;
};

/**
 * The record's amount excl. VAT, same rule as the P&L (costNetSql in lib/pnl.ts): the data model is
 * total = subtotal + VAT + shipping - discount, so total - VAT when both are known, else subtotal +
 * shipping - discount, else null.
 */
export function recordNetAmount(record: BtwRecordInput): number | null {
  const total = amountOf(record.total_amount);
  const vat = amountOf(record.vat_amount);
  if (total !== null && vat !== null) return round2(total - vat);
  const subtotal = amountOf(record.subtotal_excl_vat);
  if (subtotal === null) return null;
  return round2(subtotal + (amountOf(record.shipping_amount) ?? 0) - (amountOf(record.discount_amount) ?? 0));
}

export type BtwSource = 'lines' | 'record' | 'unknown';

export type BtwPart = { rate: VatRateKey; base: number; vat: number };

export type BtwSplit = { source: BtwSource; parts: BtwPart[] };

/** Allowed difference between the line VAT and the record VAT: rounding per line, at least 5 cents. */
function lineTolerance(lineCount: number) {
  return Math.max(0.05, 0.01 * lineCount);
}

function splitFromLines(record: BtwRecordInput, recordVat: number | null): BtwPart[] | null {
  const items = rawLineItems(record.line_items).filter(
    (item) => item.net !== null || item.vat !== null || item.gross !== null,
  );
  if (!items.length) return null;

  const parts: BtwPart[] = [];
  for (const item of items) {
    const rate = normalizeVatRate(item.vat_rate);
    if (rate === UNKNOWN_RATE) return null;
    const pct = ratePercent(rate);
    let net = amountOf(item.net);
    let vat = amountOf(item.vat);
    const gross = amountOf(item.gross);

    if (net === null && gross !== null && vat !== null) net = gross - vat;
    if (net === null && gross !== null && pct !== null) net = gross / (1 + pct / 100);
    if (net === null && gross !== null && isZeroVatRate(rate)) net = gross;
    if (net === null) return null;

    if (vat === null && isZeroVatRate(rate)) vat = 0;
    if (vat === null && pct !== null) vat = (net * pct) / 100;
    if (vat === null && gross !== null) vat = gross - net;
    if (vat === null) return null;

    parts.push({ rate, base: net, vat });
  }

  const lineVat = parts.reduce((sum, part) => sum + part.vat, 0);
  if (recordVat !== null && Math.abs(lineVat - recordVat) > lineTolerance(parts.length)) return null;

  return parts;
}

/** Record-level VAT fits the rate: |base * rate - vat| within 2% of the VAT (at least 5 cents). */
function recordRateFits(rate: VatRateKey, base: number | null, vat: number | null) {
  if (base === null || vat === null) return true;
  const pct = ratePercent(rate);
  const expected = pct === null ? 0 : (base * pct) / 100;
  return Math.abs(expected - vat) <= Math.max(0.05, Math.abs(vat) * 0.02);
}

/** How one record's VAT is split over rates (see the module comment for the order). */
export function splitRecordVat(record: BtwRecordInput): BtwSplit {
  const recordVat = amountOf(record.vat_amount);
  const total = amountOf(record.total_amount);

  const lines = splitFromLines(record, recordVat);
  if (lines) return { source: 'lines', parts: lines };

  const vat = recordVat ?? 0;
  let base = recordNetAmount(record);
  const rate = normalizeVatRate(record.vat_rate);

  if (rate !== UNKNOWN_RATE && recordRateFits(rate, base, recordVat)) {
    const pct = ratePercent(rate);
    if (base === null && pct !== null && pct > 0 && recordVat !== null) base = (recordVat * 100) / pct;
    if (base === null && isZeroVatRate(rate) && total !== null) base = total;
    return { source: 'record', parts: [{ rate, base: base ?? 0, vat }] };
  }

  return { source: 'unknown', parts: [{ rate: UNKNOWN_RATE, base: base ?? total ?? 0, vat }] };
}

export type BtwRateRow = {
  rate: VatRateKey;
  label: string;
  /** Taxable amount (excl. VAT). */
  base: number;
  vat: number;
  /** Records with a part at this rate (a mixed-rate record counts once per rate). */
  count: number;
};

export type BtwCurrencySummary = {
  currency: string;
  rows: BtwRateRow[];
  totalBase: number;
  totalVat: number;
  /** The period VAT total this summary must match (the report's SUM(vat_amount)). */
  periodVat: number;
  /** periodVat - totalVat, rounded to cents (0 = reconciled). */
  difference: number;
  /** How many records were split by line items, by record rate, or left as unknown. */
  sources: Record<BtwSource, number>;
};

export type PeriodVatTotal = { currency: string | null; vat: unknown };

/**
 * BTW summary per currency. `periodVat` is the report's VAT total per currency (summary query);
 * without it the records' own vat_amount sum is used. Currencies that only appear in `periodVat`
 * still get a (row-less) summary so a difference is never hidden. EUR first, then alphabetical.
 */
export function summarizeBtw(records: BtwRecordInput[], periodVat?: PeriodVatTotal[]): BtwCurrencySummary[] {
  type Acc = {
    rates: Map<VatRateKey, { base: number; vat: number; count: number }>;
    ownVat: number;
    sources: Record<BtwSource, number>;
  };
  const byCurrency = new Map<string, Acc>();
  const accFor = (currency: string) => {
    let acc = byCurrency.get(currency);
    if (!acc) {
      acc = { rates: new Map(), ownVat: 0, sources: { lines: 0, record: 0, unknown: 0 } };
      byCurrency.set(currency, acc);
    }
    return acc;
  };

  for (const record of records) {
    const acc = accFor(reportCurrency(record.currency));
    acc.ownVat += amountOf(record.vat_amount) ?? 0;
    const split = splitRecordVat(record);
    acc.sources[split.source] += 1;
    const seen = new Set<VatRateKey>();
    for (const part of split.parts) {
      const row = acc.rates.get(part.rate) ?? { base: 0, vat: 0, count: 0 };
      row.base += part.base;
      row.vat += part.vat;
      if (!seen.has(part.rate)) {
        row.count += 1;
        seen.add(part.rate);
      }
      acc.rates.set(part.rate, row);
    }
  }

  const expected = new Map<string, number>();
  for (const row of periodVat ?? []) {
    const currency = reportCurrency(row.currency);
    expected.set(currency, (expected.get(currency) ?? 0) + (amountOf(row.vat) ?? 0));
    accFor(currency);
  }

  const result: BtwCurrencySummary[] = [];
  for (const [currency, acc] of byCurrency) {
    const rows = [...acc.rates.entries()]
      .sort(([a], [b]) => compareRateKeys(a, b))
      .map(([rate, row]) => ({
        rate,
        label: vatRateLabel(rate),
        base: round2(row.base),
        vat: round2(row.vat),
        count: row.count,
      }));
    const totalBase = round2(rows.reduce((sum, row) => sum + row.base, 0));
    const totalVat = round2(rows.reduce((sum, row) => sum + row.vat, 0));
    const target = round2(periodVat ? expected.get(currency) ?? 0 : acc.ownVat);
    result.push({
      currency,
      rows,
      totalBase,
      totalVat,
      periodVat: target,
      difference: round2(target - totalVat),
      sources: acc.sources,
    });
  }

  return result.sort((a, b) =>
    a.currency === 'EUR' ? -1 : b.currency === 'EUR' ? 1 : a.currency.localeCompare(b.currency),
  );
}
