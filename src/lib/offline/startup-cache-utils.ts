/**
 * Which API answers the installed app keeps on the device, so that opening it paints the last known
 * mailboxes, counts and first page of each list at once, the way a native mail app does, and only then
 * asks the server. Pure helpers; the storage itself is in startup-cache.ts.
 */

/** What changed when a kept answer turns out to be stale, and so which caches must reload. */
export type StartupCacheKind = "session" | "mailboxes" | "messages" | "labels" | "projects";

/**
 * The window events each kind reloads through. They repeat constants defined next to their caches
 * (`mymailbox:messages-changed`, MAILBOXES_CHANGED_EVENT, LABELS_CHANGED_EVENT, PROJECTS_CHANGED_EVENT)
 * because importing those modules here would close an import cycle through the auth client;
 * tests/startup-cache.test.mjs checks they still agree.
 */
export const STARTUP_CACHE_EVENTS: Record<Exclude<StartupCacheKind, "session">, string> = {
	messages: "mymailbox:messages-changed",
	mailboxes: "mymailbox:mailboxes-changed",
	labels: "mymailbox:labels-changed",
	projects: "mymailbox:projects-changed",
};

export const SESSION_CACHE_KEY = "/api/auth/me";

/** Bounds that keep the copy far below the ~5 MB Safari allows an origin in localStorage. */
export const STARTUP_CACHE_LIMITS = { maxEntries: 40, maxChars: 1_500_000, maxEntryChars: 400_000 } as const;

/**
 * The kind of a GET request whose answer is kept and replayed by authFetch, or null. Only the first page
 * of a folder or label list is kept: a search, a later page or a message body is fetched as it always was.
 * The session (`/api/auth/me`) is kept too, but never replayed through authFetch: the auth guard reads it
 * on its own and checks it with the server (see use-current-user.ts).
 */
export function startupCacheKind(pathname: string, params: URLSearchParams): Exclude<StartupCacheKind, "session"> | null {
	const empty = params.keys().next().done === true;
	if (pathname === "/api/mailboxes") return empty ? "mailboxes" : null;
	if (pathname === "/api/labels") return "labels";
	if (pathname === "/api/projects") return empty ? "projects" : null;
	if (pathname === "/api/messages/counts") return "messages";
	if (pathname === "/api/messages") {
		if (params.has("q") || params.get("scope") === "search") return null;
		const offset = params.get("offset");
		if (offset && offset !== "0") return null;
		return "messages";
	}
	return null;
}

/** The key a request is kept under (path and query as sent), or null when it is not kept. */
export function startupCacheKey(input: string, origin: string): string | null {
	let url: URL;
	try {
		url = new URL(input, origin);
	} catch {
		return null;
	}
	if (url.origin !== origin) return null;
	return startupCacheKind(url.pathname, url.searchParams) ? `${url.pathname}${url.search}` : null;
}

export function startupCacheKindOfKey(key: string): StartupCacheKind | null {
	if (key === SESSION_CACHE_KEY) return "session";
	const url = new URL(key, "http://local");
	return startupCacheKind(url.pathname, url.searchParams);
}

export type StartupIndexEntry = { key: string; at: number; size: number };
export type StartupIndex = { v: 1; sessionKey: string; entries: StartupIndexEntry[] };

export function parseStartupIndex(raw: string | null, sessionKey: string | null): StartupIndex | null {
	if (!raw || !sessionKey) return null;
	try {
		const value = JSON.parse(raw) as Partial<StartupIndex>;
		if (value?.v !== 1 || value.sessionKey !== sessionKey || !Array.isArray(value.entries)) return null;
		const entries = value.entries.filter((entry): entry is StartupIndexEntry => (
			typeof entry?.key === "string" && typeof entry.at === "number" && typeof entry.size === "number"
		));
		return { v: 1, sessionKey, entries };
	} catch {
		return null;
	}
}

/**
 * Adds or refreshes one entry and returns the index to keep plus the keys to delete: the oldest go first
 * until both the entry count and the total size fit. The session entry is never evicted while others
 * remain, since nothing paints without it.
 */
export function upsertStartupEntry(
	index: StartupIndex,
	entry: StartupIndexEntry,
	limits: { maxEntries: number; maxChars: number } = STARTUP_CACHE_LIMITS,
): { index: StartupIndex; evicted: string[] } {
	const entries = [...index.entries.filter((item) => item.key !== entry.key), entry]
		.sort((a, b) => b.at - a.at);
	const kept: StartupIndexEntry[] = [];
	const evicted: string[] = [];
	let total = 0;
	const session = entries.find((item) => item.key === SESSION_CACHE_KEY);
	if (session) {
		kept.push(session);
		total += session.size;
	}
	for (const item of entries) {
		if (item === session) continue;
		if (kept.length < limits.maxEntries && total + item.size <= limits.maxChars) {
			kept.push(item);
			total += item.size;
		} else {
			evicted.push(item.key);
		}
	}
	return { index: { ...index, entries: kept }, evicted };
}
