// Accounting periods: the last 8 quarters with bookable Goods / Expense totals per currency and
// their lock state. Viewing needs accounting.view; locking and unlocking need accounting.lock.
// A locked quarter's records cannot be edited, voided, restored or deleted (lib/periods.ts).

import Link from 'next/link';

import { Shell } from '../components/Shell';
import { ActionForm } from '../components/accounting/ActionForm';

import { lockPeriodAction, unlockPeriodAction } from './actions';

import { EXPENSES, GOODS, type AccountingKindConfig } from '@/lib/accounting/kinds';
import { requireAccountingPage } from '@/lib/accounting/page-access';
import { getQuarterTotals, type QuarterTotals } from '@/lib/accounting/stats';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money } from '@/lib/format';
import { can } from '@/lib/permissions';
import { listPeriodLocks, quarterRange, recentQuarters, type PeriodLockState } from '@/lib/periods';

export const dynamic = 'force-dynamic';

const QUARTERS = 8;

type KindTotals = { rows: QuarterTotals[]; error: string | null };

async function loadTotals(cfg: AccountingKindConfig, from: string, to: string): Promise<KindTotals> {
  try {
    return { rows: await getQuarterTotals(cfg, from, to), error: null };
  } catch (e) {
    return { rows: [], error: publicErrorMessage(e, `Could not load ${cfg.labels.lowerPlural}`, `page /periods ${cfg.kind}`) };
  }
}

function TotalsCell({ totals, period, cfg }: { totals: KindTotals; period: string; cfg: AccountingKindConfig }) {
  if (totals.error) return <span className="muted">—</span>;
  const rows = totals.rows.filter((row) => row.period === period);
  if (!rows.length) return <span className="muted">{money(0)}</span>;
  const { from, to } = quarterRange(period);
  // The list's "to" filter is inclusive, so end on the quarter's last day.
  const last = new Date(`${to}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  const href = `${cfg.listPath}?from=${from}&to=${last.toISOString().slice(0, 10)}`;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {rows.map((row) => (
        <span key={row.currency}>
          <span className="money">{money(row.total, row.currency)}</span>{' '}
          <span className="muted" style={{ fontSize: 12 }}>{`VAT ${money(row.vat, row.currency)} · ${row.count} inv.`}</span>
        </span>
      ))}
      <Link href={href} style={{ fontSize: 12 }} aria-label={`Show ${cfg.labels.lowerPlural} of ${period}`}>
        Show records
      </Link>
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
      title="Accounting periods"
      subtitle="Quarterly totals of bookable goods and expense invoices, and which quarters are locked."
      crumb="Periods"
    >
      {!locks.available && !lockError ? (
        <div className="panel" role="note">
          <strong>Period locks are not set up yet.</strong>{' '}
          <span className="muted">
            They need database migration 002 (table accounting_period_locks). Until it is applied every period is open and
            cannot be locked.
          </span>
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

      <section className="panel" aria-label="Quarters">
        <div className="panel-head">
          <h2>Last {QUARTERS} quarters</h2>
          <span className="pill">Bookable records only</span>
        </div>

        <p className="muted" style={{ marginBottom: 14, fontSize: 12.5 }}>
          Totals leave out duplicates, records waiting for manual review, voided records and records without an invoice
          date. A locked quarter&apos;s records cannot be edited, voided, restored or deleted.
          {!canLock && locks.available ? ' Your role can view locks but not change them.' : ''}
        </p>

        <div className="table-wrap cards">
          <table>
            <thead>
              <tr>
                <th scope="col">Quarter</th>
                <th scope="col">Goods</th>
                <th scope="col">Expenses</th>
                <th scope="col">Status</th>
                {showControls ? <th scope="col">Action</th> : null}
              </tr>
            </thead>
            <tbody>
              {quarters.map((period) => {
                const lock = lockByPeriod.get(period);
                return (
                  <tr key={period}>
                    <th scope="row" className="mono" data-label="Quarter" style={{ textAlign: 'left' }}>
                      {period}
                    </th>
                    <td data-label="Goods">
                      <TotalsCell totals={goods} period={period} cfg={GOODS} />
                    </td>
                    <td data-label="Expenses">
                      <TotalsCell totals={expenses} period={period} cfg={EXPENSES} />
                    </td>
                    <td data-label="Status">
                      {lock ? (
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span className="badge failed">Locked</span>
                          <span className="muted" style={{ fontSize: 12 }}>
                            {`${dateTime(lock.locked_at)}${lock.locked_by ? ` by ${lock.locked_by}` : ''}`}
                            {lock.note ? ` · ${lock.note}` : ''}
                          </span>
                        </span>
                      ) : (
                        <span className="badge success">Open</span>
                      )}
                    </td>
                    {showControls ? (
                      <td data-label="Action">
                        {/* Lock and Unlock share one key so the success message survives the swap. */}
                        {lock ? (
                          <ActionForm
                            key="lock-unlock"
                            action={unlockPeriodAction.bind(null, period)}
                            submitLabel="Unlock"
                            pendingLabel="Unlocking…"
                            submitClassName="btn ghost small"
                            submitAriaLabel={`Unlock ${period}`}
                            confirmMessage={`Unlock ${period}? Its records can then be edited, voided and deleted again.`}
                          />
                        ) : (
                          <ActionForm
                            key="lock-unlock"
                            action={lockPeriodAction.bind(null, period)}
                            submitLabel="Lock"
                            pendingLabel="Locking…"
                            submitClassName="btn small"
                            submitAriaLabel={`Lock ${period}`}
                            confirmMessage={`Lock ${period}? Its records can then no longer be edited, voided or deleted.`}
                            inline
                          >
                            <div>
                              <label htmlFor={`note-${period}`} style={{ fontSize: 12 }}>
                                Note (optional)
                              </label>
                              <input id={`note-${period}`} name="note" maxLength={500} autoComplete="off" style={{ minWidth: 160 }} />
                            </div>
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
    </Shell>
  );
}
