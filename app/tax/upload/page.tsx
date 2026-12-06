import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { UI } from '../../components/NavIcon';
import { Shell } from '../../components/Shell';
import { UploadForm } from './upload-form';
import { uploadMaxMb } from '@/lib/tax-upload';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Upload an invoice' };

export default async function TaxUploadPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Ftax%2Fupload');
  if (!can(user.role, 'accounting.upload')) redirect('/?denied=1');

  const configured = Boolean(process.env.N8N_UPLOAD_WEBHOOK_URL);

  const maxMb = uploadMaxMb();

  return (
    <Shell title="Upload an invoice" subtitle="Add a supplier invoice or a receipt. It is read for you and filed in the right list.">
      {!configured ? (
        <div className="alert danger" role="alert">
          {UI.alert}
          <div>
            <strong>Uploads are not set up yet.</strong> The server has no N8N_UPLOAD_WEBHOOK_URL, so an upload cannot be
            sent for processing.
          </div>
        </div>
      ) : null}

      <div className="pt-upload">
        <section className="panel pt-upload-card" aria-labelledby="upload-title">
          <div className="panel-head">
            <div>
              <h2 id="upload-title">New invoice</h2>
              <p>Pick what kind of invoice it is, then add the file.</p>
            </div>
          </div>

          <UploadForm maxMb={maxMb} />
        </section>

        <aside className="panel pt-steps" aria-labelledby="steps-title">
          <div className="panel-head">
            <h2 id="steps-title">What happens next</h2>
          </div>
          <ol className="pt-step-list">
            <li>
              <strong>You upload the file</strong>
              <span className="muted">{`A PDF or a photo (JPG, PNG or WEBP), up to ${maxMb} MB.`}</span>
            </li>
            <li>
              <strong>It is read automatically</strong>
              <span className="muted">Supplier, invoice number, date, VAT, amounts and the separate lines.</span>
            </li>
            <li>
              <strong>It is filed</strong>
              <span className="muted">
                Goods invoices go to Goods invoices, expenses to Expenses. If something is unclear it is marked Needs review, so
                you can check it before it counts.
              </span>
            </li>
          </ol>
        </aside>
      </div>
    </Shell>
  );
}
