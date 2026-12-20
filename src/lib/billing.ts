import { httpsCallable } from "@/lib/callable";
import { auth, functions } from "@/components/client";
import type { PaidPlanId } from "@/lib/plans";

interface UrlResult {
  url: string;
  portal?: boolean;
}

/**
 * Starts a Polar checkout for the plan and sends the browser there. If the user already has a
 * subscription, the server returns the billing portal instead, where they can change plan.
 * Throws on failure; the error's message is safe to show.
 */
export const startCheckout = async (plan: PaidPlanId) => {
  // Refresh the ID token so a just-verified email is reflected in it.
  await auth.currentUser?.getIdToken(true);
  const createCheckout = httpsCallable<{ plan: PaidPlanId }, UrlResult>(functions, "createCheckout");
  const { data } = await createCheckout({ plan });
  if (!data?.url) throw new Error("We couldn't start the checkout. Please try again.");
  window.location.assign(data.url);
};

/** Opens Polar's customer portal (change plan, cancel, invoices, payment method). */
export const openBillingPortal = async () => {
  await auth.currentUser?.getIdToken(true);
  const createBillingPortal = httpsCallable<Record<string, never>, UrlResult>(functions, "createBillingPortal");
  const { data } = await createBillingPortal({});
  if (!data?.url) throw new Error("We couldn't open billing. Please try again.");
  window.location.assign(data.url);
};

/** A friendly message for a failed billing call. */
export const billingErrorMessage = (error: unknown, fallback: string) => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message && !/^internal$/i.test(message) ? message : fallback;
};
