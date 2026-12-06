import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getNavCounts } from '@/lib/nav-counts';
import { ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { ChartTooltip } from './charts/ChartTooltip';
import { BottomBar, SectionTabs } from './PageNav';
import { Sidebar } from './Sidebar';

export type TrailStep = { href: string; label: string };

type Props = {
  title: string;
  subtitle?: React.ReactNode;
  /** Old single crumb label. Kept for callers; shown only together with `trail`. */
  crumb?: string;
  /** Links above the title on detail pages, e.g. [{ href: '/', label: 'Invoices' }]. The page title ends it. */
  trail?: TrailStep[];
  actions?: React.ReactNode;
  /**
   * Print the page title (h1 + subtitle) at the top of a printout. Default true, so reports and lists keep
   * a heading on paper. Pass false on pages that render their own print heading (e.g. a `.print-only`
   * letterhead), so the title does not print twice.
   */
  printTitle?: boolean;
  children: React.ReactNode;
};

export async function Shell({ title, subtitle, crumb, trail, actions, printTitle = true, children }: Props) {
  // The middleware already requires a signed session; this also catches a named user who was disabled
  // or signed out everywhere since the cookie was issued.
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const counts = await getNavCounts(user.role);

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <Sidebar
        counts={counts}
        user={{
          username: user.username,
          displayName: user.displayName || user.username,
          role: user.role,
          roleLabel: ROLE_LABELS[user.role],
          builtIn: user.source === 'env',
        }}
      />
      <div className="main">
        <header className={printTitle ? 'topbar' : 'topbar no-print'}>
          <div className="topbar-text">
            {trail?.length ? (
              <nav className="crumbs" aria-label="Breadcrumb">
                {trail.map((step) => (
                  <span key={step.href} style={{ display: 'contents' }}>
                    <Link href={step.href}>{step.label}</Link>
                    <span className="sep" aria-hidden="true">/</span>
                  </span>
                ))}
                <b aria-current="page">{crumb || title}</b>
              </nav>
            ) : null}
            <h1 className="page-title">{title}</h1>
            {subtitle ? <p className="page-sub">{subtitle}</p> : null}
          </div>
          {actions ? <div className="topbar-actions no-print">{actions}</div> : null}
        </header>
        <SectionTabs role={user.role} />
        <main id="main" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>
      <BottomBar role={user.role} counts={counts} />
      <ChartTooltip />
    </div>
  );
}
