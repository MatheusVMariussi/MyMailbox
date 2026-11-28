import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { connectedAccounts, connectedMessageRefs, jmapChangeFloor, jmapChanges, messages } from "@/db/schema";
import { loadMessageLabelIds } from "@/lib/labels/service";
import type { ConnectedAccount } from "./accounts";
import type { GmailClient } from "./gmail-api";
import { desiredRemoteLabels, isEmptyChange, labelSnapshot, parseLabelSnapshot, remoteLabelChange, type LocalMailStatus } from "./gmail-labels-utils";

/** Past this many changed messages since the cursor, compare the whole mailbox instead. */
const MAX_CHANGED = 2_000;
const LOCAL_STATUSES: readonly string[] = ["received", "archived", "trash", "spam", "sent"];

export type WritebackContext = {
	db: AppDatabase;
	client: GmailClient;
	account: ConnectedAccount;
	now: Date;
	labelMap: Map<string, string>;
};

export async function currentChangeSeq(db: AppDatabase, mailboxId: string): Promise<number> {
	const [row] = await db.select({ seq: sql<number | null>`max(${jmapChanges.seq})` }).from(jmapChanges).where(eq(jmapChanges.mailboxId, mailboxId));
	return row?.seq ?? 0;
}

async function changeFloor(db: AppDatabase): Promise<number> {
	const [row] = await db.select({ seq: jmapChangeFloor.seq }).from(jmapChangeFloor).where(eq(jmapChangeFloor.id, 1)).limit(1);
	return row?.seq ?? 0;
}

/**
 * Local changes out: state-based, not event-based. Mail changes here through many paths (list actions,
 * the reader, swipes, undo, JMAP, bulk, retention), and every one of them lands in the JMAP change log.
 * The messages of this mailbox changed since the cursor are compared with the Gmail state last seen or
 * written (`remoteLabels`), and only the difference is sent. Changes that came from Gmail already updated
 * that snapshot, so they produce no difference: nothing echoes back. A local permanent delete trashes the
 * message in Gmail (the app cannot delete there) and leaves a tombstone.
 */
export async function runConnectedWriteback(context: WritebackContext): Promise<void> {
	const { db, account } = context;
	const head = await currentChangeSeq(db, account.mailboxId);

	await pushLocalDeletes(context);
	if (head <= account.writebackCursor) return;

	const fullCompare = account.writebackCursor < (await changeFloor(db));
	let messageIds: string[] | null = null;
	if (!fullCompare) {
		const changed = await db
			.selectDistinct({ id: jmapChanges.objectId })
			.from(jmapChanges)
			.where(and(eq(jmapChanges.mailboxId, account.mailboxId), eq(jmapChanges.objectType, "email"), gt(jmapChanges.seq, account.writebackCursor)))
			.limit(MAX_CHANGED + 1);
		if (changed.length <= MAX_CHANGED) messageIds = changed.map((row) => row.id);
	}

	const refs = messageIds === null
		? await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "imported")))
		: await loadRefsByMessage(db, account.id, messageIds);
	for (const ref of refs) {
		if (!ref.messageId) continue;
		await pushMessageState(context, ref);
	}
	await db.update(connectedAccounts).set({ writebackCursor: head }).where(eq(connectedAccounts.id, account.id));
	account.writebackCursor = head;
}

async function loadRefsByMessage(db: AppDatabase, accountId: string, messageIds: string[]) {
	const rows: (typeof connectedMessageRefs.$inferSelect)[] = [];
	for (let index = 0; index < messageIds.length; index += 90) {
		rows.push(...await db.select().from(connectedMessageRefs).where(and(
			eq(connectedMessageRefs.accountId, accountId),
			eq(connectedMessageRefs.state, "imported"),
			inArray(connectedMessageRefs.messageId, messageIds.slice(index, index + 90)),
		)));
	}
	return rows;
}

/** A message deleted for good here (its ref lost the message, SET NULL) goes to Gmail's Trash. */
async function pushLocalDeletes(context: WritebackContext): Promise<void> {
	const { db, client, account, now } = context;
	const orphaned = await db.select().from(connectedMessageRefs).where(and(eq(connectedMessageRefs.accountId, account.id), eq(connectedMessageRefs.state, "imported"), isNull(connectedMessageRefs.messageId)));
	for (const ref of orphaned) {
		const trashed = await client.trashMessage(ref.remoteId);
		if (!trashed) {
			// Already gone in Gmail too.
			await db.delete(connectedMessageRefs).where(eq(connectedMessageRefs.id, ref.id));
			continue;
		}
		await db.update(connectedMessageRefs).set({ state: "tombstone", remoteLabels: labelSnapshot(trashed.labelIds), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
	}
}

async function pushMessageState(context: WritebackContext, ref: typeof connectedMessageRefs.$inferSelect): Promise<void> {
	const { db, client, labelMap, now } = context;
	const [message] = await db
		.select({ status: messages.status, read: messages.read, starred: messages.starred })
		.from(messages)
		.where(eq(messages.id, ref.messageId!))
		.limit(1);
	if (!message || !LOCAL_STATUSES.includes(message.status)) return;

	const remoteByLocal = new Map([...labelMap].map(([remote, local]) => [local, remote]));
	const localLabels = (await loadMessageLabelIds(db, [ref.messageId!])).get(ref.messageId!) ?? [];
	const current = parseLabelSnapshot(ref.remoteLabels);
	const desired = desiredRemoteLabels({
		current,
		state: { status: message.status as LocalMailStatus, read: message.read, starred: message.starred },
		remoteUserLabels: localLabels.map((labelId) => remoteByLocal.get(labelId)).filter((label): label is string => !!label),
		mappedRemoteLabels: new Set(labelMap.keys()),
	});
	const change = remoteLabelChange(current, desired);
	if (isEmptyChange(change)) return;

	let labelsNow: readonly string[] = current;
	let rest = change;
	if (change.trash || change.untrash) {
		const moved = change.trash ? await client.trashMessage(ref.remoteId) : await client.untrashMessage(ref.remoteId);
		// Gone in Gmail: the history reports the deletion on the next run.
		if (!moved) return;
		// Trash and untrash move other labels too (INBOX); only what is still missing goes through modify.
		labelsNow = moved.labelIds;
		rest = remoteLabelChange(labelsNow, desired);
	}
	if (rest.add.length || rest.remove.length) {
		const modified = await client.modifyMessage(ref.remoteId, rest.add, rest.remove);
		if (!modified) return;
		labelsNow = modified.labelIds;
	}
	await db.update(connectedMessageRefs).set({ remoteLabels: labelSnapshot(labelsNow), updatedAt: now }).where(eq(connectedMessageRefs.id, ref.id));
}
