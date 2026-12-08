import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ text: string; params: unknown[]; tx?: number }> = [];
/** Rows the mocked query returns, or an error it throws (none and no error unless a test sets it). */
let respond: (text: string, params: unknown[]) => unknown[] = () => [];
/** Transactions: each records whether it committed or rolled back. */
const transactions: Array<'open' | 'commit' | 'rollback'> = [];
vi.mock('@/lib/db', () => ({
  query: async (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    return respond(text, params);
  },
  withTransaction: async <T,>(fn: (tx: (text: string, params?: unknown[]) => Promise<unknown[]>) => Promise<T>): Promise<T> => {
    const id = transactions.push('open') - 1;
    try {
      const result = await fn(async (text: string, params: unknown[] = []) => {
        calls.push({ text, params, tx: id });
        return respond(text, params);
      });
      transactions[id] = 'commit';
      return result;
    } catch (error) {
      transactions[id] = 'rollback';
      throw error;
    }
  },
}));

import { CUSTOMER_CONTACTS_SHOWN, countTodayTasks, getCustomerContacts, getTodayTasks, logContact, pickSalesCustomer, undoContact } from '@/lib/today';
import { CONTACTS_MISSING_TEXT, TODAY_RULES } from '@/lib/today-logic';
import { addDays } from '@/lib/sales-logic';

const TODAY = '2026-12-07';
const EVIL = "x' OR 1=1; DROP TABLE customer_contacts; --";

function placeholders(text: string): number[] {
  return [...new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

const pgError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });

/** The query of getSalesCustomers (lib/sales.ts). */
const isCustomersQuery = (text: string) => text.includes('top_family AS');
const isSalesCustomerLookup = (text: string) => text.includes('WHERE customer_key = $5');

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

async function runAll() {
  respond = (text) => {
    if (isSalesCustomerLookup(text)) return [{ customer_key: 'DEV9001', customer_name: 'Salon Test' }];
    if (text.includes('INSERT INTO customer_contacts')) return [{ id: 7 }];
    return [];
  };
  await getTodayTasks(TODAY, { includeHidden: true });
  await getCustomerContacts(EVIL, TODAY);
  await logContact({ customerKey: EVIL, outcome: 'snoozed', note: EVIL, snoozeUntil: '2026-12-20', createdBy: EVIL, today: TODAY });
  await undoContact(5, EVIL);
}

describe('today SQL', () => {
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
      expect(call.text).not.toContain('2026-12-20');
    }
    expect(calls.some((c) => c.params.includes(EVIL))).toBe(true);
  });

  it('every placeholder has a parameter and every parameter is used', async () => {
    await runAll();
    for (const call of calls) {
      const used = placeholders(call.text);
      expect(used, call.text).toEqual(Array.from({ length: call.params.length }, (_, i) => i + 1));
    }
  });

  it('reads sales only through sales_invoices_counted', async () => {
    await runAll();
    for (const call of calls) expect(call.text).not.toMatch(/FROM sales_invoices(?!_counted)\b/);
    const salesQueries = calls.filter((c) => c.text.includes('range_params'));
    expect(salesQueries.length).toBeGreaterThan(5);
    for (const call of salesQueries) expect(call.text).toContain('FROM sales_invoices_counted s');
  });

  it('returns an empty list on an empty database', async () => {
    const data = await getTodayTasks(TODAY);
    expect(data).toMatchObject({ today: TODAY, salesAvailable: true, contactsAvailable: true, tasks: [], hidden: [], hiddenCount: 0, totalScore: 0 });
    // v2 added `worked` (the "What worked" table): empty on an empty database
    expect(data.stats).toEqual({
      days: 30,
      withinDays: 14,
      calls: 0,
      snoozes: 0,
      customersCalled: 0,
      customersOrdered: 0,
      revenue: 0,
      worked: { byOutcome: [], byReason: [], byPerson: [] },
    });
  });

  it('stats count calls without snoozes, and snoozes on their own', async () => {
    await getTodayTasks(TODAY);
    const stats = calls.find((c) => c.text.includes('customers_ordered'))!;
    expect(stats.text).toContain(`COUNT(*) FROM recent WHERE outcome <> 'snoozed')::int AS calls`);
    expect(stats.text).toContain(`COUNT(*) FROM recent WHERE outcome = 'snoozed')::int AS snoozes`);
    respond = (text) => (text.includes('customers_ordered') ? [{ calls: 2, snoozes: 20, customers_called: 2, customers_ordered: 1, revenue: 300 }] : []);
    expect((await getTodayTasks(TODAY)).stats).toMatchObject({ calls: 2, snoozes: 20, customersCalled: 2 });
  });

  it('matches a CRM invoice by name only when that cannot cross a customer code', async () => {
    await getTodayTasks(TODAY);
    const crm = calls.find((c) => c.text.includes('crm_inv AS'))!.text.replace(/\s+/g, ' ');
    // the code first
    expect(crm).toContain(`LEFT JOIN code_keys ck ON ck.code = NULLIF(btrim(i.customer_code), '')`);
    // the name only for exactly one sales customer of that name (no MIN() pick between several) ...
    expect(crm).toMatch(/name_keys AS \( SELECT .* GROUP BY n\.norm_name HAVING COUNT\(\*\) = 1 \)/);
    // ... and, when the CRM invoice has its own code, only for a sales customer without a code
    expect(crm).toContain(
      `COALESCE( ck.customer_key, CASE WHEN NULLIF(btrim(i.customer_code), '') IS NULL OR NOT nk.has_code THEN nk.customer_key END ) AS customer_key`,
    );
    // joins, not correlated subqueries per invoice (their cost estimate pushed the query into Postgres JIT)
    expect(crm).not.toMatch(/\(SELECT MIN\(k\.customer_key\) FROM keys k WHERE/);
    // other currencies are counted, never added to the EUR amount
    expect(crm).toContain(`FILTER (WHERE is_overdue AND currency_group = 'EUR')`);
    expect(crm).toContain(`AS overdue_other_invoices`);
  });

  it('reads contacts through their current sales key (a key that changed still finds its calls)', async () => {
    await getTodayTasks(TODAY);
    const contacts = calls.find((c) => c.text.includes('PARTITION BY current_key'))!;
    const text = contacts.text.replace(/\s+/g, ' ');
    expect(text).toContain('COALESCE(k.customer_key, by_key.customer_key, by_name.customer_key, c.customer_key) AS current_key');
    expect(text).toContain('LEFT JOIN unique_names by_key ON k.customer_key IS NULL AND by_key.norm_name = c.customer_key');
    expect(text).toContain('by_name.norm_name = lower(btrim(regexp_replace(COALESCE(c.customer_name');
    expect(text).toMatch(/unique_names AS \( SELECT .* GROUP BY norm_name HAVING COUNT\(\*\) = 1 \)/);
    // the stats use the same resolution
    expect(calls.find((c) => c.text.includes('customers_ordered'))!.text).toContain('FROM call_log');
  });

  it('the nav badge count skips the stats query', async () => {
    respond = (text) => (isCustomersQuery(text) ? [DUE_ROW] : []);
    expect(await countTodayTasks(TODAY)).toBe(1);
    expect(calls.some((c) => c.text.includes('customers_ordered'))).toBe(false);
  });

  it('passes the stats windows and the reminder limit as parameters', async () => {
    await getTodayTasks(TODAY);
    const stats = calls.find((c) => c.text.includes('customers_ordered'))!;
    expect(stats.params.slice(4)).toEqual([TODAY, TODAY_RULES.statsDays, TODAY_RULES.orderedWithinDays]);
    const crm = calls.find((c) => c.text.includes('crm_inv AS'))!;
    expect(crm.params[4]).toBe(3);
    const contacts = calls.find((c) => c.text.includes('row_number() OVER (PARTITION BY current_key'))!;
    expect(contacts.params.slice(4)).toEqual([TODAY_RULES.contactsPerCustomer]);
  });

  it('builds tasks from the rows and keeps the call log optional', async () => {
    respond = (text) => {
      if (isCustomersQuery(text)) return [DUE_ROW];
      if (text.includes('crm_inv AS')) {
        return [{ customer_key: 'DEV9001', overdue_amount: 400, overdue_invoices: 1, reminders: 3, needs_call: true, phone: '+31 6 0000 0000' }];
      }
      if (text.includes('customer_contacts')) throw pgError('42P01');
      return [];
    };
    const data = await getTodayTasks(TODAY);
    expect(data.contactsAvailable).toBe(false);
    expect(data.stats).toBeNull();
    expect(data.tasks).toHaveLength(1);
    expect(data.tasks[0]).toMatchObject({ key: 'DEV9001', name: 'Salon Test', phone: '+31 6 0000 0000', status: 'due', href: '/customers/DEV9001' });
    expect(data.tasks[0].reasons.map((r) => r.kind)).toEqual(['reorder', 'unpaid']);
    expect(data.totalScore).toBe(data.tasks[0].score);
  });

  it('shows the sales empty state when the sales tables are missing', async () => {
    respond = (text) => {
      if (text.includes('sales_invoices_counted')) throw pgError('42P01');
      return [];
    };
    const data = await getTodayTasks(TODAY);
    expect(data).toMatchObject({ salesAvailable: false, tasks: [], stats: null });
  });

  it('throws other database errors', async () => {
    respond = (text) => {
      if (text.includes('crm_inv AS')) throw pgError('57014');
      return [];
    };
    await expect(getTodayTasks(TODAY)).rejects.toThrow('pg 57014');
    respond = (text) => {
      if (text.includes('row_number() OVER')) throw pgError('42501');
      return [];
    };
    await expect(getTodayTasks(TODAY)).rejects.toThrow('pg 42501');
  });

  it('lists the call log of one customer by sales or CRM key', async () => {
    respond = (text) => {
      if (text.includes('LIMIT $7')) {
        return [
          {
            id: '12',
            customer_key: 'DEV9001',
            customer_name: 'Salon Test',
            outcome: 'no_answer',
            note: null,
            hide_until: '2026-12-09',
            day: TODAY,
            created_at: new Date('2026-12-07T09:30:00Z'),
            created_by: 'tester',
            reasons: ['reorder'],
            value_at_risk: 200,
          },
          { id: 13, customer_key: 'DEV9001', outcome: 'gone', hide_until: TODAY, day: TODAY, created_at: TODAY },
        ];
      }
      if (text.includes('IN (SELECT customer_key FROM wanted)')) return [{ customer_key: 'DEV9001', customer_name: ' Salon Test ' }];
      return [];
    };
    const result = await getCustomerContacts('info@salon-test.example', TODAY);
    expect(result).toEqual({
      contactsAvailable: true,
      customerKey: 'DEV9001',
      customerName: 'Salon Test',
      matches: [{ key: 'DEV9001', name: 'Salon Test', code: null }],
      contacts: [
        {
          id: 12,
          customerKey: 'DEV9001',
          customerName: 'Salon Test',
          outcome: 'no_answer',
          note: null,
          hideUntil: '2026-12-09',
          day: TODAY,
          createdAt: '2026-12-07T09:30:00.000Z',
          createdBy: 'tester',
          reasons: ['reorder'],
          valueAtRisk: 200,
          lastOrderAtLog: null,
        },
      ],
    });
    const list = calls.find((c) => c.text.includes('LIMIT $7'))!;
    expect(list.params.slice(4)).toEqual(['info@salon-test.example', 'info@salon-test.example', CUSTOMER_CONTACTS_SHOWN]);
  });

  it('customer page with several sales customers: picks the clear one, else none (the page asks)', async () => {
    const row = (key: string, extra: Partial<{ direct: boolean; by_code: boolean }> = {}) => ({ customer_key: key, direct: false, by_code: false, ...extra });
    expect(pickSalesCustomer([])).toBeNull();
    expect(pickSalesCustomer([row('C1')])?.customer_key).toBe('C1');
    expect(pickSalesCustomer([row('C2'), row('C1', { direct: true })])?.customer_key).toBe('C1');
    expect(pickSalesCustomer([row('C2'), row('C1', { by_code: true })])?.customer_key).toBe('C1');
    // two salons with the same name, the CRM customer has no code: ambiguous
    expect(pickSalesCustomer([row('C2'), row('C1')])).toBeNull();
    expect(pickSalesCustomer([row('C2', { by_code: true }), row('C1', { by_code: true })])).toBeNull();

    respond = (text) => {
      if (text.includes('AS by_code')) {
        return [
          { customer_key: 'C2', customer_name: 'Salon Same', code: 'C2', direct: false, by_code: false },
          { customer_key: 'C1', customer_name: 'Salon Same', code: 'C1', direct: false, by_code: false },
        ];
      }
      return [];
    };
    const result = await getCustomerContacts('Salon Same', TODAY);
    expect(result.customerKey).toBeNull();
    expect(result.matches.map((m) => m.key)).toEqual(['C2', 'C1']);
  });

  it('customer call log: no query for a bad key, no error for missing tables', async () => {
    const none = { contactsAvailable: false, customerKey: null, customerName: null, matches: [], contacts: [] };
    expect(await getCustomerContacts('  ', TODAY)).toEqual(none);
    expect(await getCustomerContacts('x'.repeat(301), TODAY)).toEqual(none);
    expect(calls).toHaveLength(0);
    respond = (text) => {
      if (text.includes('FROM customer_contacts')) throw pgError('42P01');
      return [{ customer_key: 'DEV9001', customer_name: 'Salon Test' }];
    };
    expect(await getCustomerContacts('DEV9001', TODAY)).toEqual({
      contactsAvailable: false,
      customerKey: 'DEV9001',
      customerName: 'Salon Test',
      matches: [{ key: 'DEV9001', name: 'Salon Test', code: null }],
      contacts: [],
    });
    respond = () => {
      throw pgError('42P01');
    };
    expect(await getCustomerContacts('DEV9001', TODAY)).toEqual(none);
  });
});

describe('logContact', () => {
  beforeEach(() => {
    calls.length = 0;
    transactions.length = 0;
  });

  function respondWith(previous: string[], customers: unknown[] = [DUE_ROW]) {
    respond = (text) => {
      if (isSalesCustomerLookup(text)) return [{ customer_key: 'DEV9001', customer_name: 'Salon Test ', last_order: '2026-10-18' }];
      if (text.includes('SELECT outcome FROM call_log')) return previous.map((outcome) => ({ outcome }));
      if (isCustomersQuery(text)) return customers;
      if (text.includes('INSERT INTO customer_contacts')) return [{ id: '41' }];
      return [];
    };
  }

  const base = { customerKey: 'DEV9001', note: 'Call after 10', snoozeUntil: null, createdBy: 'tester', today: TODAY } as const;

  it('stores the hide day, the task reasons and its score', async () => {
    respondWith([]);
    const logged = await logContact({ ...base, outcome: 'called' });
    expect(logged).toEqual({ id: 41, customerKey: 'DEV9001', customerName: 'Salon Test', outcome: 'called', hideUntil: '2026-12-14' });
    const insert = calls.find((c) => c.text.includes('INSERT INTO customer_contacts'))!;
    expect(insert.params.slice(0, 6)).toEqual(['DEV9001', 'Salon Test', 'called', 'Call after 10', '2026-12-14', ['reorder']]);
    expect(insert.params[6]).toBeGreaterThan(0);
    expect(insert.params[7]).toBe('tester');
    // the last order day at log time, for the "will order" rule
    expect(insert.params[8]).toBe('2026-10-18');
  });

  it('reads the "no answer" streak and inserts in one transaction, under a lock on the customer', async () => {
    respondWith(['no_answer', 'no_answer']);
    await logContact({ ...base, outcome: 'no_answer' });
    expect(transactions).toEqual(['commit']);
    const inTx = calls.filter((c) => c.tx === 0).map((c) => c.text);
    expect(inTx[0]).toContain('pg_advisory_xact_lock(hashtext($1))');
    expect(calls.find((c) => c.text.includes('pg_advisory_xact_lock'))!.params).toEqual(['customer_contacts:DEV9001']);
    expect(inTx[1]).toContain('SELECT outcome FROM call_log');
    expect(inTx[1]).toContain('WHERE current_key = $5');
    expect(inTx[2]).toContain('INSERT INTO customer_contacts');
    // the slow snapshot runs before the transaction, not while holding the lock
    expect(calls.filter((c) => c.tx === undefined && isCustomersQuery(c.text))).toHaveLength(1);
  });

  it('a failing snapshot does not stop the call from being saved', async () => {
    respondWith([]);
    const ok = respond;
    respond = (text, params) => {
      if (text.includes('crm_inv AS')) throw pgError('57014'); // statement timeout in the snapshot
      return ok(text, params);
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logged = await logContact({ ...base, outcome: 'called' });
    expect(logged.id).toBe(41);
    const insert = calls.find((c) => c.text.includes('INSERT INTO customer_contacts'))!;
    expect(insert.params.slice(5, 7)).toEqual([[], null]);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it('no task: no reasons and no value', async () => {
    respondWith([], []);
    await logContact({ ...base, outcome: 'ordered' });
    const insert = calls.find((c) => c.text.includes('INSERT INTO customer_contacts'))!;
    expect(insert.params.slice(4, 7)).toEqual(['2026-12-17', [], null]);
  });

  it('the third "no answer" in a row hides for 7 days', async () => {
    respondWith(['no_answer', 'no_answer', 'called']);
    expect((await logContact({ ...base, outcome: 'no_answer' })).hideUntil).toBe('2026-12-14');
    respondWith(['no_answer', 'called', 'no_answer']);
    expect((await logContact({ ...base, outcome: 'no_answer' })).hideUntil).toBe('2026-12-09');
  });

  it('refuses an unknown customer, a bad snooze, a long note and a missing table', async () => {
    respond = () => [];
    await expect(logContact({ ...base, outcome: 'called' })).rejects.toThrow('no sales invoices');
    await expect(logContact({ ...base, outcome: 'snoozed', snoozeUntil: '2027-06-01' })).rejects.toThrow(/90 days/);
    await expect(logContact({ ...base, outcome: 'called', note: 'x'.repeat(501) })).rejects.toThrow(/500 characters/);
    await expect(logContact({ ...base, outcome: 'maybe' as never })).rejects.toThrow(/Pick what happened/);
    respond = (text) => {
      if (isSalesCustomerLookup(text)) return [{ customer_key: 'DEV9001', customer_name: null }];
      if (text.includes('customer_contacts')) throw pgError('42P01');
      return [];
    };
    await expect(logContact({ ...base, outcome: 'called' })).rejects.toThrow(CONTACTS_MISSING_TEXT);
    respond = () => {
      throw pgError('42P01');
    };
    await expect(logContact({ ...base, outcome: 'called' })).rejects.toThrow('There is no sales data yet.');
    expect(calls.some((c) => c.text.includes('INSERT INTO'))).toBe(false);
  });
});

describe('undoContact', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('deletes only the same user\'s contact within 15 minutes', async () => {
    respond = () => [{ customer_key: 'DEV9001' }];
    expect(await undoContact(5, 'tester')).toEqual({ undone: true, outcome: 'undone', customerKey: 'DEV9001' });
    expect(calls[0].params).toEqual([5, 'tester', TODAY_RULES.undoMinutes]);
    expect(calls[0].text).toContain('created_by = $2');
    expect(calls[0].text).toContain('make_interval(mins => $3::int)');
  });

  it('tells "already undone" (row gone) from "too late or not theirs" (row still there)', async () => {
    respond = () => [];
    expect(await undoContact(5, 'tester')).toEqual({ undone: false, outcome: 'gone', customerKey: null });
    respond = (text) => (text.includes('SELECT 1 AS found') ? [{ found: 1 }] : []);
    expect(await undoContact(5, 'tester')).toEqual({ undone: false, outcome: 'refused', customerKey: null });
    expect(calls.find((c) => c.text.includes('SELECT 1 AS found'))!.params).toEqual([5]);
  });

  it('refuses a bad id or no user without a query', async () => {
    calls.length = 0;
    for (const id of [0, -1, 1.5, Number.NaN, 2 ** 60]) expect((await undoContact(id, 'tester')).undone).toBe(false);
    expect((await undoContact(5, '')).undone).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('says the call log is missing', async () => {
    respond = () => {
      throw pgError('42P01');
    };
    await expect(undoContact(5, 'tester')).rejects.toThrow(CONTACTS_MISSING_TEXT);
  });
});
