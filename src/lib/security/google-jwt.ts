import { base64UrlToBytes } from "./base64url";

/**
 * Verifies the OIDC token Google attaches to an authenticated Pub/Sub push (RS256, signed by one of the
 * keys at GOOGLE_CERTS_URL). Framework-free and without dependencies, like the TOTP helper.
 */
export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
/** Allowed clock difference between Google and the Worker. */
const CLOCK_SKEW_SECONDS = 60;
/** An unknown `kid` refetches the keys (Google rotates them), but at most this often, so forged ids cannot. */
const KEY_REFETCH_MIN_MS = 60_000;
/** After a failed fetch of Google's keys, the next attempt waits this long. */
const REFRESH_RETRY_MS = 30_000;
const JWT_PART = /^[A-Za-z0-9_-]+$/;
const DEFAULT_KEYS_MAX_AGE_MS = 60 * 60_000;
const MAX_KEYS_MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_TOKEN_LENGTH = 8192;

export type GoogleIdTokenClaims = {
	iss: string;
	aud: string;
	sub: string;
	email: string;
	email_verified: boolean;
	iat: number;
	exp: number;
};

/** `detail` (never the token) says what a misconfigured subscription sent, for the log. */
export type GoogleTokenVerdict = { ok: true; claims: GoogleIdTokenClaims } | { ok: false; reason: string; detail?: string };

/** Resolves a signing key by `kid`; null when Google does not (or no longer does) publish it. */
export type GoogleKeySource = (kid: string) => Promise<CryptoKey | null>;

type GoogleJwk = JsonWebKey & { kid?: string };

function maxAgeMs(cacheControl: string | null): number {
	const seconds = Number(cacheControl?.match(/max-age=(\d+)/)?.[1]);
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_KEYS_MAX_AGE_MS) : DEFAULT_KEYS_MAX_AGE_MS;
}

/**
 * Google's signing keys, cached for as long as Google's Cache-Control allows. Concurrent requests share
 * one fetch; a failed fetch is not retried for REFRESH_RETRY_MS, and meanwhile the last keys stay in use
 * (a request cannot make the Worker fetch on every call, even while Google's endpoint is down).
 */
export function createGoogleKeySource(fetchImpl: typeof fetch = (input, init) => fetch(input, init), clock: () => number = Date.now): GoogleKeySource {
	let keys = new Map<string, CryptoKey>();
	let expiresAt = 0;
	let fetchedAt = Number.NEGATIVE_INFINITY;
	let retryAt = 0;
	let inflight: Promise<void> | null = null;

	async function load(): Promise<void> {
		const response = await fetchImpl(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(5_000) });
		if (!response.ok) throw new Error(`Google signing keys unavailable (${response.status})`);
		const body = (await response.json()) as { keys?: GoogleJwk[] };
		const next = new Map<string, CryptoKey>();
		for (const jwk of body.keys ?? []) {
			if (!jwk.kid || jwk.kty !== "RSA" || !jwk.n || !jwk.e) continue;
			try {
				next.set(jwk.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
			} catch (error) {
				// One key Google adds in a shape this does not read must not take down the others.
				console.warn("Google signing key skipped", { kid: jwk.kid, error });
			}
		}
		keys = next;
		expiresAt = clock() + maxAgeMs(response.headers.get("cache-control"));
	}

	function refresh(): Promise<void> {
		if (!inflight) {
			fetchedAt = clock();
			inflight = load()
				.catch((error: unknown) => {
					retryAt = clock() + REFRESH_RETRY_MS;
					throw error;
				})
				.finally(() => {
					inflight = null;
				});
		}
		return inflight;
	}

	return async (kid) => {
		const now = clock();
		const due = now >= expiresAt || (!keys.has(kid) && now - fetchedAt >= KEY_REFETCH_MIN_MS);
		if (due && now >= retryAt) {
			try {
				await refresh();
			} catch (error) {
				if (keys.size === 0) throw error;
				console.warn("Google signing keys could not be refreshed; using the cached ones", error);
			}
		} else if (keys.size === 0 && now < retryAt) {
			throw new Error("Google signing keys unavailable (retrying shortly)");
		}
		return keys.get(kid) ?? null;
	};
}

let defaultKeySource: GoogleKeySource | null = null;

function decodeJsonPart(part: string): Record<string, unknown> | null {
	const bytes = base64UrlToBytes(part);
	if (!bytes) return null;
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function checkClaims(payload: Record<string, unknown>, expected: { audience: string; email: string }, nowSeconds: number): GoogleTokenVerdict {
	const { iss, aud, sub, email, email_verified: emailVerified, iat, exp } = payload;
	if (typeof iss !== "string" || !GOOGLE_ISSUERS.has(iss)) return { ok: false, reason: "issuer" };
	if (aud !== expected.audience) return { ok: false, reason: "audience", detail: `expected ${expected.audience}, got ${String(aud)}` };
	if (typeof exp !== "number" || exp + CLOCK_SKEW_SECONDS <= nowSeconds) return { ok: false, reason: "expired" };
	if (typeof iat !== "number" || iat - CLOCK_SKEW_SECONDS > nowSeconds) return { ok: false, reason: "issued in the future" };
	if (typeof email !== "string" || email.toLowerCase() !== expected.email.toLowerCase() || emailVerified !== true) {
		return { ok: false, reason: "service account", detail: `expected ${expected.email}, got ${String(email)}${emailVerified === true ? "" : " (unverified)"}` };
	}
	return { ok: true, claims: { iss, aud, sub: typeof sub === "string" ? sub : "", email, email_verified: true, iat, exp } };
}

/**
 * Checks signature, issuer, audience, lifetime and the signing service account's email. Never throws for
 * a bad token; a failure to fetch Google's keys does throw, so the caller can answer with a retryable error.
 */
export async function verifyGoogleIdToken(
	token: string,
	expected: { audience: string; email: string },
	options: { keySource?: GoogleKeySource; now?: number } = {},
): Promise<GoogleTokenVerdict> {
	if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "too long" };
	const parts = token.split(".");
	// Strict base64url: the shared decoder is lenient (standard alphabet, padding), which a JWT never needs.
	if (parts.length !== 3 || !parts.every((part) => JWT_PART.test(part))) return { ok: false, reason: "malformed" };
	const [encodedHeader, encodedPayload, encodedSignature] = parts;
	const header = decodeJsonPart(encodedHeader);
	const payload = decodeJsonPart(encodedPayload);
	const signature = base64UrlToBytes(encodedSignature);
	if (!header || !payload || !signature) return { ok: false, reason: "malformed" };
	if (header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "algorithm" };

	const keySource = options.keySource ?? (defaultKeySource ??= createGoogleKeySource());
	const key = await keySource(header.kid);
	if (!key) return { ok: false, reason: "unknown key" };
	const signed = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
	if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) return { ok: false, reason: "signature" };

	return checkClaims(payload, expected, Math.floor((options.now ?? Date.now()) / 1000));
}
