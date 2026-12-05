'use server';

import type { ActionResult } from '@/lib/action-result';
import { makeAccountingActions } from '@/lib/accounting/actions';

const goods = makeAccountingActions('goods');

/** Save the edited fields (accounting.edit). */
export async function saveTaxInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.save(id, previous, formData);
}

/** Clear the duplicate mark (accounting.edit). */
export async function clearTaxDuplicate(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.clearDuplicate(id, previous, formData);
}

/** Void with a reason (accounting.void). */
export async function voidTaxInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.void(id, previous, formData);
}

/** Undo a void (accounting.void). */
export async function restoreTaxInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.restore(id, previous, formData);
}

/** Hard delete after the user typed DELETE (accounting.delete), then redirect to /tax/invoices. */
export async function deleteTaxInvoiceAction(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.deleteFromDetail(id, previous, formData);
}
