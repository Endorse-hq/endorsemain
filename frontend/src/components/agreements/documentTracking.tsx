import { useEffect, useMemo, useState } from 'react';
import { collection, deleteDoc, deleteField, doc, query, serverTimestamp, updateDoc, where, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from '@/lib/callable';
import { db, functions } from '@/components/client';
import { toast } from 'sonner';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

/** One of several people signing the same document. */
export interface DocumentSigner {
  id: string;
  name: string;
  channel: 'email' | 'whatsapp';
  email?: string;
  phone?: string;
  status: 'pending' | 'signed';
  signedAt?: any;
  viewedAt?: any;
  invitedAt?: any;
  deliveryStatus?: string;
}

/** A place on the PDF the sender chose for one signer. */
export interface AssignedField {
  id: string;
  signerId: string;
  type: 'signature' | 'initials' | 'name' | 'date' | 'text';
  page: number;
  x: number;
  y: number;
  scale: number;
}

/**
 * Documents sent for signature live in Firestore `documents`. The dashboard and the
 * Send for Signature page both read them through here, so their counts always agree.
 */
export interface SignatureRecord {
  id: string;
  name: string;
  category?: string;
  recipientEmail?: string;
  recipientPhone?: string;
  channel?: string;
  recipientName?: string;
  studentName?: string;
  senderName?: string;
  adminName?: string;
  ownerEmail?: string;
  message?: string;
  renderedHtml?: string;
  pdfBase64?: string;
  status: 'pending' | 'signed' | 'completed' | 'cancelled';
  /** Set when several people sign this one document. Their signatures are in documents/{id}/signatures. */
  signers?: DocumentSigner[];
  signingOrder?: 'any' | 'sequence';
  fields?: AssignedField[];
  signedCount?: number;
  /** The team this document is shared with; private when missing. */
  teamId?: string;
  ownerUid?: string;
  signedAt?: any;
  createdAt?: any;
  viewedAt?: any;
  deliveryStatus?: string;
  deliveredAt?: any;
  readAt?: any;
  signature_data?: string;
  signature_positions?: any[];
  /** SHA-256 of the signed content, set by the server when the document is sealed. */
  documentHash?: string;
  sealedAt?: any;
  signerUid?: string;
  /** The sender removed a signed document from their lists. The signer still has it. */
  hiddenByOwner?: boolean;
}

export const VERIFY_BASE_URL = 'https://use-endorse.com/verify';

export const isSigned = (r: SignatureRecord) => r.status === 'signed' || r.status === 'completed';
export const isCancelled = (r: SignatureRecord) => r.status === 'cancelled';
export const signerContact = (s: DocumentSigner) => s.email || s.phone || '';
export const signerName = (s: DocumentSigner) => s.name || signerContact(s);
export const contactOf = (r: SignatureRecord) => (r.signers ? r.signers.map(signerContact).join(', ') : r.recipientEmail || r.recipientPhone || '');
export const displayName = (r: SignatureRecord) => {
  if (!r.signers) return r.recipientName || r.studentName || contactOf(r);
  const names = r.signers.map(signerName);
  return names.length === 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} others`;
};
export const signedCount = (r: SignatureRecord) => r.signers?.filter((s) => s.status === 'signed').length ?? 0;
/** In order mode, only the first person who hasn't signed can sign. Mirrors canSignNow on the server. */
export const canSignNow = (r: SignatureRecord, s: DocumentSigner) =>
  r.status === 'pending' && s.status === 'pending' &&
  (r.signingOrder !== 'sequence' || r.signers?.find((x) => x.status === 'pending')?.id === s.id);
export const signerByEmail = (r: SignatureRecord, email?: string | null) =>
  email ? r.signers?.find((s) => s.email === email.toLowerCase()) : undefined;
export const statusText = (r: SignatureRecord) =>
  isSigned(r) ? `Signed ${formatDate(r.signedAt)}`
    : isCancelled(r) ? 'Cancelled'
    : r.signers ? `${signedCount(r)} of ${r.signers.length} signed`
    : 'Awaiting signature';
export const isWhatsApp = (r: SignatureRecord) => r.channel === 'whatsapp';
export const toMillis = (ts: any) => (ts?.toMillis ? ts.toMillis() : 0);
export const formatDate = (ts: any) =>
  ts?.toDate ? ts.toDate().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
export const formatDateTime = (ts: any) =>
  ts?.toDate ? ts.toDate().toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;

/** Live lists of what the user has sent, what is waiting for their own signature, and what they have signed. */
export const useSignatureDocuments = (email?: string | null) => {
  const [sent, setSent] = useState<SignatureRecord[]>([]);
  const [received, setReceived] = useState<SignatureRecord[]>([]);
  const [signedByMe, setSignedByMe] = useState<SignatureRecord[]>([]);
  const [shared, setShared] = useState<SignatureRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!email) {
      setLoading(false);
      return;
    }
    const lower = email.toLowerCase();

    const unsubSent = onSnapshot(
      query(collection(db, 'documents'), where('ownerEmail', '==', email)),
      (snap) => {
        setSent(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() }) as SignatureRecord)
            .filter((d) => !d.hiddenByOwner)
            .filter((d) => d.signers || (d.recipientEmail && d.recipientEmail !== lower) || (isWhatsApp(d) && d.recipientPhone))
            .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
        );
        setLoading(false);
      },
      (err) => {
        console.error('Failed to load sent documents:', err);
        setLoading(false);
      }
    );

    const unsubReceived = onSnapshot(
      query(collection(db, 'documents'), where('recipientEmail', '==', lower)),
      (snap) => {
        const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as SignatureRecord);
        setReceived(all.filter((d) => d.status === 'pending').sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)));
        setSignedByMe(all.filter(isSigned).sort((a, b) => toMillis(b.signedAt) - toMillis(a.signedAt)));
      },
      (err) => console.warn('Failed to load documents awaiting signature:', err)
    );

    // Documents several people sign, where this user is one of them.
    const unsubShared = onSnapshot(
      query(collection(db, 'documents'), where('signerEmails', 'array-contains', lower)),
      (snap) => setShared(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as SignatureRecord)),
      (err) => console.warn('Failed to load documents with several signers:', err)
    );

    return () => {
      unsubSent();
      unsubReceived();
      unsubShared();
    };
  }, [email]);

  return useMemo(() => {
    const mine = shared.map((r) => ({ r, me: signerByEmail(r, email) }));
    return {
      sent,
      received: [...received, ...mine.filter(({ r, me }) => me && canSignNow(r, me)).map(({ r }) => r)]
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)),
      // Their own signing date: the document's date is only set once everyone has signed.
      signedByMe: [...signedByMe, ...mine.filter(({ me }) => me?.status === 'signed').map(({ r, me }) => ({ ...r, signedAt: me!.signedAt }))]
        .sort((a, b) => toMillis(b.signedAt) - toMillis(a.signedAt)),
      loading,
    };
  }, [sent, received, signedByMe, shared, loading, email]);
};

/** Documents teammates (and the user) have shared with the team. */
export const useTeamDocuments = (teamId?: string) => {
  const [documents, setDocuments] = useState<SignatureRecord[]>([]);
  const [loading, setLoading] = useState(!!teamId);
  useEffect(() => {
    setDocuments([]);
    setLoading(!!teamId);
    if (!teamId) return;
    return onSnapshot(
      query(collection(db, 'documents'), where('teamId', '==', teamId)),
      (snap) => {
        setDocuments(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as SignatureRecord).filter((d) => !d.hiddenByOwner).sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)));
        setLoading(false);
      },
      (err) => {
        console.warn('Could not load the team\'s documents:', err);
        setDocuments([]); // For example, the user was just removed from the team.
        setLoading(false);
      }
    );
  }, [teamId]);
  return { documents, loading };
};

/**
 * The user's team and whether they are an admin of it (so may delete items shared with it). Follows the
 * membership itself, not just the profile, so shared items leave the screen as soon as someone is removed.
 */
export const useMyTeam = (profileTeamId?: string, uid?: string): { teamId?: string; isTeamAdmin: boolean } => {
  const [role, setRole] = useState<string | null>(null);
  const [removedFrom, setRemovedFrom] = useState<string | null>(null);
  useEffect(() => {
    setRole(null);
    setRemovedFrom(null);
    if (!profileTeamId || !uid) return;
    return onSnapshot(
      doc(db, 'teams', profileTeamId, 'members', uid),
      (snap) => {
        setRole(snap.get('role') ?? null);
        if (!snap.metadata.fromCache && !snap.exists()) setRemovedFrom(profileTeamId);
      },
      (err) => {
        setRole(null);
        if (err.code === 'permission-denied') setRemovedFrom(profileTeamId);
      }
    );
  }, [profileTeamId, uid]);
  return { teamId: profileTeamId && removedFrom !== profileTeamId ? profileTeamId : undefined, isTeamAdmin: role === 'admin' };
};

/** Shares an item with the team, or stops. Asks before sharing. Returns false if the user changed their mind. */
export const setShared = async (kind: 'documents' | 'templates', id: string, name: string, teamId: string | null): Promise<boolean> => {
  if (teamId && !window.confirm(`Share "${name}" with your team? Everyone on the team will be able to open and use it. You can stop sharing at any time.`)) return false;
  try {
    await updateDoc(doc(db, kind, id), teamId ? { teamId, sharedAt: serverTimestamp() } : { teamId: deleteField(), sharedAt: deleteField() });
    toast.success(teamId ? 'Shared with your team' : 'Only you can see this now');
    return true;
  } catch (err) {
    console.error('Could not change sharing:', err);
    toast.error("Couldn't change sharing. Please try again.");
    return false;
  }
};

/** Asks first, then stops a document that isn't complete. */
export const cancelSentDocument = async (r: SignatureRecord) => {
  if (!window.confirm(`Cancel "${r.name}"? Nobody will be able to sign it after this, and it can't be undone.`)) return;
  try {
    await httpsCallable(functions, 'cancelDocument')({ documentId: r.id });
    toast.success('Document cancelled');
  } catch (err: any) {
    toast.error(err?.message || "Couldn't cancel the document. Please try again.");
  }
};

/**
 * Asks first, then removes a document the user sent. A signed one belongs to the signer too, so it
 * is only taken off the sender's lists. Returns false if the user changed their mind.
 */
export const removeSentDocument = async (r: SignatureRecord): Promise<boolean> => {
  // Once anyone has signed, it's their record too: it can only be taken off the sender's lists.
  const signed = isSigned(r) || signedCount(r) > 0;
  if (signed && r.status === 'pending') {
    toast.info('Someone has already signed this. Cancel it first, then you can remove it from your list.');
    return false;
  }
  const question = signed
    ? `Remove "${r.name}" from your documents? Anyone who signed it will still have their copy.`
    : `Delete "${r.name}" sent to ${contactOf(r)}? The signing link will stop working.`;
  if (!window.confirm(question)) return false;
  const ref = doc(db, 'documents', r.id);
  if (signed) await updateDoc(ref, { hiddenByOwner: true });
  else await deleteDoc(ref);
  toast.success(signed ? 'Document removed from your list' : 'Document deleted');
  return true;
};

export const sendReminder = async (r: SignatureRecord, signer?: DocumentSigner) => {
  if (r.signers) {
    try {
      const { data } = await httpsCallable<unknown, { reminded: number; failed: number }>(functions, 'remindSigners')({ documentId: r.id, signerId: signer?.id });
      if (data.reminded) toast.success(data.reminded === 1 ? 'Reminder sent' : `${data.reminded} reminders sent`);
      if (data.failed) toast.error(`${data.failed} reminder(s) couldn't be sent. Try sharing the link instead.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not send the reminder. Try sharing the link instead.');
    }
    return;
  }
  try {
    await httpsCallable(functions, isWhatsApp(r) ? 'sendWhatsAppInvite' : 'sendAgreementInvite')({ documentId: r.id });
    toast.success(`Reminder sent to ${contactOf(r)}`);
  } catch {
    toast.error('Could not send the reminder. Try sharing the link instead.');
  }
};

/** Signing counts as opening, so documents signed before open-tracking existed still read correctly. */
const isOpened = (r: SignatureRecord) => !!r.viewedAt || isSigned(r) || r.deliveryStatus === 'read';

/** Compact Sent → Opened → Signed tracker for list rows. */
export const SigningProgress = ({ record }: { record: SignatureRecord }) => {
  if (isCancelled(record)) return <p className="text-xs font-semibold text-slate-500">Cancelled</p>;
  if (record.signers) {
    const done = signedCount(record);
    const total = record.signers.length;
    return (
      <div className="flex items-center gap-2" role="img" aria-label={`${done} of ${total} signed`}>
        <span className="flex gap-0.5">
          {record.signers.map((s) => (
            <span key={s.id} title={`${signerName(s)}: ${s.status === 'signed' ? 'signed' : 'not signed yet'}`} className={`h-1.5 w-5 rounded-full ${s.status === 'signed' ? 'bg-emerald-500' : 'bg-slate-200'}`} />
          ))}
        </span>
        <span className={`text-[11px] font-semibold ${done === total ? 'text-emerald-700' : 'text-slate-600'}`}>{done} of {total} signed</span>
      </div>
    );
  }
  const steps = [
    { label: 'Sent', done: true },
    { label: 'Opened', done: isOpened(record) },
    { label: 'Signed', done: isSigned(record) },
  ];
  return (
    <ol className="flex items-center gap-1" aria-label="Signing progress">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-center gap-1">
          {i > 0 && <span className={`h-px w-3 sm:w-5 ${s.done ? 'bg-[#0A66C2]' : 'bg-slate-200'}`} aria-hidden />}
          <span
            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
              s.done
                ? s.label === 'Signed'
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-blue-50 text-[#0A66C2]'
                : 'bg-slate-50 text-slate-400'
            }`}
          >
            {s.done && <Check className="h-2.5 w-2.5" />}
            {s.label}
          </span>
        </li>
      ))}
    </ol>
  );
};

const DELIVERY_EVENTS: { key: keyof SignatureRecord; status: string; label: string }[] = [
  { key: 'deliveredAt', status: 'delivered', label: 'Delivered on WhatsApp' },
  { key: 'readAt', status: 'read', label: 'Read on WhatsApp' },
];

const signerState = (r: SignatureRecord, s: DocumentSigner) => {
  if (s.status === 'signed') return `Signed ${formatDateTime(s.signedAt) ?? ''}`;
  if (isCancelled(r)) return 'Not signed';
  if (!canSignNow(r, s)) return 'Waiting for their turn';
  if (s.deliveryStatus === 'failed') return "The invitation couldn't be sent";
  return s.viewedAt ? 'Opened, not signed yet' : 'Invited, not opened yet';
};

/** Everyone signing a document, in order, with where each of them is. */
export const SignerList = ({ record, actions }: { record: SignatureRecord; actions?: (s: DocumentSigner) => ReactNode }) => (
  <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200">
    {record.signers?.map((s, i) => (
      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${s.status === 'signed' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
            {s.status === 'signed' ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">{signerName(s)}</p>
            {s.name && <p className="truncate text-xs text-slate-500">{signerContact(s)}</p>}
            <p className={`text-xs ${s.status === 'signed' ? 'text-emerald-700' : s.deliveryStatus === 'failed' && canSignNow(record, s) ? 'text-rose-600' : 'text-slate-500'}`}>{signerState(record, s)}</p>
          </div>
        </div>
        {actions?.(s)}
      </li>
    ))}
  </ol>
);

/** The audit trail: every event Endorse records for a sent document, oldest first. */
export const SigningRecord = ({ record }: { record: SignatureRecord }) => {
  const signed = isSigned(record);
  const whatsapp = isWhatsApp(record);
  const failed = whatsapp && record.deliveryStatus === 'failed';
  if (record.signers) return <SignerList record={record} />;

  const rows: { label: string; at: string | null; done: boolean; tone?: 'error' | 'success' }[] = [
    { label: `Sent to ${displayName(record)} by ${whatsapp ? 'WhatsApp' : 'email'}`, at: formatDateTime(record.createdAt), done: true },
  ];
  if (failed) rows.push({ label: "WhatsApp message couldn't be delivered", at: null, done: true, tone: 'error' });
  if (whatsapp) {
    for (const e of DELIVERY_EVENTS) {
      if (record[e.key] || record.deliveryStatus === e.status) {
        rows.push({ label: e.label, at: formatDateTime(record[e.key]), done: true });
      }
    }
  }
  rows.push(
    record.viewedAt
      ? { label: whatsapp ? 'Opened after verifying their WhatsApp code' : `Opened by ${displayName(record)}`, at: formatDateTime(record.viewedAt), done: true }
      : { label: signed ? 'Opened' : 'Not opened yet', at: null, done: signed }
  );
  rows.push(
    signed
      ? { label: `Signed by ${displayName(record)}`, at: formatDateTime(record.signedAt), done: true, tone: 'success' }
      : { label: 'Waiting for signature', at: null, done: false }
  );

  return (
    <ol className="relative space-y-3">
      {rows.map((row, i) => (
        <li key={i} className="relative flex items-start justify-between gap-3 pl-5 text-xs">
          {i < rows.length - 1 && <span className="absolute left-[3px] top-3 h-[calc(100%+0.25rem)] w-px bg-slate-200" aria-hidden />}
          <span
            className={`absolute left-0 top-1 h-2 w-2 rounded-full ${
              row.tone === 'error' ? 'bg-rose-500'
                : row.tone === 'success' ? 'bg-emerald-500'
                : row.done ? 'bg-[#0A66C2]'
                : 'border border-slate-300 bg-white'
            }`}
          />
          <span className={row.done ? 'text-slate-700' : 'text-slate-400'}>{row.label}</span>
          {row.at && <span className="shrink-0 text-slate-400">{row.at}</span>}
        </li>
      ))}
    </ol>
  );
};
