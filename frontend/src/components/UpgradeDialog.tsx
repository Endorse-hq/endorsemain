import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FREE_DOCUMENT_LIMIT } from "@/lib/plan";
import { PAID_PLAN_LIST, PaidPlanId, formatPrice } from "@/lib/plans";
import { billingErrorMessage, startCheckout } from "@/lib/billing";

interface UpgradeDialogProps {
  open: boolean;
  onClose: () => void;
}

// Two perks per plan fit the dialog's cards.
const PERKS: Record<PaidPlanId, string[]> = {
  pro: ["Unlimited signing and sending", "All templates and invoices"],
  business: ["Everything in Pro", "Team members and custom branding"],
};

/** Shown when a free account has used all of its free documents. */
export function UpgradeDialog({ open, onClose }: UpgradeDialogProps) {
  const [pending, setPending] = useState<PaidPlanId | null>(null);

  const upgrade = async (plan: PaidPlanId) => {
    if (pending) return;
    setPending(plan);
    try {
      await startCheckout(plan);
      // The browser is leaving for checkout; keep the button busy until it does.
    } catch (error) {
      console.error("Checkout error:", error);
      toast.error(billingErrorMessage(error, "We couldn't start the checkout. Please try again."));
      setPending(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* Above the z-[70] send modal it can open from. */}
      <DialogContent className="z-[80] max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="text-2xl" style={{ fontFamily: "Gilroy, Inter, system-ui, sans-serif" }}>
            You've used your {FREE_DOCUMENT_LIMIT} free documents
          </DialogTitle>
          <DialogDescription className="text-[15px] leading-relaxed">
            Upgrade to keep signing and sending. Your existing documents stay available either way.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          {PAID_PLAN_LIST.map((plan) => (
            <button
              key={plan.id}
              type="button"
              disabled={!!pending}
              onClick={() => upgrade(plan.id)}
              className="relative rounded-xl border border-slate-200 p-4 text-left transition-colors hover:border-[#0A66C2] hover:bg-[#0A66C2]/5 disabled:cursor-wait disabled:opacity-70"
            >
              {pending === plan.id && <Loader2 className="absolute right-3 top-3 h-4 w-4 animate-spin text-[#0A66C2]" />}
              <p className="font-bold text-slate-900">{plan.name}</p>
              <p className="mt-1 text-2xl font-bold text-[#0A66C2]">
                {formatPrice(plan)}
                <span className="text-xs font-medium text-slate-500"> / {plan.period}</span>
              </p>
              <ul className="mt-3 space-y-1.5">
                {PERKS[plan.id].map((perk) => (
                  <li key={perk} className="flex items-start gap-1.5 text-xs text-slate-600">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0A66C2]" /> {perk}
                  </li>
                ))}
              </ul>
            </button>
          ))}
        </div>

        <p className="text-xs text-slate-500">Billed monthly. Cancel any time.</p>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={!!pending}>Not now</Button>
          <Button className="bg-[#FFC83D] font-bold text-black hover:bg-[#e6b435]" onClick={() => upgrade("pro")} disabled={!!pending}>
            {pending === "pro" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Upgrade to Pro"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
