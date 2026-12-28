/**
 * Which copy of Endorse this is. With no settings it is the live site. The staging (test) copy sets:
 *
 *   APP_ENV=staging
 *   APP_URL          its own website address, used in emails and links
 *   EMAIL_ALLOWLIST  who it may email: addresses or @domains, separated by commas
 *
 * See docs/STAGING.md.
 */
type Env = Record<string, string | undefined>;

export const LIVE_PROJECT = "endorse-app";
const LIVE_URL = "https://use-endorse.com";
const LIVE_HOSTS = ["use-endorse.com", "www.use-endorse.com", "e-ndorse.online", "www.e-ndorse.online"];

export const isStaging = (env: Env = process.env): boolean => env.APP_ENV?.trim().toLowerCase() === "staging";

/** The website's address, without a trailing slash. Only staging can change it. */
export const siteUrl = (env: Env = process.env): string =>
  (isStaging(env) && env.APP_URL?.trim().replace(/\/+$/, "")) || LIVE_URL;

/**
 * Stops the server from starting if test and live settings are mixed, so testing can never touch
 * real customers. Called by server/app.js with the project the service account belongs to.
 */
export const assertSafeEnvironment = (projectId: string, env: Env = process.env): void => {
  const problems: string[] = [];
  if (!isStaging(env)) {
    if (projectId !== LIVE_PROJECT) problems.push(`the database is "${projectId}", so APP_ENV must be "staging"`);
  } else {
    if (projectId === LIVE_PROJECT) problems.push("FIREBASE_SERVICE_ACCOUNT is for the live database");
    let host = "";
    try {
      host = new URL(env.APP_URL?.trim() || "").hostname;
    } catch { /* reported below */ }
    if (!host) problems.push("APP_URL must be the staging website's full address");
    else if (LIVE_HOSTS.includes(host)) problems.push("APP_URL is the live website");
    if (env.POLAR_SERVER?.trim() === "production") problems.push("POLAR_SERVER must be \"sandbox\"");
    if (env.PAYSTACK_SECRET_KEY_LIVE?.trim()) problems.push("PAYSTACK_SECRET_KEY_LIVE must not be set");
    if (env.STRIPE_SECRET_KEY?.trim().startsWith("sk_live_")) problems.push("STRIPE_SECRET_KEY is a live key");
  }
  if (problems.length) throw new Error(`Refusing to start, test and live settings are mixed: ${problems.join("; ")}.`);
};

/** The recipients staging isn't allowed to email. An empty allowlist blocks everyone. */
export const blockedRecipients = (recipients: string[], env: Env = process.env): string[] => {
  const allowed = (env.EMAIL_ALLOWLIST || "").toLowerCase().split(",").map((a) => a.trim()).filter(Boolean);
  return recipients.filter((r) => {
    const address = r.trim().toLowerCase();
    return !allowed.some((a) => (a.startsWith("@") ? address.endsWith(a) : address === a));
  });
};
