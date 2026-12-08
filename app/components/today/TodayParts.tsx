// Server components of the Today list (/today), the "Call these salons" panel on /sales and the "Calls"
// section of a customer page. The buttons are client components (CallButtons.tsx).

import Link from 'next/link';
import { UI } from '../NavIcon';
import { CountCard, PhoneLink, plural } from '../money-in/MoneyIn';
import { ReorderBadge, gapText, salesMoney } from '../sales/SalesParts';
import { shortDateTime } from '@/lib/format';
import {
  CONTACT_OUTCOME_LABELS,
  daysAgoText,
  hasOrderHabit,
  lastContactText,
  REASON_LABELS,
  reasonLines,
  TODAY_RULES,
  wholeEuros,
  type ContactRecord,
  type StatsDays,
  type SuggestedOrder,
  type TodayTask,
  type WorkedRow,
} from '@/lib/today-logic';
import type { TodayStats } from '@/lib/today';
import {
  dayText,
  isNewSalon,
  orderedShare,
  stoppedFamilyText,
  tryFamilyText,
  usualProductText,
  workedPercent,
  workedRowLabel,
  workedSummaryText,
  type WorkedDimension,
} from './format';

/** The reasons of a task, one plain line each (extra running-low products share one line). Only money overdue is red. */
export function ReasonLines({ task, today }: { task: TodayTask; today: string }) {
  return (
    <ul className="td-reasons">
      {reasonLines(task.reasons, today).map((line, index) => (
        <li key={`${line.kind}-${index}`} className={line.money ? 'is-money' : undefined}>
          {line.text}
        </li>
      ))}
    </ul>
  );
}

function hasSuggestion(suggested: SuggestedOrder): boolean {
  return suggested.usual.length > 0 || suggested.stopped.length > 0 || suggested.tryFamilies.length > 0;
}

/** "Suggested order": what they usually order, what they stopped buying, and what similar salons buy. */
export function SuggestedOrderDetails({ suggested, today, open = false }: { suggested: SuggestedOrder; today: string; open?: boolean }) {
  if (!hasSuggestion(suggested)) return null;
  const count = suggested.usual.length + suggested.stopped.length + suggested.tryFamilies.length;
  const low = suggested.usual.filter((p) => p.runningLow).length;
  return (
    <details className="td-suggest" open={open}>
      <summary>
        Suggested order <span className="muted">({count})</span>
        {low ? <span className="td-summary-low">{low} running low</span> : null}
      </summary>
      <div className="td-suggest-groups">
        {suggested.usual.length ? (
          <div>
            <h4>Usually orders</h4>
            <ul>
              {suggested.usual.map((p) => (
                <li key={p.productId ?? p.name} className={p.runningLow ? 'is-low' : undefined}>
                  <span className="td-product">
                    <span className="strong">{p.name}</span>
                    {p.runningLow ? <span className="badge warn plain td-low">Running low</span> : null}
                  </span>
                  {p.needsReview ? <span className="sub td-unchecked">Name not checked yet</span> : null}
                  <span className="sub">{usualProductText(p, today)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {suggested.stopped.length ? (
          <div>
            <h4>Stopped</h4>
            <ul>
              {suggested.stopped.map((f) => (
                <li key={f.family}>
                  <span className="strong">{f.family}</span>
                  <span className="sub">{stoppedFamilyText(f, today)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {suggested.tryFamilies.length ? (
          <div>
            <h4>Try</h4>
            <ul>
              {suggested.tryFamilies.map((f) => (
                <li key={f.family}>
                  <span className="strong">{f.family}</span>
                  <span className="sub">{tryFamilyText(f)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}

/** 'Every 6 weeks' only when the customer has a habit; else how few orders there are (no made-up habit). */
function habitText(task: Pick<TodayTask, 'orders' | 'usualGapDays'>): string {
  if (hasOrderHabit(task.orders)) return `Usually orders ${gapText(task.usualGapDays).replace(/^Every/, 'every')}`;
  return task.orders <= 1 ? 'Only one order so far' : `Only ${task.orders} orders so far`;
}

/** "New salon" for a salon after its first order (its reorder status says little yet), else the reorder status. */
export function TaskBadge({ task }: { task: Pick<TodayTask, 'reasons' | 'status'> }) {
  if (isNewSalon(task)) return <span className="badge info td-new">{REASON_LABELS.new_salon}</span>;
  return <ReorderBadge status={task.status} />;
}

/** The body of one task card (the buttons are added by TodayList). */
export function TaskCard({ task, today }: { task: TodayTask; today: string }) {
  const last = task.lastContact;
  return (
    <>
      <div className="td-task-head">
        <div className="td-who">
          <h3 className="td-name">{task.href ? <Link href={task.href}>{task.name}</Link> : task.name}</h3>
          <span className="td-meta">
            {task.code ? <span className="mono">{task.code}</span> : null}
            {task.phone ? <PhoneLink phone={task.phone} className="td-phone" /> : <span className="muted">No phone</span>}
            <TaskBadge task={task} />
          </span>
        </div>
        <div className="td-risk">
          <span className="money">{wholeEuros(task.score)}</span>
          <span className="sub">at risk</span>
        </div>
      </div>
      <ReasonLines task={task} today={today} />
      <p className="td-facts">
        Last order {dayText(task.lastOrder, today)}, {daysAgoText(task.lastOrder, today)}. {habitText(task)}.
      </p>
      {last ? (
        <p className="td-last">
          {lastContactText(last, today)}
          {last.by ? `, by ${last.by}` : ''}
          {last.note ? <span className="td-note-text">“{last.note}”</span> : null}
        </p>
      ) : null}
      {task.hidden && task.hideUntil ? <p className="td-back">Back on the list on {dayText(task.hideUntil, today)}</p> : null}
      <SuggestedOrderDetails suggested={task.suggested} today={today} />
    </>
  );
}

/** Calls and messages of the last 30 (or 90) days and the orders that followed them. */
export function StatsStrip({ stats }: { stats: TodayStats }) {
  const share = orderedShare(stats.customersOrdered, stats.customersCalled);
  return (
    <section className="kpis td-stats" aria-label={`Calls and messages in the last ${stats.days} days`}>
      <CountCard
        label={`Calls and messages, last ${stats.days} days`}
        icon={UI.inbox}
        value={stats.calls}
        hint={
          stats.customersCalled
            ? `${plural(stats.customersCalled, 'salon')} called${stats.snoozes ? `, ${plural(stats.snoozes, 'snooze')} not counted` : ''}`
            : stats.snoozes
              ? 'Only snoozes so far'
              : `None in the last ${stats.days} days`
        }
      />
      <CountCard
        label={`Ordered within ${stats.withinDays} days`}
        icon={UI.check}
        tone={stats.customersOrdered ? 'success' : undefined}
        value={stats.customersOrdered}
        hint={stats.customersCalled ? `${share} of the salons called` : 'After a logged call'}
      />
      <CountCard
        label="Revenue after a call"
        icon={UI.trend}
        value={salesMoney(stats.revenue)}
        hint={`Orders dated up to ${stats.withinDays} days after a call, excl. VAT, returns left out`}
      />
    </section>
  );
}

/** One small table of "What worked": calls per outcome / reason / person and how many were followed by an order. */
function WorkedTable({
  title,
  dimension,
  rows,
  withinDays,
}: {
  title: string;
  dimension: WorkedDimension;
  rows: readonly WorkedRow[];
  withinDays: number;
}) {
  return (
    <div className="td-worked-table">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{dimension === 'outcome' ? 'Outcome' : dimension === 'reason' ? 'Reason' : 'Person'}</th>
            <th scope="col" className="num">Calls</th>
            <th scope="col" className="num">Order within {withinDays} days</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const percent = workedPercent(row.ordered, row.calls);
            return (
              <tr key={row.key || '(unknown)'}>
                <th scope="row">{workedRowLabel(dimension, row.key)}</th>
                <td className="num">{row.calls}</td>
                <td className="num td-worked-ordered">
                  <span>
                    {row.ordered} <span className="muted">({percent}%)</span>
                  </span>
                  <span className="td-bar" aria-hidden="true">
                    <span style={{ width: `${percent}%` }} />
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * "What worked, last 30 days": calls by outcome, by reason (of the call's saved snapshot) and by person (only
 * when more than one person logged calls), with a 30 / 90 day switch (?stats=90, also used by the strip).
 * A disclosure under the strip, so the salons to call stay near the top; `open` when the page was asked for a
 * stats window (the switch was used).
 */
export function WorkedPanel({
  stats,
  hrefFor,
  open = false,
}: {
  stats: TodayStats;
  hrefFor: (days: StatsDays) => string;
  open?: boolean;
}) {
  const { worked } = stats;
  const hasCalls = worked.byOutcome.length > 0;
  return (
    <details className="panel td-panel td-worked" open={open}>
      <summary>
        <span className="td-worked-title" id="today-worked-title">What worked, last {stats.days} days</span>
        <span className="sub">{workedSummaryText(worked, stats.days)}</span>
      </summary>
      <div className="td-worked-bar">
        <p className="sub">
          Calls and messages, and how many were followed by an order (not a return) within {stats.withinDays} days.
          Snoozes are not counted. The share at the top leaves out calls logged as {CONTACT_OUTCOME_LABELS.ordered}: they
          took the order on the call.
        </p>
        <nav className="tabs" aria-label="Period of the call stats">
          {TODAY_RULES.statsDaysOptions.map((days) => (
            <Link key={days} className="tab" href={hrefFor(days)} aria-current={days === stats.days ? 'page' : undefined}>
              {days} days
            </Link>
          ))}
        </nav>
      </div>
      {hasCalls ? (
        <>
          <div className="td-worked-grid">
            <WorkedTable title="By outcome" dimension="outcome" rows={worked.byOutcome} withinDays={stats.withinDays} />
            <WorkedTable title="By reason" dimension="reason" rows={worked.byReason} withinDays={stats.withinDays} />
            {worked.byPerson.length > 1 ? (
              <WorkedTable title="By person" dimension="person" rows={worked.byPerson} withinDays={stats.withinDays} />
            ) : null}
          </div>
          <p className="sub td-worked-note">
            A call can have more than one reason, so the reasons can add up to more than the calls. Calls of the last{' '}
            {stats.withinDays} days may still be followed by an order.
          </p>
        </>
      ) : (
        <p className="muted">No calls or messages logged in the last {stats.days} days.</p>
      )}
    </details>
  );
}

/**
 * The Today help on a customer page, when the salon is on today's list: the amount at risk, the same reason
 * lines and the suggested order as its Today card (the message buttons come with the call buttons). A salon
 * that is only off the list for now gets one line saying until when.
 */
export function TodayTaskHelp({ task, hidden, today }: { task: TodayTask; hidden: boolean; today: string }) {
  if (hidden) {
    const last = task.lastContact;
    return (
      <p className="td-help-off">
        Off <Link href="/today">today&apos;s list</Link>
        {task.hideUntil ? ` until ${dayText(task.hideUntil, today)}` : ' for now'}
        {last ? ` (${lastContactText(last, today)})` : ''}.
      </p>
    );
  }
  return (
    <section className="td-help" aria-labelledby="customer-today-title">
      <div className="td-help-head">
        <h3 id="customer-today-title">
          On <Link href="/today">today&apos;s list</Link>
        </h3>
        <TaskBadge task={task} />
        <span className="td-help-risk">
          <span className="money">{wholeEuros(task.score)}</span> <span className="sub">at risk</span>
        </span>
      </div>
      <ReasonLines task={task} today={today} />
      <SuggestedOrderDetails suggested={task.suggested} today={today} />
    </section>
  );
}

/**
 * The call log of one customer (customer page), newest first. `customerLabel` names the sales customer of
 * each call when the page covers more than one.
 */
export function CallLog({
  contacts,
  today,
  customerLabel,
}: {
  contacts: ContactRecord[];
  today: string;
  customerLabel?: (contact: ContactRecord) => string | null;
}) {
  if (!contacts.length) return <p className="muted td-inset">No calls logged yet.</p>;
  return (
    <ul className="td-log">
      {contacts.map((c) => (
        <li key={c.id}>
          <span className="td-log-main">
            <span className="badge plain td-outcome">{CONTACT_OUTCOME_LABELS[c.outcome]}</span>
            {customerLabel?.(c) ? <span className="sub">{customerLabel(c)}</span> : null}
            {c.outcome === 'snoozed' ? <span className="sub">Until {dayText(c.hideUntil, today)}</span> : null}
            {c.note ? <span className="td-note-text">“{c.note}”</span> : null}
          </span>
          <span className="td-log-side">
            <span>{shortDateTime(c.createdAt, new Date(`${today}T12:00:00Z`))}</span>
            <span className="sub">{c.createdBy ? `by ${c.createdBy}` : 'by someone'}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
