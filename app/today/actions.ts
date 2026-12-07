'use server';

// Server actions of the call log (Today list and the "Calls" section of a customer page). They return the
// error instead of throwing it: in production Next.js replaces the message of a thrown error with a generic
// text, so the operator would never see what went wrong.

import { revalidatePath } from 'next/cache';
import { publicErrorMessage, UserFacingError } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { forgetTodayCount } from '@/lib/nav-counts';
import { requirePermission } from '@/lib/session-server';
import { logContact, undoContact } from '@/lib/today';
import { parseContactInput, type ContactOutcome } from '@/lib/today-logic';
import { UNDO_TOO_LATE_TEXT } from '../components/today/format';

export type LogContactInput = {
  customerKey: string;
  outcome: string;
  note?: string | null;
  /** 'YYYY-MM-DD', only for the outcome 'snoozed'. */
  snoozeUntil?: string | null;
};

export type LogContactResult =
  | { ok: true; id: number; customerKey: string; outcome: ContactOutcome; hideUntil: string }
  | { ok: false; error: string };

/** alreadyUndone: the call was not there any more (undone before, e.g. in another tab): nothing to do. */
export type UndoContactResult = { ok: true; alreadyUndone?: boolean } | { ok: false; error: string };

function revalidateCallPages() {
  forgetTodayCount();
  revalidatePath('/today');
  revalidatePath('/sales');
  // The customer page key may be a code, an e-mail or a name: refresh every customer page.
  revalidatePath('/customers/[key]', 'page');
}

/** Logs what happened on a call. Needs sales.contact; the input is checked with parseContactInput. */
export async function logContactAction(input: LogContactInput): Promise<LogContactResult> {
  let result: LogContactResult;
  try {
    const user = await requirePermission('sales.contact');
    const today = todayIso();
    const raw = input && typeof input === 'object' ? input : ({} as LogContactInput);
    const parsed = parseContactInput(
      { customerKey: raw.customerKey, outcome: raw.outcome, note: raw.note, snoozeUntil: raw.snoozeUntil },
      today,
    );
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const logged = await logContact({ ...parsed.value, createdBy: user.username, today });
    result = { ok: true, id: logged.id, customerKey: logged.customerKey, outcome: logged.outcome, hideUntil: logged.hideUntil };
  } catch (error) {
    return { ok: false, error: publicErrorMessage(error, 'Could not save the call', 'action log contact') };
  }
  revalidateCallPages();
  return result;
}

/** Undoes a call the same user logged within the last TODAY_RULES.undoMinutes minutes. */
export async function undoContactAction(id: number): Promise<UndoContactResult> {
  try {
    const user = await requirePermission('sales.contact');
    const contactId = Number(id);
    if (!Number.isSafeInteger(contactId) || contactId <= 0) throw new UserFacingError('Unknown call. Refresh the page.');
    const { outcome } = await undoContact(contactId, user.username);
    if (outcome === 'gone') {
      // Already undone (this tab, another tab or a retry): the call is not logged, which is what was asked.
      revalidateCallPages();
      return { ok: true, alreadyUndone: true };
    }
    if (outcome !== 'undone') throw new UserFacingError(UNDO_TOO_LATE_TEXT, 409);
  } catch (error) {
    return { ok: false, error: publicErrorMessage(error, 'Could not undo the call', 'action undo contact') };
  }
  revalidateCallPages();
  return { ok: true };
}
