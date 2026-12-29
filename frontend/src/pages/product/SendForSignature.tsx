import { FeaturePage } from "@/components/FeaturePage";

const RECIPIENTS = [
  { name: "Tolu Adeyemi", via: "Email", signed: true },
  { name: "Amina Hassan", via: "Email", signed: true },
  { name: "Thabo Nkosi", via: "Email", signed: false },
];

function TrackingMockup() {
  return (
    <div className="mx-auto w-full max-w-[420px] rounded-2xl border border-[#DCE6F2] bg-white p-5 sm:p-6 shadow-[0_30px_60px_-30px_rgba(10,102,194,0.35)] dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between">
        <p className="font-bold text-[#0F172A] dark:text-white">Supplier agreement</p>
        <span className="rounded-full bg-[#FFC83D]/30 px-2.5 py-1 text-[11px] font-bold text-[#0F172A] dark:text-[#FFC83D]">2 of 3 signed</span>
      </div>
      <ul className="mt-5 divide-y divide-[#E8EFF7] dark:divide-slate-800">
        {RECIPIENTS.map((r) => (
          <li key={r.name} className="flex items-center gap-3 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0A66C2]/10 text-xs font-bold text-[#0A66C2]">
              {r.name.split(" ").map((n) => n[0]).join("")}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-[#0F172A] dark:text-white">{r.name}</span>
              <span className="block text-xs text-[#64748B]">via {r.via}</span>
            </span>
            {r.signed ? (
              <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400">
                Signed
              </span>
            ) : (
              <span className="shrink-0 rounded-full border border-[#DCE6F2] px-2.5 py-1 text-xs font-semibold text-[#0A66C2] dark:border-slate-700">
                Remind
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ProductSendForSignature() {
  return (
    <FeaturePage
      metaTitle="Send for Signature — Collect e-signatures by email | Endorse"
      metaDescription="Send a document for signature by email, see who has signed, send reminders and get notified when it's done. Free to start with Endorse."
      eyebrow="Send for Signature"
      title={<>Get it signed without <em className="text-[#0A66C2]">chasing</em> anyone.</>}
      intro="Send a document to one person or several, by email. See who has signed at a glance and get an email the moment they do."
      appPath="/team"
      mockup={<TrackingMockup />}
      stepsTitle="How it works"
      steps={[
        { title: "Choose a document", text: "Upload a PDF, or start from a ready-made template like an NDA or offer letter." },
        { title: "Add your signers", text: "Enter each person's email address, and add a personal note if you like." },
        { title: "Track and get notified", text: "Watch each signature come in, nudge anyone who hasn't signed, and download the signed copy." },
      ]}
      highlightsTitle="Built for getting a yes"
      highlights={[
        { title: "WhatsApp coming soon", text: "Email works today. Soon you'll be able to send to a WhatsApp number too, and those signers won't need an account." },
        { title: "Verified signers", text: "Signers sign in with the exact address you sent the document to." },
        { title: "Several signers, one document", text: "Up to 10 people can sign the same document, all at once or in the order you choose. You can also send separate copies." },
        { title: "Live status", text: "See what's awaiting signature and what's signed, with search and filters to find any document fast." },
        { title: "Reminders in one click", text: "Resend the invitation to anyone who hasn't signed yet." },
        { title: "Share it your way", text: "Prefer your own app? Copy the signing link and share it in any app you like." },
      ]}
      faqs={[
        { q: "Do my signers need an Endorse account?", a: "Yes, a free one. They sign in or create an account with the address you sent the document to, so you know the right person signed." },
        { q: "Will I know when someone signs?", a: "Yes. You get an email with a link to the signed copy as soon as they sign, and the status updates on your dashboard straight away." },
        { q: "Can I send to more than one person?", a: "Yes. Up to 10 people can sign the same document, all at once or in order, and you can see who has signed. If you'd rather, send each person a separate copy." },
        { q: "What can I send?", a: "Any PDF, or one of the templates — Mutual NDA, Services Agreement, Offer Letter — or a template of your own." },
      ]}
      closingTitle={<>Send it today. <span className="text-[#FFC83D]">Get it back signed.</span></>}
    />
  );
}
