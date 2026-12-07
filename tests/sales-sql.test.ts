import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ text: string; params: unknown[] }> = [];
/** Rows the mocked query returns (none unless a test sets it). */
let respond: (text: string) => unknown[] = () => [];
vi.mock('@/lib/db', () => ({
  query: async (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    return respond(text);
  },
}));

import {
  getSalesCustomerProducts,
  getSalesCustomers,
  getSalesFamilies,
  getSalesFamily,
  getSalesOverview,
  getSalesProducts,
  NEEDS_REVIEW_SHOWN,
} from '@/lib/sales';

const TODAY = '2026-12-07';
const EVIL = "x' OR 1=1; DROP TABLE products; --";

function placeholders(text: string): number[] {
  return [...new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

async function runAll() {
  await getSalesOverview('12m', TODAY);
  await getSalesOverview('all', TODAY);
  await getSalesCustomers('3m', TODAY);
  await getSalesCustomerProducts(EVIL, TODAY);
  await getSalesFamilies('6m', TODAY);
  await getSalesProducts('6m', TODAY);
  await getSalesFamily(EVIL, '12m', TODAY);
}

describe('sales SQL', () => {
  beforeEach(() => {
    calls.length = 0;
    respond = () => [];
  });

  it('never puts request input into the SQL text', async () => {
    await runAll();
    expect(calls.length).toBeGreaterThan(10);
    for (const call of calls) {
      expect(call.text).not.toContain('DROP TABLE');
      expect(call.text).not.toContain(TODAY);
    }
    expect(calls.some((c) => c.params.includes(EVIL))).toBe(true);
  });

  it('every placeholder has a parameter and every parameter is used', async () => {
    await runAll();
    for (const call of calls) {
      const used = placeholders(call.text);
      expect(used).toEqual(Array.from({ length: call.params.length }, (_, i) => i + 1));
    }
  });

  it('reads invoices only through sales_invoices_counted and leaves shipping out of product numbers', async () => {
    await runAll();
    for (const call of calls) {
      expect(call.text).toContain('FROM sales_invoices_counted s');
      expect(call.text).not.toMatch(/FROM sales_invoices(?!_counted)\b/);
      expect(call.text).toContain('WHERE l.is_product');
    }
  });

  it('passes the period as dates: rolling 12 months and the 12 months before', async () => {
    await getSalesCustomers('12m', TODAY);
    expect(calls[0].params).toEqual(['2025-12-08', '2026-12-08', '2024-12-08', '2025-12-08']);
    calls.length = 0;
    await getSalesCustomers('all', TODAY);
    expect(calls[0].params).toEqual([null, '2026-12-08', null, null]);
  });

  it('rejects empty or oversized keys and families without a query', async () => {
    expect(await getSalesCustomerProducts('   ', TODAY)).toBeNull();
    expect(await getSalesCustomerProducts('x'.repeat(301), TODAY)).toBeNull();
    expect(await getSalesFamily('', '12m', TODAY)).toBeNull();
    expect(await getSalesFamily('x'.repeat(201), '12m', TODAY)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('returns empty results on an empty database', async () => {
    const overview = await getSalesOverview('12m', TODAY);
    expect(overview.revenue).toBe(0);
    expect(overview.trend).toBeNull();
    expect(overview.months).toHaveLength(12);
    expect(overview.statusCounts).toEqual({ active: 0, due: 0, lapsed: 0, lost: 0 });
    expect(await getSalesFamily('MOOD COLOR CREAM', '12m', TODAY)).toBeNull();
    expect(await getSalesCustomerProducts('DEV1001', TODAY)).toBeNull();
  });

  it('trims family names and never leaves them empty, so they match the family page ?name=', async () => {
    await runAll();
    const lineFamily = "COALESCE(NULLIF(btrim(p.family), ''), NULLIF(btrim(p.name), ''), btrim(l.raw_name)) AS family";
    for (const call of calls) expect(call.text).toContain(lineFamily);
    for (const call of calls) expect(call.text).not.toContain('COALESCE(p.family');
    const review = calls.find((c) => c.text.includes('WHERE p.needs_review'));
    expect(review?.text).toContain("COALESCE(NULLIF(btrim(p.family), ''), btrim(p.name)) AS family");
  });

  it('lists a few products to check on the overview and counts the rest', async () => {
    respond = (text) =>
      text.includes('WHERE p.needs_review')
        ? Array.from({ length: NEEDS_REVIEW_SHOWN }, (_, i) => ({
            product_id: i + 1,
            name: `NEW NAME ${i}`,
            family: `NEW NAME ${i}`,
            lines: 1,
            revenue: 10,
            last_sold: '2026-12-01',
            total: 230,
          }))
        : [];
    const overview = await getSalesOverview('12m', TODAY);
    const review = calls.find((c) => c.text.includes('WHERE p.needs_review'));
    expect(review?.text).toContain(`LIMIT ${NEEDS_REVIEW_SHOWN}`);
    expect(review?.text).toContain('COUNT(*) OVER ()');
    expect(overview.needsReview).toHaveLength(NEEDS_REVIEW_SHOWN);
    expect(overview.needsReviewCount).toBe(230);
    respond = () => [];
    expect((await getSalesOverview('12m', TODAY)).needsReviewCount).toBe(0);
  });
});
