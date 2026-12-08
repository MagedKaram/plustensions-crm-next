import { NextRequest, NextResponse } from 'next/server';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { getTodayTasks } from '@/lib/today';
import {
  buildDigest,
  DIGEST_NOT_CONFIGURED_TEXT,
  DIGEST_SECRET_HEADER,
  DIGEST_UNAUTHORIZED_TEXT,
  digestOrigin,
  digestSecret,
  digestSecretMatches,
} from '@/lib/today-digest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

// The morning digest for the n8n "Today Digest" flow (Telegram). No session: the middleware lets exactly
// GET /api/today/digest through, and this route is the only check: the X-Digest-Secret header must equal
// REMINDER_WEBHOOK_SECRET (timing-safe). 503 while the secret is not configured, 401 for a missing or wrong
// header. Read only: it never logs a call or changes data. See lib/today-digest.ts.
export async function GET(request: NextRequest) {
  const secret = digestSecret();
  if (!secret) {
    return NextResponse.json({ error: DIGEST_NOT_CONFIGURED_TEXT }, { status: 503, headers: NO_STORE });
  }
  if (!digestSecretMatches(request.headers.get(DIGEST_SECRET_HEADER), secret)) {
    return NextResponse.json({ error: DIGEST_UNAUTHORIZED_TEXT }, { status: 401, headers: NO_STORE });
  }

  const today = todayIso();
  try {
    // The badge's light path: no stats, no suggested orders (the digest shows reasons only).
    const data = await getTodayTasks(today, { withStats: false, withSuggestions: false });
    return NextResponse.json(buildDigest(data, digestOrigin()), { headers: NO_STORE });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not load the Today list', 'GET /api/today/digest') },
      { status: publicErrorStatus(error), headers: NO_STORE },
    );
  }
}
