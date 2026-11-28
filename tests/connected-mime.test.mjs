import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-connected-mime-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export { buildRawMessage, toMailbox } from "./src/lib/connections/mime.ts"; export { parseRawMime } from "./src/lib/email/parse.ts";`,
		resolveDir: root,
		sourcefile: "connected-mime-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	logLevel: "silent",
});
const { buildRawMessage, toMailbox, parseRawMime } = await import(pathToFileURL(join(directory, "entry.mjs")).href);

// A copy: a Buffer's .buffer is Node's shared pool, offsets and all.
const decode = (raw) => { const bytes = Buffer.from(raw, "base64url"); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); };

test("a reply with accents, both bodies, an attachment and an inline image survives a parse", async () => {
	const raw = buildRawMessage({
		from: "Matheus Mariussi <me@gmail.com>",
		to: ["\"Ana, Souza\" <ana@example.com>", "bob@example.com"],
		cc: ["Cecília <cecilia@example.com>"],
		bcc: ["hidden@example.com"],
		subject: "Re: Reunião às 15h ✅",
		text: "Olá, combinado.",
		html: "<p>Olá, <b>combinado</b>.</p><img src=\"cid:logo-1\">",
		headers: { "In-Reply-To": "<orig@mail.example.com>", References: "<orig@mail.example.com>", "Message-ID": "<ignored@x>" },
		attachments: [
			{ filename: "relatório.pdf", type: "application/pdf", content: new TextEncoder().encode("%PDF-1.4 fake").buffer, disposition: "attachment" },
			{ filename: "logo.png", type: "image/png", content: new Uint8Array([137, 80, 78, 71]).buffer, disposition: "inline", contentId: "logo-1" },
		],
	}, { messageId: "abc123@gmail.com", date: new Date("2026-11-28T12:00:00Z") });
	assert.match(raw, /^[A-Za-z0-9_-]+$/, "Gmail's raw field is base64url");
	const parsed = await parseRawMime(decode(raw));
	assert.equal(parsed.subject, "Re: Reunião às 15h ✅");
	assert.equal(parsed.messageId, "<abc123@gmail.com>", "our Message-ID, not a caller's duplicate");
	assert.match(parsed.inReplyTo, /orig@mail\.example\.com/);
	assert.match(parsed.fromAddr, /Matheus Mariussi/);
	assert.match(parsed.toAddr, /ana@example\.com/);
	assert.match(parsed.toAddr, /bob@example\.com/);
	assert.match(parsed.ccAddr, /Cecília/);
	assert.equal(parsed.text.trim(), "Olá, combinado.");
	assert.match(parsed.html, /<b>combinado<\/b>/);
	assert.deepEqual(parsed.attachments.map((item) => item.filename).sort(), ["logo.png", "relatório.pdf"]);
	const inline = parsed.attachments.find((item) => item.filename === "logo.png");
	assert.match(inline.contentId ?? "", /logo-1/);
	assert.match(Buffer.from(raw, "base64url").toString("utf8"), /^Bcc: /m, "Gmail reads Bcc from the raw message");
});

test("addresses are split into name and address", () => {
	assert.deepEqual(toMailbox("\"Ana, Souza\" <ana@example.com>"), { name: "Ana, Souza", addr: "ana@example.com" });
	assert.deepEqual(toMailbox("bob@example.com"), { addr: "bob@example.com" });
	assert.deepEqual(toMailbox("<carol@example.com>"), { addr: "carol@example.com" });
});

test("a message without subject or body still builds", async () => {
	const raw = buildRawMessage({ from: "me@gmail.com", to: ["a@example.com"], subject: "" }, { messageId: "empty@gmail.com" });
	const parsed = await parseRawMime(decode(raw));
	assert.equal(parsed.messageId, "<empty@gmail.com>");
});
