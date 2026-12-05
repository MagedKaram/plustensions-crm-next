// Cross-site request check used by the middleware (Edge-safe: no Node APIs, no Next imports).

export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

type HeaderSource = { get(name: string): string | null };

function firstHeaderValue(value: string | null) {
  return value?.split(',')[0]?.trim().toLowerCase() || '';
}

/** Hosts this CRM is reached on: the configured public URL, the forwarded host from the proxy, and Host. */
export function allowedHosts(headers: HeaderSource, publicUrl: string | undefined = process.env.CRM_PUBLIC_URL): Set<string> {
  const hosts = new Set<string>();
  const configured = publicUrl?.trim();
  if (configured) {
    try {
      hosts.add(new URL(configured).host.toLowerCase());
    } catch {
      // Ignore a malformed CRM_PUBLIC_URL; the headers below still apply.
    }
  }
  const forwarded = firstHeaderValue(headers.get('x-forwarded-host'));
  if (forwarded) hosts.add(forwarded);
  const host = (headers.get('host') || '').trim().toLowerCase();
  if (host) hosts.add(host);
  return hosts;
}

/**
 * Cross-site request check for every request that can change data (anything but GET/HEAD/OPTIONS),
 * including the login and logout endpoints. Browsers send Origin on such requests; it must name this
 * site. Without Origin, Sec-Fetch-Site must not say "cross-site". A request with neither header does
 * not come from a browser, so it cannot be a CSRF attempt (it still needs a valid session).
 */
export function isCrossSite(
  method: string,
  headers: HeaderSource,
  publicUrl: string | undefined = process.env.CRM_PUBLIC_URL,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  const origin = headers.get('origin');
  if (origin !== null) {
    if (origin === 'null') return true;
    try {
      return !allowedHosts(headers, publicUrl).has(new URL(origin).host.toLowerCase());
    } catch {
      return true;
    }
  }
  return headers.get('sec-fetch-site') === 'cross-site';
}
