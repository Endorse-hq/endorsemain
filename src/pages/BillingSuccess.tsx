import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Loader2 } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/Logo";
import { PAID_PLANS, isPaidPlanId } from "@/lib/plans";

// How long to wait for the payment webhook before telling the user it's taking a while.
const CONFIRM_TIMEOUT_MS = 60_000;

/**
 * Where Polar sends the buyer after checkout. Arriving here proves nothing, so the page waits for
 * the server (the payment webhook) to switch the plan on in the user's profile, which the app
 * watches live.
 */
const BillingSuccess = () => {
  const { userProfile } = useAuth();
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  const plan = userProfile?.plan;
  const endsAt: Date | undefined = userProfile?.planExpiresAt?.toDate?.();
  const confirmed =
    userProfile?.paymentProvider === "polar" &&
    isPaidPlanId(plan) &&
    !!endsAt && endsAt.getTime() > Date.now();

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f7f9fc] p-4">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center shadow-2xl">
        <Logo className="mx-auto mb-6 h-7" />

        {confirmed ? (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-green-100">
              <CheckCircle2 className="h-10 w-10 text-green-600" />
            </div>
            <h1 className="mb-3 text-3xl font-bold text-slate-900">Welcome to {PAID_PLANS[plan].name}!</h1>
            <p className="mb-8 text-slate-600">
              Your payment went through and {PAID_PLANS[plan].name} is active. It renews every month, and you can
              manage or cancel it any time from Settings.
            </p>
            <Button className="h-12 w-full rounded-xl bg-[#0A66C2] text-lg hover:bg-[#08519c]" onClick={() => window.location.assign("/dashboard")}>
              Go to Dashboard
            </Button>
          </>
        ) : timedOut ? (
          <>
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-amber-100">
              <Clock className="h-10 w-10 text-amber-600" />
            </div>
            <h1 className="mb-3 text-2xl font-bold text-slate-900">This is taking longer than usual</h1>
            <p className="mb-8 text-slate-600">
              We haven't had confirmation of your payment yet. If you were charged, your plan will switch on as soon as
              it arrives; you can keep this page open or come back later. If it still hasn't switched on in an hour,
              email <a className="font-medium text-[#0A66C2] underline" href="mailto:support@e-ndorse.online">support@e-ndorse.online</a>.
            </p>
            <Button variant="outline" className="h-12 w-full rounded-xl text-base" onClick={() => window.location.assign("/dashboard")}>
              Go to Dashboard
            </Button>
          </>
        ) : (
          <>
            <Loader2 className="mx-auto mb-6 h-12 w-12 animate-spin text-[#0A66C2]" />
            <h1 className="mb-3 text-2xl font-bold text-slate-900">Confirming your payment…</h1>
            <p className="text-slate-600">This usually takes a few seconds. Please keep this page open.</p>
          </>
        )}
      </div>
    </div>
  );
};

export default BillingSuccess;
