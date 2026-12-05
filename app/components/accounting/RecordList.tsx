// Shared list page for Goods (/tax/invoices) and Expenses (/bank). Server component.
//
// Shows every record that is not voided (with status / duplicate / no-date badges), paginated;
// "Show voided" adds voided records with a Voided badge. The totals line counts bookable records
// per currency (lib/accounting/bookable.ts) unless "Include duplicates / manual review" is on.

import Link from 'next/link';

import { Shell } from '../Shell';
import { TableDeleteButton } from '../TableDeleteButton';

import { Pagination, RecordBadges, UndatedNotice } from './parts';

import type { ActionResult } from '@/lib/action-result';
import { exportQueryString } from '@/lib/accounting/export';
import { listTotalsText } from '@/lib/accounting/format';
import { RECORD_STATUSES, STATUS_LABELS } from '@/lib/accounting/fields';
import { accountingKind, type AccountingKind, type AccountingKindConfig } from '@/lib/accounting/kinds';
import { recordListReturnPath, requireAccountingPage } from '@/lib/accounting/page-access';
import { listFilters, listHref, readListState, type ListSearchParams, type ListState } from '@/lib/accounting/list-params';
import { PAGE_SIZES } from '@/lib/accounting/paging';
import { countUndated, listRecordPage, type RecordPage } from '@/lib/accounting/records';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, money } from '@/lib/format';
import { can } from '@/lib/permissions';
import type { CurrentUser } from '@/lib/session-server';

export type RecordListSearchParams = ListSearchParams;

function listActions(cfg: AccountingKindConfig, state: ListState, user: CurrentUser) {
  const canExport = cfg.exportPath && can(user.role, 'accounting.export');
  const canFullIban = canExport && can(user.role, 'accounting.export_full_iban');
  const canUpload = cfg.uploadPath && can(user.role, 'accounting.upload');

  if (!canExport && !canUpload) return undefined;

  // Export what the list filters select (no page limit). Bookable records only unless
  // "Include duplicates / manual review" is on; IBANs masked unless the full-IBAN link is used.
  // "Show voided" is a display toggle only: voided records never go into these exports.
  const filters = { ...listFilters(state), voided: false, include: state.include };
  const query = exportQueryString(filters);
  const scope =
    state.include === 'all'
      ? 'All records matching the filters, duplicates and manual review included'
      : 'Bookable records matching the filters (no duplicates, no manual review)';

  return (
    <>
      {canExport ? (
        <a className="btn ghost" href={`${cfg.exportPath}${query ? `?${query}` : ''}`} title={`${scope}; IBANs masked`}>
          Export CSV
        </a>
      ) : null}

      {canFullIban ? (
        <a className="btn ghost" href={`${cfg.exportPath}?${exportQueryString(filters, true)}`} title={`${scope}; full IBANs`}>
          Export with full IBAN
        </a>
      ) : null}

      {canUpload ? (
        <Link className="btn" href={cfg.uploadPath!}>
          Upload invoice
        </Link>
      ) : null}
    </>
  );
}

const checkboxLabel = { display: 'inline-flex', gap: 6, alignItems: 'center', margin: 0, fontWeight: 600 } as const;
const checkbox = { width: 'auto', margin: 0 } as const;

function Filters({ cfg, state, hasVoidColumns }: { cfg: AccountingKindConfig; state: ListState; hasVoidColumns: boolean }) {
  const id = (name: string) => `${cfg.kind}-filter-${name}`;
  return (
    <form className="filters" method="get" role="search" aria-label={`Filter ${cfg.labels.lowerPlural}`} style={{ alignItems: 'flex-end' }}>
      <div className="grow">
        <label htmlFor={id('q')}>Search</label>
        <input id={id('q')} name="q" placeholder="Company, invoice #, VAT, file name" defaultValue={state.q} />
      </div>

      <div>
        <label htmlFor={id('status')}>Status</label>
        <select id={id('status')} name="status" defaultValue={state.status}>
          <option value="">All statuses</option>
          {RECORD_STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABELS[status]}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={id('from')}>From date</label>
        <input id={id('from')} type="date" name="from" defaultValue={state.from} style={{ width: 'auto' }} />
      </div>

      <div>
        <label htmlFor={id('to')}>To date</label>
        <input id={id('to')} type="date" name="to" defaultValue={state.to} style={{ width: 'auto' }} />
      </div>

      <div>
        <label htmlFor={id('pageSize')}>Per page</label>
        <select id={id('pageSize')} name="pageSize" defaultValue={String(state.pageSize)}>
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </div>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', flexBasis: '100%' }}>
        <label style={checkboxLabel}>
          <input type="checkbox" name="undated" value="1" defaultChecked={state.undated} style={checkbox} />
          Only without invoice date
        </label>

        {hasVoidColumns ? (
          <label style={checkboxLabel}>
            <input type="checkbox" name="voided" value="1" defaultChecked={state.voided} style={checkbox} />
            Show voided
          </label>
        ) : null}

        <label style={checkboxLabel}>
          <input type="checkbox" name="include" value="all" defaultChecked={state.include === 'all'} style={checkbox} />
          Include duplicates / manual review in totals and export
        </label>

        <button className="btn" type="submit">
          Apply filters
        </button>

        <Link className="btn ghost" href={cfg.listPath}>
          Reset
        </Link>
      </div>
    </form>
  );
}

function TotalsLine({ data, state }: { data: RecordPage; state: ListState }) {
  // Voided records (listed with "Show voided") are never added to a total; see listTotalsText.
  return (
    <p className="result-meta" aria-live="polite" style={{ margin: '0 0 12px' }}>
      {listTotalsText(data.summary, data.total, state.include)}
    </p>
  );
}

type Props = {
  kind: AccountingKind;
  searchParams: RecordListSearchParams;
  /** Row hard-delete server action of this kind, called as action(id, previous, formData). */
  deleteAction: (id: number, previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;
};

export async function RecordList({ kind, searchParams, deleteAction }: Props) {
  const cfg = accountingKind(kind);
  const labels = cfg.labels;
  const state = readListState(searchParams);
  // Page render: a signed-out / disabled user is sent to /login (back here afterwards), a role
  // without accounting.view to /?denied=1, instead of an error page. Server actions keep
  // requirePermission.
  const user = await requireAccountingPage(recordListReturnPath(cfg, state));
  const canDelete = can(user.role, 'accounting.delete');

  let data: RecordPage | null = null;
  let undated = 0;
  let error: string | null = null;

  try {
    [data, undated] = await Promise.all([listRecordPage(cfg, listFilters(state), state), countUndated(cfg)]);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load data from the database', `page ${cfg.listPath}`);
  }

  return (
    <Shell
      title={labels.plural}
      subtitle={`Processed records from the ${labels.lower} pipeline.`}
      crumb={labels.plural}
      actions={listActions(cfg, state, user)}
    >
      {error || !data ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>{`${labels.sentencePlural} could not be loaded`}</h2>
            <span className="pill">Database</span>
          </div>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <>
          {!state.undated ? <UndatedNotice cfg={cfg} count={undated} /> : null}

          <section className="panel" aria-label={labels.plural}>
            <Filters cfg={cfg} state={state} hasVoidColumns={data.columns.has('voided_at')} />

            {state.ignored.length ? (
              <p className="login-error" role="alert">
                {`Ignored invalid filter value(s): ${state.ignored.join(', ')}.`}
              </p>
            ) : null}

            <TotalsLine data={data} state={state} />

            {data.rows.length ? (
              <>
                <div className="table-wrap cards">
                  <table>
                    <caption style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
                      {`${labels.plural}, page ${data.page}`}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Company</th>
                        <th scope="col">Invoice #</th>
                        <th scope="col">VAT #</th>
                        <th scope="col" className="num">Subtotal</th>
                        <th scope="col" className="num">VAT</th>
                        <th scope="col" className="num">Total</th>
                        <th scope="col">Status</th>
                        <th scope="col">File</th>
                        {canDelete ? <th scope="col">Delete</th> : null}
                      </tr>
                    </thead>

                    <tbody>
                      {data.rows.map((row) => {
                        const numericId = Number(row.id);
                        const href = cfg.detailPath(String(row.id));
                        const currency = (row.currency as string) || null;
                        const number = (row.invoice_number as string) || `#${row.id}`;

                        return (
                          <tr key={String(row.id)} style={row.voided_at ? { opacity: 0.6 } : undefined}>
                            <td data-label="Date" className="mono">
                              {dateOnly(row.invoice_date as string | Date | null)}
                            </td>
                            <td data-label="Company">
                              <Link href={href}>{(row.company_name as string) || 'Unknown'}</Link>
                            </td>
                            <td data-label="Invoice #" className="mono">
                              <Link href={href} aria-label={`Open ${labels.lower} ${number}`}>
                                {(row.invoice_number as string) || '—'}
                              </Link>
                            </td>
                            <td data-label="VAT #" className="mono muted">
                              {(row.vat_number as string) || '—'}
                            </td>
                            <td data-label="Subtotal" className="money muted num">
                              {money(row.subtotal_excl_vat as string | null, currency)}
                            </td>
                            <td data-label="VAT" className="money muted num">
                              {money(row.vat_amount as string | null, currency)}
                            </td>
                            <td data-label="Total" className="money num">
                              {money(row.total_amount as string | null, currency)}
                            </td>
                            <td data-label="Status">
                              <RecordBadges cfg={cfg} record={row} showVoided={state.voided} />
                            </td>
                            <td data-label="File">
                              {row.google_drive_url ? (
                                <a
                                  href={String(row.google_drive_url)}
                                  target="_blank"
                                  rel="noopener"
                                  aria-label={`Open the file of ${labels.lower} ${number} in Drive`}
                                >
                                  Open
                                </a>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            {canDelete ? (
                              <td data-label="Delete">
                                <TableDeleteButton
                                  action={deleteAction.bind(null, numericId)}
                                  label="Delete"
                                  ariaLabel={`Delete ${labels.lower} ${number}`}
                                  confirmMessage={`Delete ${labels.singular} ${number} for good (database row and Drive file)? This cannot be undone. To keep it out of totals instead, open it and use Void.`}
                                />
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <Pagination
                  page={data.page}
                  pageSize={data.pageSize}
                  total={data.total}
                  href={(page) => listHref(cfg.listPath, state, { page })}
                />
              </>
            ) : (
              <div className="empty">
                <strong>{`No ${labels.lowerPlural} match these filters`}</strong>
                Clear the search or widen the date range.
              </div>
            )}
          </section>
        </>
      )}
    </Shell>
  );
}
