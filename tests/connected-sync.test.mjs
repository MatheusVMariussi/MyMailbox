import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("connected-sync", `
	export { openFileBucket } from "./tests/helpers/file-bucket.ts";
	export { connectGmailAccount, listConnectedAccounts } from "./src/lib/connections/accounts.ts";
	export { handleConnectedSyncMessage, runConnectedSync } from "./src/lib/connections/sync.ts";
	export { GmailApiError, GmailHistoryExpiredError } from "./src/lib/connections/gmail-api.ts";
	export { createGmailProvider } from "./src/lib/connections/gmail-provider.ts";
`);

const KEY = Buffer.alloc(32, 5).toString("base64");
const EMAIL = "me@gmail.com";
const seed = `
	INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('owner', 'owner@example.com', 'hash', 'Owner', 'admin', 1, 1);
`;

function rawMessage({ subject, from = "Sender <sender@example.net>", to = EMAIL, messageId }) {
	const mime = [
		`From: ${from}`,
		`To: ${to}`,
		`Subject: ${subject}`,
		`Message-ID: <${messageId}>`,
		"Date: Fri, 27 Nov 2026 10:00:00 +0000",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		`Body of ${subject}`,
		"",
	].join("\r\n");
	return Buffer.from(mime).toString("base64url");
}

/** An in-memory Gmail mailbox with a history log, recording every write call. */
function fakeGmail({ pageSize = 10 } = {}) {
	const messages = new Map();
	const labels = new Map([["Label_1", { id: "Label_1", name: "Work", type: "user" }]]);
	const history = [];
	let historyId = 100;
	let expired = false;
	const calls = [];
	// Downloading one of these brings the whole run down, as a Worker past its memory does: the error
	// escapes the per-message handling, so only an attempt counted beforehand records it.
	const crashing = new Set();
	const rateLimited = new Set();
	const state = { refuseColors: false };
	const sizes = new Map();
	const downloads = new Map();
	const meta = (m) => ({ id: m.id, threadId: m.threadId, labelIds: [...m.labelIds], historyId: String(historyId), internalDate: m.internalDate, sizeEstimate: sizes.get(m.id) ?? m.raw.length });
	const log = (record) => { historyId += 1; history.push({ id: String(historyId), ...record }); };
	const client = {
		async getProfile() { return { emailAddress: EMAIL, historyId: String(historyId), messagesTotal: messages.size }; },
		// Gmail may return fewer than asked; pages of 10 by default make paging visible.
		async listMessages({ pageToken, maxResults = pageSize }) {
			const size = Math.min(pageSize, maxResults);
			const visible = [...messages.values()].filter((m) => !["DRAFT", "SPAM", "TRASH"].some((label) => m.labelIds.includes(label)));
			const start = Number(pageToken ?? 0);
			const next = start + size < visible.length ? String(start + size) : undefined;
			return { messages: visible.slice(start, start + size).map((m) => ({ id: m.id, threadId: m.threadId })), nextPageToken: next };
		},
		async getRawMessage(id) {
			downloads.set(id, (downloads.get(id) ?? 0) + 1);
			if (crashing.has(id)) throw new Error(`run brought down while downloading ${id}`);
			if (rateLimited.has(id)) throw new app.GmailApiError(429, "rateLimitExceeded", "Gmail API GET failed (429)");
			const m = messages.get(id);
			return m ? { ...meta(m), raw: m.raw } : null;
		},
		async getMessageMeta(id) { const m = messages.get(id); return m ? meta(m) : null; },
		async getMessageHeader() { return null; },
		async listHistory(start) {
			if (expired) throw new app.GmailHistoryExpiredError();
			return { history: history.filter((record) => Number(record.id) > Number(start)), historyId: String(historyId) };
		},
		async listLabels() { return [...labels.values()]; },
		async createLabel(name, color) {
			if (color && state.refuseColors) throw new app.GmailApiError(400, "invalidArgument", "Label color is not allowed");
			calls.push(["createLabel", name, color]);
			const label = { id: `Label_${labels.size + 1}`, name, type: "user", ...(color ? { color } : {}) };
			labels.set(label.id, label);
			return label;
		},
		async setLabelColor(id, color) {
			if (state.refuseColors) throw new app.GmailApiError(400, "invalidArgument", "Label color is not allowed");
			calls.push(["labelColor", id, color]);
			labels.get(id).color = color;
			return labels.get(id);
		},
		async renameLabel(id, name) { calls.push(["renameLabel", id, name]); labels.get(id).name = name; return labels.get(id); },
		async deleteLabel(id) { calls.push(["deleteLabel", id]); labels.delete(id); },
		async modifyMessage(id, add, remove) {
			calls.push(["modify", id, add, remove]);
			const m = messages.get(id);
			if (!m) return null;
			m.labelIds = [...new Set([...m.labelIds.filter((label) => !remove.includes(label)), ...add])];
			log({ labelsAdded: [{ message: meta(m), labelIds: add }] });
			return meta(m);
		},
		async trashMessage(id) { calls.push(["trash", id]); const m = messages.get(id); if (!m) return null; m.labelIds = [...m.labelIds.filter((l) => l !== "INBOX"), "TRASH"]; log({ labelsAdded: [{ message: meta(m), labelIds: ["TRASH"] }] }); return meta(m); },
		async untrashMessage(id) { calls.push(["untrash", id]); const m = messages.get(id); if (!m) return null; m.labelIds = m.labelIds.filter((l) => l !== "TRASH"); log({ labelsRemoved: [{ message: meta(m), labelIds: ["TRASH"] }] }); return meta(m); },
		async sendRawMessage() { throw new Error("not used"); },
	};
	return {
		client,
		// The sync talks to providers; this one is the real Gmail provider over the simulated API.
		provider: app.createGmailProvider(client),
		calls,
		labels,
		messages,
		crashing,
		rateLimited,
		sizes,
		downloads,
		state,
		add(id, labelIds, subject = id, internalDate = "1795800000000") {
			const m = { id, threadId: `t-${id}`, labelIds, raw: rawMessage({ subject, messageId: `${id}@mail.gmail.com` }), internalDate };
			messages.set(id, m);
			log({ messagesAdded: [{ message: meta(m) }] });
		},
		relabel(id, add = [], remove = []) {
			const m = messages.get(id);
			m.labelIds = [...new Set([...m.labelIds.filter((label) => !remove.includes(label)), ...add])];
			if (add.length) log({ labelsAdded: [{ message: meta(m), labelIds: add }] });
			if (remove.length) log({ labelsRemoved: [{ message: meta(m), labelIds: remove }] });
		},
		remove(id) { messages.delete(id); log({ messagesDeleted: [{ message: { id, threadId: `t-${id}` } }] }); },
		expire() { expired = true; },
	};
}

/** An R2 bucket whose writes fail for keys containing any of `failingKeys`, to break one import. */
function failingBucket(bucket, failingKeys) {
	return new Proxy(bucket, {
		get(target, property) {
			if (property === "put") return async (key, ...rest) => {
				if (failingKeys.some((part) => key.includes(part))) throw new Error(`storage refused ${key}`);
				return target.put(key, ...rest);
			};
			const value = target[property];
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

async function setup(t, { failingKeys = [], pageSize } = {}) {
	const database = await newDatabase(t, seed);
	const bucketRoot = mkdtempSync(join(tmpdir(), "mymailbox-sync-"));
	t.after(() => rmSync(bucketRoot, { recursive: true, force: true }));
	const queued = [];
	const env = {
		...database.env,
		BUCKET: failingBucket(app.openFileBucket(bucketRoot), failingKeys),
		OUTBOUND_QUEUE: { send: async (body, options) => { queued.push({ body, options }); } },
		CONNECTED_ACCOUNTS_KEY: KEY,
		GOOGLE_CLIENT_ID: "id",
		GOOGLE_CLIENT_SECRET: "secret",
	};
	globalThis.__testEnv = env;
	const originalFetch = globalThis.fetch;
	// No test reaches the network (Gravatar lookups for new senders included).
	globalThis.fetch = async () => { throw new Error("network disabled in tests"); };
	t.after(() => { delete globalThis.__testEnv; globalThis.fetch = originalFetch; });
	const gmail = fakeGmail({ pageSize });
	const connection = await app.connectGmailAccount(env, {
		user: { id: "owner", name: "Owner" },
		tokens: { accessToken: "a", expiresAt: new Date(Date.now() + 3_600_000), refreshToken: "1//r", scope: "x" },
		client: gmail.client,
	});
	const sync = async () => app.runConnectedSync(env, connection.accountId, { provider: gmail.provider });
	const syncUntilSettled = async () => {
		for (let run = 0; run < 20; run++) {
			if ((await sync()) !== "requeued") return;
		}
		throw new Error("sync never settled");
	};
	const local = (remoteId) => database.sqlite.prepare(`
		SELECT m.id, m.status, m.read, m.starred, m.direction, m.subject, m.created_at, r.state, r.remote_labels
		FROM connected_message_refs r LEFT JOIN messages m ON m.id = r.message_id
		WHERE r.remote_id = ?`).get(remoteId);
	const account = () => database.sqlite.prepare("SELECT status, history_id, import_total, import_done, writeback_cursor FROM connected_accounts WHERE id = ?").get(connection.accountId);
	return { ...database, env, gmail, connection, sync, syncUntilSettled, local, account, queued };
}

test("the first import mirrors every message but drafts, spam and trash, with its Gmail state", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("inbox-unread", ["INBOX", "UNREAD"], "Hello", "1795800000000");
	ctx.gmail.add("archived-starred", ["STARRED", "Label_1"], "Kept");
	ctx.gmail.add("sent", ["SENT"], "Reply");
	ctx.gmail.add("promo", ["INBOX", "CATEGORY_PROMOTIONS"], "Sale");
	ctx.gmail.add("order", ["INBOX", "CATEGORY_PROMOTIONS"], "Seu pedido foi enviado");
	ctx.gmail.add("code", ["INBOX", "CATEGORY_UPDATES"], "Seu código de verificação");
	ctx.gmail.add("draft", ["DRAFT"], "Draft");
	ctx.gmail.add("spam", ["SPAM"], "Spam");
	await ctx.syncUntilSettled();

	assert.deepEqual({ ...ctx.account(), writeback_cursor: undefined }, { status: "active", history_id: "108", import_total: 6, import_done: 6, writeback_cursor: undefined });
	const inbox = ctx.local("inbox-unread");
	assert.deepEqual([inbox.status, inbox.read, inbox.starred, inbox.direction, inbox.subject], ["received", 0, 0, "inbound", "Hello"]);
	assert.equal(inbox.created_at, 1795800000, "the date is Gmail's, not the import's");
	assert.deepEqual([ctx.local("archived-starred").status, ctx.local("archived-starred").starred], ["archived", 1]);
	assert.deepEqual([ctx.local("sent").status, ctx.local("sent").direction], ["sent", "outbound"]);
	const categoryOf = (id) => ctx.sqlite.prepare("SELECT category FROM messages WHERE id = ?").get(ctx.local(id).id).category;
	assert.equal(categoryOf("promo"), "promotions");
	assert.equal(categoryOf("order"), "transactions", "an order beats Gmail's Promotions label");
	assert.equal(categoryOf("code"), null, "Gmail's Updates alone is not a transaction");
	assert.equal(ctx.local("draft"), undefined);
	assert.equal(ctx.local("spam"), undefined);
	const work = ctx.sqlite.prepare("SELECT l.name FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id = ?").all(ctx.local("archived-starred").id);
	assert.deepEqual(work.map((row) => row.name), ["Work"], "Gmail labels become mailbox labels");
	assert.equal(ctx.gmail.calls.length, 0, "importing writes nothing to Gmail");

	const before = ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n;
	await ctx.syncUntilSettled();
	assert.equal(ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n, before, "another run imports nothing twice");
	assert.equal(ctx.gmail.calls.length, 0);
});


test("a sender override from the user decides the category of imported mail before Gmail's label and the transaction check", async (t) => {
	const ctx = await setup(t);
	ctx.sqlite.prepare("INSERT INTO mailbox_sender_preferences (id, mailbox_id, sender_address, category_override, updated_at) VALUES ('p1', ?, 'sender@example.net', 'inbox', 1)").run(ctx.connection.mailboxId);
	ctx.gmail.add("promo", ["INBOX", "CATEGORY_PROMOTIONS"], "Sale");
	ctx.gmail.add("order", ["INBOX"], "Seu pedido foi enviado");
	await ctx.syncUntilSettled();
	const categoryOf = (id) => ctx.sqlite.prepare("SELECT category FROM messages WHERE id = ?").get(ctx.local(id).id).category;
	assert.equal(categoryOf("promo"), null);
	assert.equal(categoryOf("order"), null);
	ctx.sqlite.prepare("UPDATE mailbox_sender_preferences SET category_override = 'promotions'").run();
	ctx.gmail.add("later", ["INBOX"], "Seu pedido foi entregue", "1795800001000");
	await ctx.syncUntilSettled();
	assert.equal(categoryOf("later"), "promotions");
});
test("changes made in Gmail reach the local copies", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX", "UNREAD"]);
	ctx.gmail.add("b", ["INBOX"]);
	ctx.gmail.add("c", ["INBOX"]);
	await ctx.syncUntilSettled();

	ctx.gmail.relabel("a", [], ["UNREAD"]);
	ctx.gmail.relabel("b", ["TRASH"], ["INBOX"]);
	ctx.gmail.remove("c");
	ctx.gmail.add("d", ["INBOX", "UNREAD"], "New one");
	await ctx.syncUntilSettled();

	assert.equal(ctx.local("a").read, 1);
	assert.equal(ctx.local("b").status, "trash");
	assert.equal(ctx.local("c"), undefined, "deleted in Gmail, deleted here");
	assert.deepEqual([ctx.local("d").status, ctx.local("d").subject], ["received", "New one"]);
	assert.equal(ctx.gmail.calls.length, 0, "following Gmail never writes back to it");
});

test("changes made here reach Gmail once, without echoing back", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX", "UNREAD"]);
	ctx.gmail.add("b", ["INBOX"]);
	await ctx.syncUntilSettled();

	ctx.sqlite.prepare("UPDATE messages SET read = 1, status = 'archived' WHERE id = ?").run(ctx.local("a").id);
	ctx.sqlite.prepare("UPDATE messages SET starred = 1 WHERE id = ?").run(ctx.local("b").id);
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.calls, [
		["modify", "a", [], ["INBOX", "UNREAD"]],
		["modify", "b", ["STARRED"], []],
	]);
	assert.deepEqual(ctx.gmail.messages.get("a").labelIds, []);
	assert.equal(ctx.local("a").status, "archived", "reading Gmail back keeps the local change");

	ctx.gmail.calls.length = 0;
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.calls, [], "a second run has nothing to send");

	ctx.sqlite.prepare("UPDATE messages SET status = 'trash' WHERE id = ?").run(ctx.local("b").id);
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.calls, [["trash", "b"]]);
	ctx.sqlite.prepare("UPDATE messages SET status = 'received' WHERE id = ?").run(ctx.local("b").id);
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.calls.at(-1)[0], "modify");
	assert.ok(ctx.gmail.calls.some(([op]) => op === "untrash"), "restoring takes it out of Gmail's Trash");
	assert.ok(ctx.gmail.messages.get("b").labelIds.includes("INBOX"));
});

test("a permanent delete here moves the message to Gmail's Trash and keeps it out until it leaves", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX"]);
	await ctx.syncUntilSettled();
	ctx.sqlite.prepare("DELETE FROM messages WHERE id = ?").run(ctx.local("a").id);
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.calls, [["trash", "a"]]);
	assert.equal(ctx.local("a").state, "tombstone");
	assert.equal(ctx.local("a").id, null, "not imported again while in Trash");

	ctx.gmail.relabel("a", ["INBOX"], ["TRASH"]);
	await ctx.syncUntilSettled();
	assert.equal(ctx.local("a").state, "imported", "back once it left Gmail's Trash");
	assert.equal(ctx.local("a").status, "received");
});

test("labels follow renames and creations on both sides", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX", "Label_1"]);
	await ctx.syncUntilSettled();
	const work = ctx.sqlite.prepare("SELECT id FROM labels WHERE name = 'Work'").get();
	ctx.sqlite.prepare("UPDATE labels SET name = 'Job' WHERE id = ?").run(work.id);
	ctx.sqlite.prepare("INSERT INTO labels (id, user_id, mailbox_id, name, color, created_at) VALUES ('lbl-local', 'owner', ?, 'Receipts', '#2563eb', 1)").run(ctx.connection.mailboxId);
	ctx.gmail.labels.set("Label_9", { id: "Label_9", name: "Travel", type: "user" });
	await ctx.syncUntilSettled();
	assert.ok(ctx.gmail.calls.some(([op, id, name]) => op === "renameLabel" && id === "Label_1" && name === "Job"));
	assert.ok(ctx.gmail.calls.some(([op, name]) => op === "createLabel" && name === "Receipts"));
	assert.ok(ctx.sqlite.prepare("SELECT 1 FROM labels WHERE name = 'Travel' AND mailbox_id = ?").get(ctx.connection.mailboxId));
});

test("label colours: a colour chosen here goes to Gmail, and a Gmail colour follows Gmail", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.labels.get("Label_1").color = { backgroundColor: "#16a766", textColor: "#ffffff" };
	ctx.gmail.labels.set("Label_2", { id: "Label_2", name: "Plain", type: "user" });
	ctx.gmail.add("a", ["INBOX"]);
	await ctx.syncUntilSettled();
	const color = (name) => ctx.sqlite.prepare("SELECT color FROM labels WHERE name = ? AND mailbox_id = ?").get(name, ctx.connection.mailboxId).color;
	assert.equal(color("Work"), "#16a766");
	assert.equal(color("Plain"), "#2563eb", "an uncoloured Gmail label shows the default colour");
	assert.equal(ctx.gmail.calls.filter(([op]) => op === "labelColor").length, 0, "nothing is repainted in Gmail");

	ctx.sqlite.prepare("UPDATE labels SET color = '#dc2626' WHERE name = 'Plain'").run();
	ctx.sqlite.prepare("INSERT INTO labels (id, user_id, mailbox_id, name, color, created_at) VALUES ('lbl-new', 'owner', ?, 'Receipts', '#7c3aed', 1)").run(ctx.connection.mailboxId);
	ctx.gmail.labels.get("Label_1").color = { backgroundColor: "#fb4c2f", textColor: "#ffffff" };
	await ctx.syncUntilSettled();
	assert.deepEqual(ctx.gmail.labels.get("Label_2").color, { backgroundColor: "#cc3a21", textColor: "#ffffff" }, "red chosen here is Gmail's red");
	const receipts = [...ctx.gmail.labels.values()].find((label) => label.name === "Receipts");
	assert.deepEqual(receipts.color, { backgroundColor: "#8e63ce", textColor: "#ffffff" }, "a label created here is created with its colour");
	assert.equal(color("Work"), "#fb4c2f", "a colour changed in Gmail comes here");
	assert.equal(color("Plain"), "#dc2626", "the colour chosen here stays as chosen");

	const calls = ctx.gmail.calls.length;
	await ctx.syncUntilSettled();
	assert.equal(ctx.gmail.calls.length, calls, "once in step, another run writes nothing");
});

test("Gmail refusing a label colour keeps the labels syncing", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX", "Label_1"]);
	await ctx.syncUntilSettled();
	ctx.gmail.state.refuseColors = true;
	ctx.sqlite.prepare("UPDATE labels SET color = '#dc2626' WHERE name = 'Work'").run();
	ctx.sqlite.prepare("INSERT INTO labels (id, user_id, mailbox_id, name, color, created_at) VALUES ('lbl-new', 'owner', ?, 'Receipts', '#7c3aed', 1)").run(ctx.connection.mailboxId);
	await ctx.syncUntilSettled();
	assert.ok([...ctx.gmail.labels.values()].some((label) => label.name === "Receipts" && !label.color), "created without a colour instead of not at all");
	assert.equal(ctx.account().status, "active");
});

test("a history Gmail no longer has falls back to a full reconcile", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX"]);
	ctx.gmail.add("b", ["INBOX"]);
	await ctx.syncUntilSettled();
	ctx.gmail.expire();
	ctx.gmail.relabel("a", ["SPAM"], ["INBOX"]);
	ctx.gmail.add("c", ["INBOX"], "While away");
	await ctx.syncUntilSettled();
	assert.equal(ctx.local("a").status, "spam");
	assert.equal(ctx.local("c").subject, "While away");
	assert.equal(ctx.local("b").status, "received");
});

test("a change made while the import is still running reaches Gmail once it ends", async (t) => {
	const ctx = await setup(t);
	for (let index = 0; index < 30; index++) ctx.gmail.add(`m${index}`, ["INBOX", "UNREAD"]);
	assert.equal(await ctx.sync(), "requeued", "30 messages take more than one run");
	const imported = ctx.sqlite.prepare("SELECT r.remote_id, r.message_id FROM connected_message_refs r WHERE r.state = 'imported' LIMIT 1").get();
	ctx.sqlite.prepare("UPDATE messages SET read = 1 WHERE id = ?").run(imported.message_id);
	await ctx.syncUntilSettled();
	assert.equal(ctx.account().status, "active");
	assert.deepEqual(ctx.gmail.calls, [["modify", imported.remote_id, [], ["UNREAD"]]]);
});

test("the first import lists a mailbox page by page across runs", async (t) => {
	const ctx = await setup(t);
	for (let index = 0; index < 23; index++) ctx.gmail.add(`p${index}`, ["INBOX"]);
	assert.equal(await ctx.sync(), "requeued");
	assert.equal(ctx.account().import_total, 10, "one page per run");
	await ctx.syncUntilSettled();
	assert.equal(ctx.account().status, "active");
	assert.equal(ctx.account().import_total, 23);
	assert.equal(ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n, 23);
});

test("a full Gmail page is listed in inserts that fit D1's 100 parameters", async (t) => {
	// Real Gmail answers with up to 500 ids per page; the test database refuses statements past 100
	// parameters as D1 does, which a fixed 15-row chunk (7 parameters a row) used to exceed.
	const ctx = await setup(t, { pageSize: 500 });
	for (let index = 0; index < 60; index++) ctx.gmail.add(`full${index}`, ["INBOX"]);
	assert.equal(await ctx.sync(), "requeued");
	const row = ctx.sqlite.prepare("SELECT status, import_total, last_error FROM connected_accounts WHERE id = ?").get(ctx.connection.accountId);
	assert.deepEqual({ ...row }, { status: "importing", import_total: 60, last_error: null });
	await ctx.syncUntilSettled();
	assert.equal(ctx.account().status, "active");
	assert.equal(ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n, 60);
});

test("a message that brings the run down is counted, retried after the rest, then skipped", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("bomb", ["INBOX"]);
	for (let index = 0; index < 4; index++) ctx.gmail.add(`ok${index}`, ["INBOX"]);
	ctx.gmail.crashing.add("bomb");
	let crashes = 0;
	for (let run = 0; run < 10 && ctx.account().status !== "active"; run++) {
		try {
			await ctx.sync();
		} catch {
			crashes += 1;
		}
	}
	assert.equal(ctx.account().status, "active", "the import ends instead of retrying the same message forever");
	assert.equal(crashes, 3, "each attempt counts although the run went down before it could record a failure");
	const bomb = ctx.sqlite.prepare("SELECT state, attempts, message_id FROM connected_message_refs WHERE remote_id = 'bomb'").get();
	assert.deepEqual({ ...bomb }, { state: "tombstone", attempts: 3, message_id: null });
	assert.equal(ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n, 4);
	assert.equal(ctx.gmail.downloads.get("ok0"), 1, "the healthy messages go first and are fetched once");
	const [view] = await app.listConnectedAccounts(app.getDb(ctx.env), "owner");
	assert.equal(view.importSkipped, 1, "the settings page can say how many messages were left out");
});

test("the settings page shows import progress while a run is still going", async (t) => {
	const ctx = await setup(t);
	for (let index = 0; index < 3; index++) ctx.gmail.add(`early${index}`, ["INBOX"]);
	ctx.gmail.add("late", ["INBOX"]);
	// The run stops on its fourth message, before it writes the account's counters: what a viewer sees
	// mid-run, since those counters are only written at the end of a run.
	ctx.gmail.crashing.add("late");
	await assert.rejects(ctx.sync());
	assert.equal(ctx.account().import_done, 0, "the stored counter has not moved yet");
	const [view] = await app.listConnectedAccounts(app.getDb(ctx.env), "owner");
	assert.deepEqual([view.status, view.importDone, view.importTotal], ["importing", 3, 4]);
	ctx.gmail.crashing.delete("late");
	await ctx.syncUntilSettled();
	const [after] = await app.listConnectedAccounts(app.getDb(ctx.env), "owner");
	assert.deepEqual([after.status, after.importDone, after.importTotal], ["active", 4, 4]);
});

test("a retried message past the size limit is skipped without downloading it again", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("huge", ["INBOX"]);
	ctx.gmail.add("small", ["INBOX"]);
	ctx.gmail.crashing.add("huge");
	ctx.gmail.sizes.set("huge", 40 * 1024 * 1024);
	await assert.rejects(ctx.sync());
	await ctx.syncUntilSettled();
	assert.equal(ctx.account().status, "active");
	assert.equal(ctx.gmail.downloads.get("huge"), 1, "a message that already failed and is this large is not fetched again");
	const huge = ctx.sqlite.prepare("SELECT state, attempts FROM connected_message_refs WHERE remote_id = 'huge'").get();
	assert.deepEqual({ ...huge }, { state: "tombstone", attempts: 3 });
	assert.equal(ctx.local("small").status, "received");
});

test("Gmail refusing a download (rate limit) does not use up the message's tries", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("busy", ["INBOX"]);
	ctx.gmail.rateLimited.add("busy");
	for (let run = 0; run < 4; run++) await assert.rejects(ctx.sync(), /429/);
	const ref = ctx.sqlite.prepare("SELECT state, attempts FROM connected_message_refs WHERE remote_id = 'busy'").get();
	assert.deepEqual({ ...ref }, { state: "pending", attempts: 0 }, "four refusals in a row leave it pending with every try");
	ctx.gmail.rateLimited.delete("busy");
	await ctx.syncUntilSettled();
	assert.equal(ctx.local("busy").status, "received");
});

test("a message that keeps failing is skipped instead of stalling the account", async (t) => {
	const ctx = await setup(t, { failingKeys: ["/poison.eml"] });
	ctx.gmail.add("good", ["INBOX"]);
	ctx.gmail.add("poison", ["INBOX"]);
	await ctx.syncUntilSettled();
	assert.equal(ctx.account().status, "active");
	assert.equal(ctx.local("good").status, "received");
	const poison = ctx.sqlite.prepare("SELECT state, attempts FROM connected_message_refs WHERE remote_id = 'poison'").get();
	assert.deepEqual({ ...poison }, { state: "tombstone", attempts: 3 });
	assert.equal(ctx.sqlite.prepare("SELECT count(*) AS n FROM messages").get().n, 1, "the failed insert left no row behind");
});

test("a change made here and one made in Gmail at the same time both survive", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("a", ["INBOX", "UNREAD"]);
	await ctx.syncUntilSettled();
	// Starred here, read in Gmail, before the next run.
	ctx.sqlite.prepare("UPDATE messages SET starred = 1 WHERE id = ?").run(ctx.local("a").id);
	ctx.gmail.relabel("a", [], ["UNREAD"]);
	await ctx.syncUntilSettled();
	assert.deepEqual([ctx.local("a").starred, ctx.local("a").read], [1, 1]);
	assert.deepEqual(ctx.gmail.messages.get("a").labelIds.sort(), ["INBOX", "STARRED"]);
});

test("a push that meets a running sync comes back after it, a few times at most", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("one", ["INBOX"], "One");
	await ctx.syncUntilSettled();
	const busyUntil = Math.floor(Date.now() / 1000) + 120;
	ctx.sqlite.prepare("UPDATE connected_accounts SET sync_lease_until = ? WHERE id = ?").run(busyUntil, ctx.connection.accountId);
	ctx.queued.length = 0;

	const push = { kind: "connected.sync", accountId: ctx.connection.accountId, requestedAt: Date.now() + 5_000 };
	assert.equal(await app.handleConnectedSyncMessage(ctx.env, push, { provider: ctx.gmail.provider }), "skipped");
	assert.deepEqual(ctx.queued.map(({ body, options }) => [body.deferrals, options?.delaySeconds]), [[1, 10]]);

	ctx.queued.length = 0;
	await app.handleConnectedSyncMessage(ctx.env, { ...push, deferrals: 6 }, { provider: ctx.gmail.provider });
	assert.equal(ctx.queued.length, 0, "after about a minute the five-minute cron takes over");

	// The cron's own runs are not requests anyone waits on.
	await app.handleConnectedSyncMessage(ctx.env, { kind: "connected.sync", accountId: ctx.connection.accountId }, { provider: ctx.gmail.provider });
	assert.equal(ctx.queued.length, 0);
});

test("a request that a later successful run already covered is dropped without running", async (t) => {
	const ctx = await setup(t);
	ctx.gmail.add("one", ["INBOX"], "One");
	const requestedAt = Date.now() - 10_000;
	await ctx.syncUntilSettled();
	ctx.queued.length = 0;
	const calls = ctx.gmail.client.listHistory;
	let historyReads = 0;
	ctx.gmail.client.listHistory = async (...args) => { historyReads += 1; return calls(...args); };

	const outcome = await app.handleConnectedSyncMessage(ctx.env, { kind: "connected.sync", accountId: ctx.connection.accountId, requestedAt }, { provider: ctx.gmail.provider });
	assert.equal(outcome, "skipped");
	assert.equal(historyReads, 0);
	assert.equal(ctx.queued.length, 0);

	const fresh = await app.handleConnectedSyncMessage(ctx.env, { kind: "connected.sync", accountId: ctx.connection.accountId, requestedAt: Date.now() + 5_000 }, { provider: ctx.gmail.provider });
	assert.equal(fresh, "synced", "a request newer than the last run still runs");
	assert.equal(historyReads, 1);
});
