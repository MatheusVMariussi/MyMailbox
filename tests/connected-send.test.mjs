import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("connected-send", `
	export { openFileBucket } from "./tests/helpers/file-bucket.ts";
	export { connectGmailAccount } from "./src/lib/connections/accounts.ts";
	export { findConnectedSender } from "./src/lib/connections/send.ts";
	export { sendEmail } from "./src/lib/email/send.ts";
`);

const KEY = Buffer.alloc(32, 8).toString("base64");
const seed = `
	INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('owner', 'owner@example.com', 'hash', 'Owner Name', 'admin', 1, 1);
	INSERT INTO domains (id, user_id, hostname, zone_id, status, sending_provider, created_at) VALUES ('dom-real', 'owner', 'example.com', 'zone-1', 'active', 'cloudflare', 1);
	INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, use_all_domains, created_at) VALUES ('mb-real', 'owner', 'dom-real', 'owner', 'personal', 0, 1);
`;

/** Google's token endpoint and the Gmail API, as far as a send needs them. */
function stubGoogle(t) {
	const sends = [];
	const original = globalThis.fetch;
	globalThis.fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		if (url.host === "oauth2.googleapis.com" && url.pathname === "/token") return Response.json({ access_token: "ya29.test", expires_in: 3600 });
		if (url.pathname === "/upload/gmail/v1/users/me/messages/send") {
			assert.equal(url.searchParams.get("uploadType"), "multipart");
			const boundary = init.headers["Content-Type"].match(/boundary=(.+)$/)[1];
			const [, metadataPart, messagePart] = init.body.split(`--${boundary}`);
			const metadata = JSON.parse(metadataPart.split("\r\n\r\n")[1]);
			const mime = messagePart.slice(messagePart.indexOf("\r\n\r\n") + 4);
			sends.push({ threadId: metadata.threadId, mime });
			return Response.json({ id: `g-sent-${sends.length}`, threadId: metadata.threadId ?? `t-new-${sends.length}`, labelIds: ["SENT"] });
		}
		if (/\/messages\/g-sent-\d+$/.test(url.pathname) && url.searchParams.get("format") === "metadata") {
			const raw = sends.at(-1).mime;
			const messageId = raw.match(/^Message-ID: (.+)$/m)?.[1]?.trim();
			return Response.json({ payload: { headers: [{ name: "Message-ID", value: messageId }] } });
		}
		throw new Error(`unexpected request ${url}`);
	};
	t.after(() => { globalThis.fetch = original; });
	return sends;
}

async function setup(t) {
	const database = await newDatabase(t, seed);
	const bucketRoot = mkdtempSync(join(tmpdir(), "mymailbox-send-"));
	t.after(() => rmSync(bucketRoot, { recursive: true, force: true }));
	const cloudflareSends = [];
	const env = {
		...database.env,
		BUCKET: app.openFileBucket(bucketRoot),
		EMAIL: { send: async (message) => { cloudflareSends.push(message); return { messageId: `<cf-${cloudflareSends.length}@example.com>` }; } },
		OUTBOUND_QUEUE: { send: async () => undefined },
		CONNECTED_ACCOUNTS_KEY: KEY,
		GOOGLE_CLIENT_ID: "client",
		GOOGLE_CLIENT_SECRET: "secret",
	};
	globalThis.__testEnv = env;
	t.after(() => { delete globalThis.__testEnv; });
	const connection = await app.connectGmailAccount(env, {
		user: { id: "owner", name: "Owner Name" },
		tokens: { accessToken: "a", expiresAt: new Date(Date.now() + 3_600_000), refreshToken: "1//r", scope: "x" },
		client: { getProfile: async () => ({ emailAddress: "owner.name@gmail.com", historyId: "1", messagesTotal: 0 }) },
	});
	return { ...database, env, connection, cloudflareSends };
}

test("a send from the Gmail mailbox goes out through Gmail and is linked, not imported again", async (t) => {
	const ctx = await setup(t);
	const sends = stubGoogle(t);
	const result = await app.sendEmail(ctx.env, { userId: "owner", mailboxId: ctx.connection.mailboxId, from: "Owner Name <owner.name@gmail.com>", to: "Ana <ana@example.com>", subject: "Olá", text: "Tudo bem?" });

	assert.equal(ctx.cloudflareSends.length, 0, "Cloudflare is not involved");
	assert.equal(sends.length, 1);
	const raw = sends[0].mime;
	assert.match(raw, /^From: .*<owner\.name@gmail\.com>/m);
	assert.match(raw, /^To: .*<ana@example\.com>/m);
	const row = ctx.sqlite.prepare("SELECT status, provider_message_id FROM messages WHERE id = ?").get(result.id ?? result.messageId ?? ctx.sqlite.prepare("SELECT id FROM messages WHERE mailbox_id = ?").get(ctx.connection.mailboxId).id);
	assert.equal(row.status, "sent");
	assert.equal(`<${row.provider_message_id}>`, raw.match(/^Message-ID: (.+)$/m)[1].trim(), "the stored Message-ID is the one Gmail kept");
	const ref = ctx.sqlite.prepare("SELECT remote_id, state, remote_labels FROM connected_message_refs").get();
	assert.deepEqual({ ...ref }, { remote_id: "g-sent-1", state: "imported", remote_labels: '["SENT"]' });
});

test("a reply joins the Gmail thread of the message it answers", async (t) => {
	const ctx = await setup(t);
	const sends = stubGoogle(t);
	ctx.sqlite.exec(`
		INSERT INTO messages (id, user_id, mailbox_id, direction, provider_message_id, from_addr, to_addr, subject, status, read, starred, created_at)
		VALUES ('msg-parent', 'owner', '${ctx.connection.mailboxId}', 'inbound', '<orig@mail.example.com>', 'ana@example.com', 'owner.name@gmail.com', 'Pergunta', 'received', 1, 0, 1);
		INSERT INTO connected_message_refs (account_id, remote_id, remote_thread_id, message_id, remote_labels, state, updated_at)
		VALUES ('${ctx.connection.accountId}', 'g-parent', 't-parent', 'msg-parent', '["INBOX"]', 'imported', 1);
	`);
	await app.sendEmail(ctx.env, { userId: "owner", mailboxId: ctx.connection.mailboxId, from: "owner.name@gmail.com", to: "ana@example.com", subject: "Re: Pergunta", text: "Resposta", inReplyTo: "<orig@mail.example.com>", references: "<orig@mail.example.com>" });
	assert.equal(sends[0].threadId, "t-parent");
	assert.match(sends[0].mime, /^In-Reply-To: <orig@mail\.example\.com>/m);
});

test("other mailboxes keep sending through Cloudflare", async (t) => {
	const ctx = await setup(t);
	stubGoogle(t);
	assert.equal(await app.findConnectedSender(ctx.db, "mb-real", "owner@example.com"), null);
	assert.equal(await app.findConnectedSender(ctx.db, ctx.connection.mailboxId, "someone.else@gmail.com"), null, "only the account's own address goes through Gmail");
	await app.sendEmail(ctx.env, { userId: "owner", mailboxId: "mb-real", from: "owner@example.com", to: "ana@example.com", subject: "Hi", text: "hello" });
	assert.equal(ctx.cloudflareSends.length, 1);
});
