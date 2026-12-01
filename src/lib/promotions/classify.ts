import { and, eq } from "drizzle-orm";
import type { getDb } from "@/db";
import { mailboxSenderPreferences } from "@/db/schema";
import { detectBulkMail, type MailHeaders } from "@/lib/email/bulk-mail";
import { detectTransactionalMail } from "@/lib/email/transactional-mail";
import { decideCategory, toSenderAddress, type CategoryOverride, type MessageCategory } from "@/lib/promotions/classify-utils";

type Db = ReturnType<typeof getDb>;

/** The user's "always Inbox" / "always <category>" choice for one sender of one mailbox, or null. Throws on a database error. */
export async function findSenderOverride(db: Db, mailboxId: string, senderAddress: string): Promise<CategoryOverride | null> {
	const [row] = await db.select({ override: mailboxSenderPreferences.categoryOverride }).from(mailboxSenderPreferences).where(and(
		eq(mailboxSenderPreferences.mailboxId, mailboxId),
		eq(mailboxSenderPreferences.senderAddress, senderAddress),
	)).limit(1);
	return row?.override ?? null;
}

/**
 * Decides the category of one inbound message (promotions from its headers, transactions from its subject
 * and markup) and the sender key to store with it. Runs in every promotions mode, so the views are ready the
 * moment a mailbox turns them on. Classification must never block delivery: a failed override lookup leaves
 * the mail in Inbox.
 */
export async function classifyInboundCategory(db: Db, input: {
	mailboxId: string;
	from: string;
	headers: MailHeaders | undefined;
	subject?: string | null;
	html?: string | null;
	/** `contacts.source` of the sender, when known. */
	contactSource?: string | null;
}): Promise<{ category: MessageCategory | null; senderAddress: string | null }> {
	const senderAddress = toSenderAddress(input.from);
	let override: CategoryOverride | null = null;
	if (senderAddress) {
		try {
			override = await findSenderOverride(db, input.mailboxId, senderAddress);
		} catch (error) {
			// The override may say "always Inbox", so leave the mail in Inbox.
			console.error(`Sender override lookup failed for mailbox ${input.mailboxId}`, error);
			return { category: null, senderAddress };
		}
	}
	const category = decideCategory({
		verdict: detectBulkMail(input.headers),
		transactional: !!detectTransactionalMail({ subject: input.subject, html: input.html }),
		override,
		correspondent: input.contactSource === "manual" || input.contactSource === "outbound",
	});
	return { category, senderAddress };
}
