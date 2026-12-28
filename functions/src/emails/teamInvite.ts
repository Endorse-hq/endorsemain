/**
 * The email someone gets when a team admin invites them (sent by inviteTeamMember).
 * Laid out with tables and inline styles because Outlook and Gmail ignore most other CSS.
 */
import { siteUrl } from "../environment";

export interface TeamInviteEmail {
  inviterName?: string;
  inviterEmail?: string;
  teamName?: string;
  inviteeEmail: string;
  role: "admin" | "member";
  inviteLink: string;
}

const SITE_URL = siteUrl();
// PNG, because Gmail and Outlook don't show SVG images.
const LOGO_URL = `${SITE_URL}/icon-192.png`;
const FONT = "Inter, 'Segoe UI', Helvetica, Arial, sans-serif";

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
}[c] as string));

/** Names are typed by users: keep them on one line and a sensible length. */
const cleanName = (value?: string): string => {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
};

export function teamInviteEmail(invite: TeamInviteEmail): { subject: string; html: string; text: string } {
  const inviter = cleanName(invite.inviterName) || invite.inviterEmail || "A team admin";
  const team = cleanName(invite.teamName);
  const showEmail = !!invite.inviterEmail && invite.inviterEmail !== inviter;
  const access = invite.role === "admin"
    ? "Admin: you can work with the team and invite other people."
    : "Member: you can work with the team.";

  const subject = `${inviter} invited you to join ${team || "their team"} on Endorse`;
  const intro = "Endorse is where teams prepare, send and sign documents online.";
  const next = "Create a free account or log in, and you'll be added to the team.";

  const e = {
    inviter: escapeHtml(inviter),
    inviterEmail: escapeHtml(invite.inviterEmail || ""),
    team: escapeHtml(team),
    invitee: escapeHtml(invite.inviteeEmail),
    link: escapeHtml(invite.inviteLink),
  };
  const teamHtml = team ? `<strong>${e.team}</strong>` : "their team";
  const p = `margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:25px;color:#334155;`;
  const small = `margin:0 0 12px;font-family:${FONT};font-size:13px;line-height:20px;color:#64748b;`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;">
<div style="display:none;max-height:0;overflow:hidden;">${next}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f5f9" style="background-color:#f1f5f9;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
<tr><td style="padding:24px 28px 20px;border-bottom:1px solid #e2e8f0;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td><img src="${LOGO_URL}" width="48" height="48" alt="" style="display:block;border:0;"></td>
<td style="padding-left:10px;font-family:${FONT};font-size:21px;font-weight:bold;color:#0A66C2;">Endorse</td>
</tr></table>
</td></tr>
<tr><td style="padding:32px 28px 20px;">
<h1 style="margin:0 0 18px;font-family:${FONT};font-size:24px;line-height:32px;font-weight:bold;color:#0f172a;">Join ${e.team || "your team"} on Endorse</h1>
<p style="${p}"><strong>${e.inviter}</strong>${showEmail ? ` (${e.inviterEmail})` : ""} has invited you to join ${teamHtml}. ${intro}</p>
<p style="${p}"><strong>Your role</strong><br>${access}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0;"><tr>
<td align="center" bgcolor="#0A66C2" style="border-radius:8px;"><a href="${e.link}" style="display:inline-block;padding:14px 32px;font-family:${FONT};font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;">Join the team</a></td>
</tr></table>
<p style="${p}">${next} Use <strong>${e.invitee}</strong>, because the invitation only works with this address.</p>
</td></tr>
<tr><td style="padding:20px 28px;border-top:1px solid #e2e8f0;">
<p style="${small}">Button not working? Copy this link into your browser:<br><a href="${e.link}" style="color:#0A66C2;word-break:break-all;">${e.link}</a></p>
<p style="${small}margin-bottom:0;">If you weren't expecting this invitation, you can ignore this email.</p>
</td></tr>
</table>
<p style="margin:20px 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:#64748b;">Sent by Endorse because ${e.inviter} invited ${e.invitee}.<br><a href="${SITE_URL}" style="color:#64748b;">use-endorse.com</a></p>
</td></tr>
</table>
</body>
</html>`;

  const text = [
    `${inviter}${showEmail ? ` (${invite.inviterEmail})` : ""} has invited you to join ${team ? team : "their team"}. ${intro}`,
    `Your role - ${access}`,
    `Join the team:\n${invite.inviteLink}`,
    `${next} Use ${invite.inviteeEmail}, because the invitation only works with this address.`,
    "If you weren't expecting this invitation, you can ignore this email.",
    `Endorse\n${SITE_URL}`,
  ].join("\n\n");

  return { subject, html, text };
}
