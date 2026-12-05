import Link from 'next/link';
import { Shell } from '../components/Shell';
import { getCustomers, type CustomerSummary } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { moneyByCurrency } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ q?: string }>;

function customerPageHref(customer: CustomerSummary) {
  return `/customers/${encodeURIComponent(customer.customer_key)}`;
}

export default async function CustomersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const q = String(params.q ?? '').trim().slice(0, 200);
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <Shell title="Customers" crumb="Customers">
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2><span className="pill">Permission</span></div>
          <div className="msg">Your role cannot view customers.</div>
        </div>
      </Shell>
    );
  }

  let customers: CustomerSummary[] = [];
  let error: string | null = null;

  try {
    customers = await getCustomers(300, q);
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers');
  }

  return (
    <Shell title="Customers" subtitle="Customer index grouped by code, with open amounts per currency." crumb="Customers">
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Customers could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <section className="panel">
          <form className="filters" method="get" role="search">
            <div className="grow">
              <label htmlFor="customer-search" className="sub">Search</label>
              <input id="customer-search" name="q" type="search" defaultValue={q} placeholder="Name, code or email" maxLength={200} />
            </div>
            <button className="btn" type="submit">Search</button>
            {q ? <Link className="btn ghost" href="/customers">Reset</Link> : null}
          </form>
          <p className="sub" role="status" aria-live="polite">
            {customers.length} customer{customers.length === 1 ? '' : 's'}{q ? ` matching “${q}”` : ''}{customers.length >= 300 ? ' (first 300 shown)' : ''}
          </p>
          <div className="table-wrap cards">
            <table>
              <thead>
                <tr>
                  <th scope="col">Customer</th>
                  <th scope="col">Contact</th>
                  <th scope="col" className="num">Invoices</th>
                  <th scope="col" className="num">Pending</th>
                  <th scope="col" className="num">Overdue</th>
                  <th scope="col" className="num">Paid</th>
                  <th scope="col" className="num">Open amount</th>
                  <th scope="col">Drive</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((customer) => (
                  <tr key={customer.customer_key}>
                    <th scope="row" data-label="Customer">
                      <Link className="main-cell" href={customerPageHref(customer)}>{customer.customer_name || customer.customer_key}</Link>
                      <span className="sub">Code: {customer.customer_code || '—'}</span>
                    </th>
                    <td data-label="Contact">{customer.customer_email || '—'}<span className="sub">{customer.customer_phone || 'No phone'}</span></td>
                    <td data-label="Invoices" className="num">{customer.invoice_count}</td>
                    <td data-label="Pending" className="num">{customer.pending_count}</td>
                    <td data-label="Overdue" className="num">{customer.overdue_count ? <span className="badge failed">{customer.overdue_count}</span> : 0}</td>
                    <td data-label="Paid" className="num">{customer.paid_count}</td>
                    <td data-label="Open amount" className="money">{customer.pending_totals.length ? moneyByCurrency(customer.pending_totals) : '—'}</td>
                    <td data-label="Drive">
                      {customer.customer_folder_id ? (
                        <a href={`https://drive.google.com/drive/folders/${encodeURIComponent(customer.customer_folder_id)}`} target="_blank" rel="noopener noreferrer">Open folder</a>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!customers.length ? (
              <div className="empty"><strong>No customers found</strong>{q ? 'Try a different search.' : 'Customers appear once invoices are recorded.'}</div>
            ) : null}
          </div>
        </section>
      )}
    </Shell>
  );
}
