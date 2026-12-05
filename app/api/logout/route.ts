import { NextRequest, NextResponse } from 'next/server';
import { getPublicUrl } from '@/lib/public-url';
import { SESSION_COOKIE, cookieOptions } from '@/lib/session';

// Logout is POST only, so a background <Link> prefetch (always GET) can never trigger it.
// The cookie is signed and expires on its own after 12 hours. To end every session at once,
// change CRM_SESSION_VERSION and redeploy.
export async function POST(request: NextRequest) {
  // The public URL, not request.url: behind the proxy request.url can name the container's own host,
  // and the CSP (form-action 'self') would block a form redirect to another origin.
  const response = NextResponse.redirect(getPublicUrl(request, '/login'), 303);
  response.cookies.set(SESSION_COOKIE, '', cookieOptions(0));
  return response;
}
