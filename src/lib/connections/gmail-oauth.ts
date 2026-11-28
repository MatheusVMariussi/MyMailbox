import { and, eq, gt, lt } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { oauthStates } from "@/db/schema";
import { hashSessionToken } from "@/lib/auth/session";
import { decodeEncryptionKey } from "@/lib/security/encryption";
import {
	buildAuthorizationUrl,
	GOOGLE_REVOKE_URL,
	GOOGLE_TOKEN_URL,
	gmailRedirectUri,
	pkceChallenge,
	randomUrlToken,
} from "./gmail-oauth-utils";

const STATE_TTL_MS = 10 * 60_000;
const TOKEN_TIMEOUT_MS = 15_000;

export type GoogleOAuthConfig = {
	clientId: string;
	clientSecret: string;
	redirectUri: string;
};

/** The installation has no Google OAuth client or token key yet: a setup step, not a failure. */
export class ConnectionsNotConfiguredError extends Error {
	constructor() {
		super("Connecting Gmail is not set up on this installation");
		this.name = "ConnectionsNotConfiguredError";
	}
}

/** Google refused the refresh token (revoked, expired, password changed): the user must connect again. */
export class ReauthRequiredError extends Error {
	constructor(message = "Google no longer accepts this connection") {
		super(message);
		this.name = "ReauthRequiredError";
	}
}

export function isGmailConnectionConfigured(env: CloudflareEnv): boolean {
	if (!env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) return false;
	try {
		decodeEncryptionKey(env.CONNECTED_ACCOUNTS_KEY);
		return true;
	} catch {
		return false;
	}
}

/** `origin` is the public origin (getPublicOrigin): the start and the callback must name the same redirect. */
export function getGoogleOAuthConfig(env: CloudflareEnv, origin: string): GoogleOAuthConfig {
	if (!isGmailConnectionConfigured(env)) throw new ConnectionsNotConfiguredError();
	return {
		clientId: env.GOOGLE_CLIENT_ID!.trim(),
		clientSecret: env.GOOGLE_CLIENT_SECRET!.trim(),
		redirectUri: gmailRedirectUri(origin),
	};
}

/**
 * Records a single-use `state` bound to this session, with its PKCE verifier, and returns Google's
 * consent URL. Expired states are swept on the way.
 */
export async function createGmailAuthorization(
	db: AppDatabase,
	config: GoogleOAuthConfig,
	input: { userId: string; sessionToken: string; loginHint?: string; now?: Date },
): Promise<string> {
	const now = input.now ?? new Date();
	const state = randomUrlToken();
	const verifier = randomUrlToken(48);
	await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));
	await db.insert(oauthStates).values({
		stateHash: await hashSessionToken(state),
		userId: input.userId,
		provider: "gmail",
		codeVerifier: verifier,
		sessionHash: await hashSessionToken(input.sessionToken),
		expiresAt: new Date(now.getTime() + STATE_TTL_MS),
		createdAt: now,
	});
	return buildAuthorizationUrl({
		clientId: config.clientId,
		redirectUri: config.redirectUri,
		state,
		codeChallenge: await pkceChallenge(verifier),
		loginHint: input.loginHint,
	});
}

/**
 * Claims a `state` once. It must be unexpired and started by this same session, so a link replayed in
 * another browser, or a second use, finds nothing.
 */
export async function consumeGmailAuthorization(
	db: AppDatabase,
	input: { state: string; sessionToken: string; now?: Date },
): Promise<{ userId: string; codeVerifier: string } | null> {
	const now = input.now ?? new Date();
	const [row] = await db
		.delete(oauthStates)
		.where(and(eq(oauthStates.stateHash, await hashSessionToken(input.state)), gt(oauthStates.expiresAt, now)))
		.returning({ userId: oauthStates.userId, codeVerifier: oauthStates.codeVerifier, sessionHash: oauthStates.sessionHash, provider: oauthStates.provider });
	if (!row || row.provider !== "gmail") return null;
	if (row.sessionHash !== await hashSessionToken(input.sessionToken)) return null;
	return { userId: row.userId, codeVerifier: row.codeVerifier };
}

export type GoogleTokens = {
	accessToken: string;
	expiresAt: Date;
	refreshToken: string | null;
	scope: string;
};

type TokenResponse = {
	access_token?: string;
	expires_in?: number;
	refresh_token?: string;
	scope?: string;
	error?: string;
	error_description?: string;
};

async function postTokenRequest(body: URLSearchParams): Promise<{ status: number; data: TokenResponse }> {
	const response = await fetch(GOOGLE_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
		body,
		signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
	});
	const data = (await response.json().catch(() => ({}))) as TokenResponse;
	return { status: response.status, data };
}

function toTokens(data: TokenResponse, now: Date): GoogleTokens {
	if (!data.access_token) throw new Error("Google returned no access token");
	return {
		accessToken: data.access_token,
		// A minute of margin so a token is never used in its last seconds.
		expiresAt: new Date(now.getTime() + Math.max(0, (data.expires_in ?? 3600) - 60) * 1000),
		refreshToken: data.refresh_token ?? null,
		scope: data.scope ?? "",
	};
}

export async function exchangeGmailCode(config: GoogleOAuthConfig, code: string, codeVerifier: string, now = new Date()): Promise<GoogleTokens> {
	const { status, data } = await postTokenRequest(new URLSearchParams({
		code,
		client_id: config.clientId,
		client_secret: config.clientSecret,
		redirect_uri: config.redirectUri,
		grant_type: "authorization_code",
		code_verifier: codeVerifier,
	}));
	if (status !== 200) throw new Error(`Google token exchange failed (${status}${data.error ? `: ${data.error}` : ""})`);
	return toTokens(data, now);
}

export async function refreshGmailAccessToken(config: Pick<GoogleOAuthConfig, "clientId" | "clientSecret">, refreshToken: string, now = new Date()): Promise<GoogleTokens> {
	const { status, data } = await postTokenRequest(new URLSearchParams({
		refresh_token: refreshToken,
		client_id: config.clientId,
		client_secret: config.clientSecret,
		grant_type: "refresh_token",
	}));
	// invalid_grant: revoked, expired or the password changed. Nothing retries that; the user reconnects.
	if (data.error === "invalid_grant") throw new ReauthRequiredError();
	if (status !== 200) throw new Error(`Google token refresh failed (${status}${data.error ? `: ${data.error}` : ""})`);
	return toTokens(data, now);
}

/** Best effort: a disconnection must not fail because Google is unreachable. */
export async function revokeGoogleToken(token: string): Promise<boolean> {
	try {
		const response = await fetch(GOOGLE_REVOKE_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ token }),
			signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
		});
		return response.ok;
	} catch {
		return false;
	}
}
