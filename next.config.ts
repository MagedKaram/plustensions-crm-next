import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

// Content-Security-Policy. Everything the browser loads comes from this site, except Google Fonts
// (stylesheet from fonts.googleapis.com, font files from fonts.gstatic.com, see app/layout.tsx).
// - script-src needs 'unsafe-inline' for the Next.js inline bootstrap scripts; 'unsafe-eval' only in dev (React refresh).
// - img-src allows data:/blob: (jsPDF logo is turned into a data: URL) and https: for remote images.
// - connect-src is same-origin only: the browser only calls /api/*; n8n and Drive are called from the server.
//   In dev the HMR websocket also needs ws:.
// - Links to Drive / Mollie open in a new tab (navigation, not covered by CSP). jsPDF downloads through a
//   blob: link (navigation as well) and uses no workers.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  // Browsers ignore this header on plain HTTP, so it is safe for CRM_COOKIE_SECURE=false setups.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  experimental: {
    // With a middleware present, Next.js buffers request bodies and cuts them off at 10 MB by default.
    // The tax upload accepts up to TAX_UPLOAD_MAX_MB (max 50), so allow the largest possible upload plus form overhead.
    middlewareClientMaxBodySize: '51mb',
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
