import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Fragment, type ReactNode } from 'react';
import { InvoiceActions } from '../../actions';
import { HandoffButton } from '../../accountant/HandoffButton';
import { Shell } from '../../components/Shell';
import { BigMoney } from '../../components/invoices/Dashboard';
import { StatusBadge, statusLabel } from '../../components/invoices/ListPanels';
import { EmailLink, NotKnown, PhoneLink, driveFolderHref, plural } from '../../components/money-in/MoneyIn';
import { resendBlockedUntil } from '@/lib/action-completion';
import { customerHref } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money, shortDate, shortDateTime, toNumber } from '@/lib/format';
import {
  buildTimeline,
  decodeRouteParam,
  deletedSnapshot,
  driveFileHref,
  dueDateSourceLabel,
  eventSentence,
  eventTone,
  getInvoiceDetail,
  paymentMethodLabel,
  safeHref,
  type InvoiceDetailResult,
  type InvoiceEvent,
} from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type Params = Promise<{ invoiceNumber: string }>;

const TRAIL = [{ href: '/', label: 'Invoices' }];

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const number = decodeRouteParam((await params).invoiceNumber).trim().slice(0, 60);
  return { title: number ? `Invoice #${number}` : 'Invoice' };
}

/** Facts of a panel as a description list. Rows with a null value are left out. */
function Facts({ rows }: { rows: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="dl">
      {rows.filter(([, value]) => value !== null && value !== undefined).map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function FactsPanel({ id, title, aside, className, children }: { id: string; title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`panel mi-facts${className ? ` ${className}` : ''}`} aria-labelledby={id}>
      <div className="panel-head">
        <h2 id={id}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Money value, or a calm "Not known" when the column is NULL or missing (VAT split of older invoices). */
function amountOrNotKnown(value: string | number | null, currency: string | null) {
  return toNumber(value) === null ? <NotKnown /> : <span className="money">{money(value, currency)}</span>;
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
      <div className="panel-head">
        <div>
          <h2 id="timeline-title">History</h2>
          <p>{entries.length ? `${plural(entries.length, 'event')}, newest first` : 'What happened to this invoice'}</p>
        </div>
      </div>
      {loadError ? (
        <p className="alert danger" role="alert">{loadError}</p>
      ) : missingTable ? (
        <p className="alert info" role="status">The history is not recorded yet. Run the database migration to start keeping it.</p>
      ) : null}
      {entries.length ? (
        <ol className="mi-timeline">
          {entries.map((entry) => {
            const tone = eventTone(entry.type);
            const actor = entry.actor && entry.actor !== 'Unknown' ? entry.actor : null;
            return (
              <li key={entry.key} className={`mi-event${tone === 'neutral' ? '' : ` is-${tone}`}`}>
                <span className="mi-dot" aria-hidden="true" />
                <div className="mi-event-body">
                  <p className="mi-event-title">{eventSentence(entry.type)}</p>
                  <p className="mi-event-meta">
                    <time title={dateTime(entry.at)}>{shortDateTime(entry.at)}</time>
                    {actor ? <>, by {actor}</> : null}
                  </p>
                  {entry.summary.length ? (
                    <ul className="mi-event-details">
                      {entry.summary.map((part) => <li key={part}>{part}</li>)}
                    </ul>
                  ) : null}
                  {entry.synthetic ? <p className="mi-event-details">No event was logged; shown from the paid date.</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : !missingTable && !loadError ? (
        <div className="empty"><strong>Nothing recorded yet</strong>Reminders, payments and other actions on this invoice will be listed here.</div>
      ) : null}
    </section>
  );
}

function NoAccess() {
  return (
    <Shell title="Invoice" trail={TRAIL}>
      <div className="panel error-panel" role="alert">
        <div className="panel-head"><h2>No access</h2></div>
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
      <Shell title={`Invoice #${invoiceNumber}`} trail={TRAIL}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>The invoice could not be loaded</h2></div>
          <div className="msg">{error}</div>
          <div className="btn-row" style={{ marginTop: 14 }}><Link className="btn ghost small" href="/">Back to invoices</Link></div>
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
    const name = snapshot.customer_name || snapshot.customer_code || snapshot.customer_email || 'Customer';
    return (
      <Shell
        title={`Invoice #${snapshot.invoice_number}`}
        subtitle="This invoice was deleted. The details below come from the record kept in the history."
        trail={TRAIL}
      >
        <section className="panel mi-summary" aria-label="Invoice summary">
          <div className="mi-summary-main">
            <div className="mi-badges"><span className="badge danger">Deleted</span></div>
            <div className="mi-amount"><BigMoney amount={toNumber(snapshot.total) ?? 0} currency={snapshot.currency || 'EUR'} /></div>
            <p className="mi-summary-line">
              {link ? <Link href={link}>{name}</Link> : <span className="strong">{name}</span>}
              <span className="muted">Deleted {shortDateTime(snapshot.deleted_at)}</span>
            </p>
          </div>
        </section>
        <div className="grid-3-2">
          <Timeline events={eventList} invoice={null} missingTable={events === null && !eventsError} loadError={eventsError} />
          <FactsPanel id="kept-title" title="Kept record">
            <Facts
              rows={[
                ['Customer', link ? <Link href={link}>{name}</Link> : name],
                ['Customer code', snapshot.customer_code || <NotKnown />],
                ['Email', snapshot.customer_email ? <EmailLink email={snapshot.customer_email} /> : <NotKnown />],
                ['Status before delete', snapshot.status ? statusLabel(snapshot.status) : <NotKnown />],
                ['Invoice date', snapshot.invoice_date ? shortDate(snapshot.invoice_date) : <NotKnown />],
                ['Due date', snapshot.due_date ? shortDate(snapshot.due_date) : <NotKnown />],
                ['Deleted on', <span key="d" title={dateTime(snapshot.deleted_at)}>{shortDateTime(snapshot.deleted_at)}</span>],
                ['Deleted by', snapshot.deleted_by && snapshot.deleted_by !== 'Unknown' ? snapshot.deleted_by : <NotKnown />],
              ]}
            />
          </FactsPanel>
        </div>
      </Shell>
    );
  }

  // ---- Existing invoice ----
  const status = String(invoice.status ?? '').toLowerCase();
  const isPending = status === 'pending';
  const customerLink = customerHref(invoice);
  const customerName = invoice.customer_name || invoice.customer_code || invoice.customer_email || 'Customer';
  const customerPdf = driveFileHref(invoice.drive_file_url, invoice.drive_file_id);
  const centralPdf = driveFileHref(invoice.central_drive_file_url, invoice.central_drive_file_id);
  const folder = driveFolderHref(invoice.customer_folder_id);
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
  const late = Number(invoice.days_overdue || 0);
  const needsCall = isPending && maxRemindersReached && !invoice.accountant_handoff_at;
  const hasActions = canAct || canDelete || canResolveSending;

  const dueLine = status === 'paid'
    ? (invoice.paid_at ? `Paid ${shortDate(invoice.paid_at, 'time')}` : 'Paid')
    : invoice.effective_due_date
      ? invoice.is_overdue
        ? <span className="is-late">Due {shortDate(invoice.effective_due_date)}, {plural(late, 'day')} late</span>
        : `Due ${shortDate(invoice.effective_due_date)}`
      : null;

  return (
    <Shell
      title={`Invoice #${invoice.invoice_number}`}
      trail={TRAIL}
      actions={customerPdf ? <a className="btn ghost" href={customerPdf} target="_blank" rel="noopener noreferrer">Open PDF</a> : null}
    >
      <section className={`panel mi-summary${hasActions ? ' has-actions' : ''}`} aria-label="Invoice summary">
        <div className="mi-summary-main">
          <div className="mi-badges" role="group" aria-label="Status">
            <StatusBadge status={invoice.status} overdue={Boolean(invoice.is_overdue)} />
            {status === 'sending' && invoice.sending_stuck ? <span className="badge danger">Stuck in sending</span> : null}
            {noEmail ? <span className="badge other">No email</span> : null}
            {invoice.accountant_handoff_at ? <span className="badge other">Handed to accountant</span> : null}
            {needsCall ? <Link className="badge danger" href="/accountant">Needs a call</Link> : null}
          </div>
          <div className="mi-amount"><BigMoney amount={toNumber(invoice.total) ?? 0} currency={invoice.currency || 'EUR'} /></div>
          <p className="mi-summary-line">
            {customerLink ? <Link href={customerLink}>{customerName}</Link> : <span className="strong">{customerName}</span>}
            {dueLine ? <span className="muted">{dueLine}</span> : null}
          </p>
        </div>
        {hasActions ? (
          <div className="mi-summary-actions">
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
          </div>
        ) : null}
        {status === 'sending' ? (
          <p className={`alert ${invoice.sending_stuck ? 'warn' : 'info'} mi-summary-note`} role="status">
            {invoice.sending_stuck
              ? <span>This invoice has been sending since <time title={dateTime(invoice.sending_started_at)}>{shortDateTime(invoice.sending_started_at)}</time>. Check whether the customer got the email before you act.</span>
              :'The invoice is being emailed to the customer right now. If it is still sending after 15 minutes, it is marked as stuck and you can check it and mark it as sent.'}
          </p>
        ) : null}
      </section>

      <div className="grid-2">
        <FactsPanel id="customer-title" title="Customer" aside={customerLink ? <Link className="btn quiet small" href={customerLink}>Customer page</Link> : null}>
          <Facts
            rows={[
              ['Name', invoice.customer_name ? (customerLink ? <Link href={customerLink}>{invoice.customer_name}</Link> : invoice.customer_name) : <NotKnown />],
              ['Customer code', invoice.customer_code ? <span className="mono">{invoice.customer_code}</span> : <NotKnown />],
              ['Email', invoice.customer_email ? <EmailLink email={invoice.customer_email} /> : <span className="muted">No email</span>],
              ['Phone', invoice.customer_phone ? <PhoneLink phone={invoice.customer_phone} /> : <NotKnown />],
              ['Drive folder', folder ? <a href={folder} target="_blank" rel="noopener noreferrer">Open Drive folder</a> : <NotKnown />],
            ]}
          />
        </FactsPanel>

        <FactsPanel id="amounts-title" title="Amounts" aside={<span className="muted">{invoice.currency || 'EUR'}</span>}>
          <Facts
            rows={[
              ['Subtotal excl. VAT', amountOrNotKnown(invoice.subtotal_excl_vat, invoice.currency)],
              ['VAT', amountOrNotKnown(invoice.vat_amount, invoice.currency)],
              ['Discount', amountOrNotKnown(invoice.discount_amount, invoice.currency)],
              ['Total', <span key="total" className="money mi-total">{money(invoice.total, invoice.currency)}</span>],
            ]}
          />
        </FactsPanel>
      </div>

      <div className="grid-2">
        <FactsPanel id="dates-title" title="Dates">
          <Facts
            rows={[
              ['Invoice date', invoice.invoice_day ? shortDate(invoice.invoice_day) : <NotKnown />],
              [
                'Due date',
                invoice.effective_due_date ? (
                  <>
                    <span className={invoice.is_overdue ? 'is-late' : undefined}>{shortDate(invoice.effective_due_date)}</span>
                    <span className="sub">{dueDateSourceLabel(invoice.due_date_source, Boolean(invoice.due_day))}</span>
                  </>
                ) : <NotKnown />,
              ],
              ['Days late', invoice.is_overdue ? <span className="is-late">{plural(late, 'day')}</span> : <span className="muted">Not late</span>],
              ['Sent to customer', invoice.sent_at ? <span title={dateTime(invoice.sent_at)}>{shortDateTime(invoice.sent_at)}</span> : noEmail ? <span className="muted">Not emailed</span> : <NotKnown />],
              ['Created', invoice.created_at ? <span title={dateTime(invoice.created_at)}>{shortDateTime(invoice.created_at)}</span> : <NotKnown />],
            ]}
          />
        </FactsPanel>

        <FactsPanel id="payment-title" title="Payment">
          <Facts
            rows={[
              [
                'Paid on',
                invoice.paid_at
                  ? <span title={dateTime(invoice.paid_at)}>{shortDateTime(invoice.paid_at)}</span>
                  : status === 'paid' ? <span className="muted">Paid, date not recorded</span> : <span className="muted">Not paid yet</span>,
              ],
              ['Payment method', method || <NotKnown />],
              ['Payment note', invoice.payment_note || null],
              [
                'Payment link',
                mollie ? (
                  <>
                    <a href={mollie} target="_blank" rel="noopener noreferrer">Open payment link</a>
                    {invoice.payment_link_expires_at ? (
                      <span className={`sub${invoice.payment_link_expired ? ' is-late' : ''}`}>
                        {invoice.payment_link_expired ? 'Expired' : 'Ends'} {shortDateTime(invoice.payment_link_expires_at)}
                      </span>
                    ) : null}
                  </>
                ) : noEmail ? <span className="muted">No link (no email)</span> : status === 'paid' ? <span className="muted">No link</span> : <span className="badge danger">Missing link</span>,
              ],
              ['Invoice PDF', customerPdf ? <a href={customerPdf} target="_blank" rel="noopener noreferrer">{invoice.drive_file_name || 'Open PDF'}</a> : <span className="muted">No PDF</span>],
              ['Archive copy', centralPdf ? <a href={centralPdf} target="_blank" rel="noopener noreferrer">Open archive copy</a> : <span className="muted">None</span>],
            ]}
          />
        </FactsPanel>
      </div>

      {/* Reminders comes first so it sits above the history on phones; CSS puts it on the right on wide screens. */}
      <div className="grid-3-2 mi-history-grid">
        <FactsPanel
          id="reminders-title"
          title="Reminders"
          className="mi-reminders"
          aside={needsCall ? <Link className="btn quiet small" href="/accountant">Needs a call</Link> : null}
        >
          <Facts
            rows={[
              ['Reminders sent', noEmail ? <span className="muted">None, no email</span> : `${reminderCount} of ${maxReminders}`],
              ['Last reminder', invoice.last_customer_reminder_at ? <span title={dateTime(invoice.last_customer_reminder_at)}>{shortDateTime(invoice.last_customer_reminder_at)}</span> : <span className="muted">None yet</span>],
              ['Next Telegram check', isPending && invoice.next_admin_reminder_at ? <span title={dateTime(invoice.next_admin_reminder_at)}>{shortDateTime(invoice.next_admin_reminder_at)}</span> : <span className="muted">None planned</span>],
              [
                'Accountant',
                <div key="acc" className="mi-handoff-cell">
                  {invoice.accountant_handoff_at
                    ? <span>Handed over <span title={dateTime(invoice.accountant_handoff_at)}>{shortDate(invoice.accountant_handoff_at, 'time')}</span></span>
                    : maxRemindersReached && isPending ? <span className="is-late">Not handed over yet</span> : <span className="muted">Not needed</span>}
                  {canHandoff && isPending && (maxRemindersReached || invoice.accountant_handoff_at) ? (
                    <HandoffButton invoiceNumber={invoice.invoice_number} handedOver={Boolean(invoice.accountant_handoff_at)} />
                  ) : null}
                </div>,
              ],
            ]}
          />
        </FactsPanel>

        <Timeline events={eventList} invoice={invoice} missingTable={events === null && !eventsError} loadError={eventsError} />
      </div>
    </Shell>
  );
}
