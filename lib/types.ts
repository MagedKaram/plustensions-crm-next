import type { QueryResultRow } from 'pg';

// node-postgres returns timestamptz/date columns as JS Date objects, not strings.
export type DbTimestamp = string | Date;

export type InvoiceStatus = 'pending' | 'paid' | 'failed' | 'manual_review' | string;

export type Invoice = QueryResultRow & {
  invoice_number: string;
  customer_name: string | null;
  customer_code: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  total: string | number | null;
  currency: string | null;
  status: InvoiceStatus | null;
  invoice_date: DbTimestamp | null;
  due_date: DbTimestamp | null;
  mollie_checkout: string | null;
  drive_file_url: string | null;
  drive_file_id: string | null;
  customer_folder_id: string | null;
  payment_link_expires_at: DbTimestamp | null;
  sent_at: DbTimestamp | null;
  reminder_count: number | null;
  last_customer_reminder_at: DbTimestamp | null;
  next_admin_reminder_at: DbTimestamp | null;
  /** true when the invoice was saved without a customer e-mail (no e-mail, no payment link sent). */
  no_email?: boolean | null;
  /** 'YYYY-MM-DD': due_date, else invoice_date + payment term, else Amsterdam day of sent_at + term (to_char, no TZ shift). */
  effective_due_date?: string | null;
  /** pending and past the effective due date (Europe/Amsterdam calendar day). */
  is_overdue?: boolean | null;
  /** whole days past the effective due date; 0 when not overdue. */
  days_overdue?: number | null;
};

export type Customer = QueryResultRow & {
  customer_code: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_folder_id: string | null;
  invoice_count: number;
  pending_count: number;
  paid_count: number;
  total_pending: string | number | null;
};
