'use server';

import type { ActionResult } from '@/lib/action-result';
import { makeAccountingActions } from '@/lib/accounting/actions';

const goods = makeAccountingActions('goods');

/** List row hard delete (accounting.delete); revalidates /tax, /tax/invoices and /periods. */
export async function deleteGoodsInvoiceAction(id: number, previous: ActionResult | null, formData: FormData) {
  return goods.deleteFromList(id, previous, formData);
}
