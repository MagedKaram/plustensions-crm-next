import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { InvoiceActions } from '../../actions';
import { HandoffButton } from '../../accountant/HandoffButton';
import { Shell } from '../../components/Shell';
import { resendBlockedUntil } from '@/lib/action-completion';
import { customerHref } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, dateTime, money, toNumber } from '@/lib/format';
import {
  badgeClass,
  buildTimeline,
  decodeRouteParam,
  deletedSnapshot,
  driveFileHref,
  dueDateSourceLabel,
  getInvoiceDetail,
  invoiceStatusBadges,
  paymentMethodLabel,
  safeHref,
  type InvoiceDetailResult,
  type InvoiceEvent,
} from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type Params = Promise<{ invoiceNumber: string }>;

/** A label/value table (one row per field). */
function Fields({ rows }: { rows: Array<[label: string, value: ReactNode]> }) {
  return (
    <div className="table-wrap">
      <table>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row" style={{ width: '38%' }}>{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Money value, or "unknown" when the column is NULL or missing (VAT split of older invoices). */
function amountOrUnknown(value: string | number | null, currency: string | null) {
  return toNumber(value) === null ? <span className="muted">unknown</span> : money(value, currency);
}

function Timeline({ events, invoice, missingTable, loadError }: {
  events: InvoiceEvent[];
  invoice: { status?: string | null; paid_at?: string | Date | null; payment_method?: string | null } | null;
  /** invoice_events does not exist yet (migration not applied). */
  missingTable: boolean;
  /** invoice_events exists but could not be read. */
  loadError: string | null;
}) {
  const entries = buildTimeline(events, invoice);
  return (
    <section className="panel" aria-labelledby="timeline-title">
      <div className="panel-head"><h2 id="timeline-title">Timeline</h2><span className="pill">{entries.length} event{entries.length === 1 ? '' : 's'}</span></div>
      {loadError ? (
        <div className="panel error-panel" role="alert"><div className="msg">{loadError}</div></div>
      ) : missingTable ? (
        <p className="msg" role="status">The event log (table invoice_events) is not available yet. Run the DB migration to record a timeline.</p>
      ) : null}
      {entries.length ? (
        <div className="table-wrap cards">
          <table>
            <thead>
              <tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">By</th><th scope="col">Details</th></tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.key}>
                  <th scope="row" data-label="When" className="mono">{dateTime(entry.at)}</th>
                  <td data-label="Event">
                    <span className="main-cell">{entry.label}</span>
                    {entry.synthetic ? <span className="sub">No event was logged; shown from the paid date.</span> : null}
                  </td>
                  <td data-label="By">{entry.actor}</td>
                  <td data-label="Details">
                    {entry.summary.length ? entry.summary.map((part) => <span key={part} className="sub">{part}</span>) : <span className="muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : !missingTable && !loadError ? (
        <div className="empty"><strong>No events yet</strong>Actions on this invoice will be listed here.</div>
      ) : null}
    </section>
  );
}

function NoAccess() {
  return (
    <Shell title="Invoice" crumb="Invoice">
      <div className="panel error-panel" role="alert">
        <div className="panel-head"><h2>No access</h2><span className="pill">Permission</span></div>
        <div className="msg">Your role cannot view customer invoices.</div>
      </div>
    </Shell>
  );
}

export default async function InvoiceDetailPage({ params }: { params: Params }) {
  const invoiceNumber = decodeRouteParam((await params).invoiceNumber).trim();
  const user = await getCurrentUser();
  if (!user || !can(user.role, 'invoices.view')) return <NoAccess />;
  if (!invoiceNumber || invoiceNumber.length > 200) notFound();

  let result: InvoiceDetailResult | null = null;
  let error: string | null = null;
  try {
    result = await getInvoiceDetail(invoiceNumber);
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /invoices/[invoiceNumber]');
  }

  if (error || !result) {
    return (
      <Shell title={`Invoice ${invoiceNumber}`} crumb="Invoice" actions={<Link className="btn ghost" href="/">All invoices</Link>}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>The invoice could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{error}</div>
        </div>
      </Shell>
    );
  }

  const { invoice, events, eventsError, maxReminders, canTrackHandoff } = result;
  const eventList = events ?? [];

  // ---- Deleted invoice: no row any more, only the snapshot in the 'deleted' event ----
  if (!invoice) {
    const snapshot = deletedSnapshot(invoiceNumber, eventList);
    if (!snapshot) notFound();
    const link = customerHref(snapshot);
    return (
      <Shell
        title={`Invoice ${snapshot.invoice_number}`}
        subtitle="This invoice was deleted. Below is the record kept in the event log."
        crumb="Deleted invoice"
        actions={<Link className="btn ghost" href="/">All invoices</Link>}
      >
        <section className="panel">
          <div className="panel-head">
            <h2>Deleted invoice</h2>
            <span className="badge failed">Deleted {dateTime(snapshot.deleted_at)}</span>
          </div>
          <Fields
            rows={[
              ['Customer', link ? <Link href={link}>{snapshot.customer_name || snapshot.customer_code || snapshot.customer_email || 'Customer'}</Link> : (snapshot.customer_name || '—')],
              ['Customer code', snapshot.customer_code || '—'],
              ['Email', snapshot.customer_email || '—'],
              ['Total', money(snapshot.total, snapshot.currency)],
              ['Status before delete', snapshot.status || '—'],
              ['Invoice date', dateOnly(snapshot.invoice_date)],
              ['Due date', dateOnly(snapshot.due_date)],
              ['Deleted by', snapshot.deleted_by],
            ]}
          />
        </section>
        <Timeline events={eventList} invoice={null} missingTable={events === null && !eventsError} loadError={eventsError} />
      </Shell>
    );
  }

  // ---- Existing invoice ----
  const status = String(invoice.status ?? '').toLowerCase();
  const badges = invoiceStatusBadges(invoice, maxReminders);
  const customerLink = customerHref(invoice);
  const customerPdf = driveFileHref(invoice.drive_file_url, invoice.drive_file_id);
  const centralPdf = driveFileHref(invoice.central_drive_file_url, invoice.central_drive_file_id);
  const mollie = safeHref(invoice.mollie_checkout);
  const noEmail = Boolean(invoice.no_email);
  const reminderCount = Number(invoice.reminder_count || 0);
  const maxRemindersReached = !noEmail && reminderCount >= maxReminders;
  const canAct = can(user.role, 'invoices.act');
  const canDelete = can(user.role, 'invoices.delete');
  // Mark as sent only for rows stuck for more than 15 minutes (the PATCH refuses younger rows too):
  // before that main v43 may still be sending the e-mail.
  const canResolveSending = can(user.role, 'invoices.resolve_sending') && Boolean(invoice.sending_stuck);
  const canHandoff = canTrackHandoff && can(user.role, 'accountant.handoff');
  const method = paymentMethodLabel(invoice.payment_method);

  return (
    <Shell
      title={`Invoice ${invoice.invoice_number}`}
      subtitle={invoice.customer_name || invoice.customer_code || invoice.customer_email || undefined}
      crumb="Invoice"
      actions={
        <>
          <Link className="btn ghost" href="/">All invoices</Link>
          {customerLink ? <Link className="btn ghost" href={customerLink}>Customer</Link> : null}
        </>
      }
    >
      <section className="panel">
        <div className="panel-head">
          <div className="actions" role="group" aria-label="Status">
            {badges.map((badge) => <span key={badge.label} className={badgeClass(badge.tone)}>{badge.label}</span>)}
          </div>
          <span className="money" style={{ fontSize: 20 }}>{money(invoice.total, invoice.currency)}</span>
        </div>
        {canAct || canDelete || canResolveSending ? (
          <InvoiceActions
            invoiceNumber={invoice.invoice_number}
            status={invoice.status}
            noEmail={noEmail}
            maxRemindersReached={maxRemindersReached}
            resendBlockedUntil={resendBlockedUntil(invoice.last_customer_reminder_at)?.toISOString() ?? null}
            canAct={canAct}
            canDelete={canDelete}
            canResolveSending={canResolveSending}
          />
        ) : null}
        {status === 'sending' ? (
          <p className="msg" role="status">
            {invoice.sending_stuck
              ? `This invoice has been in the sending state since ${dateTime(invoice.sending_started_at)}. Check whether the customer got the email before acting.`
              : 'The invoice is being sent to the customer right now. If it is still sending after 15 minutes, it is marked as stuck and can be checked and marked as sent.'}
          </p>
        ) : null}
      </section>

      <div className="grid-2">
        <section className="panel" aria-labelledby="customer-title">
          <div className="panel-head"><h2 id="customer-title">Customer</h2>{customerLink ? <Link className="pill" href={customerLink}>Customer page</Link> : null}</div>
          <Fields
            rows={[
              ['Name', invoice.customer_name || '—'],
              ['Customer code', invoice.customer_code || '—'],
              ['Email', invoice.customer_email ? <a href={`mailto:${invoice.customer_email}`}>{invoice.customer_email}</a> : <span className="badge">No email</span>],
              ['Phone', invoice.customer_phone || '—'],
              ['Drive folder', invoice.customer_folder_id ? <a href={`https://drive.google.com/drive/folders/${encodeURIComponent(invoice.customer_folder_id)}`} target="_blank" rel="noopener noreferrer">Open folder</a> : '—'],
            ]}
          />
        </section>

        <section className="panel" aria-labelledby="amounts-title">
          <div className="panel-head"><h2 id="amounts-title">Amounts</h2><span className="pill">{invoice.currency || 'EUR'}</span></div>
          <Fields
            rows={[
              ['Subtotal excl. VAT', amountOrUnknown(invoice.subtotal_excl_vat, invoice.currency)],
              ['VAT', amountOrUnknown(invoice.vat_amount, invoice.currency)],
              ['Discount', amountOrUnknown(invoice.discount_amount, invoice.currency)],
              ['Total', <span key="total" className="money">{money(invoice.total, invoice.currency)}</span>],
              ['Currency', invoice.currency || 'EUR'],
            ]}
          />
        </section>
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="dates-title">
          <div className="panel-head"><h2 id="dates-title">Dates</h2></div>
          <Fields
            rows={[
              ['Invoice date', dateOnly(invoice.invoice_day)],
              [
                'Due date',
                <>
                  {dateOnly(invoice.effective_due_date)}
                  <span className="sub">{dueDateSourceLabel(invoice.due_date_source, Boolean(invoice.due_day))}</span>
                </>,
              ],
              ['Days overdue', invoice.is_overdue ? `${Number(invoice.days_overdue || 0)} days` : '—'],
              ['Sent to customer', dateTime(invoice.sent_at)],
              ['Created', dateTime(invoice.created_at)],
            ]}
          />
        </section>

        <section className="panel" aria-labelledby="payment-title">
          <div className="panel-head"><h2 id="payment-title">Payment</h2></div>
          <Fields
            rows={[
              ['Paid on', invoice.paid_at ? dateTime(invoice.paid_at) : status === 'paid' ? 'Paid (date not recorded)' : 'Not paid'],
              ['Payment method', method || '—'],
              ['Payment note', invoice.payment_note || '—'],
              [
                'Mollie link',
                mollie ? (
                  <>
                    <a href={mollie} target="_blank" rel="noopener noreferrer">Open payment link</a>
                    {invoice.payment_link_expires_at ? (
                      <span className="sub">{invoice.payment_link_expired ? 'Expired' : 'Expires'} {dateTime(invoice.payment_link_expires_at)}</span>
                    ) : null}
                  </>
                ) : noEmail ? 'No link (no email)' : status === 'paid' ? 'No link' : <span className="badge failed">Missing link</span>,
              ],
            ]}
          />
        </section>
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="documents-title">
          <div className="panel-head"><h2 id="documents-title">Documents</h2></div>
          <Fields
            rows={[
              ['PDF (customer folder)', customerPdf ? <a href={customerPdf} target="_blank" rel="noopener noreferrer">{invoice.drive_file_name || 'Open PDF'}</a> : 'No PDF'],
              ['PDF (central archive)', centralPdf ? <a href={centralPdf} target="_blank" rel="noopener noreferrer">Open archive copy</a> : '—'],
            ]}
          />
        </section>

        <section className="panel" aria-labelledby="reminders-title">
          <div className="panel-head"><h2 id="reminders-title">Reminders</h2>{maxRemindersReached && status === 'pending' ? <Link className="pill" href="/accountant">Accountant list</Link> : null}</div>
          <Fields
            rows={[
              ['Reminders sent', noEmail ? 'None (no email)' : `${reminderCount} of ${maxReminders}`],
              ['Last reminder', dateTime(invoice.last_customer_reminder_at)],
              ['Next Telegram prompt', status === 'pending' ? dateTime(invoice.next_admin_reminder_at) : '—'],
              [
                'Accountant',
                <>
                  {invoice.accountant_handoff_at ? `Sent ${dateTime(invoice.accountant_handoff_at)}` : maxRemindersReached && status === 'pending' ? 'Not sent yet' : '—'}
                  {canHandoff && status === 'pending' && (maxRemindersReached || invoice.accountant_handoff_at) ? (
                    <HandoffButton invoiceNumber={invoice.invoice_number} handedOver={Boolean(invoice.accountant_handoff_at)} />
                  ) : null}
                </>,
              ],
            ]}
          />
        </section>
      </div>

      <Timeline events={eventList} invoice={invoice} missingTable={events === null && !eventsError} loadError={eventsError} />
    </Shell>
  );
}
