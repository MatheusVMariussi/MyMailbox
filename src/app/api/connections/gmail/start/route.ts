import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import { getPublicOrigin } from "@/lib/auth/webauthn/config";
import { consumeStepUpGrant } from "@/lib/auth/webauthn/grants";
import { getEnv } from "@/lib/cloudflare";
import { ConnectionsNotConfiguredError, createGmailAuthorization, getGoogleOAuthConfig } from "@/lib/connections/gmail-oauth";
import { authError } from "@/lib/http/auth-error";
import { readJsonBody } from "@/lib/http/request";

const startSchema = z.object({ stepUpToken: z.string().min(1).max(512) });

/**
 * Starts connecting a Gmail account. It grants this app the user's mail, so it spends a fresh step-up grant
 * for exactly this action, then answers with Google's consent URL for the browser to open (a form POST
 * straight to Google would be blocked by the CSP's form-action).
 */
export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = startSchema.safeParse(await readJsonBody(request, 4 * 1024).catch(() => null));
	if (!parsed.success) return authError("verification_required", 400);

	let config;
	try {
		config = getGoogleOAuthConfig(env, getPublicOrigin(env, request));
	} catch (error) {
		if (error instanceof ConnectionsNotConfiguredError) return NextResponse.json({ error: error.message, code: "NOT_CONFIGURED" }, { status: 503 });
		throw error;
	}

	const sessionToken = getSessionTokenFromRequestHeaders(request);
	if (!sessionToken) return authError("verification_required", 400);
	if (!(await consumeStepUpGrant(env, { token: parsed.data.stepUpToken, userId: auth.user.id, sessionToken, action: "connection.gmail" }))) {
		return authError("verification_required", 401);
	}

	const url = await createGmailAuthorization(getDb(env), config, { userId: auth.user.id, sessionToken });
	return NextResponse.json({ url }, { headers: { "Cache-Control": "no-store" } });
}
