import { describe, expect, it } from 'vitest';
import {
  actorLabel,
  buildTimeline,
  decodeRouteParam,
  deletedSnapshot,
  driveFileHref,
  dueDateSourceLabel,
  eventLabel,
  eventSummary,
  invoiceDetailSql,
  invoiceHref,
  invoiceStatusBadges,
  optionalColumn,
  safeHref,
  type InvoiceEvent,
} from '@/lib/invoice-detail';
import type { InvoiceOptionalColumns } from '@/lib/schema';

const ALL_FLAGS = new Proxy({}, { get: () => true }) as InvoiceOptionalColumns;

const ev = (over: Partial<InvoiceEvent>): InvoiceEvent => ({
  id: '1',
  event_type: 'reminder_sent',
  source: 'n8n:reminder-v8',
  actor: 'crm',
  details: {},
  created_at: '2026-11-01T10:00:00Z',
  ...over,
});

describe('eventLabel', () => {
  it('maps every known event type to a human label', () => {
    const known = [
      'created_and_emailed', 'created_no_email', 'created_paid_upfront', 'pdf_repaired', 'reminder_sent',
      'payment_link_replaced', 'snoozed', 'marked_paid_manually', 'paid_found_before_reminder', 'deleted',
      'sending_resolved', 'paid_mollie', 'refund_or_chargeback', 'accountant_handoff',
      'accountant_handoff_undone', 'delete_failed',
    ];
    for (const type of known) {
      const label = eventLabel(type);
      expect(label).not.toBe(type);
      expect(label).toMatch(/^[A-Z]/);
    }
    expect(eventLabel('paid_mollie')).toBe('Paid via Mollie');
    expect(eventLabel('accountant_handoff')).toBe('Sent to accountant');
  });

  it('shows unknown types raw and never uses prototype keys', () => {
    expect(eventLabel('something_new')).toBe('something_new');
    expect(eventLabel('toString')).toBe('toString');
    expect(eventLabel('')).toBe('Event');
    expect(eventLabel(null)).toBe('Event');
  });
});

describe('actorLabel', () => {
  it('maps the actor formats', () => {
    expect(actorLabel('telegram:123456')).toBe('Telegram user 123456');
    expect(actorLabel('telegram')).toBe('Telegram');
    expect(actorLabel('crm:maria')).toBe('maria');
    expect(actorLabel('crm')).toBe('CRM');
    expect(actorLabel('n8n:mollie-v12')).toBe('Automation');
    expect(actorLabel('n8n')).toBe('Automation');
    expect(actorLabel('mollie')).toBe('Mollie');
    expect(actorLabel('someone else')).toBe('someone else');
  });

  it('falls back to the source when the actor is empty', () => {
    expect(actorLabel(null, 'n8n:main-v42')).toBe('Automation');
    expect(actorLabel('', 'mollie')).toBe('Mollie');
    expect(actorLabel(null, 'crm')).toBe('CRM');
    expect(actorLabel(null, null)).toBe('Unknown');
  });
});

describe('eventSummary', () => {
  it('summarises amount, method, note and paid date', () => {
    const parts = eventSummary('marked_paid_manually', {
      amount: '1234.5', currency: 'EUR', payment_method: 'bank', note: 'Paid by phone', paid_at: '2026-11-02', reminder_count: 2,
    });
    expect(parts).toContain('Amount: EUR 1.234,50');
    expect(parts).toContain('Method: Bank transfer');
    expect(parts).toContain('Note: Paid by phone');
    expect(parts).toContain('Paid on: 02-11-2026');
    expect(parts).toContain('Reminders: 2');
  });

  it('summarises reminders, snoozes and errors', () => {
    expect(eventSummary('reminder_sent', { stage: 'second', link_status: 'renewed', email: 'a@b.nl' })).toEqual([
      'Stage: second', 'Link: renewed', 'To: a@b.nl',
    ]);
    expect(eventSummary('snoozed', { next_admin_reminder_at: '2026-11-09T23:00:00Z' })).toEqual(['Next prompt: 10-11-2026 00:00']);
    expect(eventSummary('delete_failed', { error: 'x'.repeat(400) })[0]).toMatch(/^Error: x+…$/);
    expect(eventSummary('created_and_emailed', { total: 99, currency: 'USD' })).toContain('Amount: USD 99,00');
  });

  it('reads Mollie amount objects (n8n Mollie v12 and reminder v9 shapes)', () => {
    // Mollie v12 'Mark Invoice Paid': amount is a Mollie object
    expect(eventSummary('paid_mollie', {
      mollie_payment_id: 'tr_abc', amount: { value: '121.00', currency: 'EUR' }, paid_at: '2026-11-02T10:00:00Z',
    })).toEqual(['Amount: EUR 121,00', 'Paid on: 02-11-2026 11:00']);
    // reminder v9 'Parse Mollie Paid Check': amount = paidPayment.amount
    expect(eventSummary('paid_found_before_reminder', { amount: { value: '50.00', currency: 'USD' } }))
      .toEqual(['Amount: USD 50,00']);
  });

  it('summarises refunds and chargebacks (Mollie v12 refund details)', () => {
    expect(eventSummary('refund_or_chargeback', {
      mollie_payment_id: 'tr_abc',
      amount_refunded: { value: '20.00', currency: 'EUR' },
      amount_charged_back: '0.00',
      amount: { value: '121.00', currency: 'EUR' },
      mollie_status: 'paid',
    })).toEqual(['Payment: EUR 121,00', 'Refunded: EUR 20,00', 'Mollie status: paid']);
    // plain-string amounts take the currency of details.amount
    expect(eventSummary('refund_or_chargeback', {
      amount_refunded: '0', amount_charged_back: '15.5', amount: { value: '15.50', currency: 'USD' },
    })).toEqual(['Payment: USD 15,50', 'Charged back: USD 15,50']);
  });

  it('never dumps objects or raw JSON and accepts JSON text', () => {
    const parts = eventSummary('deleted', { row: { invoice_number: 'X', total: 5 }, steps: { mollie_link_archived: true } });
    expect(parts).toEqual(['Mollie link archived']);
    expect(parts.join(' ')).not.toContain('{');
    expect(eventSummary('sending_resolved', JSON.stringify({ resolution: 'sent' }))).toEqual(['Result: sent']);
    expect(eventSummary('x', 'not json')).toEqual([]);
    expect(eventSummary('x', null)).toEqual([]);
    expect(eventSummary('x', { note: { nested: true } })).toEqual([]);
  });
});

describe('buildTimeline', () => {
  it('keeps newest first and adds a synthetic Paid entry when no paid event exists', () => {
    const events = [
      ev({ id: '3', event_type: 'reminder_sent', created_at: '2026-11-03T10:00:00Z' }),
      ev({ id: '1', event_type: 'created_and_emailed', actor: 'telegram:42', source: 'n8n:main-v42', created_at: '2026-11-01T10:00:00Z' }),
    ];
    const timeline = buildTimeline(events, { status: 'paid', paid_at: '2026-11-04T08:00:00Z', payment_method: null });
    expect(timeline.map((e) => e.label)).toEqual(['Paid', 'Reminder sent', 'Created and emailed']);
    expect(timeline[0].synthetic).toBe(true);
    expect(timeline[2].actor).toBe('Telegram user 42');
  });

  it('does not add a synthetic entry when a paid event exists or paid_at is empty', () => {
    const paid = [ev({ event_type: 'paid_mollie', actor: 'mollie' })];
    expect(buildTimeline(paid, { status: 'paid', paid_at: '2026-11-04T08:00:00Z' }).filter((e) => e.synthetic)).toHaveLength(0);
    expect(buildTimeline([], { status: 'pending', paid_at: null })).toEqual([]);
  });

  it('places the synthetic entry in time order and keeps DB order for equal times', () => {
    const events = [
      ev({ id: '2', event_type: 'snoozed', created_at: '2026-11-05T10:00:00Z' }),
      ev({ id: '1', event_type: 'reminder_sent', created_at: '2026-11-05T10:00:00Z' }),
    ];
    const timeline = buildTimeline(events, { paid_at: '2026-11-01T00:00:00Z', payment_method: 'cash' });
    expect(timeline.map((e) => e.type)).toEqual(['snoozed', 'reminder_sent', 'paid']);
    expect(timeline[2].summary).toEqual(['Method: Cash']);
  });
});

describe('deletedSnapshot', () => {
  it('reads the row snapshot of the newest deleted event', () => {
    const events = [
      ev({ event_type: 'deleted', actor: 'crm:maria', details: { row: { invoice_number: '2026-7', customer_name: 'Salon A', total: '50.00', currency: 'EUR', status: 'pending', due_date: '2026-11-20' } } }),
    ];
    const snap = deletedSnapshot('2026-7', events);
    expect(snap).toMatchObject({ invoice_number: '2026-7', customer_name: 'Salon A', total: '50.00', status: 'pending', due_date: '2026-11-20', deleted_by: 'maria' });
  });

  it('returns null without a deleted event and survives a missing row', () => {
    expect(deletedSnapshot('1', [ev({ event_type: 'reminder_sent' })])).toBeNull();
    expect(deletedSnapshot('9', [ev({ event_type: 'deleted', details: {} })])).toMatchObject({ invoice_number: '9', total: null });
  });
});

describe('invoiceStatusBadges', () => {
  const base = { status: 'pending', is_overdue: false, days_overdue: 0, no_email: false, reminder_count: 0, accountant_handoff_at: null, sending_stuck: false };

  it('pending, overdue, no email, accountant', () => {
    expect(invoiceStatusBadges(base, 3).map((b) => b.label)).toEqual(['Pending']);
    expect(invoiceStatusBadges({ ...base, is_overdue: true, days_overdue: 12 }, 3).map((b) => b.label)).toEqual(['Pending', 'Overdue, 12 days late']);
    expect(invoiceStatusBadges({ ...base, no_email: true, reminder_count: 5 }, 3).map((b) => b.label)).toEqual(['Pending', 'No email']);
    expect(invoiceStatusBadges({ ...base, reminder_count: 3 }, 3).map((b) => b.label)).toEqual(['Pending', 'Accountant']);
    expect(invoiceStatusBadges({ ...base, reminder_count: 3, accountant_handoff_at: '2026-11-01' }, 3).map((b) => b.label)).toEqual(['Pending', 'Sent to accountant']);
  });

  it('paid and sending', () => {
    expect(invoiceStatusBadges({ ...base, status: 'paid', reminder_count: 9 }, 3)).toEqual([{ label: 'Paid', tone: 'paid' }]);
    expect(invoiceStatusBadges({ ...base, status: 'sending' }, 3).map((b) => b.label)).toEqual(['Sending']);
    expect(invoiceStatusBadges({ ...base, status: 'sending', sending_stuck: true, is_overdue: true }, 3).map((b) => b.label)).toEqual(['Sending', 'Stuck in sending']);
  });
});

describe('small helpers', () => {
  it('dueDateSourceLabel', () => {
    expect(dueDateSourceLabel('invoice', true)).toBe('Due date printed on the invoice');
    expect(dueDateSourceLabel('invoice_term_30', true)).toBe('Payment term on the invoice (30 days)');
    expect(dueDateSourceLabel('default_14_days', true)).toBe('Default payment term (14 days)');
    expect(dueDateSourceLabel(null, false)).toBe('Computed from the payment term');
    expect(dueDateSourceLabel(null, true)).toBe('Source not recorded');
  });

  it('links', () => {
    expect(invoiceHref('2026/1 a')).toBe('/invoices/2026%2F1%20a');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('https://www.mollie.com/x')).toBe('https://www.mollie.com/x');
    expect(driveFileHref(null, 'abcdefghij_123')).toBe('https://drive.google.com/file/d/abcdefghij_123/view');
    expect(driveFileHref('https://drive.google.com/a', 'abcdefghij')).toBe('https://drive.google.com/a');
    expect(driveFileHref('javascript:x', 'bad id!')).toBeNull();
  });

  it('decodeRouteParam', () => {
    expect(decodeRouteParam('2026-114')).toBe('2026-114');
    expect(decodeRouteParam('a%40b.nl')).toBe('a@b.nl');
    expect(decodeRouteParam('100%')).toBe('100%');
    expect(decodeRouteParam('%E0%A4%A')).toBe('%E0%A4%A');
    expect(decodeRouteParam(undefined)).toBe('');
  });
});

describe('invoiceDetailSql', () => {
  it('uses typed NULLs for columns that do not exist (before migration 002)', () => {
    const sql = invoiceDetailSql(new Set(['invoice_number', 'customer_name', 'total', 'currency', 'status']), ALL_FLAGS);
    expect(sql).toContain('NULL::numeric AS subtotal_excl_vat');
    expect(sql).toContain('NULL::numeric AS vat_amount');
    expect(sql).toContain('NULL::text AS payment_method');
    expect(sql).toContain('NULL::timestamptz AS paid_at');
    expect(sql).toContain('false AS sending_stuck');
    expect(sql).toContain('WHERE invoice_number = $1');
  });

  it('selects the real columns once they exist', () => {
    const cols = new Set(['invoice_number', 'subtotal_excl_vat', 'vat_amount', 'paid_at', 'sending_started_at', 'reminder_count']);
    const sql = invoiceDetailSql(cols, ALL_FLAGS);
    expect(sql).toMatch(/\n\s+subtotal_excl_vat,/);
    expect(sql).toMatch(/\n\s+paid_at,/);
    expect(sql).toContain("sending_started_at < now() - interval '15 minutes'");
    expect(sql).toContain('COALESCE(reminder_count, 0)::int AS reminder_count');
  });

  it('optionalColumn refuses anything but plain identifiers', () => {
    expect(() => optionalColumn(new Set(), 'x; DROP TABLE invoices', 'text')).toThrow();
    expect(optionalColumn(new Set(['a']), 'a', 'text')).toBe('a');
    expect(optionalColumn(new Set(), 'a', 'text')).toBe('NULL::text AS a');
  });
});
