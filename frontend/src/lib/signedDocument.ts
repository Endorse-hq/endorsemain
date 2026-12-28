import { collection, getDocs } from 'firebase/firestore';
import { db } from '@/components/client';
import { type SignatureRecord, signerContact, signerName } from '@/components/agreements/documentTracking';

type DocumentFields = Pick<SignatureRecord, 'id' | 'name' | 'renderedHtml' | 'pdfBase64' | 'signature_data' | 'signature_positions' | 'signedAt'> & Partial<Pick<SignatureRecord, 'signers' | 'status'>> & {
  fileUrl?: string;
};

const safeFilename = (name: string, suffix = 'signed') => `${name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'document'}_${suffix}.pdf`;

/** What one of several signers added. */
export interface SignerSignature {
  signerId: string;
  signer: string;
  signature_data: string;
  signature_positions: any[];
  signedAt?: any;
}

/** Every signature so far on a document with several signers, in signing order. */
export const loadSignatures = async (r: Pick<DocumentFields, 'id' | 'signers'>): Promise<SignerSignature[]> => {
  if (!r.signers) return [];
  const saved = new Map((await getDocs(collection(db, 'documents', r.id, 'signatures'))).docs.map((d) => [d.id, d.data()]));
  return r.signers.flatMap((s) => {
    const signature = saved.get(s.id);
    return signature ? [{ ...signature, signerId: s.id, signer: `${signerName(s)}${s.name ? ` (${signerContact(s)})` : ''}` } as SignerSignature] : [];
  });
};

/** The PDF as it was sent, without the signer's fields. Null for agreements made from a template. */
export const originalPdf = async (r: DocumentFields): Promise<File | null> => {
  const source = r.pdfBase64 || r.fileUrl;
  if (!source) return null;
  const res = await fetch(source);
  if (!res.ok) throw new Error(`Could not load the PDF (${res.status})`);
  return new File([await res.blob()], `${r.name.replace(/\.pdf$/i, '')}.pdf`, { type: 'application/pdf' });
};

/** The PDF with the signer's fields drawn in: what people view and what they download. */
export const signedPdf = async (r: DocumentFields): Promise<File | null> => {
  const file = await originalPdf(r);
  const positions = r.signers ? (await loadSignatures(r)).flatMap((s) => s.signature_positions) : r.signature_positions;
  if (!file || !positions?.length) return file;
  const { embedItemsInPDF } = await import('@/lib/pdfUtils');
  const bytes = await embedItemsInPDF(file, positions);
  return new File([bytes as BlobPart], file.name, { type: 'application/pdf' });
};

/** Downloads the signed copy. `signer` is the "Name (contact)" line printed on template agreements. */
export const downloadSignedDocument = async (r: DocumentFields, signer: string) => {
  // With several signers, a copy taken before everyone has signed says so on every page.
  const signatures = await loadSignatures(r);
  const incomplete = r.signers && r.status !== 'completed'
    ? `NOT COMPLETE: ${signatures.length} of ${r.signers.length} people have signed` : null;
  const filename = safeFilename(r.name, incomplete ? 'not_complete' : 'signed');
  const file = await signedPdf(r);
  if (file) {
    const { downloadPDF, stampPages } = await import('@/lib/pdfUtils');
    const bytes = new Uint8Array(await file.arrayBuffer());
    downloadPDF(incomplete ? await stampPages(bytes, incomplete) : bytes, filename);
    return;
  }

  // Template-based document: render its text plus the captured signature.
  const { default: jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(16);
  pdf.text(r.name, 40, 60);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  const text = (r.renderedHtml || '').replace(/<\/(p|h\d|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
  const lines = pdf.splitTextToSize(text.trim(), 515);
  let y = 90;
  for (const line of lines) {
    if (y > 700) {
      pdf.addPage();
      y = 60;
    }
    pdf.text(line, 40, y);
    y += 14;
  }
  const applied = r.signers
    ? signatures.map((s) => ({ data: s.signature_data as string | undefined, signer: s.signer, signedAt: s.signedAt }))
    : [{ data: r.signature_data, signer, signedAt: r.signedAt }];
  for (const s of applied) {
    if (y > 660) {
      pdf.addPage();
      y = 60;
    }
    y += 20;
    pdf.setDrawColor(203, 213, 225);
    pdf.line(40, y, 555, y);
    if (s.data?.startsWith('data:image')) {
      try {
        const { width, height } = pdf.getImageProperties(s.data);
        const fit = Math.min(140 / width, 50 / height);
        pdf.addImage(s.data, 40, y + 10, width * fit, height * fit);
      } catch {
        /* fall through to text signature */
      }
    }
    pdf.setFontSize(9);
    pdf.setTextColor(100, 116, 139);
    const signedAt = s.signedAt?.toDate ? s.signedAt.toDate().toLocaleString() : '';
    pdf.text(`Signed by ${s.signer}${signedAt ? ` on ${signedAt}` : ''}`, 40, y + 76);
    y += 80;
  }
  pdf.text(`Endorse document ID: ${r.id}`, 40, y + 10);
  if (incomplete) {
    pdf.setTextColor(190, 18, 60);
    for (let i = 1; i <= pdf.getNumberOfPages(); i++) {
      pdf.setPage(i);
      pdf.text(incomplete, 40, 28);
    }
  }
  pdf.save(filename);
};
