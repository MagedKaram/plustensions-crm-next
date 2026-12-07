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
  isMoneyReason,
  lastContactText,
  reasonText,
  wholeEuros,
  type ContactRecord,
  type SuggestedOrder,
  type TodayTask,
} from '@/lib/today-logic';
import type { TodayStats } from '@/lib/today';
import { dayText, orderedShare, stoppedFamilyText, tryFamilyText, usualProductText } from './format';

/** The reasons of a task, one plain line each. Only money overdue is red. */
export function ReasonLines({ task, today }: { task: TodayTask; today: string }) {
  return (
    <ul className="td-reasons">
      {task.reasons.map((reason, index) => (
        <li key={`${reason.kind}-${index}`} className={isMoneyReason(reason) ? 'is-money' : undefined}>
          {reasonText(reason, today)}
        </li>
      ))}
    </ul>
  );
}

function hasSuggestion(suggested: SuggestedOrder): boolean {
  return suggested.usual.length > 0 || suggested.stopped.length > 0 || suggested.tryFamilies.length > 0;
}

/** "Suggested order": what they usually order, what they stopped buying, and what similar salons buy. */
export function SuggestedOrderDetails({ suggested, today }: { suggested: SuggestedOrder; today: string }) {
  if (!hasSuggestion(suggested)) return null;
  const count = suggested.usual.length + suggested.stopped.length + suggested.tryFamilies.length;
  return (
    <details className="td-suggest">
      <summary>Suggested order <span className="muted">({count})</span></summary>
      <div className="td-suggest-groups">
        {suggested.usual.length ? (
          <div>
            <h4>Usually orders</h4>
            <ul>
              {suggested.usual.map((p) => (
                <li key={p.productId ?? p.name}>
                  <span className="strong">{p.name}</span>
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
            <ReorderBadge status={task.status} />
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

/** Calls of the last 30 days and the orders that followed them. */
export function StatsStrip({ stats }: { stats: TodayStats }) {
  const share = orderedShare(stats.customersOrdered, stats.customersCalled);
  return (
    <section className="kpis td-stats" aria-label={`Calls in the last ${stats.days} days`}>
      <CountCard
        label={`Calls, last ${stats.days} days`}
        icon={UI.inbox}
        value={stats.calls}
        hint={
          stats.customersCalled
            ? `${plural(stats.customersCalled, 'salon')} called${stats.snoozes ? `, ${plural(stats.snoozes, 'snooze')} not counted` : ''}`
            : stats.snoozes
              ? 'Only snoozes so far'
              : 'No calls logged yet'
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
        hint={`Invoices dated up to ${stats.withinDays} days after a call, excl. VAT`}
      />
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
