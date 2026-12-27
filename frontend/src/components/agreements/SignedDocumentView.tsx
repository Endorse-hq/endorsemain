import { lazy, Suspense, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { signedPdf } from '@/lib/signedDocument';
import { sanitizeHtml } from './signingUtils';
import type { SignatureRecord } from './documentTracking';

const PDFViewer = lazy(() => import('@/components/esign/PDFViewer').then((m) => ({ default: m.PDFViewer })));

const Loading = () => (
  <div className="flex h-64 items-center justify-center" role="status" aria-label="Loading document">
    <Loader2 className="h-6 w-6 animate-spin text-[#0A66C2]" />
  </div>
);

const nothing = () => undefined;

/** A sent document, view only, with the signer's fields shown where they were placed. */
export const SignedDocumentView = ({ record }: { record: SignatureRecord & { fileUrl?: string } }) => {
  const { id, name, pdfBase64, fileUrl, signature_positions, renderedHtml } = record;
  const isPdf = !!(pdfBase64 || fileUrl);
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);
  // Live updates replace the record object; only redraw when the fields really change.
  const positions = JSON.stringify(signature_positions ?? []);

  useEffect(() => {
    if (!isPdf) return;
    let current = true;
    setFile(null);
    setFailed(false);
    signedPdf({ id, name, pdfBase64, fileUrl, signature_positions: JSON.parse(positions) })
      .then((f) => current && setFile(f))
      .catch((err) => {
        console.error('Could not show the document:', err);
        if (current) setFailed(true);
      });
    return () => { current = false; };
  }, [id, name, isPdf, pdfBase64, fileUrl, positions]);

  if (!isPdf) {
    return renderedHtml ? (
      <div
        className="prose prose-sm max-w-none rounded-xl border border-slate-200 bg-white p-4 text-slate-800 sm:p-8"
        dangerouslySetInnerHTML={{ __html: sanitizeHtml(renderedHtml) }}
      />
    ) : (
      <p className="p-6 text-center text-sm text-slate-600">This document has no file to show.</p>
    );
  }
  if (failed) return <p className="p-6 text-center text-sm text-slate-600">This document couldn't be shown. Check your connection and open it again.</p>;
  if (!file) return <Loading />;
  return (
    <Suspense fallback={<Loading />}>
      <PDFViewer readOnly file={file} activeStamp={null} placedItems={[]} onItemPlace={nothing} onItemUpdate={nothing} onItemDelete={nothing} />
    </Suspense>
  );
};
