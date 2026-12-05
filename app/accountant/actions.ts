'use server';

import { revalidatePath } from 'next/cache';
import { setAccountantHandoff } from '@/lib/accountant';
import { recordInvoiceEvent } from '@/lib/events';

export async function setHandoffAction(invoiceNumber: string, handedOver: boolean) {
  const invoice = String(invoiceNumber || '').trim();
  if (!invoice) throw new Error('invoice_number is required');

  const changed = await setAccountantHandoff(invoice, handedOver);
  if (changed) {
    await recordInvoiceEvent(invoice, handedOver ? 'accountant_handoff' : 'accountant_handoff_undone');
  }
  revalidatePath('/accountant');
}
