import Link from 'next/link';
import { Shell } from '../components/Shell';
import { getAccountantFollowUps, handoffFilterValue, type AccountantFollowUp } from '@/lib/accountant';
import { publicErrorMessage } from '@/lib/errors';
import { CRM_TIME_ZONE } from '@/lib/schema';
import type { DbTimestamp } from '@/lib/types';
import { HandoffButton } from './HandoffButton';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ show?: string }>;

function money(value: string | number | null, currency = 'EUR') {
  return `${currency} ${Number(value || 0).toFixed(2)}`;
}

function ymd(value: string | null) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '—';
}

const dateFormat = new Intl.DateTimeFormat('nl-NL', {
  timeZone: CRM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function day(value: DbTimestamp | null) {
  if (!value) return '—';
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : dateFormat.format(parsed);
}

export default async function AccountantPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const show = handoffFilterValue(params.show);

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
  const amount = rows.reduce((sum, r) => sum + Number(r.total || 0), 0);
  const exportHref = `/api/accountant/export${show === 'all' ? '' : `?show=${show}`}`;

  return (
    <Shell
      title="Accountant follow-up"
      subtitle={`Unpaid invoices that already got ${max} payment reminders. No more automatic reminders are sent; hand these to the accountant to call the customer.`}
      crumb="Accountant follow-up"
      actions={<a className="btn" href={exportHref}>Download CSV</a>}
    >
      {error ? (
        <div className="panel error-panel">
          <div className="panel-head"><h2>The list could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      <section className="kpis">
        <div className="kpi is-warn"><div className="kpi-label">Invoices</div><div className="kpi-value">{rows.length}</div><div className="kpi-hint">{money(amount)} outstanding</div></div>
        <div className="kpi is-primary"><div className="kpi-label">Not sent to accountant yet</div><div className="kpi-value">{open.length}</div><div className="kpi-hint">{canTrackHandoff ? 'Mark each one after you send it' : 'Run the DB migration to track this'}</div></div>
      </section>

      <section className="panel">
        <form className="filters" method="get">
          <select name="show" defaultValue={show} aria-label="Show">
            <option value="all">All</option>
            <option value="new">Not sent to accountant yet</option>
            <option value="handed_over">Already sent to accountant</option>
          </select>
          <button className="btn" type="submit">Filter</button>
          <Link className="btn ghost" href="/accountant">Reset</Link>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Invoice</th><th>Customer</th><th>Contact</th><th className="num">Amount</th><th>Overdue</th><th>Reminders</th><th>Accountant</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.invoice_number}>
                  <td>
                    <span className="main-cell mono">#{row.invoice_number}</span>
                    <span className="sub">Date: {day(row.invoice_date)}</span>
                    {row.drive_file_url ? <span className="sub"><a href={row.drive_file_url} target="_blank" rel="noopener">Invoice file</a></span> : null}
                  </td>
                  <td><span className="main-cell">{row.customer_name || '—'}</span><span className="sub">Code: {row.customer_code || '—'}</span></td>
                  <td>{row.customer_email || '—'}<span className="sub">{row.customer_phone || 'No phone'}</span></td>
                  <td className="money">{money(row.total, row.currency || 'EUR')}</td>
                  <td><span className="badge failed">{Number(row.days_overdue || 0)} days</span><span className="sub">Due {ymd(row.due_date)}</span></td>
                  <td>{row.reminder_count} sent<span className="sub">Last: {day(row.last_customer_reminder_at)}</span></td>
                  <td>
                    {row.accountant_handoff_at ? <span className="sub">Sent {day(row.accountant_handoff_at)}</span> : null}
                    {canTrackHandoff ? <HandoffButton invoiceNumber={row.invoice_number} handedOver={Boolean(row.accountant_handoff_at)} /> : <span className="muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && !error ? <div className="empty"><strong>Nothing to follow up</strong>Unpaid invoices appear here after {max} reminders.</div> : null}
        </div>
      </section>
    </Shell>
  );
}
