'use server';

import type { ActionResult } from '@/lib/action-result';
import { makeAccountingActions } from '@/lib/accounting/actions';

const expenses = makeAccountingActions('expenses');

/** Save the edited fields (accounting.edit). */
export async function saveBankInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.save(id, previous, formData);
}

/** Clear the duplicate mark (accounting.edit). */
export async function clearBankDuplicate(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.clearDuplicate(id, previous, formData);
}

/** Void with a reason (accounting.void). */
export async function voidBankInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.void(id, previous, formData);
}

/** Undo a void (accounting.void). */
export async function restoreBankInvoice(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.restore(id, previous, formData);
}

/** Hard delete after the user typed DELETE (accounting.delete), then redirect to /bank. */
export async function deleteBankInvoiceAction(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.deleteFromDetail(id, previous, formData);
}
