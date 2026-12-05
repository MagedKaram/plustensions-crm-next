// One implementation of list / get / edit / void / delete / export for both accounting kinds.
// lib/tax.ts and lib/bank.ts keep their old exported names as thin wrappers around these.
//
// Write paths (updateRecordFields, clearDuplicate, voidRecord, restoreRecord, deleteRecord) all
// refuse when the record's invoice_date (and a new invoice_date) falls in a locked quarter
// (lib/periods.ts), and write an audit row (lib/audit.ts) after the change.

import type { QueryResultRow } from 'pg';

import { recordAudit } from '../audit';
import { deleteInvoiceEverywhere } from '../delete-everywhere';
import { UserFacingError } from '../errors';
import { assertDatesUnlocked } from '../periods';

import { getRecordColumns } from './columns';
import { diffPatch, isoDateValue, totalMismatch, totalMismatchMessage, type FieldChange } from './fields';
import { accountingKind, type AccountingKind, type AccountingKindConfig } from './kinds';
import { clampPage, pageWindow, type Paging } from './paging';
import {
  buildClearDuplicateQuery,
  buildExportQuery,
  buildGetQuery,
  buildListQuery,
  buildListSummaryQuery,
  buildRestoreQuery,
  buildUndatedCountQuery,
  buildUpdateQuery,
  buildVoidQuery,
  EDITABLE_FIELDS,
  type ListPage,
  type RecordFilters,
  type RecordPatch,
} from './sql';

export type AccountingRecord = QueryResultRow & Record<string, unknown>;

type KindArg = AccountingKind | AccountingKindConfig;

/** One list page without a count (kept for the old getTaxInvoices / getBankInvoices names). */
export async function listRecords(kind: KindArg, filters: RecordFilters, page?: ListPage) {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const { text, params } = buildListQuery(cfg, filters, page, columns);
  return cfg.query<AccountingRecord>(text, params);
}

export type ListSummaryRow = {
  currency: string;
  count: number;
  bookable_count: number;
  bookable_total: string;
  /** Duplicate / manual review rows that are not voided. */
  other_count: number;
  other_total: string;
  /** Voided rows (only matched when "Show voided" is on); never part of the totals above. */
  voided_count: number;
  voided_total: string;
};

export type RecordPage = {
  rows: AccountingRecord[];
  /** Rows matching the filters (all pages). */
  total: number;
  /** The page actually shown (clamped to the last page). */
  page: number;
  pageSize: number;
  /** Per-currency totals of every row matching the filters. */
  summary: ListSummaryRow[];
  columns: ReadonlySet<string>;
};

/** One page of the list with the total count and per-currency totals of all matching rows. */
export async function listRecordPage(kind: KindArg, filters: RecordFilters, paging: Paging): Promise<RecordPage> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const summaryQuery = buildListSummaryQuery(cfg, filters, columns);
  const summary = await cfg.query<ListSummaryRow>(summaryQuery.text, summaryQuery.params);
  const total = summary.reduce((sum, row) => sum + Number(row.count || 0), 0);
  const page = clampPage(paging.page, total, paging.pageSize);

  const rows = total
    ? await (() => {
        const q = buildListQuery(cfg, filters, pageWindow({ page, pageSize: paging.pageSize }), columns);
        return cfg.query<AccountingRecord>(q.text, q.params);
      })()
    : [];

  return { rows, total, page, pageSize: paging.pageSize, summary, columns };
}

/** Records without an invoice date (not voided). */
export async function countUndated(kind: KindArg): Promise<number> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const { text, params } = buildUndatedCountQuery(cfg, columns);
  const rows = await cfg.query<{ count: number }>(text, params);
  return Number(rows[0]?.count || 0);
}

/** One full row by id, or null. */
export async function getRecord(kind: KindArg, id: number) {
  const cfg = accountingKind(kind);
  const { text, params } = buildGetQuery(cfg, id);
  const rows = await cfg.query<AccountingRecord>(text, params);
  return rows[0] || null;
}

/** Every row matching the filters, EXPORT_COLUMNS only (CSV export, no LIMIT). */
export async function getExportRows(kind: KindArg, filters: RecordFilters = {}) {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const { text, params } = buildExportQuery(cfg, filters, columns);
  return cfg.query<AccountingRecord>(text, params);
}

function assertValidId(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new UserFacingError('Invalid record id.');
  }
}

async function loadExisting(cfg: AccountingKindConfig, id: number) {
  assertValidId(id);
  const record = await getRecord(cfg, id);
  if (!record) throw new UserFacingError(`${cfg.labels.sentence} not found.`, 404);
  return record;
}

/** True when the row is voided (only possible after migration 002). */
export function isVoided(record: Record<string, unknown>): boolean {
  return record.voided_at !== null && record.voided_at !== undefined && record.voided_at !== '';
}

/**
 * Throws 409 when a guarded UPDATE (... RETURNING id) matched no row: another user voided,
 * restored or deleted the record between our read and our write. Nothing is audited then.
 */
function assertUpdated(cfg: AccountingKindConfig, rows: readonly unknown[]) {
  if (!rows.length) {
    throw new UserFacingError(
      `This ${cfg.labels.lower} was changed by someone else in the meantime. Reload the page and try again.`,
      409,
    );
  }
}

function refuseVoided(cfg: AccountingKindConfig, record: Record<string, unknown>) {
  if (isVoided(record)) {
    throw new UserFacingError(`This ${cfg.labels.lower} is voided. Restore it before changing it.`, 409);
  }
}

/**
 * Sets the patched fields that exist in the table (plus updated_at when present). Throws when the
 * column probe finds none of them, so a save never silently writes nothing. No lock or audit
 * check: kept for the old updateTaxInvoice / updateBankInvoice names; the CRM uses
 * updateRecordFields.
 */
export async function updateRecord(kind: KindArg, id: number, patch: RecordPatch) {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const query = buildUpdateQuery(cfg, id, patch, columns);

  if (!query) {
    throw new UserFacingError(
      `${cfg.labels.sentence} could not be saved: the ${cfg.table} table has none of the editable columns (${EDITABLE_FIELDS.join(', ')}).`,
      500,
    );
  }

  await cfg.query(query.text, query.params);
}

export type UpdateOutcome = {
  /** Changed fields (old -> new); empty when nothing changed and nothing was written. */
  changes: Record<string, FieldChange>;
  /** Total check warning on the saved values, or null. */
  warning: string | null;
};

/**
 * Edit from the detail page: writes only fields that changed, refuses voided records and locked
 * quarters (old and new invoice_date), audits the change ('edit', details.changes).
 */
export async function updateRecordFields(
  kind: KindArg,
  id: number,
  patch: RecordPatch,
  actor: string,
): Promise<UpdateOutcome> {
  const cfg = accountingKind(kind);
  const record = await loadExisting(cfg, id);
  refuseVoided(cfg, record);

  const changes = diffPatch(record, patch);
  const merged = { ...record, ...patch };
  const check = totalMismatch(merged);
  const warning = check ? totalMismatchMessage(check) : null;

  if (!Object.keys(changes).length) {
    return { changes, warning };
  }

  await assertDatesUnlocked([record.invoice_date, merged.invoice_date]);

  const changedPatch: RecordPatch = {};
  for (const field of Object.keys(changes)) changedPatch[field] = patch[field];

  const columns = await getRecordColumns(cfg);
  const query = buildUpdateQuery(cfg, id, changedPatch, columns);
  if (!query) {
    throw new UserFacingError(`${cfg.labels.sentence} could not be saved: none of the changed fields exist in the table.`, 500);
  }
  assertUpdated(cfg, await cfg.query(query.text, query.params));

  await recordAudit(cfg.auditArea, id, 'edit', actor, warning ? { changes, warning } : { changes });

  return { changes, warning };
}

/** True when the record counts as a duplicate (status or is_duplicate flag). */
export function isDuplicateRecord(cfg: AccountingKindConfig, record: Record<string, unknown>): boolean {
  return record.status === 'duplicate' || (cfg.hasIsDuplicate && record.is_duplicate === true);
}

/** "Clear duplicate": is_duplicate = false, status 'duplicate' -> 'success'. Audited. */
export async function clearDuplicate(kind: KindArg, id: number, actor: string): Promise<void> {
  const cfg = accountingKind(kind);
  const record = await loadExisting(cfg, id);
  refuseVoided(cfg, record);

  if (!isDuplicateRecord(cfg, record)) {
    throw new UserFacingError(`This ${cfg.labels.lower} is not marked as a duplicate.`, 409);
  }

  await assertDatesUnlocked([record.invoice_date]);

  const columns = await getRecordColumns(cfg);
  const query = buildClearDuplicateQuery(cfg, id, columns);
  assertUpdated(cfg, await cfg.query(query.text, query.params));

  const details: Record<string, unknown> = {
    status: { from: record.status ?? null, to: record.status === 'duplicate' ? 'success' : record.status ?? null },
  };
  if (columns.has('is_duplicate')) details.is_duplicate = { from: record.is_duplicate ?? null, to: false };
  await recordAudit(cfg.auditArea, id, 'clear_duplicate', actor, { changes: details });
}

/** Soft delete. Needs migration 002 (voided_at). Audited with the reason. */
export async function voidRecord(kind: KindArg, id: number, reason: string, actor: string): Promise<void> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  if (!columns.has('voided_at')) {
    throw new UserFacingError('Voiding needs database migration 002 (voided_at column). Apply it first.', 409);
  }

  const cleanReason = reason.trim();
  if (!cleanReason) throw new UserFacingError('Give a reason for voiding this record.');
  if (cleanReason.length > 500) throw new UserFacingError('The reason is too long (max 500 characters).');

  const record = await loadExisting(cfg, id);
  if (isVoided(record)) throw new UserFacingError(`This ${cfg.labels.lower} is already voided.`, 409);

  await assertDatesUnlocked([record.invoice_date]);

  const query = buildVoidQuery(cfg, id, actor, cleanReason, columns);
  assertUpdated(cfg, await cfg.query(query.text, query.params));

  await recordAudit(cfg.auditArea, id, 'void', actor, { reason: cleanReason });
}

/** Undo a void. Audited ('unvoid'). */
export async function restoreRecord(kind: KindArg, id: number, actor: string): Promise<void> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  if (!columns.has('voided_at')) {
    throw new UserFacingError('Voiding needs database migration 002 (voided_at column). Apply it first.', 409);
  }

  const record = await loadExisting(cfg, id);
  if (!isVoided(record)) throw new UserFacingError(`This ${cfg.labels.lower} is not voided.`, 409);

  await assertDatesUnlocked([record.invoice_date]);

  const query = buildRestoreQuery(cfg, id, columns);
  assertUpdated(cfg, await cfg.query(query.text, query.params));

  await recordAudit(cfg.auditArea, id, 'unvoid', actor, {
    was_voided_by: record.voided_by ?? null,
    was_void_reason: record.void_reason ?? null,
  });
}

/**
 * Deletes the record everywhere (database row and Drive file) through the n8n accounting delete
 * flow. Refused in a locked quarter. The row's dedupe_key is sent with the id so the receiver can
 * refuse to delete a different row (ids are per-table sequences); `actor` goes along for its audit.
 */
export async function deleteRecord(kind: KindArg, id: number, actor?: string) {
  const cfg = accountingKind(kind);
  assertValidId(id);

  const record = await getRecord(cfg, id);
  if (!record) {
    throw new UserFacingError(`${cfg.labels.sentence} not found`, 404);
  }

  await assertDatesUnlocked([record.invoice_date]);

  // SELECT * already carries dedupe_key.
  const result = await deleteInvoiceEverywhere(id, cfg.deleteRoute, String(record.dedupe_key || ''), actor);

  // Accounting delete v2 inserts its own crm_audit_log row in the same statement as the DELETE and
  // reports it as audit_rows; only a v1 receiver (no audit_rows) needs the CRM-side row.
  const flowAudited = Number(result?.audit_rows ?? 0) >= 1;
  if (actor && !flowAudited) {
    await recordAudit(cfg.auditArea, id, 'delete', actor, {
      invoice_number: record.invoice_number ?? null,
      company_name: record.company_name ?? null,
      invoice_date: isoDateValue(record.invoice_date),
    });
  }

  return result;
}
