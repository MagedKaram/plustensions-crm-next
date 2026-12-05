// Server-action bodies for the Goods and Expenses pages, one factory per kind. The 'use server'
// files under app/tax/invoices and app/bank export thin async wrappers around these (a
// 'use server' module may only export async functions, so the factory lives here).
//
// Every action: (id, previousState, formData) -> ActionResult, for useActionState. Errors are
// returned, never thrown (runAction); permission checks run first (requirePermission). Period
// locks, void state and the audit trail are handled in records.ts. redirect() stays outside
// runAction (it throws NEXT_REDIRECT).

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { actionError, actionOk, runAction, type ActionResult } from '../action-result';
import { UserFacingError } from '../errors';
import { actorFor, requirePermission } from '../session-server';

import { getRecordColumns } from './columns';
import { parseRecordForm } from './fields';
import { accountingKind, type AccountingKind, type AccountingKindConfig } from './kinds';
import { clearDuplicate, deleteRecord, getRecord, restoreRecord, updateRecordFields, voidRecord } from './records';

export type RecordAction = (id: number, previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export type AccountingActions = {
  /** Detail page "Save changes": extracted fields, status, notes, review reason. */
  save: RecordAction;
  /** Detail page "Clear duplicate". */
  clearDuplicate: RecordAction;
  /** Detail page "Void" (form field void_reason). */
  void: RecordAction;
  /** Detail page "Restore". */
  restore: RecordAction;
  /** Detail page danger zone: requires the text DELETE, then redirects to the list. */
  deleteFromDetail: RecordAction;
  /** List page row delete button. */
  deleteFromList: RecordAction;
};

function assertId(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new UserFacingError('Invalid invoice ID');
  }
}

/** Form value as text, or null when the form did not send the field. */
export function formText(formData: FormData, name: string): string | null {
  if (!formData.has(name)) return null;
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

function revalidateRecord(cfg: AccountingKindConfig, id: number) {
  for (const path of cfg.deleteRevalidatePaths) revalidatePath(path);
  revalidatePath(cfg.listPath);
  revalidatePath(cfg.detailPath(id));
}

export function makeAccountingActions(kind: AccountingKind): AccountingActions {
  const cfg = accountingKind(kind);
  const context = (action: string, id: number) => `${cfg.kind} ${action} ${id}`;

  return {
    async save(id, _previous, formData) {
      return runAction(
        async () => {
          const user = await requirePermission('accounting.edit');
          assertId(id);

          const [columns, stored] = await Promise.all([getRecordColumns(cfg), getRecord(cfg, id)]);
          if (!stored) throw new UserFacingError(`${cfg.labels.sentence} not found.`, 404);
          // Fields still holding their stored value are skipped (not validated, not written).
          const { patch, errors } = parseRecordForm((name) => formText(formData, name), columns, stored);
          if (errors.length) return actionError(errors.join(' '));
          if (!Object.keys(patch).length) return actionOk('Nothing changed.');

          const { changes, warning } = await updateRecordFields(cfg, id, patch, actorFor(user));
          const changed = Object.keys(changes).length;

          if (changed) revalidateRecord(cfg, id);

          const base = changed ? `Saved (${changed} field${changed === 1 ? '' : 's'} changed).` : 'Nothing changed.';
          return actionOk(warning ? `${base} Warning: ${warning}` : base);
        },
        'Could not save the record',
        context('save', id),
      );
    },

    async clearDuplicate(id) {
      return runAction(
        async () => {
          const user = await requirePermission('accounting.edit');
          assertId(id);
          await clearDuplicate(cfg, id, actorFor(user));
          revalidateRecord(cfg, id);
          return actionOk('Duplicate mark cleared.');
        },
        'Could not clear the duplicate mark',
        context('clear-duplicate', id),
      );
    },

    async void(id, _previous, formData) {
      return runAction(
        async () => {
          const user = await requirePermission('accounting.void');
          assertId(id);
          await voidRecord(cfg, id, formText(formData, 'void_reason') ?? '', actorFor(user));
          revalidateRecord(cfg, id);
          return actionOk(`${cfg.labels.sentence} voided. It no longer counts in totals or exports.`);
        },
        'Could not void the record',
        context('void', id),
      );
    },

    async restore(id) {
      return runAction(
        async () => {
          const user = await requirePermission('accounting.void');
          assertId(id);
          await restoreRecord(cfg, id, actorFor(user));
          revalidateRecord(cfg, id);
          return actionOk(`${cfg.labels.sentence} restored.`);
        },
        'Could not restore the record',
        context('restore', id),
      );
    },

    async deleteFromDetail(id, _previous, formData) {
      const result = await runAction(
        async () => {
          const user = await requirePermission('accounting.delete');
          assertId(id);

          const confirmation = (formText(formData, 'delete_confirmation') ?? '').trim();
          if (confirmation !== 'DELETE') {
            return actionError('Type DELETE to confirm invoice deletion.');
          }

          await deleteRecord(cfg, id, actorFor(user));
          for (const path of cfg.deleteRevalidatePaths) revalidatePath(path);
          revalidatePath(cfg.listPath);
        },
        'Could not delete the record',
        context('delete', id),
      );

      if (result.ok) redirect(cfg.listPath);
      return result;
    },

    async deleteFromList(id) {
      return runAction(
        async () => {
          const user = await requirePermission('accounting.delete');
          assertId(id);
          await deleteRecord(cfg, id, actorFor(user));
          for (const path of cfg.deleteRevalidatePaths) revalidatePath(path);
          revalidatePath(cfg.listPath);
          return actionOk('Deleted.');
        },
        'Could not delete the record',
        context('delete', id),
      );
    },
  };
}
