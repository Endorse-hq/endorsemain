/**
 * createCheckout({ plan }): starts a Polar checkout for the signed-in user and returns { url }.
 * createBillingPortal(): returns { url } for the Polar customer portal (manage, cancel, invoices).
 *
 * The client only names the plan. The product, and so the price, is chosen here from the
 * POLAR_PRODUCT_* env vars. A user who already has a paid Polar subscription is sent to the
 * customer portal instead, so nobody ends up with two subscriptions.
 */
import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { PaidPlan, polarClient, polarProductId, polarServer } from "./polarClient";
import { isVerifiedAdmin } from "../admins";
import { isStaging, siteUrl } from "../environment";
import { ENTITLED_STATUSES } from "./subscriptions";

// Sites the app runs on. Checkout returns the user to the one they came from, because
// sign-in is kept per site.
const ALLOWED_ORIGINS = [
  "https://use-endorse.com",
  "https://www.use-endorse.com",
  "https://e-ndorse.online",
  "https://www.e-ndorse.online",
  "http://localhost:8080",
  "http://localhost:5173",
];
const DEFAULT_ORIGIN = siteUrl();

const appOrigin = (request: CallableRequest): string => {
  const origin = String(request.rawRequest?.headers?.origin || "");
  return !isStaging() && ALLOWED_ORIGINS.includes(origin) ? origin : DEFAULT_ORIGIN;
};

const requireVerifiedUser = async (request: CallableRequest) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Please sign in to upgrade.");
  }
  const { email, email_verified: emailVerified } = request.auth.token;
  if (!email) {
    throw new HttpsError("failed-precondition", "Please verify your email address before upgrading.");
  }
  // The ID token can predate verification (it's only refreshed hourly), so check the account itself.
  if (!emailVerified && !(await admin.auth().getUser(request.auth.uid)).emailVerified) {
    throw new HttpsError("failed-precondition", "Please verify your email address before upgrading.");
  }
  return { uid: request.auth.uid, email, name: request.auth.token.name as string | undefined };
};

const hasPaidPolarSubscription = async (uid: string): Promise<boolean> => {
  const snap = await admin.firestore().collection("subscriptions")
    .where("userId", "==", uid)
    .where("status", "in", ENTITLED_STATUSES)
    .limit(1)
    .get();
  return !snap.empty;
};

// Opens a customer-portal session. Uses the Polar customer ID the webhook saved on the user
// when there is one (the most direct match), otherwise Polar's link to our uid.
const portalUrl = async (uid: string, returnUrl: string): Promise<string> => {
  const user = await admin.firestore().collection("users").doc(uid).get();
  const polarCustomerId = user.get("polarCustomerId");
  if (typeof polarCustomerId === "string" && polarCustomerId) {
    try {
      const session = await polarClient().customerSessions.create({ customer_id: polarCustomerId, return_url: returnUrl });
      return session.customer_portal_url;
    } catch (err) {
      // A saved ID from the other Polar environment (e.g. a sandbox test) isn't found here;
      // fall back to looking the customer up by our uid.
      const status = (err as { statusCode?: number })?.statusCode;
      if (status !== 404 && status !== 422) throw err;
    }
  }
  const session = await polarClient().customerSessions.create({ external_customer_id: uid, return_url: returnUrl });
  return session.customer_portal_url;
};

// Logs what went wrong (Polar's error reply, never tokens) and gives the client a plain message
// with Polar's status code, so a failure can be told apart without the server logs.
const billingError = (action: string, uid: string, err: unknown, message: string): HttpsError => {
  if (err instanceof HttpsError) return err;
  const e = err as { name?: string; message?: string; statusCode?: number; error?: unknown };
  let detail = "";
  try {
    detail = JSON.stringify(e?.error ?? null).slice(0, 1000);
  } catch {
    detail = String(e?.error);
  }
  console.error(`[billing] ${action} failed`, { uid, error: e?.name, status: e?.statusCode, message: e?.message, detail });
  return new HttpsError("internal", e?.statusCode ? `${message} (Polar ${e.statusCode})` : message);
};

export const createCheckout = onCall({ cors: true }, async (request) => {
  const { uid, email, name } = await requireVerifiedUser(request);
  const plan = request.data?.plan;
  if (plan !== "pro" && plan !== "business") {
    throw new HttpsError("invalid-argument", "Unknown plan.");
  }
  // A sandbox checkout takes test cards, so while POLAR_SERVER is "sandbox" only admins may start
  // one; otherwise anyone could get a paid plan on the live site with a test card. Staging is for that.
  if (polarServer() === "sandbox" && !isStaging() && !isVerifiedAdmin(request.auth)) {
    throw new HttpsError("failed-precondition", "Paid plans aren't open yet. Everything is free for now.");
  }
  const origin = appOrigin(request);

  try {
    // Already subscribed (same plan, or switching between Pro and Business): the portal
    // handles plan changes on the existing subscription.
    if (await hasPaidPolarSubscription(uid)) {
      console.log("[billing] createCheckout: already subscribed, sending to portal", { uid, plan });
      return { url: await portalUrl(uid, `${origin}/settings`), portal: true };
    }

    const checkout = await polarClient().checkouts.create({
      products: [polarProductId(plan as PaidPlan)],
      // Polar links the checkout to the existing customer with this ID, or creates one.
      external_customer_id: uid,
      customer_email: email,
      customer_name: name || null,
      success_url: `${origin}/billing/success?checkout_id={CHECKOUT_ID}`,
      return_url: `${origin}/payment?plan=${plan}&checkout=cancelled`,
      metadata: { uid, plan },
    });
    console.log("[billing] createCheckout", { uid, plan, checkoutId: checkout.id });
    return { url: checkout.url, portal: false };
  } catch (err) {
    throw billingError("createCheckout", uid, err, "We couldn't start the checkout. Please try again in a moment.");
  }
});

export const createBillingPortal = onCall({ cors: true }, async (request) => {
  const { uid } = await requireVerifiedUser(request);
  try {
    return { url: await portalUrl(uid, `${appOrigin(request)}/settings`) };
  } catch (err) {
    throw billingError("createBillingPortal", uid, err, "We couldn't open billing. Please try again in a moment.");
  }
});
