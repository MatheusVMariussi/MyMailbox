import { base64UrlToBytes } from "@/lib/security/base64url";

export const GMAIL_PUSH_PATH = "/api/connections/gmail/push";
/** The five-minute cron renews every watch once an hour (a watch lasts 7 days; Google asks for at least daily). */
const RENEWAL_CRON = "*/5 * * * *";

export type GmailPushConfig = {
	/** `projects/<id>/topics/<name>`, in the project of the OAuth client. */
	topic: string;
	/** The only signer the push route accepts. */
	serviceAccount: string;
	/** The push subscription's audience: APP_URL + GMAIL_PUSH_PATH, exactly. */
	audience: string;
};

/** Push is on when the topic, the push service account and APP_URL are all set; otherwise the cron alone syncs. */
export function gmailPushConfig(env: Pick<CloudflareEnv, "GMAIL_PUBSUB_TOPIC" | "GMAIL_PUSH_SERVICE_ACCOUNT" | "APP_URL">): GmailPushConfig | null {
	const topic = env.GMAIL_PUBSUB_TOPIC?.trim();
	const serviceAccount = env.GMAIL_PUSH_SERVICE_ACCOUNT?.trim();
	const appUrl = env.APP_URL?.trim();
	if (!topic || !serviceAccount || !appUrl || !/^projects\/[^/\s]+\/topics\/[^/\s]+$/.test(topic)) return null;
	try {
		return { topic, serviceAccount, audience: new URL(GMAIL_PUSH_PATH, appUrl).toString() };
	} catch {
		return null;
	}
}

export type GmailNotification = { emailAddress: string; historyId: string };

/** Reads `{ emailAddress, historyId }` out of a Pub/Sub push body (`message.data` is base64 JSON). */
export function parseGmailNotification(body: unknown): GmailNotification | null {
	const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
	if (typeof data !== "string") return null;
	const bytes = base64UrlToBytes(data);
	if (!bytes) return null;
	try {
		const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { emailAddress?: unknown; historyId?: unknown };
		const historyId = typeof parsed.historyId === "number" ? String(parsed.historyId) : parsed.historyId;
		if (typeof parsed.emailAddress !== "string" || !parsed.emailAddress.includes("@") || typeof historyId !== "string" || !/^\d+$/.test(historyId)) return null;
		return { emailAddress: parsed.emailAddress.trim().toLowerCase(), historyId };
	} catch {
		return null;
	}
}

/**
 * Whether a pushed history position is past the one the account already synced to. Our own writes to
 * Gmail come back as pushes too; once a run has read past them, they ask for nothing.
 */
export function isNewerHistory(pushed: string, synced: string | null): boolean {
	if (!synced || !/^\d+$/.test(synced) || !/^\d+$/.test(pushed)) return true;
	return BigInt(pushed) > BigInt(synced);
}

export function isWatchRenewalTick(cron: string, scheduledTime: number): boolean {
	return cron === RENEWAL_CRON && new Date(scheduledTime).getUTCMinutes() === 0;
}
