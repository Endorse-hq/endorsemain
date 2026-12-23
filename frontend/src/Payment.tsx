import { useState, useEffect } from "react";
import { useAuth } from "./components/AuthContext";
import { FREE_LIMIT_ENFORCED } from "./lib/plan";
import { PAID_PLAN_LIST, PAID_PLANS, PaidPlanId, formatPrice, isPaidPlanId } from "./lib/plans";
import { billingErrorMessage, startCheckout } from "./lib/billing";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Loader2, Lock } from "lucide-react";
import { Button } from "./components/ui/button";
import { Logo } from "./components/Logo";

const Payment = () => {
  const { user, isAdmin, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const planFromUrl = searchParams.get("plan")?.toLowerCase();
  const [selectedId, setSelectedId] = useState<PaidPlanId>(isPaidPlanId(planFromUrl) ? planFromUrl : "pro");
  const [isLoading, setIsLoading] = useState(false);
  const selectedPlan = PAID_PLANS[selectedId];

  // Checkout opens once paid plans are switched on (FREE_LIMIT_ENFORCED). Until then only admins
  // can reach it, to test payments; the server enforces the same rule.
  const checkoutOpen = FREE_LIMIT_ENFORCED || isAdmin;
  useEffect(() => {
    if (loading || checkoutOpen) return;
    toast.info("Paid plans are coming soon. Everything is free for now.");
    navigate("/dashboard", { replace: true });
  }, [loading, checkoutOpen, navigate]);

  useEffect(() => {
    if (isPaidPlanId(planFromUrl)) setSelectedId(planFromUrl);
  }, [planFromUrl]);

  // Back from Polar's checkout without paying.
  const cancelled = searchParams.get("checkout") === "cancelled";
  useEffect(() => {
    if (cancelled) toast.info("Checkout cancelled. No charge was made.");
  }, [cancelled]);

  const handleCheckout = async () => {
    if (!user) {
      navigate(`/auth?mode=signup&redirect=${encodeURIComponent(`/payment?plan=${selectedId}`)}`);
      return;
    }
    setIsLoading(true);
    try {
      await startCheckout(selectedId);
      // The browser is leaving for Polar's checkout; keep the overlay up until it does.
    } catch (error) {
      console.error("Checkout error:", error);
      toast.error(billingErrorMessage(error, "We couldn't start the checkout. Please try again."));
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f7f9fc] flex items-center justify-center p-4 lg:p-8 font-sans">
      <div className="w-full max-w-6xl bg-white rounded-[20px] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.1)] overflow-hidden flex flex-col lg:flex-row min-h-[600px]">

        {/* Left Panel - Order Summary / Plan Selection */}
        <div className="w-full lg:w-[45%] bg-[#f7f9fc] p-8 lg:p-12 border-r border-slate-200/60 flex flex-col relative">
          <button
            onClick={() => navigate(-1)}
            className="absolute top-6 left-6 text-slate-400 hover:text-slate-600 transition-colors flex items-center gap-2 text-sm font-medium"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>

          <div className="mt-8 mb-8">
            <div className="flex items-center gap-2 mb-4 opacity-80">
              <Logo className="h-7" />
              <span className="text-slate-300">|</span>
              <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">Checkout</span>
            </div>
            <h2 className="text-2xl font-bold text-slate-900">Get {selectedPlan.name}</h2>
            <p className="text-slate-500 mt-1">Unlock the full potential of digital agreements.</p>
          </div>

          {/* Plan selector */}
          <div className="space-y-3 mb-8 flex-1" role="radiogroup" aria-label="Plan">
            {PAID_PLAN_LIST.map((plan) => {
              const selected = selectedId === plan.id;
              return (
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  key={plan.id}
                  onClick={() => setSelectedId(plan.id)}
                  className={`w-full text-left group relative p-4 rounded-xl border-2 cursor-pointer transition-all duration-200 ${selected
                    ? "border-[#0A66C2] bg-white shadow-sm ring-1 ring-[#0A66C2]/10"
                    : "border-transparent bg-white/50 hover:bg-white hover:border-slate-200"
                    }`}
                >
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-3">
                      <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${selected ? "border-[#0A66C2]" : "border-slate-300"}`}>
                        {selected && <div className="w-2.5 h-2.5 rounded-full bg-[#0A66C2]" />}
                      </div>
                      <div>
                        <p className={`font-semibold text-sm ${selected ? "text-slate-900" : "text-slate-600"}`}>{plan.name} Plan</p>
                        <p className="text-xs text-slate-500">{plan.description}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={`font-bold ${selected ? "text-slate-900" : "text-slate-600"}`}>{formatPrice(plan)}</p>
                      <p className="text-[10px] text-slate-400">/{plan.period}</p>
                    </div>
                  </div>

                  {selected && (
                    <div className="mt-3 pl-8 flex flex-wrap gap-x-4 gap-y-1">
                      {plan.features.slice(0, 2).map((feature) => (
                        <span key={feature} className="text-[11px] text-slate-500 flex items-center gap-1.5">
                          <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[#0A66C2] shrink-0" /> {feature}
                        </span>
                      ))}
                      <span className="text-[11px] text-[#0A66C2] font-medium">+ more</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Total */}
          <div className="pt-6 border-t border-slate-200">
            <div className="flex justify-between items-center">
              <span className="text-slate-900 font-bold">Total due today</span>
              <div className="text-right">
                <span className="text-2xl font-bold text-slate-900">{formatPrice(selectedPlan)}</span>
                <span className="text-xs text-slate-400 block font-normal">Billed monthly · cancel any time</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Panel - Payment */}
        <div className="w-full lg:w-[55%] bg-white p-8 lg:p-12 flex flex-col justify-center relative">
          <div className="max-w-md mx-auto w-full">
            <h3 className="text-xl font-bold text-slate-900 mb-6">Payment</h3>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 mb-6">
              <p className="font-semibold text-slate-900">Pay by card</p>
              <p className="text-sm text-slate-600 mt-1 mb-4">
                You'll be taken to our secure checkout to pay {formatPrice(selectedPlan)} (USD) a month for {selectedPlan.name}.
                Any tax for your country is shown there before you pay.
              </p>
              <Button
                onClick={handleCheckout}
                className="w-full bg-[#0A66C2] hover:bg-[#08519c] text-white h-12 text-base font-semibold shadow-md shadow-blue-500/10"
                disabled={isLoading || loading}
              >
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : user ? `Continue to checkout` : "Sign up to continue"}
              </Button>
            </div>

            <ul className="space-y-2 text-sm text-slate-600 mb-6">
              <li>Renews every month. Cancel any time from Settings and keep your plan until the end of the month you paid for.</li>
              <li>Receipts and invoices are emailed to you after each payment.</li>
            </ul>

            <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400">
              <Lock className="h-3.5 w-3.5" /> Payments are processed securely by Polar, our reseller
            </div>

            <div className="text-center text-[10px] text-slate-400 mt-6">
              By continuing, you agree to our <a href="/terms" className="underline hover:text-slate-600">Terms of Service</a>.
            </div>
          </div>

          {isLoading && (
            <div className="absolute inset-0 bg-white/80 backdrop-blur-sm flex items-center justify-center z-10">
              <div className="text-center">
                <Loader2 className="w-10 h-10 animate-spin text-[#0A66C2] mx-auto mb-4" />
                <p className="font-semibold text-slate-900">Opening secure checkout…</p>
                <p className="text-xs text-slate-500 mt-1">Please do not refresh the page.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Payment;
