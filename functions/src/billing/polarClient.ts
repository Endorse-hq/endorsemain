/**
 * Polar (polar.sh) client and billing config, read from environment variables.
 *
 *   POLAR_ACCESS_TOKEN      organization access token for the chosen server
 *   POLAR_WEBHOOK_SECRET    webhook signing secret (used by the webhook handler)
 *   POLAR_SERVER            "sandbox" or "production" (defaults to "sandbox")
 *   POLAR_PRODUCT_PRO       Pro product ID
 *   POLAR_PRODUCT_BUSINESS  Business product ID
 *
 * Values are read when first needed, not at import time, so a missing key only
 * breaks the payment endpoints rather than every function on the server.
 */
import { createPolar } from "@polar-sh/sdk/2026-10";

export type PolarServer = "sandbox" | "production";
export type PaidPlan = "pro" | "business";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};

export const polarServer = (): PolarServer =>
  process.env.POLAR_SERVER?.trim() === "production" ? "production" : "sandbox";

type PolarClient = ReturnType<typeof createPolar>;
let client: PolarClient | null = null;

export const polarClient = (): PolarClient => {
  if (!client) {
    client = createPolar({
      accessToken: requireEnv("POLAR_ACCESS_TOKEN"),
      environment: polarServer(),
    });
  }
  return client;
};

export const polarWebhookSecret = (): string => requireEnv("POLAR_WEBHOOK_SECRET");

const PRODUCT_ENV: Record<PaidPlan, string> = {
  pro: "POLAR_PRODUCT_PRO",
  business: "POLAR_PRODUCT_BUSINESS",
};

export const polarProductId = (plan: PaidPlan): string => requireEnv(PRODUCT_ENV[plan]);

/** The plan a Polar product ID belongs to, or null if it isn't one of ours. */
export const planForProduct = (productId: string): PaidPlan | null => {
  for (const plan of Object.keys(PRODUCT_ENV) as PaidPlan[]) {
    if (process.env[PRODUCT_ENV[plan]]?.trim() === productId) return plan;
  }
  return null;
};
