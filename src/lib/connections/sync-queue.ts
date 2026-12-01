import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { connectedAccounts } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";

/**
 * Asks for one sync run of a connected account (import, provider changes in, local changes out). It rides
 * the outbound queue, like webhook retries, rather than a third queue binding. It carries none of the
 * `rawR2Key`/`from`/`to` keys the inbound check looks for, so it is never mistaken for received mail.
 */
export type ConnectedSyncMessage = {
	kind: "connected.sync";
	accountId: string;
	/**
	 * Set when something is waiting on this run (a Gmail push, a change made here, the sync button): if a
	 * run is already in progress, it may have read Gmail and the local changes before this, so the request
	 * comes back once that run is done (handleConnectedSyncMessage in sync.ts). Milliseconds.
	 */
	requestedAt?: number;
	/** How many times the request already came back to find a run in progress. */
	deferrals?: number;
};

export function isConnectedSyncMessage(value: unknown): value is ConnectedSyncMessage {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return record.kind === "connected.sync" && typeof record.accountId === "string";
}

export async function enqueueConnectedSync(
	env: CloudflareEnv,
	accountId: string,
	options: { delaySeconds?: number; waitForRunningSync?: boolean } = {},
): Promise<void> {
	const message: ConnectedSyncMessage = { kind: "connected.sync", accountId, ...(options.waitForRunningSync ? { requestedAt: Date.now() } : {}) };
	await sendConnectedSync(env, message, options.delaySeconds ?? 0);
}

export async function sendConnectedSync(env: CloudflareEnv, message: ConnectedSyncMessage, delaySeconds = 0): Promise<void> {
	await env.OUTBOUND_QUEUE.send(message, delaySeconds > 0 ? { delaySeconds } : undefined);
}

/**
 * Called after anything changes mail in these mailboxes: the connected ones get a sync run soon, so the
 * change reaches the provider in seconds (the five-minute cron catches whatever skipped this). It never
 * fails the caller: the change is already stored, and the next run picks it up.
 */
export async function requestConnectedSync(env: CloudflareEnv, mailboxIds: (string | null | undefined)[]): Promise<void> {
	const ids = [...new Set(mailboxIds.filter((id): id is string => !!id))];
	if (ids.length === 0) return;
	try {
		const accounts = await getDb(env)
			.select({ id: connectedAccounts.id })
			.from(connectedAccounts)
			.where(and(inArray(connectedAccounts.mailboxId, ids), inArray(connectedAccounts.status, ["importing", "active"])));
		await Promise.all(accounts.map((account) => enqueueConnectedSync(env, account.id, { waitForRunningSync: true })));
	} catch (error) {
		// Before migration 0003 there is nothing connected to sync.
		if (!isMissingTableError(error)) console.error("Requesting a connected sync failed", error);
	}
}

/**
 * The cheap trigger the mail-changing routes call: a sync run of each of the user's connected accounts,
 * a few seconds out so a burst of clicks lands in one run (a run that started after a click covers it,
 * so the others are dropped; see handleConnectedSyncMessage). Shared
 * connected mailboxes changed by someone else wait for the five-minute cron.
 */
export async function requestConnectedSyncForUser(env: CloudflareEnv, userId: string, delaySeconds = 3): Promise<void> {
	try {
		const accounts = await getDb(env)
			.select({ id: connectedAccounts.id })
			.from(connectedAccounts)
			.where(and(eq(connectedAccounts.userId, userId), inArray(connectedAccounts.status, ["importing", "active"])));
		await Promise.all(accounts.map((account) => enqueueConnectedSync(env, account.id, { delaySeconds, waitForRunningSync: true })));
	} catch (error) {
		if (!isMissingTableError(error)) console.error("Requesting a connected sync failed", error);
	}
}
