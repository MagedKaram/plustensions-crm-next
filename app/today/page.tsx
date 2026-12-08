import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../components/Shell';
import { NoSalesData } from '../components/sales/SalesParts';
import { TodayList, type TodayListItem } from '../components/today/CallButtons';
import { StatsStrip, TaskCard, WorkedPanel } from '../components/today/TodayParts';
import { flagParam, messageLinks, todayHref } from '../components/today/format';
import { publicErrorMessage } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { rememberTodayCount, todayCountGeneration } from '@/lib/nav-counts';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { getTodayTasks, type TodayData } from '@/lib/today';
import { CONTACTS_MISSING_TEXT, parseStatsDays, TODAY_RULES, todayEmptyText, todaySummary } from '@/lib/today-logic';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Today' };

type SearchParams = Promise<{ all?: string | string[]; hidden?: string | string[]; stats?: string | string[] }>;

const TITLE = 'Today';

export default async function TodayPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const showAll = flagParam(params.all);
  const showHidden = flagParam(params.hidden);
  const statsDays = parseStatsDays(params.stats);
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'sales.view')) {
    return (
      <Shell title={TITLE}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
          <div className="msg">Your role cannot view the list of salons to call.</div>
        </div>
      </Shell>
    );
  }

  const today = todayIso();
  let data: TodayData | null = null;
  let error: string | null = null;
  try {
    const generation = todayCountGeneration();
    data = await getTodayTasks(today, { includeHidden: showHidden, statsDays });
    if (data.salesAvailable) rememberTodayCount(today, data.tasks.length, generation);
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /today');
  }

  if (error || !data) {
    return (
      <Shell title={TITLE}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>The list could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      </Shell>
    );
  }

  if (!data.salesAvailable) {
    return (
      <Shell title={TITLE} subtitle="Which salons to call today, and why.">
        <NoSalesData />
      </Shell>
    );
  }

  const canLog = can(user.role, 'sales.contact');
  const disabledText = data.contactsAvailable ? null : CONTACTS_MISSING_TEXT;
  const total = data.tasks.length;
  const shown = showAll ? data.tasks : data.tasks.slice(0, TODAY_RULES.listLimit);
  const items: TodayListItem[] = shown.map((task) => ({
    key: task.key,
    name: task.name,
    card: <TaskCard task={task} today={today} />,
    message: messageLinks(task),
  }));
  // Every link keeps the page's other switches (top 20 / all, off the list, a 90-day stats window).
  const keptStats = statsDays === TODAY_RULES.statsDays ? null : statsDays;
  const href = (over: { all?: boolean; hidden?: boolean } = {}) =>
    todayHref({ all: over.all ?? showAll, hidden: over.hidden ?? showHidden, stats: keptStats });

  return (
    <Shell title={TITLE} subtitle={todaySummary(total, data.totalScore)}>
      {data.stats ? <StatsStrip stats={data.stats} /> : null}
      {data.stats ? (
        <WorkedPanel
          stats={data.stats}
          open={params.stats !== undefined}
          hrefFor={(days) => `${todayHref({ all: showAll, hidden: showHidden, stats: days })}#today-worked-title`}
        />
      ) : null}

      {!data.contactsAvailable ? (
        <p className="alert info" role="status">
          {CONTACTS_MISSING_TEXT}. The list works, but calls cannot be logged and it will not remember who was called.
        </p>
      ) : null}

      <section className="panel td-panel" aria-labelledby="today-list-title">
        <div className="panel-head">
          <div>
            <h2 id="today-list-title">Salons to call</h2>
            <p>
              Most money at risk first: orders we expect but have not had yet (late reorders, products running low, a
              new salon&apos;s second order), plus a share of any overdue money. Log what happened and the salon leaves
              the list for a while.
            </p>
          </div>
          <div className="btn-row">
            {total > TODAY_RULES.listLimit ? (
              showAll ? (
                <Link className="btn quiet small" href={href({ all: false })}>Show the top {TODAY_RULES.listLimit}</Link>
              ) : (
                <Link className="btn quiet small" href={href({ all: true })}>Show all {total}</Link>
              )
            ) : null}
            {data.hiddenCount ? (
              showHidden ? (
                <Link className="btn quiet small" href={href({ hidden: false })}>Hide off the list</Link>
              ) : (
                <Link className="btn quiet small" href={`${href({ hidden: true })}#today-hidden-title`}>
                  Off the list for now ({data.hiddenCount})
                </Link>
              )
            ) : null}
          </div>
        </div>

        <TodayList
          items={items}
          today={today}
          canLog={canLog}
          disabledText={disabledText}
          label={`Salons to call, ${shown.length} of ${total}`}
          emptyText={todayEmptyText(data.hiddenCount)}
          hiddenHref={data.hiddenCount && !showHidden ? `${href({ hidden: true })}#today-hidden-title` : null}
        />

        {total > shown.length ? (
          <p className="result-meta td-more">
            Showing the top {shown.length} of {total}. <Link href={href({ all: true })}>Show all {total}</Link>
          </p>
        ) : null}
      </section>

      {showHidden ? (
        <section className="panel td-panel" aria-labelledby="today-hidden-title">
          <div className="panel-head">
            <div>
              <h2 id="today-hidden-title">Off the list for now</h2>
              <p>A logged call keeps a salon off the list until the day shown. An order clears it.</p>
            </div>
          </div>
          {data.hidden.length ? (
            <ol className="td-tasks" aria-label="Salons off the list for now">
              {data.hidden.map((task) => (
                <li key={task.key} className="td-item is-hidden">
                  <article className="td-task" aria-label={task.name}>
                    <TaskCard task={task} today={today} />
                  </article>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">Nobody is off the list.</p>
          )}
        </section>
      ) : null}
    </Shell>
  );
}
