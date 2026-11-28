import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { connectedAccounts } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";

/**
 * Asks for one sync run of a connected account (import, provider changes in, local changes out). It rides
 * the outbound queue, like webhook retries, rather than a third queue binding. It carries none of the
 * `rawR2Key`/`from`/`to` keys the inbound check looks for, so it is never mistaken for received mail.
 */
export type ConnectedSyncMessage = { kind: "connected.sync"; accountId: string };

export function isConnectedSyncMessage(value: unknown): value is ConnectedSyncMessage {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return record.kind === "connected.sync" && typeof record.accountId === "string";
}

export async function enqueueConnectedSync(env: CloudflareEnv, accountId: string, delaySeconds = 0): Promise<void> {
	const message: ConnectedSyncMessage = { kind: "connected.sync", accountId };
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
		await Promise.all(accounts.map((account) => enqueueConnectedSync(env, account.id)));
	} catch (error) {
		// Before migration 0003 there is nothing connected to sync.
		if (!isMissingTableError(error)) console.error("Requesting a connected sync failed", error);
	}
}

/**
 * The cheap trigger the mail-changing routes call: a sync run of each of the user's connected accounts,
 * a few seconds out so a burst of clicks lands in one run (the lease turns the others away). Shared
 * connected mailboxes changed by someone else wait for the five-minute cron.
 */
export async function requestConnectedSyncForUser(env: CloudflareEnv, userId: string, delaySeconds = 3): Promise<void> {
	try {
		const accounts = await getDb(env)
			.select({ id: connectedAccounts.id })
			.from(connectedAccounts)
			.where(and(eq(connectedAccounts.userId, userId), inArray(connectedAccounts.status, ["importing", "active"])));
		await Promise.all(accounts.map((account) => enqueueConnectedSync(env, account.id, delaySeconds)));
	} catch (error) {
		if (!isMissingTableError(error)) console.error("Requesting a connected sync failed", error);
	}
}
