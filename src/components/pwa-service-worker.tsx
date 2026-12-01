"use client";

import { useEffect, useRef } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { registerMyMailboxServiceWorker } from "@/lib/push/client";
import { isOutdatedBuild, NEW_VERSION_QUERY, readNewVersionFiles, runningBuildFiles } from "./pwa-service-worker-utils";

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const STALE_BUILD_RELOAD_KEY = "mymailbox-stale-build-reload";
const STALE_BUILD_RELOAD_WINDOW_MS = 30_000;
const NEW_VERSION_TOAST_ID = "mymailbox-new-version";

/**
 * Once public/sw.js has a newer build on the device than the one this page runs, a toast offers to reload
 * into it. The worker announces the build when it stores it; a page that loaded later (or whose listener
 * was not ready yet) asks for it on load and whenever the app comes back to the foreground. "Later" keeps
 * it quiet for the rest of this page load; the next start opens the new build anyway.
 */
function useNewVersionPrompt() {
	const { t } = useLanguage();
	const declined = useRef(false);
	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		const container = navigator.serviceWorker;
		const onMessage = (event: MessageEvent) => {
			const newest = readNewVersionFiles(event.data);
			if (!newest || declined.current) return;
			const running = runningBuildFiles(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'), window.location.origin);
			if (!isOutdatedBuild(running, newest)) return;
			toast((item) => (
				<span className="flex items-center gap-3">
					<span>{t("pwa.newVersion")}</span>
					<button
						type="button"
						className="font-semibold text-accent hover:underline"
						onClick={() => {
							toast.dismiss(item.id);
							window.location.reload();
						}}
					>
						{t("pwa.update")}
					</button>
					<button
						type="button"
						className="text-ink-muted hover:underline"
						onClick={() => {
							declined.current = true;
							toast.dismiss(item.id);
						}}
					>
						{t("pwa.later")}
					</button>
				</span>
			), { id: NEW_VERSION_TOAST_ID, duration: Infinity });
		};
		const ask = () => {
			if (document.visibilityState === "visible") container.controller?.postMessage({ type: NEW_VERSION_QUERY });
		};
		container.addEventListener("message", onMessage);
		document.addEventListener("visibilitychange", ask);
		ask();
		return () => {
			container.removeEventListener("message", onMessage);
			document.removeEventListener("visibilitychange", ask);
		};
	}, [t]);
}

/**
 * The installed app can open on the previous build's shell (public/sw.js refreshes it in the background).
 * A file of that build the server no longer has then fails to load; one reload opens the new build. A
 * second failure right after is left to surface instead of reloading in a loop.
 */
function useStaleBuildReload() {
	useEffect(() => {
		const onPreloadError = (event: Event) => {
			try {
				const last = Number(sessionStorage.getItem(STALE_BUILD_RELOAD_KEY) ?? 0);
				if (Date.now() - last < STALE_BUILD_RELOAD_WINDOW_MS) return;
				sessionStorage.setItem(STALE_BUILD_RELOAD_KEY, String(Date.now()));
			} catch {
				return;
			}
			event.preventDefault();
			window.location.reload();
		};
		window.addEventListener("vite:preloadError", onPreloadError);
		return () => window.removeEventListener("vite:preloadError", onPreloadError);
	}, []);
}

export function PwaServiceWorker() {
	useStaleBuildReload();
	useNewVersionPrompt();
	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		let cancelled = false;
		const cleanups: Array<() => void> = [];
		let timer: ReturnType<typeof setInterval> | undefined;
		const hadController = Boolean(navigator.serviceWorker.controller);

		const checkForUpdate = (registration: ServiceWorkerRegistration) => {
			registration.update().catch((error) => {
				console.warn("[pwa] update check failed", error);
			});
		};

		const watchInstalling = (registration: ServiceWorkerRegistration) => {
			const worker = registration.installing;
			if (!worker) return;
			console.log("[pwa] new version available, downloading");
			worker.addEventListener("statechange", () => {
				if (worker.state === "installed") {
					console.log("[pwa] new version ready");
					// The worker normally skips waiting itself; this covers one that was already waiting.
					registration.waiting?.postMessage({ type: "SKIP_WAITING" });
				}
			});
		};

		const onControllerChange = () => {
			// The first claim of a fresh install is not an update.
			if (!hadController) return;
			console.log("[pwa] new version active; it applies fully on next reload");
		};
		navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

		void registerMyMailboxServiceWorker()
			.then((registration) => {
				if (cancelled) return;
				console.log("[pwa] service worker registered");
				registration.addEventListener("updatefound", () => watchInstalling(registration));
				if (registration.waiting && navigator.serviceWorker.controller) {
					registration.waiting.postMessage({ type: "SKIP_WAITING" });
				}
				timer = setInterval(() => checkForUpdate(registration), UPDATE_CHECK_INTERVAL_MS);
				const onVisible = () => {
					if (document.visibilityState === "visible") checkForUpdate(registration);
				};
				document.addEventListener("visibilitychange", onVisible);
				cleanups.push(() => document.removeEventListener("visibilitychange", onVisible));
			})
			.catch((error) => {
				console.warn("MyMailbox service worker registration failed", error);
			});

		return () => {
			cancelled = true;
			if (timer) clearInterval(timer);
			navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
			cleanups.forEach((fn) => fn());
		};
	}, []);

	return null;
}
