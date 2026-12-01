import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "public/sw.js"), "utf8");

function loadWorker({ networkFetch = async () => new Response("ok"), cached = new Map(), addAll, existing = [], inCache = false, preload, hostname = "mail.example.com", stored = new Map() } = {}) {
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
		keys: async () => [...stored.keys()],
		delete: async (key) => stored.delete(key),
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
		clients: { claim: async () => {} },
		registration: preload ? { navigationPreload: { enable: async () => calls.preload++ } } : {},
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

test("a navigation uses the preloaded response instead of fetching again", async () => {
	const preloaded = new Response("preloaded");
	const { listeners, calls } = loadWorker();
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, preloadResponse: Promise.resolve(preloaded), respondWith: (value) => (responded = value) });
	assert.equal(await responded, preloaded);
	assert.equal(calls.network.length, 0);
});

test("a navigation falls back to fetch when there is no preloaded response", async () => {
	const network = new Response("net");
	const { listeners, calls } = loadWorker({ networkFetch: async () => network });
	const request = { url: "https://mail.example.com/settings", mode: "navigate", method: "GET" };
	let responded;
	listeners.get("fetch")({ request, preloadResponse: Promise.resolve(undefined), respondWith: (value) => (responded = value) });
	assert.equal(await responded, network);
	assert.equal(calls.network.length, 1);
});

test("activate enables navigation preload when supported", async () => {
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
