import type { SignatureRecord } from '@/components/agreements/documentTracking';

type DocumentFields = Pick<SignatureRecord, 'id' | 'name' | 'renderedHtml' | 'pdfBase64' | 'signature_data' | 'signature_positions' | 'signedAt'> & {
  fileUrl?: string;
};

const safeFilename = (name: string) => `${name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'document'}_signed.pdf`;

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
  if (!file || !r.signature_positions?.length) return file;
  const { embedItemsInPDF } = await import('@/lib/pdfUtils');
  const bytes = await embedItemsInPDF(file, r.signature_positions);
  return new File([bytes as BlobPart], file.name, { type: 'application/pdf' });
};

/** Downloads the signed copy. `signer` is the "Name (contact)" line printed on template agreements. */
export const downloadSignedDocument = async (r: DocumentFields, signer: string) => {
  const file = await signedPdf(r);
  if (file) {
    const { downloadPDF } = await import('@/lib/pdfUtils');
    downloadPDF(new Uint8Array(await file.arrayBuffer()), safeFilename(r.name));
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
  if (y > 660) {
    pdf.addPage();
    y = 60;
  }
  y += 20;
  pdf.setDrawColor(203, 213, 225);
  pdf.line(40, y, 555, y);
  if (r.signature_data?.startsWith('data:image')) {
    try {
      pdf.addImage(r.signature_data, 'PNG', 40, y + 10, 140, 50);
    } catch {
      /* fall through to text signature */
    }
  }
  pdf.setFontSize(9);
  pdf.setTextColor(100, 116, 139);
  const signedAt = r.signedAt?.toDate ? r.signedAt.toDate().toLocaleString() : '';
  pdf.text(`Signed by ${signer}${signedAt ? ` on ${signedAt}` : ''}`, 40, y + 76);
  pdf.text(`Endorse document ID: ${r.id}`, 40, y + 90);
  pdf.save(safeFilename(r.name));
};
