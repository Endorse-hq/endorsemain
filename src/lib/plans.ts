/**
 * Paid plans as shown in the app. Prices are for display only: what a user is charged is set by
 * the Polar product the server picks (POLAR_PRODUCT_PRO / POLAR_PRODUCT_BUSINESS), so keep these
 * in step with the products in Polar.
 */
export type PaidPlanId = "pro" | "business";

export interface PaidPlan {
  id: PaidPlanId;
  name: "Pro" | "Business";
  priceUsd: number;
  period: "month";
  description: string;
  features: string[];
}

export const PAID_PLANS: Record<PaidPlanId, PaidPlan> = {
  pro: {
    id: "pro",
    name: "Pro",
    priceUsd: 1.99,
    period: "month",
    description: "For individuals and professionals",
    features: ["Unlimited signing and sending", "Templates and invoices", "Signing status tracking", "Priority support"],
  },
  business: {
    id: "business",
    name: "Business",
    priceUsd: 7.99,
    period: "month",
    description: "For teams and companies",
    features: ["Everything in Pro", "Team management", "Custom branding", "24/7 support"],
  },
};

export const PAID_PLAN_LIST = [PAID_PLANS.pro, PAID_PLANS.business];

export const isPaidPlanId = (value: unknown): value is PaidPlanId => value === "pro" || value === "business";

/** "$1.99", "$7.99" */
export const formatPrice = (plan: PaidPlan) => `$${plan.priceUsd}`;
