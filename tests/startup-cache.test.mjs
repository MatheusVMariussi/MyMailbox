import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const project = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(project, file), "utf8");
const directory = mkdtempSync(join(project, "node_modules", "startup-cache-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));

await build({
	stdin: {
		contents: [
			`export * from "./src/lib/offline/startup-cache-utils";`,
			`export { peekStartupJson, resetStartupCacheRuntime, writeStartupBody } from "./src/lib/offline/startup-cache";`,
			`export { authFetch, clearClientSession, markClientSessionChanged, getClientSessionKey } from "./src/lib/auth/client";`,
		].join("\n"),
		resolveDir: project,
		loader: "ts",
	},
	outfile: join(directory, "startup-cache.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	packages: "external",
	alias: { "@": join(project, "src") },
	logLevel: "silent",
});

const dom = new JSDOM("<!doctype html>", { url: "https://mail.example.test/inbox" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.Event = dom.window.Event;
globalThis.CustomEvent = dom.window.CustomEvent;

const cache = await import(pathToFileURL(join(directory, "startup-cache.mjs")).href);

/** A fetch whose answers the test releases by hand, recording every URL asked. */
let requests = [];
let answers = new Map();
globalThis.fetch = (input) => {
	const url = String(input);
	requests.push(url);
	const body = answers.get(new URL(url, "https://mail.example.test").pathname + new URL(url, "https://mail.example.test").search);
	if (body instanceof Promise) return body.then((text) => new Response(text, { status: 200 }));
	if (body === undefined) return Promise.resolve(new Response("{}", { status: 404 }));
	return Promise.resolve(new Response(body, { status: 200 }));
};

function deferred() {
	let resolve;
	const promise = new Promise((done) => { resolve = done; });
	return { promise, resolve };
}

/** A new page load: same storage, nothing used yet in memory. */
function reload() {
	cache.resetStartupCacheRuntime();
	requests = [];
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
	localStorage.clear();
	cache.markClientSessionChanged();
	reload();
	answers = new Map();
});

test("only first pages of mail lists and the startup lookups are kept", () => {
	const kind = (url) => {
		const parsed = new URL(url, "https://x");
		return cache.startupCacheKind(parsed.pathname, parsed.searchParams);
	};
	assert.equal(kind("/api/messages?direction=inbound&status=received&limit=50"), "messages");
	assert.equal(kind("/api/messages?status=sent&offset=0"), "messages");
	assert.equal(kind("/api/messages?status=sent&offset=50"), null);
	assert.equal(kind("/api/messages?scope=search&q=invoice"), null);
	assert.equal(kind("/api/messages/counts?mailboxId=a"), "messages");
	assert.equal(kind("/api/messages/abc/thread"), null);
	assert.equal(kind("/api/mailboxes"), "mailboxes");
	assert.equal(kind("/api/labels?mailboxId=a"), "labels");
	assert.equal(kind("/api/projects"), "projects");
	// The session is kept by the auth guard, never replayed through authFetch.
	assert.equal(kind("/api/auth/me"), null);
	assert.equal(cache.startupCacheKey("https://other.test/api/mailboxes", "https://mail.example.test"), null);
});

test("eviction drops the oldest entries first and keeps the session", () => {
	const index = { v: 1, sessionKey: "s", entries: [
		{ key: "/api/auth/me", at: 1, size: 10 },
		{ key: "/api/messages?a", at: 2, size: 40 },
		{ key: "/api/messages?b", at: 3, size: 40 },
	] };
	const { index: next, evicted } = cache.upsertStartupEntry(index, { key: "/api/messages?c", at: 4, size: 40 }, { maxEntries: 10, maxChars: 100 });
	assert.deepEqual(next.entries.map((entry) => entry.key), ["/api/auth/me", "/api/messages?c", "/api/messages?b"]);
	assert.deepEqual(evicted, ["/api/messages?a"]);
	assert.equal(cache.parseStartupIndex(JSON.stringify(index), "another session"), null);
});

test("the next start answers from the device copy, then reloads with the server's newer answer", async () => {
	answers.set("/api/mailboxes", JSON.stringify({ mailboxes: [{ id: "a" }] }));
	await (await cache.authFetch("/api/mailboxes")).json();
	await flush();

	reload();
	const pending = deferred();
	answers.set("/api/mailboxes", pending.promise);
	let reloads = 0;
	window.addEventListener("mymailbox:mailboxes-changed", () => { reloads += 1; });

	assert.deepEqual(cache.peekStartupJson("/api/mailboxes"), { mailboxes: [{ id: "a" }] });
	const first = await cache.authFetch("/api/mailboxes");
	assert.deepEqual(await first.json(), { mailboxes: [{ id: "a" }] }, "answered before the server");
	assert.equal(cache.peekStartupJson("/api/mailboxes"), undefined, "a first paint only");
	assert.equal(requests.length, 1, "and the server is asked in the background");

	pending.resolve(JSON.stringify({ mailboxes: [{ id: "a" }, { id: "b" }] }));
	await flush();
	assert.equal(reloads, 1);
	const second = await cache.authFetch("/api/mailboxes");
	assert.deepEqual(await second.json(), { mailboxes: [{ id: "a" }, { id: "b" }] });
	assert.equal(requests.length, 1, "the reload takes the background answer instead of asking again");

	reload();
	answers.set("/api/mailboxes", JSON.stringify({ mailboxes: [{ id: "a" }, { id: "b" }] }));
	assert.deepEqual(cache.peekStartupJson("/api/mailboxes"), { mailboxes: [{ id: "a" }, { id: "b" }] }, "the newer answer is kept");
});

test("an unchanged answer reloads nothing, and a list change reaches the message caches", async () => {
	const inbox = "/api/messages?direction=inbound&status=received";
	answers.set(inbox, JSON.stringify({ messages: [{ id: "m1" }], total: 1 }));
	await cache.authFetch(inbox);
	await flush();
	let changed = 0;
	window.addEventListener("mymailbox:messages-changed", (event) => {
		changed += 1;
		assert.equal(event.detail.realtime, true);
	});

	reload();
	await cache.authFetch(inbox);
	await flush();
	assert.equal(changed, 0);

	reload();
	answers.set(inbox, JSON.stringify({ messages: [{ id: "m2" }, { id: "m1" }], total: 2 }));
	await cache.authFetch(inbox);
	await flush();
	assert.equal(changed, 1);
});

test("being offline keeps the copy on screen", async () => {
	answers.set("/api/projects", JSON.stringify({ projects: [{ id: "p" }], domains: [] }));
	await cache.authFetch("/api/projects");
	await flush();
	reload();
	const realFetch = globalThis.fetch;
	globalThis.fetch = () => Promise.reject(new TypeError("offline"));
	try {
		const response = await cache.authFetch("/api/projects");
		assert.deepEqual(await response.json(), { projects: [{ id: "p" }], domains: [] });
		await flush();
	} finally {
		globalThis.fetch = realFetch;
	}
});

test("signing out or in removes the copy, and a late answer is not written back", async () => {
	answers.set("/api/labels", JSON.stringify({ labels: [{ id: "l" }] }));
	await cache.authFetch("/api/labels");
	await flush();
	assert.ok(Object.keys(localStorage).some((key) => key.startsWith("mymailbox-startup-cache")));

	cache.clearClientSession();
	assert.equal(Object.keys(localStorage).some((key) => key.startsWith("mymailbox-startup-cache")), false);

	cache.markClientSessionChanged();
	reload();
	const pending = deferred();
	answers.set("/api/labels", pending.promise);
	const request = cache.authFetch("/api/labels");
	cache.clearClientSession();
	pending.resolve(JSON.stringify({ labels: [{ id: "secret" }] }));
	await request;
	await flush();
	assert.equal(Object.keys(localStorage).some((key) => key.startsWith("mymailbox-startup-cache")), false);
});

test("searches and later pages are never kept", async () => {
	answers.set("/api/messages?scope=search&q=x", JSON.stringify({ messages: [] }));
	answers.set("/api/messages?status=sent&offset=25", JSON.stringify({ messages: [] }));
	await cache.authFetch("/api/messages?scope=search&q=x");
	await cache.authFetch("/api/messages?status=sent&offset=25");
	await flush();
	assert.equal(Object.keys(localStorage).some((key) => key.startsWith("mymailbox-startup-cache")), false);
});

test("the reload events match the constants their caches listen to", () => {
	const events = cache.STARTUP_CACHE_EVENTS;
	assert.match(read("src/components/mailbox-provider-utils.ts"), new RegExp(`MAILBOXES_CHANGED_EVENT = "${events.mailboxes}"`));
	assert.match(read("src/lib/labels/client.ts"), new RegExp(`LABELS_CHANGED_EVENT = "${events.labels}"`));
	assert.match(read("src/lib/projects/client.ts"), new RegExp(`PROJECTS_CHANGED_EVENT = "${events.projects}"`));
	assert.match(read("src/hooks/use-messages.ts"), new RegExp(`addEventListener\\("${events.messages}"`));
});

test("the service worker caches only the shell and build files, never API answers", () => {
	const worker = read("public/sw.js");
	assert.match(worker, /SHELL_PATH/);
	assert.doesNotMatch(worker, /\/api\/messages"?\s*\)/);
	// The page drops the stored shell by this prefix when the language or branding changes (shell-cache.ts).
	assert.match(read("src/lib/offline/shell-cache.ts"), /SHELL_CACHE_PREFIX = "mymailbox-shell-"/);
	assert.match(worker, /SHELL_CACHE_PREFIX = "mymailbox-shell-"/);
	const shell = new Function(`${worker.match(/const SHELL_PATH = .*;/)[0]} return SHELL_PATH;`)();
	for (const path of ["/inbox", "/sent", "/inbox/promotions", "/inbox/transactions", "/labels/abc", "/calendar"]) assert.ok(shell.test(path), path);
	// A message URL is never a shell, and the old category paths only redirect to their new place under /inbox.
	for (const path of ["/inbox/abc", "/inbox/transactions/abc", "/promotions", "/transactions", "/api/messages", "/settings", "/admin", "/login"]) assert.equal(shell.test(path), false, path);
});

test("bodies another tab left out of the index are swept on the first write of a page load", async () => {
	localStorage.setItem("mymailbox-startup-cache:/api/messages?status=spam", "{}");
	answers.set("/api/mailboxes", JSON.stringify({ mailboxes: [] }));
	await cache.authFetch("/api/mailboxes");
	await flush();
	assert.equal(localStorage.getItem("mymailbox-startup-cache:/api/messages?status=spam"), null);
	assert.ok(localStorage.getItem("mymailbox-startup-cache:/api/mailboxes"));
});

test("a write or a change announced elsewhere drops the held answer, so the reload asks the server", async () => {
	const inbox = "/api/messages?direction=inbound&status=received";
	answers.set(inbox, JSON.stringify({ messages: [{ id: "m1" }] }));
	await cache.authFetch(inbox);
	await flush();

	for (const interrupt of [
		() => cache.authFetch("/api/messages/bulk", { method: "POST", body: "{}" }),
		() => window.dispatchEvent(new CustomEvent("mymailbox:messages-changed", { detail: { realtime: true } })),
	]) {
		reload();
		answers.set(inbox, JSON.stringify({ messages: [{ id: "m2" }, { id: "m1" }] }));
		await cache.authFetch(inbox);
		await flush();
		await interrupt();
		answers.set(inbox, JSON.stringify({ messages: [{ id: "m2" }] }));
		requests = [];
		const after = await cache.authFetch(inbox);
		assert.deepEqual(await after.json(), { messages: [{ id: "m2" }] });
		assert.deepEqual(requests, [inbox]);
	}
});

test("an older background answer never replaces a newer one in the copy", async () => {
	const key = "/api/projects";
	answers.set(key, JSON.stringify({ projects: [{ id: "old" }], domains: [] }));
	await cache.authFetch(key);
	await flush();
	reload();
	const slow = deferred();
	answers.set(key, slow.promise);
	await cache.authFetch(key); // from the copy; the background check is slow
	answers.set(key, JSON.stringify({ projects: [{ id: "newest" }], domains: [] }));
	await cache.authFetch(key); // a later request, answered first
	await flush();
	slow.resolve(JSON.stringify({ projects: [{ id: "older" }], domains: [] }));
	await flush();
	reload();
	assert.deepEqual(cache.peekStartupJson(key), { projects: [{ id: "newest" }], domains: [] });
});
