'use server';

import { revalidatePath } from 'next/cache';
import { setAccountantHandoff } from '@/lib/accountant';
import { publicErrorMessage, UserFacingError } from '@/lib/errors';
import { recordInvoiceEvent } from '@/lib/events';
import { assertSession } from '@/lib/session-server';

export type HandoffResult = { ok: true } | { ok: false; error: string };

// Returns the error instead of throwing it: in production Next.js replaces the message of an error
// thrown from a server action with a generic text, so the operator would never see what went wrong.
export async function setHandoffAction(invoiceNumber: string, handedOver: boolean): Promise<HandoffResult> {
  try {
    await assertSession();

    const invoice = String(invoiceNumber || '').trim();
    if (!invoice) throw new UserFacingError('invoice_number is required');

    const changed = await setAccountantHandoff(invoice, handedOver);
    if (changed) {
      await recordInvoiceEvent(invoice, handedOver ? 'accountant_handoff' : 'accountant_handoff_undone');
    }
  } catch (error) {
    // Crafted text stays; raw DB errors become a reference id (logged on the server).
    return { ok: false, error: publicErrorMessage(error, 'Could not save the change', 'action accountant handoff') };
  }
  revalidatePath('/accountant');
  return { ok: true };
}
