import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Download, Eye, FileSignature, Loader2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { type SignedCopy, deleteSignedCopy, loadSignedCopy, useSignedCopies } from '@/lib/signedCopies';
import { type SignatureRecord, formatDate, toMillis } from './documentTracking';

const SHOWN = 5;

/** Everything the user has signed: PDFs they signed themselves and documents sent to them by email. */
export const SignedDocuments = ({ ownerUid, signedByMe }: { ownerUid?: string | null; signedByMe: SignatureRecord[] }) => {
  const copies = useSignedCopies(ownerUid);
  const [showAll, setShowAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const rows = [
    ...copies.map((copy) => ({ id: copy.id, name: copy.name, at: copy.signedAt, from: 'Signed by you', copy })),
    ...signedByMe.map((r) => ({
      id: r.id,
      name: r.name,
      at: r.signedAt,
      from: `From ${r.senderName || r.adminName || r.ownerEmail}`,
      copy: null as SignedCopy | null,
    })),
  ].sort((a, b) => toMillis(b.at) - toMillis(a.at));

  const download = async (copy: SignedCopy) => {
    setBusyId(copy.id);
    try {
      const bytes = await loadSignedCopy(copy);
      const { downloadPDF } = await import('@/lib/pdfUtils');
      downloadPDF(bytes, `signed_${copy.name}`);
    } catch (err) {
      console.error('Could not download signed copy:', err);
      toast.error("This document couldn't be downloaded. Please try again.");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (copy: SignedCopy) => {
    if (!window.confirm(`Delete your signed copy of "${copy.name}"? This can't be undone.`)) return;
    setBusyId(copy.id);
    try {
      await deleteSignedCopy(copy.id);
      toast.success('Signed copy deleted');
    } catch (err) {
      console.error('Could not delete signed copy:', err);
      toast.error('Could not delete the signed copy. Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-4 md:px-6 py-4 border-b border-gray-100 flex justify-between items-center gap-3 bg-gray-50/50">
        <div className="min-w-0">
          <h2 className="font-semibold text-gray-900 flex items-center gap-2">
            <FileSignature className="w-4 h-4 text-black" /> Signed documents
          </h2>
          <p className="mt-0.5 text-xs text-gray-500">Documents you've signed, whether you uploaded them or someone sent them to your email.</p>
        </div>
        {rows.length > SHOWN && (
          <Button variant="ghost" size="sm" className="text-primary h-9 shrink-0 text-xs" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show fewer' : `Show all ${rows.length}`}
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-gray-500">Nothing signed yet. Documents you sign will be kept here.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {(showAll ? rows : rows.slice(0, SHOWN)).map(({ id, name, at, from, copy }) => (
            <li key={id} className="flex items-center justify-between gap-3 p-3 md:px-6 md:py-4">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-gray-900">{name}</p>
                <p className="truncate text-xs text-gray-500">{from} · {formatDate(at)}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {copy ? (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 text-gray-600 hover:text-red-600"
                      disabled={busyId === id}
                      onClick={() => remove(copy)}
                      aria-label={`Delete signed copy of ${name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                    <Button variant="outline" size="sm" className="h-9 text-xs" disabled={busyId === id} onClick={() => download(copy)}>
                      {busyId === id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
                      Download
                    </Button>
                  </>
                ) : (
                  <Button asChild variant="outline" size="sm" className="h-9 text-xs">
                    <Link to={`/sign/${id}`}><Eye className="mr-1.5 h-3.5 w-3.5" /> View</Link>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
