"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useState } from "react";
import { fetchSessionInfo, peekSessionInfo, peekStartupSessionInfo, verifyStartupSession } from "@/hooks/use-current-user";
import type { AuthGuardProps } from "./auth-guard-types";
import { LoadingTransition } from "@/components/loading-transition";
import { saveUserTimeZonePreference } from "@/lib/time/client";
import { ensureClientSessionKey } from "@/lib/auth/client";
import { rememberPendingMailto } from "@/lib/compose/pending-mailto";

export function AuthGuard({ children, mode = "protected", requireMailbox, requireRole, requirePrimary, requireFeature, allowAuthenticated }: AuthGuardProps) {
	const pathname = usePathname();
	const router = useRouter();
	const [authorized, setAuthorized] = useState(mode === "public");

	// A layout effect: with a cached or kept session the check below finishes synchronously, so the page
	// is authorized before the first paint instead of flashing the skeleton.
	useLayoutEffect(() => {
		let cancelled = false;

		function reusableSession() {
			if (mode !== "protected") return null;
			// Login pages and onboarding change the answer, so only a finished setup is reused across navigations.
			const cached = peekSessionInfo();
			if (cached && cached.isSetup !== false && cached.hasMailboxes !== false) return cached;
			// The installed app opens from the session it last saw, and the server confirms it in the background.
			const kept = peekStartupSessionInfo();
			if (!kept || kept.isSetup === false || kept.hasMailboxes === false) return null;
			verifyStartupSession(kept, () => {
				rememberPendingMailto();
				router.replace("/login");
			});
			return kept;
		}

		async function checkSession() {
			try {
				const response = reusableSession() ?? await fetchSessionInfo({ fresh: true });
				if (cancelled) return;
				if (!response) {
					setAuthorized(true);
					return;
				}

				if (response.status !== 200) {
					if (mode === "protected" && response.status === 401) {
						// A mailto: link handed to the compose page waits through sign-in (pending-mailto.ts).
						rememberPendingMailto();
						router.replace("/login");
					} else setAuthorized(true);
					return;
				}

				const data = response;
				if (data.user?.id) {
					// A cookie session the client last saw signed out (another tab signed in again) gets a fresh cache key.
					ensureClientSessionKey();
					saveUserTimeZonePreference(data.user.id, data.user.timeZone ?? null);
				}
				if (mode === "public") {
					if (!allowAuthenticated) router.replace("/inbox");
					return;
				}

				if (requireMailbox && data.hasMailboxes === false && data.user?.role === "admin" && data.isSetup === false && pathname !== "/setup") {
					router.replace("/setup");
					return;
				}

				if (pathname === "/setup" && data.isSetup === true) {
					router.replace("/inbox");
					return;
				}

				if (requireRole && data.user?.role !== requireRole) {
					router.replace("/inbox");
					return;
				}

				if (requirePrimary && !data.user?.isPrimaryAdmin) {
					router.replace("/admin");
					return;
				}

				if (requireFeature === "calendar" && data.user?.calendarEnabled === false) {
					router.replace("/inbox");
					return;
				}

				setAuthorized(true);
			} catch {
				if (!cancelled) setAuthorized(true);
			}
		}

		void checkSession();

		return () => {
			cancelled = true;
		};
	}, [mode, pathname, requireMailbox, requireRole, requirePrimary, requireFeature, allowAuthenticated, router]);

	useEffect(() => {
		const refreshTimeZone = (event: StorageEvent) => {
			if (event.key === "mymailbox-user-time-zone") window.location.reload();
		};
		window.addEventListener("storage", refreshTimeZone);
		return () => window.removeEventListener("storage", refreshTimeZone);
	}, []);

	if (mode === "public") return <>{children}</>;
	return <LoadingTransition ready={authorized}>{children}</LoadingTransition>;
}
