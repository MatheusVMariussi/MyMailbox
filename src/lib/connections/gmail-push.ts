import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { connectedAccounts } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";
import { verifyGoogleIdToken, type GoogleKeySource } from "@/lib/security/google-jwt";
import { createAccountGmailClient } from "./accounts";
import type { GmailClient } from "./gmail-api";
import { gmailPushConfig, isNewerHistory, parseGmailNotification } from "./gmail-push-utils";
import { enqueueConnectedSync } from "./sync-queue";

/** A Pub/Sub push body is a few hundred bytes; anything far larger is not one. */
const MAX_PUSH_BYTES = 64 * 1024;
const SYNCING = ["importing", "active"] as const;

function bearerToken(header: string | null): string | null {
	const match = header?.match(/^Bearer\s+(\S+)$/i);
	return match ? match[1] : null;
}

/**
 * POST /api/connections/gmail/push. Pub/Sub delivers Gmail's "this mailbox changed" here, signed with an
 * OIDC token for the configured service account and audience. A valid push for a connected address asks
 * for a sync run; any authenticated push is acknowledged (204) so Pub/Sub does not redeliver it.
 */
export async function handleGmailPush(env: CloudflareEnv, request: Request, options: { keySource?: GoogleKeySource; now?: number } = {}): Promise<Response> {
	const config = gmailPushConfig(env);
	if (!config) return new Response(null, { status: 404 });
	const token = bearerToken(request.headers.get("Authorization"));
	if (!token) return new Response(null, { status: 401 });

	let verdict: Awaited<ReturnType<typeof verifyGoogleIdToken>>;
	try {
		verdict = await verifyGoogleIdToken(token, { audience: config.audience, email: config.serviceAccount }, options);
	} catch (error) {
		// Google's keys could not be read: a 503 makes Pub/Sub deliver again later.
		console.error("Gmail push: Google signing keys unavailable", error);
		return new Response(null, { status: 503 });
	}
	if (!verdict.ok) {
		// The detail names an audience or service account (never the token): a subscription set up with the
		// wrong one shows here instead of failing silently while Pub/Sub keeps retrying.
		console.warn(`Gmail push refused: ${verdict.reason}${verdict.detail ? ` (${verdict.detail})` : ""}`);
		return new Response(null, { status: 401 });
	}

	if (Number(request.headers.get("content-length") ?? 0) > MAX_PUSH_BYTES) {
		console.warn("Gmail push body too large");
		return new Response(null, { status: 204 });
	}
	const text = await request.text();
	let body: unknown = null;
	try {
		body = text.length <= MAX_PUSH_BYTES ? JSON.parse(text) : null;
	} catch {
		body = null;
	}
	const notification = parseGmailNotification(body);
	if (!notification) {
		console.warn("Gmail push without a readable notification");
		return new Response(null, { status: 204 });
	}

	try {
		const accounts = await getDb(env)
			.select({ id: connectedAccounts.id, historyId: connectedAccounts.historyId })
			.from(connectedAccounts)
			.where(and(eq(connectedAccounts.provider, "gmail"), eq(connectedAccounts.email, notification.emailAddress), inArray(connectedAccounts.status, [...SYNCING])));
		await Promise.all(accounts.filter((account) => isNewerHistory(notification.historyId, account.historyId)).map((account) => enqueueConnectedSync(env, account.id, { waitForRunningSync: true })));
	} catch (error) {
		// Before migration 0003 nothing is connected; anything else (the queue) is worth a redelivery.
		if (!isMissingTableError(error)) throw error;
	}
	return new Response(null, { status: 204 });
}

/** Starts or renews push notifications for one mailbox. Never fails the caller: the cron still syncs without them. */
export async function startGmailWatch(env: CloudflareEnv, client: GmailClient, accountId: string): Promise<boolean> {
	const config = gmailPushConfig(env);
	if (!config) return false;
	try {
		await client.watch(config.topic);
		return true;
	} catch (error) {
		console.warn("Gmail watch could not start", { accountId, error });
		return false;
	}
}

/** Renews the watch of every syncing Gmail account; runs hourly from the five-minute cron. Returns how many succeeded. */
export async function renewGmailWatches(env: CloudflareEnv): Promise<number> {
	if (!gmailPushConfig(env)) return 0;
	const db = getDb(env);
	let accounts: (typeof connectedAccounts.$inferSelect)[];
	try {
		accounts = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.provider, "gmail"), inArray(connectedAccounts.status, [...SYNCING])));
	} catch (error) {
		if (isMissingTableError(error)) return 0;
		throw error;
	}
	let renewed = 0;
	for (const account of accounts) {
		if (await startGmailWatch(env, createAccountGmailClient(env, db, account), account.id)) renewed += 1;
	}
	return renewed;
}
