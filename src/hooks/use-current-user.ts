"use client";

import { useEffect, useState } from "react";
import { AUTH_SESSION_CHANGED_EVENT, authFetch, clearClientSession } from "@/lib/auth/client";
import { clearStartupCache, peekStartupJson, writeStartupBody } from "@/lib/offline/startup-cache";
import { SESSION_CACHE_KEY } from "@/lib/offline/startup-cache-utils";

export type CurrentUser = {
	id: string;
	email: string;
	name: string;
	role: "admin" | "user";
	isPrimaryAdmin: boolean;
	canManageMailboxes: boolean;
	canManageDomains: boolean;
	canManageUsers: boolean;
	calendarEnabled: boolean;
	hasAvatar: boolean;
};

export type SessionInfo = {
	status: number;
	hasMailboxes?: boolean;
	isSetup?: boolean;
	user?: (CurrentUser & { timeZone?: string | null }) | null;
};

const SESSION_INFO_MAX_AGE_MS = 5 * 60 * 1000;

let cachedSession: { info: SessionInfo; at: number } | null = null;
let cachedUser: CurrentUser | null = null;
let inflight: Promise<SessionInfo | null> | null = null;
let userRequest: { session: Promise<SessionInfo | null>; user: Promise<CurrentUser | null> } | null = null;
let generation = 0;

export function clearCurrentUserCache(): void {
	generation += 1;
	cachedSession = null;
	cachedUser = null;
	inflight = null;
	userRequest = null;
}

if (typeof window !== "undefined") window.addEventListener(AUTH_SESSION_CHANGED_EVENT, clearCurrentUserCache);

/** The cached answer if it is still fresh, without a request. */
export function peekSessionInfo(): SessionInfo | null {
	return cachedSession && Date.now() - cachedSession.at < SESSION_INFO_MAX_AGE_MS ? cachedSession.info : null;
}

async function requestSessionInfo(): Promise<SessionInfo> {
	const cookieResponse = await fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(5_000) });
	const response = cookieResponse.ok || cookieResponse.status !== 401
		? cookieResponse
		: await authFetch("/api/auth/me", { redirectOnUnauthorized: false, signal: AbortSignal.timeout(5_000) });
	if (!response.ok) return { status: response.status };
	const data = (await response.json()) as Omit<SessionInfo, "status">;
	return { status: response.status, ...data };
}

/**
 * The `/api/auth/me` answer shared by the auth guard, sidebar and account menus,
 * so navigating does not refetch it. `fresh` bypasses the cache; network
 * failures resolve to null and are never cached.
 */
export function fetchSessionInfo({ fresh = false }: { fresh?: boolean } = {}): Promise<SessionInfo | null> {
	const cached = fresh ? null : peekSessionInfo();
	if (cached) return Promise.resolve(cached);
	if (!inflight) {
		const requestGeneration = generation;
		const request = requestSessionInfo()
			.then((info) => {
				if (requestGeneration !== generation) return null;
				cachedSession = info.status === 200 ? { info, at: Date.now() } : null;
				cachedUser = info.user ?? null;
				// Kept on the device so the installed app's next start opens without waiting for this answer.
				if (info.status === 200 && info.user?.id) writeStartupBody(SESSION_CACHE_KEY, JSON.stringify(info));
				return info;
			})
			.catch(() => null)
			.finally(() => {
				if (inflight === request) inflight = null;
			});
		inflight = request;
	}
	return inflight;
}

/** The session the installed app last saw, for opening before the server answers; see verifyStartupSession. */
export function peekStartupSessionInfo(): SessionInfo | null {
	// Once the server has answered, the guard goes back to asking it.
	if (startupSessionSettled) return null;
	const info = peekStartupJson<SessionInfo>(SESSION_CACHE_KEY);
	return info?.status === 200 && info.user?.id ? info : null;
}

let startupSessionCheck: Promise<void> | null = null;
let startupSessionSettled = false;

/**
 * Confirms with the server, once per page load, a session the app opened from the device's copy. Signed
 * out goes to the sign-in page (dropping the copy), another account reloads, and no answer (offline)
 * leaves the copy on screen.
 */
export function verifyStartupSession(kept: SessionInfo, onSignedOut: () => void): void {
	if (startupSessionCheck) return;
	startupSessionCheck = fetchSessionInfo({ fresh: true }).then((fresh) => {
		if (!fresh) {
			// Offline: the next navigation asks again.
			startupSessionCheck = null;
			return;
		}
		startupSessionSettled = true;
		if (fresh.status === 401) {
			clearClientSession();
			onSignedOut();
			return;
		}
		if (fresh.status === 200 && fresh.user?.id !== kept.user?.id) {
			clearStartupCache();
			window.location.reload();
		}
	});
}

export function fetchCurrentUser(): Promise<CurrentUser | null> {
	if (cachedUser) return Promise.resolve(cachedUser);
	const session = fetchSessionInfo();
	if (!userRequest || userRequest.session !== session) {
		userRequest = { session, user: session.then((info) => info?.user ?? null) };
	}
	return userRequest.user;
}

export function useCurrentUser(): CurrentUser | null {
	const [user, setUser] = useState<CurrentUser | null>(() => cachedUser ?? peekStartupSessionInfo()?.user ?? null);
	const [reloadKey, setReloadKey] = useState(0);

	useEffect(() => {
		let active = true;
		const requestGeneration = generation;
		void fetchCurrentUser().then((next) => {
			if (active && requestGeneration === generation) setUser(next);
		});
		return () => {
			active = false;
		};
	}, [reloadKey]);

	// Login and logout swap the cached account without a reload, so refetch when the session changes.
	useEffect(() => {
		function onSessionChanged() {
			clearCurrentUserCache();
			setUser(null);
			setReloadKey((key) => key + 1);
		}
		window.addEventListener(AUTH_SESSION_CHANGED_EVENT, onSessionChanged);
		return () => window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, onSessionChanged);
	}, []);

	return user;
}
