'use client';

// Row actions of the goods / expenses lists: one visible button (the file in Drive, or the record
// when there is no file) and a "More" menu with the rest (open the record, delete). Delete asks in
// a dialog, then runs the row's server action (ActionResult); on success the list revalidates and
// the row is gone, an error stays in the dialog.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startTransition, useActionState, useState, type FormEvent } from 'react';

import { Dialog } from '../invoices/Dialog';
import { RowMenu, type RowMenuItem } from '../RowMenu';

import type { ActionResult } from '@/lib/action-result';

type DeleteAction = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

function DeleteDialog({
  action,
  title,
  message,
  onClose,
}: {
  action: DeleteAction;
  title: string;
  message: string;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action, null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <Dialog title={title} onClose={onClose} busy={pending}>
      <form onSubmit={onSubmit} aria-busy={pending}>
        <p className="danger-note">{message}</p>
        <div aria-live="polite">
          {state && !state.ok ? (
            <div className="alert danger" role="alert" style={{ marginBottom: 0 }}>
              {state.error}
            </div>
          ) : null}
        </div>
        <div className="modal-actions">
          <button className="btn ghost" type="button" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          <button className="btn danger" type="submit" disabled={pending}>
            {pending ? 'Deleting…' : 'Delete for good'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function RecordRowActions({
  detailHref,
  fileUrl,
  name,
  deleteAction,
  deleteTitle,
  deleteMessage,
}: {
  detailHref: string;
  fileUrl?: string | null;
  /** Names the row in labels, e.g. "goods invoice S1247". */
  name: string;
  /** Bound row delete action; left out when the role cannot delete. */
  deleteAction?: DeleteAction;
  deleteTitle?: string;
  deleteMessage?: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);

  const items: RowMenuItem[] = [];
  if (fileUrl) items.push({ key: 'open', label: 'Open details', onSelect: () => router.push(detailHref) });
  if (deleteAction) items.push({ key: 'delete', label: 'Delete…', danger: true, onSelect: () => setConfirming(true) });

  return (
    <div className="invoice-actions pt-row-actions">
      {fileUrl ? (
        <a className="btn small ghost" href={fileUrl} target="_blank" rel="noopener" aria-label={`Open the file of ${name} in Drive`}>
          File
        </a>
      ) : (
        <Link className="btn small ghost" href={detailHref} aria-label={`Open ${name}`}>
          Open
        </Link>
      )}
      {items.length ? <RowMenu label={`More actions for ${name}`} items={items} /> : null}
      {confirming && deleteAction ? (
        <DeleteDialog
          action={deleteAction}
          title={deleteTitle ?? 'Delete for good?'}
          message={deleteMessage ?? 'This cannot be undone.'}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}
