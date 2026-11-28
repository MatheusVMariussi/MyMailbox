import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { connectedAccounts, connectedMessageRefs, jmapChangeFloor, jmapChanges, messages } from "@/db/schema";
import { loadMessageLabelIds } from "@/lib/labels/service";
import type { ConnectedAccount } from "./accounts";
import type { GmailClient } from "./gmail-api";
import { desiredRemoteLabels, isEmptyChange, labelSnapshot, parseLabelSnapshot, remoteLabelChange, type LocalMailStatus } from "./gmail-labels-utils";

/** Change-log rows read per run; each run also bulk-loads their messages and labels. */
const ROW_BATCH = 500;
/** Local permanent deletes pushed per run (one Gmail call each). */
const DELETE_BATCH = 100;
const ID_CHUNK = 90;
const LOCAL_STATUSES: readonly string[] = ["received", "archived", "trash", "spam", "sent"];

export type WritebackContext = {
	db: AppDatabase;
	client: GmailClient;
	account: ConnectedAccount;
	now: Date;
	labelMap: Map<string, string>;
};

type RefRow = typeof connectedMessageRefs.$inferSelect;
type LocalState = { status: string; read: boolean; starred: boolean; labelIds: string[] };

export async function currentChangeSeq(db: AppDatabase, mailboxId: string): Promise<number> {
	const [row] = await db.select({ seq: sql<number | null>`max(${jmapChanges.seq})` }).from(jmapChanges).where(eq(jmapChanges.mailboxId, mailboxId));
	return row?.seq ?? 0;
}

async function changeFloor(db: AppDatabase): Promise<number> {
	const [row] = await db.select({ seq: jmapChangeFloor.seq }).from(jmapChangeFloor).where(eq(jmapChangeFloor.id, 1)).limit(1);
	return row?.seq ?? 0;
}

async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
	const rows: T[] = [];
	for (let index = 0; index < ids.length; index += ID_CHUNK) rows.push(...await load(ids.slice(index, index + ID_CHUNK)));
	return rows;
}

/**
 * Local changes out: state-based, not event-based. Mail changes here through many paths (list actions,
 * the reader, swipes, undo, JMAP, bulk, retention), and every one of them lands in the JMAP change log.
 * The messages of this mailbox changed since the cursor are compared with the Gmail state last seen or
 * written (`remoteLabels`), and only the difference is sent. Changes that came from Gmail already updated
 * that snapshot, so they produce no difference: nothing echoes back. A local permanent delete trashes the
 * message in Gmail (the app cannot delete there) and leaves a tombstone.
 *
 * Work is bounded per run (ROW_BATCH change rows, DELETE_BATCH deletes); returns true when more is left,
 * so the caller asks for another run.
 */
export async function runConnectedWriteback(context: WritebackContext): Promise<boolean> {
	const { db, account } = context;
	const deletesLeft = await pushLocalDeletes(context);

	// Rows older than the change log keeps (30 days) were settled by Gmail's history long ago.
	const cursor = Math.max(account.writebackCursor, await changeFloor(db));
	const rows = await db
		.select({ seq: jmapChanges.seq, objectId: jmapChanges.objectId })
		.from(jmapChanges)
		.where(and(eq(jmapChanges.mailboxId, account.mailboxId), eq(jmapChanges.objectType, "email"), gt(jmapChanges.seq, cursor)))
		.orderBy(asc(jmapChanges.seq))
		.limit(ROW_BATCH);
	if (rows.length === 0) {
		if (cursor !== account.writebackCursor) await saveCursor(db, account, cursor);
		return deletesLeft;
	}

	const messageIds = [...new Set(rows.map((row) => row.objectId))];
	const refs = await inChunks(messageIds, (chunk) => db.select().from(connectedMessageRefs).where(and(
		eq(connectedMessageRefs.accountId, account.id),
		eq(connectedMessageRefs.state, "imported"),
		inArray(connectedMessageRefs.messageId, chunk),
	)));
	const linkedIds = refs.map((ref) => ref.messageId!).filter(Boolean);
	const locals = await inChunks(linkedIds, (chunk) => db.select({ id: messages.id, status: messages.status, read: messages.read, starred: messages.starred }).from(messages).where(inArray(messages.id, chunk)));
	const labelsByMessage = await loadMessageLabelIds(db, linkedIds);
	const localById = new Map(locals.map((row) => [row.id, { status: row.status, read: row.read, starred: row.starred, labelIds: labelsByMessage.get(row.id) ?? [] }]));
	for (const ref of refs) {
		const local = localById.get(ref.messageId!);
		if (local) await pushMessageState(context, ref, local);
	}
	await saveCursor(db, account, rows[rows.length - 1].seq);
	return rows.length === ROW_BATCH || deletesLeft;
}

async function saveCursor(db: AppDatabase, account: ConnectedAccount, cursor: number): Promise<void> {
	await db.update(connectedAccounts).set({ writebackCursor: cursor }).where(eq(connectedAccounts.id, account.id));
	account.writebackCursor = cursor;
}

/** A message deleted for good here (its ref lost the message, SET NULL) goes to Gmail's Trash. */
async function pushLocalDeletes(context: WritebackContext): Promise<boolean> {
	const { db, client, account, now } = context;
	const orphaned = await db
		.select()
		.from(connectedMessageRefs)
		.where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "imported"), isNull(connectedMessageRefs.messageId)))
		.limit(DELETE_BATCH + 1);
	for (const ref of orphaned.slice(0, DELETE_BATCH)) {
		const trashed = await client.trashMessage(ref.remoteId);
		if (!trashed) {
			// Already gone in Gmail too.
			await db.delete(connectedMessageRefs).where(eq(connectedMessageRefs.id, ref.id));
			continue;
		}
		await db.update(connectedMessageRefs).set({ state: "tombstone", remoteLabels: labelSnapshot(trashed.labelIds), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
	}
	return orphaned.length > DELETE_BATCH;
}

async function loadLocalState(db: AppDatabase, messageId: string): Promise<LocalState | null> {
	const [row] = await db.select({ status: messages.status, read: messages.read, starred: messages.starred }).from(messages).where(eq(messages.id, messageId)).limit(1);
	if (!row) return null;
	return { ...row, labelIds: (await loadMessageLabelIds(db, [messageId])).get(messageId) ?? [] };
}

/**
 * Sends Gmail the difference between this message's local state and its last known Gmail state. The
 * snapshot becomes what this side set, not what Gmail reports back: Gmail's answer may already carry a
 * change made there meanwhile, which must still differ from the snapshot so the incremental read applies
 * it here. Returns Gmail's reported labels (both changes merged), or null when nothing was sent.
 */
export async function pushMessageState(context: WritebackContext, ref: RefRow, preloaded?: LocalState): Promise<string[] | null> {
	const { db, client, labelMap, now } = context;
	if (!ref.messageId) return null;
	const local = preloaded ?? await loadLocalState(db, ref.messageId);
	if (!local || !LOCAL_STATUSES.includes(local.status)) return null;

	const remoteByLocal = new Map([...labelMap].map(([remote, localLabel]) => [localLabel, remote]));
	const current = parseLabelSnapshot(ref.remoteLabels);
	const desired = desiredRemoteLabels({
		current,
		state: { status: local.status as LocalMailStatus, read: local.read, starred: local.starred },
		remoteUserLabels: local.labelIds.map((labelId) => remoteByLocal.get(labelId)).filter((label): label is string => !!label),
		mappedRemoteLabels: new Set(labelMap.keys()),
	});
	const change = remoteLabelChange(current, desired);
	if (isEmptyChange(change)) return null;

	let labelsNow: string[] = current;
	let rest = change;
	if (change.trash || change.untrash) {
		const moved = change.trash ? await client.trashMessage(ref.remoteId) : await client.untrashMessage(ref.remoteId);
		// Gone in Gmail: the history reports the deletion on the next run.
		if (!moved) return null;
		// Trash and untrash move other labels too (INBOX); only what is still missing goes through modify.
		labelsNow = moved.labelIds;
		rest = remoteLabelChange(labelsNow, desired);
	}
	if (rest.add.length || rest.remove.length) {
		const modified = await client.modifyMessage(ref.remoteId, rest.add, rest.remove);
		if (!modified) return null;
		labelsNow = modified.labelIds;
	}
	await db.update(connectedMessageRefs).set({ remoteLabels: labelSnapshot(desired), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
	return labelsNow;
}
