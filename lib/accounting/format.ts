// Display helpers shared by the Goods and Expenses pages. Pure module (no DB, no Next imports).
// Money and calendar dates use the shared lib/format helpers (money(value, currency), dateOnly);
// there are no local copies here any more.

import { dateOnly, moneyByCurrency, normalizeCurrency } from '../format';

export type LineItem = {
  item_order: number | string;
  description: string;
  quantity: string;
  unit_price: string;
  vat_rate: string;
  net_amount: string;
  vat_amount: string;
  gross_amount: string;
};

function textOnlyItem(order: number, description: string): LineItem {
  return {
    item_order: order,
    description,
    quantity: '',
    unit_price: '',
    vat_rate: '',
    net_amount: '',
    vat_amount: '',
    gross_amount: '',
  };
}

/**
 * Normalises the `line_items` column (jsonb, JSON text, an object with `items` /
 * `line_items`, or a single object) into display rows. Unparseable text becomes one row.
 */
export function parseLineItems(value: unknown): LineItem[] {
  if (value == null) {
    return [];
  }

  let data: unknown = value;

  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return [textOnlyItem(1, String(value))];
    }
  }

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    data = (obj.items as unknown) || (obj.line_items as unknown) || [obj];
  }

  if (!Array.isArray(data)) {
    return [];
  }

  return data.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      return textOnlyItem(idx + 1, String(item));
    }

    const it = item as Record<string, unknown>;

    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = it[k];
        if (v !== undefined && v !== null && v !== '') {
          return String(v);
        }
      }
      return '';
    };

    return {
      item_order: (it.item_order as number) || (it.order as number) || idx + 1,
      description: pick('item_description', 'description', 'name'),
      quantity: pick('quantity', 'qty'),
      unit_price: pick('unit_price', 'price'),
      vat_rate: pick('line_vat_rate', 'vat_rate'),
      net_amount: pick('line_subtotal_excl_vat', 'net_amount', 'subtotal_excl_vat'),
      vat_amount: pick('line_vat_amount', 'vat_amount'),
      gross_amount: pick('line_total', 'gross_amount', 'total'),
    };
  });
}

/**
 * Detail-page cell text: '—' when empty, Date values as a calendar day (lib/format dateOnly, which
 * reads node-pg's local-midnight DATE by its local parts, so no day shift east of UTC), else String(v).
 */
export function displayValue(record: Record<string, unknown>, key: string) {
  const v = record[key];

  if (v === null || v === undefined || v === '') {
    return '—';
  }

  if (v instanceof Date) {
    return dateOnly(v);
  }

  return String(v);
}

/**
 * Bar width (0-100) of each row relative to the largest value OF THE SAME CURRENCY, so a bar never
 * compares amounts in different currencies. Negative and invalid values give 0.
 */
export function barWidthsByCurrency(rows: ReadonlyArray<{ currency: string | null | undefined; total: unknown }>): number[] {
  const value = (total: unknown) => {
    const n = Number(total);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const max = new Map<string, number>();
  for (const row of rows) {
    const code = normalizeCurrency(row.currency);
    max.set(code, Math.max(max.get(code) ?? 0, value(row.total)));
  }
  return rows.map((row) => {
    const top = max.get(normalizeCurrency(row.currency)) ?? 0;
    return top > 0 ? Math.round((value(row.total) / top) * 1000) / 10 : 0;
  });
}

export type ListTotalsRow = {
  currency: string;
  bookable_count: number | string;
  bookable_total: string | number;
  other_count: number | string;
  other_total: string | number;
  voided_count: number | string;
  voided_total: string | number;
};

/**
 * The totals line above a Goods / Expenses list, per currency (never mixed). Bookable records are
 * the total; with include=all duplicates / manual review are added. Voided records (listed only
 * when "Show voided" is on) are never added to a total: they get a separate note.
 */
export function listTotalsText(rows: ReadonlyArray<ListTotalsRow>, matched: number, include: 'bookable' | 'all'): string {
  const count = (key: 'bookable_count' | 'other_count' | 'voided_count') => rows.reduce((n, row) => n + (Number(row[key]) || 0), 0);
  const amounts = (...keys: Array<'bookable_total' | 'other_total' | 'voided_total'>) =>
    moneyByCurrency(rows.flatMap((row) => keys.map((key) => ({ currency: row.currency, amount: row[key] }))));

  const bookableCount = count('bookable_count');
  const otherCount = count('other_count');
  const voidedCount = count('voided_count');

  const parts = [`${matched} record(s) match.`];
  if (include === 'all') {
    parts.push(`Total incl. duplicates / manual review (${bookableCount + otherCount}): ${amounts('bookable_total', 'other_total')}.`);
    if (otherCount > 0) parts.push(`Of these, ${otherCount} are duplicates / manual review (${amounts('other_total')}).`);
  } else {
    parts.push(`Bookable total (${bookableCount}): ${amounts('bookable_total')}.`);
    if (otherCount > 0) parts.push(`Not counted: ${otherCount} duplicate / manual review record(s) (${amounts('other_total')}).`);
  }
  if (voidedCount > 0) parts.push(`Voided, never counted: ${voidedCount} record(s) (${amounts('voided_total')}).`);
  return parts.join(' ');
}
