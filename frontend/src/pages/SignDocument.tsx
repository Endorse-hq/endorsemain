import { useState, useEffect, useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { fieldBox } from '@/components/agreements/FieldPlacer';
import { toPng } from '@/lib/blogImage';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, updateDoc, serverTimestamp, getDoc, Timestamp } from 'firebase/firestore';
import { db, functions } from '@/components/client';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { PDFViewer, PlacedItem } from '@/components/esign/PDFViewer';
import SignatureModal from '@/components/SignatureModal';
import { Logo } from '@/components/Logo';
import { sanitizeHtml, signingDocumentId } from '@/components/agreements/signingUtils';
import { DocumentTools } from '@/components/esign/DocumentTools';
import { useViewerState, useDocumentComments } from '@/components/esign/viewerTools';

import { SignedDocumentView } from '@/components/agreements/SignedDocumentView';
import {
  type AssignedField, type DocumentSigner, type SignatureRecord, SignerList,
  canSignNow, contactOf, displayName, formatDateTime, signedCount, signerByEmail, signerName,
} from '@/components/agreements/documentTracking';
import { type SignerSignature, downloadSignedDocument, loadSignatures, signedPdf } from '@/lib/signedDocument';
import { useAuth } from '@/components/AuthContext';
import { getAuth } from 'firebase/auth';

// We import icons just for this dashboard to match the requested design exactly.
import { 
  PenTool, Type, Stamp, Calendar, User, UserSquare, UserCircle, 
  Mail, Briefcase, FileText,
  Download, Printer, MoreVertical, ChevronDown, CheckCircle2, Loader2
} from 'lucide-react';

const SignDocument = () => {
  const { id: rawId } = useParams<{ id: string }>();
  // Links pasted into messaging apps can pick up stray characters; document IDs are letters and numbers only.
  const id = signingDocumentId(rawId) || undefined;
  const navigate = useNavigate();
  const { user, userProfile, loading: authLoading } = useAuth();
  const auth = getAuth();

  // Which signer a WhatsApp link was for, so they can be sent back to confirm their number.
  const [searchParams] = useSearchParams();
  const linkSigner = searchParams.get('signer')?.match(/^s\d{1,2}/)?.[0];
  const verifyPath = `/sign/${id}/verify${linkSigner ? `?signer=${linkSigner}` : ''}`;

  // Several signers: who this is, what the others added, and the fields the sender gave this person.
  const [me, setMe] = useState<DocumentSigner | null>(null);
  const [otherSignatures, setOtherSignatures] = useState<SignerSignature[]>([]);
  const [filled, setFilled] = useState<Record<string, string>>({});
  const [signingField, setSigningField] = useState<string | null>(null);
  const [textField, setTextField] = useState<{ id: string; type: string; value: string } | null>(null);

  const [loading, setLoading] = useState(true);
  const [documentData, setDocumentData] = useState<any>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);

  const [signature, setSignature] = useState<string | null>(null);
  const [initials, setInitials] = useState<string | null>(null);
  const [activeStampType, setActiveStampType] = useState<"signature" | "initials" | "name" | "date" | "text" | null>(null);

  const [placedItems, setPlacedItems] = useState<PlacedItem[]>([]);

  const [showSignatureModal, setShowSignatureModal] = useState<"signature" | "initials" | null>(null);
  const myFields: AssignedField[] = useMemo(
    () => (me ? ((documentData?.fields ?? []) as AssignedField[]).filter((f) => f.signerId === me.id) : []),
    [documentData?.fields, me]
  );
  const nextField = myFields.find((f) => !filled[f.id]?.trim());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  // The finished document, view only.
  const [isViewing, setIsViewing] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  // Phones: hide the bottom bar while typing, so it never sits over the field being edited.
  const [isTyping, setIsTyping] = useState(false);

  useEffect(() => {
    const isTextField = (el: EventTarget | null) =>
      el instanceof HTMLElement && (el.matches('input:not([type=checkbox]):not([type=radio]), textarea, select') || el.isContentEditable);
    const onFocusIn = (e: FocusEvent) => setIsTyping(isTextField(e.target));
    const onFocusOut = () => setIsTyping(false);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Summarize / search / pages / comments / zoom. Comments are shared with the sender in Firestore.
  const viewer = useViewerState();
  const { comments, addComment, deleteComment } = useDocumentComments(documentData ? id : null);
  const agreementHtml = useMemo(
    () => (documentData?.renderedHtml ? sanitizeHtml(documentData.renderedHtml) : ''),
    [documentData?.renderedHtml]
  );
  const agreementText = useMemo(() => {
    if (!agreementHtml) return '';
    return new DOMParser().parseFromString(agreementHtml, 'text/html').body.textContent ?? '';
  }, [agreementHtml]);
  const commenterName = user?.displayName || documentData?.recipientName || user?.email || 'Signer';

  useEffect(() => {
    const fetchDocument = async () => {
      if (!id || authLoading) return;

      // Email signers must be logged in with a verified address. WhatsApp signers are
      // signed in by the verify page with a per-document token (no email), so they pass.
      if (!user && linkSigner) {
        navigate(verifyPath, { replace: true });
        return;
      }
      if (!user || (user.email && !user.emailVerified)) {
        navigate(`/auth?redirect=${encodeURIComponent(`/sign/${id}`)}`, { replace: true });
        return;
      }

      try {
        const docRef = doc(db, "documents", id);
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
          const data = docSnap.data();
          setDocumentData(data);

          if (data.signers) {
            const record = { id, ...data } as SignatureRecord;
            const uid = auth.currentUser?.uid || '';
            const mine = signerByEmail(record, user.email)
              ?? record.signers!.find((s) => s.channel === 'whatsapp' && uid === `whatsapp-signer-${id}-${s.id}`) ?? null;
            setMe(mine);
            // Finished, cancelled, not their turn, or not a signer (the sender, a teammate): just show it.
            if (!mine || !canSignNow(record, mine)) {
              setIsViewing(true);
              setLoading(false);
              return;
            }
            import('@/lib/callable')
              .then(({ httpsCallable }) => httpsCallable(functions, 'recordDocumentEvent')({ documentId: id, type: 'opened' }))
              .catch((err) => console.warn('Could not record that the document was opened:', err));
            const own = (record.fields ?? []).filter((f) => f.signerId === mine.id);
            setFilled(Object.fromEntries(own.flatMap((f) =>
              f.type === 'date' ? [[f.id, new Date().toLocaleDateString()]] : f.type === 'name' ? [[f.id, mine.name || user.displayName || '']] : [])));
            // What the others already signed is drawn into the pages.
            if (data.pdfBase64) setPdfFile(await signedPdf(record));
            else setOtherSignatures(await loadSignatures(record));
            return;
          }

          if (data.status === 'cancelled') {
            setIsViewing(true);
            setLoading(false);
            return;
          }

          if (data.channel === 'whatsapp') {
            const currentUid = auth.currentUser?.uid || '';
            const expectedUid = `whatsapp-signer-${id}`;
            if (currentUid !== expectedUid) {
              navigate(verifyPath, { replace: true });
              return;
            }
          }

          if (data.status === 'completed' || data.status === 'signed') {
            setIsViewing(true);
            setLoading(false);
            return;
          }

          // Audit trail: the server records the open with the signer's IP address and user agent.
          import('@/lib/callable')
            .then(({ httpsCallable }) => httpsCallable(functions, 'recordDocumentEvent')({ documentId: id, type: 'opened' }))
            .catch((err) => console.warn('Could not record that the document was opened:', err));

          if (data.fileUrl) {
            const response = await fetch(data.fileUrl);
            const blob = await response.blob();
            const file = new File([blob], data.name || "document.pdf", { type: "application/pdf" });
            setPdfFile(file);
          } else if (data.pdfBase64) {
            const res = await fetch(data.pdfBase64);
            const blob = await res.blob();
            const file = new File([blob], data.name || "document.pdf", { type: "application/pdf" });
            setPdfFile(file);
          } else if (data.renderedHtml) {
            // HTML Agreement Template document
            setPdfFile(null);
          } else {
            toast.error("Document file not found.");
          }
        } else {
          toast.error("Document not found.");
          navigate('/');
        }
      } catch (error: any) {
        console.error("Error fetching document:", error);
        if (error?.code === 'permission-denied' && !auth.currentUser?.email) {
          // A WhatsApp session for a different document — verify for this one.
          navigate(verifyPath, { replace: true });
          return;
        } else if (error?.code === 'permission-denied') {
          toast.error(`This document wasn't sent to ${auth.currentUser?.email ?? 'this account'}. Sign in with the email address the invite was sent to.`);
        } else {
          toast.error("Failed to load document.");
        }
      } finally {
        setLoading(false);
      }
    };

    fetchDocument();
  }, [id, navigate, user, authLoading, linkSigner, verifyPath, auth]);

  const handleModalSave = (signatureData: string) => {
    const isInitials = showSignatureModal === "initials";
    if (isInitials) {
      setInitials(signatureData);
    } else {
      setSignature(signatureData);
    }
    if (myFields.length) {
      if (signingField) setFilled((prev) => ({ ...prev, [signingField]: signatureData }));
      setSigningField(null);
      setShowSignatureModal(null);
      return;
    }
    // Put it on the page straight away so the user sees it; the viewer takes it to the signing line.
    setPlacedItems(prev => [...prev, {
      id: Math.random().toString(36).substring(7),
      type: isInitials ? "initials" : "signature",
      data: signatureData,
      x: 50,
      y: 50,
      page: viewer.page,
      scale: 1,
      pending: true,
    }]);
    // At the top, so it never covers the finish button on phones. Text agreements have no place to move it to.
    if (pdfFile) toast.success(
      isInitials
        ? 'Initials added. To move them, click the right line or drag them.'
        : 'Signature added. To move it, click the right line or drag it.',
      { position: 'top-center' }
    );
    setShowSignatureModal(null);
  };

  const onItemPlace = (item: Omit<PlacedItem, "id">) => {
    const newItem: PlacedItem = {
      ...item,
      id: Math.random().toString(36).substring(7),
    };
    setPlacedItems(prev => [...prev, newItem]);
    setActiveStampType(null);
  };

  const onItemUpdate = (id: string, updates: Partial<PlacedItem>) => {
    setPlacedItems(prev => prev.map(item => item.id === id ? { ...item, ...updates } : item));
  };

  const onItemDelete = (id: string) => {
    setPlacedItems(prev => prev.filter(item => item.id !== id));
    toast.success('Item removed');
  };

  /** Fills in one of the fields the sender placed for this person. */
  const fillField = (fieldId: string) => {
    const field = myFields.find((f) => f.id === fieldId);
    if (!field) return;
    if (field.type === 'signature' || field.type === 'initials') {
      const saved = field.type === 'signature' ? signature : initials;
      if (saved && !filled[fieldId]) {
        setFilled((prev) => ({ ...prev, [fieldId]: saved }));
        return;
      }
      setSigningField(fieldId);
      setShowSignatureModal(field.type);
      return;
    }
    setTextField({ id: fieldId, type: field.type, value: filled[fieldId] ?? '' });
  };

  const goToNextField = () => {
    if (!nextField) return;
    viewer.setPage(nextField.page);
    fillField(nextField.id);
  };

  /** Several signers: the server checks whose turn it is and saves the signature. */
  const submitShared = async () => {
    // Uploaded pictures can be any type or size; everything is sent as a modest PNG.
    const tidy = async (type: string, data: string) => (type === 'signature' || type === 'initials' ? toPng(data, 800, 320) : data);
    const positions = myFields.length
      ? await Promise.all(myFields.map(async (f) => ({ fieldId: f.id, data: await tidy(f.type, filled[f.id]) })))
      : documentData.pdfBase64
        ? await Promise.all(placedItems.map(async ({ type, page, x, y, scale, data }) => ({ type, page, x, y, scale, data: await tidy(type, data) })))
        : [];
    const own = signature || initials;
    const { httpsCallable } = await import('@/lib/callable');
    await httpsCallable(functions, 'submitSignature')({
      documentId: id,
      signature_data: own ? await toPng(own, 800, 320) : undefined,
      signature_positions: positions,
    });
    const fresh = await getDoc(doc(db, 'documents', id!));
    setDocumentData(fresh.data());
    setMe((prev) => (fresh.data()?.signers as DocumentSigner[] | undefined)?.find((s) => s.id === prev?.id) ?? prev);
    setIsSuccess(true);
  };

  const handleCompleteSigning = async () => {
    if (me) {
      if (nextField) {
        goToNextField();
        return;
      }
      if (documentData?.pdfBase64 && !myFields.length && !placedItems.some((p) => p.type === 'signature' || p.type === 'initials')) {
        toast.error('Place your signature on the document first.');
        return;
      }
      setIsSubmitting(true);
      try {
        await submitShared();
      } catch (error: any) {
        console.error('Error signing document:', error);
        toast.error(error?.message || 'Failed to submit signature.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }
    if (placedItems.length === 0 && !signature && !initials) {
      toast.error("Please place at least one signature or initials on the document.");
      return;
    }

    setIsSubmitting(true);
    try {
      const signaturePayload = signature || initials || (placedItems.length > 0 ? placedItems[0].data : null);

      await updateDoc(doc(db, "documents", id!), {
        status: 'signed',
        signature_data: signaturePayload,
        signature_positions: placedItems,
        signedAt: serverTimestamp(),
      });

      const { httpsCallable } = await import('@/lib/callable');

      // Seal it: the server logs the signature (IP, user agent, signer) and stores a SHA-256 hash.
      try {
        await httpsCallable(functions, 'sealSignedDocument')({ documentId: id });
      } catch (sealErr) {
        console.warn("Could not seal the signed document:", sealErr);
      }

      // Email the signer a confirmation and let the sender know it's done
      try {
        const notifyFn = httpsCallable(functions, 'notifyAgreementSigned');
        await notifyFn({ documentId: id });
      } catch (notifyErr) {
        console.warn("Cloud function email notification notice:", notifyErr);
      }

      setDocumentData((prev: any) => ({
        ...prev,
        status: 'signed',
        signature_data: signaturePayload,
        signature_positions: placedItems,
        signedAt: Timestamp.now(),
      }));
      setIsSuccess(true);
      toast.success("Signed! The sender has been notified.");
    } catch (error) {
      console.error("Error signing document:", error);
      toast.error("Failed to submit signature.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasSigned = myFields.length ? !nextField : placedItems.length > 0 || !!signature || !!initials;

  if (loading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#0A66C2]" /></div>;

  if (isViewing) {
    const record = { ...documentData, id };
    const signedAt = formatDateTime(record.signedAt);
    const several: DocumentSigner[] | undefined = record.signers;
    const cancelled = record.status === 'cancelled';
    const complete = record.status === 'completed' || record.status === 'signed';
    const turn = several?.find((s) => s.status === 'pending');
    const banner = cancelled ? `${record.senderName || 'The sender'} cancelled this document, so it can't be signed.`
      : !several ? `Signed by ${displayName(record)}${signedAt ? ` on ${signedAt}` : ''}. This document is view only and can't be changed.`
      : complete ? `Everyone has signed${signedAt ? `. Completed on ${signedAt}` : ''}. This document is view only and can't be changed.`
      : me?.status === 'signed' ? `You've signed this. ${signedCount(record)} of ${several.length} people have signed so far.`
      : me ? `It isn't your turn to sign yet. We're waiting for ${turn ? signerName(turn) : 'someone else'}, and we'll send you a message when it's your turn.`
      : `${signedCount(record)} of ${several.length} people have signed so far.`;
    const handleDownload = async () => {
      setIsDownloading(true);
      try {
        await downloadSignedDocument(record, `${displayName(record)} (${contactOf(record)})`);
      } catch (err) {
        console.error('Could not download the signed document:', err);
        toast.error('Could not download the document. Please try again.');
      } finally {
        setIsDownloading(false);
      }
    };
    return (
      <div className="min-h-screen bg-[#f3f4f6]">
        <header className="sticky top-0 z-50 flex min-h-14 items-center justify-between gap-3 bg-[#0A66C2] px-3 py-2 shadow-md sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 shrink-0 items-center rounded-lg bg-white px-2 shadow-sm"><Logo className="h-7" /></span>
            <span className="truncate text-sm font-medium text-white">{record.name}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={handleDownload} disabled={isDownloading} className="flex min-h-[40px] items-center gap-2 rounded-full bg-[#FFC83D] px-4 text-sm font-bold text-slate-950 hover:bg-[#e6b435] disabled:opacity-60">
              {isDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download
            </button>
            {user?.email && (
              <button onClick={() => navigate('/dashboard')} className="hidden min-h-[40px] rounded-full border border-white/70 px-4 text-sm font-semibold text-white hover:bg-white/10 sm:block">
                Dashboard
              </button>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-4xl space-y-4 p-3 sm:p-8">
          <p className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${complete ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-slate-200 bg-white text-slate-700'}`}>
            {complete && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />}
            <span>{banner}</span>
          </p>
          {several && <div className="rounded-xl bg-white"><SignerList record={record} /></div>}
          <SignedDocumentView record={record} />
          {!several && !pdfFile && !record.pdfBase64 && !record.fileUrl && record.signature_data && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-8">
              <p className="mb-2 text-xs font-semibold text-slate-600">Signature</p>
              <img src={record.signature_data} alt={`Signature of ${displayName(record)}`} className="h-14 object-contain" />
            </div>
          )}
        </main>
      </div>
    );
  }

  if (isSuccess) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4 text-center bg-[#f3f4f6]">
        <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mb-4">
          <CheckCircle2 className="w-8 h-8 text-green-600" />
        </div>
        <h1 className="text-2xl font-bold mb-2">Document Signed Successfully!</h1>
        <p className="text-muted-foreground mb-6 max-w-md">Thank you for signing <strong>{documentData?.name}</strong>. {me && documentData?.status !== 'completed'
          ? `${signedCount(documentData)} of ${documentData.signers.length} people have signed. ${user?.email ? "We'll email you when everyone has." : 'Open your link again at any time to see the finished document.'}`
          : 'The sender has been notified.'}</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button className="min-h-[44px] bg-[#0A66C2] text-white hover:bg-[#08519c]" onClick={() => setIsViewing(true)}>View signed document</Button>
          {user?.email && <Button variant="outline" className="min-h-[44px]" onClick={() => navigate('/dashboard')}>Go to Dashboard</Button>}
        </div>
        {!user?.email && <p className="mt-4 text-sm text-muted-foreground">You can also close this page.</p>}
      </div>
    );
  }

  const activeStampData = (() => {
    switch (activeStampType) {
      case "signature": return signature;
      case "initials": return initials;
      case "name": return me?.name || userProfile?.displayName || documentData?.recipientName || userProfile?.email?.split("@")[0] || "Signer Name";
      case "date": return new Date().toLocaleDateString();
      case "text": return "";
      default: return null;
    }
  })();

  const handleToolClick = (toolId: string) => {
    if (toolId === 'signature') {
      if (!signature) {
        setShowSignatureModal('signature');
      } else {
        setActiveStampType(activeStampType === 'signature' ? null : 'signature');
      }
    } else if (toolId === 'initials') {
      if (!initials) {
        setShowSignatureModal('initials');
      } else {
        setActiveStampType(activeStampType === 'initials' ? null : 'initials');
      }
    } else {
      setActiveStampType(activeStampType === toolId ? null : toolId as any);
    }
  };

  const ToolButton = ({ id, icon: Icon, label, hasData, isActive, onClick, disabled }: any) => {
    return (
      <button
        disabled={disabled}
        className={`w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-all rounded-md group ${
          isActive 
            ? 'bg-blue-50/50 text-blue-700 font-medium' 
            : disabled 
              ? 'opacity-50 cursor-not-allowed text-gray-500' 
              : 'hover:bg-gray-100 text-gray-800'
        }`}
        onClick={onClick}
      >
        <Icon className={`w-4 h-4 ${isActive ? 'text-black' : 'text-gray-800 group-hover:text-black'}`} />
        <span>{label}</span>
        {hasData && (
          <div className="ml-auto w-2 h-2 rounded-full bg-green-500" title="Data provided"></div>
        )}
      </button>
    );
  };

  return (
    <div className="h-screen w-screen bg-[#f3f4f6] flex flex-col font-sans overflow-hidden">
      {/* Top Bar - Brand Color #0A66C2 */}
      <header className="bg-[#0A66C2] h-14 flex items-center justify-between gap-3 px-3 sm:px-6 shrink-0 z-50 shadow-md">
        <div className="flex min-w-0 items-center gap-3">
          {/* The logo's blue lettering needs a light backing on the blue bar. Not a link: signers stay on the document. */}
          <span className="flex h-9 shrink-0 items-center rounded-lg bg-white px-2 shadow-sm">
            <Logo className="h-7" />
          </span>
          <span className="truncate text-sm font-medium text-white/85">{documentData?.name}</span>
        </div>
        <div className="hidden items-center gap-3 md:flex">
          <button 
            onClick={handleCompleteSigning} 
            disabled={(!hasSigned && !myFields.length) || isSubmitting} 
            className="min-h-[40px] shrink-0 whitespace-nowrap px-4 sm:px-6 text-slate-950 bg-[#FFC83D] hover:bg-[#e6b435] disabled:opacity-50 text-sm font-extrabold rounded-full transition-all shadow-md flex items-center gap-2 cursor-pointer"
          >
            {isSubmitting ? "Submitting…" : nextField ? "Next field" : "Finish & submit"}
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Left Sidebar */}
        <div className={`${pdfFile && !myFields.length ? 'md:flex' : ''} hidden w-56 bg-white border-r border-gray-200 flex-col shrink-0 z-20 shadow-[2px_0_10px_rgba(0,0,0,0.02)]`}>
          <div className="px-5 py-4">
            <h2 className="text-[11px] font-bold text-gray-800 tracking-widest uppercase">Fields</h2>
          </div>
          
          <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-0.5 custom-scrollbar">
            {/* Primary Actions */}
            <ToolButton id="signature" icon={PenTool} label="Signature" hasData={!!signature} isActive={activeStampType === 'signature'} onClick={() => handleToolClick('signature')} />
            <ToolButton id="initials" icon={Type} label="Initial" hasData={!!initials} isActive={activeStampType === 'initials'} onClick={() => handleToolClick('initials')} />
            <ToolButton id="stamp" icon={Stamp} label="Stamp" disabled={true} onClick={() => {}} />
            <ToolButton id="date" icon={Calendar} label="Date Signed" hasData={true} isActive={activeStampType === 'date'} onClick={() => handleToolClick('date')} />
            
            <div className="h-px bg-gray-100 my-2 mx-4" />
            
            {/* Identity Details */}
            <ToolButton id="name" icon={User} label="Name" hasData={true} isActive={activeStampType === 'name'} onClick={() => handleToolClick('name')} />
            <ToolButton id="firstname" icon={UserSquare} label="First Name" disabled={true} onClick={() => {}} />
            <ToolButton id="lastname" icon={UserCircle} label="Last Name" disabled={true} onClick={() => {}} />
            <ToolButton id="email" icon={Mail} label="Email Address" disabled={true} onClick={() => {}} />
            <ToolButton id="company" icon={Briefcase} label="Company" disabled={true} onClick={() => {}} />
            <ToolButton id="title" icon={FileText} label="Title" disabled={true} onClick={() => {}} />
            
            <div className="h-px bg-gray-100 my-2 mx-4" />
            
            {/* Text Inputs */}
            <ToolButton id="text" icon={Type} label="Text" hasData={true} isActive={activeStampType === 'text'} onClick={() => handleToolClick('text')} />
          </div>
        </div>

        {/* Main Document Area */}
        <main className="flex-1 relative bg-[#f4f4f4] overflow-hidden flex flex-col">
          <div className={`flex-1 overflow-auto p-2 sm:p-8 flex items-start justify-center custom-scrollbar ${pdfFile ? 'pb-44' : 'pb-28'} md:pb-8`}>
            {/* Document Container with realistic paper shadow */}
            <div className="bg-white mx-auto shadow-[0_2px_15px_-3px_rgba(0,0,0,0.1),0_10px_20px_-2px_rgba(0,0,0,0.05)] rounded-sm md:min-h-[800px] w-full max-w-4xl relative p-3 sm:p-8 md:p-12 border border-gray-200">
              {documentData?.message && (
                <div className="mb-6 rounded-lg border-l-4 border-[#FFC83D] bg-[#FFF8E1] p-4 text-sm text-gray-700">
                  <p className="mb-1 text-xs font-semibold text-gray-500">Note from {documentData.senderName || documentData.ownerEmail}</p>
                  <p className="whitespace-pre-line">{documentData.message}</p>
                </div>
              )}

              {documentData?.signers && signedCount(documentData) > 0 && (
                <p className="mb-4 text-sm text-slate-600">
                  Already signed by {(documentData.signers as DocumentSigner[]).filter((s) => s.status === 'signed').map(signerName).join(', ')}.
                </p>
              )}
              {myFields.length > 0 && (
                <p className="mb-4 rounded-lg bg-blue-50 px-4 py-3 text-sm text-slate-700">
                  {nextField ? `Tap each blue box to fill it in. ${myFields.filter((f) => !filled[f.id]?.trim()).length} left.` : 'All of your fields are filled in. Tap one to change it, or finish.'}
                </p>
              )}

              {pdfFile && <PDFViewer
                file={pdfFile}
                activeStamp={activeStampData && activeStampType ? { type: activeStampType, data: activeStampData } : null}
                placedItems={myFields.length ? myFields.map((f) => {
                  const data = filled[f.id];
                  return data?.trim()
                    ? { id: f.id, type: f.type, x: f.x, y: f.y, page: f.page, scale: f.scale, data }
                    : { id: f.id, type: 'stamp' as const, x: f.x, y: f.y, page: f.page, scale: f.scale, data: fieldBox(f.type, 'Tap to add', '#0A66C2') };
                }) : placedItems}
                readOnly={myFields.length > 0}
                onItemClick={myFields.length ? fillField : undefined}
                onItemPlace={onItemPlace}
                onItemUpdate={onItemUpdate}
                onItemDelete={onItemDelete}
                zoom={viewer.zoom}
                page={viewer.page}
                onPageChange={viewer.setPage}
                onDocumentLoad={viewer.setNumPages}
                searchQuery={viewer.panel === 'search' ? viewer.searchQuery : ''}
                comments={comments}
                activeCommentId={viewer.activeCommentId}
                onCommentClick={(cid) => {
                  viewer.setPanel('comments');
                  viewer.setActiveCommentId(cid);
                }}
                commentMode={viewer.commentMode}
                onCommentPlace={(pos) => {
                  viewer.setPendingComment(pos);
                  viewer.setCommentMode(false);
                }}
              />}

              {!pdfFile && documentData?.renderedHtml && (
                <div className="space-y-6" style={{ zoom: viewer.zoom }}>
                  {/* Agreement Header */}
                  <div className="border-b border-gray-200 pb-4 mb-6 flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-center">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-widest text-[#0A66C2] bg-blue-50 px-2.5 py-1 rounded-full">
                        Signature request
                      </span>
                      <h1 className="text-xl font-extrabold text-gray-900 mt-2">{documentData.name}</h1>
                    </div>
                    <div className="text-xs text-gray-500 sm:text-right">
                      <p className="font-bold text-gray-700">Status: Pending E-Sign</p>
                      <p>Recipient: {me ? signerName(me) : documentData.recipientName || documentData.studentName || documentData.recipientEmail}</p>
                    </div>
                  </div>

                  {/* Rendered Agreement Content */}
                  <div
                    className="prose prose-slate max-w-none text-sm text-gray-800 leading-relaxed font-sans"
                    dangerouslySetInnerHTML={{ __html: agreementHtml }}
                  />

                  {otherSignatures.length > 0 && (
                    <ul className="grid gap-6 border-t border-gray-200 pt-6 sm:grid-cols-2">
                      {otherSignatures.map((s) => (
                        <li key={s.signerId}>
                          <img src={s.signature_data} alt={`Signature of ${s.signer}`} className="h-12 object-contain" />
                          <p className="mt-1 border-t border-slate-300 pt-1 text-xs text-slate-600">{s.signer}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* E-Signature Placement Section */}
                  <div className="mt-12 pt-6 border-t-2 border-dashed border-gray-300">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-gray-700 mb-4 flex items-center gap-2">
                      <PenTool className="w-4 h-4 text-[#0A66C2]" />
                      Your signature
                    </h3>

                    {signature || initials ? (
                      <div className="p-4 bg-green-50 border border-green-200 rounded-lg flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-center gap-4">
                          <img src={signature || initials || ''} alt="Your signature" className="h-12 object-contain" />
                          <div>
                            <p className="text-xs font-bold text-green-900">Digital Signature Applied</p>
                            <p className="text-xs text-green-700">Tap "Finish &amp; submit" to send it back.</p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowSignatureModal('signature')}
                          className="min-h-[40px] text-sm border-green-300 text-green-800"
                        >
                          Change Signature
                        </Button>
                      </div>
                    ) : (
                      <div className="p-6 bg-blue-50/60 border-2 border-dashed border-[#0A66C2]/40 rounded-xl text-center space-y-3">
                        <p className="text-xs font-bold text-[#0A66C2]">Draw or Type Your Signature Below</p>
                        <Button
                          onClick={() => setShowSignatureModal('signature')}
                          className="min-h-[44px] bg-[#0A66C2] hover:bg-[#08519c] text-white font-extrabold text-sm px-6 rounded-full shadow-md"
                        >
                          <PenTool className="w-4 h-4 mr-2" />
                          Create & Place E-Signature
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
        
        {/* Right Sidebar: document tools */}
        <DocumentTools
          viewer={viewer}
          file={pdfFile}
          text={pdfFile ? undefined : agreementText}
          documentName={documentData?.name}
          comments={comments}
          onAddComment={(text, pos) => addComment({ text, ...pos, authorUid: user?.uid ?? '', authorName: commenterName })}
          onDeleteComment={deleteComment}
          canDeleteComment={(c) => c.authorUid === user?.uid}
        >
          <button
            className="flex flex-col items-center gap-1.5 group disabled:opacity-40"
            disabled={!pdfFile}
            onClick={() => {
              if (!pdfFile) return;
              const url = URL.createObjectURL(pdfFile);
              const a = document.createElement('a');
              a.href = url;
              a.download = pdfFile.name;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <div className="w-9 h-9 rounded-full hover:bg-gray-100 flex items-center justify-center transition-colors">
              <Download className="w-5 h-5 text-black" />
            </div>
            <span className="text-[10px] text-gray-700 group-hover:text-black">Download</span>
          </button>
          <button className="flex flex-col items-center gap-1.5 group" onClick={() => window.print()}>
            <div className="w-9 h-9 rounded-full hover:bg-gray-100 flex items-center justify-center transition-colors">
              <Printer className="w-5 h-5 text-black" />
            </div>
            <span className="text-[10px] text-gray-700 group-hover:text-black">Print</span>
          </button>
        </DocumentTools>
      </div>

      {/* Phones: a bar fixed to the bottom with the fields (PDF documents) and the finish button,
          so signers never have to scroll to find how to submit. Hidden while typing. */}
      <div
        className={`fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] backdrop-blur md:hidden ${isTyping ? 'hidden' : ''}`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {pdfFile && !myFields.length && (
          <nav className="flex justify-center gap-1.5 overflow-x-auto px-3 pt-2" aria-label="Fields">
            {([
              { id: 'signature', label: 'Signature', icon: PenTool, done: !!signature },
              { id: 'initials', label: 'Initial', icon: Type, done: !!initials },
              { id: 'date', label: 'Date', icon: Calendar, done: false },
              { id: 'name', label: 'Name', icon: User, done: false },
              { id: 'text', label: 'Text', icon: Type, done: false },
            ] as const).map((f) => {
              const active = activeStampType === f.id;
              return (
                <button
                  key={f.id}
                  onClick={() => handleToolClick(f.id)}
                  className={`relative flex min-h-[44px] min-w-[60px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-xs font-semibold transition-colors ${
                    active ? 'bg-[#0A66C2] text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  <f.icon className="h-4 w-4" />
                  {f.label}
                  {f.done && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500" />}
                </button>
              );
            })}
          </nav>
        )}

        <div className="flex items-center gap-3 px-3 py-2">
          <p className="min-w-0 flex-1 text-xs leading-tight text-slate-600" aria-live="polite">
            {hasSigned ? (
              <span className="flex items-center gap-1.5 font-semibold text-emerald-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" /> Signature added — ready to submit
              </span>
            ) : (
              nextField ? `${myFields.filter((f) => !filled[f.id]?.trim()).length} field(s) left to fill in` : 'Add your signature to finish'
            )}
          </p>
          <button
            onClick={() => (hasSigned || nextField ? handleCompleteSigning() : setShowSignatureModal('signature'))}
            disabled={isSubmitting}
            className={`flex min-h-[48px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-5 text-sm font-extrabold shadow-md transition-all disabled:opacity-60 ${
              hasSigned ? 'bg-[#FFC83D] text-slate-950 hover:bg-[#e6b435]' : 'bg-[#0A66C2] text-white hover:bg-[#08519c]'
            }`}
          >
            {isSubmitting ? (
              <><Loader2 className="h-4 w-4 animate-spin" /> Submitting…</>
            ) : hasSigned ? (
              'Finish & submit'
            ) : nextField ? (
              'Next field'
            ) : (
              <><PenTool className="h-4 w-4" /> Add signature</>
            )}
          </button>
        </div>
      </div>

      {/* Minimal Footer */}
      <footer className="hidden h-8 bg-white border-t border-gray-200 md:flex items-center justify-between px-6 text-[10px] text-gray-500 shrink-0 z-50">
        <div className="font-medium">
          <span className="flex items-center gap-1.5">Powered by <Logo className="h-4" /></span>
        </div>
        <div className="flex gap-4 items-center">
          <span className="cursor-pointer hover:text-gray-700 flex items-center gap-1">English (US) <ChevronDown className="w-3 h-3"/></span>
          <span className="cursor-pointer hover:text-gray-700 hidden sm:inline">Terms of Use</span>
          <span className="cursor-pointer hover:text-gray-700 hidden sm:inline">Privacy</span>
        </div>
        <div className="hidden md:block">
          Copyright © {new Date().getFullYear()} Endorse, Inc. All rights reserved
        </div>
      </footer>

      {showSignatureModal && (
        <SignatureModal
          document={{ id: id || 'temp', name: documentData?.name || 'Document', status: 'pending', signature_data: null, signature_type: null }}
          onClose={() => {
            setShowSignatureModal(null);
            setSigningField(null);
          }}
          onSave={handleModalSave}
          kind={showSignatureModal}
        />
      )}
      
      {textField && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setTextField(null)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="fill-field"
            className="w-full max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              setFilled((prev) => ({ ...prev, [textField.id]: textField.value.trim() }));
              setTextField(null);
            }}
          >
            <label id="fill-field" htmlFor="fill-field-input" className="block text-sm font-semibold text-slate-900">
              {textField.type === 'date' ? 'Date' : textField.type === 'name' ? 'Your name' : 'Your text'}
            </label>
            <Input id="fill-field-input" autoFocus maxLength={500} value={textField.value} onChange={(e) => setTextField({ ...textField, value: e.target.value })} className="h-11" />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setTextField(null)}>Cancel</Button>
              <Button type="submit" disabled={!textField.value.trim()} className="bg-[#0A66C2] text-white hover:bg-[#08519c]">Save</Button>
            </div>
          </form>
        </div>
      )}

      {/* Injecting some minimal css for the custom scrollbar in this view */}
      <style dangerouslySetInnerHTML={{__html: `
        .custom-scrollbar::-webkit-scrollbar {
          width: 8px;
          height: 8px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background-color: #d1d5db;
          border-radius: 20px;
          border: 2px solid transparent;
          background-clip: content-box;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background-color: #9ca3af;
        }
      `}} />
    </div>
  );
};

export default SignDocument;