import { query } from './db';

/**
 * Writes one row to invoice_events (created by migration 001_phase1). Best effort: an audit
 * write must never break the action itself, so a missing table or a DB error is ignored.
 */
export async function recordInvoiceEvent(
  invoiceNumber: string,
  eventType: string,
  details: Record<string, unknown> = {},
) {
  if (!invoiceNumber || !eventType) return;
  try {
    await query(
      `INSERT INTO invoice_events (invoice_number, event_type, source, actor, details)
       VALUES ($1, $2, 'crm', 'crm', $3::jsonb)`,
      [invoiceNumber, eventType, JSON.stringify(details)],
    );
  } catch {
    // Audit is best effort (for example before the migration has run).
  }
}
