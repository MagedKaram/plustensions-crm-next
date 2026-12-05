// Goods / Expense (accounting) record deletion through n8n.
//
// This contract is deliberately SEPARATE from the customer-invoice delete
// (lib/n8n.ts -> callDeleteInvoice). Both used to share N8N_DELETE_INVOICE_WEBHOOK_URL,
// but the customer-invoice receiver ("CRM Delete Main Invoice", now v7) only accepts
// {invoice_number, confirm} and only deletes from `invoices`, so every Goods/Expense
// delete was rejected with HTTP 400.
//
// Receiver: n8n workflow "CRM Delete Accounting Record v2" (v1 accepts the same body)
//   POST {N8N_ACCOUNTING_DELETE_WEBHOOK_URL | N8N_BASE_URL + /webhook/crm-delete-accounting-record}
//   header X-CRM-Token: N8N_WEBHOOK_TOKEN
//   body   {kind: 'goods'|'expense', route: 'current'|'bank', id, dedupe_key, confirm: id, actor?}
//          actor = 'crm:<username>' (audit; accounting delete v2 records it, v1 ignores it)
//   timeout 60 s (DELETE_TIMEOUT_MS)
//   reply  {ok: true, ..., audit_rows?} | {ok: false, error}
//          audit_rows = crm_audit_log rows v2 inserted atomically with the DELETE (v1 sends none);
//          the parsed reply is returned with audit_rows normalised to a number (auditRowsOf), so
//          deleteRecord writes the CRM-side audit row only for a v1 receiver.

import { UserFacingError } from './errors';

export type DeleteInvoiceRoute =
  | 'current'
  | 'bank';

export type DeleteEverywhereResult = {
  ok: boolean;
  type?: string;
  kind?: string;
  route?: string;
  id?: number;
  drive_deleted?: boolean;
  database_deleted?: boolean;
  /** crm_audit_log rows the flow wrote with the DELETE (accounting delete v2); 0 from v1. */
  audit_rows?: number;
  error?: string;
};

/**
 * How many audit rows the flow reported (`audit_rows` as a number or numeric text, e.g. a Postgres
 * count); 0 when absent or unreadable (accounting delete v1 sends none).
 */
export function auditRowsOf(result: { audit_rows?: unknown } | null | undefined): number {
  const raw = result?.audit_rows;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

const ACCOUNTING_DELETE_PATH = '/webhook/crm-delete-accounting-record';

/** How long to wait for the n8n delete flow before giving up. */
export const DELETE_TIMEOUT_MS = 60_000;

/** JSON body sent to the accounting delete flow. Pure, so tests can check it. */
export function deleteRequestBody(id: number, route: DeleteInvoiceRoute, dedupeKey: string, actor?: string) {
  return {
    kind: route === 'bank' ? 'expense' : 'goods',
    route,
    id,
    dedupe_key: dedupeKey,
    confirm: String(id),
    ...(actor ? { actor } : {}),
  };
}

/** True for the error fetch / body reading throw when the AbortSignal timeout fires. */
export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('name' in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function accountingDeleteUrl() {
  const direct = process.env.N8N_ACCOUNTING_DELETE_WEBHOOK_URL?.trim();
  if (direct) return direct;
  const baseUrl = process.env.N8N_BASE_URL?.trim().replace(/\/+$/, '');
  return baseUrl ? baseUrl + ACCOUNTING_DELETE_PATH : '';
}

export async function deleteInvoiceEverywhere(
  id: number,
  route: DeleteInvoiceRoute,
  dedupeKey: string,
  actor?: string,
): Promise<DeleteEverywhereResult> {
  const webhookUrl = accountingDeleteUrl();
  const token = process.env.N8N_WEBHOOK_TOKEN?.trim();

  if (!webhookUrl) {
    throw new UserFacingError(
      'N8N_ACCOUNTING_DELETE_WEBHOOK_URL (or N8N_BASE_URL) is not configured',
      500,
    );
  }

  if (!token) {
    throw new UserFacingError('N8N_WEBHOOK_TOKEN is not configured', 500);
  }

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new UserFacingError('Invalid record id', 400);
  }

  if (!dedupeKey) {
    throw new UserFacingError('Record has no dedupe_key; refusing to delete by id alone', 409);
  }

  let response: Response;
  let text: string;

  // The timeout signal also covers reading the body, so both awaits map a timeout to the same
  // clear message (n8n may send headers and then stall).
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CRM-Token': token,
      },
      body: JSON.stringify(deleteRequestBody(id, route, dedupeKey, actor)),
      cache: 'no-store',
      signal: AbortSignal.timeout(DELETE_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new UserFacingError(
        'The delete flow did not answer within 60 seconds. Reload the page to check whether the record is gone before trying again.',
        504,
      );
    }
    throw error;
  }

  let result: DeleteEverywhereResult;

  try {
    result = text ? JSON.parse(text) : { ok: response.ok };
  } catch {
    // Not the workflow's JSON reply (proxy page, n8n error text): log it, do not show it.
    throw new Error(
      `Delete failed with status ${response.status}: ${text ? text.slice(0, 300) : 'Invalid response from n8n'}`,
    );
  }

  if (!response.ok || !result?.ok) {
    // {ok: false, error} is the workflow's own text for the operator.
    throw new UserFacingError(
      (typeof result?.error === 'string' && result.error) || `Delete failed with status ${response.status}`,
      502,
    );
  }

  return { ...result, audit_rows: auditRowsOf(result) };
}
