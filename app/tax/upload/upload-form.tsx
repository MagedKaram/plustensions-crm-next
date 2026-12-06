'use client';

import { FormEvent, useState } from 'react';

import { UPLOAD_ACCEPT, UPLOAD_TYPES_LABEL, declaredUploadKind } from '@/lib/tax-upload';

type InvoiceRoute = 'current' | 'bank';

const uploadIcon = (
  <svg className="dz-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 16V4M7 9l5-5 5 5" />
    <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

const CHOICES: Array<{ value: InvoiceRoute; title: string; text: string }> = [
  { value: 'current', title: 'Goods invoice', text: 'Stock and products you buy from a supplier.' },
  { value: 'bank', title: 'Expense', text: 'Services, bills, travel and other business costs.' },
];

export function UploadForm({ maxMb }: { maxMb: number }) {
  const [loading, setLoading] = useState(false);

  const [message, setMessage] = useState<{
    ok: boolean;
    text: string;
    processingId?: string;
  } | null>(null);

  const [fileName, setFileName] = useState('');

  const [fileSize, setFileSize] = useState('');

  const [route, setRoute] = useState<InvoiceRoute | ''>('');

  function formatFileSize(bytes: number) {
    if (!bytes) return '';

    if (bytes < 1024) {
      return `${bytes} B`;
    }

    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }

    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const form = event.currentTarget;

    const data = new FormData(form);

    const file = data.get('invoice') as File;

    if (!file?.name) {
      setMessage({
        ok: false,
        text: 'Choose a PDF or image first.',
      });

      return;
    }

    // Same limits as the server, which still checks size, type and content itself.
    if (file.size > maxMb * 1024 * 1024) {
      setMessage({
        ok: false,
        text: `The file is larger than ${maxMb} MB. Upload a smaller scan or compress the PDF.`,
      });

      return;
    }

    if (!declaredUploadKind(file.type, file.name)) {
      setMessage({
        ok: false,
        text: `Only ${UPLOAD_TYPES_LABEL} files can be uploaded.`,
      });

      return;
    }

    if (!route) {
      setMessage({
        ok: false,
        text: 'Choose whether this is a goods invoice or an expense.',
      });

      return;
    }

    data.set('route', route);

    setLoading(true);
    setMessage(null);

    let processingId: string | undefined;

    try {
      const res = await fetch('/api/tax/upload', {
        method: 'POST',
        body: data,
        credentials: 'include',
      });

      // A proxy in front of the app can answer with HTML (for example on 413), so do not assume JSON.
      const json: {
        error?: string;
        processing_id?: string;
      } = await res.json().catch(() => ({}));

      processingId = json.processing_id;

      if (!res.ok) {
        throw new Error(json.error || `Upload failed (HTTP ${res.status})`);
      }

      const typeName = route === 'current' ? 'Goods invoice' : 'Expense';

      setMessage({
        ok: true,
        text: `${typeName} sent for processing. It shows up in the list as soon as it has been read.`,
        processingId,
      });

      form.reset();

      setFileName('');
      setFileSize('');
      setRoute('');
    } catch (err) {
      setMessage({
        ok: false,

        text: err instanceof Error ? err.message : 'Upload failed',

        processingId,
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} aria-busy={loading}>
      <div aria-live="polite">
        {loading ? (
          <div className="alert info" role="status">
            <span className="pt-spinner" aria-hidden="true" />
            <div>
              <strong>Uploading…</strong> Sending the file for processing. Keep this page open.
            </div>
          </div>
        ) : null}

        {message ? (
          <div className={message.ok ? 'alert ok' : 'alert danger'} role={message.ok ? 'status' : 'alert'}>
            <div>
              {message.ok ? <strong>Uploaded. </strong> : <strong>Not uploaded. </strong>}
              {message.text}
              {message.processingId ? <span className="sub mono">{`Processing id: ${message.processingId}`}</span> : null}
            </div>
          </div>
        ) : null}
      </div>

      <fieldset className="pt-fieldset pt-choices-set">
        <legend className="pt-step-label">
          <span className="pt-step-num" aria-hidden="true">1</span>
          What kind of invoice is it?
        </legend>

        <div className="pt-choices">
          {CHOICES.map((choice) => (
            <label key={choice.value} className={`pt-choice${route === choice.value ? ' is-selected' : ''}`}>
              <input
                type="radio"
                name="invoice_type"
                value={choice.value}
                checked={route === choice.value}
                onChange={() => setRoute(choice.value)}
              />
              <span>
                <span className="pt-choice-title">{choice.title}</span>
                <span className="pt-choice-text">{choice.text}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="pt-step-label" id="invoice-file-label">
        <span className="pt-step-num" aria-hidden="true">2</span>
        Add the file
      </div>

      <label className={`dropzone pt-dropzone${fileName ? ' has-file' : ''}`} htmlFor="invoice-file">
        {uploadIcon}

        <span className="strong pt-dz-title">{fileName || 'Drop the file here or click to choose one'}</span>

        <span className="muted pt-dz-hint">{fileSize ? fileSize : `${UPLOAD_TYPES_LABEL}, up to ${maxMb} MB`}</span>

        <input
          id="invoice-file"
          type="file"
          name="invoice"
          accept={UPLOAD_ACCEPT}
          required
          aria-describedby="invoice-file-label"
          onChange={(e) => {
            const file = e.target.files?.[0];

            setFileName(file?.name || '');

            setFileSize(file ? formatFileSize(file.size) : '');
          }}
        />
      </label>

      <div className="field pt-notes">
        <label htmlFor="notes">Notes (optional)</label>

        <input id="notes" type="text" name="notes" placeholder="Anything to keep in mind when checking this invoice" />
      </div>

      <div className="btn-row">
        <button className="btn large" type="submit" disabled={loading || !route} aria-busy={loading}>
          {loading ? 'Uploading…' : 'Upload and process'}
        </button>
        {!route ? <span className="muted pt-small-inline">Choose the kind of invoice first.</span> : null}
      </div>
    </form>
  );
}
