import { and, count, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import { connectedAccounts, connectedLabelMap, connectedMessageRefs, jmapChanges, labels, messages } from "@/db/schema";
import { insertInBatches } from "@/lib/db-params";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { addMessageLabels, createLabel, deleteLabel, LabelError, loadMessageLabelIds, removeMessageLabels, updateLabel } from "@/lib/labels/service";
import { DecryptionError, EncryptionKeyError } from "@/lib/security/encryption";
import { createAccountGmailClient, markAccountProblem, type ConnectedAccount } from "./accounts";
import { GmailApiError, GmailHistoryExpiredError, type GmailClient, type GmailLabel } from "./gmail-api";
import { gmailLabelColorFor, reconcileLabelColor, type GmailLabelColor } from "./gmail-label-colors";
import { isImportable, labelSnapshot, localLabelColor, localStateFromLabels, parseLabelSnapshot, sameLabels, type MailDirection } from "./gmail-labels-utils";
import { ConnectionsNotConfiguredError, ReauthRequiredError } from "./gmail-oauth";
import { importConnectedMessage } from "./import";
import { LARGE_RETRY_BYTES, MAX_IMPORT_ATTEMPTS } from "./import-policy";
import { enqueueConnectedSync, sendConnectedSync, type ConnectedSyncMessage } from "./sync-queue";
import { currentChangeSeq, pushMessageState, runConnectedWriteback } from "./writeback";

/** A run holds the account this long; a crashed run's lease simply runs out. */
const LEASE_MS = 5 * 60_000;
/** Messages imported per run: each is a Gmail fetch, an R2 write and several D1 writes. */
export const IMPORT_BATCH = 25;
const LIST_PAGE_SIZE = 500;
const MAX_LIST_PAGES = 50;
const MAX_HISTORY_PAGES = 20;
/** Past this many changed messages in one run, a full reconcile is cheaper than one fetch each. */
const MAX_TOUCHED = 300;
const IMPORT_QUERY = "-in:drafts";
/** Known messages followed one by one in a full reconcile, per run. */
const MAX_RECONCILE_FOLLOWS = 200;

export type SyncOutcome = "skipped" | "synced" | "requeued" | "reauth" | "failed";

export type SyncContext = {
	env: CloudflareEnv;
	db: AppDatabase;
	client: GmailClient;
	account: ConnectedAccount;
	now: Date;
	/** Gmail user label id → local label id, for the labels that have a twin. */
	labelMap: Map<string, string>;
};

async function claimAccount(db: AppDatabase, accountId: string, now: Date): Promise<ConnectedAccount | null> {
	const [account] = await db
		.update(connectedAccounts)
		.set({ syncLeaseUntil: new Date(now.getTime() + LEASE_MS) })
		.where(and(
			eq(connectedAccounts.id, accountId),
			inArray(connectedAccounts.status, ["importing", "active"]),
			or(isNull(connectedAccounts.syncLeaseUntil), lt(connectedAccounts.syncLeaseUntil, now)),
		))
		.returning();
	return account ?? null;
}

/**
 * One sync run of a connected account: labels both ways, then the import (first) or the provider's
 * changes in, then local changes out. Runs are serialized by a lease, so a queue job and the cron may
 * both ask; the loser does nothing. Work left over (a long import) asks for another run at once.
 */
export async function runConnectedSync(
	env: CloudflareEnv,
	accountId: string,
	options: { client?: GmailClient; now?: Date } = {},
): Promise<SyncOutcome> {
	const db = getDb(env);
	const now = options.now ?? new Date();
	const account = await claimAccount(db, accountId, now);
	if (!account) return "skipped";
	let requeue = false;
	try {
		const client = options.client ?? createAccountGmailClient(env, db, account);
		const context: SyncContext = { env, db, client, account, now, labelMap: new Map() };
		await syncLabels(context);
		if (account.status === "importing") {
			requeue = await runImport(context);
		} else {
			// Local changes go out first, so the provider state read back afterwards already includes them.
			const writebackLeft = await runConnectedWriteback(context);
			requeue = (await runIncremental(context)) || writebackLeft;
		}
		await db.update(connectedAccounts).set({ lastSyncedAt: now, lastError: null, syncLeaseUntil: null }).where(eq(connectedAccounts.id, account.id));
	} catch (error) {
		await db.update(connectedAccounts).set({ syncLeaseUntil: null }).where(eq(connectedAccounts.id, account.id));
		if (error instanceof ReauthRequiredError) return "reauth";
		// The token cannot be read (key changed or missing): nothing a retry fixes.
		if (error instanceof DecryptionError || error instanceof EncryptionKeyError || error instanceof ConnectionsNotConfiguredError) {
			await markAccountProblem(db, account.id, "error", error);
			return "failed";
		}
		await db.update(connectedAccounts).set({ lastError: (error instanceof Error ? error.message : String(error)).slice(0, 300) }).where(eq(connectedAccounts.id, account.id));
		throw error;
	}
	if (requeue) await enqueueConnectedSync(env, account.id);
	return requeue ? "requeued" : "synced";
}

/** A request that meets a run in progress comes back this often, at most this many times (about a minute). */
const BUSY_RETRY_SECONDS = 10;
const MAX_BUSY_RETRIES = 6;

async function readSyncState(db: AppDatabase, accountId: string) {
	const [state] = await db
		.select({ status: connectedAccounts.status, syncLeaseUntil: connectedAccounts.syncLeaseUntil, lastSyncedAt: connectedAccounts.lastSyncedAt })
		.from(connectedAccounts)
		.where(eq(connectedAccounts.id, accountId))
		.limit(1);
	return state ?? null;
}

/**
 * The queue's entry point. A plain message (cron, a run continuing its own work) is one run. A request
 * something waits on (`requestedAt`: a Gmail push, a change made here) is dropped when a run that started
 * after it already succeeded, since that run read Gmail and the local changes after the request; and when
 * it finds a run in progress, which may have read them before, it comes back after BUSY_RETRY_SECONDS
 * instead of waiting for the five-minute cron.
 */
export async function handleConnectedSyncMessage(
	env: CloudflareEnv,
	message: ConnectedSyncMessage,
	options: { client?: GmailClient; now?: Date } = {},
): Promise<SyncOutcome> {
	if (message.requestedAt === undefined) return runConnectedSync(env, message.accountId, options);
	const db = getDb(env);
	const before = await readSyncState(db, message.accountId);
	if (before?.lastSyncedAt && before.lastSyncedAt.getTime() > message.requestedAt) return "skipped";
	const outcome = await runConnectedSync(env, message.accountId, options);
	if (outcome !== "skipped") return outcome;
	const now = options.now ?? new Date();
	const deferrals = message.deferrals ?? 0;
	const state = await readSyncState(db, message.accountId);
	const busy = state?.status === "active" && !!state.syncLeaseUntil && state.syncLeaseUntil.getTime() > now.getTime();
	if (busy && deferrals < MAX_BUSY_RETRIES) {
		await sendConnectedSync(env, { ...message, deferrals: deferrals + 1 }, BUSY_RETRY_SECONDS);
	}
	return outcome;
}

/** Every five minutes: one run per account that syncs. Before migration 0003 there is nothing to do. */
export async function enqueueDueConnectedSyncs(env: CloudflareEnv): Promise<number> {
	const accounts = await getDb(env)
		.select({ id: connectedAccounts.id })
		.from(connectedAccounts)
		.where(inArray(connectedAccounts.status, ["importing", "active"]));
	await Promise.all(accounts.map((account) => enqueueConnectedSync(env, account.id)));
	return accounts.length;
}

// --- Labels -----------------------------------------------------------------------------------------

/**
 * Mirrors Gmail user labels and the connected mailbox's labels, both ways. A label new on one side is
 * created on the other; a rename follows whichever side moved away from the last known name; a label
 * deleted on one side is deleted on the other (a local delete leaves the map row with a null label).
 */
async function syncLabels(context: SyncContext): Promise<void> {
	const { db, client, account, labelMap } = context;
	const remote = (await client.listLabels()).filter((label) => label.type === "user");
	const remoteById = new Map(remote.map((label) => [label.id, label]));
	const maps = await db.select().from(connectedLabelMap).where(eq(connectedLabelMap.accountId, account.id));
	const local = await db.select().from(labels).where(eq(labels.mailboxId, account.mailboxId));
	const localById = new Map(local.map((label) => [label.id, label]));
	const mappedLocal = new Set<string>();

	for (const map of maps) {
		const remoteLabel = remoteById.get(map.remoteLabelId);
		const localLabel = map.labelId ? localById.get(map.labelId) : undefined;
		if (!remoteLabel || !localLabel) {
			// Gone on one side: remove the other twin and the map.
			if (remoteLabel && !localLabel) await client.deleteLabel(remoteLabel.id);
			if (localLabel && !remoteLabel) await deleteLabel(db, localLabel.id);
			await db.delete(connectedLabelMap).where(eq(connectedLabelMap.id, map.id));
			remoteById.delete(map.remoteLabelId);
			if (localLabel) mappedLocal.add(localLabel.id);
			continue;
		}
		mappedLocal.add(localLabel.id);
		remoteById.delete(remoteLabel.id);
		labelMap.set(remoteLabel.id, localLabel.id);
		await syncLabelColor(context, localLabel, remoteLabel);
		if (remoteLabel.name !== map.remoteName) {
			await renameLocalLabel(db, localLabel, remoteLabel.name);
			await db.update(connectedLabelMap).set({ remoteName: remoteLabel.name }).where(eq(connectedLabelMap.id, map.id));
		} else if (localLabel.name !== map.remoteName) {
			try {
				const renamed = await client.renameLabel(remoteLabel.id, localLabel.name);
				await db.update(connectedLabelMap).set({ remoteName: renamed.name }).where(eq(connectedLabelMap.id, map.id));
			} catch (error) {
				// A clashing name stays local; Gmail keeps the old one, and the next run tries again.
				if (!(error instanceof GmailApiError) || error.retryable) throw error;
				console.warn(`Label "${localLabel.name}" could not be renamed in Gmail`, error.message);
			}
		}
	}

	// Remote labels without a twin: adopt a local label of the same name, or create one.
	for (const remoteLabel of remoteById.values()) {
		const sameName = local.find((label) => label.name === remoteLabel.name && !mappedLocal.has(label.id));
		const localId = sameName?.id ?? (await createLocalLabel(db, account, remoteLabel))?.id;
		if (!localId) continue;
		mappedLocal.add(localId);
		await db.insert(connectedLabelMap).values({ accountId: account.id, remoteLabelId: remoteLabel.id, labelId: localId, remoteName: remoteLabel.name }).onConflictDoNothing();
		labelMap.set(remoteLabel.id, localId);
	}

	// Local labels without a twin (created here since the last run): create them in Gmail.
	for (const localLabel of local) {
		if (mappedLocal.has(localLabel.id)) continue;
		const created = await createRemoteLabel(client, localLabel.name, remote, gmailLabelColorFor(localLabel.color));
		if (!created) continue;
		await db.insert(connectedLabelMap).values({ accountId: account.id, remoteLabelId: created.id, labelId: localLabel.id, remoteName: created.name }).onConflictDoNothing();
		labelMap.set(created.id, localLabel.id);
	}
}

/**
 * Creates a Gmail label for a local one. Gmail refuses names that clash with an existing label (a system
 * name, or one already mirrored under another case): the label then stays local-only rather than
 * stopping the sync.
 */
async function createRemoteLabel(client: GmailClient, name: string, remote: GmailLabel[], color: GmailLabelColor): Promise<GmailLabel | null> {
	try {
		return await client.createLabel(name, color);
	} catch (error) {
		if (!(error instanceof GmailApiError) || error.retryable) throw error;
		// A refused colour must not keep the label out of Gmail: try once more without it.
		try {
			return await client.createLabel(name);
		} catch (retryError) {
			if (!(retryError instanceof GmailApiError) || retryError.retryable) throw retryError;
			console.warn(`Label "${name}" could not be created in Gmail`, retryError.message);
			return remote.find((label) => label.name.toLowerCase() === name.toLowerCase()) ?? null;
		}
	}
}

/** Brings a mirrored label's colour into step, in the direction `reconcileLabelColor` decides. */
async function syncLabelColor(context: SyncContext, localLabel: typeof labels.$inferSelect, remoteLabel: GmailLabel): Promise<void> {
	const action = reconcileLabelColor(localLabel.color, remoteLabel.color);
	if (action.kind === "adopt") {
		try {
			await updateLabel(context.db, { id: localLabel.id, userId: localLabel.userId, mailboxId: localLabel.mailboxId, name: localLabel.name, color: localLabel.color, createdAt: localLabel.createdAt }, { color: action.color });
		} catch (error) {
			if (!(error instanceof LabelError)) throw error;
		}
		return;
	}
	if (action.kind !== "push") return;
	try {
		await context.client.setLabelColor(remoteLabel.id, action.color);
	} catch (error) {
		// Gmail keeps its colour; the label itself stays in sync, and the next run tries again.
		if (!(error instanceof GmailApiError) || error.retryable) throw error;
		console.warn(`Label "${localLabel.name}" colour could not be set in Gmail`, error.message);
	}
}

async function createLocalLabel(db: AppDatabase, account: ConnectedAccount, remote: GmailLabel) {
	try {
		return await createLabel(db, { userId: account.userId, mailboxId: account.mailboxId, name: remote.name, color: localLabelColor(remote.color) });
	} catch (error) {
		if (error instanceof LabelError) return null;
		throw error;
	}
}

async function renameLocalLabel(db: AppDatabase, label: typeof labels.$inferSelect, name: string): Promise<void> {
	try {
		await updateLabel(db, { id: label.id, userId: label.userId, mailboxId: label.mailboxId, name: label.name, color: label.color, createdAt: label.createdAt }, { name });
	} catch (error) {
		if (!(error instanceof LabelError)) throw error;
	}
}

// --- First import -----------------------------------------------------------------------------------

/**
 * The first import, in runs. The first run records Gmail's history position; each run then lists one
 * page of messages (no Spam, Trash or Drafts) as pending refs, keeping the page token on the account so a
 * mailbox of any size is listed in full, and imports up to IMPORT_BATCH of them. Changes made in Gmail
 * meanwhile are replayed from the recorded position once the account turns active.
 */
async function runImport(context: SyncContext): Promise<boolean> {
	const { db, client, account } = context;
	if (!account.historyId) {
		const profile = await client.getProfile();
		// Write-back starts here: what the import writes compares equal to Gmail and sends nothing, while
		// anything the user changes on imported mail meanwhile is still pushed once the import ends.
		const cursor = await currentChangeSeq(db, account.mailboxId);
		await db.update(connectedAccounts).set({ historyId: profile.historyId, writebackCursor: cursor, importPageToken: null }).where(eq(connectedAccounts.id, account.id));
		account.historyId = profile.historyId;
		account.writebackCursor = cursor;
		account.importPageToken = null;
	}
	const listing = account.importPageToken !== "";
	if (listing) {
		const next = await listPageIntoRefs(context, account.importPageToken ?? undefined);
		const [{ total }] = await db.select({ total: count() }).from(connectedMessageRefs).where(eq(connectedMessageRefs.accountId, account.id));
		await db.update(connectedAccounts).set({ importPageToken: next ?? "", importTotal: total }).where(eq(connectedAccounts.id, account.id));
		account.importPageToken = next ?? "";
	}
	const remaining = await importPending(context, { notify: false });
	const [{ done }] = await db.select({ done: count() }).from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), sql`${connectedMessageRefs.state} <> 'pending'`));
	if (remaining > 0 || account.importPageToken !== "") {
		await db.update(connectedAccounts).set({ importDone: done }).where(eq(connectedAccounts.id, account.id));
		return true;
	}
	await db.update(connectedAccounts).set({ status: "active", importDone: done }).where(eq(connectedAccounts.id, account.id));
	return true;
}

/** Lists one page of importable messages into pending refs; returns the next page token, if any. */
async function listPageIntoRefs(context: SyncContext, pageToken: string | undefined, listed?: Set<string>): Promise<string | undefined> {
	const { db, client, account } = context;
	const result = await client.listMessages({ query: IMPORT_QUERY, maxResults: LIST_PAGE_SIZE, pageToken });
	for (const message of result.messages) listed?.add(message.id);
	// Each row binds 7 parameters (defaults included), so a fixed chunk of 15 went past D1's 100.
	await insertInBatches(result.messages, (batch) => db.insert(connectedMessageRefs).values(batch.map((message) => ({
		accountId: account.id,
		remoteId: message.id,
		remoteThreadId: message.threadId,
		state: "pending" as const,
	}))).onConflictDoNothing());
	return result.nextPageToken;
}

/** Lists every importable message, up to MAX_LIST_PAGES; `complete` is false when the cap cut it short. */
async function listAllIntoRefs(context: SyncContext): Promise<{ listed: Set<string>; complete: boolean }> {
	const listed = new Set<string>();
	let pageToken: string | undefined;
	for (let page = 0; page < MAX_LIST_PAGES; page++) {
		pageToken = await listPageIntoRefs(context, pageToken, listed);
		if (!pageToken) return { listed, complete: true };
	}
	return { listed, complete: false };
}

/** Imports up to IMPORT_BATCH pending refs; returns how many are still pending afterwards. */
async function importPending(context: SyncContext, options: { notify: boolean }): Promise<number> {
	const { env, db, client, account, labelMap } = context;
	const pending = await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "pending"))).orderBy(connectedMessageRefs.attempts, connectedMessageRefs.id).limit(IMPORT_BATCH);
	for (const ref of pending) {
		if (ref.attempts >= MAX_IMPORT_ATTEMPTS) {
			await leaveOutOfImport(context, ref, "its last try brought the run down");
			continue;
		}
		if (ref.attempts > 0 && await tooLargeToRetry(client, ref.remoteId)) {
			await leaveOutOfImport(context, ref, `it failed before and is over ${LARGE_RETRY_BYTES / 1048576} MB`);
			continue;
		}
		// Counted before the download: a message that takes the Worker past its memory or CPU never reaches
		// the catch below, and would otherwise head every run, forever. Pending refs are read fewest
		// attempts first, so the rest of the mailbox goes ahead of a retry.
		const attempts = ref.attempts + 1;
		await db.update(connectedMessageRefs).set({ attempts, updatedAt: context.now }).where(eq(connectedMessageRefs.id, ref.id));
		let remote: Awaited<ReturnType<GmailClient["getRawMessage"]>>;
		try {
			remote = await client.getRawMessage(ref.remoteId);
		} catch (error) {
			// Gmail refusing the request (rate limit, outage, revoked access) says nothing about the message.
			if (isRequestFailure(error)) await db.update(connectedMessageRefs).set({ attempts: ref.attempts }).where(eq(connectedMessageRefs.id, ref.id));
			throw error;
		}
		if (!remote) {
			await db.delete(connectedMessageRefs).where(eq(connectedMessageRefs.id, ref.id));
			continue;
		}
		// Moved to Spam or Trash (or became a draft) since it was listed: followed only if it comes back.
		if (!isImportable(remote.labelIds)) {
			await db.update(connectedMessageRefs).set({ state: "tombstone", remoteLabels: labelSnapshot(remote.labelIds), updatedAt: context.now }).where(eq(connectedMessageRefs.id, ref.id));
			continue;
		}
		let outcome: Awaited<ReturnType<typeof importConnectedMessage>>;
		try {
			outcome = await importConnectedMessage(env, db, { accountEmail: account.email, mailboxId: account.mailboxId, userId: account.userId }, remote, { remoteLabelToLocal: labelMap, notify: options.notify });
		} catch (error) {
			// One message that keeps failing must not stall the rest: after a few tries it is skipped.
			console.error(`Connected message ${ref.remoteId} failed to import (attempt ${attempts})`, error);
			if (attempts >= MAX_IMPORT_ATTEMPTS) await db.update(connectedMessageRefs).set({ state: "tombstone", updatedAt: context.now }).where(eq(connectedMessageRefs.id, ref.id));
			continue;
		}
		// Already here (a reconnection keeping its copies, a restore): bring it to Gmail's current state.
		if (outcome.kind === "linked") await applyRemoteLabels(context, outcome.messageId, remote.labelIds);
		await db.update(connectedMessageRefs).set({
			state: outcome.kind === "unreadable" ? "tombstone" : "imported",
			messageId: outcome.kind === "unreadable" ? null : outcome.messageId,
			remoteThreadId: remote.threadId || ref.remoteThreadId,
			remoteLabels: labelSnapshot(remote.labelIds),
			updatedAt: context.now,
		}).where(eq(connectedMessageRefs.id, ref.id));
	}
	const [{ left }] = await db.select({ left: count() }).from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "pending")));
	return left;
}

/** Gives up on a message: it stays in Gmail, and the settings page counts it (`importSkipped`). */
async function leaveOutOfImport(context: SyncContext, ref: RefRow, reason: string): Promise<void> {
	console.warn(`Connected message ${ref.remoteId} left out of the import: ${reason}`);
	await context.db.update(connectedMessageRefs)
		.set({ state: "tombstone", attempts: MAX_IMPORT_ATTEMPTS, updatedAt: context.now })
		.where(eq(connectedMessageRefs.id, ref.id));
}

async function tooLargeToRetry(client: GmailClient, remoteId: string): Promise<boolean> {
	const meta = await client.getMessageMeta(remoteId);
	return (meta?.sizeEstimate ?? 0) > LARGE_RETRY_BYTES;
}

/** A request Gmail refused or that never reached it, as opposed to a message that cannot be imported. */
function isRequestFailure(error: unknown): boolean {
	return error instanceof GmailApiError || error instanceof ReauthRequiredError || error instanceof TypeError;
}

// --- Changes from Gmail -----------------------------------------------------------------------------

type RefRow = typeof connectedMessageRefs.$inferSelect;

/**
 * Reads Gmail's history since the stored position and brings each touched message to its current Gmail
 * state. A history position Gmail no longer has (about a week) falls back to a full reconcile.
 */
async function runIncremental(context: SyncContext): Promise<boolean> {
	const { db, client, account } = context;
	if (!account.historyId) return false;
	const touched = new Set<string>();
	const deleted = new Set<string>();
	let position = account.historyId;
	let complete = true;
	try {
		let pageToken: string | undefined;
		let latest = position;
		for (let page = 0; ; page++) {
			const result = await client.listHistory(account.historyId, pageToken);
			for (const record of result.history) {
				for (const item of record.messagesAdded ?? []) touched.add(item.message.id);
				for (const item of record.labelsAdded ?? []) touched.add(item.message.id);
				for (const item of record.labelsRemoved ?? []) touched.add(item.message.id);
				for (const item of record.messagesDeleted ?? []) {
					deleted.add(item.message.id);
					touched.delete(item.message.id);
				}
				latest = record.id;
			}
			pageToken = result.nextPageToken;
			if (!pageToken) {
				latest = result.historyId;
				break;
			}
			if (page + 1 >= MAX_HISTORY_PAGES) {
				complete = false;
				break;
			}
		}
		position = latest;
	} catch (error) {
		if (error instanceof GmailHistoryExpiredError) return runFullReconcile(context);
		throw error;
	}
	if (touched.size > MAX_TOUCHED) return runFullReconcile(context);

	for (const remoteId of deleted) await forgetRemoteMessage(context, remoteId);
	const refs = await loadRefs(db, account.id, [...touched]);
	for (const remoteId of touched) await followRemoteMessage(context, remoteId, refs.get(remoteId) ?? null);

	await db.update(connectedAccounts).set({ historyId: position }).where(eq(connectedAccounts.id, account.id));
	account.historyId = position;
	const remaining = await importPending(context, { notify: true });
	return remaining > 0 || !complete;
}

/**
 * Catch-up after a long pause: lists every importable message again, imports the new ones, follows the
 * known ones that left the list (moved to Spam or Trash, or deleted), and restarts history from now.
 */
async function runFullReconcile(context: SyncContext): Promise<boolean> {
	const { db, client, account } = context;
	const profile = await client.getProfile();
	const { listed, complete } = await listAllIntoRefs(context);
	// Only a complete list says which known messages left it; a capped one would read as mass deletion.
	if (complete) {
		const known = await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "imported")));
		const departed = known.filter((ref) => {
			if (listed.has(ref.remoteId)) return false;
			// Already followed into Spam or Trash: nothing new to learn one by one.
			const labels = parseLabelSnapshot(ref.remoteLabels);
			return !labels.includes("TRASH") && !labels.includes("SPAM");
		});
		for (const ref of departed.slice(0, MAX_RECONCILE_FOLLOWS)) await followRemoteMessage(context, ref.remoteId, ref);
	} else {
		console.warn(`Connected account ${account.id}: full reconcile listed only the first ${MAX_LIST_PAGES * LIST_PAGE_SIZE} messages`);
	}
	await db.update(connectedAccounts).set({ historyId: profile.historyId }).where(eq(connectedAccounts.id, account.id));
	account.historyId = profile.historyId;
	const remaining = await importPending(context, { notify: false });
	return remaining > 0;
}

async function hasLocalChangeSince(db: AppDatabase, mailboxId: string, messageId: string, cursor: number): Promise<boolean> {
	const [row] = await db
		.select({ seq: jmapChanges.seq })
		.from(jmapChanges)
		.where(and(eq(jmapChanges.mailboxId, mailboxId), eq(jmapChanges.objectId, messageId), gt(jmapChanges.seq, cursor)))
		.limit(1);
	return !!row;
}

async function loadRefs(db: AppDatabase, accountId: string, remoteIds: string[]): Promise<Map<string, RefRow>> {
	const result = new Map<string, RefRow>();
	for (let index = 0; index < remoteIds.length; index += 90) {
		const rows = await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, accountId), inArray(connectedMessageRefs.remoteId, remoteIds.slice(index, index + 90))));
		for (const row of rows) result.set(row.remoteId, row);
	}
	return result;
}

async function forgetRemoteMessage(context: SyncContext, remoteId: string): Promise<void> {
	const { env, db, account } = context;
	const [ref] = await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.remoteId, remoteId))).limit(1);
	if (!ref) return;
	if (ref.messageId) {
		const [message] = await db.select({ rawR2Key: messages.rawR2Key }).from(messages).where(eq(messages.id, ref.messageId)).limit(1);
		if (message) await deleteMessageWithObjects(env, db, ref.messageId, message.rawR2Key);
	}
	await db.delete(connectedMessageRefs).where(eq(connectedMessageRefs.id, ref.id));
}

/** Brings one message to its current Gmail state: import it, follow its labels, or forget it. */
async function followRemoteMessage(context: SyncContext, remoteId: string, ref: RefRow | null): Promise<void> {
	const { db, client, account, now } = context;
	const meta = await client.getMessageMeta(remoteId);
	if (!meta) {
		await forgetRemoteMessage(context, remoteId);
		return;
	}
	if (!ref) {
		if (isImportable(meta.labelIds)) {
			await db.insert(connectedMessageRefs).values({ accountId: account.id, remoteId, remoteThreadId: meta.threadId, state: "pending" }).onConflictDoNothing();
		}
		return;
	}
	if (ref.state === "tombstone") {
		// Deleted here or skipped: it comes back only once it left Gmail's Trash and Spam.
		if (isImportable(meta.labelIds)) {
			await db.update(connectedMessageRefs).set({ state: "pending", messageId: null, remoteLabels: labelSnapshot(meta.labelIds), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
		}
		return;
	}
	if (ref.state !== "imported" || !ref.messageId) return;
	// Unchanged since the last time this side saw or wrote it: nothing to apply.
	if (sameLabels(parseLabelSnapshot(ref.remoteLabels), meta.labelIds)) return;
	// Changed here since the last write-back too: send this side's change first, then take what Gmail
	// reports back, which then holds both changes.
	let remoteLabels: readonly string[] = meta.labelIds;
	if (await hasLocalChangeSince(db, account.mailboxId, ref.messageId, account.writebackCursor)) {
		const merged = await pushMessageState(context, ref);
		if (merged) remoteLabels = merged;
	}
	await applyRemoteLabels(context, ref.messageId, remoteLabels);
	await db.update(connectedMessageRefs).set({ remoteLabels: labelSnapshot(remoteLabels), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
}

/** Sets a local message's status, read, starred and mirrored labels from its Gmail labels. */
export async function applyRemoteLabels(context: Pick<SyncContext, "db" | "labelMap">, messageId: string, remoteLabels: readonly string[]): Promise<void> {
	const { db, labelMap } = context;
	const [message] = await db.select({ direction: messages.direction }).from(messages).where(eq(messages.id, messageId)).limit(1);
	if (!message) return;
	const state = localStateFromLabels(remoteLabels, message.direction as MailDirection);
	await db.update(messages).set({ status: state.status, read: state.read, starred: state.starred }).where(eq(messages.id, messageId));
	const mirrored = new Set(labelMap.values());
	const wanted = new Set(remoteLabels.map((label) => labelMap.get(label)).filter((label): label is string => !!label));
	const current = new Set((await loadMessageLabelIds(db, [messageId])).get(messageId) ?? []);
	const add = [...wanted].filter((labelId) => !current.has(labelId));
	// Only mirrored labels follow Gmail; a label the app has no twin for yet is left alone.
	const remove = [...current].filter((labelId) => mirrored.has(labelId) && !wanted.has(labelId));
	if (add.length) await addMessageLabels(db, add.map((labelId) => ({ messageId, labelId })));
	if (remove.length) await removeMessageLabels(db, remove.map((labelId) => ({ messageId, labelId })));
}

