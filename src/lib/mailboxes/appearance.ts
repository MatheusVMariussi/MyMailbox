import { and, eq } from "drizzle-orm";
import type { getDb } from "@/db";
import { mailboxAppearance } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { isEmptyAppearance, type MailboxAppearance } from "./appearance-utils";

type Db = ReturnType<typeof getDb>;

/**
 * The user's appearance for each mailbox that has one. Empty until migration 0004 is applied, so the
 * mailbox list keeps working between the deploy and the migration.
 */
export async function listMailboxAppearance(db: Db, userId: string): Promise<Map<string, MailboxAppearance>> {
	try {
		const rows = await db
			.select({ mailboxId: mailboxAppearance.mailboxId, color: mailboxAppearance.color, tag: mailboxAppearance.tag })
			.from(mailboxAppearance)
			.where(eq(mailboxAppearance.userId, userId));
		return new Map(rows.map((row) => [row.mailboxId, { color: row.color, tag: row.tag }]));
	} catch (error) {
		if (isMissingTableError(error)) return new Map();
		throw error;
	}
}

/** Saves the user's appearance for a mailbox; an empty one removes the row. */
export async function saveMailboxAppearance(db: Db, userId: string, mailboxId: string, appearance: MailboxAppearance): Promise<void> {
	const where = and(eq(mailboxAppearance.userId, userId), eq(mailboxAppearance.mailboxId, mailboxId));
	if (isEmptyAppearance(appearance)) {
		await db.delete(mailboxAppearance).where(where);
		return;
	}
	const values = { color: appearance.color, tag: appearance.tag, updatedAt: new Date() };
	await db
		.insert(mailboxAppearance)
		.values({ id: newId("mapp"), userId, mailboxId, ...values })
		.onConflictDoUpdate({ target: [mailboxAppearance.userId, mailboxAppearance.mailboxId], set: values });
}
