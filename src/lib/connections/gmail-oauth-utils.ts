import { bytesToBase64Url } from "@/lib/security/base64url";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
/**
 * `gmail.modify` reads, labels, trashes and sends, but cannot delete permanently: the app can never
 * destroy Gmail mail, and "Delete forever" here leaves the message in Gmail's Trash.
 */
export const GMAIL_SCOPES = ["openid", "email", GMAIL_MODIFY_SCOPE] as const;

export const GMAIL_CALLBACK_PATH = "/api/connections/gmail/callback";
export const CONNECTED_ACCOUNTS_PATH = "/settings/connected-accounts";

export function randomUrlToken(bytes = 32): string {
	return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return bytesToBase64Url(new Uint8Array(digest));
}

export type AuthorizationUrlInput = {
	clientId: string;
	redirectUri: string;
	state: string;
	codeChallenge: string;
	loginHint?: string;
};

/**
 * `access_type=offline` + `prompt=consent` make Google return a refresh token on every connection,
 * reconnections included (it otherwise only sends one the first time).
 */
export function buildAuthorizationUrl({ clientId, redirectUri, state, codeChallenge, loginHint }: AuthorizationUrlInput): string {
	const url = new URL(GOOGLE_AUTH_URL);
	url.searchParams.set("client_id", clientId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", GMAIL_SCOPES.join(" "));
	url.searchParams.set("access_type", "offline");
	url.searchParams.set("prompt", "consent");
	url.searchParams.set("include_granted_scopes", "true");
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", codeChallenge);
	url.searchParams.set("code_challenge_method", "S256");
	if (loginHint) url.searchParams.set("login_hint", loginHint);
	return url.toString();
}

/** Google lets the user untick scopes on the consent screen; without gmail.modify there is nothing to sync. */
export function hasGmailAccess(grantedScopes: string | undefined | null): boolean {
	return (grantedScopes ?? "").split(/\s+/).includes(GMAIL_MODIFY_SCOPE);
}

/** The callback URL Google redirects to, on the installation's public origin. */
export function gmailRedirectUri(origin: string): string {
	return new URL(GMAIL_CALLBACK_PATH, origin).toString();
}

export type ConnectionErrorCode =
	| "denied"
	| "invalid_state"
	| "missing_scope"
	| "no_refresh_token"
	| "exchange_failed"
	| "conflict"
	| "taken"
	| "failed";

/** Where the callback sends the browser back, with the outcome in the query string. */
export function connectionResultPath(result: { connected: string } | { error: ConnectionErrorCode }): string {
	const params = new URLSearchParams("connected" in result ? { connected: result.connected } : { error: result.error });
	return `${CONNECTED_ACCOUNTS_PATH}?${params.toString()}`;
}
