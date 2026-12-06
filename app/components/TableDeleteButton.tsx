'use client';

// Per-row delete button. Runs a server action returning ActionResult (useActionState): asks for
// confirmation in a dialog, disables itself while running and shows the error in the dialog
// (role=alert). On success the list revalidates and the row is gone.
// (The goods / expenses lists now use app/components/purchases/RecordRowActions.tsx.)

import { startTransition, useActionState, useState, type FormEvent } from 'react';

import { Dialog } from './invoices/Dialog';

import type { ActionResult } from '@/lib/action-result';

type Props = {
  action: (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  label?: string;
  /** Accessible name naming the row, e.g. "Delete goods invoice 2026-114". */
  ariaLabel?: string;
  confirmMessage?: string;
};

export function TableDeleteButton({
  action,
  label = 'Delete',
  ariaLabel,
  confirmMessage = 'Are you sure you want to delete this invoice? This action cannot be undone.',
}: Props) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action, null);
  const [open, setOpen] = useState(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  return (
    <>
      <button
        type="button"
        className="btn danger ghost small"
        disabled={pending}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {pending ? 'Deleting…' : label}
      </button>

      {open ? (
        <Dialog title="Delete for good?" onClose={() => setOpen(false)} busy={pending}>
          <form onSubmit={onSubmit} aria-busy={pending}>
            <p className="danger-note">{confirmMessage}</p>
            <div aria-live="polite">
              {state && !state.ok ? (
                <div className="alert danger" role="alert" style={{ marginBottom: 0 }}>
                  {state.error}
                </div>
              ) : null}
            </div>
            <div className="modal-actions">
              <button className="btn ghost" type="button" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </button>
              <button className="btn danger" type="submit" disabled={pending}>
                {pending ? 'Deleting…' : label}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
