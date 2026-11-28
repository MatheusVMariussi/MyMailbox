import { and, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { connectedAccounts, connectedMessageRefs, messages } from "@/db/schema";
import { getEmailAddress } from "@/lib/email/address";
import type { OutboundProviderMessage } from "@/lib/email/outbound-provider-types";
import { normalizeMessageId } from "@/lib/email/thread-lookup";
import { isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { createAccountGmailClient, type ConnectedAccount } from "./accounts";
import type { GmailClient } from "./gmail-api";
import { labelSnapshot } from "./gmail-labels-utils";
import { buildRawMessage } from "./mime";

/**
 * The connected account a send from this mailbox goes through, or null when the mailbox sends through
 * Cloudflare as usual. Before migration 0003 nothing is connected and every send takes the usual path.
 */
export async function findConnectedSender(db: AppDatabase, mailboxId: string, from: string): Promise<ConnectedAccount | null> {
	try {
		const [account] = await db.select().from(connectedAccounts).where(eq(connectedAccounts.mailboxId, mailboxId)).limit(1);
		if (!account) return null;
		// Only the account's own address goes out through Gmail; Gmail would rewrite any other From.
		return getEmailAddress(from).toLowerCase() === account.email ? account : null;
	} catch (error) {
		if (isMissingTableError(error)) return null;
		throw error;
	}
}

/** The Gmail thread of the message this one answers, so Gmail files the reply in the same conversation. */
async function remoteThreadFor(db: AppDatabase, account: ConnectedAccount, inReplyTo: string | undefined): Promise<string | null> {
	const parent = normalizeMessageId(inReplyTo);
	if (!parent) return null;
	const [row] = await db
		.select({ remoteThreadId: connectedMessageRefs.remoteThreadId })
		.from(messages)
		.innerJoin(connectedMessageRefs, eq(connectedMessageRefs.messageId, messages.id))
		.where(and(eq(messages.mailboxId, account.mailboxId), eq(connectedMessageRefs.accountId, account.id), inArray(messages.providerMessageId, [parent, `<${parent}>`])))
		.limit(1);
	return row?.remoteThreadId ?? null;
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | undefined {
	const key = Object.keys(headers ?? {}).find((item) => item.toLowerCase() === name.toLowerCase());
	return key ? headers![key] : undefined;
}

/**
 * Sends through Gmail (messages.send), from the connected address: Gmail signs it, it passes Gmail's own
 * SPF/DKIM, and it lands in Gmail's Sent. The local row is linked to the Gmail message at once, so the
 * sync recognizes it instead of importing a second copy; its Message-ID is set before the send for the
 * same reason. Returns the Message-ID (without brackets, as sent rows store it).
 */
export async function sendThroughConnectedAccount(
	env: CloudflareEnv,
	db: AppDatabase,
	account: ConnectedAccount,
	message: OutboundProviderMessage,
	options: { localMessageId: string; client?: GmailClient },
): Promise<{ messageId: string }> {
	const client = options.client ?? createAccountGmailClient(env, db, account);
	const domain = account.email.slice(account.email.lastIndexOf("@") + 1);
	const ownMessageId = `${newId("mm")}@${domain}`;
	await db.update(messages).set({ providerMessageId: ownMessageId }).where(eq(messages.id, options.localMessageId));
	const threadId = await remoteThreadFor(db, account, headerValue(message.headers, "In-Reply-To"));
	const sent = await client.sendRawMessage(buildRawMessage(message, { messageId: ownMessageId, date: new Date() }), threadId);
	// Gmail has the message now: nothing below may fail the send, or a retry would send it twice. Without
	// the link, the sync still recognizes the copy by the Message-ID set above.
	try {
		await db.insert(connectedMessageRefs).values({
			accountId: account.id,
			remoteId: sent.id,
			remoteThreadId: sent.threadId || threadId,
			messageId: options.localMessageId,
			state: "imported",
			remoteLabels: labelSnapshot(sent.labelIds.length ? sent.labelIds : ["SENT"]),
		}).onConflictDoUpdate({
			target: [connectedMessageRefs.accountId, connectedMessageRefs.remoteId],
			set: { messageId: options.localMessageId, state: "imported" },
		});
	} catch (error) {
		console.error(`Sent message ${sent.id} could not be linked to its local copy`, error);
	}
	// Gmail normally keeps the Message-ID it was given; read it back in case it replaced it.
	const actual = normalizeMessageId(await client.getMessageHeader(sent.id, "Message-ID").catch(() => null));
	return { messageId: actual ?? ownMessageId };
}

/**
 * A one-off message from a connected address that is not one of the user's own sends (a mailto:
 * unsubscribe). Gmail files it in its Sent, and the next sync brings that copy in like any other.
 */
export async function sendStandaloneThroughConnectedAccount(env: CloudflareEnv, db: AppDatabase, account: ConnectedAccount, message: OutboundProviderMessage): Promise<void> {
	const domain = account.email.slice(account.email.lastIndexOf("@") + 1);
	await createAccountGmailClient(env, db, account).sendRawMessage(buildRawMessage(message, { messageId: `${newId("mm")}@${domain}`, date: new Date() }));
}
