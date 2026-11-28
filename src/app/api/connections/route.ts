import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireSessionUser } from "@/lib/api/auth";
import { getEnv } from "@/lib/cloudflare";
import { listConnectedAccounts } from "@/lib/connections/accounts";
import { isGmailConnectionConfigured } from "@/lib/connections/gmail-oauth";
import { isMissingTableError } from "@/lib/database-errors";

const NO_STORE = { "Cache-Control": "no-store" };

/** The user's connected accounts, and whether this installation can connect Gmail at all. */
export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const configured = isGmailConnectionConfigured(env);
	try {
		const accounts = await listConnectedAccounts(getDb(env), auth.user.id);
		return NextResponse.json({ configured, migrated: true, accounts }, { headers: NO_STORE });
	} catch (error) {
		// Deployed before the admin applied migration 0003: the page explains instead of failing.
		if (isMissingTableError(error)) return NextResponse.json({ configured, migrated: false, accounts: [] }, { headers: NO_STORE });
		throw error;
	}
}
