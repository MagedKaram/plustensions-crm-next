import { NextRequest, NextResponse } from 'next/server';
import { getPublicOrigin } from '@/lib/public-url';
import { SESSION_COOKIE, isSessionConfigured, verifySessionToken } from '@/lib/session';

const NO_STORE = { 'Cache-Control': 'no-store' };

// Public (the Docker HEALTHCHECK and uptime monitors call it): without a valid session it only says {ok: true}.
// Config flags and hosts are shown only to a signed-in browser.
export async function GET(request: NextRequest) {
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  }

  return NextResponse.json({
    ok: true,
    sessionConfigured: isSessionConfigured(),
    publicOrigin: getPublicOrigin(request),
    host: request.headers.get('host'),
    forwardedHost: request.headers.get('x-forwarded-host'),
    forwardedProto: request.headers.get('x-forwarded-proto'),
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL),
    hasCrmPassword: Boolean(process.env.CRM_PASSWORD),
    hasCrmAuthToken: Boolean(process.env.CRM_AUTH_TOKEN || process.env.CRM_TOKEN),
    hasN8nBaseUrl: Boolean(process.env.N8N_BASE_URL),
    hasReminderSecret: Boolean(process.env.REMINDER_WEBHOOK_SECRET),
    hasCustomerDeleteWebhook: Boolean(
      process.env.N8N_CUSTOMER_DELETE_WEBHOOK_URL || process.env.N8N_DELETE_INVOICE_WEBHOOK_URL || process.env.N8N_BASE_URL,
    ),
    hasAccountingDeleteWebhook: Boolean(process.env.N8N_ACCOUNTING_DELETE_WEBHOOK_URL || process.env.N8N_BASE_URL),
    hasN8nWebhookToken: Boolean(process.env.N8N_WEBHOOK_TOKEN || process.env.REMINDER_WEBHOOK_SECRET),
  }, { headers: NO_STORE });
}
