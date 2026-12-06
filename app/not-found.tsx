import type { Metadata } from 'next';
import Link from 'next/link';
import { EntryCard } from './components/admin/EntryCard';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <EntryCard center>
      <h1>Page not found</h1>
      <p className="login-copy">There is no page at this address. It may have been moved, or the link has a typo.</p>
      <div className="btn-row">
        <Link className="btn" href="/">Go to the start page</Link>
      </div>
    </EntryCard>
  );
}
