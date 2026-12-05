// Audit trail for everything that is not a customer invoice (those use invoice_events):
// accounting record edits / voids / deletes, period locks, user management.
// Table crm_audit_log (migration 002) in the main CRM database (DATABASE_URL).
//
// Best-effort: a failing audit write never blocks the change it describes. Before migration 002
// (no table) writes are skipped silently; any other failure is logged.

import { query } from './db';

export type AuditArea = 'goods' | 'expenses' | 'period_lock' | 'users';

export type AuditEntry = {
  id: string;
  area: string;
  entity_id: string | null;
  action: string;
  actor: string | null;
  details: Record<string, unknown> | null;
  created_at: Date | string;
};

/** Postgres "relation does not exist". */
export function isMissingTableError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === '42P01');
}

/** Writes one audit row. Returns false (and never throws) when it could not be written. */
export async function recordAudit(
  area: AuditArea,
  entityId: string | number | null,
  action: string,
  actor: string,
  details: Record<string, unknown> = {},
): Promise<boolean> {
  try {
    await query(
      `INSERT INTO crm_audit_log (area, entity_id, action, actor, details) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [area, entityId === null ? null : String(entityId), action, actor, JSON.stringify(details)],
    );
    return true;
  } catch (error) {
    if (!isMissingTableError(error)) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.error(`[crm-audit] could not write ${area}/${entityId}/${action}: ${detail}`);
    }
    return false;
  }
}

/** Latest audit rows of one entity, newest first ([] when the table is missing or unreachable). */
export async function listAudit(area: AuditArea, entityId: string | number, limit = 20): Promise<AuditEntry[]> {
  try {
    return await query<AuditEntry>(
      `SELECT id::text AS id, area, entity_id, action, actor, details, created_at
       FROM crm_audit_log
       WHERE area = $1 AND entity_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [area, String(entityId), Math.max(1, Math.min(100, Math.floor(limit)))],
    );
  } catch (error) {
    if (!isMissingTableError(error)) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.error(`[crm-audit] could not read ${area}/${entityId}: ${detail}`);
    }
    return [];
  }
}

/** Short human text of an audit row's details ('status: success -> duplicate; notes changed'). */
export function describeAuditDetails(details: Record<string, unknown> | null | undefined): string {
  if (!details || typeof details !== 'object') return '';
  const parts: string[] = [];
  const changes = details.changes;
  if (changes && typeof changes === 'object') {
    for (const [field, change] of Object.entries(changes as Record<string, unknown>)) {
      const c = (change || {}) as { from?: unknown; to?: unknown };
      const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : String(v));
      const long = String(c.from ?? '').length > 40 || String(c.to ?? '').length > 40;
      parts.push(long ? `${field} changed` : `${field}: ${show(c.from)} -> ${show(c.to)}`);
    }
  }
  for (const [key, value] of Object.entries(details)) {
    if (key === 'changes' || value === null || value === undefined || typeof value === 'object') continue;
    parts.push(`${key}: ${String(value)}`);
  }
  return parts.join('; ');
}
