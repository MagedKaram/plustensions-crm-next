import { query } from './db';
import { invoiceDateExpression, invoiceNumberSortExpression, invoiceOptionalColumns } from './schema';
import type { Customer } from './types';

/**
 * One row per customer, used by /customers and /api/customers.
 *
 * Grouping key: customer_code, else e-mail, else name. Invoices saved WITHOUT an
 * e-mail (n8n v41 'no_email') borrow the e-mail used by another invoice of the same
 * salon name, so a salon is not split into an "e-mail" row and a "name" row.
 * Contact e-mail is the latest NON-empty one, so a newer no-email invoice does not
 * hide the address.
 */
export async function getCustomers(limit = 300): Promise<Customer[]> {
  const columns = await invoiceOptionalColumns();
  const phoneSelect = columns.customerPhone ? 'latest.customer_phone' : 'NULL::text';
  const folderSelect = columns.customerFolderId ? 'latest.customer_folder_id' : 'NULL::text';
  const sortDate = invoiceDateExpression(columns);
  const sortInvoiceNumber = invoiceNumberSortExpression();

  return query<Customer>(
    `
    WITH base AS (
      SELECT
        invoice_number, customer_code, customer_name,
        NULLIF(btrim(customer_email), '') AS customer_email,
        ${columns.customerPhone ? 'customer_phone,' : 'NULL::text AS customer_phone,'}
        ${columns.customerFolderId ? 'customer_folder_id,' : 'NULL::text AS customer_folder_id,'}
        total, status, ${sortDate} AS sort_date
      FROM invoices
    ),
    normalized AS (
      SELECT
        COALESCE(
          NULLIF(customer_code, ''),
          customer_email,
          MAX(customer_email) OVER (PARTITION BY lower(btrim(customer_name))),
          NULLIF(customer_name, ''),
          invoice_number
        ) AS customer_key,
        *
      FROM base
    ),
    summary AS (
      SELECT customer_key, COUNT(*)::int AS invoice_count,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
        COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_count,
        COALESCE(SUM(total) FILTER (WHERE status = 'pending'), 0) AS total_pending
      FROM normalized GROUP BY customer_key
    ),
    latest AS (
      SELECT DISTINCT ON (customer_key)
        customer_key, customer_code, customer_name, customer_phone, customer_folder_id
      FROM normalized ORDER BY customer_key, ${sortInvoiceNumber} DESC NULLS LAST, invoice_number DESC
    ),
    latest_email AS (
      SELECT DISTINCT ON (customer_key) customer_key, customer_email
      FROM normalized
      WHERE customer_email IS NOT NULL
      ORDER BY customer_key, ${sortInvoiceNumber} DESC NULLS LAST, invoice_number DESC
    )
    SELECT latest.customer_code, latest.customer_name, latest_email.customer_email,
      ${phoneSelect} AS customer_phone, ${folderSelect} AS customer_folder_id,
      summary.invoice_count, summary.pending_count, summary.paid_count, summary.total_pending
    FROM summary
    JOIN latest ON latest.customer_key = summary.customer_key
    LEFT JOIN latest_email ON latest_email.customer_key = summary.customer_key
    ORDER BY latest.customer_name ASC NULLS LAST
    LIMIT $1
    `,
    [limit],
  );
}
