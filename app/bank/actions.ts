'use server';

import type { ActionResult } from '@/lib/action-result';
import { makeAccountingActions } from '@/lib/accounting/actions';

const expenses = makeAccountingActions('expenses');

/** List row hard delete (accounting.delete); revalidates /bank and /periods. */
export async function deleteExpenseInvoiceAction(id: number, previous: ActionResult | null, formData: FormData) {
  return expenses.deleteFromList(id, previous, formData);
}
