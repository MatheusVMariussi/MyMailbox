import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(root, "node_modules", "mymailbox-list-membership-"));
after(() => rmSync(temp, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export { messageMatchesFolder, getListMembershipContext } from "./src/lib/messages/list-membership.ts";
			export { getEmptyPageOffset } from "./src/components/messages/page-offset.ts";
		`,
		resolveDir: root,
		sourcefile: "membership-entry.ts",
		loader: "ts",
	},
	outfile: join(temp, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});

const { messageMatchesFolder, getListMembershipContext, getEmptyPageOffset } = await import(pathToFileURL(join(temp, "entry.mjs")).href);

function state(overrides = {}) {
	return {
		status: "received",
		labelIds: [],
		snoozedUntil: null,
		starred: false,
		read: false,
		...overrides,
	};
}

const NOW = Date.parse("2026-11-14T12:00:00.000Z");

test("Starred ignores status, label and snooze changes", () => {
	assert.equal(messageMatchesFolder(state({ starred: true }), "starred", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ starred: true, status: "archived", labelIds: ["f1"], snoozedUntil: "2026-11-14T13:00:00.000Z" }), "starred", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ starred: false }), "starred", null, NOW), false);
});

test("inbox keeps labelled mail and excludes active snoozes", () => {
	assert.equal(messageMatchesFolder(state(), "inbox", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ labelIds: ["f1", "f2"] }), "inbox", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T13:00:00.000Z" }), "inbox", null, NOW), false);
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T11:00:00.000Z" }), "inbox", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ status: "archived" }), "inbox", null, NOW), false);
});

test("Snoozed requires a future time and received status, labels or not", () => {
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T13:00:00.000Z" }), "snoozed", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T11:00:00.000Z" }), "snoozed", null, NOW), false);
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T13:00:00.000Z", labelIds: ["f1"] }), "snoozed", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ snoozedUntil: "2026-11-14T13:00:00.000Z", status: "trash" }), "snoozed", null, NOW), false);
});

test("a label view keeps every message with the label, any status but Trash and Spam", () => {
	assert.equal(messageMatchesFolder(state({ labelIds: ["f1"], snoozedUntil: "2026-11-14T13:00:00.000Z" }), "inbox", "f1", NOW), true);
	for (const status of ["received", "archived", "sent", "queued", "draft"]) {
		assert.equal(messageMatchesFolder(state({ labelIds: ["f2", "f1"], status }), "inbox", "f1", NOW), true, status);
	}
	assert.equal(messageMatchesFolder(state({ labelIds: ["f2"] }), "inbox", "f1", NOW), false);
	assert.equal(messageMatchesFolder(state({ labelIds: [], status: "archived" }), "inbox", "f1", NOW), false);
	for (const status of ["trash", "spam"]) assert.equal(messageMatchesFolder(state({ labelIds: ["f1"], status }), "inbox", "f1", NOW), false, status);
	// A row whose labels are unknown keeps its place until the server says otherwise.
	assert.equal(messageMatchesFolder({ status: "archived", snoozedUntil: null, starred: false }, "inbox", "f1", NOW), true);
});

test("status folders track their own status", () => {
	for (const folder of ["archived", "trash", "spam"]) {
		assert.equal(messageMatchesFolder(state({ status: folder }), folder, null, NOW), true, folder);
		assert.equal(messageMatchesFolder(state({ status: "received" }), folder, null, NOW), false, folder);
	}
	assert.equal(messageMatchesFolder(state({ status: "sent" }), "sent", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ status: "queued" }), "scheduled", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ status: "draft" }), "drafts", null, NOW), true);
});

test("list keys resolve to the same query the server received", () => {
	assert.deepEqual(getListMembershipContext(new URLSearchParams({ direction: "inbound", status: "received" })), { folder: "inbox" });
	assert.deepEqual(getListMembershipContext("labelId=f1"), { folder: "inbox", labelId: "f1" });
	assert.deepEqual(getListMembershipContext("starred=true"), { folder: "starred" });
	assert.deepEqual(getListMembershipContext("snoozed=true"), { folder: "snoozed" });
	assert.deepEqual(getListMembershipContext("direction=outbound&status=sent"), { folder: "sent" });
	assert.deepEqual(getListMembershipContext("direction=outbound&scheduled=true"), { folder: "scheduled" });
	assert.deepEqual(getListMembershipContext("direction=outbound&status=draft"), { folder: "drafts" });
	assert.deepEqual(getListMembershipContext("status=trash"), { folder: "trash" });
	assert.equal(getListMembershipContext("limit=25"), null);
});

test("an emptied page waits for backfill unless it is out of range", () => {
	assert.equal(getEmptyPageOffset(0, 0, 25), null);
	assert.equal(getEmptyPageOffset(25, 75, 25), null);
	assert.equal(getEmptyPageOffset(25, 30, 25), null);
	assert.equal(getEmptyPageOffset(25, 25, 25), 0);
	assert.equal(getEmptyPageOffset(75, 75, 25), 50);
	assert.equal(getEmptyPageOffset(50, 0, 25), 0);
});

test("promotions holds received, unsnoozed mail whose category is promotions, labelled or not", () => {
	const promo = state({ category: "promotions" });
	assert.equal(messageMatchesFolder(promo, "promotions", null, NOW), true);
	assert.equal(messageMatchesFolder(state(), "promotions", null, NOW), false);
	assert.equal(messageMatchesFolder(state({ category: null }), "promotions", null, NOW), false);
	assert.equal(messageMatchesFolder({ ...promo, labelIds: ["f1"] }, "promotions", null, NOW), true);
	assert.equal(messageMatchesFolder({ ...promo, status: "trash" }, "promotions", null, NOW), false);
	assert.equal(messageMatchesFolder({ ...promo, snoozedUntil: "2026-11-14T13:00:00.000Z" }, "promotions", null, NOW), false);
	// Inbox membership does not depend on the category (the mailbox mode is unknown here).
	assert.equal(messageMatchesFolder(promo, "inbox", null, NOW), true);
});

test("transactions holds received, unsnoozed mail whose category is transactions", () => {
	const order = state({ category: "transactions" });
	assert.equal(messageMatchesFolder(order, "transactions", null, NOW), true);
	assert.equal(messageMatchesFolder(state({ category: "promotions" }), "transactions", null, NOW), false);
	assert.equal(messageMatchesFolder({ ...order, status: "archived" }, "transactions", null, NOW), false);
	assert.equal(messageMatchesFolder(order, "promotions", null, NOW), false);
});

test("a promotions list request maps back to the promotions folder", () => {
	assert.deepEqual(getListMembershipContext("direction=inbound&status=received&category=promotions"), { folder: "promotions" });
	assert.deepEqual(getListMembershipContext("direction=inbound&status=received&category=transactions"), { folder: "transactions" });
	assert.deepEqual(getListMembershipContext("direction=inbound&status=received"), { folder: "inbox" });
});
