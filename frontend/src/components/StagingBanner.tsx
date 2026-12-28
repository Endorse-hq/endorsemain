import { IS_STAGING } from "@/lib/environment";

/** Marks every page of the test site. Clicks pass through it, so it never blocks a button. */
export const StagingBanner = () =>
  IS_STAGING ? (
    <div className="pointer-events-none fixed bottom-2 left-1/2 z-[200] -translate-x-1/2 whitespace-nowrap rounded-full bg-red-700 px-4 py-1.5 text-xs font-bold text-white shadow-lg">
      TEST SITE · don't use real documents
    </div>
  ) : null;
