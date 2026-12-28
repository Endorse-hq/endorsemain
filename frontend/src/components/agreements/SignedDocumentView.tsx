import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { loadSignatures, signedPdf, type SignerSignature } from '@/lib/signedDocument';
import { sanitizeHtml } from './signingUtils';
import { type SignatureRecord, formatDateTime } from './documentTracking';

const PDFViewer = lazy(() => import('@/components/esign/PDFViewer').then((m) => ({ default: m.PDFViewer })));

const Loading = () => (
  <div className="flex h-64 items-center justify-center" role="status" aria-label="Loading document">
    <Loader2 className="h-6 w-6 animate-spin text-[#0A66C2]" />
  </div>
);

const nothing = () => undefined;

/** A sent document, view only, with the signer's fields shown where they were placed. */
export const SignedDocumentView = ({ record }: { record: SignatureRecord & { fileUrl?: string } }) => {
  const { id, name, pdfBase64, fileUrl, signature_positions, renderedHtml, signers } = record;
  const isPdf = !!(pdfBase64 || fileUrl);
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);
  // Live updates replace the record object; only redraw when the fields really change.
  const positions = JSON.stringify(signature_positions ?? []);
  // With several signers, redraw each time someone signs.
  const signedIds = signers?.filter((s) => s.status === 'signed').map((s) => s.id).join() ?? null;
  const signersRef = useRef(signers);
  signersRef.current = signers;
  const [signatures, setSignatures] = useState<SignerSignature[]>([]);
  useEffect(() => {
    if (isPdf || signedIds === null) return;
    let current = true;
    loadSignatures({ id, signers: signersRef.current })
      .then((s) => current && setSignatures(s))
      .catch((err) => console.error('Could not load the signatures:', err));
    return () => { current = false; };
  }, [id, isPdf, signedIds]);

  useEffect(() => {
    if (!isPdf) return;
    let current = true;
    setFile(null);
    setFailed(false);
    signedPdf({ id, name, pdfBase64, fileUrl, signature_positions: JSON.parse(positions), signers: signersRef.current })
      .then((f) => current && setFile(f))
      .catch((err) => {
        console.error('Could not show the document:', err);
        if (current) setFailed(true);
      });
    return () => { current = false; };
  }, [id, name, isPdf, pdfBase64, fileUrl, positions, signedIds]);

  if (!isPdf) {
    return renderedHtml ? (
      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-8">
        <div className="prose prose-sm max-w-none text-slate-800" dangerouslySetInnerHTML={{ __html: sanitizeHtml(renderedHtml) }} />
        {signatures.length > 0 && (
          <ul className="mt-8 grid gap-6 border-t border-slate-200 pt-6 sm:grid-cols-2">
            {signatures.map((s) => (
              <li key={s.signerId}>
                <img src={s.signature_data} alt={`Signature of ${s.signer}`} className="h-14 object-contain" />
                <p className="mt-1 border-t border-slate-300 pt-1 text-xs text-slate-600">{s.signer}{s.signedAt ? ` · ${formatDateTime(s.signedAt)}` : ''}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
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
