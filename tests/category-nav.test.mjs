import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(root, "node_modules", "mymailbox-category-nav-"));
after(() => rmSync(temp, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export { isNavLinkActive } from "./src/components/components-nav-utils.ts";`,
		resolveDir: root,
		sourcefile: "entry.ts",
		loader: "ts",
	},
	outfile: join(temp, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	packages: "external",
	logLevel: "silent",
});
const u = await import(pathToFileURL(join(temp, "entry.mjs")).href);

const categories = ["/inbox/promotions", "/inbox/transactions"];

test("Inbox stays highlighted on its tabs when the sidebar does not list them", () => {
	for (const path of ["/inbox", "/inbox/msg_1", "/inbox/promotions", "/inbox/transactions/msg_1"]) assert.equal(u.isNavLinkActive(path, { href: "/inbox" }), true, path);
	assert.equal(u.isNavLinkActive("/inboxes", { href: "/inbox" }), false);
	assert.equal(u.isNavLinkActive("/sent", { href: "/inbox" }), false);
});

test("with Promotions and Transactions in the sidebar, only the category's entry is highlighted on its pages", () => {
	const inbox = { href: "/inbox", activeExcept: categories };
	assert.equal(u.isNavLinkActive("/inbox", inbox), true);
	assert.equal(u.isNavLinkActive("/inbox/msg_1", inbox), true);
	assert.equal(u.isNavLinkActive("/inbox/promotions", inbox), false);
	assert.equal(u.isNavLinkActive("/inbox/promotions/msg_1", inbox), false);
	assert.equal(u.isNavLinkActive("/inbox/promotions/msg_1", { href: "/inbox/promotions" }), true);
	assert.equal(u.isNavLinkActive("/inbox/transactions", { href: "/inbox/promotions" }), false);
});

test("a link without an href is never active", () => {
	assert.equal(u.isNavLinkActive("/inbox", {}), false);
});
