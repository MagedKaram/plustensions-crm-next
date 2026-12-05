'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';

/** Same breakpoint as the mobile card tables in app/globals.css. */
const CARDS_QUERY = '(max-width: 639.98px)';

/**
 * Column-header sort link. Under 640px the card layout hides <thead> visually, so the link is taken
 * out of the Tab order there (keyboard focus must never land on an invisible control); sorting on
 * mobile goes through the Sort select of the filter form. Screen readers still find the link.
 */
export function SortLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(CARDS_QUERY);
    const sync = () => setHidden(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return (
    <Link href={href} aria-label={label} tabIndex={hidden ? -1 : undefined}>
      {children}
    </Link>
  );
}
