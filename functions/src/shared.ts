/** Helpers used by index.ts and signing.ts. Nothing here is a Cloud Function. */
import * as admin from "firebase-admin";
import { HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { senderAddress } from "./mailer";
import { isVerifiedAdmin } from "./admins";
import { hasPaidAccess, teamHasBusiness } from "./entitlements";

export const gmailEmail = defineSecret("GMAIL_EMAIL");
export const gmailPassword = defineSecret("GMAIL_PASSWORD");
export const whatsappAccessToken = defineSecret("WHATSAPP_ACCESS_TOKEN");
export const whatsappPhoneNumberId = defineSecret("WHATSAPP_PHONE_NUMBER_ID");

export const APP_URL = (process.env.FUNCTIONS_EMULATOR === "true" && process.env.APP_URL) || "https://use-endorse.com"; // e-ndorse.online must keep working for links already sent


/** Free documents before a plan is needed. Must match src/lib/plan.ts in the website. */
export const FREE_DOCUMENT_LIMIT = 3;

// Escapes user-controlled strings before they're interpolated into HTML email
// bodies, since filenames/display names are attacker-controlled input.
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[c] as string));
}

// Per-user daily cap on emails/messages the app sends on someone's behalf, so a compromised or
// malicious account can't use our Gmail / WhatsApp sender to spam people.
export const DAILY_SEND_LIMIT = 50;
export async function consumeSendQuota(uid: string, count = 1): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const ref = admin.firestore().collection("send_quota").doc(`${uid}_${day}`);
  await admin.firestore().runTransaction(async (tx) => {
    const used = ((await tx.get(ref)).data()?.count as number) || 0;
    if (used + count > DAILY_SEND_LIMIT) {
      throw new HttpsError("resource-exhausted", `Daily sending limit reached (${DAILY_SEND_LIMIT}). Please try again tomorrow.`);
    }
    tx.set(ref, { count: used + count, uid, day, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  });
}

export const emailShell = (inner: string, logo = `${APP_URL}/favicon.svg`) => `
  <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 10px; background-color: #ffffff;">
    <div style="margin-bottom: 20px;"><img src="${logo}" alt="${logo.startsWith("cid:") ? "" : "Endorse"}" ${logo.startsWith("cid:") ? 'height="48"' : 'width="44"'} /></div>
    ${inner}
    <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 24px 0 12px;" />
    <p style="font-size: 12px; color: #94a3b8;">Sent with Endorse &middot; use-endorse.com</p>
  </div>`;

export const emailButton = (href: string, label: string, color = "#0A66C2") =>
  `<p style="margin: 28px 0;"><a href="${href}" style="background-color: ${color}; color: #ffffff; padding: 12px 26px; text-decoration: none; font-weight: bold; border-radius: 8px; display: inline-block; font-size: 15px;">${label}</a></p>`;

export function requestContext(raw: any): { ip: string; userAgent: string } {
  const headers = raw?.headers || {};
  const forwarded = String(headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = String(headers["x-real-ip"] || "").trim() || forwarded || raw?.ip || raw?.socket?.remoteAddress || "unknown";
  const userAgent = String(headers["user-agent"] || "unknown").slice(0, 500);
  return { ip, userAgent };
}

/** JSON with sorted keys and timestamps as milliseconds, so the same data always hashes the same. */
export function canonicalJson(value: any): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof admin.firestore.Timestamp) return JSON.stringify(value.toMillis());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export const auditEntry = (type: string, request: any, extra: Record<string, unknown> = {}) => {
  const { ip, userAgent } = requestContext(request.rawRequest);
  return {
    type,
    at: admin.firestore.FieldValue.serverTimestamp(),
    ip,
    userAgent,
    uid: request.auth?.uid ?? null,
    email: request.auth?.token?.email ?? null,
    ...extra,
  };
};

export function getWhatsAppCredentials() {
  try {
    return { token: whatsappAccessToken.value(), phoneId: whatsappPhoneNumberId.value() };
  } catch (e) {
    return { token: process.env.WHATSAPP_ACCESS_TOKEN || "", phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || "" };
  }
}


/** Uses one free document unless the user has paid access. Call before any write in the transaction. */
export async function claimCredit(tx: admin.firestore.Transaction, auth: { uid: string; token: any }) {
  const userRef = admin.firestore().collection("users").doc(auth.uid);
  const data = (await tx.get(userRef)).data();
  const paid = isVerifiedAdmin(auth) || (await hasPaidAccess(auth.uid, data, (ref) => tx.get(ref)));
  const used = Number(data?.freeDocsUsed || 0);
  if (!paid) {
    if (used >= FREE_DOCUMENT_LIMIT) {
      throw new HttpsError("resource-exhausted", `You've used your ${FREE_DOCUMENT_LIMIT} free documents. Upgrade to keep signing and sending.`);
    }
    tx.set(userRef, { freeDocsUsed: used + 1 }, { merge: true });
  }
  const freeUsed = paid ? used : used + 1;
  return { paid, freeUsed, freeLimit: FREE_DOCUMENT_LIMIT, remaining: paid ? null : FREE_DOCUMENT_LIMIT - freeUsed };
}

/** The sender's logo and colour, for paid accounts that set them under Settings > Branding. */
async function brandingOf(ownerUid: unknown): Promise<{ color: string; logo: { content: Buffer; type: string } | null } | null> {
  if (typeof ownerUid !== "string" || !ownerUid) return null;
  try {
    const user = (await admin.firestore().collection("users").doc(ownerUid).get()).data();
    if (!user?.branding) return null;
    const teamPlan = user.plan === "business" && (await hasPaidAccess(ownerUid, user));
    // Their own Business plan, their team's, or an Endorse admin.
    if (!teamPlan && !(await teamHasBusiness({ ownerId: ownerUid }))) return null;
    const color = /^#[0-9a-f]{6}$/i.test(user.branding.primaryColor) ? user.branding.primaryColor : "#0A66C2";
    const logo = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(user.branding.logoUrl || ""));
    return { color, logo: logo ? { content: Buffer.from(logo[2], "base64"), type: logo[1] } : null };
  } catch (err: any) {
    console.warn("Could not load the sender's branding:", err?.message);
    return null; // The invitation matters more than its colours.
  }
}

/** The "please sign" email, ready for sendMail. */
export async function signingInviteEmail(documentId: string, d: admin.firestore.DocumentData, to: { name: string; email: string }) {
  const link = `${APP_URL}/sign/${documentId}`;
  const senderName = String(d.senderName || d.adminName || d.ownerEmail);
  const message = typeof d.message === "string" ? d.message.slice(0, 1000) : "";
  const brand = await brandingOf(d.ownerUid);
  const html = emailShell(`
        <p style="font-size: 15px; color: #0f172a;">Hi${to.name ? ` <strong>${escapeHtml(to.name)}</strong>` : ""},</p>
        <p style="font-size: 15px; color: #334155; line-height: 1.6;"><strong>${escapeHtml(senderName)}</strong> (${escapeHtml(d.ownerEmail)}) has asked you to review and sign:</p>
        <div style="background-color: #f8fafc; border-left: 4px solid ${brand?.color ?? "#FFC83D"}; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
          <p style="margin: 0; font-weight: bold; color: #0f172a;">${escapeHtml(d.name)}</p>
        </div>
        ${message ? `<p style="font-size: 14px; color: #475569; line-height: 1.6; white-space: pre-line;"><em>&ldquo;${escapeHtml(message)}&rdquo;</em></p>` : ""}
        ${emailButton(link, "Review &amp; sign", brand?.color)}
        <p style="font-size: 13px; color: #64748b;">You'll be asked to sign in or create a free Endorse account using <strong>${escapeHtml(to.email)}</strong>.</p>
      `, brand?.logo ? "cid:sender-logo" : undefined);
  return {
    from: `"${senderName.replace(/["\r\n]/g, "")} via Endorse" <${senderAddress()}>`,
    replyTo: d.ownerEmail,
    to: to.email,
    subject: `${senderName} sent you "${d.name}" to sign`,
    text: `Hi${to.name ? ` ${to.name}` : ""},\n\n${senderName} (${d.ownerEmail}) has asked you to review and sign "${d.name}".${message ? `\n\nTheir note:\n${message}` : ""}\n\nOpen the document:\n${link}\n\nSign in or create a free Endorse account with ${to.email} to sign it.\n\nEndorse`,
    html,
    // Mail apps block pictures written into the page, so the logo travels as an attachment.
    ...(brand?.logo ? { attachments: [{ filename: "logo", cid: "sender-logo", content: brand.logo.content, contentType: brand.logo.type }] } : {}),
  };
}
