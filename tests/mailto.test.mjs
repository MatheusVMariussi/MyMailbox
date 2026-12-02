import assert from "node:assert/strict";
import test from "node:test";
import { MAILTO_HANDLER_URL, parseMailto } from "../src/lib/compose/mailto-utils.ts";

test("a bare address becomes the one recipient", () => {
	assert.deepEqual(parseMailto("mailto:maya@example.com"), { to: ["maya@example.com"], cc: [], bcc: [], subject: "", body: "" });
});

test("addresses, cc, bcc, subject and body are read, in any case, with percent-encoding undone", () => {
	const fields = parseMailto("MAILTO:maya@example.com,%20joe@example.com?CC=ana@example.com&bcc=me@example.com,boss@example.com&Subject=Vaga%20de%20Engenheiro&body=Oi%2C%0D%0Atudo%20bem%3F");
	assert.deepEqual(fields.to, ["maya@example.com", "joe@example.com"]);
	assert.deepEqual(fields.cc, ["ana@example.com"]);
	assert.deepEqual(fields.bcc, ["me@example.com", "boss@example.com"]);
	assert.equal(fields.subject, "Vaga de Engenheiro");
	assert.equal(fields.body, "Oi,\ntudo bem?");
});

test("to fields add to the addresses before the question mark, and a link may have none there", () => {
	assert.deepEqual(parseMailto("mailto:a@example.com?to=b@example.com").to, ["a@example.com", "b@example.com"]);
	assert.deepEqual(parseMailto("mailto:?to=b@example.com&subject=Oi").to, ["b@example.com"]);
});

test("a plus sign stays a plus sign, as RFC 6068 says", () => {
	const fields = parseMailto("mailto:joe+jobs@example.com?subject=C++%20e%20Go");
	assert.deepEqual(fields.to, ["joe+jobs@example.com"]);
	assert.equal(fields.subject, "C++ e Go");
});

test("the subject is one line and the first subject and body win", () => {
	const fields = parseMailto("mailto:a@example.com?subject=one%0D%0Atwo&subject=three&body=first&body=second");
	assert.equal(fields.subject, "one two");
	assert.equal(fields.body, "first");
});

test("unknown fields are ignored and a stray percent sign is kept as text", () => {
	const fields = parseMailto("mailto:a@example.com?in-reply-to=%3Cx%40y%3E&subject=100%&x=1");
	assert.deepEqual(fields, { to: ["a@example.com"], cc: [], bcc: [], subject: "100%", body: "" });
});

test("anything other than a mailto: link is refused", () => {
	assert.equal(parseMailto("https://example.com/?to=a@example.com"), null);
	assert.equal(parseMailto("javascript:alert(1)"), null);
	assert.equal(parseMailto(""), null);
});

test("what a link can put in the composer is bounded", () => {
	const many = Array.from({ length: 80 }, (_, index) => `u${index}@example.com`).join(",");
	const fields = parseMailto(`mailto:${many}?subject=${"s".repeat(900)}&body=${"b".repeat(60_000)}`);
	assert.equal(fields.to.length, 50);
	assert.equal(fields.subject.length, 500);
	assert.equal(fields.body.length, 50_000);
	assert.equal(parseMailto(`mailto:a@example.com?body=${"b".repeat(100_001)}`), null);
});

test("the handler URL gives the browser one %s for the whole link", () => {
	assert.equal(MAILTO_HANDLER_URL, "/compose?mailto=%s");
	// What Chrome and Firefox send, read the way the compose page reads it.
	const handed = MAILTO_HANDLER_URL.replace("%s", encodeURIComponent("mailto:maya@example.com?subject=Ol%C3%A1%20Maya"));
	const link = new URL(handed, "https://mail.example").searchParams.get("mailto");
	assert.equal(parseMailto(link).subject, "Olá Maya");
});

test("a link that waits for sign-in comes back while fresh, and only then", async () => {
	const { parsePendingMailto, pendingMailtoRecord, PENDING_MAILTO_TTL_MS } = await import("../src/lib/compose/mailto-utils.ts");
	const now = 1_000_000;
	const record = pendingMailtoRecord("mailto:maya@example.com?subject=Oi", now);
	assert.deepEqual(parsePendingMailto(record, now + 60_000).to, ["maya@example.com"]);
	assert.equal(parsePendingMailto(record, now + PENDING_MAILTO_TTL_MS + 1), null);
	assert.equal(parsePendingMailto(record, now - 1), null);
	assert.equal(parsePendingMailto(null, now), null);
	assert.equal(parsePendingMailto("{not json", now), null);
	assert.equal(parsePendingMailto(JSON.stringify({ link: "https://example.com", at: now }), now), null);
});
