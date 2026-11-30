import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import { getPublicOrigin } from "@/lib/auth/webauthn/config";
import { getEnv } from "@/lib/cloudflare";
import { ConnectionTakenError, connectGmailAccount, MissingRefreshTokenError } from "@/lib/connections/accounts";
import { createGmailClient } from "@/lib/connections/gmail-api";
import { startGmailWatch } from "@/lib/connections/gmail-push";
import { consumeGmailAuthorization, exchangeGmailCode, getGoogleOAuthConfig } from "@/lib/connections/gmail-oauth";
import { connectionResultPath, hasGmailAccess, type ConnectionErrorCode } from "@/lib/connections/gmail-oauth-utils";
import { requestConnectedSync } from "@/lib/connections/sync-queue";
import { ExternalDomainConflictError } from "@/lib/domains/external";

/**
 * Google sends the browser back here. The `state` must be the one this session started (single use, ten
 * minutes); the code is then exchanged with PKCE and the account connected. Every outcome lands on the
 * Connected accounts page, with the address or an error code in the query string.
 */
export async function GET(request: Request) {
	const env = getEnv();
	const origin = getPublicOrigin(env, request);
	const back = (result: Parameters<typeof connectionResultPath>[0]) => NextResponse.redirect(new URL(connectionResultPath(result), origin), 303);
	const fail = (error: ConnectionErrorCode) => back({ error });

	const url = new URL(request.url);
	const state = url.searchParams.get("state");
	const code = url.searchParams.get("code");
	const sessionToken = getSessionTokenFromRequestHeaders(request);
	const user = await getCurrentUser(env, request);
	if (!user || !sessionToken) return NextResponse.redirect(new URL("/login", origin), 303);
	if (!state) return fail("invalid_state");

	const db = getDb(env);
	const authorization = await consumeGmailAuthorization(db, { state, sessionToken });
	if (!authorization || authorization.userId !== user.id) return fail("invalid_state");
	// The user cancelled on Google's screen, or Google refused.
	if (url.searchParams.get("error") || !code) return fail("denied");

	try {
		const config = getGoogleOAuthConfig(env, origin);
		const tokens = await exchangeGmailCode(config, code, authorization.codeVerifier);
		if (!hasGmailAccess(tokens.scope)) return fail("missing_scope");
		const result = await connectGmailAccount(env, { user: { id: user.id, name: user.name ?? null }, tokens });
		await startGmailWatch(env, createGmailClient(async () => tokens.accessToken), result.accountId);
		await requestConnectedSync(env, [result.mailboxId]);
		return back({ connected: result.email });
	} catch (error) {
		if (error instanceof ConnectionTakenError) return fail("taken");
		if (error instanceof ExternalDomainConflictError) return fail("conflict");
		if (error instanceof MissingRefreshTokenError) return fail("no_refresh_token");
		console.error("Gmail connection failed", error);
		return fail("exchange_failed");
	}
}
