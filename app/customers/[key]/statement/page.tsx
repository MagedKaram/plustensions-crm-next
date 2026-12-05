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

type Params = Promise<{ key: string }>;

// Print rules for this page on its own (app/globals.css may add global @media print rules too):
// only the statement is printed, without the sidebar, top bar, buttons or panel chrome.
const PRINT_CSS = `
@media screen { .statement .print-only { display: none; } }
@media print {
  @page { margin: 16mm; }
  body { background: #fff !important; }
  .sidebar, .topbar, .no-print { display: none !important; }
  .app { display: block !important; }
  .main, .content { padding: 0 !important; margin: 0 !important; max-width: none !important; }
  .statement.panel { border: 0 !important; box-shadow: none !important; padding: 0 !important; }
  .statement .table-wrap { border: 0 !important; overflow: visible !important; }
  .statement table { width: 100%; border-collapse: collapse; }
  .statement th, .statement td { border-bottom: 1px solid #ccc; padding: 6px 8px; }
  .statement tr { break-inside: avoid; }
  .statement a { color: inherit; text-decoration: none; }
  .statement .print-only { display: block !important; }
}
`;

export default async function StatementPage({ params }: { params: Params }) {
  const key = decodeRouteParam((await params).key).trim();
  const customerHref = `/customers/${encodeURIComponent(key)}`;
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <Shell title="Statement" crumb="Customers">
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
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers/[key]/statement');
  }

  if (error || !detail) {
    return (
      <Shell title="Statement" crumb="Customers" actions={<Link className="btn ghost" href="/customers">All customers</Link>}>
        {error ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head"><h2>The statement could not be loaded</h2><span className="pill">Database</span></div>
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

  const { contact, invoices } = detail;
  const items = statementItems(invoices);
  const totals = statementTotals(invoices);
  const today = todayIso();
  const name = contact.customer_name || contact.customer_code || contact.customer_email || key;

  return (
    <Shell
      title={`Statement: ${name}`}
      subtitle="Open items (pending invoices) on today's date."
      crumb="Statement"
      actions={
        <>
          <Link className="btn ghost no-print" href={customerHref}>Back to customer</Link>
          <PrintButton label="Print statement" />
        </>
      }
    >
      <style>{PRINT_CSS}</style>
      <section className="panel statement" aria-labelledby="statement-title">
        <div className="panel-head">
          <div>
            <div className="kpi-label">Plus Tensions</div>
            <h2 id="statement-title">Statement of open items</h2>
          </div>
          <span className="pill">Date {dateOnly(today)}</span>
        </div>

        <div className="table-wrap" style={{ marginBottom: 18 }}>
          <table>
            <tbody>
              <tr><th scope="row">Customer</th><td>{contact.customer_name || '—'}</td></tr>
              <tr><th scope="row">Customer code</th><td>{contact.customer_code || '—'}</td></tr>
              <tr><th scope="row">Email</th><td>{contact.customer_email || '—'}</td></tr>
              {contact.customer_phone ? <tr><th scope="row">Phone</th><td>{contact.customer_phone}</td></tr> : null}
            </tbody>
          </table>
        </div>

        <div className="table-wrap cards">
          <table>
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
                  <th scope="row" data-label="Invoice no.">
                    <Link className="mono" href={invoiceHref(invoice.invoice_number)}>{invoice.invoice_number}</Link>
                  </th>
                  <td data-label="Invoice date">{dateOnly(invoice.invoice_day)}</td>
                  <td data-label="Due date">{dateOnly(invoice.effective_due_date)}</td>
                  <td data-label="Days overdue" className="num">{invoice.is_overdue ? Number(invoice.days_overdue || 0) : '—'}</td>
                  <td data-label="Amount" className="money num">{money(invoice.total, invoice.currency)}</td>
                </tr>
              ))}
            </tbody>
            {totals.length ? (
              <tfoot>
                {totals.map((total) => (
                  <tr key={total.currency}>
                    <th scope="row" colSpan={4} className="num">Total open ({total.currency})</th>
                    <td data-label={`Total open (${total.currency})`} className="money num strong">{money(total.amount, total.currency)}</td>
                  </tr>
                ))}
              </tfoot>
            ) : null}
          </table>
          {!items.length ? <div className="empty"><strong>No open items</strong>This customer has no unpaid invoices.</div> : null}
        </div>

        <p className="sub print-only" style={{ marginTop: 18 }}>
          Plus Tensions · statement of open items on {dateOnly(today)}. Payments received after this date are not shown.
        </p>
      </section>
    </Shell>
  );
}
