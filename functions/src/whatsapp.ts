import axios from "axios";

const GRAPH_VERSION = "v27.0"; // Meta retires versions after about two years.

// Names and languages must match the approved templates in WhatsApp Manager.
const template = (name: string | undefined, fallback: string) => name?.trim() || fallback;
const inviteTemplate = () => template(process.env.WHATSAPP_INVITE_TEMPLATE, "document_signing_invite");
const codeTemplate = () => template(process.env.WHATSAPP_CODE_TEMPLATE, "signing_code");
const templateLanguage = () => template(process.env.WHATSAPP_TEMPLATE_LANGUAGE, "en_US");

/** Meta rejects template values that are empty or contain line breaks, tabs or long runs of spaces. */
export function templateText(value: unknown, fallback: string, max = 200): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim() || fallback;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const textParam = (text: string) => ({ type: "text", text });

export function invitePayload(o: { signerName?: unknown; senderName?: unknown; documentName?: unknown; link: string }) {
  return {
    type: "template",
    template: {
      name: inviteTemplate(),
      language: { code: templateLanguage() },
      components: [{
        type: "body",
        parameters: [
          textParam(templateText(o.signerName, "there")),
          textParam(templateText(o.senderName, "Someone")),
          textParam(templateText(o.documentName, "a document")),
          textParam(o.link),
        ],
      }],
    },
  };
}

/** An authentication template with a "copy code" button: the code goes in the body and in the button. */
export function codePayload(code: string) {
  return {
    type: "template",
    template: {
      name: codeTemplate(),
      language: { code: templateLanguage() },
      components: [
        { type: "body", parameters: [textParam(code)] },
        { type: "button", sub_type: "url", index: "0", parameters: [textParam(code)] },
      ],
    },
  };
}

/** Sends a message and returns Meta's message ID, which later delivery updates refer to. */
export async function sendWhatsAppMessage(
  accessToken: string,
  phoneNumberId: string,
  toPhone: string,
  payload: Record<string, unknown>
): Promise<string | null> {
  const res = await axios.post(
    `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`,
    { messaging_product: "whatsapp", to: toPhone, ...payload },
    { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15_000 }
  );
  return res.data?.messages?.[0]?.id ?? null;
}

/** Meta's error details, safe to log: no access token, phone number or code. */
export function whatsAppErrorSummary(err: any): string {
  const e = err?.response?.data?.error;
  return e ? `Meta error ${e.code}: ${e.message}` : String(err?.message || err);
}

const ORDER = ["pending", "sent", "delivered", "read", "viewed"];

/** Whether a delivery update moves a document forward. Meta can send updates late or out of order. */
export function advancesDelivery(current: string | undefined, next: string): boolean {
  if (next === "failed") return !current || current === "pending" || current === "sent";
  if (!["sent", "delivered", "read"].includes(next)) return false;
  return ORDER.indexOf(next) > ORDER.indexOf(current || "pending");
}
