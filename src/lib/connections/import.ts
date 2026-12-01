import { and, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { messages } from "@/db/schema";
import { upsertContactFromAddress } from "@/lib/contacts/service";
import { getEmailAddress, normalizeEmailAddress } from "@/lib/email/address";
import { storeMessageAttachments } from "@/lib/email/attachments";
import { inboundMessageId } from "@/lib/email/inbound-id";
import { boundParsedEmail } from "@/lib/email/inbound-limits";
import { buildNewMessageNotification } from "@/lib/email/inbound-notification";
import { buildSnippet, parseRawMime } from "@/lib/email/parse";
import { normalizeMessageId } from "@/lib/email/thread-lookup";
import { resolveThreadId } from "@/lib/email/threading";
import { detectTransactionalMail } from "@/lib/email/transactional-mail";
import { extractUnsubscribeLinkFromBody, extractUnsubscribeUrlFromRaw } from "@/lib/email/unsubscribe";
import { newId } from "@/lib/ids";
import { addMessageLabels } from "@/lib/labels/service";
import { resolveProjectSafely } from "@/lib/projects/service";
import { findSenderOverride } from "@/lib/promotions/classify";
import { isSilentPromotion } from "@/lib/promotions/mode-utils";
import { loadPromotionModes, type PromotionMode } from "@/lib/promotions/settings";
import { toSenderAddress, type CategoryOverride } from "@/lib/promotions/classify-utils";
import { getMailboxNotificationUserIds, notifyUsersOfNewMessage } from "@/lib/realtime/utils";
import { categoryOfConnectedMail, directionFromLabels, localStateFromLabels } from "./remote-state-utils";
import type { ConnectedProviderKind, RemoteMessageContent } from "./provider-types";

export type ImportTarget = {
	provider: ConnectedProviderKind;
	accountEmail: string;
	mailboxId: string;
	userId: string;
};

export type ImportOutcome =
	| { kind: "imported"; messageId: string }
	/** Already stored: the same provider message (a reconnection, a restore) or our own send, by Message-ID. */
	| { kind: "linked"; messageId: string }
	/** The MIME could not be read; the message is skipped for good. */
	| { kind: "unreadable" };

/**
 * Where a connected message's raw MIME lives. Derived from the provider's id, so the local id is stable
 * too: a Gmail message keeps `connected/gmail/<address>/<id>.eml` for good.
 */
export function connectedRawKey(provider: ConnectedProviderKind, accountEmail: string, remoteId: string): string {
	return `connected/${provider}/${accountEmail.toLowerCase()}/${remoteId}.eml`;
}

async function findOwnSend(db: AppDatabase, mailboxId: string, providerMessageId: string | null): Promise<string | null> {
	const normalized = normalizeMessageId(providerMessageId);
	if (!normalized) return null;
	// Inbound rows keep the angle brackets, rows we sent do not; compare both.
	const [row] = await db
		.select({ id: messages.id })
		.from(messages)
		.where(and(eq(messages.mailboxId, mailboxId), eq(messages.direction, "outbound"), inArray(messages.providerMessageId, [normalized, `<${normalized}>`])))
		.limit(1);
	return row?.id ?? null;
}

/**
 * Stores one provider message as a local message of the connected mailbox, from its raw MIME, with the
 * state its remote labels give it (the provider's own spam verdict included; the local spam filter,
 * auto-reply and domain rules do not apply). `remoteLabelToLocal` maps the provider's user labels to the
 * mailbox's labels. Only incremental mail is announced (`notify`); the first import is silent.
 */
/** The user's category choice for the sender; a failed lookup leaves the decision to the message and Gmail. */
async function senderOverrideOf(db: AppDatabase, mailboxId: string, fromAddr: string): Promise<CategoryOverride | null> {
	const senderAddress = toSenderAddress(fromAddr);
	if (!senderAddress) return null;
	try {
		return await findSenderOverride(db, mailboxId, senderAddress);
	} catch (error) {
		console.error(`Sender override lookup failed for mailbox ${mailboxId}`, error);
		return null;
	}
}

export async function importConnectedMessage(
	env: CloudflareEnv,
	db: AppDatabase,
	target: ImportTarget,
	remote: RemoteMessageContent,
	options: { remoteLabelToLocal: ReadonlyMap<string, string>; notify: boolean },
): Promise<ImportOutcome> {
	const rawKey = connectedRawKey(target.provider, target.accountEmail, remote.id);
	const messageId = await inboundMessageId(rawKey);
	const [existing] = await db.select({ id: messages.id }).from(messages).where(eq(messages.id, messageId)).limit(1);
	if (existing) return { kind: "linked", messageId };

	const bytes = remote.bytes();
	if (!bytes) return { kind: "unreadable" };
	let parsed: Awaited<ReturnType<typeof parseRawMime>>;
	try {
		parsed = boundParsedEmail(await parseRawMime(bytes.buffer));
	} catch (error) {
		console.warn(`Connected message ${remote.id} could not be parsed`, error);
		return { kind: "unreadable" };
	}

	const direction = directionFromLabels(remote.labels);
	if (direction === "outbound") {
		const own = await findOwnSend(db, target.mailboxId, parsed.messageId);
		if (own) return { kind: "linked", messageId: own };
	}

	const state = localStateFromLabels(remote.labels, direction);
	const fromAddr = parsed.fromAddr ?? "";
	const category = direction === "inbound"
		? categoryOfConnectedMail(remote.labels, !!detectTransactionalMail({ subject: parsed.subject, html: parsed.html }), await senderOverrideOf(db, target.mailboxId, fromAddr))
		: null;
	const toAddr = parsed.toAddr ?? target.accountEmail;
	const createdAt = remote.receivedAt ?? parsed.date ?? new Date();
	const project = await resolveProjectSafely(db, target.userId, target.accountEmail);
	let threadId: string;
	try {
		threadId = await resolveThreadId(db, {
			mailboxId: target.mailboxId,
			messageId: parsed.messageId,
			inReplyTo: parsed.inReplyTo,
			references: parsed.references,
			senderAddress: getEmailAddress(fromAddr) || null,
		});
	} catch {
		threadId = normalizeMessageId(parsed.messageId) ?? newId("thr");
	}

	await env.BUCKET.put(rawKey, bytes, { httpMetadata: { contentType: "message/rfc822" } });
	try {
		const inserted = await db.insert(messages).values({
			id: messageId,
			userId: target.userId,
			mailboxId: target.mailboxId,
			direction,
			providerMessageId: parsed.messageId,
			fromAddr,
			toAddr,
			ccAddr: parsed.ccAddr,
			bccAddr: parsed.bccAddr ?? null,
			replyTo: parsed.replyTo,
			subject: parsed.subject,
			snippet: buildSnippet(parsed.text, parsed.html),
			textBody: parsed.text,
			htmlBody: parsed.html,
			rawR2Key: rawKey,
			status: state.status,
			read: state.read,
			starred: state.starred,
			threadId,
			inReplyTo: parsed.inReplyTo,
			references: parsed.references.length ? parsed.references.join(" ") : null,
			hasUnsubscribe: direction === "inbound" && (!!extractUnsubscribeUrlFromRaw(bytes.buffer) || !!extractUnsubscribeLinkFromBody(parsed.html, parsed.text)),
			category,
			senderAddress: toSenderAddress(fromAddr),
			deliveredTo: direction === "inbound" ? normalizeEmailAddress(target.accountEmail) || null : null,
			projectId: project?.id ?? null,
			sizeBytes: bytes.byteLength,
			createdAt,
		}).onConflictDoNothing().returning({ id: messages.id });
		if (!inserted.length) return { kind: "linked", messageId };
		await storeMessageAttachments(env, messageId, parsed.attachments, { validate: false });
	} catch (error) {
		await db.delete(messages).where(eq(messages.id, messageId));
		await env.BUCKET.delete(rawKey).catch(() => undefined);
		throw error;
	}

	const localLabels = remote.labels.map((label) => options.remoteLabelToLocal.get(label)).filter((label): label is string => !!label);
	if (localLabels.length > 0) {
		try {
			await addMessageLabels(db, localLabels.map((labelId) => ({ messageId, labelId })));
		} catch (error) {
			console.error(`Labels of connected message ${remote.id} could not be added`, error);
		}
	}

	const contact = direction === "inbound" && fromAddr
		? await upsertContactFromAddress(env, { userId: target.userId, address: fromAddr, source: "inbound", lookupAvatar: options.notify && state.status !== "spam" && state.status !== "trash" }).catch(() => null)
		: null;
	if (options.notify && direction === "inbound" && state.status === "received") {
		try {
			const userIds = await getMailboxNotificationUserIds(env, target.mailboxId, target.userId);
			// As for delivered mail: promotions a `separate` mailbox files away are not announced, and its transactions
			// open in their tab. A failed lookup announces under General.
			const mode = category ? (await loadPromotionModes(db, [target.mailboxId]).catch(() => new Map<string, PromotionMode>())).get(target.mailboxId) : undefined;
			await notifyUsersOfNewMessage(env, userIds, buildNewMessageNotification({
				messageId,
				mailboxId: target.mailboxId,
				fromAddr,
				contact,
				subject: parsed.subject,
				category,
				mode,
			}), { silent: isSilentPromotion(category, mode) });
		} catch (error) {
			console.error(`Notification for connected message ${remote.id} failed`, error);
		}
	}
	return { kind: "imported", messageId };
}
