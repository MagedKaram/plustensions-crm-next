import Link from 'next/link';
import { Shell } from '../components/Shell';
import { getAccountantFollowUps, handoffFilterValue, type AccountantFollowUp } from '@/lib/accountant';
import { customerHref } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, dateTime, money, moneyByCurrency } from '@/lib/format';
import { invoiceHref, safeHref } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { HandoffButton } from './HandoffButton';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ show?: string }>;

export default async function AccountantPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const show = handoffFilterValue(params.show);
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'accountant.view')) {
    return (
      <Shell title="Accountant follow-up" crumb="Accountant follow-up">
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2><span className="pill">Permission</span></div>
          <div className="msg">Your role cannot view the accountant follow-up list.</div>
        </div>
      </Shell>
    );
  }
  const canHandoff = can(user.role, 'accountant.handoff');

  let rows: AccountantFollowUp[] = [];
  let max = 3;
  let canTrackHandoff = false;
  let error: string | null = null;
  try {
    const result = await getAccountantFollowUps(show);
    rows = result.rows;
    max = result.max;
    canTrackHandoff = result.canTrackHandoff;
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /accountant');
  }

  const open = rows.filter((r) => !r.accountant_handoff_at);
  const outstanding = moneyByCurrency(rows.map((r) => ({ currency: r.currency, amount: r.total })));
  const exportHref = `/api/accountant/export${show === 'all' ? '' : `?show=${show}`}`;

  return (
    <Shell
      title="Accountant follow-up"
      subtitle={`Unpaid invoices that already got ${max} payment reminders. No more automatic reminders are sent; hand these to the accountant to call the customer.`}
      crumb="Accountant follow-up"
      actions={<a className="btn" href={exportHref}>Download CSV</a>}
    >
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>The list could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      <section className="kpis">
        <div className="kpi is-warn"><div className="kpi-label">Invoices</div><div className="kpi-value">{rows.length}</div><div className="kpi-hint">{outstanding} outstanding</div></div>
        <div className="kpi is-primary"><div className="kpi-label">Not sent to accountant yet</div><div className="kpi-value">{open.length}</div><div className="kpi-hint">{canTrackHandoff ? 'Mark each one after you send it' : 'Run the DB migration to track this'}</div></div>
      </section>

      <section className="panel">
        <form className="filters" method="get">
          <label htmlFor="accountant-show" className="sub">Show</label>
          <select id="accountant-show" name="show" defaultValue={show}>
            <option value="all">All</option>
            <option value="new">Not sent to accountant yet</option>
            <option value="handed_over">Already sent to accountant</option>
          </select>
          <button className="btn" type="submit">Filter</button>
          <Link className="btn ghost" href="/accountant">Reset</Link>
        </form>

        <div className="table-wrap cards">
          <table>
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Customer</th>
                <th scope="col">Contact</th>
                <th scope="col" className="num">Amount</th>
                <th scope="col">Overdue</th>
                <th scope="col">Reminders</th>
                <th scope="col">Accountant</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const customerLink = customerHref(row);
                const pdf = safeHref(row.drive_file_url);
                return (
                  <tr key={row.invoice_number}>
                    <th scope="row" data-label="Invoice">
                      <Link className="main-cell mono" href={invoiceHref(row.invoice_number)}>#{row.invoice_number}</Link>
                      <span className="sub">Date: {dateOnly(row.invoice_day)}</span>
                      {pdf ? <span className="sub"><a href={pdf} target="_blank" rel="noopener noreferrer">Invoice file</a></span> : null}
                    </th>
                    <td data-label="Customer">
                      {customerLink ? (
                        <Link className="main-cell" href={customerLink}>{row.customer_name || row.customer_code || row.customer_email || 'Customer'}</Link>
                      ) : <span className="main-cell">{row.customer_name || '—'}</span>}
                      <span className="sub">Code: {row.customer_code || '—'}</span>
                    </td>
                    <td data-label="Contact">{row.customer_email || '—'}<span className="sub">{row.customer_phone || 'No phone'}</span></td>
                    <td data-label="Amount" className="money num">{money(row.total, row.currency)}</td>
                    <td data-label="Overdue"><span className="badge failed">{Number(row.days_overdue || 0)} days</span><span className="sub">Due {dateOnly(row.due_date)}</span></td>
                    <td data-label="Reminders">{row.reminder_count} sent<span className="sub">Last: {dateTime(row.last_customer_reminder_at)}</span></td>
                    <td data-label="Accountant">
                      {row.accountant_handoff_at ? <span className="sub">Sent {dateTime(row.accountant_handoff_at)}</span> : null}
                      {canTrackHandoff && canHandoff ? (
                        <HandoffButton invoiceNumber={row.invoice_number} handedOver={Boolean(row.accountant_handoff_at)} />
                      ) : !row.accountant_handoff_at ? <span className="muted">—</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && !error ? <div className="empty"><strong>Nothing to follow up</strong>Unpaid invoices appear here after {max} reminders.</div> : null}
        </div>
      </section>
    </Shell>
  );
}
