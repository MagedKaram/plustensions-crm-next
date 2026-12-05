import Link from 'next/link';
import { Shell } from '../../components/Shell';
import { customerKpis, getCustomerDetail, MAX_CUSTOMER_INVOICES, type CustomerDetail } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, dateTime, money, moneyByCurrency } from '@/lib/format';
import { badgeClass, decodeRouteParam, invoiceHref, invoiceStatusBadges } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type Params = Promise<{ key: string }>;

function amounts(totals: Array<{ currency: string; amount: number }>) {
  return totals.length ? moneyByCurrency(totals) : money(0);
}

export default async function CustomerPage({ params }: { params: Params }) {
  const key = decodeRouteParam((await params).key).trim();
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <Shell title="Customer" crumb="Customers">
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2><span className="pill">Permission</span></div>
          <div className="msg">Your role cannot view customers.</div>
        </div>
      </Shell>
    );
  }

  let detail: CustomerDetail | null = null;
  let error: string | null = null;
  try {
    detail = await getCustomerDetail(key);
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers/[key]');
  }

  if (error || !detail) {
    return (
      <Shell title="Customer" crumb="Customers" actions={<Link className="btn ghost" href="/customers">All customers</Link>}>
        {error ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head"><h2>The customer could not be loaded</h2><span className="pill">Database</span></div>
            <div className="msg">{error}</div>
          </div>
        ) : (
          <div className="panel">
            <div className="empty"><strong>Customer not found</strong>No invoice matches “{key}”.</div>
          </div>
        )}
      </Shell>
    );
  }

  const { contact, invoices, maxReminders, totalCount, truncated } = detail;
  const kpis = customerKpis(invoices);
  const statementHref = `/customers/${encodeURIComponent(key)}/statement`;
  const title = contact.customer_name || contact.customer_code || contact.customer_email || key;

  return (
    <Shell
      title={title}
      subtitle="All invoices of this customer, newest first."
      crumb="Customer"
      actions={
        <>
          <Link className="btn ghost" href="/customers">All customers</Link>
          <Link className="btn" href={statementHref}>Statement</Link>
        </>
      }
    >
      <section className="kpis">
        <div className="kpi is-warn">
          <div className="kpi-label">Open</div>
          <div className="kpi-value">{kpis.open.count}</div>
          <div className="kpi-hint">{amounts(kpis.open.totals)}</div>
        </div>
        <div className="kpi is-warn">
          <div className="kpi-label">Overdue</div>
          <div className="kpi-value">{kpis.overdue.count}</div>
          <div className="kpi-hint">{amounts(kpis.overdue.totals)}</div>
        </div>
        <div className="kpi is-success">
          <div className="kpi-label">Paid this year</div>
          <div className="kpi-value">{kpis.paidThisYear.count}</div>
          <div className="kpi-hint">{amounts(kpis.paidThisYear.totals)}</div>
        </div>
        <div className="kpi is-primary">
          <div className="kpi-label">Invoices</div>
          <div className="kpi-value">{totalCount}</div>
          <div className="kpi-hint">All statuses</div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Contact</h2><span className="pill">Latest details</span></div>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr><th scope="row">Name</th><td>{contact.customer_name || '—'}</td></tr>
              <tr><th scope="row">Customer code</th><td>{contact.customer_code || '—'}</td></tr>
              <tr>
                <th scope="row">Email</th>
                <td>{contact.customer_email ? <a href={`mailto:${contact.customer_email}`}>{contact.customer_email}</a> : 'No email'}</td>
              </tr>
              <tr><th scope="row">Phone</th><td>{contact.customer_phone || '—'}</td></tr>
              <tr>
                <th scope="row">Drive folder</th>
                <td>
                  {contact.customer_folder_id ? (
                    <a href={`https://drive.google.com/drive/folders/${encodeURIComponent(contact.customer_folder_id)}`} target="_blank" rel="noopener noreferrer">Open folder</a>
                  ) : '—'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Invoices</h2><span className="pill">{truncated ? `${invoices.length} of ${totalCount}` : invoices.length}</span></div>
        {truncated ? (
          <p className="msg" role="status">
            Showing the newest {MAX_CUSTOMER_INVOICES} invoices plus every older invoice that is still open or was paid this year
            ({invoices.length} of {totalCount}). The totals above cover all open invoices and all invoices paid this year.
          </p>
        ) : null}
        <div className="table-wrap cards">
          <table>
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Date</th>
                <th scope="col">Due</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">Total</th>
                <th scope="col">Paid on</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.invoice_number}>
                  <th scope="row" data-label="Invoice">
                    <Link className="main-cell mono" href={invoiceHref(invoice.invoice_number)}>#{invoice.invoice_number}</Link>
                  </th>
                  <td data-label="Date">{dateOnly(invoice.invoice_day)}</td>
                  <td data-label="Due">{dateOnly(invoice.effective_due_date)}</td>
                  <td data-label="Status">
                    <span className="actions">
                      {invoiceStatusBadges(invoice, maxReminders).map((badge) => (
                        <span key={badge.label} className={badgeClass(badge.tone)}>{badge.label}</span>
                      ))}
                    </span>
                  </td>
                  <td data-label="Total" className="money num">{money(invoice.total, invoice.currency)}</td>
                  <td data-label="Paid on">{invoice.paid_at ? dateTime(invoice.paid_at) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Shell>
  );
}
