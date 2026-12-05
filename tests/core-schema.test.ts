import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CRM_TIME_ZONE,
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceNumberSortExpression,
  maxCustomerReminders,
  noEmailExpression,
  overdueExpression,
  paymentTermDays,
  todayExpression,
  type InvoiceOptionalColumns,
} from '@/lib/schema';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Built without listing every flag, so new optional columns added to lib/schema.ts do not break this file:
// a missing flag reads as undefined (= column absent), ALL answers true for any flag.
const NONE = {} as InvoiceOptionalColumns;
const ALL = new Proxy({}, { get: () => true }) as InvoiceOptionalColumns;

describe('env clamps', () => {
  it('PAYMENT_TERM_DAYS: integer 1..90, default 14', () => {
    vi.stubEnv('PAYMENT_TERM_DAYS', '');
    expect(paymentTermDays()).toBe(14);
    for (const [raw, want] of [
      ['1', 1], ['30', 30], [' 30 ', 30], ['07', 7], ['90', 90],
      ['0', 14], ['91', 14], ['100', 14], ['-5', 14], ['2.5', 14], ['abc', 14], ['1e1', 14],
    ] as const) {
      vi.stubEnv('PAYMENT_TERM_DAYS', raw);
      expect(paymentTermDays(), raw).toBe(want);
    }
  });

  it('REMINDER_MAX_CUSTOMER_REMINDERS: integer 1..10, default 3', () => {
    vi.stubEnv('REMINDER_MAX_CUSTOMER_REMINDERS', '');
    expect(maxCustomerReminders()).toBe(3);
    for (const [raw, want] of [
      ['1', 1], ['5', 5], [' 5 ', 5], ['10', 10],
      ['0', 3], ['11', 3], ['-1', 3], ['2.5', 3], ['abc', 3],
    ] as const) {
      vi.stubEnv('REMINDER_MAX_CUSTOMER_REMINDERS', raw);
      expect(maxCustomerReminders(), raw).toBe(want);
    }
  });
});

describe('SQL expression builders', () => {
  it('business time zone is Europe/Amsterdam', () => {
    expect(CRM_TIME_ZONE).toBe('Europe/Amsterdam');
    expect(todayExpression()).toBe("(now() AT TIME ZONE 'Europe/Amsterdam')::date");
  });

  it('effective due date: due_date, then invoice_date + term, then Amsterdam day of sent_at + term', () => {
    vi.stubEnv('PAYMENT_TERM_DAYS', '30');
    expect(effectiveDueDateExpression(ALL)).toBe(
      "COALESCE(due_date::date, invoice_date::date + 30, (sent_at AT TIME ZONE 'Europe/Amsterdam')::date + 30)",
    );
    expect(effectiveDueDateExpression({ ...NONE, sentAt: true })).toBe("((sent_at AT TIME ZONE 'Europe/Amsterdam')::date + 30)");
    expect(effectiveDueDateExpression({ ...NONE, dueDate: true })).toBe('(due_date::date)');
    expect(effectiveDueDateExpression(NONE)).toBe('NULL::date');
  });

  it('uses the default term when PAYMENT_TERM_DAYS is invalid', () => {
    vi.stubEnv('PAYMENT_TERM_DAYS', '1; DROP TABLE invoices');
    expect(effectiveDueDateExpression({ ...NONE, invoiceDate: true })).toBe('(invoice_date::date + 14)');
  });

  it('overdue and days-overdue use the Amsterdam today', () => {
    const overdue = overdueExpression(ALL);
    expect(overdue).toMatch(/^COALESCE\(status = 'pending' AND .* > .*, false\)$/);
    expect(overdue).toContain(todayExpression());
    expect(overdue).toContain(effectiveDueDateExpression(ALL));
    const days = daysOverdueExpression(ALL);
    expect(days).toContain(`CASE WHEN ${overdue} THEN ${todayExpression()} - ${effectiveDueDateExpression(ALL)} ELSE 0 END`);
  });

  it('invoice date anchors a DATE at Amsterdam midnight', () => {
    expect(invoiceDateExpression(ALL)).toBe(
      "COALESCE(sent_at, (invoice_date::date::timestamp AT TIME ZONE 'Europe/Amsterdam'), created_at)",
    );
    expect(invoiceDateExpression(NONE)).toBe('NULL::timestamptz');
  });

  it('no-email expression treats NULL delivery_status as false', () => {
    expect(noEmailExpression(ALL)).toBe("(COALESCE(delivery_status = 'no_email', false) OR COALESCE(btrim(customer_email), '') = '')");
    expect(noEmailExpression(NONE)).toBe("(COALESCE(btrim(customer_email), '') = '')");
  });

  it('invoice number sort strips non-digits', () => {
    expect(invoiceNumberSortExpression()).toBe("NULLIF(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint");
  });
});
