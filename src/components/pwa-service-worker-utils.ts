/** Posted by public/sw.js once a newer build's shell is on the device; carries that build's files. */
export const NEW_VERSION_MESSAGE = "mymailbox:new-version";
/** Asks public/sw.js to repeat the announcement to a window that loaded after it. */
export const NEW_VERSION_QUERY = "mymailbox:new-version-query";

/** The build files a new-version message lists, or null when the message is something else. */
export function readNewVersionFiles(data: unknown): string[] | null {
	if (!data || typeof data !== "object") return null;
	const message = data as { type?: unknown; files?: unknown };
	if (message.type !== NEW_VERSION_MESSAGE || !Array.isArray(message.files)) return null;
	return message.files.filter((file): file is string => typeof file === "string");
}

/** The build's module scripts this page was loaded with, as paths (`/_next/static/...`). */
export function runningBuildFiles(scripts: Iterable<{ src: string }>, origin: string): string[] {
	const files: string[] = [];
	for (const script of scripts) {
		try {
			const url = new URL(script.src, origin);
			if (url.origin === origin && url.pathname.startsWith("/_next/static/")) files.push(url.pathname);
		} catch {
			// Not a URL: not one of the build's files.
		}
	}
	return files;
}

/**
 * The page runs an older build when one of its own build scripts is not among the newest build's files
 * (file names carry a hash of their content, and the entry's changes with every build).
 */
export function isOutdatedBuild(running: readonly string[], newest: readonly string[]): boolean {
	if (running.length === 0 || newest.length === 0) return false;
	const latest = new Set(newest);
	return running.some((file) => !latest.has(file));
}
