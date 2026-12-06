'use client';

// A form that runs a server action returning ActionResult (lib/action-result.ts) through
// useActionState: errors are shown inline (role=alert), success messages in a polite live region,
// and the submit button is disabled while the action runs (no double submit).
//
// The form is submitted from onSubmit (not the `action` prop) so React does not reset the fields
// afterwards: on a validation error the user keeps what they typed.
//
// Two ways to ask before running the action:
// - confirmMessage: the submit button opens a confirm dialog with that text; the action runs on
//   "confirm" with the form data captured at submit (used by the periods page: Lock / Unlock).
// - dialog: the button only opens a dialog that holds the fields (children) and the real submit
//   button (void with a reason, delete with "DELETE"). The dialog closes itself on success; an
//   error stays inside it.
//
// Success messages survive the server re-render that follows a successful action
// (revalidatePath), as long as the ActionForm stays mounted at the same place: swap label /
// action / children of ONE ActionForm (same key) instead of rendering a different one (void <->
// restore, lock <-> unlock), and use `hidden` instead of unmounting a form whose action made it
// irrelevant (clear duplicate): it then renders only the outcome message.

import { startTransition, useActionState, useId, useState, type FormEvent, type ReactNode } from 'react';

import { Dialog } from '../invoices/Dialog';

import type { ActionResult } from '@/lib/action-result';

export type FormAction = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export type ActionDialog = {
  title: string;
  /** Text above the fields. */
  description?: ReactNode;
  /** Label of the submit button inside the dialog (default: submitLabel). */
  confirmLabel?: string;
  /** Class of the submit button inside the dialog (default: submitClassName). */
  confirmClassName?: string;
};

type Props = {
  action: FormAction;
  children?: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  /** Extra class for the submit button (default 'btn'). */
  submitClassName?: string;
  /** aria-label of the submit button (when the visible label lacks context). */
  submitAriaLabel?: string;
  /** Confirmation asked (in a dialog) before submitting. */
  confirmMessage?: string;
  /** Title of the confirmation dialog (default "Are you sure?"). */
  confirmTitle?: string;
  /** Open a dialog with the fields instead of showing them in the page. */
  dialog?: ActionDialog;
  /** Disable the form (the reason is shown next to the button). */
  disabledReason?: string;
  className?: string;
  /** Lay the button out next to the fields instead of below them. */
  inline?: boolean;
  /** Render only the last outcome message (no form), keeping the state mounted. */
  hidden?: boolean;
};

function Outcome({ state, flush = false }: { state: ActionResult | null; flush?: boolean }) {
  return (
    <div aria-live="polite" style={{ marginTop: state && !flush ? 12 : 0 }}>
      {state && !state.ok ? (
        <div className="alert danger" role="alert" style={{ marginBottom: 0 }}>
          {state.error}
        </div>
      ) : null}

      {state && state.ok && state.message ? (
        <div className="alert ok" role="status" style={{ marginBottom: 0 }}>
          {state.message}
        </div>
      ) : null}
    </div>
  );
}

/** Which dialog is open, and the action state when it was opened (a newer success closes it). */
type Opened = { mode: 'confirm' | 'fields'; since: ActionResult | null; data?: FormData };

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = 'Working…',
  submitClassName = 'btn',
  submitAriaLabel,
  confirmMessage,
  confirmTitle = 'Are you sure?',
  dialog,
  disabledReason,
  className,
  inline = false,
  hidden = false,
}: Props) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action, null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const reasonId = useId();
  const disabled = Boolean(disabledReason);

  const closedBySuccess = opened !== null && state !== opened.since && Boolean(state?.ok);
  const fieldsOpen = Boolean(dialog) && opened?.mode === 'fields' && !closedBySuccess;
  const confirmOpen = Boolean(confirmMessage) && opened?.mode === 'confirm';

  function run(formData: FormData) {
    startTransition(() => formAction(formData));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || disabled) return;
    const formData = new FormData(event.currentTarget);
    if (confirmMessage) {
      setOpened({ mode: 'confirm', since: state, data: formData });
      return;
    }
    setOpened(null);
    run(formData);
  }

  function onDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || disabled) return;
    setOpened({ mode: 'fields', since: state });
    run(new FormData(event.currentTarget));
  }

  if (hidden) return <Outcome state={state} />;

  const reason = disabledReason ? (
    <span id={reasonId} className="muted" style={{ fontSize: 12.5 }}>
      {disabledReason}
    </span>
  ) : null;

  // The dialog renders where the form is (often a right-aligned, nowrap table cell): the
  // .pt-dialog-host wrapper resets the text styles the modal would otherwise inherit.
  const confirmDialog = confirmOpen ? (
    <div className="pt-dialog-host">
      <Dialog title={confirmTitle} onClose={() => setOpened(null)}>
        <p>{confirmMessage}</p>
        <div className="modal-actions">
          <button className="btn ghost" type="button" onClick={() => setOpened(null)}>
            Cancel
          </button>
          <button
            className={submitClassName.replace(/\b(small|ghost)\b/g, '').trim() || 'btn'}
            type="button"
            onClick={() => {
              const data = opened?.data;
              setOpened(null);
              if (data) run(data);
            }}
          >
            {submitLabel}
          </button>
        </div>
      </Dialog>
    </div>
  ) : null;

  if (dialog) {
    return (
      <div className={className}>
        <div className="btn-row">
          <button
            className={submitClassName}
            type="button"
            disabled={pending || disabled}
            aria-label={submitAriaLabel}
            aria-describedby={disabledReason ? reasonId : undefined}
            aria-haspopup="dialog"
            title={disabledReason}
            onClick={() => setOpened({ mode: 'fields', since: state })}
          >
            {pending ? pendingLabel : submitLabel}
          </button>
          {reason}
        </div>

        {fieldsOpen ? (
          <div className="pt-dialog-host">
            <Dialog title={dialog.title} onClose={() => setOpened(null)} busy={pending}>
              <form onSubmit={onDialogSubmit} aria-busy={pending}>
                {dialog.description ? <div className="pt-dialog-text">{dialog.description}</div> : null}
                {children}
                {state && !state.ok && state !== opened?.since ? <Outcome state={state} flush /> : null}
                <div className="modal-actions">
                  <button className="btn ghost" type="button" onClick={() => setOpened(null)} disabled={pending}>
                    Cancel
                  </button>
                  {/* With its own confirm label the dialog title gives the context, so the visible text is the name. */}
                  <button
                    className={dialog.confirmClassName ?? submitClassName}
                    type="submit"
                    disabled={pending}
                    aria-label={dialog.confirmLabel ? undefined : submitAriaLabel}
                  >
                    {pending ? pendingLabel : dialog.confirmLabel ?? submitLabel}
                  </button>
                </div>
              </form>
            </Dialog>
          </div>
        ) : (
          <Outcome state={state} />
        )}
      </div>
    );
  }

  return (
    <form
      className={className}
      onSubmit={onSubmit}
      aria-busy={pending}
      style={inline ? { display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' } : undefined}
    >
      {children}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          className={submitClassName}
          type="submit"
          disabled={pending || disabled}
          aria-label={submitAriaLabel}
          aria-describedby={disabledReason ? reasonId : undefined}
          title={disabledReason}
        >
          {pending ? pendingLabel : submitLabel}
        </button>

        {reason}
      </div>

      <Outcome state={state} />
      {confirmDialog}
    </form>
  );
}
