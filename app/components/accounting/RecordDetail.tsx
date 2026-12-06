// Shared detail page for one Goods (/tax/invoices/[id]) or Expense (/bank/[id]) record.
// Server component; the forms are ActionForm client components running ActionResult actions.
//
// Edit (accounting.edit), clear duplicate (accounting.edit), void / restore (accounting.void) and
// hard delete (accounting.delete) are shown only to roles that have the permission; the actions
// check it again. Records in a locked quarter (lib/periods.ts) cannot be changed.

import { Fragment } from 'react';
import { notFound } from 'next/navigation';

import { BigMoney } from '../invoices/Dashboard';
import { statusLabel } from '../invoices/ListPanels';
import { UI } from '../NavIcon';
import { Shell } from '../Shell';
import { categoryLabel } from '../purchases/period';

import { ActionForm, type FormAction } from './ActionForm';
import { RecordBadges } from './parts';

import type { ActionResult } from '@/lib/action-result';
import { getRecordColumns } from '@/lib/accounting/columns';
import {
  amountInputPattern,
  FIELD_DEFS,
  inputValue,
  isRecordStatus,
  RECORD_STATUSES,
  totalMismatch,
  type FieldDef,
} from '@/lib/accounting/fields';
import { displayValue as val, parseLineItems } from '@/lib/accounting/format';
import { accountingKind, type AccountingKind } from '@/lib/accounting/kinds';
import { recordDetailReturnPath, requireAccountingPage } from '@/lib/accounting/page-access';
import { getRecord, isDuplicateRecord, isVoided, type AccountingRecord } from '@/lib/accounting/records';
import { describeAuditDetails, listAudit, type AuditEntry } from '@/lib/audit';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money, shortDate, shortDateTime, toNumber } from '@/lib/format';
import { actorLabel } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { listPeriodLocks, quarterOf } from '@/lib/periods';

type RecordActionFn = (id: number, previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export type RecordDetailActions = {
  save: RecordActionFn;
  clearDuplicate: RecordActionFn;
  void: RecordActionFn;
  restore: RecordActionFn;
  delete: RecordActionFn;
};

type Props = {
  kind: AccountingKind;
  /** The [id] route segment as given. */
  id: string;
  actions: RecordDetailActions;
};

/** Wording per kind (nav names "Goods invoices" and "Expenses"). */
const COPY: Record<AccountingKind, { list: string; one: string; One: string }> = {
  goods: { list: 'Goods invoices', one: 'goods invoice', One: 'Goods invoice' },
  expenses: { list: 'Expenses', one: 'expense', One: 'Expense' },
};

/** '2026-Q4' -> 'Q4 2026'. */
const quarterText = (period: string) => (/^\d{4}-Q\d$/.test(period) ? `${period.slice(5)} ${period.slice(0, 4)}` : period);

/** 'clear_duplicate' -> 'Clear duplicate'. */
const sentence = (text: string) => {
  const s = text.replace(/_/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '—';
};

const fieldGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0 16px' } as const;

function FieldInput({ def, record, idPrefix }: { def: FieldDef; record: AccountingRecord; idPrefix: string }) {
  const id = `${idPrefix}-${def.name}`;
  const value = inputValue(def, record[def.name]);

  let control;
  switch (def.type) {
    case 'date':
      control = <input id={id} name={def.name} type="date" defaultValue={value} />;
      break;
    case 'amount':
      control = (
        <input
          id={id}
          name={def.name}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          pattern={amountInputPattern(value)}
          title="A number with at most 2 decimals, for example 1234,50"
          defaultValue={value}
        />
      );
      break;
    case 'currency':
      control = (
        <input
          id={id}
          name={def.name}
          maxLength={3}
          autoComplete="off"
          placeholder="EUR"
          pattern="[A-Za-z]{3}"
          title="3-letter currency code, for example EUR"
          defaultValue={value}
        />
      );
      break;
    case 'status': {
      // A stored status outside the whitelist (or none) is kept unless the user picks one: the
      // empty option means "no change" to the action, so saving other fields never makes the
      // record bookable by accident.
      const known = isRecordStatus(value);
      control = (
        <select id={id} name={def.name} defaultValue={known ? value : ''}>
          {!known ? <option value="">{`Keep current (${value ? statusLabel(value) : 'none'})`}</option> : null}
          {RECORD_STATUSES.map((status) => (
            <option key={status} value={status}>
              {statusLabel(status)}
            </option>
          ))}
        </select>
      );
      break;
    }
    case 'longtext':
      control = <textarea id={id} name={def.name} maxLength={def.maxLength} defaultValue={value} />;
      break;
    default:
      control = <input id={id} name={def.name} maxLength={def.maxLength} autoComplete="off" defaultValue={value} />;
  }

  return (
    <div className="field" style={def.type === 'longtext' ? { gridColumn: '1 / -1' } : undefined}>
      <label htmlFor={id}>{def.label}</label>
      {control}
    </div>
  );
}

/** A description list of the rows that have a column in this record (or are always shown). */
function Facts({ rows }: { rows: Array<{ label: string; value: React.ReactNode; show?: boolean }> }) {
  const visible = rows.filter((row) => row.show !== false);
  if (!visible.length) return <p className="muted">Nothing recorded.</p>;
  return (
    <dl className="dl">
      {visible.map((row) => (
        <Fragment key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function FactPanel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head">
        <h2>{title}</h2>
      </div>
      {children}
    </section>
  );
}

function History({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return null;
  return (
    <section className="panel" aria-labelledby="history-title">
      <div className="panel-head">
        <div>
          <h2 id="history-title">History</h2>
          <p>{`${entries.length} ${entries.length === 1 ? 'change' : 'changes'} made in the CRM`}</p>
        </div>
      </div>
      <ol className="pt-timeline">
        {entries.map((entry) => {
          const details = describeAuditDetails(entry.details);
          return (
            <li key={entry.id}>
              <div className="pt-timeline-main">
                <span className="strong">{sentence(entry.action)}</span>
                {details ? <span className="pt-timeline-details">{details}</span> : null}
              </div>
              <div className="sub">
                <time title={dateTime(entry.created_at)}>{shortDateTime(entry.created_at)}</time>
                {entry.actor ? <>, by {actorLabel(entry.actor)}</> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Notice({ tone = 'warn', children }: { tone?: 'warn' | 'danger' | 'info'; children: React.ReactNode }) {
  return (
    <div className={`alert ${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      {UI.alert}
      <div>{children}</div>
    </div>
  );
}

export async function RecordDetail({ kind, id, actions }: Props) {
  const cfg = accountingKind(kind);
  const copy = COPY[cfg.kind];
  // Page render: redirect (login / denied) instead of throwing into app/error.tsx.
  const user = await requireAccountingPage(recordDetailReturnPath(cfg, id));
  const numericId = Number(id);
  const trail = [{ href: cfg.listPath, label: copy.list }];

  if (!Number.isSafeInteger(numericId) || numericId <= 0) notFound();

  let invoice: AccountingRecord | null = null;
  let columns: ReadonlySet<string> = new Set();
  let error: string | null = null;

  try {
    [invoice, columns] = await Promise.all([getRecord(cfg, numericId), getRecordColumns(cfg)]);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load data from the database', `page ${cfg.detailPath(id)}`);
  }

  if (error) {
    return (
      <Shell title={copy.One} trail={trail}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>{`This ${copy.one} could not be loaded`}</h2>
            <span className="pill">Database</span>
          </div>
          <div className="msg">{error}</div>
        </div>
      </Shell>
    );
  }

  if (!invoice) {
    notFound();
  }

  // Lock state and history live in the main CRM database; a failure there must not hide the record.
  let lockedPeriod: string | null = null;
  let locksAvailable = true;
  let lockError: string | null = null;
  const period = quarterOf(invoice.invoice_date);
  try {
    const state = await listPeriodLocks();
    locksAvailable = state.available;
    if (period && state.locks.some((lock) => lock.period === period)) lockedPeriod = period;
  } catch (e) {
    lockError = publicErrorMessage(e, 'Could not read the period locks', `page ${cfg.detailPath(id)} locks`);
  }
  const history = await listAudit(cfg.auditArea, numericId);

  const currency = (invoice.currency as string) || null;
  const lineItems = parseLineItems(invoice.line_items);
  const voided = isVoided(invoice);
  const duplicate = isDuplicateRecord(cfg, invoice);
  const mismatch = totalMismatch(invoice);
  const hasVoidColumns = columns.has('voided_at');

  const canEdit = can(user.role, 'accounting.edit');
  const canVoid = can(user.role, 'accounting.void');
  const canDelete = can(user.role, 'accounting.delete');

  const lockedText = lockedPeriod ? quarterText(lockedPeriod) : '';
  const blockedReason = lockedPeriod
    ? `${lockedText} is locked. Unlock it under Close a quarter to change this ${copy.one}.`
    : voided
      ? `This ${copy.one} is voided. Restore it to change it.`
      : undefined;
  const lockBlockedReason = lockedPeriod ? `${lockedText} is locked. Unlock it under Close a quarter first.` : undefined;

  const bind = (action: RecordActionFn): FormAction => action.bind(null, numericId);
  const editable = FIELD_DEFS.filter((def) => columns.has(def.name));
  const number = (invoice.invoice_number as string) || `#${numericId}`;
  const name = `${copy.one} ${number}`;
  const supplier = String(invoice.company_name || 'Unknown supplier');
  const has = (key: string) => key in invoice;
  const amount = (key: string) => (has(key) ? <span className="money">{money(invoice[key] as string | null, currency)}</span> : '—');
  const mono = (key: string) => (invoice[key] ? <span className="mono">{val(invoice, key)}</span> : '—');
  const invoiceDate = invoice.invoice_date ? shortDate(invoice.invoice_date as string | Date) : null;
  const totalNumber = toNumber(invoice.total_amount as string | number | null) ?? 0;

  const headerActions = invoice.google_drive_url ? (
    <a className="btn ghost" href={String(invoice.google_drive_url)} target="_blank" rel="noopener">
      Open file in Drive
    </a>
  ) : undefined;

  const subtitle = [invoice.invoice_number ? `Invoice ${String(invoice.invoice_number)}` : 'No invoice number', invoiceDate ?? 'no invoice date'].join(', ');

  return (
    <Shell title={supplier} subtitle={subtitle} trail={trail} actions={headerActions}>
      {voided ? (
        <Notice>
          <strong>{`Voided${invoice.voided_at ? ` on ${shortDateTime(invoice.voided_at as string)}` : ''}${invoice.voided_by ? ` by ${actorLabel(String(invoice.voided_by))}` : ''}.`}</strong>{' '}
          {`Reason: ${String(invoice.void_reason || '—')}. It is not counted in totals, reports or downloads.`}
        </Notice>
      ) : null}

      {lockedPeriod ? (
        <Notice tone="info">{`This ${copy.one} is in ${lockedText}, which is locked. It cannot be edited, voided or deleted until that quarter is unlocked.`}</Notice>
      ) : null}

      {lockError ? <Notice tone="danger">{`${lockError}. Changes are refused until the lock state can be read.`}</Notice> : null}

      {!invoice.invoice_date ? (
        <Notice>{`This ${copy.one} has no invoice date, so it is left out of reports and quarter totals. Set the date under Edit details.`}</Notice>
      ) : null}

      {mismatch ? (
        <Notice>
          <strong>Check the amounts.</strong>{' '}
          {`The total (${money(mismatch.total, currency)}) is not subtotal plus VAT plus shipping minus discount (${money(mismatch.expected, currency)}). The difference is ${money(mismatch.difference, currency)}.`}
        </Notice>
      ) : null}

      {/* Stays mounted after the mark is cleared (hidden), so its success message survives. */}
      {duplicate || canEdit ? (
        <div className={duplicate ? 'alert warn pt-dup' : 'pt-dup-wrap'} role={duplicate ? 'status' : undefined}>
          {duplicate ? UI.alert : null}
          <div className="pt-dup-body">
            {duplicate ? (
              <p>
                <strong>{`Marked as a duplicate.`}</strong>{' '}
                {`It is not counted in totals.${canEdit ? ' If it is not a duplicate, clear the mark: the status becomes Processed.' : ''}`}
              </p>
            ) : null}
            {canEdit ? (
              <ActionForm
                key="clear-duplicate"
                action={bind(actions.clearDuplicate)}
                submitLabel="Clear duplicate mark"
                pendingLabel="Clearing…"
                submitClassName="btn ghost small"
                submitAriaLabel={`Clear duplicate mark of ${name}`}
                disabledReason={blockedReason}
                hidden={!duplicate}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      <section className="panel pt-band" aria-label="Summary">
        <div className="pt-band-item pt-band-total">
          <span className="pt-band-label">Total incl. VAT</span>
          <span className="pt-band-value">
            <BigMoney amount={totalNumber} currency={currency || 'EUR'} />
          </span>
        </div>
        <div className="pt-band-item">
          <span className="pt-band-label">Status</span>
          <RecordBadges cfg={cfg} record={invoice} />
        </div>
        <div className="pt-band-item">
          <span className="pt-band-label">Invoice date</span>
          <span className="strong">{invoiceDate ?? 'No date'}</span>
        </div>
        <div className="pt-band-item">
          <span className="pt-band-label">Quarter</span>
          <span className="strong">{period ? `${quarterText(period)}${lockedPeriod ? ', locked' : ''}` : '—'}</span>
        </div>
      </section>

      <div className="grid-2">
        <FactPanel title="Supplier">
          <Facts
            rows={[
              { label: 'Company', value: supplier },
              { label: 'Invoice number', value: mono('invoice_number'), show: has('invoice_number') },
              { label: 'Category', value: invoice.category ? categoryLabel(invoice.category) : '—', show: has('category') },
            ]}
          />
        </FactPanel>
        <FactPanel title="Amounts">
          <Facts
            rows={[
              { label: 'Subtotal excl. VAT', value: amount('subtotal_excl_vat'), show: has('subtotal_excl_vat') },
              { label: 'Shipping', value: amount('shipping_amount'), show: has('shipping_amount') },
              { label: 'Discount', value: amount('discount_amount'), show: has('discount_amount') },
              { label: 'Total incl. VAT', value: <strong>{amount('total_amount')}</strong>, show: has('total_amount') },
              { label: 'Currency', value: val(invoice, 'currency'), show: has('currency') },
            ]}
          />
        </FactPanel>
      </div>

      <div className="grid-2">
        <FactPanel title="VAT">
          <Facts
            rows={[
              { label: 'VAT number', value: mono('vat_number'), show: has('vat_number') },
              { label: 'VAT rate', value: val(invoice, 'vat_rate'), show: has('vat_rate') },
              { label: 'VAT amount', value: amount('vat_amount'), show: has('vat_amount') },
            ]}
          />
        </FactPanel>
        <FactPanel title="Payment">
          <Facts
            rows={[
              { label: 'Payment method', value: invoice.payment_method ? sentence(String(invoice.payment_method)) : '—', show: has('payment_method') },
              { label: 'IBAN', value: mono('iban'), show: has('iban') },
              { label: 'Payment reference', value: mono('payment_reference'), show: has('payment_reference') },
            ]}
          />
        </FactPanel>
      </div>

      <div className="grid-2">
        <FactPanel title="File">
          <Facts
            rows={[
              {
                label: 'File',
                value: invoice.google_drive_url ? (
                  <a href={String(invoice.google_drive_url)} target="_blank" rel="noopener">
                    Open in Drive
                  </a>
                ) : (
                  'No file in Drive'
                ),
              },
              { label: 'Processed file', value: mono('processed_file_name'), show: has('processed_file_name') },
              { label: 'Source file', value: mono('source_file_name'), show: has('source_file_name') },
              { label: 'Read on', value: invoice.processed_at ? shortDateTime(invoice.processed_at as string) : '—', show: has('processed_at') },
            ]}
          />
        </FactPanel>
        <FactPanel title="Notes">
          <Facts
            rows={[
              { label: 'Notes', value: <span className="pt-pre">{val(invoice, 'notes')}</span>, show: has('notes') },
              { label: 'Review reason', value: <span className="pt-pre">{val(invoice, 'review_reason')}</span>, show: has('review_reason') },
            ]}
          />
        </FactPanel>
      </div>

      <section className="panel" aria-labelledby="lines-title">
        <div className="panel-head">
          <div>
            <h2 id="lines-title">Line items</h2>
            <p>{lineItems.length ? `${lineItems.length} ${lineItems.length === 1 ? 'line' : 'lines'} read from the file` : 'Read from the file'}</p>
          </div>
        </div>

        {lineItems.length ? (
          <div className="table-wrap cards">
            <table>
              <caption className="visually-hidden">{`Line items of ${name}`}</caption>
              <thead>
                <tr>
                  <th scope="col" className="num pt-hide-phone">#</th>
                  <th scope="col">Description</th>
                  <th scope="col" className="num">Quantity</th>
                  <th scope="col" className="num">Unit price</th>
                  <th scope="col" className="num pt-hide-phone">Net</th>
                  <th scope="col" className="num pt-hide-phone">VAT rate</th>
                  <th scope="col" className="num pt-hide-phone">VAT</th>
                  <th scope="col" className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {lineItems.map((item, idx) => (
                  <tr key={idx}>
                    <td data-label="Line" className="num muted pt-hide-phone">{item.item_order}</td>
                    <td data-label="Description">
                      <span className="main-cell">{item.description || '—'}</span>
                    </td>
                    <td data-label="Quantity" className="num">{item.quantity || '—'}</td>
                    <td data-label="Unit price" className="num nowrap">{item.unit_price || '—'}</td>
                    <td data-label="Net" className="num nowrap muted pt-hide-phone">{item.net_amount || '—'}</td>
                    <td data-label="VAT rate" className="num nowrap muted pt-hide-phone">{item.vat_rate || '—'}</td>
                    <td data-label="VAT" className="num nowrap muted pt-hide-phone">{item.vat_amount || '—'}</td>
                    <td data-label="Total" className="num money">{item.gross_amount || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No line items</strong>
            {`This ${copy.one} was read without separate lines. The totals above are what counts.`}
          </div>
        )}
      </section>

      {canEdit && editable.length ? (
        <section className="panel" aria-labelledby="edit-title">
          <div className="panel-head">
            <div>
              <h2 id="edit-title">Edit details</h2>
              <p>Correct what was read from the file. Only the fields you change are saved.</p>
            </div>
          </div>
          <ActionForm action={bind(actions.save)} submitLabel="Save changes" pendingLabel="Saving…" disabledReason={blockedReason}>
            <fieldset disabled={Boolean(blockedReason)} className="pt-fieldset">
              <legend className="muted pt-legend">
                Amounts take a decimal comma or dot (1234,50). The total should be the subtotal plus VAT plus shipping minus the
                discount; a total that does not add up is saved with a warning.
              </legend>
              <div style={fieldGrid}>
                {editable.map((def) => (
                  <FieldInput key={def.name} def={def} record={invoice} idPrefix="edit" />
                ))}
              </div>
            </fieldset>
          </ActionForm>

          {!locksAvailable ? (
            <p className="muted pt-small">Quarter locks are not set up yet (migration 002), so no quarter is locked.</p>
          ) : null}
        </section>
      ) : null}

      <History entries={history} />

      {canVoid || canDelete ? (
        // A voided record shows Restore here, which is harmless: the panel then drops the danger
        // colour (Delete keeps its own red button). Same section either way, so the shared
        // void / restore ActionForm below stays mounted and keeps its outcome message.
        <section className={voided && canVoid ? 'panel' : 'panel danger-zone'} aria-labelledby="danger-title">
          <div className="panel-head">
            <div>
              <h2 id="danger-title">{voided ? 'Restore or delete' : 'Void or delete'}</h2>
              <p>{voided ? 'Bring it back into the totals, or remove it for good.' : 'Take it out of the totals, or remove it for good.'}</p>
            </div>
          </div>

          <div className="pt-danger-rows">
            {canVoid ? (
              <div className="pt-danger-row">
                <div className="pt-danger-text">
                  <strong>{voided ? `Restore this ${copy.one}` : `Void this ${copy.one}`}</strong>
                  <span className="muted">
                    {!hasVoidColumns
                      ? `Voiding needs database migration 002 (voided_at column on ${cfg.table}). Until it is applied, only delete is available.`
                      : voided
                        ? 'It counts in totals, reports and downloads again.'
                        : 'It stays in the records and can be restored, but no longer counts in totals, reports or downloads.'}
                  </span>
                </div>
                {!hasVoidColumns ? (
                  <button className="btn danger ghost" type="button" disabled title="Voiding needs database migration 002 (voided_at column).">
                    Void
                  </button>
                ) : voided ? (
                  // Void and Restore share one key: the same ActionForm instance switches action, so the
                  // success message of one survives the re-render that shows the other.
                  <ActionForm
                    key="void-restore"
                    action={bind(actions.restore)}
                    submitLabel="Restore"
                    pendingLabel="Restoring…"
                    submitClassName="btn ghost"
                    submitAriaLabel={`Restore ${name}`}
                    disabledReason={lockBlockedReason}
                    className="pt-danger-action"
                  />
                ) : (
                  <ActionForm
                    key="void-restore"
                    action={bind(actions.void)}
                    submitLabel="Void…"
                    pendingLabel="Voiding…"
                    submitClassName="btn danger ghost"
                    submitAriaLabel={`Void ${name}`}
                    disabledReason={lockBlockedReason}
                    className="pt-danger-action"
                    dialog={{
                      title: `Void this ${copy.one}?`,
                      description: `${supplier}, ${name}. It stays in the records and can be restored later, but it no longer counts in totals, reports or downloads.`,
                      confirmLabel: `Void ${copy.one}`,
                      confirmClassName: 'btn danger',
                    }}
                  >
                    <div className="field">
                      <label htmlFor="void_reason">Reason</label>
                      <input id="void_reason" name="void_reason" required maxLength={500} autoComplete="off" placeholder="For example: sent twice by the supplier" />
                    </div>
                  </ActionForm>
                )}
              </div>
            ) : null}

            {canDelete ? (
              <div className="pt-danger-row">
                <div className="pt-danger-text">
                  <strong>{`Delete this ${copy.one} for good`}</strong>
                  <span className="muted">Removes the record from the CRM and its file from Drive. This cannot be undone.</span>
                </div>
                <ActionForm
                  action={bind(actions.delete)}
                  submitLabel="Delete…"
                  pendingLabel="Deleting…"
                  submitClassName="btn danger"
                  submitAriaLabel={`Delete ${name} for good`}
                  disabledReason={lockBlockedReason}
                  className="pt-danger-action"
                  dialog={{
                    title: `Delete this ${copy.one} for good?`,
                    description: (
                      <p className="danger-note">
                        {`${supplier}, ${name}: the record and its file in Drive are removed. This cannot be undone. To keep it out of the totals instead, void it.`}
                      </p>
                    ),
                    confirmLabel: 'Delete for good',
                    confirmClassName: 'btn danger',
                  }}
                >
                  <div className="field">
                    <label htmlFor="delete_confirmation">Type DELETE to confirm</label>
                    <input id="delete_confirmation" name="delete_confirmation" placeholder="DELETE" autoComplete="off" required />
                  </div>
                </ActionForm>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {!canEdit && !canVoid && !canDelete ? (
        <p className="muted pt-small">
          {`Your role can look at this ${copy.one} but not change it.`}
        </p>
      ) : null}
    </Shell>
  );
}
