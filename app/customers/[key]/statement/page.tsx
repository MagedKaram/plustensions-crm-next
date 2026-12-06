import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../../components/Shell';
import { getCustomerDetail, statementItems, statementTotals, type CustomerDetail } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, money, todayIso } from '@/lib/format';
import { decodeRouteParam, invoiceHref } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { PrintButton } from './PrintButton';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Statement' };

type Params = Promise<{ key: string }>;

// The printout is only the statement sheet (.mi-statement): print rules live in app/styles/money-in.css,
// scoped to .mi-statement, and the page title is left out of the print (printTitle={false}) because the
// sheet has its own letterhead.

export default async function StatementPage({ params }: { params: Params }) {
  const key = decodeRouteParam((await params).key).trim();
  const customerHref = `/customers/${encodeURIComponent(key)}`;
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <Shell title="Statement" trail={[{ href: '/customers', label: 'Customers' }]}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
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
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers/[key]/statement');
  }

  if (error || !detail) {
    return (
      <Shell title="Statement" trail={[{ href: '/customers', label: 'Customers' }]}>
        {error ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head"><h2>The statement could not be loaded</h2></div>
            <div className="msg">{error}</div>
          </div>
        ) : (
          <div className="empty">
            <strong>Customer not found</strong>
            No invoice matches “{key}”.
            <div className="btn-row"><Link className="btn ghost small" href="/customers">Search customers</Link></div>
          </div>
        )}
      </Shell>
    );
  }

  const { contact, invoices } = detail;
  const items = statementItems(invoices);
  const totals = statementTotals(invoices);
  const today = todayIso();
  const name = contact.customer_name || contact.customer_code || contact.customer_email || key;

  return (
    <Shell
      title="Statement"
      subtitle="Open items on today's date. Print it, or save it as a PDF to send to the customer."
      trail={[{ href: '/customers', label: 'Customers' }, { href: customerHref, label: name }]}
      printTitle={false}
      actions={
        <>
          <Link className="btn ghost" href={customerHref}>Back to customer</Link>
          <PrintButton label="Print statement" />
        </>
      }
    >
      <article className="panel mi-statement" aria-labelledby="statement-title">
        <header className="mi-letterhead">
          <div className="mi-sender">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/plustensions-logo.png" alt="" width={44} height={44} />
            <span>Plus Tensions</span>
          </div>
          <div className="mi-doc-title">
            <h2 id="statement-title">Statement of open items</h2>
            <p>Date {dateOnly(today)}</p>
          </div>
        </header>

        <div className="mi-parties">
          <div>
            <span className="mi-label">Customer</span>
            <strong className="mi-party-name">{contact.customer_name || '—'}</strong>
            {contact.customer_code ? <span>Customer code {contact.customer_code}</span> : null}
            {contact.customer_email ? <span>{contact.customer_email}</span> : null}
            {contact.customer_phone ? <span>{contact.customer_phone}</span> : null}
          </div>
          <div className="mi-balance">
            <span className="mi-label">Total open</span>
            {totals.length ? (
              totals.map((total) => <strong key={total.currency} className="money">{money(total.amount, total.currency)}</strong>)
            ) : (
              <strong className="money">{money(0)}</strong>
            )}
            <span>{items.length} open {items.length === 1 ? 'invoice' : 'invoices'}</span>
          </div>
        </div>

        <div className="table-wrap mi-statement-table">
          <table>
            <caption className="visually-hidden">Open invoices</caption>
            <thead>
              <tr>
                <th scope="col">Invoice no.</th>
                <th scope="col">Invoice date</th>
                <th scope="col">Due date</th>
                <th scope="col" className="num">Days overdue</th>
                <th scope="col" className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {items.map((invoice) => (
                <tr key={invoice.invoice_number}>
                  <th scope="row" className="mi-st-no">
                    <Link className="mono" href={invoiceHref(invoice.invoice_number)}>{invoice.invoice_number}</Link>
                  </th>
                  <td data-label="Invoice date" className="mi-st-day">{dateOnly(invoice.invoice_day)}</td>
                  <td data-label="Due" className="mi-st-due">{dateOnly(invoice.effective_due_date)}</td>
                  <td data-label="Days overdue" className={`num mi-st-late${invoice.is_overdue ? ' mi-overdue' : ' mi-st-none'}`}>{invoice.is_overdue ? Number(invoice.days_overdue || 0) : '—'}</td>
                  <td data-label="Amount" className="money num mi-st-amt">{money(invoice.total, invoice.currency)}</td>
                </tr>
              ))}
            </tbody>
            {totals.length ? (
              <tfoot>
                {totals.map((total) => (
                  <tr key={total.currency}>
                    <th scope="row" colSpan={4} className="num">Total open ({total.currency})</th>
                    <td className="money num">{money(total.amount, total.currency)}</td>
                  </tr>
                ))}
              </tfoot>
            ) : null}
          </table>
          {!items.length ? (
            <div className="empty"><strong>No open items</strong>This customer has no unpaid invoices. There is nothing to send.</div>
          ) : null}
        </div>

        <footer className="mi-statement-foot">
          Statement of open items on {dateOnly(today)}. Payments received after this date are not shown.
        </footer>
      </article>
    </Shell>
  );
}
