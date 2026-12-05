'use client';

import Link from 'next/link';
import { useEffect } from 'react';

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="login-page" id="main">
      <section className="login-card center-card">
        <div className="login-brand">
          <span className="brand-mark small" aria-hidden="true">+t</span> Plus Tensions
        </div>
        <h1>Something went wrong</h1>
        <p className="login-copy">
          This page hit an unexpected error. You can try again, or go back to the dashboard.
          {error.digest ? <span className="sub">Reference: {error.digest}</span> : null}
        </p>
        <div className="btn-row">
          <button className="btn" type="button" onClick={() => reset()}>Try again</button>
          <Link className="btn ghost" href="/">Go to dashboard</Link>
        </div>
      </section>
    </main>
  );
}
