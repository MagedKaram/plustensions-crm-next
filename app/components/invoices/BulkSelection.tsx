'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PAYMENT_METHOD_LABELS, validatePaidDetails, type PaidDetails } from '@/lib/action-completion';
import { dateOnly } from '@/lib/format';
import { Dialog } from './Dialog';
import { MarkPaidFields, defaultMarkPaidValues, type MarkPaidValues } from './MarkPaidFields';
import {
  BULK_RESULTS_STORAGE_KEY,
  bulkCounts,
  bulkResultFromOutcome,
  parseStoredBulkRun,
  planBulkRun,
  postInvoiceAction,
  pruneSelection,
  serializeBulkRun,
  type BulkItem,
  type BulkResult,
  type StoredBulkRun,
  type InvoiceActionName,
  visibleSelectedCount,
} from './action-client';

type BulkContext = {
  items: BulkItem[];
  selected: ReadonlySet<string>;
  running: boolean;
  toggle: (invoiceNumber: string, on: boolean) => void;
  setAll: (on: boolean) => void;
  clear: () => void;
  setRunning: (running: boolean) => void;
};

const Ctx = createContext<BulkContext | null>(null);

/**
 * True while a bulk run is working through the selected rows. Safe outside the provider (false), so
 * InvoiceActions can use it on every page: row buttons stay disabled during a run, because a single
 * action on a row the loop is handling would replace that row's reminder action token.
 */
export function useBulkRunning(): boolean {
  return useContext(Ctx)?.running ?? false;
}

function useBulk(): BulkContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('Bulk selection components must be inside <BulkSelectionProvider>.');
  return ctx;
}

/** Holds the selection of the current page. `items` are the selectable (pending) rows in page order. */
export function BulkSelectionProvider({ items, children }: { items: BulkItem[]; children: ReactNode }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [running, setRunning] = useState(false);
  // The page, sort or filters changed (new items): forget selected rows that are not listed any more,
  // so the bar never counts or runs invoices the user cannot see.
  useEffect(() => {
    setSelected((prev) => pruneSelection(prev, items));
  }, [items]);
  const value = useMemo<BulkContext>(
    () => ({
      items,
      selected,
      running,
      setRunning,
      toggle: (invoiceNumber, on) =>
        setSelected((prev) => {
          const next = new Set(prev);
          if (on) next.add(invoiceNumber);
          else next.delete(invoiceNumber);
          return next;
        }),
      setAll: (on) => setSelected(on ? new Set(items.map((item) => item.invoiceNumber)) : new Set()),
      clear: () => setSelected(new Set()),
    }),
    [items, selected, running],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function BulkCheckbox({ invoiceNumber }: { invoiceNumber: string }) {
  const { selected, toggle, running } = useBulk();
  // The label only widens the tap area (44 x 44 on phones); the input keeps its own accessible name.
  return (
    <label className="bulk-hit">
      <input
        type="checkbox"
        className="bulk-check"
        style={{ width: 'auto' }}
        checked={selected.has(invoiceNumber)}
        disabled={running}
        aria-label={`Select invoice ${invoiceNumber}`}
        onChange={(event) => toggle(invoiceNumber, event.target.checked)}
      />
    </label>
  );
}

export function BulkSelectAll({ withLabel = false }: { withLabel?: boolean } = {}) {
  const { items, selected, setAll, running } = useBulk();
  const ref = useRef<HTMLInputElement>(null);
  const all = items.length > 0 && items.every((item) => selected.has(item.invoiceNumber));
  const some = !all && items.some((item) => selected.has(item.invoiceNumber));
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);
  const input = (
    <input
      ref={ref}
      type="checkbox"
      className="bulk-check"
      style={{ width: 'auto' }}
      checked={all}
      disabled={running || items.length === 0}
      aria-label={withLabel ? undefined : 'Select all pending invoices on this page'}
      onChange={(event) => setAll(event.target.checked)}
    />
  );
  if (!withLabel) return input;
  return (
    <label className="bulk-select-all" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
      {input}
      <span>Select all {items.length} pending invoice{items.length === 1 ? '' : 's'} on this page</span>
    </label>
  );
}

const ACTION_TEXT: Record<InvoiceActionName, { button: string; verb: string }> = {
  snooze: { button: 'Snooze selected', verb: 'Snooze' },
  resend: { button: 'Resend selected', verb: 'Resend' },
  paid: { button: 'Mark paid selected', verb: 'Mark paid' },
};

/** A short pause before the reload so the final summary is announced; longer when rows failed. */
function summaryDelay(results: BulkResult[]): number {
  const counts = bulkCounts(results);
  return counts.failed || counts.warnings ? 2500 : 1500;
}

const STATE_LABEL: Record<BulkResult['state'], string> = {
  queued: 'Waiting',
  running: 'Working…',
  ok: 'Done',
  processing: 'Still processing',
  error: 'Failed',
  skipped: 'Skipped',
};

/**
 * Bulk bar: Snooze / Resend / Mark paid for the selected rows. After a confirmation it calls the
 * single-invoice API one invoice at a time (never in parallel), keeps going after a failure, shows a
 * result per row and reloads the page at the end.
 */
export function BulkBar() {
  const { items, selected, clear, setRunning } = useBulk();
  const [pending, setPending] = useState<InvoiceActionName | null>(null);
  const [paidValues, setPaidValues] = useState<MarkPaidValues>(defaultMarkPaidValues);
  const [formError, setFormError] = useState<string | null>(null);
  const [results, setResults] = useState<BulkResult[] | null>(null);
  const [activeAction, setActiveAction] = useState<InvoiceActionName | null>(null);
  const [done, setDone] = useState(false);
  // Results of a run that finished before the page reloaded (read back from sessionStorage).
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    let stored: StoredBulkRun | null = null;
    try {
      stored = parseStoredBulkRun(window.sessionStorage.getItem(BULK_RESULTS_STORAGE_KEY));
      window.sessionStorage.removeItem(BULK_RESULTS_STORAGE_KEY);
    } catch {
      // Storage blocked: nothing to restore.
    }
    if (!stored) return;
    setActiveAction(stored.action);
    setResults(stored.results);
    setDone(true);
    setRestored(true);
  }, []);

  // Only rows listed on this page count: the confirmation states exactly what will run.
  const count = visibleSelectedCount(selected, items);
  const plan = pending ? planBulkRun(pending, items, selected) : [];
  const skipped = plan.filter((r) => r.state === 'skipped').length;

  function open(action: InvoiceActionName) {
    setFormError(null);
    if (action === 'paid') setPaidValues(defaultMarkPaidValues());
    setPending(action);
  }

  async function start() {
    if (!pending) return;
    const action = pending;
    let details: PaidDetails = {};
    if (action === 'paid') {
      const checked = validatePaidDetails(paidValues);
      if (!checked.ok) {
        setFormError(checked.error);
        return;
      }
      details = checked.value;
    }
    const work = planBulkRun(action, items, selected);
    setPending(null);
    setActiveAction(action);
    setResults(work);
    setDone(false);
    setRestored(false);
    setRunning(true);

    const current = [...work];
    const update = (index: number, patch: Partial<BulkResult>) => {
      current[index] = { ...current[index], ...patch };
      setResults([...current]);
    };

    for (let i = 0; i < current.length; i += 1) {
      if (current[i].state === 'skipped') continue;
      update(i, { state: 'running', message: '' });
      const outcome = await postInvoiceAction(action, current[i].invoiceNumber, details);
      if (outcome.kind === 'unauthorized') {
        window.location.assign('/login');
        return;
      }
      update(i, bulkResultFromOutcome(outcome));
    }

    setRunning(false);
    setDone(true);
    clear();
    // Always reload so the rows show their new state; the per-row results (failures included) are
    // kept in sessionStorage and shown again after the reload.
    try {
      window.sessionStorage.setItem(BULK_RESULTS_STORAGE_KEY, serializeBulkRun(action, current));
    } catch {
      // Storage blocked: the results are only visible until the reload.
    }
    window.setTimeout(() => window.location.reload(), summaryDelay(current));
  }

  function dismiss() {
    setResults(null);
    setActiveAction(null);
    setDone(false);
    setRestored(false);
  }

  const hasItems = items.length > 0;
  if (!count && !results && !hasItems) return null;

  const summary = results ? bulkCounts(results) : null;
  const runningNow = Boolean(results && !done);
  // Between the end of a run and the reload no new run may start.
  const reloadPending = Boolean(results && done && !restored);

  return (
    <div className="bulk-bar no-print" role="region" aria-label="Bulk actions">
      {hasItems && !runningNow && !reloadPending ? (
        <>
          <div className="bulk-select-row">
            <BulkSelectAll withLabel />
          </div>
          {count ? (
            <div className="bulk-dock" role="group" aria-label={`Actions for ${count} selected invoices`}>
              <strong className="bulk-count">{count} selected</strong>
              <button type="button" className="btn small" onClick={() => open('snooze')}>{ACTION_TEXT.snooze.button}</button>
              <button type="button" className="btn small" onClick={() => open('resend')}>{ACTION_TEXT.resend.button}</button>
              <button type="button" className="btn small primary-on-dark" onClick={() => open('paid')}>{ACTION_TEXT.paid.button}</button>
              <button type="button" className="btn small" onClick={clear}>Clear selection</button>
            </div>
          ) : null}
        </>
      ) : null}

      {results && summary && activeAction ? (
        <div className="panel">
          <div className="panel-head">
            <h2>{ACTION_TEXT[activeAction].verb}: {summary.finished} of {summary.total} done</h2>
            <span className="pill">{restored ? 'Last bulk run' : done ? 'Finished' : 'Running'}</span>
          </div>
          <p className="sub" role="status" aria-live="polite">
            {done
              ? `${summary.ok} done${summary.warnings ? ` (${summary.warnings} with a warning)` : ''}, ${summary.processing} still processing, ${summary.failed} failed, ${summary.skipped} skipped.${restored ? ' The list below shows the current state.' : ' Reloading…'}`
              : `Working on ${summary.finished + 1} of ${summary.total}. Keep this page open.`}
          </p>
          <ul className="bulk-results">
            {results.map((row) => (
              <li key={row.invoiceNumber}>
                <span className="mono">#{row.invoiceNumber}</span>{' '}
                <span className={`badge ${row.state === 'ok' ? (row.warning ? 'pending' : 'paid') : row.state === 'error' ? 'failed' : row.state === 'skipped' ? 'other' : 'pending'}`}>
                  {row.state === 'ok' && row.warning ? 'Done, with a warning' : STATE_LABEL[row.state]}
                </span>
                {row.message ? <span className="sub">{row.message}</span> : null}
              </li>
            ))}
          </ul>
          {restored ? (
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={dismiss}>Dismiss</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {pending ? (
        <Dialog title={`${ACTION_TEXT[pending].verb} ${count} selected invoice${count === 1 ? '' : 's'}?`} onClose={() => setPending(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            {pending === 'snooze' ? <p>The next admin reminder of each invoice moves 7 days ahead.</p> : null}
            {pending === 'resend' ? (
              <p>
                Each customer gets a reminder e-mail, one invoice at a time.
                {skipped ? ` ${skipped} of them will be skipped (no email, all reminders sent or cooldown).` : ''}
              </p>
            ) : null}
            {pending === 'paid' ? (
              <>
                <p>All selected invoices get the same paid date, method and note.</p>
                <MarkPaidFields values={paidValues} onChange={setPaidValues} />
                <p className="sub">
                  {count} invoice{count === 1 ? '' : 's'} paid on {dateOnly(paidValues.paid_at)} by {PAYMENT_METHOD_LABELS[paidValues.payment_method]}.
                </p>
              </>
            ) : null}
            {formError ? <p className="danger-note" role="alert">{formError}</p> : null}
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => setPending(null)}>Cancel</button>
              <button type="submit" className={`btn${pending === 'paid' ? ' success' : ''}`}>
                Yes, {ACTION_TEXT[pending].verb.toLowerCase()} {count - (pending === 'resend' ? skipped : 0)}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}
