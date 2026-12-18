export const ADMIN_EMAILS = ["bankoleebenezer111@gmail.com", "omakaoe@gmail.com", "ayindeenny112@gmail.com"];

// Admin rights require the admin address to be *verified*: anyone can create an email/password
// account for an address they don't own, so an unverified claim on an admin email proves nothing.
export function isVerifiedAdmin(auth: { token: { email?: string; email_verified?: boolean } } | undefined): boolean {
  return !!auth?.token.email && auth.token.email_verified === true && ADMIN_EMAILS.includes(auth.token.email);
}
