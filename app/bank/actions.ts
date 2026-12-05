'use server';

import {
  revalidatePath,
} from 'next/cache';

import {
  deleteBankInvoice,
} from '@/lib/bank';

import {
  UserFacingError,
} from '@/lib/errors';

import {
  assertSession,
} from '@/lib/session-server';

export async function deleteExpenseInvoiceAction(
  id: number,
  _formData: FormData,
) {
  await assertSession();

  if (
    !Number.isInteger(id) ||
    id <= 0
  ) {
    throw new UserFacingError(
      'Invalid invoice ID',
    );
  }

  await deleteBankInvoice(id);

  revalidatePath('/bank');
}
