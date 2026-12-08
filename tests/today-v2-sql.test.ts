// Today list v2, data side (lib/today.ts with a mocked database): the "What worked" stats query and its
// 30/90-day window, the one-customer queries (snapshot of a logged call, customer page), the e-mail of a task,
// and "Sent a message" on a database without migration 005.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ text: string; params: unknown[]; tx?: number }> = [];
let respond: (text: string, params: unknown[]) => unknown[] = () => [];
vi.mock('@/lib/db', () => ({
  query: async (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    return respond(text, params);
  },
  withTransaction: async <T,>(fn: (tx: (text: string, params?: unknown[]) => Promise<unknown[]>) => Promise<T>): Promise<T> =>
    fn(async (text: string, params: unknown[] = []) => {
      calls.push({ text, params, tx: 0 });
      return respond(text, params);
    }),
}));

import { getTodayTaskFor, getTodayTasks, isOutcomeCheckViolation, logContact, OUTCOME_CONSTRAINT } from '@/lib/today';
import { MESSAGED_MISSING_TEXT, TODAY_RULES } from '@/lib/today-logic';
import { addDays } from '@/lib/sales-logic';

const TODAY = '2026-12-08';
const EVIL = "x' OR 1=1; DROP TABLE customer_contacts; --";
const pgError = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(`pg ${code}`), { code, ...extra });

const isCustomersQuery = (text: string) => text.includes('top_family AS');
const isWorked = (text: string) => text.includes("'outcome' AS dim");
const isStats = (text: string) => text.includes('customers_ordered');
const isOrderDays = (text: string) => text.includes('COALESCE(ROUND(SUM(amount), 2), 0)::float8 AS amount');
const isProductDays = (text: string) => text.includes('AS needs_review') && text.includes('FROM pl');
const isCrm = (text: string) => text.includes('crm_inv AS');
const isContacts = (text: string) => text.includes('row_number() OVER (PARTITION BY current_key');
const isSalesCustomerLookup = (text: string) => text.includes('WHERE customer_key = $5');

function placeholders(text: string): number[] {
  return [...new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

/** A due customer: 5 orders 30 days apart, the last 50 days ago. */
const DUE_ROW = {
  customer_key: 'DEV9001',
  name: 'Salon Test',
  code: 'DEV9001',
  days: [170, 140, 110, 80, 50].map((ago) => addDays(TODAY, -ago)),
  invoices: 5,
  revenue: 1200,
  prev_revenue: 0,
  total_revenue: 1200,
  top_family: 'TEST COLOR',
  crm_key: 'DEV9001',
};

beforeEach(() => {
  calls.length = 0;
  respond = () => [];
});

describe('"What worked" stats', () => {
  it('one grouped query: by outcome, by reason of the snapshot, by person; snoozes left out; same order rule', async () => {
    await getTodayTasks(TODAY);
    const worked = calls.filter((c) => isWorked(c.text));
    expect(worked).toHaveLength(1);
    const text = worked[0].text.replace(/\s+/g, ' ');
    expect(text).toContain("outcome <> 'snoozed'");
    expect(text).toContain('FROM call_log');
    expect(text).toContain('LEFT JOIN LATERAL unnest(rated.reasons) AS r(kind) ON true');
    expect(text).toContain("GROUP BY COALESCE(r.kind, 'none')");
    expect(text).toContain("GROUP BY COALESCE(created_by, '')");
    expect(text).toContain('JOIN paid_days ON paid_days.customer_key = calls.customer_key');
    expect(text).toContain('paid_days.day >= calls.day AND paid_days.day <= calls.day + $7::int');
    expect(text).toContain('FROM sales_invoices_counted s');
    expect(placeholders(worked[0].text)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(worked[0].params.slice(4)).toEqual([TODAY, 30, TODAY_RULES.orderedWithinDays]);
  });

  it('only real orders count as "followed by an order": a return or credit note (negative day total) does not', async () => {
    await getTodayTasks(TODAY);
    for (const call of calls.filter((c) => isWorked(c.text) || isStats(c.text))) {
      const text = call.text.replace(/\s+/g, ' ');
      expect(text).toContain(
        'paid_days AS ( SELECT customer_key, invoice_date AS day, SUM(amount) AS amount FROM inv GROUP BY customer_key, invoice_date HAVING SUM(amount) > 0 )',
      );
      // the order side joins paid_days only, never the raw invoices
      expect(text).not.toMatch(/JOIN inv ON inv\.customer_key = (calls|called)\.customer_key/);
    }
    const stats = calls.find((c) => isStats(c.text))!.text.replace(/\s+/g, ' ');
    expect(stats).toContain('SELECT DISTINCT paid_days.customer_key, paid_days.day, paid_days.amount FROM paid_days JOIN called');
    expect(stats).toContain('paid_days.day >= called.day AND paid_days.day <= called.day + $7::int');
  });

  it('the rows become the three tables of stats.worked', async () => {
    respond = (text) =>
      isWorked(text)
        ? [
            { dim: 'outcome', key: 'messaged', calls: 3, ordered: 2 },
            { dim: 'reason', key: 'running_low', calls: 2, ordered: 1 },
            { dim: 'person', key: 'ann', calls: 3, ordered: 2 },
          ]
        : [];
    const data = await getTodayTasks(TODAY);
    expect(data.stats?.worked).toEqual({
      byOutcome: [{ key: 'messaged', calls: 3, ordered: 2 }],
      byReason: [{ key: 'running_low', calls: 2, ordered: 1 }],
      byPerson: [{ key: 'ann', calls: 3, ordered: 2 }],
    });
  });

  it('90 days with statsDays: 90 (both stats queries), 30 by default', async () => {
    const data = await getTodayTasks(TODAY, { statsDays: 90 });
    expect(data.stats?.days).toBe(90);
    for (const call of calls.filter((c) => isWorked(c.text) || isStats(c.text))) expect(call.params.slice(4)).toEqual([TODAY, 90, 14]);
    expect((await getTodayTasks(TODAY)).stats?.days).toBe(30);
  });

  it('no stats queries for the nav badge and the one-customer path; a missing call log leaves the stats out', async () => {
    await getTodayTasks(TODAY, { withStats: false });
    await getTodayTasks(TODAY, { onlyKey: 'DEV9001' });
    expect(calls.some((c) => isWorked(c.text) || isStats(c.text))).toBe(false);
    respond = (text) => {
      if (isWorked(text) || text.includes('customer_contacts')) throw pgError('42P01');
      return [];
    };
    expect(await getTodayTasks(TODAY)).toMatchObject({ contactsAvailable: false, stats: null });
    respond = (text) => {
      if (isWorked(text)) throw pgError('57014');
      return [];
    };
    await expect(getTodayTasks(TODAY)).rejects.toThrow('pg 57014');
  });
});

describe('one customer (onlyKey)', () => {
  it('every list query filters on the key, as a parameter, with constant text', async () => {
    await getTodayTasks(TODAY, { includeHidden: true, onlyKey: EVIL });
    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call.text).not.toContain('DROP TABLE');
      expect(call.params).toContain(EVIL);
      expect(placeholders(call.text)).toEqual(Array.from({ length: call.params.length }, (_, i) => i + 1));
    }
    const find = (test: (t: string) => boolean) => calls.find((c) => test(c.text))!;
    expect(find(isCustomersQuery).text).toContain('FROM inv WHERE inv.customer_key = $5 GROUP BY customer_key');
    expect(find(isCustomersQuery).text).toContain('FROM pl WHERE pl.customer_key = $5 GROUP BY customer_key, family');
    expect(find(isCustomersQuery).params[4]).toBe(EVIL);
    expect(find(isOrderDays).text).toContain('FROM inv WHERE inv.customer_key = $5');
    expect(find(isProductDays).text).toContain('FROM pl WHERE pl.customer_key = $5');
    expect(find(isCrm).text).toContain('WHERE customer_key IS NOT NULL AND customer_key = $6');
    expect(find(isCrm).params.slice(4)).toEqual([3, EVIL]);
    expect(find(isContacts).text).toContain('WHERE c.rn <= $5 AND c.current_key = $6');
    expect(find(isContacts).params.slice(4)).toEqual([TODAY_RULES.contactsPerCustomer, EVIL]);
  });

  it('the full list has no key filter', async () => {
    await getTodayTasks(TODAY, { withStats: false });
    for (const call of calls) {
      expect(call.text).not.toMatch(/(inv|pl)\.customer_key = \$5/);
      expect(call.text).not.toContain('AND customer_key = $6');
      expect(call.text).not.toContain('c.current_key = $6');
    }
  });

  it('the snapshot of a logged call reads only that customer, before the transaction', async () => {
    respond = (text) => {
      if (isSalesCustomerLookup(text)) return [{ customer_key: 'DEV9001', customer_name: 'Salon Test', last_order: '2026-10-19' }];
      if (isCustomersQuery(text)) return [DUE_ROW];
      if (text.includes('INSERT INTO customer_contacts')) return [{ id: 5 }];
      return [];
    };
    await logContact({ customerKey: 'DEV9001', outcome: 'messaged', note: null, snoozeUntil: null, createdBy: 'ann', today: TODAY });
    const snapshot = calls.filter((c) => c.tx === undefined && !isSalesCustomerLookup(c.text));
    expect(snapshot).toHaveLength(5);
    for (const call of snapshot) expect(call.params).toContain('DEV9001');
    const insert = calls.find((c) => c.text.includes('INSERT INTO customer_contacts'))!;
    expect(insert.params.slice(2, 6)).toEqual(['messaged', null, '2026-12-12', ['reorder']]);
  });

  it('getTodayTaskFor: the task of one salon on the list, or a hidden one, or null', async () => {
    respond = (text) => {
      if (isCustomersQuery(text)) return [DUE_ROW];
      if (isCrm(text)) return [{ customer_key: 'DEV9001', overdue_amount: 0, overdue_invoices: 0, reminders: 0, needs_call: false, phone: null, email: 'info@salon-test.example' }];
      return [];
    };
    const found = await getTodayTaskFor(' DEV9001 ', TODAY);
    expect(found).toMatchObject({ hidden: false, contactsAvailable: true, task: { key: 'DEV9001', email: 'info@salon-test.example' } });
    expect(calls.find((c) => isCustomersQuery(c.text))!.params[4]).toBe('DEV9001');

    respond = (text) => {
      if (isCustomersQuery(text)) return [DUE_ROW];
      if (isContacts(text)) {
        return [{ id: 1, customer_key: 'DEV9001', customer_name: 'Salon Test', outcome: 'messaged', note: null, hide_until: '2026-12-12', day: TODAY, created_at: `${TODAY}T09:00:00Z`, created_by: 'ann', reasons: [], value_at_risk: null }];
      }
      return [];
    };
    expect(await getTodayTaskFor('DEV9001', TODAY)).toMatchObject({ hidden: true, task: { hideUntil: '2026-12-12' } });

    respond = () => [];
    expect(await getTodayTaskFor('DEV9001', TODAY)).toBeNull();
    calls.length = 0;
    expect(await getTodayTaskFor('  ', TODAY)).toBeNull();
    expect(await getTodayTaskFor('x'.repeat(301), TODAY)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('e-mail of a task', () => {
  it('the latest non-empty customer_email of the matched CRM invoices', async () => {
    await getTodayTasks(TODAY, { withStats: false });
    const crm = calls.find((c) => isCrm(c.text))!.text.replace(/\s+/g, ' ');
    expect(crm).toContain(`NULLIF(btrim(i.customer_email), '') AS email`);
    expect(crm).toContain('(array_agg(email ORDER BY sort_at DESC NULLS LAST, invoice_number DESC) FILTER (WHERE email IS NOT NULL))[1] AS email');
    respond = (text) => {
      if (isCustomersQuery(text)) return [DUE_ROW];
      if (isCrm(text)) return [{ customer_key: 'DEV9001', overdue_amount: 0, overdue_invoices: 0, reminders: 0, needs_call: false, phone: null, email: 'info@salon-test.example' }];
      return [];
    };
    expect((await getTodayTasks(TODAY)).tasks[0].email).toBe('info@salon-test.example');
    respond = (text) => (isCustomersQuery(text) ? [DUE_ROW] : []);
    expect((await getTodayTasks(TODAY)).tasks[0].email).toBeNull();
  });
});

describe('"Sent a message" without migration 005', () => {
  const base = { customerKey: 'DEV9001', note: null, snoozeUntil: null, createdBy: 'ann', today: TODAY } as const;
  function failInsertWith(error: Error) {
    respond = (text) => {
      if (isSalesCustomerLookup(text)) return [{ customer_key: 'DEV9001', customer_name: 'Salon Test', last_order: '2026-10-19' }];
      if (text.includes('INSERT INTO customer_contacts')) throw error;
      return [];
    };
  }
  const outcomeCheck = () => pgError('23514', { constraint: OUTCOME_CONSTRAINT, message: `new row for relation "customer_contacts" violates check constraint "${OUTCOME_CONSTRAINT}"` });

  it('the outcome CHECK refusing "messaged" gives the clear message', async () => {
    failInsertWith(outcomeCheck());
    await expect(logContact({ ...base, outcome: 'messaged' })).rejects.toThrow(MESSAGED_MISSING_TEXT);
    // the message names the constraint even when the driver gives no constraint field
    failInsertWith(Object.assign(new Error(`violates check constraint "${OUTCOME_CONSTRAINT}"`), { code: '23514' }));
    await expect(logContact({ ...base, outcome: 'messaged' })).rejects.toThrow(MESSAGED_MISSING_TEXT);
  });

  it('every other error stays what it is', async () => {
    // another outcome hitting the same check is a real bug, not a missing migration
    failInsertWith(outcomeCheck());
    await expect(logContact({ ...base, outcome: 'called' })).rejects.toThrow(`violates check constraint "${OUTCOME_CONSTRAINT}"`);
    await expect(logContact({ ...base, outcome: 'called' })).rejects.not.toThrow(MESSAGED_MISSING_TEXT);
    // the note length check
    failInsertWith(pgError('23514', { constraint: 'customer_contacts_note_check' }));
    await expect(logContact({ ...base, outcome: 'messaged' })).rejects.toThrow('pg 23514');
    failInsertWith(pgError('23505'));
    await expect(logContact({ ...base, outcome: 'messaged' })).rejects.toThrow('pg 23505');
  });

  it('isOutcomeCheckViolation', () => {
    expect(OUTCOME_CONSTRAINT).toBe('customer_contacts_outcome_check');
    expect(isOutcomeCheckViolation(outcomeCheck())).toBe(true);
    expect(isOutcomeCheckViolation(pgError('23514', { constraint: 'customer_contacts_note_check', message: OUTCOME_CONSTRAINT }))).toBe(false);
    expect(isOutcomeCheckViolation(pgError('23514'))).toBe(false);
    expect(isOutcomeCheckViolation(pgError('23502', { constraint: OUTCOME_CONSTRAINT }))).toBe(false);
    expect(isOutcomeCheckViolation(null)).toBe(false);
    expect(isOutcomeCheckViolation('23514')).toBe(false);
  });
});
