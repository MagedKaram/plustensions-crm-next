import { NextRequest, NextResponse } from 'next/server';
import { getPublicOrigin } from '@/lib/public-url';
import { isSessionConfigured } from '@/lib/session';
import { getCurrentUser, type CurrentUser } from '@/lib/session-server';
import { usersTableAvailable } from '@/lib/users';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

// Public (the Docker HEALTHCHECK and uptime monitors call it): without a valid session it only says {ok: true}.
// Config flags and hosts are shown only to a signed-in user whose session is still valid against crm_users
// (getCurrentUser: a disabled user or one signed out everywhere gets the minimal answer, and so does a
// failing user check); usersConfigured only to admins.
export async function GET(request: NextRequest) {
  const user: CurrentUser | null = await getCurrentUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  }

  // Admins also see whether named users are set up (migration 002 applied). A database error says false.
  let usersConfigured: boolean | undefined;
  if (user.role === 'admin') {
    usersConfigured = await usersTableAvailable().catch(() => false);
  }

  return NextResponse.json({
    ok: true,
    sessionConfigured: isSessionConfigured(),
    usersConfigured,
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
