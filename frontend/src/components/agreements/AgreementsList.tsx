import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { useAuth } from '@/components/AuthContext';
import { createDraft } from '@/lib/drafts';
import { downloadSignedDocument, originalPdf } from '@/lib/signedDocument';
import { SignedDocumentView } from './SignedDocumentView';
import type { AgreementTemplate } from './TemplateStudio';
import { sanitizeHtml, shareByEmailHref, shareByWhatsAppHref, signingLink } from './signingUtils';
import {
  type SignatureRecord,
  isSigned,
  contactOf,
  displayName,
  isWhatsApp,
  formatDate,
  useSignatureDocuments,
  sendReminder,
  SigningProgress,
  SigningRecord,
  removeSentDocument,
  type DocumentSigner,
  SignerList,
  canSignNow,
  cancelSentDocument,
  isCancelled,
  setShared,
  signedCount,
  statusText,
  useMyTeam,
  useTeamDocuments,
} from './documentTracking';
import { AuditTrail } from './AuditTrail';
import {
  FileText,
  Search,
  Clock,
  CheckCircle2,
  Copy,
  Send,
  Download,
  Eye,
  Trash2,
  Mail,
  MessageCircle,
  Plus,
  PenTool,
  ArrowRight,
  Pencil,
  X,
  Ban,
  Users,
} from 'lucide-react';

interface AgreementsListProps {
  onOpenTemplateStudio?: () => void;
  onOpenSendModal?: () => void;
  /** Opens a copy of a template agreement's text in the editor. */
  onEditText?: (copy: AgreementTemplate) => void;
}

export const AgreementsList: React.FC<AgreementsListProps> = ({ onOpenTemplateStudio, onOpenSendModal, onEditText }) => {
  const { user, userProfile } = useAuth();
  const navigate = useNavigate();
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const { sent, received, signedByMe, loading } = useSignatureDocuments(user?.email);
  // Mine, or everything shared with the team. Only offered to people who are in a team.
  const { teamId, isTeamAdmin } = useMyTeam(userProfile?.teamId, user?.uid);
  const { documents: teamDocuments, loading: teamLoading } = useTeamDocuments(teamId);
  const [searchParams, setSearchParams] = useSearchParams();
  const [scope, setScope] = useState<'mine' | 'team'>(searchParams.get('view') === 'team' ? 'team' : 'mine');
  const teamView = !!teamId && scope === 'team';
  const listed = teamView ? teamDocuments : sent;
  const isMine = (r: SignatureRecord) => r.ownerEmail === user?.email;
  const [filterStatus, setFilterStatus] = useState<'all' | 'pending' | 'signed'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewing, setViewing] = useState<SignatureRecord | null>(null);

  const senderName = userProfile?.displayName || userProfile?.name || user?.displayName || user?.email?.split('@')[0];

  // The dashboard links here with ?doc=<id> to open a document's full details.
  const docParam = searchParams.get('doc');
  useEffect(() => {
    if (!docParam || loading) return;
    const match = sent.find((r) => r.id === docParam);
    if (match) setViewing(match);
    searchParams.delete('doc');
    setSearchParams(searchParams, { replace: true });
  }, [docParam, loading, sent, searchParams, setSearchParams]);

  // Keep an open detail view in step with live updates (e.g. the recipient signs while it's open).
  const viewingLive = viewing ? listed.find((r) => r.id === viewing.id) ?? viewing : null;

  const copyLink = (r: SignatureRecord, s?: DocumentSigner) => {
    navigator.clipboard.writeText(signingLink(r.id, s ? s.channel : r.channel, s?.id));
    toast.success('Signing link copied');
  };

  const shareProps = (r: SignatureRecord, s?: DocumentSigner) =>
    s
      ? s.channel === 'whatsapp'
        ? { href: shareByWhatsAppHref({ phone: s.phone || '', recipientName: s.name, documentName: r.name, documentId: r.id, senderName, signerId: s.id }), target: '_blank', rel: 'noreferrer' }
        : { href: shareByEmailHref({ to: s.email || '', recipientName: s.name, documentName: r.name, documentId: r.id, senderName }) }
      : isWhatsApp(r)
      ? {
          href: shareByWhatsAppHref({ phone: r.recipientPhone || '', recipientName: r.recipientName, documentName: r.name, documentId: r.id, senderName }),
          target: '_blank',
          rel: 'noreferrer',
        }
      : { href: shareByEmailHref({ to: r.recipientEmail || '', recipientName: r.recipientName, documentName: r.name, documentId: r.id, senderName }) };

  const resendInvite = (r: SignatureRecord) => sendReminder(r);

  const signerActions = (r: SignatureRecord) => (s: DocumentSigner) =>
    isMine(r) && canSignNow(r, s) ? (
      <span className="flex gap-3 text-xs font-semibold text-[#0A66C2]">
        <button type="button" className="min-h-[32px] hover:underline" onClick={() => sendReminder(r, s)}>Remind</button>
        <button type="button" className="min-h-[32px] hover:underline" onClick={() => copyLink(r, s)}>Copy link</button>
        <a className="flex min-h-[32px] items-center hover:underline" {...shareProps(r, s)}>{s.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</a>
      </span>
    ) : null;

  const handleDelete = async (r: SignatureRecord) => {
    try {
      if (!(await removeSentDocument(r))) return;
      if (viewing?.id === r.id) setViewing(null);
    } catch {
      toast.error('Failed to delete document');
    }
  };

  const downloadSigned = async (r: SignatureRecord) => {
    try {
      await downloadSignedDocument(r, `${displayName(r)} (${contactOf(r)})`);
    } catch (err) {
      console.error(err);
      toast.error('Could not generate the signed PDF.');
    }
  };

  /**
   * The sent document never changes: a signed one is sealed, so its text and signature must stay as
   * they were. Editing starts a new copy without the signature, which can then be sent again.
   */
  const editCopy = async (r: SignatureRecord) => {
    if (copyingId || !user?.uid) return;
    setCopyingId(r.id);
    try {
      const file = await originalPdf(r);
      if (file) {
        const copy = new File([file], `${r.name.replace(/\.pdf$/i, '')} (copy).pdf`, { type: 'application/pdf' });
        const draftId = await createDraft(user.uid, copy);
        navigate(`/dashboard?draft=${draftId}`);
      } else if (r.renderedHtml && onEditText) {
        onEditText({ title: `${r.name} (copy)`, category: r.category || 'General', description: '', content: sanitizeHtml(r.renderedHtml), fields: [] });
      }
    } catch (err) {
      console.error('Could not make an editable copy:', err);
      toast.error("Couldn't make a copy to edit. Please try again.");
    } finally {
      setCopyingId(null);
    }
  };

  // Row actions, shared by the desktop table and the mobile cards (which use bigger touch targets).
  const renderActions = (r: SignatureRecord, size: string) => {
    const signed = isSigned(r);
    const pending = r.status === 'pending';
    const mine = isMine(r);
    const btn = `${size} p-0`;
    return (
      <>
        <Button size="sm" variant="ghost" title="View" aria-label="View" onClick={() => setViewing(r)} className={`${btn} text-slate-600 hover:text-[#0A66C2]`}>
          <Eye className="h-4 w-4" />
        </Button>
        {mine && pending && !r.signers && (
          <>
            <Button size="sm" variant="ghost" title="Copy signing link" aria-label="Copy signing link" onClick={() => copyLink(r)} className={`${btn} text-slate-600 hover:text-[#0A66C2]`}>
              <Copy className="h-4 w-4" />
            </Button>
            <Button asChild size="sm" variant="ghost" title={isWhatsApp(r) ? 'Share on WhatsApp' : 'Share via email'} className={`${btn} text-slate-600 hover:text-[#0A66C2]`}>
              <a {...shareProps(r)} aria-label={isWhatsApp(r) ? 'Share on WhatsApp' : 'Share via email'}>
                {isWhatsApp(r) ? <MessageCircle className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
              </a>
            </Button>
          </>
        )}
        {mine && pending && (
          <>
            <Button size="sm" variant="ghost" title="Send reminder" aria-label="Send reminder" onClick={() => resendInvite(r)} className={`${btn} text-amber-600 hover:bg-amber-50`}>
              <Send className="h-4 w-4" />
            </Button>
            <Button size="sm" variant="ghost" title="Cancel document" aria-label="Cancel document" onClick={() => cancelSentDocument(r)} className={`${btn} text-slate-600 hover:text-rose-600`}>
              <Ban className="h-4 w-4" />
            </Button>
          </>
        )}
        {mine && teamId && (
          <Button
            size="sm"
            variant="ghost"
            title={r.teamId ? 'Stop sharing with team' : 'Share with team'}
            aria-label={r.teamId ? 'Stop sharing with team' : 'Share with team'}
            onClick={() => setShared('documents', r.id, r.name, r.teamId ? null : teamId)}
            className={`${btn} ${r.teamId ? 'bg-blue-50 text-[#0A66C2]' : 'text-slate-600 hover:text-[#0A66C2]'}`}
          >
            <Users className="h-4 w-4" />
          </Button>
        )}
        {signed && (
          <Button size="sm" variant="ghost" title="Download signed PDF" aria-label="Download signed PDF" onClick={() => downloadSigned(r)} className={`${btn} text-emerald-600 hover:bg-emerald-50`}>
            <Download className="h-4 w-4" />
          </Button>
        )}
        <Button size="sm" variant="ghost" title="Edit a copy" aria-label="Edit a copy" disabled={copyingId === r.id} onClick={() => editCopy(r)} className={`${btn} text-slate-600 hover:text-[#0A66C2]`}>
          <Pencil className="h-4 w-4" />
        </Button>
        {(mine || (isTeamAdmin && !signed && signedCount(r) === 0)) && (
          <Button size="sm" variant="ghost" title="Delete" aria-label="Delete" onClick={() => handleDelete(r)} className={`${btn} text-rose-500 hover:bg-rose-50`}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </>
    );
  };

  const statusBadge = (r: SignatureRecord) =>
    isSigned(r) ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
        <CheckCircle2 className="h-3 w-3" /> Signed {formatDate(r.signedAt)}
      </span>
    ) : isCancelled(r) ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
        <Ban className="h-3 w-3" /> Cancelled
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
        <Clock className="h-3 w-3" /> Awaiting signature
      </span>
    );

  const filtered = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return listed.filter((r) => {
      const statusOk = filterStatus === 'all' || (filterStatus === 'signed' ? isSigned(r) : r.status === 'pending');
      const searchOk =
        !q ||
        r.name.toLowerCase().includes(q) ||
        contactOf(r).toLowerCase().includes(q) ||
        displayName(r).toLowerCase().includes(q);
      return statusOk && searchOk;
    });
  }, [listed, filterStatus, searchQuery]);

  const stats = {
    total: listed.length,
    pending: listed.filter((r) => r.status === 'pending').length,
    signed: listed.filter(isSigned).length,
  };

  return (
    <div className="space-y-6">
      {/* Waiting on me */}
      {received.length > 0 && (
        <div className="rounded-2xl border border-[#FFC83D] bg-[#FFF8E1] p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <PenTool className="h-4 w-4 text-[#0A66C2]" /> Waiting for your signature
          </h3>
          <ul className="mt-3 divide-y divide-[#FFE7A3]">
            {received.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{r.name}</p>
                  <p className="truncate text-xs text-slate-600">From {r.senderName || r.adminName || r.ownerEmail}</p>
                </div>
                <Button asChild size="sm" className="shrink-0 bg-[#0A66C2] text-xs text-white hover:bg-[#08519c]">
                  <Link to={`/sign/${r.id}`}>
                    Review &amp; sign <ArrowRight className="ml-1 h-3.5 w-3.5" />
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {teamId && (
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1" role="group" aria-label="Whose documents">
          {([{ id: 'mine', label: 'Mine' }, { id: 'team', label: 'Shared with team' }] as const).map((v) => (
            <button key={v.id} aria-pressed={scope === v.id} onClick={() => setScope(v.id)} className={`min-h-[40px] rounded-md px-4 text-sm font-semibold ${scope === v.id ? 'bg-[#0A66C2] text-white' : 'text-slate-600'}`}>
              {v.label}
            </button>
          ))}
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: teamView ? 'Shared' : 'Sent', value: stats.total, tone: 'text-slate-900' },
          { label: 'Awaiting signature', value: stats.pending, tone: 'text-amber-600' },
          { label: 'Signed', value: stats.signed, tone: 'text-emerald-600' },
        ].map((s) => (
          <div key={s.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">{s.label}</p>
            <p className={`mt-1 text-2xl font-bold ${s.tone}`}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
          {([
            { id: 'all', label: 'All' },
            { id: 'pending', label: 'Awaiting' },
            { id: 'signed', label: 'Signed' },
          ] as const).map((f) => (
            <button
              key={f.id}
              onClick={() => setFilterStatus(f.id)}
              className={`min-h-[40px] flex-1 rounded-md px-4 text-sm font-semibold transition-colors sm:flex-none ${
                filterStatus === f.id ? 'bg-white text-[#0A66C2] shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, email or document"
              className="h-10 pl-9 text-sm"
            />
          </div>
          {onOpenTemplateStudio && (
            <Button variant="outline" size="sm" className="h-10 text-sm" onClick={onOpenTemplateStudio}>
              <FileText className="mr-1.5 h-4 w-4" /> Templates
            </Button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {(teamView ? teamLoading : loading) ? (
          <div className="p-12 text-center text-sm text-slate-500">Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="space-y-3 p-12 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-[#0A66C2]">
              <Send className="h-5 w-5" />
            </div>
            <h3 className="text-base font-bold text-slate-800">
              {searchQuery || filterStatus !== 'all' ? 'Nothing matches' : teamView ? 'Nothing shared with your team yet' : 'No documents sent yet'}
            </h3>
            <p className="mx-auto max-w-sm text-xs text-slate-500">
              {searchQuery || filterStatus !== 'all'
                ? 'Try a different search or filter.'
                : teamView ? 'Go to Mine and use the people button on a document to share it. Your teammates can then open it here.'
                : 'Upload a PDF or pick a template, add who needs to sign, and Endorse emails them an invite.'}
            </p>
            {onOpenSendModal && !teamView && !searchQuery && filterStatus === 'all' && (
              <Button onClick={onOpenSendModal} className="mt-2 bg-[#0A66C2] text-xs font-bold text-white hover:bg-[#08519c]">
                <Plus className="mr-1.5 h-4 w-4" /> Send your first document
              </Button>
            )}
          </div>
        ) : (
          <>
          {/* Phones: one card per document */}
          <ul className="divide-y divide-slate-100 md:hidden">
            {filtered.map((r) => (
              <li key={r.id} className="space-y-2 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{r.name}</p>
                    <p className="flex items-center gap-1 truncate text-xs text-slate-500">
                      {isWhatsApp(r) && <MessageCircle className="h-3 w-3 shrink-0" />}
                      {displayName(r)}
                      {displayName(r) !== contactOf(r) && ` · ${contactOf(r)}`}
                    </p>
                  </div>
                  <span className="shrink-0 text-right text-xs text-slate-400">{teamView && <span className="block">{isMine(r) ? 'You' : r.senderName || r.ownerEmail}</span>}{formatDate(r.createdAt)}</span>
                </div>
                {!isCancelled(r) && <SigningProgress record={r} />}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {statusBadge(r)}
                  <div className="-mr-2 flex">{renderActions(r, 'h-10 w-10')}</div>
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] text-left text-sm text-slate-700">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Recipient</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Sent</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((r) => {
                  return (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="max-w-[220px] px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                          <span className="truncate font-semibold text-slate-900">{r.name}</span>
                        </div>
                        {teamView && <p className="mt-0.5 truncate text-xs text-slate-500">Shared by {isMine(r) ? 'you' : r.senderName || r.ownerEmail}</p>}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-slate-900">{displayName(r)}</div>
                        {displayName(r) !== contactOf(r) && (
                          <div className="flex items-center gap-1 text-xs text-slate-500">
                            {isWhatsApp(r) && <MessageCircle className="h-3 w-3" />}
                            {contactOf(r)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="space-y-1.5">
                          {statusBadge(r)}
                          {!isCancelled(r) && <SigningProgress record={r} />}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-slate-500">{formatDate(r.createdAt)}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right">{renderActions(r, 'h-8 w-8')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* Documents other people sent that this user has signed */}
      {signedByMe.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Documents you signed
          </h3>
          <ul className="mt-3 divide-y divide-slate-100">
            {signedByMe.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{r.name}</p>
                  <p className="truncate text-xs text-slate-600">
                    From {r.senderName || r.adminName || r.ownerEmail} · Signed {formatDate(r.signedAt)}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline" className="shrink-0 text-xs">
                  <Link to={`/sign/${r.id}`}><Eye className="mr-1.5 h-3.5 w-3.5" /> View</Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Detail modal */}
      {viewingLive && (
        <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-slate-900">{viewingLive.name}</h3>
                <p className="truncate text-xs text-slate-500">
                  {displayName(viewingLive)} · {statusText(viewingLive)}
                </p>
              </div>
              <button onClick={() => setViewing(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {viewingLive.signers && <SignerList record={viewingLive} actions={signerActions(viewingLive)} />}
              <SignedDocumentView record={viewingLive} />

              {viewingLive.signature_data && (
                <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <img src={viewingLive.signature_data} alt="Signature" className="h-12 object-contain" />
                  <div className="text-right text-xs text-slate-600">
                    <p className="font-bold text-slate-800">Signed by {displayName(viewingLive)}</p>
                    <p>{contactOf(viewingLive)}</p>
                  </div>
                </div>
              )}

              <div className="border-t border-slate-100 pt-4">
                <AuditTrail record={viewingLive} />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
              <div className="flex flex-wrap gap-2">
              {viewingLive.signers && !isSigned(viewingLive) && signedCount(viewingLive) > 0 && (
                <Button variant="outline" size="sm" className="text-xs" onClick={() => downloadSigned(viewingLive)}>
                  <Download className="mr-1.5 h-3.5 w-3.5" /> Download so far
                </Button>
              )}
              {isMine(viewingLive) && viewingLive.status === 'pending' && (
                <Button variant="outline" size="sm" className="text-xs text-rose-600" onClick={() => cancelSentDocument(viewingLive)}>
                  <Ban className="mr-1.5 h-3.5 w-3.5" /> Cancel document
                </Button>
              )}
              {!isSigned(viewingLive) ? isMine(viewingLive) && viewingLive.status === 'pending' && !viewingLive.signers && (
                <>
                  <Button variant="outline" size="sm" className="text-xs" onClick={() => copyLink(viewingLive)}>
                    <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy link
                  </Button>
                  <Button asChild variant="outline" size="sm" className="text-xs">
                    <a {...shareProps(viewingLive)}>
                      {isWhatsApp(viewingLive) ? <MessageCircle className="mr-1.5 h-3.5 w-3.5" /> : <Mail className="mr-1.5 h-3.5 w-3.5" />}
                      {isWhatsApp(viewingLive) ? 'Share on WhatsApp' : 'Share via email'}
                    </a>
                  </Button>
                </>
              ) : (
                <Button size="sm" className="bg-emerald-600 text-xs text-white hover:bg-emerald-700" onClick={() => downloadSigned(viewingLive)}>
                  <Download className="mr-1.5 h-3.5 w-3.5" /> Download signed PDF
                </Button>
              )}
                <Button
                  size="sm"
                  variant="outline"
                  className="text-xs"
                  disabled={copyingId === viewingLive.id}
                  title={isSigned(viewingLive) ? "The signed document can't change. This opens a new copy without the signature." : 'Opens a new copy you can change and send.'}
                  onClick={() => editCopy(viewingLive)}
                >
                  <Pencil className="mr-1.5 h-3.5 w-3.5" /> {copyingId === viewingLive.id ? 'Opening…' : 'Edit a copy'}
                </Button>
              </div>
              <Button size="sm" variant="ghost" className="text-xs" onClick={() => setViewing(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
