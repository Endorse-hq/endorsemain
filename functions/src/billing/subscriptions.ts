/**
 * How Polar subscriptions are stored in Firestore and turned into a user's plan.
 *
 *   subscriptions/{polarSubscriptionId}  copy of each Polar subscription (server-write only)
 *   billing_events/{webhookId}           one doc per processed webhook (server-only)
 *   users/{uid}                          plan, planStatus, planExpiresAt, polarCustomerId,
 *                                        paymentProvider: derived from the user's subscriptions
 *
 * Polar is the source of truth: the webhook copies each subscription in, then the user's plan is
 * worked out again from all of their subscriptions.
 */
import * as admin from "firebase-admin";
import { PaidPlan } from "./polarClient";

const DAY_MS = 24 * 60 * 60 * 1000;
// A renewing subscription keeps access this long past its period end, so a renewal webhook
// that arrives a little late doesn't briefly drop the user to Free.
const RENEWAL_GRACE_MS = 3 * DAY_MS;

/** Polar statuses that still give access to the plan (past_due while Polar retries the card). */
export const ENTITLED_STATUSES = ["active", "trialing", "past_due"];

export interface StoredSubscription {
  userId: string;
  polarCustomerId: string;
  productId: string;
  plan: PaidPlan | null;
  status: string;
  currentPeriodEnd: admin.firestore.Timestamp | null;
  cancelAtPeriodEnd: boolean;
  endedAt: admin.firestore.Timestamp | null;
  /** Polar's modified_at (or the event time): used to ignore out-of-order webhooks. */
  sourceUpdatedAt: admin.firestore.Timestamp;
  updatedAt: admin.firestore.FieldValue;
}

const PLAN_RANK: Record<PaidPlan, number> = { pro: 1, business: 2 };

/** When a subscription's access ends, or null if it gives no access. */
const accessEndsAt = (sub: StoredSubscription): number | null => {
  if (!sub.plan || !ENTITLED_STATUSES.includes(sub.status) || sub.endedAt) return null;
  const periodEnd = sub.currentPeriodEnd?.toMillis();
  if (!periodEnd) return null;
  // A cancelled subscription ends exactly at its period end; a renewing one gets a grace period.
  return sub.cancelAtPeriodEnd ? periodEnd : periodEnd + RENEWAL_GRACE_MS;
};

/**
 * The fields to write on users/{uid} for these subscriptions. A user with no paid Polar
 * subscription only loses their plan if it came from Polar, so plans paid through
 * Paystack/Stripe and team members' plans are left alone.
 */
export const derivePlanFields = (
  subs: StoredSubscription[],
  user: admin.firestore.DocumentData | undefined,
  polarCustomerId: string,
): Record<string, unknown> => {
  const now = Date.now();
  let best: { sub: StoredSubscription; endsAt: number } | null = null;
  for (const sub of subs) {
    const endsAt = accessEndsAt(sub);
    if (endsAt === null || endsAt <= now) continue;
    if (!best ||
      PLAN_RANK[sub.plan!] > PLAN_RANK[best.sub.plan!] ||
      (sub.plan === best.sub.plan && endsAt > best.endsAt)) {
      best = { sub, endsAt };
    }
  }

  const base = { polarCustomerId, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
  if (best) {
    return {
      ...base,
      plan: best.sub.plan,
      planStatus: best.sub.cancelAtPeriodEnd ? "canceling" : best.sub.status,
      planExpiresAt: admin.firestore.Timestamp.fromMillis(best.endsAt),
      paymentProvider: "polar",
      // Polar renews by itself, so the old "your 30 days end soon, renew" email must not go out.
      planReminderSent: true,
    };
  }
  if (user?.paymentProvider === "polar") {
    const latest = [...subs].sort((a, b) => b.sourceUpdatedAt.toMillis() - a.sourceUpdatedAt.toMillis())[0];
    return {
      ...base,
      plan: "free",
      planStatus: latest?.status ?? "canceled",
      planExpiresAt: admin.firestore.Timestamp.fromMillis(now),
    };
  }
  return base;
};
