/** Checks that staging can't touch live data or email real people: cd functions && npm test */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");
const { assertSafeEnvironment, blockedRecipients, isStaging, siteUrl } = require("../lib/environment.js");

const STAGING = { APP_ENV: "staging", APP_URL: "https://staging.use-endorse.com/" };

test("with no settings it is the live site", () => {
  assert.equal(isStaging({}), false);
  assert.equal(siteUrl({}), "https://use-endorse.com");
  assert.equal(siteUrl({ APP_URL: "https://elsewhere.com" }), "https://use-endorse.com");
  assert.doesNotThrow(() => assertSafeEnvironment("endorse-app", {}));
  assert.doesNotThrow(() => assertSafeEnvironment("endorse-app", { POLAR_SERVER: "production", PAYSTACK_SECRET_KEY_LIVE: "x", APP_ENV: "production" }));
});

test("a correct staging setup starts and uses its own address", () => {
  assert.doesNotThrow(() => assertSafeEnvironment("endorse-staging", { ...STAGING, POLAR_SERVER: "sandbox" }));
  assert.equal(siteUrl(STAGING), "https://staging.use-endorse.com");
});

test("mixed settings refuse to start", () => {
  const refuses = (project, env, message) => assert.throws(() => assertSafeEnvironment(project, env), message);
  refuses("endorse-app", STAGING, /live database/);
  refuses("endorse-staging", {}, /APP_ENV/);
  refuses("endorse-staging", { ...STAGING, APP_ENV: "stagign" }, /APP_ENV/);
  refuses("endorse-staging", { APP_ENV: "staging" }, /APP_URL/);
  refuses("endorse-staging", { ...STAGING, APP_URL: "https://www.use-endorse.com" }, /live website/);
  refuses("endorse-staging", { ...STAGING, POLAR_SERVER: "production" }, /POLAR_SERVER/);
  refuses("endorse-staging", { ...STAGING, PAYSTACK_SECRET_KEY_LIVE: "x" }, /PAYSTACK/);
  refuses("endorse-staging", { ...STAGING, STRIPE_SECRET_KEY: "sk_live_x" }, /STRIPE/);
});

test("the allowlist matches whole addresses and whole domains", () => {
  const env = { EMAIL_ALLOWLIST: "qa@gmail.com, @team.com" };
  assert.deepEqual(blockedRecipients(["QA@gmail.com", "any@team.com"], env), []);
  assert.deepEqual(blockedRecipients(["notqa@gmail.com", "x@evilteam.com", "x@team.com.evil.com"], env).length, 3);
  assert.deepEqual(blockedRecipients(["qa@gmail.com"], {}), ["qa@gmail.com"]);
});

/** Loads the real mailer with a fake mail server. */
const mailerWith = (env) => {
  const sent = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = () => ({ sendMail: async (m) => { sent.push(m); } });
  const before = { ...process.env };
  Object.assign(process.env, { RESEND_API_KEY: "test" }, env);
  delete require.cache[require.resolve("../lib/mailer.js")];
  const transporter = require("../lib/mailer.js").getTransporter();
  return { sent, transporter, restore: () => { nodemailer.createTransport = original; process.env = before; } };
};

test("staging marks its emails and refuses to email anyone else, including cc and bcc", async () => {
  const { sent, transporter, restore } = mailerWith({ ...STAGING, EMAIL_ALLOWLIST: "qa@x.com" });
  try {
    await transporter.sendMail({ to: "qa@x.com", subject: "Hello" });
    assert.equal(sent[0].subject, "[TEST] Hello");
    const blocked = [
      { to: "customer@y.com" },
      { to: "\"qa@x.com\" <customer@y.com>" },
      { to: ["qa@x.com", { name: "C", address: "customer@y.com" }] },
      { to: "qa@x.com, customer@y.com" },
      { to: "qa@x.com", cc: "customer@y.com" },
      { to: "qa@x.com", bcc: "customer@y.com" },
      {},
    ];
    for (const mail of blocked) await assert.rejects(transporter.sendMail({ subject: "x", ...mail }), /staging/i, JSON.stringify(mail));
    assert.equal(sent.length, 1);
  } finally { restore(); }
});

test("live emails are sent unchanged", async () => {
  const { sent, transporter, restore } = mailerWith({ APP_ENV: "" });
  try {
    const mail = { to: "customer@y.com", subject: "Hello" };
    await transporter.sendMail(mail);
    assert.equal(sent[0], mail);
  } finally { restore(); }
});
