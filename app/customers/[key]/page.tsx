import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../components/Shell';
import { UI } from '../../components/NavIcon';
import { ChartTable, ColumnChart, type Series } from '../../components/charts/Charts';
import { StatusBadge } from '../../components/invoices/ListPanels';
import { AmountCard, EmailLink, PhoneLink, driveFolderHref, leadingCurrency, plural } from '../../components/money-in/MoneyIn';
import {
  customerKpis,
  customerMonthlySplit,
  customerTotals,
  getCustomerDetail,
  MAX_CUSTOMER_INVOICES,
  type CustomerDetail,
  type CustomerInvoice,
} from '@/lib/customers';
import { lastMonthKeys, monthLabel } from '@/lib/dashboard';
import { publicErrorMessage } from '@/lib/errors';
import { dateTime, money, shortDate, todayIso } from '@/lib/format';
import { decodeRouteParam, invoiceHref } from '@/lib/invoice-detail';
import { can } from '@/lib/permissions';
import { getSalesCustomerProducts, isSalesSchemaMissing, type SalesCustomerProducts } from '@/lib/sales';
import { getCurrentUser } from '@/lib/session-server';
import { getCustomerContacts, getTodayTaskFor, type CustomerContacts, type SalesCustomerMatch } from '@/lib/today';
import { CONTACTS_MISSING_TEXT, type TodayTask } from '@/lib/today-logic';
import { WhatTheyBuy } from '../../components/sales/WhatTheyBuy';
import { CustomerCallForm, MessageButtons } from '../../components/today/CallButtons';
import { messageLinks } from '../../components/today/format';
import { CallLog, TodayTaskHelp } from '../../components/today/TodayParts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Customer' };

type Params = Promise<{ key: string }>;

const TRAIL = [{ href: '/customers', label: 'Customers' }];

const SPLIT_SERIES: Series[] = [
  { key: 'paid', label: 'Paid', color: 'var(--series-1)' },
  { key: 'open', label: 'Not due yet', color: 'var(--series-2)' },
  { key: 'overdue', label: 'Overdue', color: 'var(--chart-overdue)' },
];

/** Months shown in the chart: at most the last 12, starting at this customer's first invoice in them. */
function chartMonths(invoices: CustomerInvoice[], currency: string, today: string) {
  const keys = lastMonthKeys(today, 12);
  const split = customerMonthlySplit(invoices, currency, keys);
  const first = split.findIndex((m) => m.count > 0);
  const months = first < 0 ? [] : split.slice(first);
  const withData = months.filter((m) => m.count > 0).length;
  return { months, withData };
}

function MonthlyPanel({ invoices, currency, otherCurrencies }: { invoices: CustomerInvoice[]; currency: string; otherCurrencies: string[] }) {
  const today = todayIso();
  const year = Number(today.slice(0, 4));
  const { months, withData } = chartMonths(invoices, currency, today);
  if (withData < 2) return null;
  const fmt = (v: number) => money(v, currency);
  const current = today.slice(0, 7);
  return (
    <section className="panel" aria-labelledby="customer-months-title">
      <div className="panel-head">
        <div>
          <h2 id="customer-months-title">Invoiced per month</h2>
          <p>{currency}, by invoice date. Colour shows where those invoices stand today.</p>
        </div>
      </div>
      <ColumnChart
        label={`Invoiced per month in ${currency}`}
        categories={months.map((m) => ({ key: m.monthKey, label: monthLabel(m.monthKey, year), current: m.monthKey === current }))}
        series={SPLIT_SERIES}
        values={Object.fromEntries(months.map((m) => [m.monthKey, { paid: m.paid, open: m.open, overdue: m.overdue }]))}
        format={fmt}
        caps
        height={170}
      />
      {otherCurrencies.length ? <p className="chart-note">Invoices in {otherCurrencies.join(', ')} are in the list below.</p> : null}
      <ChartTable>
        <table>
          <caption className="visually-hidden">Invoiced per month in {currency}</caption>
          <thead><tr><th scope="col">Month</th><th scope="col" className="num">Paid</th><th scope="col" className="num">Not due yet</th><th scope="col" className="num">Overdue</th><th scope="col" className="num">Invoices</th></tr></thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.monthKey}>
                <th scope="row">{monthLabel(m.monthKey, year)}</th>
                <td className="num money">{fmt(m.paid)}</td>
                <td className="num money">{fmt(m.open)}</td>
                <td className="num money">{fmt(m.overdue)}</td>
                <td className="num">{m.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}

/**
 * What the customer buys (sales lines), or null. Never breaks the customer page: no permission, no
 * sales data, missing sales tables or any other error all leave the section out (errors are logged).
 */
async function loadSales(key: string, allowed: boolean): Promise<SalesCustomerProducts | null> {
  if (!allowed) return null;
  try {
    return await getSalesCustomerProducts(key, todayIso());
  } catch (caught) {
    // Before migration 003 the sales tables are simply not there: nothing to log.
    if (!isSalesSchemaMissing(caught)) publicErrorMessage(caught, 'Could not load sales', 'page /customers/[key] sales');
    return null;
  }
}

/**
 * The call log of this customer (customer_contacts), or null. Like loadSales it never breaks the page: no
 * permission or any error leaves the section out; a missing table (migration 004) gives contactsAvailable false.
 */
async function loadCalls(key: string, allowed: boolean): Promise<CustomerContacts | null> {
  if (!allowed) return null;
  try {
    return await getCustomerContacts(key, todayIso());
  } catch (caught) {
    publicErrorMessage(caught, 'Could not load calls', 'page /customers/[key] calls');
    return null;
  }
}

type TodayTaskOfCustomer = { task: TodayTask; hidden: boolean };

/**
 * The salon's Today task (reasons, suggested order, message), or null when it is not on today's list. Only for
 * the one sales customer the call buttons log for. Like loadCalls it never breaks the page.
 */
async function loadTodayTask(customerKey: string | null, allowed: boolean): Promise<TodayTaskOfCustomer | null> {
  if (!allowed || !customerKey) return null;
  try {
    const found = await getTodayTaskFor(customerKey, todayIso());
    return found ? { task: found.task, hidden: found.hidden } : null;
  } catch (caught) {
    publicErrorMessage(caught, 'Could not load the Today task', 'page /customers/[key] today');
    return null;
  }
}

/** 'Salon Name (C2)': which sales customer a call belongs to, when the page covers more than one. */
function matchLabel(match: Pick<SalesCustomerMatch, 'name' | 'code' | 'key'>, fallback: string): string {
  const who = match.name || fallback;
  const code = match.code ?? (match.key !== who ? match.key : null);
  return code && code !== who ? `${who} (${code})` : who;
}

/**
 * "Calls": the logged calls of this customer and the same outcome buttons as the Today list. When the page
 * key matches several sales customers, the buttons say which one they log for; when none of them is the
 * clear match there is one set of buttons per sales customer, so the operator picks. When the salon is on
 * today's list, the panel starts with the same help as its Today card: reasons, suggested order and the
 * message buttons (E-mail, WhatsApp, Copy message).
 */
function CallsPanel({
  calls,
  name,
  canLog,
  todayTask,
}: {
  calls: CustomerContacts;
  name: string;
  canLog: boolean;
  todayTask: TodayTaskOfCustomer | null;
}) {
  const today = todayIso();
  const several = calls.matches.length > 1;
  const byKey = new Map(calls.matches.map((m) => [m.key, m]));
  const chosen = calls.customerKey
    ? (byKey.get(calls.customerKey) ?? { key: calls.customerKey, name: calls.customerName, code: null })
    : null;
  // Only a sales customer (a counted sales invoice) can get calls logged against it.
  const targets: SalesCustomerMatch[] = chosen ? [chosen] : several ? calls.matches : [];
  if (!targets.length && !calls.contacts.length) return null;
  const showForm = targets.length > 0 && canLog;
  // The Today help belongs to the sales customer the buttons log for (never a guess between several).
  const help = chosen && todayTask && todayTask.task.key === chosen.key ? todayTask : null;
  const message = help && !help.hidden ? messageLinks(help.task) : null;
  return (
    <section className="panel td-calls" aria-labelledby="customer-calls-title">
      <div className="panel-head">
        <div>
          <h2 id="customer-calls-title">Calls</h2>
          <p>{calls.contacts.length ? `${plural(calls.contacts.length, 'call')}, newest first` : 'What happened when someone called this salon.'}</p>
        </div>
        <Link className="btn quiet small" href="/today">Today&apos;s list</Link>
      </div>
      {help ? <TodayTaskHelp task={help.task} hidden={help.hidden} today={today} /> : null}
      {message && !showForm ? (
        <div className="td-actions">
          <MessageButtons links={message} customerName={help?.task.name || name} />
        </div>
      ) : null}
      {calls.contactsAvailable ? (
        <CallLog
          contacts={calls.contacts}
          today={today}
          customerLabel={
            several
              ? (c) => {
                  const match = byKey.get(c.customerKey);
                  return match ? matchLabel(match, name) : c.customerName;
                }
              : undefined
          }
        />
      ) : !showForm ? (
        <p className="muted">{CONTACTS_MISSING_TEXT}.</p>
      ) : null}
      {showForm && !chosen ? (
        <p className="sub td-inset">
          This customer matches {calls.matches.length} sales customers. Log the call under the salon you called.
        </p>
      ) : null}
      {showForm
        ? targets.map((target) => (
            <CustomerCallForm
              key={target.key}
              customerKey={target.key}
              customerName={target.name || name}
              today={today}
              disabledText={calls.contactsAvailable ? null : CONTACTS_MISSING_TEXT}
              label={several ? `${chosen ? 'Logged for' : 'For'} ${matchLabel(target, name)}` : null}
              message={target.key === chosen?.key ? message : null}
            />
          ))
        : null}
    </section>
  );
}

function NotAvailable({ children }: { children: React.ReactNode }) {
  return <Shell title="Customer" trail={TRAIL}>{children}</Shell>;
}

export default async function CustomerPage({ params }: { params: Params }) {
  const key = decodeRouteParam((await params).key).trim();
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <NotAvailable>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
          <div className="msg">Your role cannot view customers.</div>
        </div>
      </NotAvailable>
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
      <NotAvailable>
        {error ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head"><h2>The customer could not be loaded</h2></div>
            <div className="msg">{error}</div>
          </div>
        ) : (
          <div className="empty">
            <strong>Customer not found</strong>
            No invoice matches “{key}”. The customer may have a new code or email address.
            <div className="btn-row"><Link className="btn ghost small" href="/customers">Search customers</Link></div>
          </div>
        )}
      </NotAvailable>
    );
  }

  const { contact, invoices, maxReminders, totalCount, truncated } = detail;
  const kpis = customerKpis(invoices);
  const totals = customerTotals(invoices);
  const currency = leadingCurrency(kpis.open.totals, totals.invoiced.totals);
  const otherCurrencies = [...new Set(totals.invoiced.totals.map((t) => t.currency).filter((c) => c !== currency))];
  const statementHref = `/customers/${encodeURIComponent(key)}/statement`;
  const title = contact.customer_name || contact.customer_code || contact.customer_email || key;
  const folder = driveFolderHref(contact.customer_folder_id);
  const [sales, calls] = await Promise.all([
    loadSales(key, can(user.role, 'sales.view')),
    loadCalls(key, can(user.role, 'sales.view')),
  ]);
  // Reads only this salon's rows (a few ms); needs the sales customer the call buttons log for.
  const todayTask = await loadTodayTask(calls?.customerKey ?? null, can(user.role, 'sales.view'));

  return (
    <Shell
      title={title}
      trail={TRAIL}
      subtitle={
        <span className="mi-contact">
          {contact.customer_code ? <span>Code <span className="mono">{contact.customer_code}</span></span> : null}
          {contact.customer_email ? <EmailLink email={contact.customer_email} /> : <span>No email</span>}
          {contact.customer_phone ? <PhoneLink phone={contact.customer_phone} /> : <span>No phone</span>}
        </span>
      }
      actions={
        <>
          {folder ? <a className="btn ghost" href={folder} target="_blank" rel="noopener noreferrer">Drive folder</a> : null}
          <Link className="btn" href={statementHref}>Statement</Link>
        </>
      }
    >
      <section className="kpis" aria-label="Customer totals">
        <AmountCard
          label="Invoiced"
          icon={UI.trend}
          amounts={totals.invoiced.totals}
          currency={currency}
          hint={truncated ? `${plural(totals.invoiced.count, 'invoice')} listed of ${totalCount}` : plural(totals.invoiced.count, 'invoice')}
        />
        <AmountCard
          label="Paid"
          icon={UI.check}
          tone="success"
          amounts={totals.paid.totals}
          currency={currency}
          hint={
            <>
              {truncated ? `${plural(totals.paid.count, 'invoice')}, listed ones only` : plural(totals.paid.count, 'invoice')}
              {kpis.paidThisYear.count ? (
                <>
                  <span className="sub">{kpis.paidThisYear.count} paid this year</span>
                  {kpis.paidThisYear.totals.filter((t) => t.amount).map((t) => (
                    <span key={t.currency} className="sub">{money(t.amount, t.currency)} this year</span>
                  ))}
                </>
              ) : (
                <span className="sub">Nothing paid this year</span>
              )}
            </>
          }
        />
        <AmountCard
          label="Open"
          icon={UI.coins}
          tone="primary"
          amounts={kpis.open.totals}
          currency={currency}
          hint={kpis.open.count ? plural(kpis.open.count, 'invoice') : 'Nothing left to pay'}
        />
        <AmountCard
          label="Overdue"
          icon={UI.alert}
          tone={kpis.overdue.count ? 'danger' : undefined}
          amounts={kpis.overdue.totals}
          currency={currency}
          hint={kpis.overdue.count ? `${plural(kpis.overdue.count, 'invoice')} past the due date` : 'Nothing is late'}
        />
      </section>

      <MonthlyPanel invoices={invoices} currency={currency} otherCurrencies={otherCurrencies} />

      {calls ? <CallsPanel calls={calls} name={title} canLog={can(user.role, 'sales.contact')} todayTask={todayTask} /> : null}

      {sales ? <WhatTheyBuy data={sales} /> : null}

      <section className="panel flush" aria-labelledby="customer-invoices-title">
        <div className="panel-head mi-list-head">
          <div>
            <h2 id="customer-invoices-title">Invoices</h2>
            <p>{truncated ? `${invoices.length} of ${totalCount}, newest first` : `${plural(invoices.length, 'invoice')}, newest first`}</p>
          </div>
          <Link className="btn quiet small" href={statementHref}>Statement of open items</Link>
        </div>
        {truncated ? (
          <p className="alert info mi-inset" role="status">
            Showing the newest {MAX_CUSTOMER_INVOICES} invoices, plus every older invoice that is still open or was paid this year.
            The open, overdue and paid this year totals above cover all of them. Invoiced and paid count only the listed invoices.
          </p>
        ) : null}
        <div className="table-wrap cards mi-flush-table">
          <table>
            <caption className="visually-hidden">Invoices of {title}</caption>
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Due</th>
                <th scope="col" className="num">Amount</th>
                <th scope="col">Status</th>
                <th scope="col" className="mi-hide-phone">Reminders</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => {
                const status = String(invoice.status ?? '').toLowerCase();
                const late = Number(invoice.days_overdue || 0);
                const needsCall = status === 'pending' && !invoice.no_email && Number(invoice.reminder_count || 0) >= maxReminders;
                return (
                  <tr key={invoice.invoice_number}>
                    <th scope="row" data-label="Invoice">
                      <Link className="main-cell mono" href={invoiceHref(invoice.invoice_number)}>#{invoice.invoice_number}</Link>
                      <span className="sub nowrap">{invoice.invoice_day ? shortDate(invoice.invoice_day) : 'No date'}</span>
                    </th>
                    <td data-label="Due" className="nowrap">
                      {status === 'paid' ? (
                        <>
                          <span className="muted">{invoice.effective_due_date ? shortDate(invoice.effective_due_date) : '—'}</span>
                          {invoice.paid_at ? <span className="sub" title={dateTime(invoice.paid_at)}>Paid {shortDate(invoice.paid_at, 'time')}</span> : null}
                        </>
                      ) : (
                        <>
                          <span className={invoice.is_overdue ? 'is-late' : undefined}>{invoice.effective_due_date ? shortDate(invoice.effective_due_date) : '—'}</span>
                          {invoice.is_overdue ? <span className="sub is-late">{plural(late, 'day')} late</span> : null}
                          {invoice.paid_at ? <span className="sub" title={dateTime(invoice.paid_at)}>Paid {shortDate(invoice.paid_at, 'time')}</span> : null}
                        </>
                      )}
                    </td>
                    <td data-label="Amount" className="money num">{money(invoice.total, invoice.currency)}</td>
                    <td data-label="Status">
                      <span className="mi-badges">
                        <StatusBadge status={invoice.status} overdue={Boolean(invoice.is_overdue)} />
                        {status === 'sending' && invoice.sending_stuck ? <span className="badge danger">Stuck</span> : null}
                        {invoice.no_email ? <span className="badge other">No email</span> : null}
                        {invoice.accountant_handoff_at ? (
                          <span className="badge other">Handed to accountant</span>
                        ) : needsCall ? (
                          <Link className="badge danger" href="/accountant">Needs a call</Link>
                        ) : null}
                      </span>
                    </td>
                    <td data-label="Reminders" className="mi-hide-phone">
                      {invoice.no_email ? <span className="muted">None, no email</span> : <span className="nowrap">{Number(invoice.reminder_count || 0)} of {maxReminders} sent</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </Shell>
  );
}
