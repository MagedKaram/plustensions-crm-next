import logo from '@/public/plustensions-logo.png';

/**
 * Logo + name for the pages outside the app shell (sign in, error, not found).
 *
 * The logo is a static import, so it is served from /_next/static/media. That path is outside the
 * middleware matcher, so the image also loads for a visitor who is not signed in (a plain
 * /plustensions-logo.png request would be redirected to /login before sign-in).
 */
export function EntryBrand() {
  return (
    <div className="login-brand">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logo.src} alt="" width={34} height={34} />
      <span>Plus Tensions</span>
    </div>
  );
}

/** Centered card on the canvas, used by the sign-in, error and not-found pages. */
export function EntryCard({ center = false, children }: { center?: boolean; children: React.ReactNode }) {
  return (
    <main className="login-page pt-entry" id="main">
      <section className={center ? 'login-card center-card' : 'login-card'}>
        <EntryBrand />
        {children}
      </section>
    </main>
  );
}
