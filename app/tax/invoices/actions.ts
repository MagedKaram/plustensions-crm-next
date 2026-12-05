'use server';

import { revalidatePath } from 'next/cache';
import { UserFacingError } from '@/lib/errors';
import { assertSession } from '@/lib/session-server';
import { deleteTaxInvoice } from '@/lib/tax';

export async function deleteGoodsInvoiceAction(
  id: number,
  _formData: FormData,
) {
  await assertSession();

  if (!Number.isInteger(id) || id <= 0) {
    throw new UserFacingError('Invalid invoice ID');
  }

  await deleteTaxInvoice(id);

  revalidatePath('/tax');
  revalidatePath('/tax/invoices');
}
