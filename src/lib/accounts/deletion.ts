import { and, eq, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { calendarEvents, domains, mailboxes, messageAttachments, messages, sessions, users } from "@/db/schema";
import { canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import type { SessionUser } from "@/lib/auth/types";
import { deleteAttachmentObjects } from "@/lib/email/attachment-objects";
import { removeMailboxDomainRouting } from "@/lib/mailboxes/domain-addresses";
import { avatarKeyFor } from "@/app/api/profile/avatar/utils";
import { getAccountPurgeCutoff } from "./deletion-utils";
import type { DeleteAccountsInput, DeleteAccountsResult } from "./deletion-types";
import { EXTERNAL_DOMAIN_STATUS } from "@/lib/domains/external";

const CHUNK = 50;

function chunks<T>(items: T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/** Moves calendar events from one account to another. */
export async function transferAccountData(env: CloudflareEnv, fromId: string, toId: string): Promise<void> {
	const db = getDb(env);
	await db.update(calendarEvents).set({ userId: toId }).where(eq(calendarEvents.userId, fromId));
}

/**
 * Soft-deletes accounts: they are disabled, signed out and stamped with `deletedAt`. They can be restored until the
 * scheduled purge removes them after the retention window. Optionally hands their calendar data to another account.
 */
export async function deleteAccounts(env: CloudflareEnv, actor: SessionUser, input: DeleteAccountsInput): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const ids = [...new Set(input.ids)];
	if (!ids.length) return { ok: false, status: 400, error: "Select at least one account" };
	const db = getDb(env);
	const targets: (typeof users.$inferSelect)[] = [];
	for (const group of chunks(ids)) targets.push(...(await db.select().from(users).where(inArray(users.id, group))));
	if (targets.length !== ids.length) return { ok: false, status: 404, error: "Account not found" };
	for (const target of targets) {
		if (target.id === actor.id) return { ok: false, status: 400, error: "You cannot delete your own account" };
		if (target.isPrimaryAdmin) return { ok: false, status: 403, error: "The primary admin cannot be deleted" };
		if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
		if (target.deletedAt) return { ok: false, status: 409, error: `${target.email} is already deleted` };
	}
	const transferToId = input.transferToId || null;
	if (transferToId) {
		const [recipient] = await db.select().from(users).where(eq(users.id, transferToId)).limit(1);
		if (!recipient || recipient.disabled || recipient.deletedAt || ids.includes(recipient.id)) {
			return { ok: false, status: 400, error: "Choose an active account to transfer data to" };
		}
		if (!isPrimaryAdmin(actor) && recipient.role === "admin" && recipient.id !== actor.id) {
			return { ok: false, status: 403, error: "Only the primary admin can transfer data to an admin account" };
		}
		for (const target of targets) await transferAccountData(env, target.id, recipient.id);
	}
	const now = new Date();
	for (const group of chunks(ids)) {
		await db.update(users).set({ deletedAt: now, disabled: true }).where(inArray(users.id, group));
		await db.delete(sessions).where(inArray(sessions.userId, group));
	}
	return { ok: true, deleted: ids.length };
}

export async function restoreAccount(env: CloudflareEnv, actor: SessionUser, id: string): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const db = getDb(env);
	const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
	if (!target) return { ok: false, status: 404, error: "Account not found" };
	if (!target.deletedAt) return { ok: false, status: 409, error: "Account is not deleted" };
	if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
	await db.update(users).set({ deletedAt: null, disabled: false }).where(eq(users.id, id));
	return { ok: true, deleted: 0 };
}

async function purgeAccount(env: CloudflareEnv, account: typeof users.$inferSelect): Promise<void> {
	const db = getDb(env);
	const owned = await db.select().from(mailboxes).where(eq(mailboxes.userId, account.id));
	for (const mailbox of owned) {
		try {
			await removeMailboxDomainRouting(env, db, mailbox);
		} catch (error) {
			console.error("Account purge: could not remove routing", { mailboxId: mailbox.id, error });
		}
	}
	for (const mailbox of owned) {
		const raw = await db.select({ key: messages.rawR2Key }).from(messages).where(and(eq(messages.mailboxId, mailbox.id), isNotNull(messages.rawR2Key)));
		const attachments = await db.select({ key: messageAttachments.r2Key }).from(messageAttachments).innerJoin(messages, eq(messages.id, messageAttachments.messageId)).where(eq(messages.mailboxId, mailbox.id));
		const rawKeys = raw.map((row) => row.key).filter((key): key is string => !!key);
		for (const group of chunks(rawKeys, 500)) await env.BUCKET.delete(group);
		await deleteAttachmentObjects(env, attachments.map((row) => row.key));
	}
	await env.BUCKET.delete(account.avatarKey ?? avatarKeyFor(account.id));
	// A provider domain row (gmail.com) holds every user's connected mailboxes. Hand it to the primary
	// admin instead of letting the owner cascade delete them all with this account.
	const [primaryAdmin] = await db.select({ id: users.id }).from(users).where(and(eq(users.isPrimaryAdmin, true), ne(users.id, account.id))).limit(1);
	if (primaryAdmin) {
		await db.update(domains).set({ userId: primaryAdmin.id }).where(and(eq(domains.userId, account.id), eq(domains.status, EXTERNAL_DOMAIN_STATUS)));
	}
	await db.delete(users).where(eq(users.id, account.id));
}

/** Removes accounts whose restore window has ended, with their data. Runs from the daily scheduled handler. */
export async function runAccountRetention(env: CloudflareEnv, now = new Date()): Promise<number> {
	const db = getDb(env);
	const expired = await db.select().from(users).where(and(isNotNull(users.deletedAt), lte(users.deletedAt, getAccountPurgeCutoff(now)))).limit(20);
	let removed = 0;
	for (const account of expired) {
		try {
			await purgeAccount(env, account);
			removed += 1;
		} catch (error) {
			console.error("Account purge failed", { userId: account.id, error });
		}
	}
	return removed;
}
