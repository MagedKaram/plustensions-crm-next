import { Shell } from '../components/Shell';
import { getCustomers } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import type { Customer } from '@/lib/types';

export const dynamic = 'force-dynamic';

function money(value: string | number | null) {
  return `EUR ${Number(value || 0).toFixed(2)}`;
}

export default async function CustomersPage() {
  let customers: Customer[] = [];
  let error: string | null = null;

  try {
    customers = await getCustomers();
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers');
  }

  return (
    <Shell title="Customers" subtitle="Customer index grouped by code and linked to Drive folders." crumb="Customers">
      {error ? (
        <div className="panel error-panel">
          <div className="panel-head"><h2>Customers could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Customer</th><th>Contact</th><th className="num">Invoices</th><th className="num">Pending</th><th className="num">Paid</th><th className="num">Pending amount</th><th>Drive</th></tr>
              </thead>
              <tbody>
                {customers.map((customer, index) => (
                  <tr key={`${customer.customer_code || 'unknown'}-${index}`}>
                    <td><span className="main-cell">{customer.customer_name || '—'}</span><span className="sub">Code: {customer.customer_code || '—'}</span></td>
                    <td>{customer.customer_email || '—'}<span className="sub">{customer.customer_phone || 'No phone'}</span></td>
                    <td className="num">{customer.invoice_count}</td>
                    <td className="num">{customer.pending_count}</td>
                    <td className="num">{customer.paid_count}</td>
                    <td className="money">{money(customer.total_pending)}</td>
                    <td>{customer.customer_folder_id ? <a href={`https://drive.google.com/drive/folders/${customer.customer_folder_id}`} target="_blank" rel="noopener">Open folder</a> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!customers.length ? <div className="empty"><strong>No customers found</strong>Customers appear once invoices are recorded.</div> : null}
          </div>
        </section>
      )}
    </Shell>
  );
}
