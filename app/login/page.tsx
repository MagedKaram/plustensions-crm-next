import { safeNextPath } from '@/lib/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ next?: string }>;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  return (
    <main className="login-page" id="main">
      <section className="login-card">
        <div className="login-brand"><span className="brand-mark small" aria-hidden="true">+t</span> Plus Tensions</div>
        <h1>Sign in</h1>
        <p className="login-copy">Manage customer invoices, supplier tax records, and reminder actions.</p>
        <LoginForm nextPath={safeNextPath(params.next)} />
      </section>
    </main>
  );
}
