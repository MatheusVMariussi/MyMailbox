import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-switcher-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export { ALL_INBOXES_VALUE, formatUnread, getCurrentEntry, getSwitcherEntries } from "./src/components/sidebar-mailbox-switcher-utils.ts";`,
		resolveDir: root,
		sourcefile: "switcher-entry.ts",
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
const { ALL_INBOXES_VALUE, formatUnread, getCurrentEntry, getSwitcherEntries } = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const personal = { id: "mb1", domainId: "d1", localPart: "eu", hostname: "example.com", displayName: "Eu" };
const gmail = { id: "mb2", domainId: "d2", localPart: "me", hostname: "gmail.com", displayName: null };

test("several mailboxes list All inboxes first with the summed unread count", () => {
	const entries = getSwitcherEntries([personal, gmail], [{ mailboxId: "mb1", unread: 3 }, { mailboxId: "mb2", unread: 4 }], "All inboxes");
	assert.deepEqual(entries.map((entry) => entry.value), [ALL_INBOXES_VALUE, "mb1", "mb2"]);
	assert.equal(entries[0].unread, 7);
	assert.equal(entries[0].mailbox, null);
	assert.equal(entries[1].address, "eu@example.com");
	assert.equal(entries[2].name, "me", "a mailbox without a display name shows its local part");
});

test("a single mailbox has no All inboxes entry", () => {
	const entries = getSwitcherEntries([personal], [], "All inboxes");
	assert.deepEqual(entries.map((entry) => entry.value), ["mb1"]);
	assert.equal(entries[0].unread, 0, "a mailbox without counts yet reads as zero");
});

test("the current entry follows the list scope and falls back to the first entry", () => {
	const entries = getSwitcherEntries([personal, gmail], [], "All inboxes");
	assert.equal(getCurrentEntry(entries, null).value, ALL_INBOXES_VALUE);
	assert.equal(getCurrentEntry(entries, "mb2").value, "mb2");
	assert.equal(getCurrentEntry(entries, "gone").value, ALL_INBOXES_VALUE);
	const single = getSwitcherEntries([personal], [], "All inboxes");
	assert.equal(getCurrentEntry(single, null).value, "mb1", "the unified view of one mailbox is that mailbox");
	assert.equal(getCurrentEntry([], null), null);
});

test("unread counts cap at 99+", () => {
	assert.equal(formatUnread(5), "5");
	assert.equal(formatUnread(99), "99");
	assert.equal(formatUnread(100), "99+");
});
