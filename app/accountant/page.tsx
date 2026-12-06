import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../components/Shell';
import { UI } from '../components/NavIcon';
import { AmountCard, CountCard, EmailLink, MoneyLines, PhoneLink, leadingCurrency, plural } from '../components/money-in/MoneyIn';
import { filterFollowUps, getAccountantFollowUps, handoffFilterValue, type AccountantFollowUp, type HandoffFilter } from '@/lib/accountant';
import { customerHref } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money, shortDate, sumByCurrency } from '@/lib/format';
import { invoiceHref, safeHref } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { HandoffButton } from './HandoffButton';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Needs a call' };

type SearchParams = Promise<{ show?: string }>;

const TABS: Array<{ show: HandoffFilter; label: string; href: string }> = [
  { show: 'all', label: 'All', href: '/accountant' },
  { show: 'new', label: 'New', href: '/accountant?show=new' },
  { show: 'handed_over', label: 'Handed over', href: '/accountant?show=handed_over' },
];

function EmptyState({ show, max }: { show: HandoffFilter; max: number }) {
  if (show === 'new') {
    return (
      <div className="empty">
        <strong>Everything is handed over</strong>
        Every customer on this list is already with the accountant.
        <div className="btn-row"><Link className="btn ghost small" href="/accountant?show=handed_over">Show handed over</Link></div>
      </div>
    );
  }
  if (show === 'handed_over') {
    return (
      <div className="empty">
        <strong>Nothing handed over yet</strong>
        After you send an invoice to the accountant, mark it here so you know it is taken care of.
        <div className="btn-row"><Link className="btn ghost small" href="/accountant?show=new">Show new</Link></div>
      </div>
    );
  }
  return (
    <div className="empty">
      <strong>Nobody to call</strong>
      Unpaid invoices show up here after the customer got all {max} reminders.
      <div className="btn-row"><Link className="btn ghost small" href="/?status=overdue&sort=overdue&dir=desc">Show overdue invoices</Link></div>
    </div>
  );
}

export default async function AccountantPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const show = handoffFilterValue(params.show);
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'accountant.view')) {
    return (
      <Shell title="Needs a call">
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
          <div className="msg">Your role cannot view the list of customers who need a call.</div>
        </div>
      </Shell>
    );
  }
  const canHandoff = can(user.role, 'accountant.handoff');

  let all: AccountantFollowUp[] = [];
  let max = 3;
  let canTrackHandoff = false;
  let error: string | null = null;
  try {
    // One query for every tab: the tab filter is the same as getAccountantFollowUps(show), done in memory.
    const result = await getAccountantFollowUps('all');
    all = result.rows;
    max = result.max;
    canTrackHandoff = result.canTrackHandoff;
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /accountant');
  }

  const rows = filterFollowUps(all, show);
  const fresh = filterFollowUps(all, 'new');
  const handed = filterFollowUps(all, 'handed_over');
  const counts: Record<HandoffFilter, number> = { all: all.length, new: fresh.length, handed_over: handed.length };
  const openTotals = sumByCurrency(all.map((r) => ({ currency: r.currency, amount: r.total })));
  const freshTotals = sumByCurrency(fresh.map((r) => ({ currency: r.currency, amount: r.total })));
  const currency = leadingCurrency(openTotals);
  const exportHref = `/api/accountant/export${show === 'all' ? '' : `?show=${show}`}`;
  const showAction = canTrackHandoff && canHandoff;

  return (
    <Shell
      title="Needs a call"
      subtitle={`These customers got all ${max} payment reminders and still have not paid. Give them a call, or hand the invoice to the accountant.`}
      actions={<a className="btn ghost" href={exportHref}>{UI.download}Download CSV</a>}
    >
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>The list could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      <section className="kpis mi-kpis" aria-label="Totals">
        <CountCard
          label="To call"
          icon={UI.alert}
          tone={fresh.length ? 'danger' : undefined}
          value={fresh.length}
          hint={fresh.length ? <>Not handed over yet<MoneyLines amounts={freshTotals} className="sub" /></> : 'Nobody is waiting for a call'}
        />
        <AmountCard
          label="Still unpaid"
          icon={UI.coins}
          tone="primary"
          amounts={openTotals}
          currency={currency}
          hint={plural(all.length, 'invoice')}
        />
        <CountCard
          label="With the accountant"
          icon={UI.check}
          value={handed.length}
          hint={canTrackHandoff ? 'Handed over and waiting for payment' : 'Run the database migration to keep track of this'}
        />
      </section>

      <section className="panel flush mi-calls" aria-labelledby="calls-title">
        <div className="panel-head mi-list-head">
          <h2 id="calls-title" className="visually-hidden">Invoices that need a call</h2>
          <nav className="tabs" aria-label="Hand-over to the accountant">
            {TABS.map((tab) => (
              <Link
                key={tab.show}
                className={`tab${tab.show === 'new' && counts.new ? ' is-alert' : ''}`}
                href={tab.href}
                aria-current={show === tab.show ? 'page' : undefined}
              >
                {tab.label} <span className="tab-count">{counts[tab.show]}</span>
              </Link>
            ))}
          </nav>
        </div>

        {!canTrackHandoff && !error ? (
          <p className="alert info mi-inset" role="status">Hand-overs are not saved yet. Run the database migration to mark invoices as sent to the accountant.</p>
        ) : null}

        <div className="table-wrap cards mi-flush-table">
          <table>
            <caption className="visually-hidden">Unpaid invoices after the last reminder</caption>
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Invoice</th>
                <th scope="col" className="num">Amount</th>
                <th scope="col">Days late</th>
                <th scope="col">Reminders</th>
                <th scope="col">Accountant</th>
                {showAction ? <th scope="col" className="num"><span className="visually-hidden">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const customerLink = customerHref(row);
                const name = row.customer_name || row.customer_code || row.customer_email || 'Customer';
                const pdf = safeHref(row.drive_file_url);
                const late = Number(row.days_overdue || 0);
                return (
                  <tr key={row.invoice_number}>
                    <th scope="row" data-label="Customer" className="cell-clip mi-c-cust">
                      {customerLink ? <Link className="main-cell" href={customerLink}>{name}</Link> : <span className="main-cell">{name}</span>}
                      <span className="sub mi-phone">
                        {row.customer_code ? <>Code {row.customer_code}, </> : null}
                        {row.customer_phone ? <PhoneLink phone={row.customer_phone} /> : row.customer_code ? 'no phone' : 'No phone'}
                      </span>
                      {row.customer_email ? <span className="sub"><EmailLink className="mi-quiet-link" email={row.customer_email} /></span> : null}
                    </th>
                    <td data-label="Invoice" className="mi-c-inv">
                      <Link className="main-cell mono" href={invoiceHref(row.invoice_number)}>#{row.invoice_number}</Link>
                      <span className="sub nowrap">
                        {row.invoice_day ? shortDate(row.invoice_day) : 'No date'}
                        {pdf ? <>, <a href={pdf} target="_blank" rel="noopener noreferrer" aria-label={`PDF of invoice ${row.invoice_number}`}>PDF</a></> : null}
                      </span>
                    </td>
                    <td data-label="Amount" className="money num mi-c-amt">{money(row.total, row.currency)}</td>
                    <td data-label="Days late" className="nowrap mi-c-late">
                      <span className="is-late">{plural(late, 'day')}</span>
                      <span className="sub">Due {shortDate(row.due_date)}</span>
                    </td>
                    <td data-label="Reminders" className="nowrap mi-c-rem">
                      {row.reminder_count} of {max} sent
                      <span className="sub" title={dateTime(row.last_customer_reminder_at)}>
                        {row.last_customer_reminder_at ? `Last ${shortDate(row.last_customer_reminder_at, 'time')}` : 'No date'}
                      </span>
                    </td>
                    <td data-label="Accountant" className="nowrap mi-c-acc">
                      {row.accountant_handoff_at ? (
                        <>
                          <span className="badge other">Handed over</span>
                          <span className="sub" title={dateTime(row.accountant_handoff_at)}>{shortDate(row.accountant_handoff_at, 'time')}</span>
                        </>
                      ) : <span className="muted">Not yet</span>}
                    </td>
                    {showAction ? (
                      <td data-label="" className="num mi-c-act">
                        <HandoffButton invoiceNumber={row.invoice_number} handedOver={Boolean(row.accountant_handoff_at)} />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && !error ? <EmptyState show={show} max={max} /> : null}
        </div>
        {rows.length ? (
          <p className="result-meta mi-inset" role="status">
            {plural(rows.length, 'invoice')}{show === 'all' ? ', not handed over first, then most days late' : `, most days late first`}
          </p>
        ) : null}
      </section>
    </Shell>
  );
}
