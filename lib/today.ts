// The "Today" list data (server only: uses the database): which salons to call today and why, their last
// logged call, the stats of the last 30 (or 90) days, and the call log itself (table customer_contacts,
// migration 004; the outcome 'messaged' needs 005, see MESSAGED_MISSING_TEXT).
//
// Sales numbers come from the same CTEs as the sales pages (lib/sales.ts SALES_CTES, counted invoices
// only); every rule lives in lib/today-logic.ts. Every value from the request is a $n parameter; the SQL
// text is built from constants only.
//
// Missing tables never break a page: without the sales tables (003) getTodayTasks returns
// salesAvailable = false and no tasks (the sales pages' empty state); without customer_contacts (004) the
// tasks still show and contactsAvailable = false (the buttons say CONTACTS_MISSING_TEXT).

import { query, withTransaction } from './db';
import { publicErrorMessage, UserFacingError } from './errors';
import { currencyGroupSql } from './format';
import {
  DAY,
  getSalesCustomers,
  isSalesSchemaMissing,
  nameSql,
  rangeParams,
  SALES_CTES,
  WANTED_CTES,
} from './sales';
import { cents, normalizeCustomerName, salesRange } from './sales-logic';
import {
  CRM_TIME_ZONE,
  invoiceDateExpression,
  invoiceOptionalColumns,
  maxCustomerReminders,
  noEmailExpression,
  overdueExpression,
} from './schema';
import {
  buildTodayTasks,
  CONTACTS_MISSING_TEXT,
  groupWorkedRows,
  MESSAGED_MISSING_TEXT,
  hideUntilFor,
  isContactOutcome,
  noAnswerStreak,
  snoozeError,
  TODAY_RULES,
  type ContactInput,
  type ContactOutcome,
  type ContactRecord,
  type CustomerCrm,
  type OrderDay,
  type ProductDayLine,
  type StatsDays,
  type TodayTask,
  type WorkedQueryRow,
  type WorkedStats,
} from './today-logic';

export type { ContactRecord, TodayTask } from './today-logic';

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** Calls of the last `days` days (30, or 90 with ?stats=90) and the orders that followed them. */
export type TodayStats = {
  /** Window of the stats (30 or 90) and of "ordered after the call" (14), in days. */
  days: number;
  withinDays: number;
  /** Calls logged (every outcome except snoozed). */
  calls: number;
  /** Snoozes logged (not calls). */
  snoozes: number;
  /** Customers with a logged call (any outcome except snoozed). */
  customersCalled: number;
  /** Of those, customers with a real order (a day with a positive invoice total, not a return) 0..14 days after a call day. */
  customersOrdered: number;
  /** Revenue excl. VAT of those order days (each customer day once; a return on the same day is netted). */
  revenue: number;
  /**
   * "What worked": calls (snoozes left out) and how many were followed by an order, by outcome, by reason kind
   * of the call's snapshot and by person. Show byPerson only when it has more than one row.
   */
  worked: WorkedStats;
};

export type TodayData = {
  today: string;
  /** False when the sales tables (migration 003) are missing: show the sales pages' empty state. */
  salesAvailable: boolean;
  /** False when customer_contacts (migration 004) is missing: show tasks, disable the outcome buttons. */
  contactsAvailable: boolean;
  /** Visible tasks, ranked (score high first, then name). All of them: the page slices to listLimit. */
  tasks: TodayTask[];
  /** Total score of `tasks` ("EUR X at risk"). */
  totalScore: number;
  /** Tasks a logged contact hides today (snoozed etc.). */
  hiddenCount: number;
  /** The hidden tasks themselves (with hideUntil), only with { includeHidden: true }; else []. */
  hidden: TodayTask[];
  /** Null when the call log (or the sales tables) is missing. */
  stats: TodayStats | null;
};

/** A sales customer a customer page key matches. */
export type SalesCustomerMatch = { key: string; name: string | null; code: string | null };

/** The call log of one customer, for the customer page. */
export type CustomerContacts = {
  /** False when customer_contacts (migration 004) or the sales tables are missing. */
  contactsAvailable: boolean;
  /**
   * The sales customer_key to log calls against; null when the customer has no counted sales invoice, or
   * when the page key matches several sales customers and none of them clearly (see `matches`).
   */
  customerKey: string | null;
  customerName: string | null;
  /** Every sales customer the page key matches (newest invoice first, max 10). More than one: say which. */
  matches: SalesCustomerMatch[];
  /** Latest contacts first (max CUSTOMER_CONTACTS_SHOWN), of every matching sales customer. */
  contacts: ContactRecord[];
};

export const CUSTOMER_CONTACTS_SHOWN = 20;

export type LoggedContact = {
  id: number;
  customerKey: string;
  customerName: string | null;
  outcome: ContactOutcome;
  hideUntil: string;
};

// ---------------------------------------------------------------------------------------------
// SQL (constant text)
// ---------------------------------------------------------------------------------------------

/** Postgres undefined_table: customer_contacts (or another table) is not there yet. */
export function isContactsTableMissing(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return code === '42P01';
}

/** Name of the outcome CHECK constraint (migration 004 left it to Postgres, 005 names it explicitly). */
export const OUTCOME_CONSTRAINT = 'customer_contacts_outcome_check';

/**
 * Postgres check_violation (23514) of the outcome CHECK: the database has 004 but not 005, so it refuses
 * 'messaged'. Another constraint (the note length) is not this; a 23514 without a constraint name is taken as
 * this one only when its message names the outcome check.
 */
export function isOutcomeCheckViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, constraint, message } = error as { code?: unknown; constraint?: unknown; message?: unknown };
  if (code !== '23514') return false;
  if (typeof constraint === 'string' && constraint) return constraint === OUTCOME_CONSTRAINT;
  return typeof message === 'string' && message.includes(OUTCOME_CONSTRAINT);
}

/**
 * CTE `call_log` (needs SALES_CTES): every customer_contacts row with `current_key`, the sales customer it
 * belongs to now. A contact is stored against the sales customer_key of that moment, and that key can
 * change: a salon without a code is keyed by its name until an invoice of that name carries a code, and a
 * changed spelling or code gives a new key. A stored key that still exists is kept; otherwise the contact
 * goes to the one sales customer whose name equals the stored name key, else the stored name snapshot (a
 * name two sales customers share matches neither); otherwise it keeps its stored key.
 * Plain hash joins, no correlated subqueries: their cost estimates pushed the query into Postgres JIT.
 */
const CALL_LOG_CTE = `sales_keys AS (SELECT DISTINCT customer_key FROM inv),
  unique_names AS (
    SELECT norm_name, MIN(customer_key) AS customer_key
    FROM (SELECT DISTINCT customer_key, norm_name FROM inv WHERE norm_name <> '') n
    GROUP BY norm_name
    HAVING COUNT(*) = 1
  ),
  call_log AS (
    SELECT c.*, COALESCE(k.customer_key, by_key.customer_key, by_name.customer_key, c.customer_key) AS current_key
    FROM customer_contacts c
    LEFT JOIN sales_keys k ON k.customer_key = c.customer_key
    LEFT JOIN unique_names by_key ON k.customer_key IS NULL AND by_key.norm_name = c.customer_key
    LEFT JOIN unique_names by_name ON k.customer_key IS NULL AND by_name.norm_name = ${nameSql('c.customer_name')}
  )`;

/** Columns of a call_log row `c` (customer_key = the current sales key). */
const CONTACT_COLUMNS = `c.id, c.current_key AS customer_key, c.customer_name, c.outcome, c.note,
      to_char(c.hide_until, 'YYYY-MM-DD') AS hide_until,
      to_char(c.created_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD') AS day,
      c.created_at, c.created_by, c.reasons, c.value_at_risk::float8 AS value_at_risk,
      to_char(c.last_order_day, 'YYYY-MM-DD') AS last_order_day`;

type ContactRow = {
  id: string | number;
  customer_key: string;
  customer_name: string | null;
  outcome: string;
  note: string | null;
  hide_until: string;
  day: string;
  created_at: Date | string;
  created_by: string | null;
  reasons: string[] | null;
  value_at_risk: number | null;
  last_order_day?: string | null;
};

function toContact(row: ContactRow): ContactRecord | null {
  if (!isContactOutcome(row.outcome)) return null;
  const created = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  return {
    id: Number(row.id),
    customerKey: row.customer_key,
    customerName: row.customer_name,
    outcome: row.outcome,
    note: row.note,
    hideUntil: row.hide_until,
    day: row.day,
    createdAt: Number.isNaN(created.getTime()) ? String(row.created_at) : created.toISOString(),
    createdBy: row.created_by,
    reasons: row.reasons ?? [],
    valueAtRisk: row.value_at_risk === null || row.value_at_risk === undefined ? null : Number(row.value_at_risk),
    lastOrderAtLog: row.last_order_day ?? null,
  };
}

// Each list query has a second, constant variant for one customer (getTodayTasks onlyKey: the snapshot of a
// logged call, the customer page). The key is always a parameter, the next free one after the query's own.

// One customer: $5 = sales customer_key.
const orderDaysSql = (oneKey: boolean) => `WITH ${SALES_CTES}
    SELECT customer_key, ${DAY('invoice_date')} AS day, COALESCE(ROUND(SUM(amount), 2), 0)::float8 AS amount
    FROM inv ${oneKey ? 'WHERE inv.customer_key = $5' : ''}
    GROUP BY customer_key, invoice_date`;
const ORDER_DAYS_SQL = orderDaysSql(false);
const ORDER_DAYS_ONE_SQL = orderDaysSql(true);

// One customer: $5 = sales customer_key.
const productDaysSql = (oneKey: boolean) => `WITH ${SALES_CTES}
    SELECT customer_key, ${DAY('invoice_date')} AS day, product_id, product_name, MAX(family) AS family,
      COALESCE(ROUND(SUM(quantity), 3), 0)::float8 AS quantity,
      COALESCE(ROUND(SUM(line_total), 2), 0)::float8 AS revenue,
      COALESCE(bool_or(needs_review), false) AS needs_review
    FROM pl ${oneKey ? 'WHERE pl.customer_key = $5' : ''}
    GROUP BY customer_key, invoice_date, product_id, product_name`;
const PRODUCT_DAYS_SQL = productDaysSql(false);
const PRODUCT_DAYS_ONE_SQL = productDaysSql(true);

/**
 * CRM facts per sales customer. A CRM invoice belongs to the sales customer with the same customer code.
 * Without one it falls back to the normalised name, but only when that cannot attach one salon's debt to
 * another: exactly one sales customer has that name, and when the CRM invoice has a code of its own, that
 * sales customer has no code (a coded sales customer with another code is a different salon).
 * Overdue amounts are EUR only (never added across currencies); other currencies are counted.
 * $5 = the reminder limit of the "needs a call" set (lib/accountant.ts); one customer: $6 = its sales key.
 * Phone and e-mail: the latest non-empty value on the customer's invoices.
 */
async function crmSql(oneKey = false): Promise<string> {
  const columns = await invoiceOptionalColumns();
  const handoff = columns.accountantHandoffAt ? 'i.accountant_handoff_at IS NULL' : 'true';
  const phone = columns.customerPhone ? `NULLIF(btrim(i.customer_phone), '')` : 'NULL::text';
  return `WITH ${SALES_CTES},
    keys AS (SELECT DISTINCT customer_key, code, norm_name FROM inv),
    code_keys AS (SELECT DISTINCT code, customer_key FROM keys WHERE code IS NOT NULL),
    -- names of exactly one sales customer, and whether that customer has a code
    name_keys AS (
      SELECT n.norm_name, MIN(n.customer_key) AS customer_key, bool_or(c.customer_key IS NOT NULL) AS has_code
      FROM (SELECT DISTINCT customer_key, norm_name FROM keys WHERE norm_name <> '') n
      LEFT JOIN (SELECT DISTINCT customer_key FROM code_keys) c ON c.customer_key = n.customer_key
      GROUP BY n.norm_name
      HAVING COUNT(*) = 1
    ),
    crm_inv AS (
      SELECT i.invoice_number, i.total, i.currency, i.reminder_count,
        COALESCE(
          ck.customer_key,
          CASE WHEN NULLIF(btrim(i.customer_code), '') IS NULL OR NOT nk.has_code THEN nk.customer_key END
        ) AS customer_key,
        ${currencyGroupSql('i.currency')} AS currency_group,
        ${overdueExpression(columns)} AS is_overdue,
        (lower(COALESCE(i.status, '')) = 'pending' AND COALESCE(i.reminder_count, 0) >= $5
          AND NOT ${noEmailExpression(columns)} AND ${handoff}) AS needs_call,
        ${phone} AS phone,
        NULLIF(btrim(i.customer_email), '') AS email,
        ${invoiceDateExpression(columns)} AS sort_at
      FROM invoices i
      LEFT JOIN code_keys ck ON ck.code = NULLIF(btrim(i.customer_code), '')
      LEFT JOIN name_keys nk ON nk.norm_name = ${nameSql('i.customer_name')}
    )
    SELECT customer_key,
      COALESCE(ROUND(SUM(total) FILTER (WHERE is_overdue AND currency_group = 'EUR'), 2), 0)::float8 AS overdue_amount,
      COUNT(*) FILTER (WHERE is_overdue)::int AS overdue_invoices,
      COUNT(*) FILTER (WHERE is_overdue AND currency_group <> 'EUR')::int AS overdue_other_invoices,
      array_agg(DISTINCT currency_group ORDER BY currency_group) FILTER (WHERE is_overdue AND currency_group <> 'EUR') AS other_currencies,
      COALESCE(MAX(reminder_count) FILTER (WHERE is_overdue OR needs_call), 0)::int AS reminders,
      COALESCE(bool_or(needs_call), false) AS needs_call,
      (array_agg(phone ORDER BY sort_at DESC NULLS LAST, invoice_number DESC) FILTER (WHERE phone IS NOT NULL))[1] AS phone,
      (array_agg(email ORDER BY sort_at DESC NULLS LAST, invoice_number DESC) FILTER (WHERE email IS NOT NULL))[1] AS email
    FROM crm_inv
    WHERE customer_key IS NOT NULL${oneKey ? ' AND customer_key = $6' : ''}
    GROUP BY customer_key`;
}

// $5 = contacts per customer; one customer: $6 = its (current) sales key.
const contactsSql = (oneKey: boolean) => `WITH ${SALES_CTES}, ${CALL_LOG_CTE}
    SELECT ${CONTACT_COLUMNS}
    FROM (
      SELECT *, row_number() OVER (PARTITION BY current_key ORDER BY created_at DESC, id DESC) AS rn
      FROM call_log
    ) c
    WHERE c.rn <= $5${oneKey ? ' AND c.current_key = $6' : ''}
    ORDER BY c.current_key, c.created_at DESC, c.id DESC`;
const CONTACTS_SQL = contactsSql(false);
const CONTACTS_ONE_SQL = contactsSql(true);

/**
 * CTE `paid_days` (needs SALES_CTES): the real orders, one row per customer and invoice day with a positive
 * total (the invoices of a day added up), like positiveOrderDays in lib/today-logic. Returns and credit notes
 * are counted invoices with a negative total, so a call followed only by a return is not "followed by an
 * order", and a return does not lower the revenue after a call.
 */
const PAID_DAYS_CTE = `paid_days AS (
      SELECT customer_key, invoice_date AS day, SUM(amount) AS amount
      FROM inv
      GROUP BY customer_key, invoice_date
      HAVING SUM(amount) > 0
    )`;

// $5 = today, $6 = stats days, $7 = days after a call an invoice still counts.
const STATS_SQL = `WITH ${SALES_CTES}, ${CALL_LOG_CTE}, ${PAID_DAYS_CTE},
    recent AS (
      SELECT current_key AS customer_key, outcome, (created_at AT TIME ZONE '${CRM_TIME_ZONE}')::date AS day
      FROM call_log
      WHERE (created_at AT TIME ZONE '${CRM_TIME_ZONE}')::date > $5::date - $6::int
    ),
    called AS (SELECT DISTINCT customer_key, day FROM recent WHERE outcome <> 'snoozed'),
    won AS (
      SELECT DISTINCT paid_days.customer_key, paid_days.day, paid_days.amount
      FROM paid_days
      JOIN called ON called.customer_key = paid_days.customer_key
        AND paid_days.day >= called.day AND paid_days.day <= called.day + $7::int
    )
    SELECT (SELECT COUNT(*) FROM recent WHERE outcome <> 'snoozed')::int AS calls,
      (SELECT COUNT(*) FROM recent WHERE outcome = 'snoozed')::int AS snoozes,
      (SELECT COUNT(DISTINCT customer_key) FROM called)::int AS customers_called,
      (SELECT COUNT(DISTINCT customer_key) FROM won)::int AS customers_ordered,
      (SELECT COALESCE(ROUND(SUM(amount), 2), 0) FROM won)::float8 AS revenue`;

/**
 * "What worked": the calls of the window (snoozes left out) grouped three ways in one query, by outcome, by
 * reason kind of the contact's snapshot ('none' when it has none; a call counts once per reason) and by
 * person (created_by, '' when unknown). `ordered` = calls followed by a real order of that customer (a
 * paid_days day, so not a return or credit note) dated call day .. call day + $7 (same rule as the totals).
 * $5 = today, $6 = stats days, $7 = days after a call an invoice still counts.
 */
const WORKED_SQL = `WITH ${SALES_CTES}, ${CALL_LOG_CTE}, ${PAID_DAYS_CTE},
    calls AS (
      SELECT id, current_key AS customer_key, outcome, created_by, reasons,
        (created_at AT TIME ZONE '${CRM_TIME_ZONE}')::date AS day
      FROM call_log
      WHERE (created_at AT TIME ZONE '${CRM_TIME_ZONE}')::date > $5::date - $6::int AND outcome <> 'snoozed'
    ),
    won AS (
      SELECT DISTINCT calls.id
      FROM calls
      JOIN paid_days ON paid_days.customer_key = calls.customer_key
        AND paid_days.day >= calls.day AND paid_days.day <= calls.day + $7::int
    ),
    rated AS (
      SELECT calls.outcome, calls.created_by, calls.reasons, (won.id IS NOT NULL) AS ordered
      FROM calls LEFT JOIN won ON won.id = calls.id
    )
    SELECT 'outcome' AS dim, outcome AS key, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE ordered)::int AS ordered
    FROM rated GROUP BY outcome
    UNION ALL
    SELECT 'reason', COALESCE(r.kind, 'none'), COUNT(*)::int, COUNT(*) FILTER (WHERE rated.ordered)::int
    FROM rated LEFT JOIN LATERAL unnest(rated.reasons) AS r(kind) ON true
    GROUP BY COALESCE(r.kind, 'none')
    UNION ALL
    SELECT 'person', COALESCE(created_by, ''), COUNT(*)::int, COUNT(*) FILTER (WHERE ordered)::int
    FROM rated GROUP BY COALESCE(created_by, '')`;

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

// ---------------------------------------------------------------------------------------------
// Today list
// ---------------------------------------------------------------------------------------------

function emptyToday(today: string, salesAvailable: boolean, contactsAvailable: boolean): TodayData {
  return { today, salesAvailable, contactsAvailable, tasks: [], totalScore: 0, hiddenCount: 0, hidden: [], stats: null };
}

export type TodayOptions = {
  /** Also return the hidden tasks themselves (else only hiddenCount). */
  includeHidden?: boolean;
  /** False: skip the stats queries (stats = null). Default true. */
  withStats?: boolean;
  /** Window of the stats in days: 30 (default) or 90 (parseStatsDays of ?stats=). */
  statsDays?: StatsDays;
  /** False: skip "Usually orders" and "Try" in the suggested order. Default true. */
  withSuggestions?: boolean;
  /**
   * Only this sales customer_key (constant SQL, the key a parameter). The reasons, score and "Usually orders"
   * are the same as in the full list; "Try" is empty (it compares with every other customer) and the stats
   * are not loaded.
   */
  onlyKey?: string;
};

/**
 * Who to call today ('YYYY-MM-DD', Europe/Amsterdam: todayIso()). Up to six small queries in parallel; the
 * ranking and every rule are in lib/today-logic buildTodayTasks. Throws only for unexpected DB errors.
 */
export async function getTodayTasks(today: string, opts: TodayOptions = {}): Promise<TodayData> {
  const params = rangeParams(salesRange('12m', today));
  const one = typeof opts.onlyKey === 'string';
  const onlyKey = opts.onlyKey ?? '';
  const withStats = opts.withStats !== false && !one;
  const statsDays = opts.statsDays ?? TODAY_RULES.statsDays;
  const statsParams = [...params, today, statsDays, TODAY_RULES.orderedWithinDays];
  type StatsRow = { calls: number; snoozes: number; customers_called: number; customers_ordered: number; revenue: number };
  const [customersR, ordersR, linesR, crmR, contactsR, statsR, workedR] = await Promise.allSettled([
    one ? getSalesCustomers('12m', today, onlyKey) : getSalesCustomers('12m', today),
    query<{ customer_key: string; day: string; amount: number }>(one ? ORDER_DAYS_ONE_SQL : ORDER_DAYS_SQL, one ? [...params, onlyKey] : params),
    query<{
      customer_key: string;
      day: string;
      product_id: string | number | null;
      product_name: string;
      family: string;
      quantity: number;
      revenue: number;
      needs_review: boolean | null;
    }>(one ? PRODUCT_DAYS_ONE_SQL : PRODUCT_DAYS_SQL, one ? [...params, onlyKey] : params),
    crmSql(one).then((sql) =>
      query<{
        customer_key: string;
        overdue_amount: number;
        overdue_invoices: number;
        overdue_other_invoices: number;
        other_currencies: string[] | null;
        reminders: number;
        needs_call: boolean;
        phone: string | null;
        email: string | null;
      }>(sql, one ? [...params, maxCustomerReminders(), onlyKey] : [...params, maxCustomerReminders()]),
    ),
    query<ContactRow>(
      one ? CONTACTS_ONE_SQL : CONTACTS_SQL,
      one ? [...params, TODAY_RULES.contactsPerCustomer, onlyKey] : [...params, TODAY_RULES.contactsPerCustomer],
    ),
    withStats ? query<StatsRow>(STATS_SQL, statsParams) : Promise.resolve<StatsRow[]>([]),
    withStats ? query<WorkedQueryRow>(WORKED_SQL, statsParams) : Promise.resolve<WorkedQueryRow[]>([]),
  ]);

  // The call log is optional (migration 004): a missing table only disables the buttons and the stats.
  let contactsAvailable = true;
  if (contactsR.status === 'rejected') {
    if (!isContactsTableMissing(contactsR.reason)) throw contactsR.reason;
    contactsAvailable = false;
  }

  for (const result of [customersR, ordersR, linesR, crmR]) {
    if (result.status === 'rejected') {
      if (isSalesSchemaMissing(result.reason)) return emptyToday(today, false, contactsAvailable);
      throw result.reason;
    }
  }
  if (statsR.status === 'rejected' && !isContactsTableMissing(statsR.reason)) throw statsR.reason;
  if (workedR.status === 'rejected' && !isContactsTableMissing(workedR.reason)) throw workedR.reason;

  // Narrowed above: every one of these is fulfilled here.
  const value = <T,>(r: PromiseSettledResult<T>): T => (r as PromiseFulfilledResult<T>).value;
  const customers = value(customersR);
  const orders = groupBy(
    value(ordersR).map((r) => ({ key: r.customer_key, day: r.day, amount: Number(r.amount) || 0 })),
    (r) => r.key,
  );
  const lines = groupBy(
    value(linesR).map((r) => ({
      key: r.customer_key,
      day: r.day,
      productId: r.product_id === null ? null : Number(r.product_id),
      product: r.product_name,
      family: r.family,
      quantity: Number(r.quantity) || 0,
      revenue: Number(r.revenue) || 0,
      needsReview: Boolean(r.needs_review),
    })),
    (r) => r.key,
  );
  const crm = new Map<string, CustomerCrm>(
    value(crmR).map((r) => [
      r.customer_key,
      {
        phone: r.phone,
        email: r.email ?? null,
        overdueAmount: Number(r.overdue_amount) || 0,
        overdueInvoices: Number(r.overdue_invoices) || 0,
        overdueOtherInvoices: Number(r.overdue_other_invoices) || 0,
        otherCurrencies: Array.isArray(r.other_currencies) ? r.other_currencies.filter(Boolean) : [],
        reminders: Number(r.reminders) || 0,
        needsCall: Boolean(r.needs_call),
      },
    ]),
  );
  const contactRows = contactsR.status === 'fulfilled' ? contactsR.value : [];
  const contacts = groupBy(
    contactRows.map(toContact).filter((c): c is ContactRecord => c !== null),
    (c) => c.customerKey,
  );

  const { tasks, hidden } = buildTodayTasks({
    today,
    customers: customers.map((c) => ({ ...c, revenue12m: c.revenue })),
    orders: orders as Map<string, OrderDay[]>,
    lines: lines as Map<string, ProductDayLine[]>,
    crm,
    contacts,
    withSuggestions: opts.withSuggestions !== false,
  });

  const statsAvailable = withStats && contactsAvailable && statsR.status === 'fulfilled' && workedR.status === 'fulfilled';
  const s = statsR.status === 'fulfilled' ? statsR.value[0] : undefined;
  return {
    today,
    salesAvailable: true,
    contactsAvailable,
    tasks,
    totalScore: cents(tasks.reduce((sum, t) => sum + t.score, 0)),
    hiddenCount: hidden.length,
    hidden: opts.includeHidden ? hidden : [],
    stats:
      statsAvailable
        ? {
            days: statsDays,
            withinDays: TODAY_RULES.orderedWithinDays,
            calls: Number(s?.calls) || 0,
            snoozes: Number(s?.snoozes) || 0,
            customersCalled: Number(s?.customers_called) || 0,
            customersOrdered: Number(s?.customers_ordered) || 0,
            revenue: cents(Number(s?.revenue) || 0),
            worked: groupWorkedRows(workedR.status === 'fulfilled' ? workedR.value : []),
          }
        : null,
  };
}

/**
 * Number of visible tasks (for the nav badge): the light path, without the stats query and the suggested
 * orders. Throws like getTodayTasks; 0 without the sales tables.
 */
export async function countTodayTasks(today: string): Promise<number> {
  return (await getTodayTasks(today, { withStats: false, withSuggestions: false })).tasks.length;
}

/**
 * The Today task of one sales customer (for the customer page: the same reasons, suggested order and message
 * buttons as the Today card), or null when the salon is not on today's list. `hidden` tells a salon that is
 * only off the list because a call was logged or snoozed. Only this customer's rows are read, so "Try" is
 * empty. Throws like getTodayTasks; null without the sales tables.
 */
export async function getTodayTaskFor(
  customerKey: string,
  today: string,
): Promise<{ task: TodayTask; hidden: boolean; contactsAvailable: boolean } | null> {
  const key = String(customerKey ?? '').trim();
  if (!key || key.length > 300) return null;
  const data = await getTodayTasks(today, { includeHidden: true, withStats: false, onlyKey: key });
  const visible = data.tasks.find((t) => t.key === key);
  if (visible) return { task: visible, hidden: false, contactsAvailable: data.contactsAvailable };
  const hidden = data.hidden.find((t) => t.key === key);
  return hidden ? { task: hidden, hidden: true, contactsAvailable: data.contactsAvailable } : null;
}

// ---------------------------------------------------------------------------------------------
// Call log
// ---------------------------------------------------------------------------------------------

// $5 = key as given, $6 = key as a normalised name (WANTED_CTES). Every sales customer the key matches:
// `direct` when the key is its sales key or code, `by_code` when it has a code of the CRM customer's invoices.
const CUSTOMER_SQL = `WITH ${SALES_CTES}, ${WANTED_CTES}
    SELECT customer_key,
      (array_agg(customer_name ORDER BY invoice_date DESC, invoice_number DESC))[1] AS customer_name,
      (array_agg(code ORDER BY invoice_date DESC, invoice_number DESC) FILTER (WHERE code IS NOT NULL))[1] AS code,
      COALESCE(bool_or(customer_key = btrim($5) OR code = btrim($5)), false) AS direct,
      COALESCE(bool_or(code IN (SELECT code FROM crm_match WHERE code IS NOT NULL)), false) AS by_code
    FROM inv
    WHERE customer_key IN (SELECT customer_key FROM wanted)
    GROUP BY customer_key
    ORDER BY MAX(invoice_date) DESC, customer_key
    LIMIT 10`;

const CUSTOMER_CONTACTS_SQL = `WITH ${SALES_CTES}, ${WANTED_CTES}, ${CALL_LOG_CTE}
    SELECT ${CONTACT_COLUMNS}
    FROM call_log c
    WHERE c.customer_key = btrim($5) OR c.current_key IN (SELECT customer_key FROM wanted)
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT $7`;

type CustomerMatchRow = { customer_key: string; customer_name: string | null; code: string | null; direct: boolean; by_code: boolean };

/**
 * The sales customer a customer page logs calls against: the only match; else the one the page key names
 * directly (sales key or code); else the one with a code of the CRM customer's own invoices. Null when that
 * still leaves several (the page then asks which one).
 */
export function pickSalesCustomer<T extends { direct: boolean; by_code: boolean }>(rows: readonly T[]): T | null {
  if (rows.length <= 1) return rows[0] ?? null;
  const direct = rows.filter((r) => r.direct);
  if (direct.length === 1) return direct[0];
  const byCode = rows.filter((r) => r.by_code);
  if (byCode.length === 1) return byCode[0];
  return null;
}

/**
 * The call log of one customer (latest CUSTOMER_CONTACTS_SHOWN) and the sales key to log new calls against.
 * `key` may be the sales key or a CRM customer page key (code, e-mail or name), like getSalesCustomerProducts.
 * Never throws for missing tables (contactsAvailable = false instead).
 */
export async function getCustomerContacts(key: string, today: string): Promise<CustomerContacts> {
  const wanted = String(key ?? '').trim();
  const none: CustomerContacts = { contactsAvailable: false, customerKey: null, customerName: null, matches: [], contacts: [] };
  if (!wanted || wanted.length > 300) return none;
  const params = [...rangeParams(salesRange('12m', today)), wanted, normalizeCustomerName(wanted)];
  const [customerR, contactsR] = await Promise.allSettled([
    query<CustomerMatchRow>(CUSTOMER_SQL, params),
    query<ContactRow>(CUSTOMER_CONTACTS_SQL, [...params, CUSTOMER_CONTACTS_SHOWN]),
  ]);
  if (customerR.status === 'rejected') {
    if (isSalesSchemaMissing(customerR.reason)) return none;
    throw customerR.reason;
  }
  const rows = customerR.value;
  const customer = pickSalesCustomer(rows);
  const base = {
    customerKey: customer?.customer_key ?? null,
    customerName: customer?.customer_name?.trim() || null,
    matches: rows.map((r) => ({ key: r.customer_key, name: r.customer_name?.trim() || null, code: r.code ?? null })),
  };
  if (contactsR.status === 'rejected') {
    if (isContactsTableMissing(contactsR.reason)) return { ...base, contactsAvailable: false, contacts: [] };
    throw contactsR.reason;
  }
  return {
    ...base,
    contactsAvailable: true,
    contacts: contactsR.value.map(toContact).filter((c): c is ContactRecord => c !== null),
  };
}

const SALES_CUSTOMER_SQL = `WITH ${SALES_CTES}
    SELECT customer_key, customer_name, ${DAY('invoice_date')} AS last_order FROM inv
    WHERE customer_key = $5
    ORDER BY invoice_date DESC, invoice_number DESC
    LIMIT 1`;

/** Serialises logs of one customer: the "no answer" streak is read and the new row written under it. */
const LOCK_CUSTOMER_SQL = `SELECT pg_advisory_xact_lock(hashtext($1))`;

// $5 = current sales key, $6 = how many. Contacts stored under an older key of the customer count too.
const PREVIOUS_OUTCOMES_SQL = `WITH ${SALES_CTES}, ${CALL_LOG_CTE}
    SELECT outcome FROM call_log
    WHERE current_key = $5
    ORDER BY created_at DESC, id DESC
    LIMIT $6`;

const INSERT_CONTACT_SQL = `INSERT INTO customer_contacts
      (customer_key, customer_name, outcome, note, hide_until, reasons, value_at_risk, created_by, last_order_day)
    VALUES ($1, $2, $3, $4, $5::date, $6::text[], $7, $8, $9::date)
    RETURNING id`;

/**
 * The task's reasons and score as they are now (for measuring), or nothing. Best effort and light (only this
 * customer, no stats, no suggested orders): the call is saved even when this fails, because the snapshot is
 * only extra data.
 */
async function taskSnapshot(customerKey: string, today: string): Promise<{ reasons: string[]; score: number | null }> {
  try {
    const data = await getTodayTasks(today, { includeHidden: true, withStats: false, withSuggestions: false, onlyKey: customerKey });
    const task = [...data.tasks, ...data.hidden].find((t) => t.key === customerKey);
    return task ? { reasons: [...new Set(task.reasons.map((r) => r.kind))], score: task.score } : { reasons: [], score: null };
  } catch (error) {
    publicErrorMessage(error, 'Could not take the task snapshot', 'today log contact snapshot');
    return { reasons: [], score: null };
  }
}

/**
 * Logs one call outcome (input checked with parseContactInput first). The customer must be a sales customer
 * (`customerKey` = TodayTask.key / CustomerContacts.customerKey). hide_until comes from hideUntilFor (with
 * the "no answer" streak); the task's reasons and score are stored as they are now, for measuring, and the
 * customer's last order day, for the "will order" rule. The streak is read and the row inserted in one
 * transaction under a per-customer lock, so two logs at the same moment see each other.
 * Throws UserFacingError for an unknown customer or a missing table.
 */
export async function logContact(
  input: ContactInput & { createdBy: string | null; today: string },
): Promise<LoggedContact> {
  const { today } = input;
  // Same checks as parseContactInput, in case a caller skipped it.
  if (!isContactOutcome(input.outcome)) throw new UserFacingError('Pick what happened on the call.');
  if (input.note && input.note.length > TODAY_RULES.noteMaxLength) {
    throw new UserFacingError(`Keep the note under ${TODAY_RULES.noteMaxLength} characters.`);
  }
  if (input.outcome === 'snoozed') {
    const error = snoozeError(input.snoozeUntil, today);
    if (error) throw new UserFacingError(error);
  }
  const range = rangeParams(salesRange('12m', today));
  let customer: { customer_key: string; customer_name: string | null; last_order: string | null } | undefined;
  try {
    customer = (
      await query<{ customer_key: string; customer_name: string | null; last_order: string | null }>(SALES_CUSTOMER_SQL, [
        ...range,
        input.customerKey,
      ])
    )[0];
  } catch (error) {
    if (isSalesSchemaMissing(error)) throw new UserFacingError('There is no sales data yet.', 409);
    throw error;
  }
  if (!customer) throw new UserFacingError('This customer has no sales invoices. Refresh the page.', 404);
  const key = customer.customer_key;
  const name = customer.customer_name?.trim() || null;

  // Outside the transaction: it is the slow part, and it must not hold the lock.
  const snapshot = await taskSnapshot(key, today);

  try {
    return await withTransaction(async (tx) => {
      await tx(LOCK_CUSTOMER_SQL, [`customer_contacts:${key}`]);
      const previous = await tx<{ outcome: string }>(PREVIOUS_OUTCOMES_SQL, [...range, key, TODAY_RULES.contactsPerCustomer]);
      const hideUntil = hideUntilFor(input.outcome, today, {
        snoozeUntil: input.snoozeUntil,
        previousNoAnswerStreak: noAnswerStreak(previous.map((p) => ({ outcome: p.outcome as ContactOutcome }))),
      });
      const rows = await tx<{ id: string | number }>(INSERT_CONTACT_SQL, [
        key,
        name,
        input.outcome,
        input.note,
        hideUntil,
        snapshot.reasons,
        snapshot.score,
        input.createdBy,
        customer.last_order,
      ]);
      return { id: Number(rows[0].id), customerKey: key, customerName: name, outcome: input.outcome, hideUntil };
    });
  } catch (error) {
    if (isContactsTableMissing(error)) throw new UserFacingError(`${CONTACTS_MISSING_TEXT}.`, 409);
    if (input.outcome === 'messaged' && isOutcomeCheckViolation(error)) throw new UserFacingError(MESSAGED_MISSING_TEXT, 409);
    throw error;
  }
}

const UNDO_CONTACT_SQL = `DELETE FROM customer_contacts
    WHERE id = $1 AND created_by = $2 AND created_at > now() - make_interval(mins => $3::int)
    RETURNING customer_key`;

const CONTACT_EXISTS_SQL = `SELECT 1 AS found FROM customer_contacts WHERE id = $1`;

/** 'undone' now; 'gone' = not there (already undone, maybe in another tab); 'refused' = too late or someone else's. */
export type UndoOutcome = 'undone' | 'gone' | 'refused';

/**
 * Deletes a contact, only when `createdBy` logged it within the last TODAY_RULES.undoMinutes minutes.
 * When nothing was deleted it tells "gone" (no such row any more) from "refused" (the row is still there).
 */
export async function undoContact(id: number, createdBy: string): Promise<{ undone: boolean; outcome: UndoOutcome; customerKey: string | null }> {
  if (!Number.isSafeInteger(id) || id <= 0 || !createdBy) return { undone: false, outcome: 'refused', customerKey: null };
  try {
    const rows = await query<{ customer_key: string }>(UNDO_CONTACT_SQL, [id, createdBy, TODAY_RULES.undoMinutes]);
    if (rows[0]) return { undone: true, outcome: 'undone', customerKey: rows[0].customer_key };
    const still = await query<{ found: number }>(CONTACT_EXISTS_SQL, [id]);
    return { undone: false, outcome: still.length ? 'refused' : 'gone', customerKey: null };
  } catch (error) {
    if (isContactsTableMissing(error)) throw new UserFacingError(`${CONTACTS_MISSING_TEXT}.`, 409);
    throw error;
  }
}
