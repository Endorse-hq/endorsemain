/**
 * One document signed by several people. Everything here is written by the server only: the sender
 * creates the document through createSharedDocument, and each signer signs through submitSignature,
 * so nobody can change another signer's data. Documents with a single signer keep their older shape
 * (recipientEmail / recipientPhone) and are handled in index.ts.
 *
 * documents/{id}: signers[], signerEmails[], signingOrder, fields[], signedCount
 * documents/{id}/signatures/{signerId}: what that person signed
 */
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { getTransporter, senderAddress } from "./mailer";
import { isVerifiedAdmin } from "./admins";
import { invitePayload, sendWhatsAppMessage, whatsAppErrorSummary } from "./whatsapp";
import {
  APP_URL, auditEntry, canonicalJson, claimCredit, consumeSendQuota, emailButton, emailShell, escapeHtml,
  getWhatsAppCredentials, signingInviteEmail, whatsappAccessToken, whatsappPhoneNumberId, gmailEmail, gmailPassword,
} from "./shared";

export interface Signer {
  id: string;
  name: string;
  channel: "email" | "whatsapp";
  email?: string;
  phone?: string;
  status: "pending" | "signed";
  signedAt?: admin.firestore.Timestamp;
  viewedAt?: admin.firestore.Timestamp;
  invitedAt?: admin.firestore.Timestamp;
  deliveryStatus?: string;
  whatsappMessageId?: string | null;
  uid?: string;
}

interface Field { id: string; signerId: string; type: string; page: number; x: number; y: number; scale: number }

type Doc = admin.firestore.DocumentData;
const MAX_SIGNERS = 10;
const FIELD_TYPES = ["signature", "initials", "name", "date", "text"];
const IMAGE = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=]+$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_SIGNATURE_BYTES = 700_000; // Firestore documents can hold 1 MiB.

export const isMultiSigner = (d: Doc | undefined): boolean => Array.isArray(d?.signers);
export const signerContact = (s: Signer) => s.email || s.phone || "";
export const signerLabel = (s: Signer) => s.name || signerContact(s);

/** Which signer this account is, by verified email or by the code confirmed on WhatsApp. */
export function signerFor(auth: any, documentId: string, d: Doc): Signer | null {
  if (!auth || !isMultiSigner(d)) return null;
  const token = auth.token ?? {};
  const signers = d.signers as Signer[];
  if (token.signerType === "whatsapp") {
    return token.documentId === documentId ? signers.find((s) => s.id === token.signerId && s.channel === "whatsapp") ?? null : null;
  }
  const email = token.email_verified ? String(token.email || "").toLowerCase() : "";
  return email ? signers.find((s) => s.email === email) ?? null : null;
}

/** In order mode, only the first person who hasn't signed can sign. */
export function canSignNow(d: Doc, signerId: string): boolean {
  const signers = d.signers as Signer[];
  if (d.status !== "pending" || signers.find((s) => s.id === signerId)?.status !== "pending") return false;
  return d.signingOrder !== "sequence" || signers.find((s) => s.status === "pending")?.id === signerId;
}

/** SHA-256 of the document, who signed it and everything they added. Version 1 covers single-signer documents. */
export function multiSignerHash(documentId: string, d: Doc, signatures: Record<string, Doc | undefined>): string {
  return crypto.createHash("sha256").update(canonicalJson({
    v: 2,
    id: documentId,
    name: d.name ?? "",
    content: d.pdfBase64 || d.renderedHtml || "",
    signingOrder: d.signingOrder,
    fields: d.fields ?? [],
    signers: (d.signers as Signer[]).map((s) => ({
      id: s.id,
      name: s.name,
      contact: signerContact(s),
      uid: s.uid ?? "",
      signedAt: s.signedAt ?? null,
      signatureData: signatures[s.id]?.signature_data ?? "",
      signaturePositions: signatures[s.id]?.signature_positions ?? [],
    })),
  })).digest("hex");
}

const bad = (message: string) => new HttpsError("invalid-argument", message);
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const within = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;

export function parseSigners(input: unknown): Signer[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > MAX_SIGNERS) throw bad(`Add between 2 and ${MAX_SIGNERS} signers.`);
  const seen = new Set<string>();
  return input.map((raw, i) => {
    const channel = raw?.channel === "whatsapp" ? "whatsapp" as const : "email" as const;
    const email = String(raw?.email ?? "").trim().toLowerCase();
    const digits = String(raw?.phone ?? "").replace(/\D/g, "");
    if (channel === "email" && (!EMAIL.test(email) || email.length > 254)) throw bad(`Signer ${i + 1} needs a valid email address.`);
    if (channel === "whatsapp" && !/^\d{8,15}$/.test(digits)) throw bad(`Signer ${i + 1} needs a WhatsApp number with its country code.`);
    const contact = channel === "email" ? email : `+${digits}`;
    if (seen.has(contact)) throw bad(`${contact} is on the list twice. Each person can sign once.`);
    seen.add(contact);
    return {
      id: `s${i + 1}`,
      name: text(raw?.name, 120),
      channel,
      ...(channel === "email" ? { email } : { phone: contact, deliveryStatus: "pending" }),
      status: "pending" as const,
    };
  });
}

export function parseFields(input: unknown, signers: Signer[]): Field[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > 200) throw bad("Too many fields.");
  return input.map((f, i) => {
    const signer = signers[f?.signerIndex];
    if (!signer || !FIELD_TYPES.includes(f.type) || !Number.isInteger(f.page) || !within(f.page, 1, 5000) ||
      !within(f.x, 0, 100) || !within(f.y, 0, 100) || !within(f.scale, 0.1, 5)) throw bad("One of the fields isn't valid. Remove it and place it again.");
    return { id: `f${i + 1}`, signerId: signer.id, type: f.type, page: f.page, x: f.x, y: f.y, scale: f.scale };
  });
}

/** Checks what a signer sent. Assigned fields keep the place the sender gave them. */
export function parsePositions(input: unknown, assigned: Field[]): Doc[] {
  if (!Array.isArray(input) || input.length > 200) throw bad("Too many fields.");
  const items = input.map((p, i) => {
    const field = assigned.find((f) => f.id === p?.fieldId);
    if (assigned.length && !field) throw new HttpsError("permission-denied", "You can only fill in your own fields.");
    const place = field ?? p;
    if (!place || !FIELD_TYPES.includes(place.type) || !Number.isInteger(place.page) || !within(place.page, 1, 5000) ||
      !within(place.x, 0, 100) || !within(place.y, 0, 100) || !within(place.scale, 0.1, 5)) throw bad("One of your fields isn't valid. Remove it and place it again.");
    const image = place.type === "signature" || place.type === "initials";
    if (typeof p.data !== "string" || (image ? !IMAGE.test(p.data) : p.data.length > 500)) throw bad("One of your fields isn't valid. Remove it and place it again.");
    return {
      id: field?.id ?? `p${i + 1}`, type: place.type, page: place.page, x: place.x, y: place.y, scale: place.scale, data: p.data,
      ...(field ? { fieldId: field.id } : {}),
    };
  });
  const missing = assigned.filter((f) => !items.some((p) => p.id === f.id && p.data.trim()));
  if (missing.length) throw new HttpsError("failed-precondition", "Fill in all of your fields before you finish.");
  if (new Set(items.map((p) => p.id)).size !== items.length) throw bad("A field was filled in twice.");
  return items;
}

/** Changes one signer inside the list without losing a change someone else makes at the same moment. */
async function patchSigner(ref: admin.firestore.DocumentReference, signerId: string, patch: Partial<Signer>, messageId?: string | null) {
  await admin.firestore().runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (!d || !isMultiSigner(d)) return;
    tx.update(ref, {
      signers: (d.signers as Signer[]).map((s) => (s.id === signerId ? { ...s, ...patch } : s)),
      ...(messageId ? { whatsappMessageIds: admin.firestore.FieldValue.arrayUnion(messageId) } : {}),
    });
  });
}

export const markSignerViewed = async (ref: admin.firestore.DocumentReference, signer: Signer) => {
  if (!signer.viewedAt) await patchSigner(ref, signer.id, { viewedAt: admin.firestore.Timestamp.now() });
};

/** Emails or messages one signer their link. Returns false, and marks it on the document, if it couldn't be sent. */
async function inviteSigner(ref: admin.firestore.DocumentReference, d: Doc, signer: Signer): Promise<boolean> {
  const now = admin.firestore.Timestamp.now();
  try {
    let messageId: string | null = null;
    if (signer.channel === "email") {
      await getTransporter().sendMail(await signingInviteEmail(ref.id, d, { name: signer.name, email: signer.email! }));
    } else {
      const { token, phoneId } = getWhatsAppCredentials();
      if (token && phoneId) {
        messageId = await sendWhatsAppMessage(token, phoneId, signer.phone!.replace(/\D/g, ""), invitePayload({
          signerName: signer.name, senderName: d.senderName || d.ownerEmail, documentName: d.name,
          link: `${APP_URL}/sign/${ref.id}/verify?signer=${signer.id}`,
        }));
      } else if (process.env.FUNCTIONS_EMULATOR === "true") {
        console.log(`[LOCAL TEST] WhatsApp invite for ${signer.phone}: ${APP_URL}/sign/${ref.id}/verify?signer=${signer.id}`);
      } else throw new Error("WhatsApp messaging isn't configured on the server.");
    }
    await patchSigner(ref, signer.id, { invitedAt: now, deliveryStatus: "sent", ...(messageId ? { whatsappMessageId: messageId } : {}) }, messageId);
    return true;
  } catch (err) {
    console.error(`Could not invite a signer (${signer.channel}):`, whatsAppErrorSummary(err));
    await patchSigner(ref, signer.id, { invitedAt: now, deliveryStatus: "failed" });
    return false;
  }
}

const sendingSecrets = { secrets: [gmailEmail, gmailPassword, whatsappAccessToken, whatsappPhoneNumberId], cors: true };

export const createSharedDocument = onCall(sendingSecrets, async (request) => {
  const ownerEmail = request.auth?.token.email;
  if (!request.auth || !ownerEmail) throw new HttpsError("unauthenticated", "User must be logged in.");
  const input = (request.data ?? {}) as Record<string, any>;

  const name = text(input.name, 200) || "Untitled document";
  const { pdfBase64, renderedHtml } = input;
  const isPdf = typeof pdfBase64 === "string";
  if (isPdf ? !pdfBase64.startsWith("data:application/pdf;base64,") : typeof renderedHtml !== "string" || !renderedHtml.trim()) throw bad("Choose a document to send.");
  if ((isPdf ? pdfBase64 : renderedHtml).length > 830_000) throw bad("This document is too large to send. Please use a smaller file.");
  const signers = parseSigners(input.signers);
  const fields = isPdf ? parseFields(input.fields, signers) : [];
  const signingOrder = input.signingOrder === "sequence" ? "sequence" : "any";
  const comments = Array.isArray(input.comments) ? input.comments.slice(0, 50) : [];

  const invited = signingOrder === "sequence" ? signers.slice(0, 1) : signers;
  await consumeSendQuota(request.auth.uid, invited.length);

  const db = admin.firestore();
  const ref = db.collection("documents").doc();
  const stamp = admin.firestore.FieldValue.serverTimestamp();
  const d: Doc = {
    name, category: "signature_request", message: text(input.message, 1000),
    ...(isPdf ? { pdfBase64 } : { renderedHtml }),
    status: "pending", ownerEmail, ownerUid: request.auth.uid, senderName: text(input.senderName, 120) || ownerEmail,
    signers, signerEmails: signers.flatMap((s) => (s.email ? [s.email] : [])), signingOrder, fields, signedCount: 0,
  };
  // The document and its one credit are saved together, so neither can exist without the other.
  const credit = await db.runTransaction(async (tx) => {
    const result = await claimCredit(tx, request.auth!);
    tx.set(ref, { ...d, creditOk: true, createdAt: stamp, updatedAt: stamp });
    tx.set(ref.collection("audit").doc(), auditEntry("created", request, { channel: "several signers" }));
    for (const c of comments) {
      if (!text(c?.text, 2000) || !Number.isInteger(c.page) || !within(c.x, 0, 100) || !within(c.y, 0, 100)) continue;
      tx.set(ref.collection("comments").doc(), {
        text: text(c.text, 2000), page: c.page, x: c.x, y: c.y, authorUid: request.auth!.uid, authorName: text(c.authorName, 120), createdAt: stamp,
      });
    }
    return result;
  });

  const delivered = await Promise.all(invited.map((s) => inviteSigner(ref, d, s)));
  return {
    documentId: ref.id,
    credit,
    signers: signers.map((s, i) => ({ id: s.id, name: s.name, channel: s.channel, contact: signerContact(s), invited: i < invited.length, delivered: !!delivered[i] })),
  };
});

const loadDocument = async (documentId: unknown) => {
  if (typeof documentId !== "string" || !documentId || documentId.includes("/")) throw bad("Missing documentId.");
  const ref = admin.firestore().collection("documents").doc(documentId);
  return ref;
};

const mail = async (to: string, subject: string, paragraph: string, link: string, label: string) => {
  try {
    await getTransporter().sendMail({
      from: `"Endorse" <${senderAddress()}>`, to, subject,
      text: `${paragraph}\n\n${label}:\n${link}\n\nEndorse`,
      html: emailShell(`<p style="font-size: 15px; color: #334155; line-height: 1.6;">${escapeHtml(paragraph)}</p>${emailButton(link, label)}`),
    });
  } catch (err: any) {
    console.error("Could not send a signing update:", err?.message);
  }
};

export const submitSignature = onCall(sendingSecrets, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to sign this document.");
  const input = (request.data ?? {}) as Record<string, any>;
  const ref = await loadDocument(input.documentId);
  const db = admin.firestore();

  const result = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (!d || !isMultiSigner(d)) throw new HttpsError("not-found", "Document not found.");
    const signer = signerFor(request.auth, ref.id, d);
    if (!signer) throw new HttpsError("permission-denied", "This document wasn't sent to you.");
    if (d.status === "cancelled") throw new HttpsError("failed-precondition", "The sender cancelled this document, so it can't be signed.");
    if (signer.status === "signed") throw new HttpsError("already-exists", "You've already signed this document.");
    if (!canSignNow(d, signer.id)) throw new HttpsError("failed-precondition", "It isn't your turn to sign yet. We'll let you know when it is.");

    const positions = parsePositions(input.signature_positions ?? [], ((d.fields ?? []) as Field[]).filter((f) => f.signerId === signer.id));
    const signatureData = typeof input.signature_data === "string" && IMAGE.test(input.signature_data)
      ? input.signature_data
      : positions.find((p) => p.type === "signature" || p.type === "initials")?.data;
    if (!signatureData) throw bad("Add your signature before you finish.");
    if (d.pdfBase64 && !positions.some((p) => p.type === "signature" || p.type === "initials")) throw bad("Place your signature on the document before you finish.");
    if (JSON.stringify(positions).length + signatureData.length > MAX_SIGNATURE_BYTES) throw bad("Your signature image is too large. Draw or type it instead.");

    const now = admin.firestore.Timestamp.now();
    const signers = (d.signers as Signer[]).map((s) => (s.id === signer.id
      ? { ...s, status: "signed" as const, signedAt: now, viewedAt: s.viewedAt ?? now, uid: request.auth!.uid } : s));
    const complete = signers.every((s) => s.status === "signed");
    const signature = { signerId: signer.id, signature_data: signatureData, signature_positions: positions, signedAt: now };

    let hash: string | null = null;
    if (complete) {
      const others = await tx.get(ref.collection("signatures"));
      const all: Record<string, Doc> = Object.fromEntries(others.docs.map((s) => [s.id, s.data()]));
      hash = multiSignerHash(ref.id, { ...d, signers }, { ...all, [signer.id]: signature });
    }

    const who = { signerId: signer.id, signerName: signerLabel(signer) };
    tx.set(ref.collection("signatures").doc(signer.id), signature);
    tx.set(ref.collection("audit").doc(), { ...auditEntry("signed", request, who), at: now });
    if (hash) tx.set(ref.collection("audit").doc(), { ...auditEntry("sealed", request), uid: null, email: null, hash, algorithm: "SHA-256" });
    tx.update(ref, {
      signers,
      signedCount: signers.filter((s) => s.status === "signed").length,
      updatedAt: now,
      ...(complete ? { status: "completed", signedAt: now, documentHash: hash, sealedAt: now } : {}),
    });
    return { d: { ...d, signers } as Doc, signer, complete };
  });

  // The signature is saved. Nothing below can undo it.
  const { d, signer, complete } = result;
  const signers = d.signers as Signer[];
  const done = signers.filter((s) => s.status === "signed").length;
  const link = `${APP_URL}/sign/${ref.id}`;
  const jobs: Promise<unknown>[] = [
    mail(d.ownerEmail, complete ? `Everyone has signed "${d.name}"` : `${signerLabel(signer)} signed "${d.name}"`,
      `${signerLabel(signer)} (${signerContact(signer)}) signed "${d.name}". ${complete ? "Everyone has now signed, so the document is complete." : `${done} of ${signers.length} people have signed.`}`,
      `${APP_URL}/team?doc=${ref.id}`, complete ? "View signed document" : "View progress"),
  ];
  if (complete) {
    for (const s of signers) if (s.email && s.email !== d.ownerEmail) jobs.push(mail(s.email, `"${d.name}" is complete`, `Everyone has signed "${d.name}". You can view and download the final document.`, link, "View signed document"));
  } else {
    if (signer.email) jobs.push(mail(signer.email, `You signed "${d.name}"`, `Your signature on "${d.name}" was recorded. We'll email you when everyone has signed.`, link, "View document"));
    const next = d.signingOrder === "sequence" ? signers.find((s) => s.status === "pending") : undefined;
    if (next) jobs.push(inviteSigner(ref, d, next));
  }
  await Promise.all(jobs.map((j) => j.catch((err) => console.error("After signing:", err?.message))));
  return { complete };
});

const assertOwner = (request: CallableRequest, d: Doc | undefined): Doc => {
  if (!request.auth) throw new HttpsError("unauthenticated", "User must be logged in.");
  if (!d) throw new HttpsError("not-found", "Document not found.");
  if (d.ownerEmail !== request.auth.token.email && !isVerifiedAdmin(request.auth)) throw new HttpsError("permission-denied", "Only the sender can do this.");
  return d;
};

/** Reminds one signer, or everyone who can sign now. */
export const remindSigners = onCall(sendingSecrets, async (request) => {
  const ref = await loadDocument(request.data?.documentId);
  const d = assertOwner(request, (await ref.get()).data());
  if (!isMultiSigner(d)) throw new HttpsError("failed-precondition", "This document has one signer.");
  const wanted = request.data?.signerId;
  const signers = (d.signers as Signer[]).filter((s) => canSignNow(d, s.id) && (!wanted || s.id === wanted));
  if (!signers.length) throw new HttpsError("failed-precondition", "Nobody can be reminded right now.");
  await consumeSendQuota(request.auth!.uid, signers.length);
  const sent = await Promise.all(signers.map((s) => inviteSigner(ref, d, s)));
  return { reminded: sent.filter(Boolean).length, failed: sent.filter((ok) => !ok).length };
});

/** Stops a document that isn't complete. Works for documents with one signer or several. */
export const cancelDocument = onCall({ cors: true }, async (request) => {
  const ref = await loadDocument(request.data?.documentId);
  await admin.firestore().runTransaction(async (tx) => {
    const d = assertOwner(request, (await tx.get(ref)).data());
    if (d.status === "cancelled") return;
    if (d.status !== "pending") throw new HttpsError("failed-precondition", "This document is already signed, so it can't be cancelled.");
    const stamp = admin.firestore.FieldValue.serverTimestamp();
    tx.update(ref, { status: "cancelled", cancelledAt: stamp, updatedAt: stamp });
    tx.set(ref.collection("audit").doc(), auditEntry("cancelled", request));
  });
  return { success: true };
});
