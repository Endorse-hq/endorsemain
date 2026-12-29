/**
 * Runs the real team functions and firestore.rules against local emulators (never the live project).
 *   cd functions && npm run test:security      (needs Java 25 or newer)
 */
const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const PROJECT = "demo-endorse";
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!FIRESTORE || !AUTH) throw new Error("Run this through the emulators: npm run test:security");
process.env.GCLOUD_PROJECT = PROJECT;

// Catch emails instead of sending them.
const sent = [];
const mailer = path.join(__dirname, "../lib/mailer.js");
require.cache[mailer] = {
  id: mailer, filename: mailer, loaded: true,
  exports: { getTransporter: () => ({ sendMail: async (m) => { sent.push(m); } }), senderAddress: () => "test@example.com" },
};
const admin = require("firebase-admin");
admin.initializeApp({ projectId: PROJECT });
const fns = require("../lib/index.js");
const { ADMIN_EMAILS } = require("../lib/admins.js");
const db = admin.firestore();
const { Timestamp } = admin.firestore;

const DAY = 86_400_000;
const inDays = (n) => Timestamp.fromMillis(Date.now() + n * DAY);
const claims = (uid, email = `${uid}@x.com`, verified = true) => ({ uid, token: { uid, email, email_verified: verified } });
const call = (name, auth, data) => fns[name].run({ auth, data, rawRequest: { headers: {} } });
const fails = (promise, code) => assert.rejects(promise, (e) => { assert.equal(e.code, code, e.message); return true; });
const user = async (id) => (await db.doc(`users/${id}`).get()).data();
const BUSINESS = { plan: "business", paymentProvider: "polar", planExpiresAt: inDays(20) };

/** A paying owner with a team. */
const makeTeam = async (id = "team1", owner = "owner", plan = BUSINESS) => {
  await db.doc(`users/${owner}`).set({ ...plan, teamId: id });
  await db.doc(`teams/${id}`).set({ name: "Team", ownerId: owner });
  await db.doc(`teams/${id}/members/${owner}`).set({ email: `${owner}@x.com`, role: "admin" });
};
/** Sends an invite and returns the token from the email link. */
const invite = async (to, role = "member", by = claims("owner")) => {
  await call("inviteTeamMember", by, { inviteEmail: to, role });
  return JSON.stringify(sent.at(-1)).match(/inviteToken=([a-f0-9]{64})/)[1];
};
const onlyInvite = async () => (await db.collection("invites").get()).docs[0];

// Firestore REST with an unsigned token, which the emulator accepts: this is what a client can do.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const client = async (method, docPath, auth, fields) => {
  const token = `${b64({ alg: "none", typ: "JWT" })}.${b64({ ...auth.token, sub: auth.uid, user_id: auth.uid, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 9999999999 })}.`;
  const mask = method === "PATCH" ? `?${Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join("&")}` : "";
  const res = await fetch(`http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}${mask}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: fields && JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { stringValue: v }])) }),
  });
  await res.arrayBuffer();
  return res.status;
};

before(() => assert.match(FIRESTORE, /^(127\.0\.0\.1|localhost|\[::1\])/));
beforeEach(async () => {
  sent.length = 0;
  await fetch(`http://${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
});
after(() => Promise.all(admin.apps.map((a) => a.delete())));

test("an invited person joins with the right role, and only a token hash is stored", async () => {
  await makeTeam();
  const token = await invite("  New@X.com ", "member");
  const stored = (await onlyInvite()).data();
  assert.equal(stored.token, undefined);
  assert.ok(!JSON.stringify(stored).includes(token));
  await call("acceptTeamInvite", claims("new", "New@x.com"), { token });
  assert.equal((await db.doc("teams/team1/members/new").get()).data().role, "member");
  assert.equal((await user("new")).teamId, "team1");
  assert.equal((await call("claimDocumentCredit", claims("new"), { kind: "download" })).paid, true);
});

test("accept refuses wrong email, unverified email, a reused invite and junk tokens", async () => {
  await makeTeam();
  const token = await invite("new@x.com");
  await fails(call("acceptTeamInvite", claims("bad"), { token }), "not-found");
  await fails(call("acceptTeamInvite", claims("new", "new@x.com", false), { token }), "permission-denied");
  await fails(call("acceptTeamInvite", claims("new"), { token: { ">": "" } }), "invalid-argument");
  await fails(call("acceptTeamInvite", claims("new"), {}), "invalid-argument");
  await call("acceptTeamInvite", claims("new"), { token });
  await fails(call("acceptTeamInvite", claims("new"), { token }), "already-exists");
});

test("two accepts at the same time only work once", async () => {
  await makeTeam();
  const token = await invite("new@x.com");
  const results = await Promise.allSettled([1, 2].map(() => call("acceptTeamInvite", claims("new"), { token })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("accept refuses an expired invite", async () => {
  await makeTeam();
  const token = await invite("new@x.com");
  await (await onlyInvite()).ref.update({ expiresAt: inDays(-1) });
  await fails(call("acceptTeamInvite", claims("new"), { token }), "deadline-exceeded");
});

test("accept refuses an old-style or forged invite", async () => {
  await makeTeam();
  const token = "a".repeat(64);
  await db.collection("invites").add({ teamId: "team1", toEmail: "evil@x.com", role: "admin", token, status: "pending", invitedBy: "evil@x.com" });
  await fails(call("acceptTeamInvite", claims("evil"), { token }), "not-found");
  assert.equal(await user("evil"), undefined);
});

test("accept refuses once the inviter is no longer an admin", async () => {
  await makeTeam();
  await db.doc("teams/team1/members/helper").set({ role: "admin", email: "helper@x.com" });
  await db.doc("users/helper").set({ teamId: "team1" });
  const token = await invite("new@x.com", "admin", claims("helper"));
  await db.doc("teams/team1/members/helper").delete();
  await fails(call("acceptTeamInvite", claims("new"), { token }), "permission-denied");
});

test("accept refuses someone already in another team", async () => {
  await makeTeam();
  await makeTeam("team2", "boss");
  const token = await invite("boss@x.com");
  await fails(call("acceptTeamInvite", claims("boss"), { token }), "failed-precondition");
  assert.equal((await user("boss")).teamId, "team2");
});

test("a free account can't create a team or invite anyone", async () => {
  await db.doc("users/free").set({ plan: "free" });
  await fails(call("createTeam", claims("free"), { teamName: "T" }), "failed-precondition");
  await fails(call("createTeam", claims("pro"), { teamName: "T" }), "failed-precondition");
  await makeTeam("old", "free", { plan: "free" }); // a team made before this check
  await fails(call("inviteTeamMember", claims("free"), { inviteEmail: "x@x.com" }), "failed-precondition");
  assert.equal(sent.length, 0);
});

test("a Business user and a verified Endorse admin can create a team", async () => {
  await db.doc("users/biz").set(BUSINESS);
  await call("createTeam", claims("biz"), { teamName: "T" });
  assert.ok((await user("biz")).teamId);
  await fails(call("createTeam", claims("fake", ADMIN_EMAILS[0], false), { teamName: "T" }), "failed-precondition");
  await call("createTeam", claims("staff", ADMIN_EMAILS[0]), { teamName: "T" });
  await admin.auth().createUser({ uid: "staff", email: ADMIN_EMAILS[0], emailVerified: true });
  await call("inviteTeamMember", claims("staff", ADMIN_EMAILS[0]), { inviteEmail: "x@x.com" });
});

test("plain members can't invite", async () => {
  await makeTeam();
  const token = await invite("new@x.com");
  await call("acceptTeamInvite", claims("new"), { token });
  await fails(call("inviteTeamMember", claims("new"), { inviteEmail: "x@x.com", role: "admin" }), "permission-denied");
});

test("a member's access ends with the owner's plan", async () => {
  await makeTeam();
  await call("acceptTeamInvite", claims("new"), { token: await invite("new@x.com") });
  await db.doc("users/owner").update({ planExpiresAt: inDays(-1) });
  const credit = await call("claimDocumentCredit", claims("new"), { kind: "download" });
  assert.deepEqual([credit.paid, credit.freeUsed], [false, 1]);
});

test("members who joined before this change follow the owner's plan too", async () => {
  await makeTeam();
  await db.doc("users/legacy").set({ plan: "business", teamId: "team1" });
  await db.doc("teams/team1/members/legacy").set({ role: "member", email: "legacy@x.com" });
  assert.equal((await call("claimDocumentCredit", claims("legacy"), { kind: "download" })).paid, true);
  await db.doc("users/owner").update({ plan: "free" });
  assert.equal((await call("claimDocumentCredit", claims("legacy"), { kind: "download" })).paid, false);
});

test("paying customers keep access, including old plans with no end date", async () => {
  await db.doc("users/polar").set({ ...BUSINESS, plan: "pro" });
  await db.doc("users/old").set({ plan: "pro" });
  await makeTeam("t", "oldowner", { plan: "business" });
  for (const id of ["polar", "old", "oldowner"]) {
    assert.equal((await call("claimDocumentCredit", claims(id), { kind: "download" })).paid, true, id);
  }
});

test("removing a member ends their access, but not a plan they pay for", async () => {
  await makeTeam();
  await db.doc("users/payer").set({ plan: "pro", paymentProvider: "polar", planExpiresAt: inDays(9) });
  for (const id of ["new", "payer"]) await call("acceptTeamInvite", claims(id), { token: await invite(`${id}@x.com`) });
  assert.equal((await user("payer")).plan, "pro");
  for (const id of ["new", "payer"]) await call("removeTeamMember", claims("owner"), { teamId: "team1", memberId: id });
  assert.equal((await user("new")).plan, "free");
  assert.equal((await call("claimDocumentCredit", claims("new"), { kind: "download" })).paid, false);
  assert.equal((await call("claimDocumentCredit", claims("payer"), { kind: "download" })).paid, true);
});

test("removal is limited to the team's own admins and members", async () => {
  await makeTeam();
  await makeTeam("team2", "boss");
  await fails(call("removeTeamMember", claims("boss"), { teamId: "team1", memberId: "owner" }), "permission-denied");
  await fails(call("removeTeamMember", claims("boss"), { teamId: "team2", memberId: "owner" }), "not-found");
  await fails(call("removeTeamMember", claims("owner"), { teamId: "team1", memberId: "owner" }), "failed-precondition");
  assert.equal((await user("owner")).teamId, "team1");
});

test("rules: clients can't create or change invites, and can cancel only their own", async () => {
  await makeTeam();
  await invite("new@x.com");
  const id = (await onlyInvite()).id;
  const forged = { teamId: "team1", toEmail: "evil@x.com", role: "admin", status: "pending", invitedBy: "evil@x.com" };
  assert.equal(await client("POST", "invites", claims("evil"), forged), 403);
  assert.equal(await client("POST", "invites", claims("owner"), { ...forged, invitedBy: "owner@x.com" }), 403);
  assert.equal(await client("PATCH", `invites/${id}`, claims("owner"), { role: "admin" }), 403);
  assert.equal(await client("GET", `invites/${id}`, claims("new", "new@x.com", false)), 403);
  assert.equal(await client("GET", `invites/${id}`, claims("new")), 200);
  assert.equal(await client("GET", `invites/${id}`, claims("owner")), 200);
  assert.equal(await client("DELETE", `invites/${id}`, claims("evil")), 403);
  assert.equal(await client("DELETE", `invites/${id}`, claims("owner")), 200);
});

test("rules: an admin address only counts once it is verified", async () => {
  await db.doc("users/someone").set({ plan: "free" });
  await db.doc("blogs/b").set({ title: "x" });
  const unverified = claims("fake", ADMIN_EMAILS[0], false);
  assert.equal(await client("GET", "users/someone", unverified), 403);
  assert.equal(await client("PATCH", "users/someone", unverified, { plan: "business" }), 403);
  assert.equal(await client("PATCH", "blogs/b", unverified, { title: "hacked" }), 403);
  for (const email of ADMIN_EMAILS) assert.equal(await client("GET", "users/someone", claims("staff", email)), 200);
});

test("rules: anyone can read published posts, but only admins can see drafts", async () => {
  await db.doc("blogs/b").set({ title: "Live" });
  await db.doc("blog_drafts/d").set({ title: "Not ready" });
  assert.equal(await client("GET", "blogs/b", claims("reader")), 200);
  assert.equal(await client("GET", "blog_drafts/d", claims("reader")), 403);
  assert.equal(await client("GET", "blog_drafts/d", claims("fake", ADMIN_EMAILS[0], false)), 403);
  assert.equal(await client("PATCH", "blog_drafts/d", claims("reader"), { title: "x" }), 403);
  assert.equal(await client("PATCH", "blog_drafts/d", claims("staff", ADMIN_EMAILS[0]), { title: "x" }), 200);
});

test("rules: people can't touch their own plan or team", async () => {
  await db.doc("users/me").set({ plan: "free", name: "Me" });
  for (const field of ["plan", "teamId", "paymentProvider", "polarCustomerId", "planStatus"]) {
    assert.equal(await client("PATCH", "users/me", claims("me"), { [field]: "business" }), 403, field);
  }
  assert.equal(await client("PATCH", "users/me", claims("me"), { name: "New" }), 200);
});

test("rules: invoices are private to the person who made them", async () => {
  const doc = "users/ada/invoices/inv-1";
  assert.equal(await client("PATCH", doc, claims("ada"), { number: "INV-2026-001" }), 200);
  assert.equal(await client("GET", doc, claims("ada")), 200);
  assert.equal(await client("GET", doc, claims("eve")), 403);
  assert.equal(await client("PATCH", doc, claims("eve"), { number: "x" }), 403);
  assert.equal(await client("DELETE", doc, claims("eve")), 403);
  assert.equal(await client("DELETE", doc, claims("ada")), 200);
});
