// Shared list page for Goods (/tax/invoices) and Expenses (/bank). Server component.
//
// Shows every record that is not voided (with status / duplicate / no-date badges), paginated;
// "Show voided" adds voided records with a Voided badge. The totals line counts bookable records
// per currency (lib/accounting/bookable.ts) unless "Include duplicates / manual review" is on.
// Every filter is a GET parameter (q, status, from, to, undated, voided, include, pageSize, page),
// so the search form and the tabs work without JavaScript.

import Link from 'next/link';
import { Fragment } from 'react';

import { UI } from '../NavIcon';
import { Shell } from '../Shell';
import { ExpenseCategories } from '../purchases/ExpenseCategories';
import { RecordRowActions } from '../purchases/RecordRowActions';
import { categoryLabel } from '../purchases/period';

import { Pagination, RecordBadges, UndatedNotice, rangeText } from './parts';

import type { ActionResult } from '@/lib/action-result';
import { exportQueryString } from '@/lib/accounting/export';
import { accountingKind, type AccountingKind, type AccountingKindConfig } from '@/lib/accounting/kinds';
import { recordListReturnPath, requireAccountingPage } from '@/lib/accounting/page-access';
import { listFilters, listHref, readListState, type ListSearchParams, type ListState } from '@/lib/accounting/list-params';
import { PAGE_SIZES } from '@/lib/accounting/paging';
import { countUndated, listRecordPage, type ListSummaryRow, type RecordPage } from '@/lib/accounting/records';
import { getFilteredStatusCounts, type StatusCount } from '@/lib/accounting/stats';
import { getExpenseCategories } from '@/lib/bank';
import { publicErrorMessage } from '@/lib/errors';
import { money, shortDate, sumByCurrency } from '@/lib/format';
import { can } from '@/lib/permissions';
import type { CurrentUser } from '@/lib/session-server';

export type RecordListSearchParams = ListSearchParams;

/** Page wording per kind (the nav names: "Goods invoices", "Expenses"). */
const COPY: Record<AccountingKind, { title: string; subtitle: string; one: string; many: string }> = {
  goods: {
    title: 'Goods invoices',
    subtitle: 'Supplier invoices for stock, read from the files you upload.',
    one: 'goods invoice',
    many: 'goods invoices',
  },
  expenses: {
    title: 'Expenses',
    subtitle: 'Receipts, bills and other business costs, read from the files you upload.',
    one: 'expense',
    many: 'expenses',
  },
};

function listActions(cfg: AccountingKindConfig, state: ListState, user: CurrentUser) {
  const canExport = cfg.exportPath && can(user.role, 'accounting.export');
  const canFullIban = canExport && can(user.role, 'accounting.export_full_iban');

  if (!canExport) return undefined;

  // Export what the list filters select (no page limit). Bookable records only unless
  // "Include duplicates / manual review" is on; IBANs masked unless the full-IBAN link is used.
  // "Show voided" is a display toggle only: voided records never go into these exports.
  const filters = { ...listFilters(state), voided: false, include: state.include };
  const query = exportQueryString(filters);
  const scope =
    state.include === 'all'
      ? 'Everything that matches the filters, duplicates and invoices waiting for review included'
      : 'Processed records that match the filters (no duplicates, nothing waiting for review)';

  return (
    <>
      <a className="btn ghost" href={`${cfg.exportPath}${query ? `?${query}` : ''}`} title={`${scope}. IBANs are partly hidden.`}>
        {UI.download}
        Download CSV
      </a>
      {canFullIban ? (
        <a className="btn ghost" href={`${cfg.exportPath}?${exportQueryString(filters, true)}`} title={`${scope}, with full IBANs.`}>
          {UI.download}
          Download CSV with full IBAN
        </a>
      ) : null}
    </>
  );
}

const STATUS_TABS: Array<{ status: string; label: string }> = [
  { status: '', label: 'All' },
  { status: 'success', label: 'Processed' },
  { status: 'manual_review', label: 'Needs review' },
  { status: 'duplicate', label: 'Duplicate' },
];

function StatusTabs({ cfg, state, counts }: { cfg: AccountingKindConfig; state: ListState; counts: StatusCount[] | null }) {
  const count = (status: string) =>
    counts ? (status ? counts.find((c) => c.status === status)?.count ?? 0 : counts.reduce((n, c) => n + Number(c.count || 0), 0)) : null;
  // Expenses have no duplicate check: show that tab only when it has records or is selected.
  const tabs = STATUS_TABS.filter((tab) => tab.status !== 'duplicate' || cfg.hasIsDuplicate || state.status === 'duplicate' || (count('duplicate') ?? 0) > 0);
  return (
    <nav className="tabs" aria-label="Status">
      {tabs.map((tab) => {
        const n = count(tab.status);
        return (
          <Link
            key={tab.status || 'all'}
            className="tab"
            href={listHref(cfg.listPath, state, { status: tab.status, page: 1 })}
            aria-current={state.status === tab.status ? 'page' : undefined}
          >
            {tab.label}
            {n !== null ? <span className="tab-count">{n}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

function SearchForm({ cfg, state, hasVoidColumns }: { cfg: AccountingKindConfig; state: ListState; hasVoidColumns: boolean }) {
  const id = (name: string) => `${cfg.kind}-filter-${name}`;
  const many = COPY[cfg.kind].many;
  return (
    <form className="btn-row no-print pt-search" method="get" role="search" aria-label={`Search ${many}`}>
      <div className="search-field pt-search-field">
        {UI.search}
        <input
          id={id('q')}
          name="q"
          type="search"
          placeholder="Search supplier, invoice or VAT number"
          aria-label="Search supplier, invoice number, VAT number or file"
          defaultValue={state.q}
        />
      </div>
      {state.status ? <input type="hidden" name="status" value={state.status} /> : null}
      <details className="filter-more">
        <summary className="btn ghost">{UI.filter}More filters</summary>
        <div className="filter-sheet">
          <div>
            <label htmlFor={id('from')}>From date</label>
            <input id={id('from')} type="date" name="from" defaultValue={state.from} />
          </div>
          <div>
            <label htmlFor={id('to')}>To date</label>
            <input id={id('to')} type="date" name="to" defaultValue={state.to} />
          </div>
          <div>
            <label htmlFor={id('pageSize')}>Per page</label>
            <select id={id('pageSize')} name="pageSize" defaultValue={String(state.pageSize)}>
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {`${size} ${many}`}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="pt-checks">
            <legend className="visually-hidden">Show</legend>
            <label className="pt-check">
              <input type="checkbox" name="undated" value="1" defaultChecked={state.undated} />
              Only without an invoice date
            </label>
            {hasVoidColumns ? (
              <label className="pt-check">
                <input type="checkbox" name="voided" value="1" defaultChecked={state.voided} />
                Show voided
              </label>
            ) : null}
            <label className="pt-check">
              <input type="checkbox" name="include" value="all" defaultChecked={state.include === 'all'} />
              Count duplicates and invoices waiting for review in the totals and the download
            </label>
          </fieldset>
          <div className="btn-row">
            <button className="btn" type="submit">
              Apply
            </button>
            <Link className="btn ghost" href={cfg.listPath}>
              Reset
            </Link>
          </div>
        </div>
      </details>
      <button className="btn visually-hidden" type="submit" tabIndex={-1}>
        Search
      </button>
    </form>
  );
}

/** Removable chips for the filters that are set (the status is shown by the tabs). */
function ActiveFilters({ cfg, state }: { cfg: AccountingKindConfig; state: ListState }) {
  const chips: Array<{ key: string; label: string; href: string }> = [];
  const without = (overrides: Partial<ListState>) => listHref(cfg.listPath, state, { ...overrides, page: 1 });
  if (state.q) chips.push({ key: 'q', label: `Search: ${state.q}`, href: without({ q: '' }) });
  if (state.from) chips.push({ key: 'from', label: `From ${shortDate(state.from)}`, href: without({ from: '' }) });
  if (state.to) chips.push({ key: 'to', label: `Until ${shortDate(state.to)}`, href: without({ to: '' }) });
  if (state.undated) chips.push({ key: 'undated', label: 'Without a date', href: without({ undated: false }) });
  if (state.voided) chips.push({ key: 'voided', label: 'Voided shown', href: without({ voided: false }) });
  if (state.include === 'all') chips.push({ key: 'include', label: 'Duplicates and review counted', href: without({ include: 'bookable' }) });
  if (!chips.length) return null;
  return (
    <div className="btn-row no-print pt-chips" role="group" aria-label="Active filters">
      {chips.map((chip) => (
        <span className="chip" key={chip.key}>
          {chip.label}
          <Link href={chip.href} aria-label={`Remove filter ${chip.label}`}>
            ×
          </Link>
        </span>
      ))}
      <Link className="btn quiet small" href={listHref(cfg.listPath, { status: state.status, pageSize: state.pageSize })}>
        Clear all
      </Link>
    </div>
  );
}

const moneyList = (rows: ListSummaryRow[], pick: (row: ListSummaryRow) => string | number) => {
  const totals = sumByCurrency(rows.map((row) => ({ currency: row.currency, amount: pick(row) }))).filter((t) => t.amount !== 0);
  if (!totals.length) return money(0);
  // One amount per currency, each kept on one line.
  return totals.map((t, i) => (
    <Fragment key={t.currency}>
      {i > 0 ? ', ' : null}
      <span className="nowrap">{money(t.amount, t.currency)}</span>
    </Fragment>
  ));
};

/** What the totals of the matching records are (never adding currencies together). */
function TotalsLine({ data, state, kind }: { data: RecordPage; state: ListState; kind: AccountingKind }) {
  const rows = data.summary;
  const sum = (key: 'bookable_count' | 'other_count' | 'voided_count') => rows.reduce((n, row) => n + (Number(row[key]) || 0), 0);
  const bookable = sum('bookable_count');
  const other = sum('other_count');
  const voided = sum('voided_count');
  const { one, many } = COPY[kind];
  const noun = (n: number) => `${n} ${n === 1 ? one : many}`;
  const all = state.include === 'all';

  return (
    <div className="pt-totals" aria-live="polite">
      <div className="pt-total">
        <span className="pt-total-label">{all ? 'Total, duplicates and review included' : 'Counted total'}</span>
        <span className="pt-total-value money">
          {all ? moneyList(rows, (r) => Number(r.bookable_total) + Number(r.other_total)) : moneyList(rows, (r) => r.bookable_total)}
        </span>
        <span className="sub">{noun(all ? bookable + other : bookable)}</span>
      </div>
      {other > 0 ? (
        <div className="pt-total">
          <span className="pt-total-label">{all ? 'Of which duplicates or waiting for review' : 'Not counted: duplicates or waiting for review'}</span>
          <span className="pt-total-value money">{moneyList(rows, (r) => r.other_total)}</span>
          <span className="sub">{noun(other)}</span>
        </div>
      ) : null}
      {voided > 0 ? (
        <div className="pt-total">
          <span className="pt-total-label">Voided, never counted</span>
          <span className="pt-total-value money">{moneyList(rows, (r) => r.voided_total)}</span>
          <span className="sub">{noun(voided)}</span>
        </div>
      ) : null}
    </div>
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
  const copy = COPY[cfg.kind];
  const state = readListState(searchParams);
  // Page render: a signed-out / disabled user is sent to /login (back here afterwards), a role
  // without accounting.view to /?denied=1, instead of an error page. Server actions keep
  // requirePermission.
  const user = await requireAccountingPage(recordListReturnPath(cfg, state));
  const canDelete = can(user.role, 'accounting.delete');
  const canUpload = can(user.role, 'accounting.upload');

  let data: RecordPage | null = null;
  let undated = 0;
  let statusCounts: StatusCount[] | null = null;
  let categories = new Map<number, string>();
  let error: string | null = null;

  try {
    [data, undated, statusCounts] = await Promise.all([
      listRecordPage(cfg, listFilters(state), state),
      countUndated(cfg),
      // Same filters as the list (status ignored), so each tab shows how many rows it would list.
      getFilteredStatusCounts(cfg, listFilters(state)).catch(() => null),
    ]);
    if (cfg.kind === 'expenses' && data.rows.length) {
      categories = await getExpenseCategories(data.rows.map((row) => Number(row.id))).catch(() => new Map<number, string>());
    }
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load data from the database', `page ${cfg.listPath}`);
  }

  const showCategory = cfg.kind === 'expenses' && categories.size > 0;
  const hasFilters = Boolean(state.q || state.status || state.from || state.to || state.undated || state.voided);

  return (
    <Shell title={copy.title} subtitle={copy.subtitle} actions={listActions(cfg, state, user)}>
      {error || !data ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>{`${copy.title} could not be loaded`}</h2>
            <span className="pill">Database</span>
          </div>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <>
          {!state.undated ? <UndatedNotice cfg={cfg} count={undated} /> : null}

          {cfg.kind === 'expenses' && !hasFilters ? <ExpenseCategories /> : null}

          <section className="panel flush pt-list" aria-labelledby={`${cfg.kind}-list-title`}>
            <div className="panel-head pt-list-head">
              <h2 id={`${cfg.kind}-list-title`} className="visually-hidden">{`${copy.title} list`}</h2>
              <StatusTabs cfg={cfg} state={state} counts={statusCounts} />
              <SearchForm cfg={cfg} state={state} hasVoidColumns={data.columns.has('voided_at')} />
            </div>
            <ActiveFilters cfg={cfg} state={state} />

            {state.ignored.length ? (
              <p className="alert warn pt-inset" role="alert">
                {`Some filters were not valid and were ignored: ${state.ignored.join(', ')}.`}
              </p>
            ) : null}

            <TotalsLine data={data} state={state} kind={cfg.kind} />

            <div className="table-wrap cards pt-table">
              {data.rows.length ? (
                <table>
                  <caption className="visually-hidden">{`${copy.title}, page ${data.page}`}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Supplier</th>
                      <th scope="col">Date</th>
                      {showCategory ? <th scope="col">Category</th> : null}
                      <th scope="col" className="num pt-hide-phone">Subtotal</th>
                      <th scope="col" className="num pt-hide-phone">VAT</th>
                      <th scope="col" className="num">Total</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="num">
                        <span className="visually-hidden">Actions</span>
                      </th>
                    </tr>
                  </thead>

                  <tbody>
                    {data.rows.map((row) => {
                      const numericId = Number(row.id);
                      const href = cfg.detailPath(String(row.id));
                      const currency = (row.currency as string) || null;
                      const invoiceNumber = (row.invoice_number as string) || '';
                      const number = invoiceNumber || `#${row.id}`;
                      const supplier = (row.company_name as string) || 'Unknown supplier';
                      const name = `${copy.one} ${number}`;
                      const category = categories.get(numericId);
                      const vatNumber = (row.vat_number as string) || '';
                      const details = [invoiceNumber ? `Invoice ${invoiceNumber}` : 'No invoice number', vatNumber ? `VAT ${vatNumber}` : ''].filter(Boolean).join(', ');

                      return (
                        <tr key={String(row.id)} className={row.voided_at ? 'pt-voided' : undefined}>
                          <td data-label="Supplier" className="cell-clip">
                            <Link className="main-cell" href={href} title={supplier}>
                              {supplier}
                            </Link>
                            <span className="sub">{details}</span>
                          </td>
                          <td data-label="Date" className="nowrap">
                            {row.invoice_date ? shortDate(row.invoice_date as string | Date) : <span className="muted">No date</span>}
                          </td>
                          {showCategory ? (
                            <td data-label="Category" className="nowrap">
                              {category ? categoryLabel(category) : <span className="muted">—</span>}
                            </td>
                          ) : null}
                          <td data-label="Subtotal" className="num muted nowrap pt-hide-phone">
                            {money(row.subtotal_excl_vat as string | null, currency)}
                          </td>
                          <td data-label="VAT" className="num muted nowrap pt-hide-phone">
                            {money(row.vat_amount as string | null, currency)}
                          </td>
                          <td data-label="Total" className="money num">
                            {money(row.total_amount as string | null, currency)}
                          </td>
                          <td data-label="Status">
                            <RecordBadges cfg={cfg} record={row} showVoided={state.voided} />
                          </td>
                          <td data-label="" className={showCategory ? 'num pt-cell-wide' : 'num'}>
                            <RecordRowActions
                              detailHref={href}
                              fileUrl={row.google_drive_url ? String(row.google_drive_url) : null}
                              name={name}
                              deleteAction={canDelete ? deleteAction.bind(null, numericId) : undefined}
                              deleteTitle={`Delete ${name}?`}
                              deleteMessage={`This deletes ${supplier}, ${name}, for good: the record and its file in Drive. It cannot be undone. To keep it out of the totals instead, open it and void it.`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="empty">
                  <strong>{hasFilters ? `No ${copy.many} match` : `No ${copy.many} yet`}</strong>
                  {hasFilters
                    ? 'Try another tab, change the search or clear the filters.'
                    : 'Upload an invoice or receipt and it shows up here once it is read.'}
                  <div className="btn-row">
                    {hasFilters ? (
                      <Link className="btn ghost small" href={cfg.listPath}>
                        Clear filters
                      </Link>
                    ) : null}
                    {!hasFilters && canUpload ? (
                      <Link className="btn small" href="/tax/upload">
                        Upload an invoice
                      </Link>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-list-foot">
              <span className="result-meta" role="status">
                {rangeText(data.page, data.pageSize, data.total, copy.many)}
              </span>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} href={(page) => listHref(cfg.listPath, state, { page })} />
            </div>
          </section>
        </>
      )}
    </Shell>
  );
}
