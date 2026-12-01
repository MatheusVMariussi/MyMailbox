/** The service worker's stored app shell: caches named `mymailbox-shell-*` (public/sw.js). */
export const SHELL_CACHE_PREFIX = "mymailbox-shell-";

/**
 * Drops the stored shell so the installed app's next start loads its page from the server. For changes
 * the shell's HTML carries: the language (a cookie the server renders with) and the installation's name
 * and icon. Other devices pick the change up one start later, when their stored copy refreshes.
 */
export async function forgetStoredShell(): Promise<void> {
	if (typeof caches === "undefined") return;
	try {
		const names = await caches.keys();
		await Promise.all(names.filter((name) => name.startsWith(SHELL_CACHE_PREFIX)).map((name) => caches.delete(name)));
	} catch { /* No cache storage (private browsing): nothing was stored. */ }
}
