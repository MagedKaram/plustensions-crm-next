// Close a quarter: the last 8 quarters with bookable Goods / Expense totals per currency and their
// lock state. Viewing needs accounting.view; locking and unlocking need accounting.lock.
// A locked quarter's records cannot be edited, voided, restored or deleted (lib/periods.ts).

import type { Metadata } from 'next';
import Link from 'next/link';

import { ActionForm } from '../components/accounting/ActionForm';
import { UI } from '../components/NavIcon';
import { Shell } from '../components/Shell';

import { lockPeriodAction, unlockPeriodAction } from './actions';

import { EXPENSES, GOODS, type AccountingKindConfig } from '@/lib/accounting/kinds';
import { requireAccountingPage } from '@/lib/accounting/page-access';
import { getQuarterTotals, type QuarterTotals } from '@/lib/accounting/stats';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money, shortDate } from '@/lib/format';
import { actorLabel } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { listPeriodLocks, quarterRange, recentQuarters, type PeriodLock, type PeriodLockState } from '@/lib/periods';
import { MONTH_NAMES } from '@/lib/report-range';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Close a quarter' };

const QUARTERS = 8;

type KindTotals = { rows: QuarterTotals[]; error: string | null };

async function loadTotals(cfg: AccountingKindConfig, from: string, to: string): Promise<KindTotals> {
  try {
    return { rows: await getQuarterTotals(cfg, from, to), error: null };
  } catch (e) {
    return { rows: [], error: publicErrorMessage(e, `Could not load ${cfg.labels.lowerPlural}`, `page /periods ${cfg.kind}`) };
  }
}

/** '2026-Q3' -> 'Q3 2026' */
function quarterName(period: string): string {
  const [year, q] = period.split('-');
  return `${q} ${year}`;
}

/** '2026-Q3' -> 'July to September' */
function quarterMonths(period: string): string {
  const startMonth = Number(quarterRange(period).from.slice(5, 7));
  return `${MONTH_NAMES[startMonth - 1]} to ${MONTH_NAMES[startMonth + 1]}`;
}

function TotalsCell({ totals, period, cfg }: { totals: KindTotals; period: string; cfg: AccountingKindConfig }) {
  if (totals.error) return <span className="muted">Not available</span>;
  const rows = totals.rows.filter((row) => row.period === period);
  if (!rows.length) return <span className="muted">Nothing booked</span>;
  const { from, to } = quarterRange(period);
  // The list's "to" filter is inclusive, so end on the quarter's last day.
  const last = new Date(`${to}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  const href = `${cfg.listPath}?from=${from}&to=${last.toISOString().slice(0, 10)}`;
  // Expenses are named as on their list ("12 expenses"); goods records stay "invoices".
  const [one, many] = cfg.kind === 'expenses' ? ['expense', 'expenses'] : ['invoice', 'invoices'];
  return (
    <span className="per-totals">
      {rows.map((row) => {
        const count = Number(row.count || 0);
        return (
          <span key={row.currency}>
            <span className="money">{money(row.total, row.currency)}</span>
            <span className="sub">
              {count} {count === 1 ? one : many}, VAT {money(row.vat, row.currency)}
            </span>
          </span>
        );
      })}
      <Link className="sub no-print" href={href} aria-label={`Show ${many}: ${cfg.labels.lowerPlural} of ${quarterName(period)}`}>
        Show {many}
      </Link>
    </span>
  );
}

function LockStatus({ lock }: { lock: PeriodLock | undefined }) {
  if (!lock) return <span className="badge other">Open</span>;
  return (
    <span className="per-status">
      <span className="badge ok">Locked</span>
      <span className="sub" title={`Locked ${dateTime(lock.locked_at)}`}>
        {shortDate(lock.locked_at, 'time')}
        {lock.locked_by ? `, by ${actorLabel(lock.locked_by)}` : ''}
      </span>
      {lock.note ? <span className="per-note">{lock.note}</span> : null}
    </span>
  );
}

export default async function PeriodsPage() {
  // Page render: redirect (login / denied) instead of throwing into app/error.tsx.
  const user = await requireAccountingPage('/periods');
  const canLock = can(user.role, 'accounting.lock');

  const quarters = recentQuarters(QUARTERS);
  const from = quarterRange(quarters[quarters.length - 1]).from;
  const to = quarterRange(quarters[0]).to;

  let locks: PeriodLockState = { available: false, locks: [] };
  let lockError: string | null = null;

  const [goods, expenses] = await Promise.all([loadTotals(GOODS, from, to), loadTotals(EXPENSES, from, to)]);

  try {
    locks = await listPeriodLocks();
  } catch (e) {
    lockError = publicErrorMessage(e, 'Could not read the period locks', 'page /periods locks');
  }

  const lockByPeriod = new Map(locks.locks.map((lock) => [lock.period, lock]));
  const showControls = canLock && locks.available && !lockError;

  return (
    <Shell
      title="Close a quarter"
      subtitle="After you file the VAT return, lock the quarter so its goods and expense records can no longer change."
    >
      <div className="pt-periods">
        {!locks.available && !lockError ? (
          <div className="alert info" role="note">
            {UI.alert}
            <div>
              <strong>Quarter locks are not set up yet.</strong> They need database migration 002 (table
              accounting_period_locks). Until it is applied every quarter stays open and cannot be locked.
            </div>
          </div>
        ) : null}

        {lockError ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head">
              <h2>Lock state could not be loaded</h2>
            </div>
            <div className="msg">{lockError}</div>
          </div>
        ) : null}

        {[goods, expenses].some((t) => t.error) ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head">
              <h2>Some totals could not be loaded</h2>
            </div>
            {goods.error ? <div className="msg">{`Goods: ${goods.error}`}</div> : null}
            {expenses.error ? <div className="msg">{`Expenses: ${expenses.error}`}</div> : null}
          </div>
        ) : null}

        <section className="panel flush" aria-labelledby="quarters-title">
          <div className="panel-head">
            <div>
              <h2 id="quarters-title">Last {QUARTERS} quarters</h2>
              <p>Totals count bookable records with an invoice date, incl. VAT.</p>
            </div>
          </div>
          <p className="per-intro">
            Duplicates, records waiting for review and voided records are left out. A locked quarter&apos;s records cannot
            be edited, voided, restored or deleted.
            {!canLock && locks.available ? ' Your role can see the locks but not change them.' : ''}
          </p>

          <div className="table-wrap cards">
            <table>
              <caption className="visually-hidden">Quarters, their totals and lock state</caption>
              <thead>
                <tr>
                  <th scope="col">Quarter</th>
                  <th scope="col">Goods</th>
                  <th scope="col">Expenses</th>
                  <th scope="col">Status</th>
                  {showControls ? (
                    <th scope="col" className="num">
                      <span className="visually-hidden">Action</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {quarters.map((period) => {
                  const lock = lockByPeriod.get(period);
                  const name = quarterName(period);
                  return (
                    <tr key={period}>
                      <th scope="row">
                        <span className="per-quarter">{name}</span>
                        <span className="sub">{quarterMonths(period)}</span>
                      </th>
                      <td data-label="Goods">
                        <TotalsCell totals={goods} period={period} cfg={GOODS} />
                      </td>
                      <td data-label="Expenses">
                        <TotalsCell totals={expenses} period={period} cfg={EXPENSES} />
                      </td>
                      <td data-label="Status" className="per-wide">
                        <LockStatus lock={lock} />
                      </td>
                      {showControls ? (
                        <td data-label="" className="per-action per-wide">
                          {/* Lock and Unlock share one key so the success message survives the swap. */}
                          {lock ? (
                            <ActionForm
                              key="lock-unlock"
                              className="per-form"
                              action={unlockPeriodAction.bind(null, period)}
                              submitLabel="Unlock"
                              pendingLabel="Unlocking…"
                              submitClassName="btn danger ghost small"
                              submitAriaLabel={`Unlock ${name}`}
                              confirmMessage={`Unlock ${name}? Its goods and expense records can then be edited, voided and deleted again.`}
                            />
                          ) : (
                            <ActionForm
                              key="lock-unlock"
                              className="per-form"
                              action={lockPeriodAction.bind(null, period)}
                              submitLabel="Lock quarter"
                              pendingLabel="Locking…"
                              submitClassName="btn small"
                              submitAriaLabel={`Lock quarter ${name}`}
                              confirmMessage={`Lock ${name}? Its goods and expense records can then no longer be edited, voided or deleted.`}
                            >
                              <details className="per-note-toggle">
                                <summary>Add a note</summary>
                                <label htmlFor={`note-${period}`}>Note (optional)</label>
                                <input
                                  id={`note-${period}`}
                                  name="note"
                                  maxLength={500}
                                  autoComplete="off"
                                  placeholder="For example: VAT return filed"
                                />
                              </details>
                            </ActionForm>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Shell>
  );
}
