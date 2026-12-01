/**
 * The on-device copy of the answers the mail views open with (session, mailboxes, labels, projects,
 * counts and the first page of each list), so the installed app paints its last known state at once and
 * then asks the server, the way a native mail app does.
 *
 * How a kept answer is used, once per page load and per request:
 * - `peekStartupJson` gives it to a first render that would otherwise wait (a provider's initial state);
 * - `takeStartupResponse` hands it to the first authFetch of that request instead of the network, and
 *   authFetch then asks the server in the background (`revalidateStartupEntry`). When the server's answer
 *   differs, it is held for the next request of the same URL and the matching "changed" event fires, so
 *   the caches that showed the old answer reload and get the new one without a second round trip.
 * After that first use, requests go to the network as before, and every successful answer replaces the
 * kept one.
 *
 * The copy lives in localStorage under the client session key (lib/auth/client.ts), which is cleared on
 * every sign-in and sign-out, so it never outlives the account that wrote it.
 */
import {
	SESSION_CACHE_KEY,
	STARTUP_CACHE_EVENTS,
	STARTUP_CACHE_LIMITS,
	parseStartupIndex,
	startupCacheKindOfKey,
	upsertStartupEntry,
	type StartupCacheKind,
	type StartupIndex,
} from "./startup-cache-utils";

const INDEX_KEY = "mymailbox-startup-cache";
const ENTRY_PREFIX = "mymailbox-startup-cache:";
/** A newer answer waits this long for the reload its event asks for; after that the network is asked again. */
const HANDOFF_MAX_AGE_MS = 5_000;

/** Requests already answered (from the copy or the network) in this page load: the copy is for first paints only. */
const touched = new Set<string>();
const handoffs = new Map<string, { body: string; at: number }>();
/** The latest network request per key, so an older background answer never overrides a newer one. */
const latestRequest = new Map<string, number>();
let requestSequence = 0;
const pendingKinds = new Set<Exclude<StartupCacheKind, "session">>();
let notifyScheduled = false;

let sessionKeySource: () => string | null = () => null;
let orphansSwept = false;
let handoffGuardsInstalled = false;

/**
 * A held answer predates whatever changes next: a write by this tab (authFetch drops them on any
 * non-GET) or a change announced by anyone else (realtime, another cache). Only this module's own
 * announcement, flagged `startupCache`, keeps them for the reload it asks for.
 */
export function dropStartupHandoffs(): void {
	handoffs.clear();
}

function installHandoffGuards(): void {
	if (handoffGuardsInstalled || typeof window === "undefined") return;
	handoffGuardsInstalled = true;
	for (const name of Object.values(STARTUP_CACHE_EVENTS)) {
		window.addEventListener(name, (event) => {
			if ((event as CustomEvent<{ startupCache?: boolean } | null>).detail?.startupCache !== true) handoffs.clear();
		});
	}
}

/** lib/auth/client.ts registers the session key here; until then nothing is read or written. */
export function setStartupCacheSessionSource(source: () => string | null): void {
	sessionKeySource = source;
}

function storage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

function readIndex(sessionKey: string | null): StartupIndex | null {
	return parseStartupIndex(storage()?.getItem(INDEX_KEY) ?? null, sessionKey);
}

function readBody(key: string): string | null {
	const index = readIndex(sessionKeySource());
	if (!index?.entries.some((entry) => entry.key === key)) return null;
	try {
		return storage()?.getItem(ENTRY_PREFIX + key) ?? null;
	} catch {
		return null;
	}
}

/** Removes every kept answer (sign-in, sign-out, or a copy left by another session). */
export function clearStartupCache(): void {
	handoffs.clear();
	const store = storage();
	if (!store) return;
	try {
		const keys: string[] = [];
		for (let i = 0; i < store.length; i += 1) {
			const key = store.key(i);
			if (key === INDEX_KEY || key?.startsWith(ENTRY_PREFIX)) keys.push(key);
		}
		for (const key of keys) store.removeItem(key);
	} catch { /* Storage is optional; nothing was kept. */ }
}

/**
 * Two tabs writing at once can each save an index without the other's newest entry, leaving its body
 * unlisted; once per page load, bodies the index does not name are removed.
 */
function sweepOrphans(store: Storage, index: StartupIndex): void {
	const listed = new Set(index.entries.map((entry) => ENTRY_PREFIX + entry.key));
	const orphans: string[] = [];
	for (let i = 0; i < store.length; i += 1) {
		const key = store.key(i);
		if (key?.startsWith(ENTRY_PREFIX) && !listed.has(key)) orphans.push(key);
	}
	for (const key of orphans) store.removeItem(key);
}

/** Keeps one answer for the current session, evicting the oldest ones past the limits. */
export function writeStartupBody(key: string, body: string, sessionKey: string | null = sessionKeySource()): void {
	const store = storage();
	if (!store || !sessionKey || sessionKey !== sessionKeySource()) return;
	if (body.length > STARTUP_CACHE_LIMITS.maxEntryChars) return;
	let index = readIndex(sessionKey);
	if (!index) {
		// A copy written under another session key is dropped before this session writes its own.
		clearStartupCache();
		index = { v: 1, sessionKey, entries: [] };
	}
	const next = upsertStartupEntry(index, { key, at: Date.now(), size: body.length });
	try {
		// `evicted` names the new entry too when it did not fit.
		for (const evicted of next.evicted) store.removeItem(ENTRY_PREFIX + evicted);
		if (!next.evicted.includes(key)) store.setItem(ENTRY_PREFIX + key, body);
		store.setItem(INDEX_KEY, JSON.stringify(next.index));
		if (!orphansSwept) {
			orphansSwept = true;
			sweepOrphans(store, next.index);
		}
	} catch {
		// Out of quota or storage refused: start over rather than keep an index that names missing entries.
		clearStartupCache();
	}
}

/** The kept answer for a first render, parsed; undefined once the request ran in this page load. */
export function peekStartupJson<T>(key: string): T | undefined {
	if (touched.has(key)) return undefined;
	const body = readBody(key);
	if (body === null) return undefined;
	try {
		return JSON.parse(body) as T;
	} catch {
		return undefined;
	}
}

export function hasStartupSession(): boolean {
	return readBody(SESSION_CACHE_KEY) !== null;
}

function jsonResponse(body: string): Response {
	return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
}

/**
 * For authFetch: a newer answer waiting for this request, or the kept one on the first request of this
 * page load (`stale`, so the caller asks the server in the background). Null means use the network.
 */
export function takeStartupResponse(key: string): { response: Response; stale: boolean } | null {
	const handoff = handoffs.get(key);
	if (handoff) {
		handoffs.delete(key);
		if (Date.now() - handoff.at <= HANDOFF_MAX_AGE_MS) {
			touched.add(key);
			return { response: jsonResponse(handoff.body), stale: false };
		}
	}
	if (touched.has(key)) return null;
	touched.add(key);
	const body = readBody(key);
	return body === null ? null : { response: jsonResponse(body), stale: true };
}

/** Marks a network request for this key as the newest one; returns its ticket. */
export function noteStartupNetworkRequest(key: string): number {
	requestSequence += 1;
	latestRequest.set(key, requestSequence);
	touched.add(key);
	return requestSequence;
}

/**
 * Keeps a successful network answer for the next start (the body is read from a clone), unless a newer
 * request for the same key (`ticket` from noteStartupNetworkRequest) was sent meanwhile.
 */
export function rememberStartupResponse(key: string, response: Response, ticket: number): void {
	const sessionKey = sessionKeySource();
	if (!sessionKey) return;
	void response.clone().text().then((body) => {
		if (latestRequest.get(key) === ticket) writeStartupBody(key, body, sessionKey);
	}).catch(() => undefined);
}

function scheduleNotify(kind: StartupCacheKind | null): void {
	if (!kind || kind === "session" || typeof window === "undefined") return;
	pendingKinds.add(kind);
	if (notifyScheduled) return;
	notifyScheduled = true;
	window.setTimeout(() => {
		notifyScheduled = false;
		const kinds = [...pendingKinds];
		pendingKinds.clear();
		for (const changed of kinds) {
			const name = STARTUP_CACHE_EVENTS[changed];
			// For messages, the shape the realtime connection sends when the server says something changed.
			const detail = changed === "messages" ? { realtime: true, startupCache: true } : { startupCache: true };
			window.dispatchEvent(new CustomEvent(name, { detail }));
		}
	}, 0);
}

/**
 * Asks the server for a request that was just answered from the copy. A different answer is kept, held
 * for the reload, and announced; the same answer, a failure or being offline leaves the screen as it is.
 */
export async function revalidateStartupEntry(key: string, request: () => Promise<Response>): Promise<void> {
	const sessionKey = sessionKeySource();
	const previous = readBody(key);
	const ticket = noteStartupNetworkRequest(key);
	let response: Response;
	try {
		response = await request();
	} catch {
		return;
	}
	if (!response.ok) return;
	const body = await response.text().catch(() => null);
	// A newer request for the same key, or another session, has the last word.
	if (body === null || sessionKey !== sessionKeySource() || latestRequest.get(key) !== ticket) return;
	writeStartupBody(key, body, sessionKey);
	if (body === previous) return;
	installHandoffGuards();
	handoffs.set(key, { body, at: Date.now() });
	scheduleNotify(startupCacheKindOfKey(key));
}

/** Tests only: forget what this page load has used. */
export function resetStartupCacheRuntime(): void {
	orphansSwept = false;
	touched.clear();
	handoffs.clear();
	latestRequest.clear();
	pendingKinds.clear();
	notifyScheduled = false;
}
