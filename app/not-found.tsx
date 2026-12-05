import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="login-page" id="main">
      <section className="login-card center-card">
        <div className="login-brand">
          <span className="brand-mark small" aria-hidden="true">+t</span> Plus Tensions
        </div>
        <h1>Page not found</h1>
        <p className="login-copy">The page you are looking for does not exist or was moved.</p>
        <Link className="btn" href="/">Go to dashboard</Link>
      </section>
    </main>
  );
}
