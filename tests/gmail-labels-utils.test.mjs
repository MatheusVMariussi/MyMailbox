import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-gmail-labels-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: { contents: `export * from "./src/lib/connections/gmail-labels-utils.ts";`, resolveDir: root, sourcefile: "gmail-labels-entry.ts" },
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

test("Gmail labels give the local folder, read and star", () => {
	assert.deepEqual(m.localStateFromLabels(["INBOX", "UNREAD"], "inbound"), { status: "received", read: false, starred: false });
	assert.deepEqual(m.localStateFromLabels(["STARRED", "IMPORTANT"], "inbound"), { status: "archived", read: true, starred: true });
	assert.equal(m.localStateFromLabels(["INBOX", "TRASH"], "inbound").status, "trash", "Trash wins over Inbox");
	assert.equal(m.localStateFromLabels(["SPAM"], "inbound").status, "spam");
	assert.equal(m.localStateFromLabels(["SENT"], "outbound").status, "sent");
	assert.equal(m.directionFromLabels(["SENT"]), "outbound");
	assert.equal(m.directionFromLabels(["SENT", "INBOX"]), "inbound", "mail to oneself counts as received");
	assert.equal(m.isImportable(["INBOX"]), true);
	assert.equal(m.isImportable(["DRAFT"]), false);
});

test("the desired Gmail labels keep what the app does not own", () => {
	const desired = m.desiredRemoteLabels({
		current: ["INBOX", "UNREAD", "IMPORTANT", "CATEGORY_UPDATES", "Label_1", "Label_unmapped"],
		state: { status: "archived", read: true, starred: true },
		remoteUserLabels: ["Label_2"],
		mappedRemoteLabels: new Set(["Label_1", "Label_2"]),
	});
	assert.deepEqual(desired, ["CATEGORY_UPDATES", "IMPORTANT", "Label_2", "Label_unmapped", "STARRED"]);
});

test("the change to send moves Trash through trash/untrash and the rest through modify", () => {
	assert.deepEqual(m.remoteLabelChange(["INBOX", "UNREAD"], ["TRASH"]), { trash: true, untrash: false, add: [], remove: ["INBOX", "UNREAD"] });
	assert.deepEqual(m.remoteLabelChange(["TRASH"], ["INBOX"]), { trash: false, untrash: true, add: ["INBOX"], remove: [] });
	assert.equal(m.isEmptyChange(m.remoteLabelChange(["B", "A"], ["A", "B"])), true);
});

test("snapshots are sorted, deduplicated and tolerant of bad input", () => {
	assert.equal(m.labelSnapshot(["UNREAD", "INBOX", "INBOX"]), '["INBOX","UNREAD"]');
	assert.deepEqual(m.parseLabelSnapshot('["UNREAD","INBOX"]'), ["INBOX", "UNREAD"]);
	assert.deepEqual(m.parseLabelSnapshot("not json"), []);
	assert.equal(m.sameLabels(["A", "B"], ["B", "A"]), true);
	assert.equal(m.localLabelColor({ backgroundColor: "#FB4C2F" }), "#fb4c2f");
	assert.equal(m.localLabelColor(undefined), "#2563eb");
});
