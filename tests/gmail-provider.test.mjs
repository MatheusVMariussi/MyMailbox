import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// The Gmail provider is what the sync engine sees of Gmail (provider-types.d.ts): message state in remote
// labels, a history id as the change position, and Gmail's palette behind local label colours.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-gmail-provider-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export { createGmailProvider } from "./src/lib/connections/gmail-provider.ts";
			export { GmailHistoryExpiredError } from "./src/lib/connections/gmail-api.ts";
			export { ChangePositionExpiredError, ProviderApiError } from "./src/lib/connections/provider-errors.ts";
			export { GmailApiError } from "./src/lib/connections/gmail-api.ts";
		`,
		resolveDir: root,
		sourcefile: "gmail-provider-entry.ts",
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
const m = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const meta = (id, labelIds, extra = {}) => ({ id, threadId: `t-${id}`, labelIds, historyId: "1", internalDate: "1795800000000", ...extra });

test("Gmail's history folds into touched and deleted messages and the next position", async () => {
	const pages = [
		{ history: [{ id: "11", messagesAdded: [{ message: meta("a", ["INBOX"]) }] }, { id: "12", labelsAdded: [{ message: meta("b", ["STARRED"]), labelIds: ["STARRED"] }] }], historyId: "20", nextPageToken: "p2" },
		{ history: [{ id: "13", messagesDeleted: [{ message: { id: "a", threadId: "t-a" } }] }, { id: "14", labelsRemoved: [{ message: meta("c", []), labelIds: ["UNREAD"] }] }], historyId: "20" },
	];
	const reads = [];
	const provider = m.createGmailProvider({ async listHistory(start, pageToken) { reads.push([start, pageToken]); return pages[pageToken ? 1 : 0]; } });
	const changes = await provider.listChanges("10");
	assert.deepEqual(changes, { touched: ["b", "c"], deleted: ["a"], position: "20", complete: true });
	assert.deepEqual(reads, [["10", undefined], ["10", "p2"]], "every page reads from the stored position");
});

test("a long history stops after 20 pages, at the last record read", async () => {
	let page = 0;
	const provider = m.createGmailProvider({
		async listHistory() {
			page += 1;
			return { history: [{ id: String(100 + page), messagesAdded: [{ message: meta(`m${page}`, ["INBOX"]) }] }], historyId: "999", nextPageToken: `p${page}` };
		},
	});
	const changes = await provider.listChanges("100");
	assert.equal(page, 20);
	assert.equal(changes.complete, false);
	assert.equal(changes.position, "120", "the next run reads on from here");
	assert.equal(changes.touched.length, 20);
});

test("a history Gmail no longer keeps is the shared expired-position error", async () => {
	const provider = m.createGmailProvider({ async listHistory() { throw new m.GmailHistoryExpiredError(); } });
	await assert.rejects(() => provider.listChanges("1"), m.ChangePositionExpiredError);
	assert.ok(new m.GmailApiError(429, "rateLimitExceeded", "x") instanceof m.ProviderApiError);
	assert.equal(new m.GmailApiError(429, null, "x").retryable, true);
	assert.equal(new m.GmailApiError(400, null, "x").retryable, false);
});

test("a state change goes to Trash through trash, and the rest through modify", async () => {
	const calls = [];
	const provider = m.createGmailProvider({
		async trashMessage(id) { calls.push(["trash", id]); return meta(id, ["TRASH", "UNREAD", "Label_1"]); },
		async modifyMessage(id, add, remove) { calls.push(["modify", id, add, remove]); return meta(id, ["TRASH"]); },
	});
	const after = await provider.applyMessageState("x", ["INBOX", "Label_1", "UNREAD"], ["TRASH"]);
	assert.deepEqual(calls, [["trash", "x"], ["modify", "x", [], ["Label_1", "UNREAD"]]], "trash moved INBOX already; modify takes what is left");
	assert.deepEqual(after, ["TRASH"]);
	const gone = m.createGmailProvider({ async modifyMessage() { return null; } });
	assert.equal(await gone.applyMessageState("y", ["INBOX"], []), null, "a message gone in Gmail reports null");
});

test("a downloaded message decodes on demand and keeps Gmail's receive time", async () => {
	const raw = Buffer.from("Subject: hi\r\n\r\nbody").toString("base64url");
	const provider = m.createGmailProvider({ async getRawMessage(id) { return { ...meta(id, ["INBOX", "UNREAD"], { sizeEstimate: 42 }), raw }; } });
	const message = await provider.getMessage("a");
	assert.deepEqual({ id: message.id, threadId: message.threadId, labels: message.labels, size: message.size }, { id: "a", threadId: "t-a", labels: ["INBOX", "UNREAD"], size: 42 });
	assert.equal(message.receivedAt.getTime(), 1795800000000);
	assert.equal(Buffer.from(message.bytes()).toString(), "Subject: hi\r\n\r\nbody");
	const undated = m.createGmailProvider({ async getRawMessage(id) { return { ...meta(id, [], { internalDate: "" }), raw }; } });
	assert.equal((await undated.getMessage("b")).receivedAt, null, "no receive time leaves it to the Date header");
});

test("only user labels are labels, with their Gmail colour; local colours go out as Gmail's nearest", async () => {
	const created = [];
	const provider = m.createGmailProvider({
		async listLabels() {
			return [
				{ id: "INBOX", name: "INBOX", type: "system" },
				{ id: "Label_1", name: "Work", type: "user", color: { backgroundColor: "#16a766", textColor: "#ffffff" } },
				{ id: "Label_2", name: "Plain", type: "user" },
			];
		},
		async createLabel(name, color) { created.push([name, color]); return { id: "Label_3", name, type: "user", ...(color ? { color } : {}) }; },
	});
	assert.deepEqual(await provider.listLabels(), [{ id: "Label_1", name: "Work", color: "#16a766" }, { id: "Label_2", name: "Plain", color: null }]);
	const label = await provider.createLabel("Clients", "#2563eb");
	assert.match(created[0][1].backgroundColor, /^#[0-9a-f]{6}$/);
	assert.equal(label.color, created[0][1].backgroundColor);
	assert.deepEqual(provider.labelColorAction("#16a766", { id: "Label_1", name: "Work", color: "#16a766" }), { kind: "none" });
	assert.deepEqual(provider.labelColorAction("#dc2626", { id: "Label_2", name: "Plain", color: null }), { kind: "push" });
	assert.deepEqual(provider.labelColorAction("#2563eb", { id: "Label_2", name: "Plain", color: null }), { kind: "none" }, "the default colour leaves an uncoloured label alone");
	assert.equal(provider.localLabelColor({ id: "Label_1", name: "Work", color: "#16A766" }), "#16a766");
});
