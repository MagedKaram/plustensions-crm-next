import { NextRequest, NextResponse } from 'next/server';
import { isCrossSite } from '@/lib/origin';
import { decideAccess } from '@/lib/permissions';
import { getPublicUrl } from '@/lib/public-url';
import { SESSION_COOKIE, safeNextPath, sessionRole, verifySessionToken } from '@/lib/session';

// Edge runtime: no database here. The middleware checks the signed token (and the role inside it);
// whether a named user is still active is checked by getCurrentUser() in lib/session-server.ts, which
// every server action and mutating route handler calls through requirePermission().

const LOGIN_MAX_BODY_BYTES = 16 * 1024;

// The logo is the favicon and is shown on the sign-in page, so it must load before sign-in.
const PUBLIC = ['/login', '/api/login', '/api/logout', '/api/health', '/plustensions-logo.png'];

// Machine routes n8n calls without a session. Exact path and method only (no sub-paths): the route itself
// checks its secret header (timing-safe) and answers 401/503, so the middleware must not redirect to /login.
const SECRET_HEADER_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: 'GET', path: '/api/today/digest' }, // n8n "Today Digest": X-Digest-Secret = REMINDER_WEBHOOK_SECRET
];

function isSecretHeaderRoute(method: string, path: string): boolean {
  return SECRET_HEADER_ROUTES.some((route) => route.method === method.toUpperCase() && route.path === path);
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (isCrossSite(request.method, request.headers)) {
    return NextResponse.json({ error: 'Cross-site request blocked.' }, { status: 403 });
  }

  // The login body is tiny. Refuse a large one here, before Next buffers it for the route
  // (middlewareClientMaxBodySize is 51 MB for the upload route); the route caps the stream as well.
  if (path === '/api/login' && Number(request.headers.get('content-length') || 0) > LOGIN_MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Request is too large.' }, { status: 413 });
  }

  if (PUBLIC.some((p) => path === p || path.startsWith(p + '/'))) {
    return NextResponse.next();
  }

  if (isSecretHeaderRoute(request.method, path)) {
    return NextResponse.next();
  }

  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    if (path.startsWith('/api')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const loginUrl = new URL('/login', request.url);
    const next = safeNextPath(`${path}${request.nextUrl.search}`);
    if (next !== '/') loginUrl.searchParams.set('next', next);
    return NextResponse.redirect(loginUrl);
  }

  const isServerAction = request.method === 'POST' && request.headers.has('next-action');
  const decision = decideAccess(request.method, path, sessionRole(session), isServerAction);
  if (decision.allow) return NextResponse.next();

  // '/' itself is open to every role; the check only guards against a redirect loop.
  if (decision.respond === 'json' || path === '/') {
    return NextResponse.json({ error: 'You do not have permission to do this.' }, { status: 403 });
  }
  return NextResponse.redirect(getPublicUrl(request, '/?denied=1'));
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
