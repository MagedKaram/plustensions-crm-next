'use client';

import { useId, useState } from 'react';
import { validatePaidDetails, type PaidDetails } from '@/lib/action-completion';
import { dateTime } from '@/lib/format';
import { useBulkRunning } from './components/invoices/BulkSelection';
import { Dialog } from './components/invoices/Dialog';
import { RowMenu, type RowMenuItem } from './components/RowMenu';
import { MarkPaidFields, defaultMarkPaidValues, type MarkPaidValues } from './components/invoices/MarkPaidFields';
import { invoiceRequest, markSentMessage, postInvoiceAction, waitForPaid, type InvoiceActionName } from './components/invoices/action-client';

type Message = { text: string; tone: 'info' | 'warning' | 'error' } | null;
type OpenDialog = 'paid' | 'delete' | 'mark_sent' | null;

/**
 * Per-invoice action buttons (list page and invoice detail page).
 *
 * - status 'pending': Resend / Snooze / Mark paid (needs canAct) and Delete (needs canDelete);
 * - status 'sending' (outbox): Mark as sent (needs canResolveSending) and Delete (needs canDelete);
 * - any other status (paid, failed, manual_review, ...): nothing.
 * The server checks every permission again; these flags only hide buttons the role cannot use.
 */
export function InvoiceActions({
  invoiceNumber,
  status,
  noEmail = false,
  maxRemindersReached = false,
  resendBlockedUntil = null,
  canAct = true,
  canDelete = true,
  canResolveSending = false,
  layout = 'full',
}: {
  invoiceNumber: string;
  status?: string | null;
  /** Saved without a customer e-mail: Resend can never work, so it is hidden (Snooze still works). */
  noEmail?: boolean;
  /** All automatic reminders were sent: Resend is hidden, the invoice is on the accountant list. */
  maxRemindersReached?: boolean;
  /** ISO time until which Resend is blocked by the cooldown (RESEND_COOLDOWN_HOURS); null = allowed. */
  resendBlockedUntil?: string | null;
  /** Role may Resend / Snooze / Mark paid (permission invoices.act). Default true. */
  canAct?: boolean;
  /** Role may delete (permission invoices.delete). Default true. */
  canDelete?: boolean;
  /** Role may confirm a stuck 'sending' invoice as sent (permission invoices.resolve_sending). Default false. */
  canResolveSending?: boolean;
  /** 'row': one button plus a More menu (list rows). 'full': every action as a button (detail page). */
  layout?: 'row' | 'full';
}) {
  const [loading, setLoading] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [paidValues, setPaidValues] = useState<MarkPaidValues>(defaultMarkPaidValues);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const cooldownId = useId();
  // A bulk run on the list page owns the rows it works on: no single actions meanwhile.
  const bulkRunning = useBulkRunning();

  const normalized = String(status || '').toLowerCase();
  const isPending = normalized === 'pending';
  const isSending = normalized === 'sending';

  const showActs = isPending && canAct;
  const showResend = showActs && !noEmail && !maxRemindersReached;
  const showDelete = (isPending || isSending) && canDelete;
  const showMarkSent = isSending && canResolveSending;
  if (!showActs && !showDelete && !showMarkSent) return null;

  const blockedUntil = resendBlockedUntil ? new Date(resendBlockedUntil) : null;
  const resendBlocked = Boolean(blockedUntil && !Number.isNaN(blockedUntil.getTime()));
  const resendTitle = resendBlocked
    ? `A reminder was sent recently. Resend is possible again from ${dateTime(blockedUntil)}.`
    : undefined;

  function reloadSoon(ms: number) {
    window.setTimeout(() => window.location.reload(), ms);
  }

  function closeDialog() {
    setDialog(null);
    setDialogError(null);
  }

  async function run(action: InvoiceActionName) {
    let details: PaidDetails = {};
    if (action === 'paid') {
      const checked = validatePaidDetails(paidValues);
      if (!checked.ok) {
        setDialogError(checked.error);
        return;
      }
      details = checked.value;
    }
    setLoading(action);
    setMessage(null);
    setDialogError(null);
    try {
      const outcome = await postInvoiceAction(action, invoiceNumber, details);
      if (outcome.kind === 'unauthorized') {
        window.location.assign('/login');
        return;
      }
      if (outcome.kind === 'error') {
        if (action === 'paid') setDialogError(outcome.message);
        else setMessage({ text: outcome.message, tone: 'error' });
        return;
      }
      setDialog(null);
      if (outcome.kind === 'processing') {
        setMessage({ text: outcome.message, tone: 'info' });
        if (action === 'paid') {
          const paid = await waitForPaid(invoiceNumber, details);
          if (paid.kind === 'unauthorized') {
            window.location.assign('/login');
            return;
          }
          if (paid.kind === 'paid') {
            if (paid.warning) {
              // No automatic reload: the warning must stay readable.
              setMessage({ text: paid.warning, tone: 'warning' });
              return;
            }
            setMessage({ text: 'Marked paid', tone: 'info' });
            reloadSoon(500);
            return;
          }
        }
        setMessage({ text: 'Still processing. Refreshing…', tone: 'info' });
        reloadSoon(2500);
        return;
      }
      if (outcome.warning) {
        // Done, but the paid date / method were not kept: no automatic reload, so the warning stays readable.
        setMessage({ text: outcome.warning, tone: 'warning' });
        return;
      }
      setMessage({ text: outcome.message, tone: 'info' });
      reloadSoon(outcome.alreadyPaid ? 2500 : 700);
    } finally {
      setLoading(null);
    }
  }

  async function deleteInvoice() {
    setLoading('delete');
    setMessage(null);
    setDialogError(null);
    try {
      const result = await invoiceRequest(
        'DELETE',
        invoiceNumber,
        { confirm: invoiceNumber },
        'No answer in time. Refresh the page to see whether it was deleted.',
      );
      if (!result.ok) {
        if (result.unauthorized) {
          window.location.assign('/login');
          return;
        }
        setDialogError(result.message);
        return;
      }
      const driveStatus = (result.data.result as { driveStatus?: unknown } | undefined)?.driveStatus;
      setDialog(null);
      setMessage({
        text: driveStatus === 'missing' || driveStatus === 'skipped_no_drive_file' ? 'Deleted. No Drive file was linked.' : 'Deleted',
        tone: 'info',
      });
      reloadSoon(700);
    } finally {
      setLoading(null);
    }
  }

  async function markSent() {
    setLoading('mark_sent');
    setMessage(null);
    setDialogError(null);
    try {
      const result = await invoiceRequest(
        'PATCH',
        invoiceNumber,
        { action: 'mark_sent' },
        'No answer in time. Refresh the page to see whether it was changed.',
      );
      if (!result.ok) {
        if (result.unauthorized) {
          window.location.assign('/login');
          return;
        }
        setDialogError(result.message);
        return;
      }
      setDialog(null);
      setMessage({ text: markSentMessage(result.data.status), tone: 'info' });
      reloadSoon(700);
    } finally {
      setLoading(null);
    }
  }

  const busy = Boolean(loading);
  // Row triggers are also locked while a bulk run is active (dialogs keep using busy only).
  const locked = busy || bulkRunning;
  const lockedTitle = bulkRunning ? 'Wait until the bulk action has finished.' : undefined;

  const openPaid = () => {
    setPaidValues(defaultMarkPaidValues());
    setDialogError(null);
    setDialog('paid');
  };
  const openDialog = (name: 'delete' | 'mark_sent') => {
    setDialogError(null);
    setDialog(name);
  };

  // List rows: one visible button and a "More" menu, so a row stays one line high.
  const menuItems: RowMenuItem[] = [];
  if (layout === 'row') {
    if (showResend) {
      menuItems.push({
        key: 'resend',
        label: 'Resend invoice email',
        onSelect: () => void run('resend'),
        disabled: locked || resendBlocked,
        note: resendBlocked ? `Possible from ${dateTime(blockedUntil)}` : 'Sends the payment link again',
      });
    }
    if (showActs) menuItems.push({ key: 'snooze', label: 'Snooze 7 days', onSelect: () => void run('snooze'), disabled: locked, note: 'No reminder this week' });
    if (showDelete) menuItems.push({ key: 'delete', label: 'Delete invoice', onSelect: () => openDialog('delete'), disabled: locked, danger: true });
  }
  const primary = showActs ? 'paid' : showMarkSent ? 'mark_sent' : null;
  const loadingText = loading === 'resend' ? 'Sending reminder…' : loading === 'snooze' ? 'Snoozing…' : loading === 'delete' ? 'Deleting…' : null;

  return (
    <div>
      {layout === 'row' ? (
        <div className="actions invoice-actions">
          {primary === 'paid' ? (
            <button type="button" className="btn small ghost action-paid" disabled={locked} title={lockedTitle} aria-label={`Mark paid: invoice ${invoiceNumber}`} onClick={openPaid}>
              Mark paid
            </button>
          ) : null}
          {primary === 'mark_sent' ? (
            <button type="button" className="btn small ghost" disabled={locked} title={lockedTitle} aria-label={`Mark as sent: invoice ${invoiceNumber}`} onClick={() => openDialog('mark_sent')}>
              Mark as sent
            </button>
          ) : null}
          {!primary && menuItems.length === 1 && showDelete ? (
            <button type="button" className="btn small danger ghost action-delete" disabled={locked} title={lockedTitle} aria-label={`Delete invoice ${invoiceNumber}`} onClick={() => openDialog('delete')}>
              Delete
            </button>
          ) : menuItems.length ? (
            <RowMenu label={`More actions for invoice ${invoiceNumber}`} items={menuItems} disabled={bulkRunning} />
          ) : null}
        </div>
      ) : (
      <div className="actions invoice-actions">
        {showResend ? (
          <button
            type="button"
            className="btn small action-resend"
            disabled={locked || resendBlocked}
            title={lockedTitle ?? resendTitle}
            aria-label={`Resend invoice ${invoiceNumber}`}
            aria-describedby={resendBlocked ? cooldownId : undefined}
            onClick={() => run('resend')}
          >
            {loading === 'resend' ? 'Sending…' : 'Resend'}
          </button>
        ) : null}
        {showActs ? (
          <>
            <button
              type="button"
              className="btn small ghost action-snooze"
              disabled={locked}
              title={lockedTitle}
              aria-label={`Snooze invoice ${invoiceNumber} for 7 days`}
              onClick={() => run('snooze')}
            >
              {loading === 'snooze' ? 'Snoozing…' : 'Snooze'}
            </button>
            <button
              type="button"
              className="btn small success action-paid"
              disabled={locked}
              title={lockedTitle}
              aria-label={`Mark paid: invoice ${invoiceNumber}`}
              onClick={() => {
                setPaidValues(defaultMarkPaidValues());
                setDialogError(null);
                setDialog('paid');
              }}
            >
              Mark paid
            </button>
          </>
        ) : null}
        {showMarkSent ? (
          <button
            type="button"
            className="btn small action-resend"
            disabled={locked}
            title={lockedTitle}
            aria-label={`Mark as sent: invoice ${invoiceNumber}`}
            onClick={() => {
              setDialogError(null);
              setDialog('mark_sent');
            }}
          >
            Mark as sent
          </button>
        ) : null}
        {showDelete ? (
          <button
            type="button"
            className="btn small danger action-delete"
            disabled={locked}
            title={lockedTitle}
            aria-label={`Delete invoice ${invoiceNumber}`}
            onClick={() => {
              setDialogError(null);
              setDialog('delete');
            }}
          >
            Delete
          </button>
        ) : null}
      </div>
      )}
      {layout === 'row' && loadingText ? <span className="sub" aria-hidden="true">{loadingText}</span> : null}
      {resendBlocked && showResend && layout === 'full' ? (
        <span className="sub" id={cooldownId}>Resend from {dateTime(blockedUntil)}</span>
      ) : null}
      <span className="sub" role="status" aria-live="polite">
        {message?.tone === 'info' ? message.text : null}
      </span>
      {message?.tone === 'error' ? (
        <span className="sub" role="alert">{message.text}</span>
      ) : null}
      {message?.tone === 'warning' ? (
        <span className="sub" role="alert">
          <span className="badge pending">Warning</span> {message.text}{' '}
          <button type="button" className="btn small ghost" onClick={() => window.location.reload()}>Reload</button>
        </span>
      ) : null}

      {dialog === 'paid' ? (
        <Dialog title={`Mark invoice #${invoiceNumber} as paid`} onClose={closeDialog} busy={busy}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run('paid');
            }}
          >
            <MarkPaidFields values={paidValues} onChange={setPaidValues} disabled={busy} />
            {dialogError ? <p className="danger-note" role="alert">{dialogError}</p> : null}
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={busy} onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn success" disabled={busy}>
                {loading === 'paid' ? 'Saving…' : 'Mark paid'}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {dialog === 'delete' ? (
        <Dialog title={`Delete invoice #${invoiceNumber}?`} onClose={closeDialog} busy={busy}>
          <p>
            This will remove the invoice from the CRM database and delete the linked PDF from Google Drive.
            This action cannot be undone.
          </p>
          {dialogError ? <p className="danger-note" role="alert">{dialogError}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={closeDialog}>Cancel</button>
            <button type="button" className="btn danger" disabled={busy} onClick={deleteInvoice}>
              {loading === 'delete' ? 'Deleting…' : 'Yes, delete'}
            </button>
          </div>
        </Dialog>
      ) : null}

      {dialog === 'mark_sent' ? (
        <Dialog title={`Mark invoice #${invoiceNumber} as sent?`} onClose={closeDialog} busy={busy}>
          <p>
            Only do this after checking the sent mailbox: the invoice e-mail did reach the customer.
            The invoice becomes pending and the normal reminders take over (a paid-upfront or already
            paid invoice stays paid).
          </p>
          {dialogError ? <p className="danger-note" role="alert">{dialogError}</p> : null}
          <div className="modal-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={closeDialog}>Cancel</button>
            <button type="button" className="btn" disabled={busy} onClick={markSent}>
              {loading === 'mark_sent' ? 'Saving…' : 'Mark as sent'}
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
