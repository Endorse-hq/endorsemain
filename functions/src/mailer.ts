import * as nodemailer from "nodemailer";
import addressparser = require("nodemailer/lib/addressparser");
import { blockedRecipients, isStaging } from "./environment";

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

/** Every address an email would go to, however it was written. */
const recipientsOf = (mail: nodemailer.SendMailOptions): string[] =>
  [mail.to, mail.cc, mail.bcc].flat().flatMap((r) => {
    if (!r) return [];
    return typeof r === "string" ? addressparser(r, { flatten: true }).map((a) => a.address) : [r.address];
  });

/** On staging, only approved testers can be emailed, and every subject says it's a test. */
const limitToTesters = (inner: nodemailer.Transporter): nodemailer.Transporter => {
  const send = inner.sendMail.bind(inner);
  inner.sendMail = (async (mail: nodemailer.SendMailOptions) => {
    const recipients = recipientsOf(mail);
    if (!recipients.length || blockedRecipients(recipients).length) {
      console.warn("Staging blocked an email: every recipient must be in EMAIL_ALLOWLIST.");
      throw new Error("Staging can only email approved testers (EMAIL_ALLOWLIST).");
    }
    return send({ ...mail, subject: `[TEST] ${mail.subject ?? ""}` });
  }) as typeof inner.sendMail;
  return inner;
};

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
    if (isStaging()) transporter = limitToTesters(transporter);
  }
  return transporter;
}
