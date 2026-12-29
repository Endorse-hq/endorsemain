import React, { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { collection, addDoc, serverTimestamp, writeBatch, doc, deleteDoc } from 'firebase/firestore';
import { UpgradeDialog } from '@/components/UpgradeDialog';
import { FREE_LIMIT_ENFORCED, tryClaimDocumentCredit, isOutOfFreeDocuments } from '@/lib/plan';
import type { DocComment } from '@/components/esign/viewerTools';
import { httpsCallable } from '@/lib/callable';
import { db, functions } from '@/components/client';
import { useAuth } from '@/components/AuthContext';
import { AgreementTemplate, DEFAULT_TEMPLATES } from './TemplateStudio';
import {
  fillTemplate,
  fileToDataUrl,
  MAX_PDF_BYTES,
  phoneDigits,
  sanitizeHtml,
  shareByEmailHref,
  shareByWhatsAppHref,
  signingLink,
  tagLabel,
  templateInputTags,
  WHATSAPP_SENDING,
} from './signingUtils';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { type DraftField, FieldPlacer } from './FieldPlacer';

interface SendAgreementModalProps {
  template?: AgreementTemplate | null;
  /** When true (with template.file), the document can't be swapped — used after signing in the editor. */
  lockDocument?: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  /** Comments made while preparing the document; copied onto each recipient's copy. */
  comments?: DocComment[];
}

type Channel = 'email' | 'whatsapp';

interface Recipient {
  key: string;
  name: string;
  channel: Channel;
  email: string;
  phone: string;
}

interface SentRecipient {
  name: string;
  channel: Channel;
  contact: string;
  documentId: string;
  delivered: boolean;
  /** Set when several people sign one document. */
  signerId?: string;
  /** False when it isn't this person's turn yet. */
  invited?: boolean;
}

type Source = 'upload' | 'template';

const emptyRecipient = (channel: Channel = 'email'): Recipient => ({ key: Math.random().toString(36).slice(2), name: '', channel, email: '', phone: '' });

// Optional tags: left blank, they fall back to a sensible default.
const OPTIONAL_TAGS = ['ORGANIZATION_NAME'];

export const SendAgreementModal: React.FC<SendAgreementModalProps> = ({ template, lockDocument, onClose, onSuccess, comments = [] }) => {
  const { user, userProfile } = useAuth();
  const senderName = userProfile?.displayName || userProfile?.name || user?.displayName || user?.email?.split('@')[0] || 'Endorse user';
  const locked = !!(lockDocument && template?.file);

  const [source, setSource] = useState<Source>(template?.file || !template ? 'upload' : 'template');
  const [pdfFile, setPdfFile] = useState<File | null>(template?.file ?? null);
  const [selectedTemplate, setSelectedTemplate] = useState<AgreementTemplate>(
    template && !template.file ? template : DEFAULT_TEMPLATES[0]
  );
  const [title, setTitle] = useState(
    template?.file ? template.title || template.file.name.replace(/\.pdf$/i, '') : template?.title ?? ''
  );
  const [recipients, setRecipients] = useState<Recipient[]>([emptyRecipient()]);
  // With two or more people: one document they all sign, or a separate copy each.
  const [separateCopies, setSeparateCopies] = useState(false);
  const [signingOrder, setSigningOrder] = useState<'any' | 'sequence'>('any');
  const [step, setStep] = useState<'details' | 'fields'>('details');
  const [placed, setPlaced] = useState<DraftField[]>([]);
  const shared = recipients.length > 1 && !separateCopies;
  const signers = useMemo(
    () => recipients.map((r, i) => ({ key: r.key, label: r.name.trim() || (r.channel === 'email' ? r.email.trim() : r.phone.trim()) || `Signer ${i + 1}` })),
    [recipients]
  );
  const [message, setMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [sent, setSent] = useState<SentRecipient[] | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);

  const inputTags = source === 'template' ? templateInputTags(selectedTemplate.content) : [];

  const documentName = title.trim() || (source === 'upload' ? pdfFile?.name.replace(/\.pdf$/i, '') : selectedTemplate.title) || 'Untitled document';

  const handlePickFile = (file: File | undefined) => {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      toast.error('Please choose a PDF file.');
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      toast.error('That PDF is over 600KB. Please compress it and try again.');
      return;
    }
    setPdfFile(file);
    setPlaced([]); // Fields belong to the pages of the previous file.
    if (!title.trim()) setTitle(file.name.replace(/\.pdf$/i, ''));
  };

  const updateRecipient = (index: number, patch: Partial<Recipient>) =>
    setRecipients((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const moveRecipient = (index: number, by: -1 | 1) =>
    setRecipients((prev) => {
      const next = [...prev];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  const removeRecipient = (key: string) => {
    setRecipients((prev) => prev.filter((r) => r.key !== key));
    setPlaced((prev) => prev.filter((f) => f.signerKey !== key));
  };

  /** One document for everyone. The server creates it, counts it once and sends the invitations. */
  const sendShared = async (filled: Recipient[]) => {
    const contactOf = (r: Recipient) => (r.channel === 'email' ? r.email.trim().toLowerCase() : `+${phoneDigits(r.phone)}`);
    const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
    const content = source === 'upload' && pdfFile
      ? { pdfBase64: await fileToDataUrl(pdfFile) }
      : {
          renderedHtml: sanitizeHtml(
            fillTemplate(selectedTemplate.content, {
              recipientName: list(filled.map((r) => r.name.trim() || contactOf(r))),
              recipientEmail: list(filled.map(contactOf)),
              senderName,
              extra: fieldValues,
            })
          ),
        };
    const create = httpsCallable<unknown, {
      documentId: string;
      credit: { paid: boolean; remaining: number | null };
      signers: { id: string; name: string; channel: Channel; contact: string; invited: boolean; delivered: boolean }[];
    }>(functions, 'createSharedDocument');
    const { data } = await create({
      name: documentName,
      message: message.trim(),
      senderName,
      ...content,
      signingOrder,
      signers: filled.map((r) => ({ name: r.name.trim(), channel: r.channel, email: r.email, phone: r.phone })),
      fields: source === 'upload'
        ? placed.map((f) => ({ signerIndex: filled.findIndex((r) => r.key === f.signerKey), type: f.fieldType, page: f.page, x: f.x, y: f.y, scale: f.scale }))
        : [],
      comments: source === 'upload' ? comments.map((c) => ({ text: c.text, page: c.page, x: c.x, y: c.y, authorName: c.authorName })) : [],
    });
    if (!data.credit.paid && data.credit.remaining !== null && data.credit.remaining <= 1) {
      toast.info(data.credit.remaining === 0 ? 'That was your last free document.' : 'You have 1 free document left.');
    }
    const failed = data.signers.filter((s) => s.invited && !s.delivered).length;
    if (failed) toast.warning(`Saved, but ${failed} invite(s) didn't go out automatically. Use the share buttons below.`);
    else toast.success(signingOrder === 'sequence' ? `Sent to ${data.signers[0].name || data.signers[0].contact} first` : `Sent to ${data.signers.length} people`);
    setSent(data.signers.map((s) => ({ name: s.name, channel: s.channel, contact: s.contact, documentId: data.documentId, delivered: s.delivered, signerId: s.id, invited: s.invited })));
    onSuccess?.();
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.email) return;

    const filled = recipients.filter((r) => (r.channel === 'email' ? r.email.trim() : r.phone.trim()));
    if (filled.length === 0) {
      toast.error('Add at least one person to sign.');
      return;
    }
    for (const r of filled) {
      if (r.channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) {
        toast.error(`"${r.email}" doesn't look like a valid email address.`);
        return;
      }
      if (r.channel === 'whatsapp') {
        const raw = r.phone.replace(/[\s\-().]/g, '');
        if (!/^\+\d{8,15}$/.test(raw)) {
          toast.error(`Add a country code to ${r.name.trim() ? `${r.name.trim()}'s` : 'the'} WhatsApp number, e.g. +2348012345678.`);
          return;
        }
      }
    }
    const missingTag = inputTags.find((tag) => !OPTIONAL_TAGS.includes(tag) && !fieldValues[tag]?.trim());
    if (missingTag) {
      toast.error(`Fill in "${tagLabel(missingTag)}" before sending.`);
      return;
    }
    if (source === 'upload' && !pdfFile) {
      toast.error('Choose a PDF to send.');
      return;
    }
    if (pdfFile && pdfFile.size > MAX_PDF_BYTES) {
      toast.error('This PDF is over 600KB, too large to send. Please use a smaller file.');
      return;
    }

    if (shared) {
      if (filled.length < recipients.length) {
        toast.error('Add contact details for every signer, or remove the ones you don\'t need.');
        return;
      }
      const contacts = filled.map((r) => (r.channel === 'email' ? r.email.trim().toLowerCase() : phoneDigits(r.phone)));
      const repeated = contacts.find((c, i) => contacts.indexOf(c) !== i);
      if (repeated) {
        toast.error(`${repeated} is on the list twice. Each person can sign once.`);
        return;
      }
      if (source === 'upload' && step === 'details') {
        setStep('fields');
        return;
      }
      if (source === 'upload') {
        const without = signers.filter((s) => !placed.some((f) => f.signerKey === s.key && (f.fieldType === 'signature' || f.fieldType === 'initials')));
        const filledOnly = without.filter((s) => placed.some((f) => f.signerKey === s.key));
        if (filledOnly.length) {
          toast.error(`Add a signature field for ${filledOnly[0].label}.`);
          return;
        }
        if (without.length && !window.confirm(`No signature field for ${without.map((s) => s.label).join(', ')}. They will choose where to sign themselves. Send anyway?`)) return;
      }
      setIsSending(true);
      try {
        await sendShared(filled);
      } catch (err: any) {
        console.error('Error sending document:', err);
        // The daily sending limit uses the same code, so only the free-document message opens the upgrade box.
        if (isOutOfFreeDocuments(err) && /free documents/i.test(err.message)) setShowUpgrade(true);
        else toast.error(err?.message || 'Failed to send document.');
      } finally {
        setIsSending(false);
      }
      return;
    }

    setIsSending(true);
    try {
      const pdfBase64 = source === 'upload' && pdfFile ? await fileToDataUrl(pdfFile) : null;
      const sendEmailInvite = httpsCallable(functions, 'sendAgreementInvite');
      const sendWhatsAppInvite = httpsCallable(functions, 'sendWhatsAppInvite');
      const created: { r: Recipient; name: string; contact: string; id: string }[] = [];

      // Each recipient gets their own copy so signatures and status are tracked per person.
      // Copies start uncounted (creditOk: false); nothing is sent until the server has counted them.
      for (const r of filled) {
        const name = r.name.trim();
        const email = r.email.trim().toLowerCase();
        const phone = `+${phoneDigits(r.phone)}`;
        const contact = r.channel === 'email' ? email : phone;

        const content = pdfBase64
          ? { pdfBase64 }
          : {
              renderedHtml: sanitizeHtml(
                fillTemplate(selectedTemplate.content, {
                  recipientName: name || contact,
                  recipientEmail: contact,
                  senderName,
                  extra: fieldValues,
                })
              ),
            };

        const ref = await addDoc(collection(db, 'documents'), {
          name: documentName,
          category: 'signature_request',
          ...(r.channel === 'email'
            ? { recipientEmail: email }
            : { channel: 'whatsapp', recipientPhone: phone, deliveryStatus: 'pending' }),
          recipientName: name,
          message: message.trim(),
          ...content,
          status: 'pending',
          ownerEmail: user.email,
          ownerUid: user.uid,
          senderName,
          // Only marked uncounted once the limit is switched on; see FREE_LIMIT_ENFORCED.
          ...(FREE_LIMIT_ENFORCED ? { creditOk: false } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (comments.length && pdfBase64) {
          try {
            const batch = writeBatch(db);
            for (const c of comments) {
              batch.set(doc(collection(db, 'documents', ref.id, 'comments')), {
                text: c.text,
                page: c.page,
                x: c.x,
                y: c.y,
                authorUid: user.uid,
                authorName: c.authorName,
                createdAt: serverTimestamp(),
              });
            }
            await batch.commit();
          } catch (err) {
            console.warn('Could not save comments with the document:', err);
          }
        }

        created.push({ r, name, contact, id: ref.id });
      }

      // One send counts as one document, however many people sign it.
      if (FREE_LIMIT_ENFORCED) try {
        const credit = await tryClaimDocumentCredit('send', created.map((c) => c.id));
        if (credit && !credit.paid && credit.remaining !== null && credit.remaining <= 1) {
          toast.info(credit.remaining === 0
            ? 'That was your last free document.'
            : 'You have 1 free document left.');
        }
      } catch (err) {
        await Promise.all(created.map((c) => deleteDoc(doc(db, 'documents', c.id)).catch(() => undefined)));
        if (isOutOfFreeDocuments(err)) {
          setShowUpgrade(true);
          return;
        }
        throw err;
      }

      // Audit trail: the server records who created each copy, from which IP address and browser.
      const recordEvent = httpsCallable(functions, 'recordDocumentEvent');
      await Promise.all(
        created.map((c) =>
          recordEvent({ documentId: c.id, type: 'created' }).catch((err) => console.warn('Could not record document creation:', err))
        )
      );

      const results: SentRecipient[] = [];
      for (const { r, name, contact, id } of created) {
        let delivered = true;
        try {
          await (r.channel === 'email' ? sendEmailInvite : sendWhatsAppInvite)({ documentId: id });
        } catch (err) {
          console.warn(`${r.channel} invite failed:`, err);
          delivered = false;
        }
        results.push({ name, channel: r.channel, contact, documentId: id, delivered });
      }

      const failed = results.filter((r) => !r.delivered).length;
      if (failed === 0) {
        toast.success(results.length === 1 ? `Sent to ${results[0].name || results[0].contact}` : `Sent to ${results.length} people`);
      } else {
        toast.warning(`Saved, but ${failed} invite(s) didn't go out automatically. Use the share buttons below.`);
      }
      setSent(results);
      onSuccess?.();
    } catch (err: any) {
      console.error('Error sending document:', err);
      toast.error(err?.message || 'Failed to send document.');
    } finally {
      setIsSending(false);
    }
  };

  const copyLink = (r: SentRecipient) => {
    navigator.clipboard.writeText(signingLink(r.documentId, r.channel, r.signerId));
    toast.success('Signing link copied');
  };

  const fieldLabel = 'mb-1.5 block text-sm font-medium text-slate-800';
  const hint = 'mt-1 text-xs text-slate-500';

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="send-dialog-title"
        className={`flex max-h-[92vh] w-full ${step === 'fields' && !sent ? 'max-w-4xl' : 'max-w-xl'} flex-col rounded-t-xl bg-white shadow-xl sm:rounded-xl`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-5 sm:px-6">
          <h2 id="send-dialog-title" className="text-lg font-semibold text-slate-900">
            {sent ? 'Sent' : step === 'fields' ? 'Choose where each person signs' : locked ? 'Send to others to sign' : 'Send for signature'}
          </h2>
          <button onClick={onClose} className="-mr-2 rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        {sent ? (
          <>
            <div className="flex-1 overflow-y-auto px-5 pb-5 sm:px-6">
              <p className="text-sm text-slate-600">
                <span className="font-medium text-slate-900">{documentName}</span> is on its way. You'll get an email when{' '}
                {sent.length === 1 ? 'it has been signed' : 'everyone has signed'}, and you can follow it from your dashboard.
              </p>
              <ul className="mt-4 divide-y divide-slate-200 border-y border-slate-200">
                {sent.map((r) => (
                  <li key={r.signerId ?? r.documentId} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{r.name || r.contact}</p>
                      <p className={`truncate text-xs ${r.delivered || r.invited === false ? 'text-slate-500' : 'text-amber-700'}`}>
                        {r.invited === false
                          ? `We'll invite ${r.contact} when it's their turn`
                          : r.delivered
                          ? `${r.channel === 'email' ? 'Emailed' : 'Sent on WhatsApp'} to ${r.contact}`
                          : `Couldn't send automatically. Share the link with ${r.contact} yourself.`}
                      </p>
                    </div>
                    {r.invited !== false && <div className="flex shrink-0 gap-4 text-sm">
                      <button type="button" className="font-medium text-[#0A66C2] hover:underline" onClick={() => copyLink(r)}>
                        Copy link
                      </button>
                      {r.channel === 'email' ? (
                        <a
                          className="font-medium text-[#0A66C2] hover:underline"
                          href={shareByEmailHref({ to: r.contact, recipientName: r.name, documentName, documentId: r.documentId, senderName })}
                        >
                          Share by email
                        </a>
                      ) : (
                        <a
                          className="font-medium text-[#0A66C2] hover:underline"
                          href={shareByWhatsAppHref({ phone: r.contact, recipientName: r.name, documentName, documentId: r.documentId, senderName, signerId: r.signerId })}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Share on WhatsApp
                        </a>
                      )}
                    </div>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex shrink-0 justify-end border-t border-slate-200 px-5 py-4 sm:px-6">
              <Button onClick={onClose} className="h-10 bg-[#0A66C2] px-5 text-sm font-medium text-white hover:bg-[#08519c]">
                Done
              </Button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSend} className="flex min-h-0 flex-1 flex-col">
            {step === 'fields' && pdfFile && (
              <div className="flex-1 overflow-y-auto px-5 pb-5 sm:px-6">
                <FieldPlacer file={pdfFile} signers={signers} fields={placed} onChange={setPlaced} />
              </div>
            )}
            <div className={step === 'fields' ? 'hidden' : 'flex-1 space-y-5 overflow-y-auto px-5 pb-5 sm:px-6'}>
              {locked && pdfFile ? (
                <p className="text-sm text-slate-600">
                  Your signed copy of <span className="font-medium text-slate-900">{pdfFile.name}</span> will be sent{shared ? ' to everyone below to sign' : ''}. Each person gets their own link to sign it.
                </p>
              ) : (
                <div>
                  <span className={fieldLabel}>Document</span>
                  <div className="mb-3 inline-flex rounded-md border border-slate-300 text-sm" role="radiogroup" aria-label="Document source">
                    {([
                      { id: 'upload', label: 'Upload a PDF' },
                      { id: 'template', label: 'Use a template' },
                    ] as const).map((opt, i) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={source === opt.id}
                        onClick={() => setSource(opt.id)}
                        className={`px-3 py-1.5 ${i > 0 ? 'border-l border-slate-300' : ''} ${
                          source === opt.id ? 'bg-slate-100 font-medium text-slate-900' : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {source === 'upload' ? (
                    <div
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        handlePickFile(e.dataTransfer.files?.[0]);
                      }}
                      className="flex items-center justify-between gap-3 rounded-md border border-slate-300 px-3 py-2.5"
                    >
                      <span className={`min-w-0 truncate text-sm ${pdfFile ? 'text-slate-900' : 'text-slate-500'}`}>
                        {pdfFile ? `${pdfFile.name} (${Math.round(pdfFile.size / 1024)} KB)` : 'No file chosen'}
                      </span>
                      <Button type="button" variant="outline" size="sm" className="h-8 shrink-0" onClick={() => fileInputRef.current?.click()}>
                        {pdfFile ? 'Change' : 'Choose PDF'}
                      </Button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/pdf,.pdf"
                        className="hidden"
                        onChange={(e) => {
                          handlePickFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <select
                        aria-label="Template"
                        value={selectedTemplate.title}
                        onChange={(e) => {
                          const tpl = [template, ...DEFAULT_TEMPLATES].find((t) => t && !t.file && t.title === e.target.value);
                          if (tpl) setSelectedTemplate(tpl);
                        }}
                        className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                      >
                        {template && !template.file && !DEFAULT_TEMPLATES.some((t) => t.title === template.title) && (
                          <option value={template.title}>{template.title}</option>
                        )}
                        {DEFAULT_TEMPLATES.map((t) => (
                          <option key={t.title} value={t.title}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                      <details className="rounded-md border border-slate-200 text-sm">
                        <summary className="cursor-pointer px-3 py-2 text-slate-700">Preview</summary>
                        <div
                          className="prose prose-sm max-h-48 max-w-none overflow-y-auto border-t border-slate-200 p-3 text-xs text-slate-800"
                          dangerouslySetInnerHTML={{
                            __html: sanitizeHtml(
                              fillTemplate(selectedTemplate.content, {
                                recipientName: recipients[0]?.name || 'Recipient name',
                                recipientEmail: recipients[0]?.email || recipients[0]?.phone || 'recipient@email.com',
                                senderName,
                                extra: fieldValues,
                              })
                            ),
                          }}
                        />
                      </details>
                      {inputTags.map((tag) => (
                        <div key={tag}>
                          <Label htmlFor={`tag-${tag}`} className={fieldLabel}>
                            {tagLabel(tag)}
                            {OPTIONAL_TAGS.includes(tag) && <span className="font-normal text-slate-500"> (optional)</span>}
                          </Label>
                          <Input
                            id={`tag-${tag}`}
                            value={fieldValues[tag] ?? ''}
                            onChange={(e) => setFieldValues((prev) => ({ ...prev, [tag]: e.target.value }))}
                            className="h-10 text-sm"
                          />
                          {tag === 'ORGANIZATION_NAME' && <p className={hint}>If left blank, we'll use {senderName}.</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {!locked && (
                <div>
                  <Label htmlFor="send-title" className={fieldLabel}>Title</Label>
                  <Input id="send-title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-10 text-sm" />
                </div>
              )}

              <fieldset className="space-y-4">
                <legend className="mb-1.5 text-sm font-medium text-slate-800">{recipients.length > 1 ? 'Signers' : 'Who needs to sign?'}</legend>
                {recipients.map((r, i) => (
                  <div key={r.key} className={i > 0 ? 'border-t border-slate-200 pt-4' : ''}>
                    {recipients.length > 1 && (
                      <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
                        <span>Signer {i + 1}</span>
                        <span className="flex items-center gap-1">
                          {shared && signingOrder === 'sequence' && (
                            <>
                              <button type="button" disabled={i === 0} onClick={() => moveRecipient(i, -1)} aria-label={`Move signer ${i + 1} earlier`} className="rounded p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30">
                                <ArrowUp className="h-4 w-4" />
                              </button>
                              <button type="button" disabled={i === recipients.length - 1} onClick={() => moveRecipient(i, 1)} aria-label={`Move signer ${i + 1} later`} className="rounded p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30">
                                <ArrowDown className="h-4 w-4" />
                              </button>
                            </>
                          )}
                          <button type="button" className="p-2 font-medium text-slate-500 hover:text-rose-600" onClick={() => removeRecipient(r.key)}>
                            Remove
                          </button>
                        </span>
                      </div>
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor={`name-${i}`} className={fieldLabel}>Name</Label>
                        <Input id={`name-${i}`} value={r.name} autoComplete="off" onChange={(e) => updateRecipient(i, { name: e.target.value })} className="h-10 text-sm" />
                      </div>
                      {WHATSAPP_SENDING && <div>
                        <Label htmlFor={`channel-${i}`} className={fieldLabel}>Send by</Label>
                        <select
                          id={`channel-${i}`}
                          value={r.channel}
                          onChange={(e) => updateRecipient(i, { channel: e.target.value as Channel })}
                          className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                        >
                          <option value="email">Email</option>
                          <option value="whatsapp">WhatsApp</option>
                        </select>
                      </div>}
                      <div className={WHATSAPP_SENDING ? 'sm:col-span-2' : ''}>
                        {r.channel === 'email' ? (
                          <>
                            <Label htmlFor={`contact-${i}`} className={fieldLabel}>Email address</Label>
                            <Input
                              id={`contact-${i}`}
                              type="email"
                              autoComplete="off"
                              value={r.email}
                              onChange={(e) => updateRecipient(i, { email: e.target.value })}
                              className="h-10 text-sm"
                            />
                          </>
                        ) : (
                          <>
                            <Label htmlFor={`contact-${i}`} className={fieldLabel}>WhatsApp number</Label>
                            <Input
                              id={`contact-${i}`}
                              type="tel"
                              autoComplete="off"
                              value={r.phone}
                              onChange={(e) => updateRecipient(i, { phone: e.target.value })}
                              className="h-10 text-sm"
                            />
                            <p className={hint}>Include the country code, starting with +. They'll confirm a code sent to this number, so no account is needed.</p>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  disabled={shared && recipients.length >= 10}
                  onClick={() => setRecipients((prev) => [...prev, emptyRecipient(prev[prev.length - 1]?.channel)])}
                  className="text-sm font-medium text-[#0A66C2] hover:underline"
                >
                  + Add another signer
                </button>
              </fieldset>

              {recipients.length > 1 && (
                <fieldset className="space-y-2">
                  <legend className="mb-1.5 text-sm font-medium text-slate-800">How should they sign?</legend>
                  {([
                    { id: 'any', label: 'One document, everyone at once', note: 'Everyone is invited now and can sign in any order.', on: shared && signingOrder === 'any' },
                    { id: 'sequence', label: 'One document, in order', note: 'Each person is invited after the one before them signs. Use the arrows above to change the order.', on: shared && signingOrder === 'sequence' },
                    { id: 'separate', label: 'Separate copies', note: 'Each person signs their own copy and doesn\'t see the others.', on: separateCopies },
                  ] as const).map((o) => (
                    <label key={o.id} className={`flex cursor-pointer gap-3 rounded-md border p-3 text-sm ${o.on ? 'border-[#0A66C2] bg-blue-50/50' : 'border-slate-300'}`}>
                      <input
                        type="radio"
                        name="signing-mode"
                        className="mt-0.5 accent-[#0A66C2]"
                        checked={o.on}
                        onChange={() => {
                          setSeparateCopies(o.id === 'separate');
                          if (o.id !== 'separate') setSigningOrder(o.id);
                        }}
                      />
                      <span>
                        <span className="font-medium text-slate-900">{o.label}</span>
                        <span className="block text-xs text-slate-500">{o.note}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}

              <div>
                <Label htmlFor="send-message" className={fieldLabel}>
                  Message <span className="font-normal text-slate-500">(optional)</span>
                </Label>
                <textarea
                  id="send-message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={3}
                  maxLength={1000}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-[#0A66C2] focus:ring-1 focus:ring-[#0A66C2]"
                />
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-5 py-4 sm:px-6">
              <Button type="button" variant="ghost" onClick={step === 'fields' ? () => setStep('details') : onClose} className="h-10 text-sm">
                {step === 'fields' ? 'Back' : 'Cancel'}
              </Button>
              <Button type="submit" disabled={isSending} className="h-10 bg-[#0A66C2] px-5 text-sm font-medium text-white hover:bg-[#08519c]">
                {isSending ? 'Sending…' : shared && source === 'upload' && step === 'details' ? 'Next: place fields' : 'Send'}
              </Button>
            </div>
          </form>
        )}
      </div>
      <UpgradeDialog open={showUpgrade} onClose={() => setShowUpgrade(false)} />
    </div>
  );
};
