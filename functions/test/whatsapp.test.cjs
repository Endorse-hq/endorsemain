// Run with: npm run test:whatsapp. Sends nothing: calls to Meta are replaced.
const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const wa = require("../lib/whatsapp");

const realPost = (axios.default || axios).post;
afterEach(() => { (axios.default || axios).post = realPost; });

test("the code goes out as an approved template, in the body and the copy button", () => {
  const p = wa.codePayload("123456");
  assert.equal(p.type, "template");
  const [body, button] = p.template.components;
  assert.equal(body.parameters[0].text, "123456");
  assert.deepEqual([button.type, button.sub_type, button.index], ["button", "url", "0"]);
  assert.equal(button.parameters[0].text, "123456");
});

test("invite values are never empty and have no line breaks or tabs", () => {
  const p = wa.invitePayload({ signerName: "  ", senderName: "Ada\n\tObi", documentName: undefined, link: "https://x/y" });
  assert.deepEqual(p.template.components[0].parameters.map((v) => v.text), ["there", "Ada Obi", "a document", "https://x/y"]);
  assert.equal(wa.templateText("a".repeat(500), "x").length, 200);
});

test("sending returns Meta's message ID", async () => {
  let sent;
  (axios.default || axios).post = async (url, body) => { sent = { url, body }; return { data: { messages: [{ id: "wamid.1" }] } }; };
  assert.equal(await wa.sendWhatsAppMessage("tok", "555", "234801", wa.codePayload("123456")), "wamid.1");
  assert.match(sent.url, /\/555\/messages$/);
  assert.equal(sent.body.to, "234801");
});

test("a refused message is an error, and its summary has no token", async () => {
  (axios.default || axios).post = async () => {
    throw Object.assign(new Error("400"), { config: { headers: { Authorization: "Bearer tok" } }, response: { data: { error: { code: 132001, message: "Template name does not exist" } } } });
  };
  await assert.rejects(wa.sendWhatsAppMessage("tok", "555", "1", {}), (e) => {
    assert.equal(wa.whatsAppErrorSummary(e), "Meta error 132001: Template name does not exist");
    return true;
  });
});

test("delivery updates only move forward", () => {
  assert.ok(wa.advancesDelivery("sent", "delivered"));
  assert.ok(wa.advancesDelivery("failed", "delivered"));
  assert.ok(wa.advancesDelivery("sent", "failed"));
  assert.ok(!wa.advancesDelivery("read", "delivered"));
  assert.ok(!wa.advancesDelivery("viewed", "read"));
  assert.ok(!wa.advancesDelivery("delivered", "failed"));
  assert.ok(!wa.advancesDelivery("sent", "deleted"));
});
