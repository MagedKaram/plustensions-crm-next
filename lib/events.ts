import { query } from './db';

/**
 * Writes one row to invoice_events (created by migration 001_phase1). Best effort: an audit
 * write must never break the action itself, so a missing table or a DB error is ignored.
 *
 * `actor` says who did it: 'crm:<username>' (use actorFor(user) from lib/session-server.ts),
 * or plain 'crm' when the user is unknown. The source column stays 'crm'.
 */
export async function recordInvoiceEvent(
  invoiceNumber: string,
  eventType: string,
  details: Record<string, unknown> = {},
  actor = 'crm',
) {
  if (!invoiceNumber || !eventType) return;
  try {
    await query(
      `INSERT INTO invoice_events (invoice_number, event_type, source, actor, details)
       VALUES ($1, $2, 'crm', $3, $4::jsonb)`,
      [invoiceNumber, eventType, String(actor || 'crm').slice(0, 200), JSON.stringify(details ?? {})],
    );
  } catch {
    // Audit is best effort (for example before the migration has run).
  }
}
