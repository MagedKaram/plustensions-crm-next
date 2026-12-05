'use server';

import { revalidatePath } from 'next/cache';
import { setAccountantHandoff } from '@/lib/accountant';
import { type ActionResult } from '@/lib/action-result';
import { publicErrorMessage, UserFacingError } from '@/lib/errors';
import { recordInvoiceEvent } from '@/lib/events';
import { actorFor, requirePermission } from '@/lib/session-server';

export type HandoffResult = ActionResult;

// Returns the error instead of throwing it: in production Next.js replaces the message of an error
// thrown from a server action with a generic text, so the operator would never see what went wrong.
export async function setHandoffAction(invoiceNumber: string, handedOver: boolean): Promise<HandoffResult> {
  let invoice = '';
  try {
    const user = await requirePermission('accountant.handoff');

    invoice = String(invoiceNumber || '').trim();
    if (!invoice) throw new UserFacingError('invoice_number is required');

    const changed = await setAccountantHandoff(invoice, Boolean(handedOver));
    if (!changed) {
      throw new UserFacingError(`Invoice ${invoice} is not pending any more. Refresh the page.`, 409);
    }
    await recordInvoiceEvent(invoice, handedOver ? 'accountant_handoff' : 'accountant_handoff_undone', {}, actorFor(user));
  } catch (error) {
    // Crafted text stays (including the 401/403 permission messages); raw DB errors become a reference id.
    return { ok: false, error: publicErrorMessage(error, 'Could not save the change', 'action accountant handoff') };
  }
  revalidatePath('/accountant');
  revalidatePath(`/invoices/${encodeURIComponent(invoice)}`);
  return { ok: true };
}
