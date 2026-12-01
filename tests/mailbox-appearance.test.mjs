import assert from "node:assert/strict";
import test from "node:test";
import { loadApp, sharedMailboxSeed } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("mailbox-appearance", `
	export { parseMailboxAppearance } from "./src/lib/mailboxes/appearance-utils.ts";
	export { listMailboxAppearance, saveMailboxAppearance } from "./src/lib/mailboxes/appearance.ts";
`);

test("a colour must come from the palette and a tag is trimmed, cleaned and kept short", () => {
	assert.deepEqual(app.parseMailboxAppearance({ color: "#4F8CFF", tag: "  PUCPR \u0007" }), { color: "#4f8cff", tag: "PUCPR" });
	assert.deepEqual(app.parseMailboxAppearance({ color: "", tag: "   " }), { color: null, tag: null });
	assert.deepEqual(app.parseMailboxAppearance({ color: null }), { color: null, tag: null });
	assert.ok("error" in app.parseMailboxAppearance({ color: "#123456" }));
	assert.ok("error" in app.parseMailboxAppearance({ color: "red" }));
	assert.ok("error" in app.parseMailboxAppearance({ tag: "x".repeat(17) }));
	assert.ok("error" in app.parseMailboxAppearance({ tag: 3 }));
	assert.ok("error" in app.parseMailboxAppearance(null));
});

test("each user keeps their own appearance per mailbox, and clearing both removes it", async (t) => {
	const { db, sqlite } = await newDatabase(t, sharedMailboxSeed("read_only"));
	await app.saveMailboxAppearance(db, "admin", "mb-team", { color: "#16a34a", tag: "team" });
	await app.saveMailboxAppearance(db, "delegate", "mb-team", { color: "#dc2626", tag: null });
	await app.saveMailboxAppearance(db, "admin", "mb-team", { color: "#16a34a", tag: "equipe" });

	assert.deepEqual([...(await app.listMailboxAppearance(db, "admin"))], [["mb-team", { color: "#16a34a", tag: "equipe" }]]);
	assert.deepEqual([...(await app.listMailboxAppearance(db, "delegate"))], [["mb-team", { color: "#dc2626", tag: null }]]);

	await app.saveMailboxAppearance(db, "admin", "mb-team", { color: null, tag: null });
	assert.equal((await app.listMailboxAppearance(db, "admin")).size, 0);
	assert.equal(sqlite.prepare("SELECT count(*) AS n FROM mailbox_appearance").get().n, 1);

	// Deleting the mailbox takes its appearance with it.
	sqlite.exec("DELETE FROM mailbox_access WHERE mailbox_id = 'mb-team'; DELETE FROM mailboxes WHERE id = 'mb-team';");
	assert.equal(sqlite.prepare("SELECT count(*) AS n FROM mailbox_appearance").get().n, 0);
});

test("before its migration is applied the mailbox list still loads, with no appearance", async (t) => {
	const { db, sqlite } = await newDatabase(t, sharedMailboxSeed("read_only"));
	sqlite.exec("DROP TABLE mailbox_appearance;");
	assert.equal((await app.listMailboxAppearance(db, "admin")).size, 0);
});
