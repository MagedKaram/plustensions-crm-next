import { redirect } from 'next/navigation';
import { ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { Sidebar } from './Sidebar';

type Props = {
  title: string;
  subtitle?: string;
  crumb?: string;
  actions?: React.ReactNode;
  /**
   * Print the page title (h1 + subtitle) at the top of a printout. Default true, so reports and lists keep
   * a heading on paper. Pass false on pages that render their own print heading (e.g. a `.print-only`
   * letterhead), so the title does not print twice.
   */
  printTitle?: boolean;
  children: React.ReactNode;
};

export async function Shell({ title, subtitle, crumb, actions, printTitle = true, children }: Props) {
  // The middleware already requires a signed session; this also catches a named user who was disabled
  // or signed out everywhere since the cookie was issued.
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <Sidebar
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
            <div className="crumbs">Plus Tensions <span aria-hidden="true">/</span> <b>{crumb || title}</b></div>
            <h1 className="page-title">{title}</h1>
            {subtitle ? <p className="page-sub">{subtitle}</p> : null}
          </div>
          {actions ? <div className="topbar-actions no-print">{actions}</div> : null}
        </header>
        <main id="main" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
