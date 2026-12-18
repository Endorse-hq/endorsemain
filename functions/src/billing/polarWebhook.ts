/**
 * POST /polarWebhook: receives Polar events. This is the only place that grants or removes
 * paid access.
 *
 * - Every request is checked against POLAR_WEBHOOK_SECRET; a bad signature gets 403 and
 *   changes nothing.
 * - Each webhook ID is recorded in billing_events, so a delivery Polar retries is applied once.
 * - Subscription events carry the whole subscription, so each one is copied in (unless an
 *   newer copy is already stored) and the user's plan is worked out again from all of
 *   their subscriptions. That covers created/active/updated/canceled/uncanceled/revoked/
 *   past_due alike: the plan follows the subscription's status and period end.
 * - Orders (payments and refunds) are recorded. Access itself follows the subscription: Polar
 *   updates or revokes the subscription when a renewal is paid or a refund ends it.
 */
import { onRequest } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { planForProduct, polarWebhookSecret } from "./polarClient";
import { derivePlanFields, StoredSubscription } from "./subscriptions";

type WebhookEvent = Awaited<ReturnType<typeof webhooks.validateEvent>>;
type SubscriptionEvent = Extract<WebhookEvent, { type: `subscription.${string}` }>;
type OrderEvent = Extract<WebhookEvent, { type: "order.paid" | "order.refunded" }>;

const isSubscriptionEvent = (e: WebhookEvent): e is SubscriptionEvent => e.type.startsWith("subscription.");
const isOrderEvent = (e: WebhookEvent): e is OrderEvent => e.type === "order.paid" || e.type === "order.refunded";

const ts = (iso: string | null | undefined) => (iso ? admin.firestore.Timestamp.fromDate(new Date(iso)) : null);

const headerValue = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Applies one verified event. Returns what happened, for the billing_events record. */
const applyEvent = async (webhookId: string, event: WebhookEvent): Promise<string> => {
  const db = admin.firestore();
  const eventRef = db.collection("billing_events").doc(webhookId);
  const record = {
    type: event.type,
    eventTimestamp: event.timestamp,
    receivedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (isSubscriptionEvent(event)) {
    const sub = event.data;
    const uid = sub.customer.external_id || (typeof sub.metadata?.uid === "string" ? sub.metadata.uid : null);
    return db.runTransaction(async (tx) => {
      if ((await tx.get(eventRef)).exists) return "duplicate";
      if (!uid) {
        console.warn("[billing] subscription event with no user", { webhookId, subscriptionId: sub.id });
        tx.set(eventRef, { ...record, subscriptionId: sub.id, result: "unmatched", processedAt: admin.firestore.FieldValue.serverTimestamp() });
        return "unmatched";
      }

      const subRef = db.collection("subscriptions").doc(sub.id);
      const userRef = db.collection("users").doc(uid);
      const [subSnap, userSnap, userSubsSnap] = await Promise.all([
        tx.get(subRef),
        tx.get(userRef),
        tx.get(db.collection("subscriptions").where("userId", "==", uid)),
      ]);

      const sourceUpdatedAt = ts(sub.modified_at) ?? ts(event.timestamp)!;
      const stored = subSnap.data() as StoredSubscription | undefined;
      if (stored && stored.sourceUpdatedAt.toMillis() > sourceUpdatedAt.toMillis()) {
        tx.set(eventRef, { ...record, userId: uid, subscriptionId: sub.id, result: "stale", processedAt: admin.firestore.FieldValue.serverTimestamp() });
        return "stale";
      }

      const next: StoredSubscription = {
        userId: uid,
        polarCustomerId: sub.customer_id,
        productId: sub.product_id,
        plan: planForProduct(sub.product_id),
        status: sub.status,
        currentPeriodEnd: ts(sub.current_period_end),
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        endedAt: ts(sub.ended_at),
        sourceUpdatedAt,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (!next.plan) {
        console.warn("[billing] subscription for a product that isn't Pro or Business", { subscriptionId: sub.id, productId: sub.product_id });
      }

      // Reads in a transaction see the state before its writes, so swap in the new copy by hand.
      const subs = userSubsSnap.docs
        .filter((d) => d.id !== sub.id)
        .map((d) => d.data() as StoredSubscription)
        .concat(next);

      tx.set(subRef, next);
      tx.set(userRef, derivePlanFields(subs, userSnap.data(), sub.customer_id), { merge: true });
      tx.set(eventRef, { ...record, userId: uid, subscriptionId: sub.id, status: sub.status, result: "applied", processedAt: admin.firestore.FieldValue.serverTimestamp() });
      return "applied";
    });
  }

  if (isOrderEvent(event)) {
    const order = event.data;
    const uid = order.customer.external_id || null;
    return db.runTransaction(async (tx) => {
      if ((await tx.get(eventRef)).exists) return "duplicate";
      tx.set(eventRef, {
        ...record,
        userId: uid,
        orderId: order.id,
        subscriptionId: order.subscription_id ?? null,
        totalAmount: order.total_amount,
        refundedAmount: order.refunded_amount,
        currency: order.currency,
        result: uid ? "recorded" : "unmatched",
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return uid ? "recorded" : "unmatched";
    });
  }

  // Signed but not an event we act on (we only subscribe to the ones above).
  return "ignored";
};

export const polarWebhook = onRequest(async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("Method not allowed");
    return;
  }

  let secret: string;
  try {
    secret = polarWebhookSecret();
  } catch {
    // Not configured yet: 500 so Polar keeps retrying until it is.
    console.error("[billing] POLAR_WEBHOOK_SECRET is not set");
    res.status(500).send("Webhook not configured");
    return;
  }

  const webhookId = headerValue(req.headers["webhook-id"]);
  const headers = {
    "webhook-id": webhookId,
    "webhook-timestamp": headerValue(req.headers["webhook-timestamp"]),
    "webhook-signature": headerValue(req.headers["webhook-signature"]),
  };

  let event: WebhookEvent;
  try {
    // The signature covers the exact bytes Polar sent, so validate the raw body.
    event = await webhooks.validateEvent(req.rawBody ?? Buffer.alloc(0), headers, secret);
  } catch (err) {
    if (err instanceof webhooks.PolarWebhookVerificationError) {
      res.status(403).send("Invalid signature");
      return;
    }
    if (err instanceof webhooks.PolarWebhookUnknownTypeError) {
      console.warn("[billing] ignoring an event type this SDK doesn't know", { eventType: err.eventType });
      res.status(202).send("Ignored");
      return;
    }
    console.warn("[billing] invalid webhook payload", { webhookId, message: (err as Error)?.message });
    res.status(400).send("Invalid payload");
    return;
  }

  try {
    const result = await applyEvent(webhookId, event);
    console.log("[billing] webhook", { webhookId, type: event.type, result });
    res.status(200).json({ received: true, result });
  } catch (err) {
    // Nothing was written (the transaction rolled back), so Polar's retry starts clean.
    console.error("[billing] webhook failed", { webhookId, type: event.type, message: (err as Error)?.message });
    res.status(500).send("Failed");
  }
});
