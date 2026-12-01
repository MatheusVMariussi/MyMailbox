// Bump OFFLINE_CACHE whenever public/offline.html changes: installed clients keep the cached copy until the cache name changes.
const OFFLINE_CACHE_PREFIX = "mymailbox-offline-";
const OFFLINE_CACHE = `${OFFLINE_CACHE_PREFIX}v1`;
const OFFLINE_URL = "/offline.html";
// The app shell (the HTML of the mail views) and the build's hashed files, so the installed app opens from the device.
const SHELL_CACHE_PREFIX = "mymailbox-shell-";
const SHELL_CACHE = `${SHELL_CACHE_PREFIX}v1`;
const STATIC_CACHE_PREFIX = "mymailbox-static-";
const STATIC_CACHE = `${STATIC_CACHE_PREFIX}v1`;
const MAX_STATIC_ENTRIES = 600;
// Build files a page names (script and style tags, and the RSC payload's client chunks).
const BUILD_FILE = /\/_next\/static\/[A-Za-z0-9_\-.\/]+\.(?:js|css|woff2?)/g;
const MAX_SHELL_FILES = 300;
// Build files fetched at once while a shell is stored.
const FETCH_CONCURRENCY = 6;
const OWN_CACHES = [OFFLINE_CACHE, SHELL_CACHE, STATIC_CACHE];
const OWN_PREFIXES = [OFFLINE_CACHE_PREFIX, SHELL_CACHE_PREFIX, STATIC_CACHE_PREFIX];
// Told to the app's windows once a newer build's shell is on the device, and to a window that asks after
// loading (src/components/pwa-service-worker-utils.ts holds the same names).
const NEW_VERSION_MESSAGE = "mymailbox:new-version";
const NEW_VERSION_QUERY = "mymailbox:new-version-query";
// The build files of the newest shell this worker stored over an older one.
let newestBuild = null;

// The mail views. Their HTML is the same shell for every account: the dashboard renders on the client
// after the session check, so the page holds the installation's name, icon and language, never mail.
// A message URL (/inbox/<id>) is not a shell and always goes to the network.
// `npm run dev` serves changing HTML and modules from localhost; caching them there would hide edits.
const CACHES_APP = !["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname);
const SHELL_PATH = /^\/(?:inbox(?:\/(?:promotions|transactions))?|starred|snoozed|sent|drafts|scheduled|archived|spam|trash|subscriptions|contacts|calendar)\/?$|^\/labels\/[^/]+\/?$/;

self.addEventListener("install", (event) => {
	console.log("[sw] installed, activating immediately");
	event.waitUntil(Promise.all([
		// A failed precache must not block install: the page is only needed once the network is gone.
		caches.open(OFFLINE_CACHE).then((cache) => cache.addAll([OFFLINE_URL])).catch(() => {}),
		CACHES_APP ? releaseOlderWorker() : undefined,
	]));
	self.skipWaiting();
});

// WebKit activates a new worker only once the active one has no events left, and an older worker of this
// app never runs out of them: its refresh waits on a `preloadResponse` WebKit never settles (see
// networkPage). So this worker could wait forever, and its activate step cannot help. What it can do from
// install: turn navigation preload off, which ends the older worker's waits from the next start on, and
// store the current shells, which the older worker serves (the caches are the origin's, not the worker's).
async function releaseOlderWorker() {
	await self.registration.navigationPreload?.disable().catch(() => {});
	await refreshStoredShells().catch(() => {});
}

// Cloudflare Workers assets answer /offline.html with a redirect, and browsers refuse a redirected response
// for a navigation, so the stored copy is rebuilt as a plain 200 before it is served.
function plain(response) {
	if (!response?.redirected) return response;
	return new Response(response.body, { status: 200, statusText: "OK", headers: response.headers });
}

function shellKey(url) {
	return new Request(`${url.origin}${url.pathname.replace(/\/$/, "")}`);
}

function isStoredShell(response) {
	return response && response.status === 200 && !response.redirected && response.type === "basic"
		&& (response.headers.get("content-type") || "").includes("text/html");
}

// Navigation preload stays off (install and activate): once a page is answered from the stored shell, WebKit never
// settles `preloadResponse`, so a refresh waiting on it never ran and the installed iOS app kept the first
// build it stored, whatever was deployed after.
function networkPage(event) {
	return fetch(event.request);
}

async function offlinePage() {
	return plain(await caches.match(OFFLINE_URL)) || Response.error();
}

async function pruneStatic(cache) {
	const keys = await cache.keys();
	await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_STATIC_ENTRIES)).map((key) => cache.delete(key)));
}

function buildFiles(html) {
	return [...new Set(html.match(BUILD_FILE) || [])].slice(0, MAX_SHELL_FILES);
}

function sameFiles(left, right) {
	return left.length === right.length && left.every((file) => right.includes(file));
}

// Each file is kept as soon as it arrives: an app closed before the last one (a new build is about a hundred
// files) leaves only the rest for its next start, instead of starting over. Returns whether any was fetched.
async function fetchBuildFiles(statics, files) {
	const missing = [];
	for (const file of files) if (!(await statics.match(file))) missing.push(file);
	let next = 0;
	const worker = async () => {
		while (next < missing.length) {
			const file = missing[next++];
			const answer = await fetch(file);
			if (answer.status !== 200) throw new Error(`${file} answered ${answer.status}`);
			await statics.put(file, answer);
		}
	};
	await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, missing.length) }, worker));
	return missing.length > 0;
}

async function announceNewVersion(files) {
	newestBuild = files;
	// Uncontrolled too: from install, the open windows still belong to the older worker.
	const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	for (const client of windows) client.postMessage({ type: NEW_VERSION_MESSAGE, files });
}

// A shell is stored only once every build file it names is on the device: a later start may come after
// one more deploy, when the server no longer has this build's files. If one cannot be fetched (a deploy
// in between), the previous shell stays. Replacing a shell of another build tells the open windows, so a
// window still running the old build can offer to reload.
async function storeShell(key, response) {
	const html = await response.clone().text();
	const files = buildFiles(html);
	const statics = await caches.open(STATIC_CACHE);
	if (await fetchBuildFiles(statics, files)) await pruneStatic(statics);
	const shells = await caches.open(SHELL_CACHE);
	const previous = await shells.match(key);
	const newer = !!previous && !sameFiles(buildFiles(await previous.text()), files);
	await shells.put(key, response);
	if (newer) await announceNewVersion(files);
}

// A mail view opens from the stored shell at once and the network refreshes it for the next start
// (stale-while-revalidate). With no stored copy yet, it is the network, then the offline page.
function shellPage(event, url) {
	const key = shellKey(url);
	const refreshed = (async () => {
		const response = await networkPage(event);
		if (isStoredShell(response)) event.waitUntil(storeShell(key, response.clone()).catch(() => {}));
		return response;
	})();
	return (async () => {
		const stored = await caches.match(key, { cacheName: SHELL_CACHE, ignoreVary: true });
		if (stored) {
			event.waitUntil(refreshed.catch(() => {}));
			return stored;
		}
		try {
			return await refreshed;
		} catch {
			return offlinePage();
		}
	})();
}

// The build's files are named by their content, so a stored copy never goes stale; old builds' files are
// dropped oldest first once there are too many.
async function staticFile(request) {
	const cache = await caches.open(STATIC_CACHE);
	const stored = await cache.match(request);
	if (stored) return stored;
	const response = await fetch(request);
	// Only whole answers: a ranged (206) one cannot be stored.
	if (response.status === 200 && response.type === "basic" && !request.headers?.has?.("range")) {
		await cache.put(request, response.clone());
		await pruneStatic(cache);
	}
	return response;
}

// Only the shell and the build's files are cached here. API answers and message pages never are; the
// app keeps its own small copy of the mail views' first answers, per account (src/lib/offline/startup-cache.ts).
self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;
	if (request.mode === "navigate") {
		if (CACHES_APP && SHELL_PATH.test(url.pathname)) {
			event.respondWith(shellPage(event, url));
			return;
		}
		event.respondWith(networkPage(event).catch(offlinePage));
		return;
	}
	if (CACHES_APP && url.pathname.startsWith("/_next/static/")) event.respondWith(staticFile(request));
});

self.addEventListener("activate", (event) => {
	console.log("[sw] activated, claiming clients");
	event.waitUntil(
		(async () => {
			const names = await caches.keys();
			const stale = names.filter((name) => OWN_PREFIXES.some((prefix) => name.startsWith(prefix)) && !OWN_CACHES.includes(name));
			await Promise.all(stale.map((name) => caches.delete(name)));
			await self.registration.navigationPreload?.disable();
			await self.clients.claim();
			// Heal a cache the install step could not fill; not awaited so a slow network never delays activation.
			caches
				.open(OFFLINE_CACHE)
				.then(async (cache) => {
					if (!(await cache.match(OFFLINE_URL))) await cache.add(OFFLINE_URL);
				})
				.catch(() => {});
		})(),
	);
});

// A new worker usually arrives with a deploy, so install fetches every stored shell (and the start page's,
// so the very next start opens from the device) again instead of one start later. One at a time: the
// shells name the same build files, so after the first one they are already on the device.
async function refreshStoredShells() {
	const shells = await caches.open(SHELL_CACHE);
	const urls = new Set([shellKey(new URL("/inbox", self.location.origin)).url, ...(await shells.keys()).map((request) => request.url)]);
	for (const url of urls) {
		const key = shellKey(new URL(url));
		// A path that is no longer a mail view (/promotions moved to /inbox/promotions) only redirects now.
		if (!SHELL_PATH.test(new URL(key.url).pathname)) {
			await shells.delete(key);
			continue;
		}
		const response = await fetch(key.url);
		if (isStoredShell(response)) await storeShell(key, response);
	}
}

self.addEventListener("message", (event) => {
	if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
	// A window that loaded after the announcement (or before its listener was ready) asks for it.
	if (event.data?.type === NEW_VERSION_QUERY && newestBuild) event.source?.postMessage({ type: NEW_VERSION_MESSAGE, files: newestBuild });
});

const DEFAULT_NOTIFICATION = {
	title: "New email",
	body: "You have a new message",
	icon: "/icon-192.png",
	badge: "/icon-96.png",
	url: "/inbox",
};

async function syncAppBadge() {
	if (!("setAppBadge" in self.navigator)) return;
	try {
		const response = await fetch("/api/messages/counts", { credentials: "include" });
		if (!response.ok) return;
		const unread = (await response.json())?.counts?.folders?.inbox?.unread;
		if (typeof unread !== "number") return;
		await (unread > 0 ? self.navigator.setAppBadge(unread) : self.navigator.clearAppBadge());
	} catch {
		// Leave the badge as it was when the network is down or the API rejects outside an installed app.
	}
}

self.addEventListener("push", (event) => {
	event.waitUntil(
		(async () => {
			const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
			if (windows.some((client) => client.visibilityState === "visible")) return;

			let payload = DEFAULT_NOTIFICATION;
			try {
				payload = { ...DEFAULT_NOTIFICATION, ...(event.data?.json() ?? {}) };
			} catch {
				// Keep the generic notification if a provider delivers an empty or malformed payload.
			}

			await Promise.all([
				self.registration.showNotification(payload.title, {
					body: payload.body,
					icon: payload.icon,
					badge: payload.badge,
					tag: payload.tag,
					data: { url: payload.url },
				}),
				syncAppBadge(),
			]);
		})(),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const target = new URL(event.notification.data?.url || "/inbox", self.location.origin).href;
	event.waitUntil(
		(async () => {
			const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
			for (const client of windows) {
				if (client.url.startsWith(self.location.origin)) {
					await client.focus();
					await client.navigate(target);
					return;
				}
			}
			await self.clients.openWindow(target);
		})(),
	);
});
