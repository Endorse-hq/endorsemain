/**
 * Runs all of Endorse on this computer for testing: website, backend, sign-in and database.
 * Nothing here touches the live project. Data is thrown away when it stops, and emails and
 * WhatsApp codes are printed in this window instead of being sent.
 *
 *   node functions/server/dev.js     then open http://localhost:8080     (needs Java 21 or newer)
 */
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

const PROJECT = "demo-endorse"; // Firebase never lets a "demo-" project reach real services.
const ROOT = path.join(__dirname, "../..");
const SITE = "http://localhost:8080";
const PASSWORD = "Testing123!";
const ACCOUNTS = [
  { uid: "owner", email: "owner@test.com", name: "Olu Owner", role: "admin" },
  { uid: "teammate", email: "teammate@test.com", name: "Tolu Teammate", role: "member" },
  { uid: "ada", email: "ada@test.com", name: "Ada Signer" },
  { uid: "ben", email: "ben@test.com", name: "Ben Signer" },
];

const children = [];
const stop = (code = 0) => {
  for (const c of children) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(c.pid), "/t", "/f"], { stdio: "ignore" });
    else c.kill("SIGTERM");
  }
  process.exit(code);
};
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

const start = (name, command, cwd, env) => {
  const child = spawn(command, { cwd, env: { ...process.env, ...env }, shell: true, stdio: ["ignore", "pipe", "pipe"] });
  const show = (chunk) => /error|EADDRINUSE|java/i.test(String(chunk)) && process.stderr.write(`[${name}] ${chunk}`);
  child.stdout.on("data", show);
  child.stderr.on("data", show);
  child.on("exit", (code) => { console.error(`${name} stopped (${code}).`); stop(1); });
  children.push(child);
};
const isOpen = (port) => new Promise((resolve) => {
  const s = net.connect(port, "127.0.0.1");
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});
const waitFor = async (port, name) => {
  for (let i = 0; i < 180; i++) {
    if (await isOpen(port)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(`${name} didn't start.`);
  stop(1);
};

(async () => {
  if (spawnSync("java", ["-version"], { shell: true }).status !== 0) {
    console.error("Java is needed for the test database. Install it, open a new terminal, and try again:\n  winget install EclipseAdoptium.Temurin.25.JRE");
    process.exit(1);
  }
  for (const port of [8080, 8081, 8082, 9099]) {
    if (await isOpen(port)) {
      console.error(`Port ${port} is already in use. Close whatever is using it and try again.`);
      process.exit(1);
    }
  }
  if (spawnSync("npx tsc", { cwd: path.join(ROOT, "functions"), shell: true, stdio: "inherit" }).status !== 0) process.exit(1);

  console.log("Starting... this takes about half a minute.");
  start("Database", `npx --yes firebase-tools emulators:start --only firestore,auth --project ${PROJECT}`, ROOT);
  await Promise.all([waitFor(8082, "Database"), waitFor(9099, "Sign-in")]);

  // Point the backend at the emulators before it loads anything.
  Object.assign(process.env, {
    FUNCTIONS_EMULATOR: "true", APP_URL: SITE, GCLOUD_PROJECT: PROJECT,
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8082", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  });
  for (const key of ["FIREBASE_SERVICE_ACCOUNT", "RESEND_API_KEY", "GMAIL_EMAIL", "GMAIL_PASSWORD", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"]) delete process.env[key];
  const mailer = require.resolve("../lib/mailer.js");
  require.cache[mailer] = {
    id: mailer, filename: mailer, loaded: true,
    exports: {
      senderAddress: () => "test@localhost",
      mailConfig: () => ({ provider: "gmail", sender: "test@localhost", user: "", pass: "" }),
      getTransporter: () => ({
        sendMail: async (m) => {
          const link = /https?:\/\/[^\s"<]+/.exec(m.text || "")?.[0] || /href="([^"]+)"/.exec(m.html || "")?.[1]?.replace(/&amp;/g, "&");
          console.log(`\n[EMAIL] To: ${m.to}\n        ${m.subject}${link ? `\n        ${link}` : ""}`);
        },
      }),
    },
  };
  const admin = require("firebase-admin");
  admin.initializeApp({ projectId: PROJECT });
  const app = require("./app.js");
  app.listen(8081);

  const db = admin.firestore();
  await db.doc("teams/team1").set({ name: "Test Team", ownerId: "owner" });
  for (const { uid, email, name, role } of ACCOUNTS) {
    await admin.auth().createUser({ uid, email, password: PASSWORD, displayName: name, emailVerified: true });
    await db.doc(`users/${uid}`).set({ email, displayName: name, plan: "free", ...(role ? { teamId: "team1" } : {}), ...(uid === "owner" ? { plan: "business", paymentProvider: "polar" } : {}), ...(uid === "teammate" ? { plan: "business", paymentProvider: "team" } : {}) });
    if (role) await db.doc(`teams/team1/members/${uid}`).set({ email, name, role });
  }

  start("Website", "npx vite --port 8080 --strictPort --host localhost", path.join(ROOT, "frontend"), {
    VITE_USE_EMULATORS: "true", VITE_API_URL: "http://localhost:8081", VITE_FIREBASE_PROJECT_ID: PROJECT, VITE_FIREBASE_API_KEY: "local-test", VITE_FIREBASE_AUTH_DOMAIN: "localhost",
  });
  for (let i = 0; i < 120; i++) {
    if (await fetch(SITE).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`\nReady: ${SITE}\nEvery password is ${PASSWORD}\n${ACCOUNTS.map((a) => `  ${a.email}  (${a.uid === "owner" ? "Business plan, team admin" : a.role ? "on the owner's team" : "free account, signs documents"})`).join("\n")}\nEmails and WhatsApp codes appear below. Press Ctrl+C to stop.`);
})().catch((err) => { console.error(err); stop(1); });
