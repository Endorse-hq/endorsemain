/**
 * Runs the signing and sharing functions and firestore.rules against local emulators (never the live project).
 *   cd functions && npm run test:signing      (needs Java 25 or newer)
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


const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PDF = "data:application/pdf;base64,JVBERi0xLjQK";
const owner = claims("owner"), ada = claims("ada"), ben = claims("ben"), eve = claims("eve");
const wa = (documentId, signerId) => ({ uid: `whatsapp-signer-${documentId}-${signerId}`, token: { documentId, signerId, signerType: "whatsapp" } });
const people = [{ name: "Ada", email: "ada@x.com" }, { name: "Ben", email: "ben@x.com" }];
const create = (extra = {}) => call("createSharedDocument", owner, { name: "Deal", pdfBase64: PDF, senderName: "Olu", signers: people, ...extra });
const position = { type: "signature", page: 1, x: 50, y: 80, scale: 1, data: PNG };
const sign = (auth, documentId, extra = {}) => call("submitSignature", auth, { documentId, signature_data: PNG, signature_positions: [position], ...extra });
const read = async (id) => (await db.doc(`documents/${id}`).get()).data();
const to = () => sent.map((m) => m.to).sort();

/** Runs a query as a client. Returns the status and how many documents came back. */
const list = async (auth, collectionId, field, op, value) => {
  const token = `${b64({ alg: "none", typ: "JWT" })}.${b64({ ...auth.token, sub: auth.uid, user_id: auth.uid, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 9999999999 })}.`;
  const res = await fetch(`http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId }], where: { fieldFilter: { field: { fieldPath: field }, op, value: { stringValue: value } } } } }),
  });
  const body = await res.json();
  return { status: res.status, count: Array.isArray(body) ? body.filter((r) => r.document).length : 0 };
};
const makeTeam = async () => {
  await db.doc("users/owner").set({ ...BUSINESS, teamId: "team1" });
  await db.doc("teams/team1").set({ name: "Team", ownerId: "owner" });
  for (const [id, role] of [["owner", "admin"], ["boss", "admin"], ["ada", "member"], ["ben", "member"]]) {
    await db.doc(`teams/team1/members/${id}`).set({ email: `${id}@x.com`, role });
    if (id !== "owner") await db.doc(`users/${id}`).set({ teamId: "team1" });
  }
};
/** Clears a field as a client (an update mask naming a field that isn't sent). */
const clear = async (docPath, auth, fields) => {
  const token = `${b64({ alg: "none", typ: "JWT" })}.${b64({ ...auth.token, sub: auth.uid, user_id: auth.uid, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 9999999999 })}.`;
  const res = await fetch(`http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}?${fields.map((f) => `updateMask.fieldPaths=${f}`).join("&")}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ fields: {} }),
  });
  await res.arrayBuffer();
  return res.status;
};

test("everyone at once: both invited, both sign, sealed once and verifiable", async () => {
  const { documentId, credit, signers } = await create();
  assert.deepEqual(to(), ["ada@x.com", "ben@x.com"]);
  assert.ok(signers.every((s) => s.delivered));
  assert.equal(credit.remaining, 2, "two signers use one free document");
  assert.deepEqual(await sign(ben, documentId), { complete: false });
  let d = await read(documentId);
  assert.equal(d.status, "pending"); assert.equal(d.signedCount, 1); assert.equal(d.documentHash, undefined);
  sent.length = 0;
  assert.deepEqual(await sign(ada, documentId), { complete: true });
  assert.deepEqual(to(), ["ada@x.com", "ben@x.com", "owner@x.com"]);
  d = await read(documentId);
  assert.equal(d.status, "completed");
  const v = await call("verifyDocument", undefined, { hash: d.documentHash });
  assert.equal(v.intact, true); assert.equal(v.signers.length, 2); assert.equal(v.signers[0].contact, "a**@x.com");
  await db.doc(`documents/${documentId}/signatures/s1`).update({ signature_data: "changed" });
  assert.equal((await call("verifyDocument", undefined, { hash: d.documentHash })).intact, false);
  const events = (await db.collection(`documents/${documentId}/audit`).get()).docs.map((x) => x.get("type")).sort();
  assert.deepEqual(events, ["created", "sealed", "signed", "signed"]);
});

test("in order: the second person can't sign early and is invited when it's their turn", async () => {
  const { documentId } = await create({ signingOrder: "sequence" });
  assert.deepEqual(to(), ["ada@x.com"]);
  await fails(sign(ben, documentId), "failed-precondition");
  sent.length = 0;
  await sign(ada, documentId);
  assert.ok(sent.some((m) => m.to === "ben@x.com" && /to sign/.test(m.subject)));
  assert.deepEqual(await sign(ben, documentId), { complete: true });
});

test("two signatures at the same moment are both saved", async () => {
  const { documentId } = await create();
  const results = await Promise.all([sign(ada, documentId), sign(ben, documentId)]);
  assert.equal(results.filter((r) => r.complete).length, 1);
  assert.equal((await db.collection(`documents/${documentId}/signatures`).get()).size, 2);
  const d = await read(documentId);
  assert.equal((await call("verifyDocument", undefined, { hash: d.documentHash })).intact, true);
});

test("strangers, unverified emails and repeat signatures are refused", async () => {
  const { documentId } = await create();
  await fails(sign(eve, documentId), "permission-denied");
  await fails(sign(claims("ada", "ada@x.com", false), documentId), "permission-denied");
  await fails(sign(owner, documentId), "permission-denied");
  await sign(ada, documentId);
  await fails(sign(ada, documentId), "already-exists");
});

test("a signer can only fill in their own fields, all of them, where the sender put them", async () => {
  const fields = [{ signerIndex: 0, type: "signature", page: 1, x: 20, y: 70, scale: 1 }, { signerIndex: 0, type: "date", page: 2, x: 20, y: 75, scale: 1 }, { signerIndex: 1, type: "signature", page: 1, x: 80, y: 70, scale: 1 }];
  const { documentId } = await create({ fields });
  const own = [{ fieldId: "f1", data: PNG, x: 99, page: 1 }, { fieldId: "f2", data: "1 Jan 2027" }];
  await fails(sign(ada, documentId, { signature_positions: [...own, { fieldId: "f3", data: PNG }] }), "permission-denied");
  await fails(sign(ada, documentId, { signature_positions: [own[0]] }), "failed-precondition");
  await fails(sign(ada, documentId, { signature_positions: [{ ...own[0], data: "https://evil/x.png" }, own[1]] }), "invalid-argument");
  await sign(ada, documentId, { signature_positions: own });
  const saved = (await db.doc(`documents/${documentId}/signatures/s1`).get()).data().signature_positions;
  assert.equal(saved[0].x, 20); assert.equal(saved[1].page, 2);
});

test("a cancelled document can't be signed, and a finished one can't be cancelled", async () => {
  const { documentId } = await create();
  await sign(ada, documentId);
  await fails(call("cancelDocument", ada, { documentId }), "permission-denied");
  await call("cancelDocument", owner, { documentId });
  await fails(sign(ben, documentId), "failed-precondition");
  await fails(call("remindSigners", owner, { documentId }), "failed-precondition");
  const second = await create();
  await sign(ada, second.documentId); await sign(ben, second.documentId);
  await fails(call("cancelDocument", owner, { documentId: second.documentId }), "failed-precondition");
});

test("a cancelled single-signer document can't be signed or reopened", async () => {
  await db.doc("documents/one").set({ name: "One", ownerEmail: "owner@x.com", recipientEmail: "ada@x.com", status: "pending", creditOk: true });
  await call("cancelDocument", owner, { documentId: "one" });
  assert.equal(await client("PATCH", "documents/one", ada, { status: "signed", signature_data: PNG }), 403);
  assert.equal(await client("PATCH", "documents/one", owner, { status: "pending" }), 403);
});

test("reminders go only to people who can sign now", async () => {
  const { documentId } = await create({ signingOrder: "sequence" });
  sent.length = 0;
  await call("remindSigners", owner, { documentId });
  assert.deepEqual(to(), ["ada@x.com"]);
  await fails(call("remindSigners", owner, { documentId, signerId: "s2" }), "failed-precondition");
  await fails(call("remindSigners", eve, { documentId }), "permission-denied");
});

test("bad lists of signers are refused and use no free document", async () => {
  await fails(create({ signers: [people[0], { email: "ADA@x.com" }] }), "invalid-argument");
  await fails(create({ signers: [people[0]] }), "invalid-argument");
  await fails(create({ signers: [people[0], { channel: "whatsapp", phone: "123" }] }), "invalid-argument");
  await fails(create({ pdfBase64: "data:text/html;base64,AAAA" }), "invalid-argument");
  assert.equal((await user("owner"))?.freeDocsUsed, undefined);
  await db.doc("users/owner").set({ freeDocsUsed: 3 });
  await fails(create(), "resource-exhausted");
  assert.equal((await db.collection("documents").get()).size, 0);
});

test("email and WhatsApp signers on one document", async () => {
  process.env.FUNCTIONS_EMULATOR = "true";
  try {
    const { documentId } = await create({ signers: [people[0], { name: "Wale", channel: "whatsapp", phone: "+234 801 234 5678" }] });
    await fails(call("getWhatsAppSigningInfo", undefined, { documentId }), "not-found");
    assert.match((await call("getWhatsAppSigningInfo", undefined, { documentId, signerId: "s2" })).maskedPhone, /5678$/);
    await call("sendWhatsAppOTP", undefined, { documentId, signerId: "s2" });
    const { otp } = (await db.doc(`whatsapp_otps/${documentId}_s2`).get()).data();
    await fails(call("verifyWhatsAppOTP", undefined, { documentId, signerId: "s2", otp: otp === "111111" ? "222222" : "111111" }), "unauthenticated");
    const { customToken } = await call("verifyWhatsAppOTP", undefined, { documentId, signerId: "s2", otp });
    const c = JSON.parse(Buffer.from(customToken.split(".")[1], "base64url"));
    assert.equal(c.uid, `whatsapp-signer-${documentId}-s2`); assert.equal(c.claims.signerId, "s2");
    await fails(sign(wa("another", "s2"), documentId), "permission-denied");
    await fails(sign(wa(documentId, "s1"), documentId), "permission-denied");
    await sign(wa(documentId, "s2"), documentId);
    assert.deepEqual(await sign(ada, documentId), { complete: true });
  } finally { delete process.env.FUNCTIONS_EMULATOR; }
});

test("rules: signers can read the shared document but nobody can write it from a browser", async () => {
  const { documentId } = await create();
  await sign(ada, documentId);
  const doc = `documents/${documentId}`;
  for (const who of [owner, ada, ben, wa(documentId, "s2")]) {
    assert.equal(await client("GET", doc, who), 200, who.uid);
    assert.equal(await client("GET", `${doc}/signatures/s1`, who), 200, who.uid);
  }
  for (const who of [eve, claims("ada", "ada@x.com", false), wa("other", "s2")]) {
    assert.equal(await client("GET", doc, who), 403, who.uid);
    assert.equal(await client("GET", `${doc}/signatures/s1`, who), 403, who.uid);
  }
  for (const who of [owner, ada, ben]) {
    assert.equal(await client("PATCH", doc, who, { status: "signed", signature_data: "x" }), 403);
    assert.equal(await client("PATCH", doc, who, { name: "Other" }), 403);
    assert.equal(await client("PATCH", `${doc}/signatures/s1`, who, { signature_data: "x" }), 403);
  }
  assert.equal(await client("PATCH", "documents/fake", owner, { ownerEmail: "owner@x.com", signers: "x" }), 403);
  assert.equal(await client("DELETE", doc, owner), 403, "someone has already signed");
  assert.deepEqual(await list(ada, "documents", "signerEmails", "ARRAY_CONTAINS", "ada@x.com"), { status: 200, count: 1 });
  assert.equal((await list(eve, "documents", "signerEmails", "ARRAY_CONTAINS", "ada@x.com")).status, 403);
});

test("rules: older single-signer documents still work", async () => {
  await db.doc("documents/one").set({ name: "One", ownerEmail: "owner@x.com", recipientEmail: "ada@x.com", status: "pending", creditOk: true });
  assert.equal(await client("GET", "documents/one", ada), 200);
  assert.equal(await client("GET", "documents/one", eve), 403);
  assert.deepEqual(await list(ada, "documents", "recipientEmail", "EQUAL", "ada@x.com"), { status: 200, count: 1 });
  assert.deepEqual(await list(owner, "documents", "ownerEmail", "EQUAL", "owner@x.com"), { status: 200, count: 1 });
  assert.equal(await client("PATCH", "documents/one", eve, { status: "signed", signature_data: PNG }), 403);
  assert.equal(await client("PATCH", "documents/one", ada, { status: "signed", signature_data: PNG }), 200);
  const { hash } = await call("sealSignedDocument", ada, { documentId: "one" });
  assert.equal((await call("verifyDocument", undefined, { hash })).intact, true);
  await db.doc("documents/phone").set({ name: "P", ownerEmail: "owner@x.com", channel: "whatsapp", recipientPhone: "+2348012345678", status: "pending", creditOk: true });
  const signer = { uid: "whatsapp-signer-phone", token: { documentId: "phone", signerType: "whatsapp" } };
  assert.equal(await client("GET", "documents/phone", signer), 200);
  assert.equal(await client("PATCH", "documents/phone", signer, { status: "signed", signature_data: PNG }), 200);
});

test("rules: documents are private until the owner shares them with their own team", async () => {
  await makeTeam();
  await db.doc("documents/d1").set({ name: "D", ownerEmail: "owner@x.com", ownerUid: "owner", recipientEmail: "c@x.com", status: "pending" });
  assert.equal(await client("GET", "documents/d1", ada), 403);
  assert.equal(await client("PATCH", "documents/d1", ada, { teamId: "team1" }), 403);
  assert.equal(await client("PATCH", "documents/d1", owner, { teamId: "someone-elses" }), 403);
  assert.equal(await client("PATCH", "documents/d1", owner, { teamId: "team1" }), 200);
  assert.equal(await client("GET", "documents/d1", ada), 200);
  assert.deepEqual(await list(ada, "documents", "teamId", "EQUAL", "team1"), { status: 200, count: 1 });
  assert.equal((await list(eve, "documents", "teamId", "EQUAL", "team1")).status, 403);
  assert.equal(await client("PATCH", "documents/d1", ada, { name: "x" }), 403);
  assert.equal(await client("DELETE", "documents/d1", ada), 403);
  assert.equal(await clear("documents/d1", owner, ["teamId"]), 200);
  assert.equal(await client("GET", "documents/d1", ada), 403);
  await db.doc("documents/d1").update({ teamId: "team1", status: "signed", documentHash: "h" });
  assert.equal(await client("DELETE", "documents/d1", claims("boss")), 403, "signed documents stay locked");
  assert.equal(await clear("documents/d1", owner, ["teamId"]), 200, "a signed document can stop being shared");
  await db.doc("documents/d1").update({ teamId: "team1", status: "pending" });
  assert.equal(await client("DELETE", "documents/d1", claims("boss")), 200);
});

test("rules: shared templates", async () => {
  await makeTeam();
  assert.equal(await client("PATCH", "templates/t1", ada, { ownerUid: "ada", title: "T" }), 200);
  assert.equal(await client("GET", "templates/t1", ben), 403);
  assert.equal(await client("PATCH", "templates/t1", ada, { teamId: "other" }), 403);
  assert.equal(await client("PATCH", "templates/t1", ada, { teamId: "team1" }), 200);
  assert.deepEqual(await list(ben, "templates", "teamId", "EQUAL", "team1"), { status: 200, count: 1 });
  assert.deepEqual(await list(ada, "templates", "ownerUid", "EQUAL", "ada"), { status: 200, count: 1 });
  assert.equal(await client("GET", "templates/t1", eve), 403);
  assert.equal(await client("PATCH", "templates/t1", ben, { title: "x" }), 403);
  assert.equal(await client("DELETE", "templates/t1", ben), 403);
  assert.equal(await client("PATCH", "templates/t1", claims("boss"), { title: "Better" }), 200);
  assert.equal(await client("PATCH", "templates/t1", claims("boss"), { ownerUid: "boss" }), 403);
  assert.equal(await client("DELETE", "templates/t1", claims("boss")), 200);
});

test("leaving the team ends access both ways, and items stay with their owner", async () => {
  await makeTeam();
  await db.doc("templates/t1").set({ ownerUid: "ada", title: "T", teamId: "team1" });
  await db.doc("templates/t2").set({ ownerUid: "ben", title: "T2", teamId: "team1" });
  await db.doc("documents/d1").set({ name: "D", ownerEmail: "ada@x.com", ownerUid: "ada", status: "completed", teamId: "team1" });
  await call("removeTeamMember", owner, { teamId: "team1", memberId: "ada" });
  assert.equal(await client("GET", "templates/t2", ada), 403);
  assert.equal(await client("GET", "templates/t1", ben), 403);
  assert.equal(await client("GET", "documents/d1", ben), 403);
  assert.equal(await client("GET", "templates/t1", ada), 200);
  assert.equal((await db.doc("templates/t2").get()).get("teamId"), "team1");
});

test("a Business sender's logo and colour are used in the invitation", async () => {
  await db.doc("users/owner").set({ ...BUSINESS, branding: { primaryColor: "#112233", logoUrl: PNG } });
  await create();
  assert.match(sent[0].html, /#112233/); assert.match(sent[0].html, /cid:sender-logo/); assert.equal(sent[0].attachments.length, 1);
  sent.length = 0;
  await db.doc("users/owner").set({ branding: { primaryColor: "#112233", logoUrl: PNG } });
  await create();
  assert.doesNotMatch(sent[0].html, /#112233/);
});
