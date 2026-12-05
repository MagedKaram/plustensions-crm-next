// Shared detail page for one Goods (/tax/invoices/[id]) or Expense (/bank/[id]) record.
// Server component; the forms are ActionForm client components running ActionResult actions.
//
// Edit (accounting.edit), clear duplicate (accounting.edit), void / restore (accounting.void) and
// hard delete (accounting.delete) are shown only to roles that have the permission; the actions
// check it again. Records in a locked quarter (lib/periods.ts) cannot be changed.

import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Shell } from '../Shell';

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
  STATUS_LABELS,
  totalMismatch,
  totalMismatchMessage,
  type FieldDef,
} from '@/lib/accounting/fields';
import { displayValue as val, parseLineItems } from '@/lib/accounting/format';
import { accountingKind, type AccountingKind } from '@/lib/accounting/kinds';
import { recordDetailReturnPath, requireAccountingPage } from '@/lib/accounting/page-access';
import { getRecord, isDuplicateRecord, isVoided, type AccountingRecord } from '@/lib/accounting/records';
import { describeAuditDetails, listAudit, type AuditEntry } from '@/lib/audit';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money } from '@/lib/format';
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

const dangerPanel = { border: '1px solid #f0a6a6' } as const;
const warnBox = {
  background: 'var(--warn-soft)',
  color: 'var(--warn)',
  border: '1px solid var(--warn)',
  borderRadius: 'var(--radius-sm)',
  padding: '11px 14px',
  fontWeight: 600,
  fontSize: 13,
  marginBottom: 18,
} as const;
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
          style={{ textTransform: 'uppercase' }}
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
          {!known ? <option value="">{`Keep current (${value || 'none'})`}</option> : null}
          {RECORD_STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABELS[status]}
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

function History({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return null;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>History</h2>
        <span className="pill">{`${entries.length} change(s)`}</span>
      </div>
      <div className="table-wrap cards">
        <table>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Who</th>
              <th scope="col">Action</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td data-label="When" className="mono">{dateTime(entry.created_at)}</td>
                <td data-label="Who">{entry.actor || '—'}</td>
                <td data-label="Action">{entry.action.replace('_', ' ')}</td>
                <td data-label="Details" style={{ wordBreak: 'break-word' }}>
                  {describeAuditDetails(entry.details) || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export async function RecordDetail({ kind, id, actions }: Props) {
  const cfg = accountingKind(kind);
  // Page render: redirect (login / denied) instead of throwing into app/error.tsx.
  const user = await requireAccountingPage(recordDetailReturnPath(cfg, id));
  const labels = cfg.labels;
  const numericId = Number(id);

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
      <Shell title={labels.singular} crumb={labels.singular}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>{`${labels.sentence} could not be loaded`}</h2>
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

  const blockedReason = lockedPeriod
    ? `${lockedPeriod} is locked. Unlock it on the Periods page to change this record.`
    : voided
      ? 'This record is voided. Restore it to change it.'
      : undefined;
  const lockBlockedReason = lockedPeriod ? `${lockedPeriod} is locked. Unlock it on the Periods page first.` : undefined;

  const bind = (action: RecordActionFn): FormAction => action.bind(null, numericId);
  const editable = FIELD_DEFS.filter((def) => columns.has(def.name));
  const number = (invoice.invoice_number as string) || `#${numericId}`;

  const headerActions = (
    <>
      <Link className="btn ghost" href={cfg.listPath}>
        {`Back to ${labels.plural}`}
      </Link>
      {invoice.google_drive_url ? (
        <a className="btn" href={String(invoice.google_drive_url)} target="_blank" rel="noopener">
          Open in Drive
        </a>
      ) : null}
    </>
  );

  return (
    <Shell
      title={String(invoice.company_name || labels.singular)}
      subtitle={`${val(invoice, 'invoice_date')} · ${val(invoice, 'invoice_number')}`}
      crumb={labels.singular}
      actions={headerActions}
    >
      {voided ? (
        <div style={warnBox} role="status">
          {`Voided${invoice.voided_at ? ` on ${dateTime(invoice.voided_at as string)}` : ''}${invoice.voided_by ? ` by ${String(invoice.voided_by)}` : ''}. Reason: ${String(invoice.void_reason || '—')}. It is not counted in totals, reports or exports.`}
        </div>
      ) : null}

      {lockedPeriod ? (
        <div style={warnBox} role="status">
          {`This record is in the locked period ${lockedPeriod}. It cannot be edited, voided or deleted until that period is unlocked.`}
        </div>
      ) : null}

      {lockError ? (
        <div className="login-error" role="alert">
          {`${lockError}. Changes are refused until the lock state can be read.`}
        </div>
      ) : null}

      {!invoice.invoice_date ? (
        <div style={warnBox} role="status">
          This record has no invoice date, so it is left out of reports and period totals. Set the date below.
        </div>
      ) : null}

      {mismatch ? (
        <div style={warnBox} role="status">
          {`Check the amounts: ${totalMismatchMessage(mismatch)}`}
        </div>
      ) : null}

      <section className="kpis" aria-label="Amounts">
        <div className="kpi">
          <div className="kpi-label">Subtotal</div>
          <div className="kpi-value">{money(invoice.subtotal_excl_vat as string | null, currency)}</div>
          <div className="kpi-hint">Excl. VAT</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Shipping</div>
          <div className="kpi-value">{money(invoice.shipping_amount as string | null, currency)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Discount</div>
          <div className="kpi-value">{money(invoice.discount_amount as string | null, currency)}</div>
        </div>
        <div className="kpi is-warn">
          <div className="kpi-label">VAT</div>
          <div className="kpi-value">{money(invoice.vat_amount as string | null, currency)}</div>
          <div className="kpi-hint">{val(invoice, 'vat_rate')}</div>
        </div>
        <div className="kpi is-primary">
          <div className="kpi-label">Total</div>
          <div className="kpi-value">{money(invoice.total_amount as string | null, currency)}</div>
          <div className="kpi-hint">Incl. VAT</div>
        </div>
      </section>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2>Invoice details</h2>
            <RecordBadges cfg={cfg} record={invoice} />
          </div>

          <div className="table-wrap">
            <table>
              <tbody>
                {[
                  ['Company', 'company_name', 'strong'],
                  ['Invoice number', 'invoice_number', 'mono'],
                  ['Invoice date', 'invoice_date', 'mono'],
                  ['Period', '', 'mono'],
                  ['VAT number', 'vat_number', 'mono'],
                  ['Currency', 'currency', ''],
                  ['Category', 'category', ''],
                  ['Payment method', 'payment_method', ''],
                  ['IBAN', 'iban', 'mono'],
                  ['Payment reference', 'payment_reference', 'mono'],
                  ['Processed file', 'processed_file_name', 'mono'],
                  ['Source file', 'source_file_name', 'mono'],
                ]
                  .filter(([, key]) => !key || key in invoice || key === 'company_name')
                  .map(([label, key, className]) => (
                    <tr key={label}>
                      <th scope="row" className="muted" style={{ fontWeight: 500, textAlign: 'left' }}>
                        {label}
                      </th>
                      <td className={className} style={{ wordBreak: 'break-all' }}>
                        {key ? val(invoice, key) : period ? `${period}${lockedPeriod ? ' (locked)' : ''}` : '—'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          {canEdit ? (
            // Stays mounted after the mark is cleared (hidden), so its success message survives.
            <div style={duplicate ? { marginTop: 16 } : undefined}>
              <ActionForm
                key="clear-duplicate"
                action={bind(actions.clearDuplicate)}
                submitLabel="Clear duplicate"
                pendingLabel="Clearing…"
                submitClassName="btn ghost"
                submitAriaLabel={`Clear duplicate mark of ${labels.lower} ${number}`}
                disabledReason={blockedReason}
                hidden={!duplicate}
              >
                <p className="muted" style={{ marginBottom: 10 }}>
                  {`This ${labels.lower} is marked as a duplicate and is not counted in totals. If it is not a duplicate, clear the mark (status becomes success).`}
                </p>
              </ActionForm>
            </div>
          ) : null}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Void</h2>
            <span className="pill">Soft delete</span>
          </div>

          {!canVoid ? (
            <p className="muted">Your role cannot void or restore records.</p>
          ) : !hasVoidColumns ? (
            <>
              <p className="muted" id="void-unavailable">
                Voiding needs database migration 002 (voided_at column on {cfg.table}). Until it is applied,
                only the hard delete below is available.
              </p>
              <button
                className="btn ghost"
                type="button"
                disabled
                title="Voiding needs database migration 002 (voided_at column)."
                aria-describedby="void-unavailable"
              >
                Void
              </button>
            </>
          ) : voided ? (
            // Void and Restore share one key: the same ActionForm instance switches action, so the
            // success message of one survives the re-render that shows the other.
            <ActionForm
              key="void-restore"
              action={bind(actions.restore)}
              submitLabel="Restore"
              pendingLabel="Restoring…"
              submitAriaLabel={`Restore ${labels.lower} ${number}`}
              disabledReason={lockBlockedReason}
            >
              <p className="muted" style={{ marginBottom: 12 }}>
                Restoring makes the record count in totals, reports and exports again.
              </p>
            </ActionForm>
          ) : (
            <ActionForm
              key="void-restore"
              action={bind(actions.void)}
              submitLabel="Void"
              pendingLabel="Voiding…"
              submitClassName="btn danger"
              submitAriaLabel={`Void ${labels.lower} ${number}`}
              disabledReason={lockBlockedReason}
            >
              <p className="muted" style={{ marginBottom: 12 }}>
                A voided record stays in the database (and can be restored) but is left out of totals,
                reports and exports.
              </p>
              <div className="field">
                <label htmlFor="void_reason">Reason (required)</label>
                <input id="void_reason" name="void_reason" required maxLength={500} autoComplete="off" />
              </div>
            </ActionForm>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>{canEdit ? 'Edit record' : 'Review & notes'}</h2>
          <span className="pill">Manual edit</span>
        </div>

        {canEdit && editable.length ? (
          <ActionForm action={bind(actions.save)} submitLabel="Save changes" pendingLabel="Saving…" disabledReason={blockedReason}>
            <fieldset disabled={Boolean(blockedReason)} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <legend className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
                Amounts take a decimal comma or dot (1234,50). The total should equal subtotal + VAT + shipping − discount; a
                mismatch is saved with a warning.
              </legend>
              <div style={fieldGrid}>
                {editable.map((def) => (
                  <FieldInput key={def.name} def={def} record={invoice} idPrefix="edit" />
                ))}
              </div>
            </fieldset>
          </ActionForm>
        ) : (
          <div className="table-wrap">
            <table>
              <tbody>
                <tr>
                  <th scope="row" className="muted" style={{ fontWeight: 500, textAlign: 'left' }}>Notes</th>
                  <td>{val(invoice, 'notes')}</td>
                </tr>
                <tr>
                  <th scope="row" className="muted" style={{ fontWeight: 500, textAlign: 'left' }}>Review reason</th>
                  <td>{val(invoice, 'review_reason')}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {!locksAvailable ? (
          <p className="muted" style={{ marginTop: 12, fontSize: 12.5 }}>
            Period locks are not set up yet (migration 002), so no period is locked.
          </p>
        ) : null}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Line items</h2>
          <span className="pill">{lineItems.length} row(s)</span>
        </div>

        {lineItems.length ? (
          <div className="table-wrap cards">
            <table>
              <thead>
                <tr>
                  <th scope="col" className="num">#</th>
                  <th scope="col">Description</th>
                  <th scope="col" className="num">Qty</th>
                  <th scope="col" className="num">Unit price</th>
                  <th scope="col" className="num">Net</th>
                  <th scope="col">VAT rate</th>
                  <th scope="col" className="num">VAT</th>
                  <th scope="col" className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {lineItems.map((item, idx) => (
                  <tr key={idx}>
                    <td data-label="#" className="num mono">{item.item_order}</td>
                    <td data-label="Description" className="strong">{item.description}</td>
                    <td data-label="Qty" className="num">{item.quantity}</td>
                    <td data-label="Unit price" className="money muted">{item.unit_price}</td>
                    <td data-label="Net" className="money muted">{item.net_amount}</td>
                    <td data-label="VAT rate">{item.vat_rate}</td>
                    <td data-label="VAT" className="money muted">{item.vat_amount}</td>
                    <td data-label="Total" className="money">{item.gross_amount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No line items extracted</strong>
            {`This ${labels.lower} was stored without itemised lines.`}
          </div>
        )}
      </div>

      <History entries={history} />

      {canDelete ? (
        <div className="panel" style={dangerPanel}>
          <div className="panel-head">
            <h2>{`Delete ${labels.singular}`}</h2>
            <span className="pill">Danger zone</span>
          </div>

          <p className="muted" style={{ marginBottom: 12 }}>
            This permanently removes this invoice from the CRM database and its file from Drive. To keep it out of
            totals instead, use Void. To confirm, type DELETE below.
          </p>

          <ActionForm
            action={bind(actions.delete)}
            submitLabel={`Delete ${labels.singular}`}
            pendingLabel="Deleting…"
            submitClassName="btn danger"
            submitAriaLabel={`Delete ${labels.lower} ${number} for good`}
            disabledReason={lockBlockedReason}
          >
            <div className="field">
              <label htmlFor="delete_confirmation">Confirmation</label>
              <input id="delete_confirmation" name="delete_confirmation" placeholder="Type DELETE" autoComplete="off" required />
            </div>
          </ActionForm>
        </div>
      ) : null}
    </Shell>
  );
}
