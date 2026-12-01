/**
 * A thin Gmail REST client (users/me). It knows nothing about the database: the caller hands it a way to
 * get an access token (refreshed on a 401) and decides what to do with the answers.
 */
import type { GmailLabelColor } from "./gmail-label-colors";
import { ChangePositionExpiredError, ProviderApiError } from "./provider-errors";

const API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
/** Media upload endpoints take whole messages up to 35 MB; the JSON `raw` field is meant for small ones. */
const UPLOAD_BASE = "https://gmail.googleapis.com/upload/gmail/v1/users/me";
const REQUEST_TIMEOUT_MS = 20_000;

/** A Gmail API call that failed; rate limits and server errors pass, so a queue retry may succeed. */
export class GmailApiError extends ProviderApiError {
	constructor(status: number, reason: string | null, message: string) {
		super(status, reason, message);
		this.name = "GmailApiError";
	}
}

/** The history position is too old (Gmail keeps about a week): only a full reconcile can catch up. */
export class GmailHistoryExpiredError extends ChangePositionExpiredError {
	constructor() {
		super("Gmail history is no longer available from this position");
		this.name = "GmailHistoryExpiredError";
	}
}

export type GmailProfile = { emailAddress: string; historyId: string; messagesTotal: number };
export type GmailMessageRef = { id: string; threadId: string };
export type GmailMessageMeta = { id: string; threadId: string; labelIds: string[]; historyId: string; internalDate: string; sizeEstimate?: number };
export type GmailRawMessage = GmailMessageMeta & { raw: string };
export type GmailLabel = { id: string; name: string; type: "system" | "user"; color?: { backgroundColor?: string; textColor?: string } };

export type GmailHistoryRecord = {
	id: string;
	messagesAdded?: { message: GmailMessageMeta }[];
	messagesDeleted?: { message: GmailMessageRef }[];
	labelsAdded?: { message: GmailMessageMeta; labelIds: string[] }[];
	labelsRemoved?: { message: GmailMessageMeta; labelIds: string[] }[];
};

export type GmailHistoryPage = { history: GmailHistoryRecord[]; historyId: string; nextPageToken?: string };

export type GmailClient = {
	getProfile(): Promise<GmailProfile>;
	listMessages(input: { pageToken?: string; query?: string; maxResults?: number }): Promise<{ messages: GmailMessageRef[]; nextPageToken?: string }>;
	getRawMessage(id: string): Promise<GmailRawMessage | null>;
	getMessageMeta(id: string): Promise<GmailMessageMeta | null>;
	getMessageHeader(id: string, header: string): Promise<string | null>;
	listHistory(startHistoryId: string, pageToken?: string): Promise<GmailHistoryPage>;
	listLabels(): Promise<GmailLabel[]>;
	/** `color` must come from Gmail's palette (gmail-label-colors.ts), or Gmail refuses the label. */
	createLabel(name: string, color?: GmailLabelColor): Promise<GmailLabel>;
	renameLabel(id: string, name: string): Promise<GmailLabel>;
	setLabelColor(id: string, color: GmailLabelColor): Promise<GmailLabel>;
	deleteLabel(id: string): Promise<void>;
	modifyMessage(id: string, addLabelIds: string[], removeLabelIds: string[]): Promise<GmailMessageMeta | null>;
	trashMessage(id: string): Promise<GmailMessageMeta | null>;
	untrashMessage(id: string): Promise<GmailMessageMeta | null>;
	/** Sends an RFC 5322 message (as text); `threadId` files it in an existing Gmail conversation. */
	sendRawMessage(rfc822: string, threadId?: string | null): Promise<GmailMessageMeta>;
	/** Asks Gmail to publish this mailbox's changes to a Pub/Sub topic (lasts 7 days; calling again renews it). */
	watch(topicName: string): Promise<{ historyId: string; expiration: string }>;
	/** Ends the push notifications `watch` started. */
	stopWatch(): Promise<void>;
};

type AccessTokenSource = (options?: { forceRefresh?: boolean }) => Promise<string>;
type RequestOptions = {
	method?: string;
	body?: unknown;
	/** A body sent as is, with its own content type (the multipart upload). */
	rawBody?: { contentType: string; data: string };
	base?: string;
	query?: Record<string, string | string[] | undefined>;
	allowNotFound?: boolean;
};

function normalizeMeta<T extends Partial<GmailMessageMeta>>(message: T): T & GmailMessageMeta {
	return {
		...message,
		id: message.id ?? "",
		threadId: message.threadId ?? "",
		labelIds: message.labelIds ?? [],
		historyId: message.historyId ?? "",
		internalDate: message.internalDate ?? "",
	};
}

export function createGmailClient(getAccessToken: AccessTokenSource, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): GmailClient {
	async function request<T>(path: string, options: RequestOptions = {}, retried = false): Promise<T | null> {
		const url = new URL(`${options.base ?? API_BASE}${path}`);
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (value === undefined) continue;
			for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, item);
		}
		const token = await getAccessToken({ forceRefresh: retried });
		const response = await fetchImpl(url, {
			method: options.method ?? "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
				...(options.rawBody ? { "Content-Type": options.rawBody.contentType } : options.body !== undefined ? { "Content-Type": "application/json" } : {}),
			},
			body: options.rawBody ? options.rawBody.data : options.body !== undefined ? JSON.stringify(options.body) : undefined,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		// An access token can expire between the refresh and the call; one fresh token, once.
		if (response.status === 401 && !retried) return request<T>(path, options, true);
		if (response.status === 404 && options.allowNotFound) return null;
		if (response.status === 204) return null;
		const data = (await response.json().catch(() => null)) as (T & { error?: { message?: string; errors?: { reason?: string }[] } }) | null;
		if (!response.ok) {
			const reason = data?.error?.errors?.[0]?.reason ?? null;
			throw new GmailApiError(response.status, reason, `Gmail API ${options.method ?? "GET"} ${path} failed (${response.status}${data?.error?.message ? `: ${data.error.message}` : ""})`);
		}
		return data;
	}

	async function required<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const result = await request<T>(path, options);
		if (result === null) throw new GmailApiError(204, null, `Gmail API ${path} returned no content`);
		return result;
	}

	return {
		async getProfile() {
			const profile = await required<{ emailAddress?: string; historyId?: string; messagesTotal?: number }>("/profile");
			if (!profile.emailAddress || !profile.historyId) throw new GmailApiError(500, null, "Gmail profile is incomplete");
			return { emailAddress: profile.emailAddress.toLowerCase(), historyId: profile.historyId, messagesTotal: profile.messagesTotal ?? 0 };
		},
		async listMessages({ pageToken, query, maxResults = 100 }) {
			const page = await required<{ messages?: GmailMessageRef[]; nextPageToken?: string }>("/messages", {
				query: { pageToken, q: query, maxResults: String(maxResults) },
			});
			return { messages: page.messages ?? [], nextPageToken: page.nextPageToken };
		},
		async getRawMessage(id) {
			const message = await request<Partial<GmailRawMessage>>(`/messages/${encodeURIComponent(id)}`, { query: { format: "raw" }, allowNotFound: true });
			if (!message?.raw) return null;
			return { ...normalizeMeta(message), raw: message.raw };
		},
		async getMessageMeta(id) {
			const message = await request<Partial<GmailMessageMeta>>(`/messages/${encodeURIComponent(id)}`, { query: { format: "minimal" }, allowNotFound: true });
			return message ? normalizeMeta(message) : null;
		},
		async getMessageHeader(id, header) {
			const message = await request<{ payload?: { headers?: { name: string; value: string }[] } }>(`/messages/${encodeURIComponent(id)}`, {
				query: { format: "metadata", metadataHeaders: header },
				allowNotFound: true,
			});
			return message?.payload?.headers?.find((item) => item.name.toLowerCase() === header.toLowerCase())?.value ?? null;
		},
		async listHistory(startHistoryId, pageToken) {
			try {
				const page = await required<{ history?: GmailHistoryRecord[]; historyId?: string; nextPageToken?: string }>("/history", {
					query: {
						startHistoryId,
						pageToken,
						historyTypes: ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
						maxResults: "500",
					},
				});
				return { history: page.history ?? [], historyId: page.historyId ?? startHistoryId, nextPageToken: page.nextPageToken };
			} catch (error) {
				if (error instanceof GmailApiError && error.status === 404) throw new GmailHistoryExpiredError();
				throw error;
			}
		},
		async listLabels() {
			const result = await required<{ labels?: GmailLabel[] }>("/labels");
			return result.labels ?? [];
		},
		createLabel(name, color) {
			return required<GmailLabel>("/labels", { method: "POST", body: { name, labelListVisibility: "labelShow", messageListVisibility: "show", ...(color ? { color } : {}) } });
		},
		renameLabel(id, name) {
			return required<GmailLabel>(`/labels/${encodeURIComponent(id)}`, { method: "PATCH", body: { name } });
		},
		setLabelColor(id, color) {
			return required<GmailLabel>(`/labels/${encodeURIComponent(id)}`, { method: "PATCH", body: { color } });
		},
		async deleteLabel(id) {
			await request(`/labels/${encodeURIComponent(id)}`, { method: "DELETE", allowNotFound: true });
		},
		async modifyMessage(id, addLabelIds, removeLabelIds) {
			const message = await request<Partial<GmailMessageMeta>>(`/messages/${encodeURIComponent(id)}/modify`, {
				method: "POST",
				body: { addLabelIds, removeLabelIds },
				allowNotFound: true,
			});
			return message ? normalizeMeta(message) : null;
		},
		async trashMessage(id) {
			const message = await request<Partial<GmailMessageMeta>>(`/messages/${encodeURIComponent(id)}/trash`, { method: "POST", allowNotFound: true });
			return message ? normalizeMeta(message) : null;
		},
		async untrashMessage(id) {
			const message = await request<Partial<GmailMessageMeta>>(`/messages/${encodeURIComponent(id)}/untrash`, { method: "POST", allowNotFound: true });
			return message ? normalizeMeta(message) : null;
		},
		async sendRawMessage(rfc822, threadId) {
			// multipart/related: the metadata (threadId) first, then the message itself.
			const boundary = `mymailbox-${crypto.randomUUID()}`;
			const data = [
				`--${boundary}`,
				"Content-Type: application/json; charset=UTF-8",
				"",
				JSON.stringify(threadId ? { threadId } : {}),
				`--${boundary}`,
				"Content-Type: message/rfc822",
				"",
				rfc822,
				`--${boundary}--`,
				"",
			].join("\r\n");
			const message = await required<Partial<GmailMessageMeta>>("/messages/send", {
				method: "POST",
				base: UPLOAD_BASE,
				query: { uploadType: "multipart" },
				rawBody: { contentType: `multipart/related; boundary=${boundary}`, data },
			});
			return normalizeMeta(message);
		},
		async watch(topicName) {
			// No label filter: archiving, reading and labelling must arrive too, not only new mail.
			const result = await required<{ historyId?: string; expiration?: string }>("/watch", { method: "POST", body: { topicName } });
			return { historyId: result.historyId ?? "", expiration: result.expiration ?? "" };
		},
		async stopWatch() {
			await request("/stop", { method: "POST" });
		},
	};
}
