import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// The installed app offers to reload when public/sw.js has a newer build on the device than the page runs.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-pwa-new-version-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: { contents: `export * from "./src/components/pwa-service-worker-utils.ts";`, resolveDir: root, sourcefile: "pwa-new-version-entry.ts" },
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
const ORIGIN = "https://mail.example.com";

test("only the worker's new-version message is read", () => {
	assert.deepEqual(m.readNewVersionFiles({ type: "mymailbox:new-version", files: ["/_next/static/a.js", 3] }), ["/_next/static/a.js"]);
	assert.equal(m.readNewVersionFiles({ type: "SKIP_WAITING" }), null);
	assert.equal(m.readNewVersionFiles({ type: "mymailbox:new-version" }), null);
	assert.equal(m.readNewVersionFiles(null), null);
	assert.equal(m.readNewVersionFiles("mymailbox:new-version"), null);
});

test("the page's own build scripts are its module scripts from this origin's build", () => {
	const scripts = [
		{ src: `${ORIGIN}/_next/static/chunks/index-abc.js` },
		{ src: "/_next/static/chunks/framework-def.js" },
		{ src: "https://cdn.example.net/_next/static/chunks/other.js" },
		{ src: `${ORIGIN}/sw.js` },
		{ src: "http://[bad" },
	];
	assert.deepEqual(m.runningBuildFiles(scripts, ORIGIN), ["/_next/static/chunks/index-abc.js", "/_next/static/chunks/framework-def.js"]);
});

test("a page runs an older build when one of its scripts is not in the newest build", () => {
	const newest = ["/_next/static/chunks/index-new.js", "/_next/static/chunks/framework-def.js"];
	assert.equal(m.isOutdatedBuild(["/_next/static/chunks/index-old.js", "/_next/static/chunks/framework-def.js"], newest), true);
	assert.equal(m.isOutdatedBuild(["/_next/static/chunks/index-new.js", "/_next/static/chunks/framework-def.js"], newest), false, "already the newest build");
	assert.equal(m.isOutdatedBuild([], newest), false, "nothing to compare (dev, or no build scripts)");
	assert.equal(m.isOutdatedBuild(["/_next/static/chunks/index-old.js"], []), false);
});
