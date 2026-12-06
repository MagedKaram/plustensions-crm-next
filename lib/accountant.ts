import { invoiceDayExpression } from './customers';
import { query } from './db';
import { UserFacingError } from './errors';
import {
  CRM_TIME_ZONE,
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceOptionalColumns,
  maxCustomerReminders,
  noEmailExpression,
} from './schema';
import type { DbTimestamp } from './types';

/**
 * Pending invoices that already got the maximum number of customer reminders (default 3).
 * Reminder v8 stops prompting for these; the owner hands them to the accountant, who calls
 * the customer. Invoices saved without a customer e-mail never get reminders, so they are not
 * listed here.
 */
export type AccountantFollowUp = {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  total: string | number | null;
  currency: string | null;
  invoice_date: DbTimestamp | null;
  /** 'YYYY-MM-DD': invoice_date, else the Amsterdam day of sent_at, else of created_at (invoiceDayExpression). */
  invoice_day: string | null;
  /** 'YYYY-MM-DD' (to_char, no time-zone shift). */
  due_date: string | null;
  days_overdue: number | null;
  reminder_count: number;
  last_customer_reminder_at: DbTimestamp | null;
  mollie_checkout: string | null;
  drive_file_url: string | null;
  accountant_handoff_at: DbTimestamp | null;
  /** 'YYYY-MM-DD': Amsterdam calendar days of the two timestamps above (for the CSV export). */
  last_customer_reminder_day: string | null;
  accountant_handoff_day: string | null;
};

export type HandoffFilter = 'all' | 'new' | 'handed_over';

export function handoffFilterValue(value: string | undefined): HandoffFilter {
  return value === 'new' || value === 'handed_over' ? value : 'all';
}

function optional(enabled: boolean, column: string, fallback: string) {
  return enabled ? column : `${fallback} AS ${column}`;
}

export async function getAccountantFollowUps(filter: HandoffFilter = 'all') {
  const columns = await invoiceOptionalColumns();
  const max = maxCustomerReminders();
  const handoff = columns.accountantHandoffAt ? 'accountant_handoff_at' : 'NULL::timestamptz';
  const where = [
    `lower(COALESCE(status, '')) = 'pending'`,
    `COALESCE(reminder_count, 0) >= $1`,
    `NOT ${noEmailExpression(columns)}`,
  ];
  if (filter === 'new') where.push(`${handoff} IS NULL`);
  if (filter === 'handed_over') where.push(`${handoff} IS NOT NULL`);

  const rows = await query<AccountantFollowUp>(
    `SELECT
       invoice_number,
       customer_name,
       customer_code,
       customer_email,
       ${optional(columns.customerPhone, 'customer_phone', 'NULL::text')},
       total,
       currency,
       ${invoiceDateExpression(columns)} AS invoice_date,
       ${invoiceDayExpression(columns)} AS invoice_day,
       ${columns.lastCustomerReminderAt ? `to_char(last_customer_reminder_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')` : 'NULL::text'} AS last_customer_reminder_day,
       ${columns.accountantHandoffAt ? `to_char(accountant_handoff_at AT TIME ZONE '${CRM_TIME_ZONE}', 'YYYY-MM-DD')` : 'NULL::text'} AS accountant_handoff_day,
       to_char(${effectiveDueDateExpression(columns)}, 'YYYY-MM-DD') AS due_date,
       ${daysOverdueExpression(columns)} AS days_overdue,
       COALESCE(reminder_count, 0)::int AS reminder_count,
       ${optional(columns.lastCustomerReminderAt, 'last_customer_reminder_at', 'NULL::timestamptz')},
       mollie_checkout,
       ${optional(columns.driveFileUrl, 'drive_file_url', 'NULL::text')},
       ${handoff} AS accountant_handoff_at
     FROM invoices
     WHERE ${where.join('\n       AND ')}
     ORDER BY (${handoff} IS NOT NULL), ${daysOverdueExpression(columns)} DESC, invoice_number`,
    [max],
  );

  return { rows, max, canTrackHandoff: columns.accountantHandoffAt };
}

/** Marks an invoice as handed to the accountant (or undoes it). Pending invoices only. */
export async function setAccountantHandoff(invoiceNumber: string, handedOver: boolean) {
  const columns = await invoiceOptionalColumns();
  if (!columns.accountantHandoffAt) {
    throw new UserFacingError(
      'Run the n8n "DB Migrations v1" workflow first (column accountant_handoff_at is missing).',
      500,
    );
  }
  const rows = await query<{ invoice_number: string }>(
    `UPDATE invoices
     SET accountant_handoff_at = ${handedOver ? 'now()' : 'NULL'}
     WHERE invoice_number = $1
       AND lower(COALESCE(status, '')) = 'pending'
     RETURNING invoice_number`,
    [invoiceNumber],
  );
  return rows.length > 0;
}

/**
 * The same filter as getAccountantFollowUps(filter), applied to the 'all' rows in memory, so a page
 * can show the count of every tab from one query. Keeps the order of the rows.
 */
export function filterFollowUps<T extends Pick<AccountantFollowUp, 'accountant_handoff_at'>>(rows: T[], filter: HandoffFilter): T[] {
  if (filter === 'new') return rows.filter((r) => !r.accountant_handoff_at);
  if (filter === 'handed_over') return rows.filter((r) => Boolean(r.accountant_handoff_at));
  return rows;
}
