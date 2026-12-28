import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

/** Settings that decide which database, backend and analytics the site uses. */
const MUST_DIFFER = /^VITE_(FIREBASE_\w+|API_URL)$/;

/**
 * Builds the staging (test) site when VITE_APP_ENV is "staging"; does nothing for the live site.
 * Settings missing from a build fall back to .env.production, which is live, so a staging build
 * that would use any live setting fails instead. See docs/STAGING.md.
 */
export const stagingBuild = (env: Record<string, string>, root: string): Plugin[] => {
  const staging = env.VITE_APP_ENV === "staging";
  // Set by Cloudflare Workers Builds.
  const branch = process.env.WORKERS_CI_BRANCH;
  if (env.VITE_APP_ENV && !staging) throw new Error('VITE_APP_ENV must be "staging" or left out.');
  if (branch === "staging" && !staging) throw new Error('The staging branch must be built with VITE_APP_ENV set to "staging".');
  if (branch === "main" && staging) throw new Error("The main branch is the live site: remove VITE_APP_ENV from its settings.");
  if (!staging) return [];

  const live = readFileSync(path.join(root, ".env.production"), "utf8").matchAll(/^(\w+)\s*=\s*"?([^"\r\n]*?)"?\s*$/gm);
  const shared = [...live].filter(([, name, value]) => MUST_DIFFER.test(name) && value && (!env[name] || env[name] === value)).map(([, name]) => name);
  if (shared.length) throw new Error(`This staging build would use live settings. Set staging values for: ${shared.join(", ")}`);

  let config: ResolvedConfig;
  return [{
    name: "endorse-staging",
    apply: "build",
    configResolved: (resolved) => { config = resolved; },
    transformIndexHtml: (html) =>
      html
        .replace(/<meta name="robots"[^>]*>/, '<meta name="robots" content="noindex, nofollow" />')
        .replace(/\s*<link rel="canonical"[^>]*>/, "")
        .replace(/\s*<meta name="google-site-verification"[^>]*>/, "")
        .replace("<title>", "<title>[TEST] "),
    // Search engines must be able to load a page to see that it says noindex, so nothing is disallowed.
    closeBundle: () => {
      const out = path.resolve(config.root, config.build.outDir);
      if (!existsSync(out)) return;
      writeFileSync(path.join(out, "robots.txt"), "User-agent: *\nAllow: /\n");
      writeFileSync(path.join(out, "_headers"), "/*\n  X-Robots-Tag: noindex, nofollow\n");
      rmSync(path.join(out, "sitemap.xml"), { force: true });
    },
  }];
};
