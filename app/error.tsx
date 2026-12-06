'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { EntryCard } from './components/admin/EntryCard';

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <EntryCard center>
      <h1>Something went wrong</h1>
      <p className="login-copy">
        This page could not be shown because of an unexpected error. Try again, or go back to the start page.
        {error.digest ? <span className="sub">Reference for support: <span className="mono">{error.digest}</span></span> : null}
      </p>
      <div className="btn-row">
        <button className="btn" type="button" onClick={() => reset()}>Try again</button>
        <Link className="btn ghost" href="/">Go to the start page</Link>
      </div>
    </EntryCard>
  );
}
