import * as nodemailer from "nodemailer";

/** Sender used with Resend. Its domain must be verified in the Resend dashboard. */
const DEFAULT_SENDER = "noreply@use-endorse.com";

export interface MailConfig {
  provider: "resend" | "gmail";
  /** Address that goes in the From header. */
  sender: string;
  user: string;
  pass: string;
}

/**
 * Sends through Resend when RESEND_API_KEY is set (from EMAIL_FROM, or the default sender),
 * otherwise through the Gmail account in GMAIL_EMAIL / GMAIL_PASSWORD.
 */
export function mailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const resendKey = env.RESEND_API_KEY?.trim();
  if (resendKey) {
    return {
      provider: "resend",
      sender: env.EMAIL_FROM?.trim() || DEFAULT_SENDER,
      user: "resend",
      pass: resendKey,
    };
  }
  const gmail = env.GMAIL_EMAIL?.trim() || "";
  return { provider: "gmail", sender: gmail, user: gmail, pass: env.GMAIL_PASSWORD || "" };
}

export function senderAddress(): string {
  return mailConfig().sender;
}

let transporter: nodemailer.Transporter | null = null;

export function getTransporter(): nodemailer.Transporter {
  if (!transporter) {
    const { provider, user, pass } = mailConfig();
    if (!user || !pass) {
      console.warn("Warning: set RESEND_API_KEY, or GMAIL_EMAIL and GMAIL_PASSWORD. Email features will fail.");
    }
    transporter = nodemailer.createTransport({
      ...(provider === "resend"
        ? { host: "smtp.resend.com", port: 465, secure: true }
        : { service: "gmail" }),
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
    });
  }
  return transporter;
}
