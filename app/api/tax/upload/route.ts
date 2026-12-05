import { randomUUID } from 'crypto';

import {
  NextRequest,
  NextResponse,
} from 'next/server';

import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';
import { requirePermission } from '@/lib/session-server';
import {
  UPLOAD_MAX_FILES,
  UPLOAD_TYPES_LABEL,
  declaredUploadKind,
  sniffUploadKind,
  uploadMaxMb,
  uploadTimeoutMs,
} from '@/lib/tax-upload';

export const runtime = 'nodejs';

// Room for the multipart boundaries and the small text fields next to the file.
const FORM_OVERHEAD_BYTES = 1024 * 1024;

function logOutcome(
  processingId: string,
  outcome: string,
  detail = '',
) {
  console.info(
    `[tax-upload] processing_id=${processingId} outcome=${outcome}${detail ? ` ${detail}` : ''}`,
  );
}

export async function POST(
  request: NextRequest,
) {
  // Sent to n8n and returned to the browser on every answer, so the operator can quote it.
  const processingId =
    randomUUID();

  const fail = (
    error: string,
    status: number,
    outcome: string,
  ) => {
    logOutcome(
      processingId,
      outcome,
      `status=${status}`,
    );

    return NextResponse.json(
      {
        error,
        processing_id:
          processingId,
      },
      {
        status,
      },
    );
  };

  // The middleware already checks the role in the token; this also refuses disabled users.
  try {
    await requirePermission('accounting.upload');
  } catch (error) {
    const status = publicErrorStatus(error);
    return fail(
      publicErrorMessage(error, 'You do not have permission to upload invoices', 'tax-upload auth'),
      status === 500 ? 403 : status,
      'forbidden',
    );
  }

  const webhook =
    process.env
      .N8N_UPLOAD_WEBHOOK_URL;

  if (!webhook) {
    return fail(
      'Upload is not configured: set N8N_UPLOAD_WEBHOOK_URL.',
      500,
      'not_configured',
    );
  }

  const maxMb =
    uploadMaxMb();

  const maxBytes =
    maxMb * 1024 * 1024;

  const tooLarge =
    `The file is larger than ${maxMb} MB. Upload a smaller scan or compress the PDF.`;

  // Refuse an oversized body before reading it.
  const declaredLength =
    Number(
      request.headers.get(
        'content-length',
      ) || 0,
    );

  if (
    declaredLength >
    maxBytes * UPLOAD_MAX_FILES +
      FORM_OVERHEAD_BYTES
  ) {
    return fail(
      tooLarge,
      413,
      'too_large',
    );
  }

  let incoming:
    FormData;

  try {
    incoming =
      await request.formData();
  } catch {
    return fail(
      'Invalid upload.',
      400,
      'invalid_form',
    );
  }

  const fileCount =
    [...incoming.values()].filter(
      (v) =>
        v instanceof File,
    ).length;

  if (
    fileCount >
    UPLOAD_MAX_FILES
  ) {
    return fail(
      'Upload one invoice at a time.',
      400,
      'too_many_files',
    );
  }

  const file =
    incoming.get(
      'invoice',
    );

  if (
    !(file instanceof File) ||
    !file.name
  ) {
    return fail(
      'Choose a PDF or image first.',
      400,
      'no_file',
    );
  }

  if (
    file.size >
    maxBytes
  ) {
    return fail(
      tooLarge,
      413,
      'too_large',
    );
  }

  if (
    file.size ===
    0
  ) {
    return fail(
      'The file is empty.',
      400,
      'empty_file',
    );
  }

  const declaredKind =
    declaredUploadKind(
      file.type,
      file.name,
    );

  if (!declaredKind) {
    return fail(
      `Only ${UPLOAD_TYPES_LABEL} files can be uploaded.`,
      415,
      'unsupported_type',
    );
  }

  const head =
    new Uint8Array(
      await file
        .slice(0, 1024)
        .arrayBuffer(),
    );

  if (
    sniffUploadKind(head) !==
    declaredKind
  ) {
    return fail(
      `The file content is not a valid ${declaredKind.toUpperCase()}. Only ${UPLOAD_TYPES_LABEL} files can be uploaded.`,
      415,
      'content_mismatch',
    );
  }

  const route =
    String(
      incoming.get(
        'route',
      ) || '',
    ).trim();

  if (
    route !== 'current' &&
    route !== 'bank'
  ) {
    return fail(
      'Choose Goods Invoice or Expense Invoice.',
      400,
      'no_route',
    );
  }

  const notes =
    String(
      incoming.get(
        'notes',
      ) || '',
    );

  const forward =
    new FormData();

  forward.append(
    'invoice',
    file,
    file.name,
  );

  forward.append(
    'route',
    route,
  );

  forward.append(
    'notes',
    notes,
  );

  forward.append(
    'source',
    'crm',
  );

  forward.append(
    'invoice_type',
    route === 'current'
      ? 'goods'
      : 'expense',
  );

  forward.append(
    'processing_id',
    processingId,
  );

  const timeoutMs =
    uploadTimeoutMs();

  const controller =
    new AbortController();

  const timer =
    setTimeout(
      () =>
        controller.abort(),
      timeoutMs,
    );

  const context =
    `tax-upload processing_id=${processingId}`;

  try {
    const res =
      await fetch(
        webhook,
        {
          method: 'POST',

          body: forward,

          headers: {
            'X-CRM-Token':
              process.env
                .N8N_WEBHOOK_TOKEN ||
              '',

            'X-CRM-Processing-Id':
              processingId,
          },

          signal:
            controller.signal,
        },
      );

    if (!res.ok) {
      const text =
        await res
          .text()
          .catch(() => '');

      // The n8n answer is logged with a ref id; the browser only gets the status code.
      return fail(
        publicErrorMessage(
          new Error(
            `n8n answered ${res.status}: ${text.slice(0, 300)}`,
          ),
          `The processing workflow rejected the upload (HTTP ${res.status})`,
          context,
        ),
        502,
        'n8n_rejected',
      );
    }

    logOutcome(
      processingId,
      'ok',
      `route=${route} kind=${declaredKind} bytes=${file.size}`,
    );

    return NextResponse.json(
      {
        ok: true,

        route,

        invoice_type:
          route ===
          'current'
            ? 'goods'
            : 'expense',

        processing_id:
          processingId,
      },
    );
  } catch (err) {
    if (
      controller.signal.aborted
    ) {
      return fail(
        `The processing workflow did not answer within ${Math.round(
          timeoutMs / 1000,
        )} seconds. It may still finish: check the invoice list before uploading again.`,
        504,
        'timeout',
      );
    }

    return fail(
      publicErrorMessage(
        err,
        'The processing workflow could not be reached',
        context,
      ),
      502,
      'network_error',
    );
  } finally {
    clearTimeout(timer);
  }
}
