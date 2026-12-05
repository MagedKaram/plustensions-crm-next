import Link from 'next/link';

import { Shell } from '../../components/Shell';
import { TableDeleteButton } from '../../components/TableDeleteButton';

import {
  getTaxInvoices,
  money,
  fmtDate,
  type TaxInvoice,
} from '@/lib/tax';

import { publicErrorMessage } from '@/lib/errors';

import {
  deleteGoodsInvoiceAction,
} from './actions';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{
  q?: string;
  status?: string;
  from?: string;
  to?: string;
}>;

function badgeClass(row: TaxInvoice) {
  if (
    row.is_duplicate ||
    row.status === 'duplicate'
  ) {
    return 'badge duplicate';
  }

  return `badge ${String(
    row.status || 'unknown',
  )}`;
}

export default async function TaxInvoicesPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;

  const q = (params.q || '').trim();
  const status = (params.status || '').trim();
  const from = (params.from || '').trim();
  const to = (params.to || '').trim();

  let rows: TaxInvoice[] = [];
  let error: string | null = null;

  try {
    rows = await getTaxInvoices({
      q,
      status,
      from,
      to,
    });
  } catch (e) {
    error = publicErrorMessage(
      e,
      'Could not load data from the database',
      'page /tax/invoices',
    );
  }

  // Export what the list shows (same filters, no 1000-row cap). IBANs are masked unless iban=full.
  const exportParams = new URLSearchParams();
  if (q) exportParams.set('q', q);
  if (status) exportParams.set('status', status);
  if (from) exportParams.set('from', from);
  if (to) exportParams.set('to', to);
  const exportQuery = exportParams.toString();
  const exportHref = `/api/tax/export${exportQuery ? `?${exportQuery}` : ''}`;
  exportParams.set('iban', 'full');
  const exportFullIbanHref = `/api/tax/export?${exportParams.toString()}`;

  const actions = (
    <>
      <a
        className="btn ghost"
        href={exportHref}
      >
        Export CSV
      </a>

      <a
        className="btn ghost"
        href={exportFullIbanHref}
        title="Same export with full IBANs instead of masked ones"
      >
        Export with full IBAN
      </a>

      <Link
        className="btn"
        href="/tax/upload"
      >
        Upload invoice
      </Link>
    </>
  );

  return (
    <Shell
      title="Goods Invoices"
      subtitle="Processed records from the goods invoice pipeline."
      crumb="Goods Invoices"
      actions={actions}
    >
      {error ? (
        <div className="panel error-panel">
          <div className="panel-head">
            <h2>
              Goods invoices could not be loaded
            </h2>

            <span className="pill">
              Database
            </span>
          </div>

          <div className="msg">
            {error}
          </div>
        </div>
      ) : (
        <section className="panel">
          <form
            className="filters"
            method="get"
          >
            <div className="grow">
              <input
                name="q"
                placeholder="Search company, invoice #, VAT, file name"
                defaultValue={q}
              />
            </div>

            <select
              name="status"
              defaultValue={status}
            >
              <option value="">
                All statuses
              </option>

              <option value="success">
                Success
              </option>

              <option value="manual_review">
                Manual review
              </option>

              <option value="duplicate">
                Duplicate
              </option>
            </select>

            <input
              type="date"
              name="from"
              defaultValue={from}
              title="From date"
              style={{
                width: 'auto',
              }}
            />

            <input
              type="date"
              name="to"
              defaultValue={to}
              title="To date"
              style={{
                width: 'auto',
              }}
            />

            <button
              className="btn"
              type="submit"
            >
              Apply filters
            </button>
          </form>

          {rows.length ? (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Company</th>
                      <th>Invoice #</th>
                      <th>VAT #</th>

                      <th className="num">
                        Subtotal
                      </th>

                      <th className="num">
                        VAT
                      </th>

                      <th className="num">
                        Total
                      </th>

                      <th>Status</th>
                      <th>File</th>

                      <th>
                        Delete
                      </th>
                    </tr>
                  </thead>

                  <tbody>
                    {rows.map((row) => {
                      const numericId =
                        Number(row.id);

                      const deleteAction =
                        deleteGoodsInvoiceAction.bind(
                          null,
                          numericId,
                        );

                      return (
                        <tr
                          key={String(row.id)}
                        >
                          <td className="mono">
                            {fmtDate(
                              row.invoice_date,
                            )}
                          </td>

                          <td>
                            <Link
                              href={`/tax/invoices/${row.id}`}
                            >
                              {(row.company_name as string) ||
                                'Unknown'}
                            </Link>
                          </td>

                          <td className="mono">
                            <Link
                              href={`/tax/invoices/${row.id}`}
                            >
                              {(row.invoice_number as string) ||
                                '—'}
                            </Link>
                          </td>

                          <td className="mono muted">
                            {(row.vat_number as string) ||
                              '—'}
                          </td>

                          <td className="money muted">
                            {money(
                              row.subtotal_excl_vat,
                            )}
                          </td>

                          <td className="money muted">
                            {money(
                              row.vat_amount,
                            )}
                          </td>

                          <td className="money">
                            {money(
                              row.total_amount,
                            )}
                          </td>

                          <td>
                            <span
                              className={badgeClass(
                                row,
                              )}
                            >
                              {String(
                                row.status ||
                                  'unknown',
                              )}
                            </span>
                          </td>

                          <td>
                            {row.google_drive_url ? (
                              <a
                                href={String(
                                  row.google_drive_url,
                                )}
                                target="_blank"
                                rel="noopener"
                              >
                                Open
                              </a>
                            ) : (
                              <span className="muted">
                                —
                              </span>
                            )}
                          </td>

                          <td>
                            <TableDeleteButton
                              action={
                                deleteAction
                              }
                              label="Delete"
                              confirmMessage={`Delete Goods Invoice ${
                                (row.invoice_number as string) ||
                                ''
                              }? This cannot be undone.`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p
                className="muted"
                style={{
                  marginTop: 14,
                  fontSize: 12.5,
                }}
              >
                Showing {rows.length}{' '}
                record(s)
                {rows.length === 1000
                  ? ' (capped at 1000)'
                  : ''}
                .
              </p>
            </>
          ) : (
            <div className="empty">
              <strong>
                No goods invoices match these filters
              </strong>

              Clear the search or widen the date range.
            </div>
          )}
        </section>
      )}
    </Shell>
  );
}
