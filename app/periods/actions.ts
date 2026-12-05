'use server';

import { revalidatePath } from 'next/cache';

import { actionOk, runAction, type ActionResult } from '@/lib/action-result';
import { lockPeriod, unlockPeriod } from '@/lib/periods';
import { actorFor, requirePermission } from '@/lib/session-server';

function revalidate() {
  revalidatePath('/periods');
  revalidatePath('/tax');
  revalidatePath('/tax/invoices');
  revalidatePath('/bank');
}

/** Lock a quarter (accounting.lock), with an optional note. */
export async function lockPeriodAction(period: string, _previous: ActionResult | null, formData: FormData) {
  return runAction(
    async () => {
      const user = await requirePermission('accounting.lock');
      const note = formData.get('note');
      await lockPeriod(period, actorFor(user), typeof note === 'string' ? note : '');
      revalidate();
      return actionOk(`${period} locked.`);
    },
    'Could not lock the period',
    `period lock ${period}`,
  );
}

/** Unlock a quarter (accounting.lock). */
export async function unlockPeriodAction(period: string, _previous: ActionResult | null, _formData: FormData) {
  return runAction(
    async () => {
      const user = await requirePermission('accounting.lock');
      await unlockPeriod(period, actorFor(user));
      revalidate();
      return actionOk(`${period} unlocked.`);
    },
    'Could not unlock the period',
    `period unlock ${period}`,
  );
}
