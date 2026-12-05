'use client';

// Per-row delete button of the Goods / Expenses lists. Runs a server action returning
// ActionResult (useActionState): asks for confirmation, disables itself while running and shows
// the error under the button (role=alert). On success the list revalidates and the row is gone.

import { startTransition, useActionState, type FormEvent } from 'react';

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

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!window.confirm(confirmMessage)) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  return (
    <form onSubmit={onSubmit} aria-busy={pending}>
      <button
        type="submit"
        className="btn danger small"
        disabled={pending}
        aria-label={ariaLabel}
        style={{ whiteSpace: 'nowrap' }}
      >
        {pending ? 'Deleting…' : label}
      </button>

      <div aria-live="polite">
        {state && !state.ok ? (
          <div role="alert" style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600, marginTop: 6, maxWidth: 260 }}>
            {state.error}
          </div>
        ) : null}
      </div>
    </form>
  );
}
