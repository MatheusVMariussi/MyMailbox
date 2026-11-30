import { and, asc, count, eq, gte, inArray, isNull } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { getDb } from "@/db";
import { connectedAccounts, connectedMessageRefs, mailboxes, messages, users } from "@/db/schema";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { ensureExternalDomain } from "@/lib/domains/external";
import { newId } from "@/lib/ids";
import { decryptSecret, encryptSecret } from "@/lib/security/encryption";
import { createGmailClient, type GmailClient } from "./gmail-api";
import { ConnectionsNotConfiguredError, isGmailConnectionConfigured, ReauthRequiredError, refreshGmailAccessToken, revokeGoogleToken, type GoogleTokens } from "./gmail-oauth";
import { gmailPushConfig } from "./gmail-push-utils";
import { MAX_IMPORT_ATTEMPTS } from "./import-policy";
import { isMissingTableError } from "@/lib/database-errors";

export type ConnectedAccount = typeof connectedAccounts.$inferSelect;

/** The Gmail address is connected by another user of this installation. */
export class ConnectionTakenError extends Error {
	constructor(readonly email: string) {
		super(`${email} is already connected by another account`);
		this.name = "ConnectionTakenError";
	}
}

export class MissingRefreshTokenError extends Error {
	constructor() {
		super("Google returned no refresh token");
		this.name = "MissingRefreshTokenError";
	}
}

const DELETE_BATCH = 50;

export const CONNECTED_MAILBOX_DELETE_ERROR = "This inbox belongs to a connected account. Disconnect it in Settings > Connected accounts instead.";
const ERROR_SNIPPET = 300;

export type ConnectedAccountView = {
	id: string;
	provider: "gmail";
	email: string;
	mailboxId: string;
	status: ConnectedAccount["status"];
	lastError: string | null;
	importTotal: number;
	importDone: number;
	/** Messages the import gave up on after MAX_IMPORT_ATTEMPTS; they stay in Gmail. */
	importSkipped: number;
	lastSyncedAt: string | null;
	createdAt: string;
};

/**
 * Import progress counted from the refs (index-only on `connected_message_refs_state_idx`): the stored
 * import_done only moves at the end of a run, so a first run of 25 messages would read "0 of N" throughout.
 */
async function liveImportProgress(db: AppDatabase, accountIds: string[]): Promise<Map<string, { total: number; done: number }>> {
	const progress = new Map<string, { total: number; done: number }>();
	if (accountIds.length === 0) return progress;
	const rows = await db
		.select({ accountId: connectedMessageRefs.accountId, state: connectedMessageRefs.state, refs: count() })
		.from(connectedMessageRefs)
		.where(inArray(connectedMessageRefs.accountId, accountIds))
		.groupBy(connectedMessageRefs.accountId, connectedMessageRefs.state);
	for (const row of rows) {
		const current = progress.get(row.accountId) ?? { total: 0, done: 0 };
		progress.set(row.accountId, { total: current.total + row.refs, done: current.done + (row.state === "pending" ? 0 : row.refs) });
	}
	return progress;
}

export async function listConnectedAccounts(db: AppDatabase, userId: string): Promise<ConnectedAccountView[]> {
	const rows = await db.select().from(connectedAccounts).where(eq(connectedAccounts.userId, userId)).orderBy(asc(connectedAccounts.createdAt));
	const skipped = rows.length === 0 ? [] : await db
		.select({ accountId: connectedMessageRefs.accountId, total: count() })
		.from(connectedMessageRefs)
		.innerJoin(connectedAccounts, eq(connectedAccounts.id, connectedMessageRefs.accountId))
		.where(and(
			eq(connectedAccounts.userId, userId),
			eq(connectedMessageRefs.state, "tombstone"),
			isNull(connectedMessageRefs.messageId),
			gte(connectedMessageRefs.attempts, MAX_IMPORT_ATTEMPTS),
		))
		.groupBy(connectedMessageRefs.accountId);
	const skippedByAccount = new Map(skipped.map((row) => [row.accountId, row.total]));
	const progress = await liveImportProgress(db, rows.filter((row) => row.status === "importing").map((row) => row.id));
	return rows.map((row) => ({
		id: row.id,
		provider: row.provider,
		email: row.email,
		mailboxId: row.mailboxId,
		status: row.status,
		lastError: row.lastError,
		importTotal: progress.get(row.id)?.total ?? row.importTotal,
		importDone: progress.get(row.id)?.done ?? row.importDone,
		importSkipped: skippedByAccount.get(row.id) ?? 0,
		lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	}));
}

export async function getConnectedAccountForMailbox(db: AppDatabase, mailboxId: string): Promise<ConnectedAccount | null> {
	const [row] = await db.select().from(connectedAccounts).where(eq(connectedAccounts.mailboxId, mailboxId)).limit(1);
	return row ?? null;
}

export async function markAccountProblem(db: AppDatabase, accountId: string, status: "reauth_required" | "error", error: unknown): Promise<void> {
	const message = error instanceof Error ? error.message : String(error);
	await db.update(connectedAccounts).set({ status, lastError: message.slice(0, ERROR_SNIPPET) }).where(eq(connectedAccounts.id, accountId));
}

/**
 * An access token for the account, refreshed from the stored refresh token on first use and on demand
 * (a 401). A refused refresh marks the account `reauth_required` so the settings page asks to reconnect.
 */
export function createAccountTokenSource(env: CloudflareEnv, db: AppDatabase, account: Pick<ConnectedAccount, "id" | "refreshTokenEnc">) {
	let cached: GoogleTokens | null = null;
	return async ({ forceRefresh = false }: { forceRefresh?: boolean } = {}): Promise<string> => {
		if (cached && !forceRefresh && cached.expiresAt.getTime() > Date.now()) return cached.accessToken;
		if (!isGmailConnectionConfigured(env)) throw new ConnectionsNotConfiguredError();
		const refreshToken = await decryptSecret(account.refreshTokenEnc, env.CONNECTED_ACCOUNTS_KEY);
		try {
			cached = await refreshGmailAccessToken({ clientId: env.GOOGLE_CLIENT_ID!.trim(), clientSecret: env.GOOGLE_CLIENT_SECRET!.trim() }, refreshToken);
		} catch (error) {
			if (error instanceof ReauthRequiredError) await markAccountProblem(db, account.id, "reauth_required", error);
			throw error;
		}
		return cached.accessToken;
	};
}

export function createAccountGmailClient(env: CloudflareEnv, db: AppDatabase, account: Pick<ConnectedAccount, "id" | "refreshTokenEnc">): GmailClient {
	return createGmailClient(createAccountTokenSource(env, db, account));
}

async function externalDomainOwner(db: AppDatabase, fallbackUserId: string): Promise<string> {
	const [primary] = await db.select({ id: users.id }).from(users).where(eq(users.isPrimaryAdmin, true)).limit(1);
	return primary?.id ?? fallbackUserId;
}

export type ConnectResult = { accountId: string; mailboxId: string; email: string; reconnected: boolean };

/**
 * Turns a fresh Google authorization into a connected mailbox: `local@gmail.com` on the external provider
 * row, never routed through Cloudflare, with the account (and its encrypted refresh token) next to it.
 * Connecting an address again updates its token, so a revoked connection comes back with its mail.
 */
export async function connectGmailAccount(
	env: CloudflareEnv,
	input: { user: { id: string; name: string | null }; tokens: GoogleTokens; client?: GmailClient },
): Promise<ConnectResult> {
	const db = getDb(env);
	const client = input.client ?? createGmailClient(async () => input.tokens.accessToken);
	const profile = await client.getProfile();
	const email = profile.emailAddress.toLowerCase();
	const at = email.lastIndexOf("@");
	const localPart = email.slice(0, at);
	const hostname = email.slice(at + 1);

	const [existing] = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.provider, "gmail"), eq(connectedAccounts.email, email))).limit(1);
	if (existing) {
		if (existing.userId !== input.user.id) throw new ConnectionTakenError(email);
		const refreshTokenEnc = input.tokens.refreshToken ? await encryptSecret(input.tokens.refreshToken, env.CONNECTED_ACCOUNTS_KEY) : existing.refreshTokenEnc;
		await db.update(connectedAccounts).set({
			refreshTokenEnc,
			scopes: input.tokens.scope,
			status: existing.historyId ? "active" : "importing",
			lastError: null,
		}).where(eq(connectedAccounts.id, existing.id));
		return { accountId: existing.id, mailboxId: existing.mailboxId, email, reconnected: true };
	}

	if (!input.tokens.refreshToken) throw new MissingRefreshTokenError();
	const refreshTokenEnc = await encryptSecret(input.tokens.refreshToken, env.CONNECTED_ACCOUNTS_KEY);
	const domainId = await ensureExternalDomain(db, hostname, await externalDomainOwner(db, input.user.id));
	// A mailbox kept after an earlier disconnection ("keep copies") is picked up again.
	const [kept] = await db.select({ id: mailboxes.id, userId: mailboxes.userId }).from(mailboxes).where(and(eq(mailboxes.domainId, domainId), eq(mailboxes.localPart, localPart))).limit(1);
	if (kept && kept.userId !== input.user.id) throw new ConnectionTakenError(email);
	const mailboxId = kept?.id ?? newId("mbx");
	if (!kept) {
		await db.insert(mailboxes).values({
			id: mailboxId,
			userId: input.user.id,
			domainId,
			localPart,
			displayName: input.user.name?.trim() || localPart,
			type: "personal",
			useAllDomains: false,
		});
	}
	const accountId = newId("cac");
	try {
		await db.insert(connectedAccounts).values({
			id: accountId,
			userId: input.user.id,
			mailboxId,
			provider: "gmail",
			email,
			refreshTokenEnc,
			scopes: input.tokens.scope,
			status: "importing",
		});
	} catch (error) {
		if (!kept) await db.delete(mailboxes).where(eq(mailboxes.id, mailboxId));
		throw error;
	}
	return { accountId, mailboxId, email, reconnected: false };
}

/**
 * Ends a connection: the token is revoked at Google (best effort) and the account row goes with its maps.
 * `keepCopies` leaves the mailbox as a local archive; otherwise its mail and objects are deleted and the
 * mailbox removed (deleting only the mailbox would orphan the messages, which are SET NULL).
 */
export async function disconnectConnectedAccount(
	env: CloudflareEnv,
	input: { userId: string; accountId: string; keepCopies: boolean },
): Promise<boolean> {
	const db = getDb(env);
	const [account] = await db.select().from(connectedAccounts).where(and(eq(connectedAccounts.id, input.accountId), eq(connectedAccounts.userId, input.userId))).limit(1);
	if (!account) return false;
	if (gmailPushConfig(env)) {
		try {
			await createAccountGmailClient(env, db, account).stopWatch();
		} catch (error) {
			// The watch lapses within 7 days anyway, and pushes for an unknown address are ignored.
			console.warn("Gmail watch could not be stopped", { accountId: account.id, error });
		}
	}
	try {
		await revokeGoogleToken(await decryptSecret(account.refreshTokenEnc, env.CONNECTED_ACCOUNTS_KEY));
	} catch (error) {
		console.warn("Connected account token could not be revoked", { accountId: account.id, error });
	}
	await db.delete(connectedAccounts).where(eq(connectedAccounts.id, account.id));
	if (input.keepCopies) return true;
	for (;;) {
		const batch = await db.select({ id: messages.id, rawR2Key: messages.rawR2Key }).from(messages).where(eq(messages.mailboxId, account.mailboxId)).limit(DELETE_BATCH);
		for (const message of batch) await deleteMessageWithObjects(env, db, message.id, message.rawR2Key);
		if (batch.length < DELETE_BATCH) break;
	}
	await db.delete(mailboxes).where(eq(mailboxes.id, account.mailboxId));
	return true;
}

/**
 * Whether a live connection feeds this mailbox. Such a mailbox is removed by disconnecting, which also
 * revokes the Google grant and cleans up its mail; deleting the bare mailbox would skip both. A mailbox
 * kept as an archive after disconnecting is an ordinary mailbox again. False before migration 0003.
 */
export async function isConnectedMailbox(db: AppDatabase, mailboxId: string): Promise<boolean> {
	try {
		return !!(await getConnectedAccountForMailbox(db, mailboxId));
	} catch (error) {
		if (isMissingTableError(error)) return false;
		throw error;
	}
}
