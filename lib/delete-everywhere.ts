// Goods / Expense (accounting) record deletion through n8n.
//
// This contract is deliberately SEPARATE from the customer-invoice delete
// (lib/n8n.ts -> callDeleteInvoice). Both used to share N8N_DELETE_INVOICE_WEBHOOK_URL,
// but the receiver there ("CRM Delete Main Invoice v4") only accepts
// {invoice_number, confirm} and only deletes from `invoices`, so every Goods/Expense
// delete was rejected with HTTP 400.
//
// Receiver: n8n workflow "CRM Delete Accounting Record v1"
//   POST {N8N_ACCOUNTING_DELETE_WEBHOOK_URL | N8N_BASE_URL + /webhook/crm-delete-accounting-record}
//   header X-CRM-Token: N8N_WEBHOOK_TOKEN
//   body   {kind: 'goods'|'expense', route: 'current'|'bank', id, dedupe_key, confirm: id}
//   reply  {ok: true, ...} | {ok: false, error}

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
  error?: string;
};

const ACCOUNTING_DELETE_PATH = '/webhook/crm-delete-accounting-record';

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

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CRM-Token': token,
    },
    body: JSON.stringify({
      kind: route === 'bank' ? 'expense' : 'goods',
      route,
      id,
      dedupe_key: dedupeKey,
      confirm: String(id),
    }),
    cache: 'no-store',
  });

  const text = await response.text();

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

  return result;
}
