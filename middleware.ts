import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, safeNextPath, verifySessionToken } from '@/lib/session';

const PUBLIC = ['/login', '/api/login', '/api/logout', '/api/health'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function firstHeaderValue(value: string | null) {
  return value?.split(',')[0]?.trim().toLowerCase() || '';
}

/** Hosts this CRM is reached on: the configured public URL, the forwarded host from the proxy, and Host. */
function allowedHosts(request: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const configured = process.env.CRM_PUBLIC_URL?.trim();
  if (configured) {
    try {
      hosts.add(new URL(configured).host.toLowerCase());
    } catch {
      // Ignore a malformed CRM_PUBLIC_URL; the headers below still apply.
    }
  }
  const forwarded = firstHeaderValue(request.headers.get('x-forwarded-host'));
  if (forwarded) hosts.add(forwarded);
  const host = (request.headers.get('host') || '').trim().toLowerCase();
  if (host) hosts.add(host);
  return hosts;
}

/**
 * Cross-site request check for every request that can change data (anything but GET/HEAD/OPTIONS),
 * including the login and logout endpoints. Browsers send Origin on such requests; it must name this
 * site. Without Origin, Sec-Fetch-Site must not say "cross-site". A request with neither header does
 * not come from a browser, so it cannot be a CSRF attempt (it still needs a valid session below).
 */
function isCrossSite(request: NextRequest): boolean {
  if (SAFE_METHODS.has(request.method)) return false;
  const origin = request.headers.get('origin');
  if (origin !== null) {
    if (origin === 'null') return true;
    try {
      return !allowedHosts(request).has(new URL(origin).host.toLowerCase());
    } catch {
      return true;
    }
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  return fetchSite === 'cross-site';
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (isCrossSite(request)) {
    return NextResponse.json({ error: 'Cross-site request blocked.' }, { status: 403 });
  }

  if (PUBLIC.some((p) => path === p || path.startsWith(p + '/'))) {
    return NextResponse.next();
  }

  if (await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.next();
  }

  if (path.startsWith('/api')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const loginUrl = new URL('/login', request.url);
  const next = safeNextPath(`${path}${request.nextUrl.search}`);
  if (next !== '/') loginUrl.searchParams.set('next', next);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
