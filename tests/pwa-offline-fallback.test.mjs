import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "public/sw.js"), "utf8");

function loadWorker({ networkFetch = async () => new Response("ok"), cached = new Map(), addAll, existing = [], inCache = false, preload, hostname = "mail.example.com", stored = new Map(), windows = [] } = {}) {
	const listeners = new Map();
	const calls = { addAll: [], add: [], put: [], match: [], network: [], deleted: [], opened: [], preload: 0 };
	const cache = {
		addAll: async (urls) => {
			calls.addAll.push(urls);
			if (addAll) await addAll(urls);
		},
		add: async (url) => {
			calls.add.push(url);
		},
		match: async (request) => {
			const key = typeof request === "string" ? request : request.url;
			return stored.get(key) ?? (inCache ? new Response("x") : undefined);
		},
		put: async (request, response) => {
			calls.put.push(request);
			stored.set(typeof request === "string" ? request : request.url, response);
		},
		keys: async () => [...stored.keys()].map((url) => new Request(url)),
		delete: async (key) => stored.delete(typeof key === "string" ? key : key.url),
	};
	const caches = {
		open: async (name) => {
			calls.opened.push(name);
			return cache;
		},
		keys: async () => existing,
		delete: async (name) => {
			calls.deleted.push(name);
			return true;
		},
		match: async (request) => {
			const key = typeof request === "string" ? request : request.url;
			calls.match.push(key);
			return cached.get(key);
		},
	};
	class Request {
		constructor(url) {
			this.url = url;
		}
	}
	const fetch = async (request) => {
		calls.network.push(request);
		return networkFetch(request);
	};
	const self = {
		addEventListener: (type, listener) => listeners.set(type, listener),
		skipWaiting: () => {},
		clients: { claim: async () => {}, matchAll: async () => windows },
		registration: preload ? { navigationPreload: { disable: async () => calls.preload++ } } : {},
		location: { origin: `https://${hostname}`, hostname },
	};
	vm.runInNewContext(source, { self, caches, fetch, console: { log() {}, warn() {} }, URL, Promise, Response, Request });
	return { listeners, calls, stored };
}

function extendable(event) {
	let pending;
	event.waitUntil = (promise) => {
		pending = promise;
	};
	return () => pending;
}

test("install precaches only the offline page", async () => {
	const { listeners, calls } = loadWorker();
	const event = {};
	const pending = extendable(event);
	listeners.get("install")(event);
	await pending();
	assert.deepEqual(JSON.parse(JSON.stringify(calls.addAll)), [["/offline.html"]]);
});

test("a failed precache does not fail the install", async () => {
	const { listeners, calls } = loadWorker({
		addAll: async () => {
			throw new TypeError("Request failed");
		},
	});
	const event = {};
	const pending = extendable(event);
	listeners.get("install")(event);
	await assert.doesNotReject(pending());
	assert.equal(calls.addAll.length, 1);
});

test("non-navigation requests are not intercepted", () => {
	const { listeners } = loadWorker();
	const event = {
		request: { url: "https://mail.example.com/api/messages", mode: "cors", method: "GET" },
		respondWith() {
			assert.fail("respondWith must not be called");
		},
	};
	listeners.get("fetch")(event);
});

test("a page outside the mail views is answered by the network", async () => {
	const network = new Response("<html>inbox</html>", { status: 200 });
	const { listeners, calls } = loadWorker({ networkFetch: async () => network });
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value) });
	assert.equal(await responded, network);
	assert.equal(calls.network[0], request);
	assert.deepEqual(calls.match, []);
});

test("a navigation that fails on the network gets the cached offline page", async () => {
	const offline = new Response("<html>offline</html>");
	const { listeners, calls } = loadWorker({
		networkFetch: async () => {
			throw new TypeError("Failed to fetch");
		},
		cached: new Map([["/offline.html", offline]]),
	});
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value) });
	const served = await responded;
	assert.equal(await served.text(), "<html>offline</html>");
	assert.deepEqual(calls.match, ["/offline.html"]);
});

test("a redirected cached offline page is served as a clean 200 response", async () => {
	const redirected = new Response("<html>offline</html>", { headers: { "content-type": "text/html" } });
	Object.defineProperty(redirected, "redirected", { value: true });
	const { listeners } = loadWorker({
		networkFetch: async () => {
			throw new TypeError("Failed to fetch");
		},
		cached: new Map([["/offline.html", redirected]]),
	});
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value) });
	const served = await responded;
	assert.equal(served.redirected, false);
	assert.equal(served.status, 200);
	assert.equal(served.headers.get("content-type"), "text/html");
	assert.equal(await served.text(), "<html>offline</html>");
});

// WebKit never settles `preloadResponse` once the page was answered from the stored shell; a refresh that
// waited on it never ran, and the installed iOS app kept its first stored build.
test("a navigation goes to the network without waiting on preloadResponse", async () => {
	const network = new Response("net");
	const { listeners, calls } = loadWorker({ networkFetch: async () => network });
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, preloadResponse: new Promise(() => {}), respondWith: (value) => (responded = value) });
	assert.equal(await responded, network);
	assert.equal(calls.network.length, 1);
});

test("the stored shell is refreshed even when preloadResponse never settles", async () => {
	const stored = new Map([["https://mail.example.com/inbox", html(shellOf("/_next/static/chunks/index-old.js"))]]);
	const { listeners } = buildWorker({ page: shellOf("/_next/static/chunks/index-new.js"), stored, cached: new Map([["https://mail.example.com/inbox", html("<html>old shell</html>")]]) });
	let responded;
	const pending = [];
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, preloadResponse: new Promise(() => {}), respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	assert.equal(await (await responded).text(), "<html>old shell</html>");
	await settle(pending);
	assert.match(await stored.get("https://mail.example.com/inbox").text(), /index-new/);
});

test("activate turns navigation preload off", async () => {
	const { listeners, calls } = loadWorker({ preload: true, inCache: true });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await pending();
	assert.equal(calls.preload, 1);
});

test("activate works without navigation preload support", async () => {
	const { listeners } = loadWorker({ inCache: true });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await assert.doesNotReject(pending());
});

test("activate deletes only older offline caches of this app", async () => {
	const { listeners, calls } = loadWorker({ existing: ["mymailbox-offline-v0", "mymailbox-offline-v1", "other-cache", "mymailbox-offline-preview"], inCache: true });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await pending();
	assert.deepEqual(calls.deleted.sort(), ["mymailbox-offline-preview", "mymailbox-offline-v0"]);
});

test("activate re-adds the offline page when the cache lacks it, without blocking", async () => {
	const { listeners, calls } = loadWorker({ inCache: false });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await pending();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls.add, ["/offline.html"]);
});

test("activate does not re-add the offline page when it is cached", async () => {
	const { listeners, calls } = loadWorker({ inCache: true });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await pending();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls.add, []);
});

test("a page outside the mail views is never stored", async () => {
	const { listeners, calls } = loadWorker();
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value) });
	await responded;
	assert.equal(calls.put.length, 0);
});

function html(body, init = {}) {
	return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, ...init });
}

/** Waits for every lifetime promise, including those added while waiting. */
async function settle(pending) {
	let seen = 0;
	while (seen < pending.length) {
		const batch = pending.slice(seen);
		seen = pending.length;
		await Promise.all(batch);
		await new Promise((resolve) => setImmediate(resolve));
	}
}

function basic(response) {
	Object.defineProperty(response, "type", { value: "basic" });
	return response;
}

test("a mail view opens from the stored shell at once and the network refreshes it", async () => {
	const fresh = basic(html("<html>new shell</html>"));
	let release;
	const { listeners, calls, stored } = loadWorker({
		networkFetch: () => new Promise((resolve) => { release = () => resolve(fresh); }),
		cached: new Map([["https://mail.example.com/inbox", html("<html>old shell</html>")]]),
	});
	const request = { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" };
	let responded;
	const pending = [];
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	assert.equal(await (await responded).text(), "<html>old shell</html>", "served before the network answers");
	release();
	await settle(pending);
	assert.equal(calls.put.length, 1);
	assert.equal(await stored.get("https://mail.example.com/inbox").text(), "<html>new shell</html>");
});

test("a mail view without a stored shell goes to the network and is stored for the next start", async () => {
	const { listeners, stored } = loadWorker({ networkFetch: async () => basic(html("<html>shell</html>")) });
	const request = { url: "https://mail.example.com/sent/", mode: "navigate", method: "GET" };
	let responded;
	const pending = [];
	listeners.get("fetch")({ request, respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	assert.equal(await (await responded).text(), "<html>shell</html>");
	await settle(pending);
	assert.ok(stored.has("https://mail.example.com/sent"), "keyed without the trailing slash or query");
});

test("a redirect or a non-HTML answer is never stored as the shell", async () => {
	const redirected = basic(html("<html>login</html>"));
	Object.defineProperty(redirected, "redirected", { value: true });
	const { listeners, calls } = loadWorker({ networkFetch: async () => redirected });
	let responded;
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value), waitUntil() {} });
	await responded;
	assert.equal(calls.put.length, 0);
});

test("a mail view offline with no stored shell gets the offline page", async () => {
	const { listeners } = loadWorker({
		networkFetch: async () => {
			throw new TypeError("Failed to fetch");
		},
		cached: new Map([["/offline.html", html("<html>offline</html>")]]),
	});
	let responded;
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value), waitUntil() {} });
	assert.equal(await (await responded).text(), "<html>offline</html>");
});

test("a message page is not a shell and always goes to the network", async () => {
	const network = basic(html("<html>message</html>"));
	const { listeners, calls } = loadWorker({ networkFetch: async () => network });
	let responded;
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox/abc", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value) });
	assert.equal(await responded, network);
	assert.equal(calls.put.length, 0);
});

test("build files are served from the device once stored", async () => {
	const file = basic(new Response("chunk", { status: 200 }));
	const { listeners, calls } = loadWorker({ networkFetch: async () => file });
	const request = { url: "https://mail.example.com/_next/static/chunks/a-123.js", mode: "cors", method: "GET" };
	let first;
	listeners.get("fetch")({ request, respondWith: (value) => (first = value) });
	assert.equal(await first, file);
	let second;
	listeners.get("fetch")({ request, respondWith: (value) => (second = value) });
	await second;
	assert.equal(calls.network.length, 1, "the second request never reaches the network");
});

test("localhost (npm run dev) caches neither the shell nor build files", () => {
	const { listeners } = loadWorker({ hostname: "localhost" });
	for (const url of ["http://localhost/_next/static/chunks/a.js"]) {
		listeners.get("fetch")({ request: { url, mode: "cors", method: "GET" }, respondWith() { assert.fail("must not intercept"); } });
	}
});

test("activate deletes older shell and build caches too", async () => {
	const { listeners, calls } = loadWorker({ existing: ["mymailbox-shell-v0", "mymailbox-shell-v1", "mymailbox-static-v0", "mymailbox-static-v1", "mymailbox-offline-v1"], inCache: true });
	const event = {};
	const pending = extendable(event);
	listeners.get("activate")(event);
	await pending();
	assert.deepEqual(calls.deleted.sort(), ["mymailbox-shell-v0", "mymailbox-static-v0"]);
});

test("a new shell is stored only after the build files it names are on the device", async () => {
	const page = '<html><script src="/_next/static/chunks/main-abc.js"></script><script>self.__next_f.push(["/_next/static/chunks/lazy-def.js"])</script></html>';
	const files = [];
	const { listeners, stored } = loadWorker({
		networkFetch: async (request) => {
			const url = typeof request === "string" ? request : request.url;
			if (url.startsWith("/_next/static/")) {
				files.push(url);
				return basic(new Response("js", { status: 200 }));
			}
			return basic(html(page));
		},
	});
	let responded;
	const pending = [];
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	await responded;
	await settle(pending);
	assert.deepEqual(files.sort(), ["/_next/static/chunks/lazy-def.js", "/_next/static/chunks/main-abc.js"]);
	assert.ok(stored.has("/_next/static/chunks/main-abc.js"));
	assert.ok(stored.has("https://mail.example.com/inbox"));
});

test("a shell whose build files are already gone is not stored, keeping the previous one", async () => {
	const { listeners, stored } = loadWorker({
		networkFetch: async (request) => {
			const url = typeof request === "string" ? request : request.url;
			if (url.startsWith("/_next/static/")) return basic(new Response("gone", { status: 404 }));
			return basic(html('<html><script src="/_next/static/chunks/main-new.js"></script></html>'));
		},
	});
	let responded;
	const pending = [];
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	await responded;
	await settle(pending);
	assert.equal(stored.has("https://mail.example.com/inbox"), false);
});

/** A worker whose network serves `page` for navigations and 200 (or `fileStatus(url)`) for build files. */
function buildWorker({ page, fileStatus = () => 200, stored = new Map(), cached = new Map(), windows = [] }) {
	const files = [];
	const worker = loadWorker({
		stored,
		cached,
		windows,
		networkFetch: async (request) => {
			const url = typeof request === "string" ? request : request.url;
			if (url.startsWith("/_next/static/")) {
				files.push(url);
				return basic(new Response("js", { status: fileStatus(url) }));
			}
			return basic(html(page));
		},
	});
	return { ...worker, files };
}

async function openInbox(listeners) {
	let responded;
	const pending = [];
	listeners.get("fetch")({ request: { url: "https://mail.example.com/inbox", mode: "navigate", method: "GET" }, respondWith: (value) => (responded = value), waitUntil: (value) => pending.push(value) });
	await responded;
	await settle(pending);
}

const shellOf = (...files) => `<html>${files.map((file) => `<script type="module" src="${file}"></script>`).join("")}</html>`;

test("build files are kept as they arrive, so a start cut short still makes progress", async () => {
	const { listeners, stored } = buildWorker({
		page: shellOf("/_next/static/chunks/a-new.js", "/_next/static/chunks/b-new.js"),
		fileStatus: (url) => (url.includes("b-new") ? 404 : 200),
	});
	await openInbox(listeners);
	assert.ok(stored.has("/_next/static/chunks/a-new.js"), "the file that arrived is kept for the next start");
	assert.equal(stored.has("https://mail.example.com/inbox"), false, "the shell waits for every file");
});

test("a start only fetches the build files the device does not have yet", async () => {
	const stored = new Map([["/_next/static/chunks/a-new.js", new Response("js")]]);
	const { listeners, files } = buildWorker({ page: shellOf("/_next/static/chunks/a-new.js", "/_next/static/chunks/b-new.js"), stored });
	await openInbox(listeners);
	assert.deepEqual(files, ["/_next/static/chunks/b-new.js"]);
	assert.ok(stored.has("https://mail.example.com/inbox"));
});

test("replacing the shell of another build tells the open windows, with the new build's files", async () => {
	const received = [];
	const window = { postMessage: (message) => received.push(message) };
	const stored = new Map([["https://mail.example.com/inbox", html(shellOf("/_next/static/chunks/index-old.js"))]]);
	const { listeners } = buildWorker({ page: shellOf("/_next/static/chunks/index-new.js"), stored, windows: [window] });
	await openInbox(listeners);
	// Messages come from the worker's sandbox (another realm): compare their content.
	assert.deepEqual(JSON.parse(JSON.stringify(received)), [{ type: "mymailbox:new-version", files: ["/_next/static/chunks/index-new.js"] }]);

	// A window that loaded after the announcement asks for it.
	const late = [];
	listeners.get("message")({ data: { type: "mymailbox:new-version-query" }, source: { postMessage: (message) => late.push(message) } });
	assert.deepEqual(JSON.parse(JSON.stringify(late)), [{ type: "mymailbox:new-version", files: ["/_next/static/chunks/index-new.js"] }]);
});

test("storing the same build again, or a first shell, tells nobody", async () => {
	const received = [];
	const window = { postMessage: (message) => received.push(message) };
	const same = shellOf("/_next/static/chunks/index-same.js");
	const stored = new Map([["https://mail.example.com/inbox", html(same)]]);
	const { listeners } = buildWorker({ page: same, stored, windows: [window] });
	await openInbox(listeners);
	const fresh = buildWorker({ page: same, windows: [window] });
	await openInbox(fresh.listeners);
	assert.deepEqual(received, []);
	const asked = [];
	listeners.get("message")({ data: { type: "mymailbox:new-version-query" }, source: { postMessage: (message) => asked.push(message) } });
	assert.deepEqual(asked, [], "nothing newer to report");
});


// WebKit never activates a worker while the older one has events left, and the older one's refresh never
// ends; install is the only step sure to run, so it frees the older worker and stores the current shells.
test("install turns navigation preload off, stores every shell and the start page again, and tells the windows", async () => {
	const received = [];
	const window = { postMessage: (message) => received.push(message) };
	const stored = new Map([["https://mail.example.com/sent", html(shellOf("/_next/static/chunks/index-old.js"))]]);
	const worker = loadWorker({
		preload: true,
		stored,
		windows: [window],
		networkFetch: async (request) => {
			const url = typeof request === "string" ? request : request.url;
			if (url.startsWith("/_next/static/")) return basic(new Response("js", { status: 200 }));
			return basic(html(shellOf("/_next/static/chunks/index-new.js")));
		},
	});
	const { listeners, calls } = worker;
	const event = {};
	const pending = extendable(event);
	listeners.get("install")(event);
	await pending();
	assert.equal(calls.preload, 1);
	assert.match(await stored.get("https://mail.example.com/sent").text(), /index-new/);
	assert.match(await stored.get("https://mail.example.com/inbox").text(), /index-new/, "the start page is stored too");
	assert.deepEqual(JSON.parse(JSON.stringify(received)), [{ type: "mymailbox:new-version", files: ["/_next/static/chunks/index-new.js"] }]);
});

test("install succeeds offline and keeps the stored shells", async () => {
	const stored = new Map([["https://mail.example.com/inbox", html("<html>old shell</html>")]]);
	const { listeners } = loadWorker({ stored, networkFetch: async () => { throw new TypeError("Failed to fetch"); } });
	const event = {};
	const pending = extendable(event);
	listeners.get("install")(event);
	await assert.doesNotReject(pending());
	assert.equal(await stored.get("https://mail.example.com/inbox").text(), "<html>old shell</html>");
});
