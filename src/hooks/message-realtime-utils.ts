import type { NewMessageEvent } from "./message-realtime-types";
import type { MessageCountsDelta } from "./types";
import { hasActivePushSubscription } from "@/lib/push/client";
import { buildNewMessagePushContent } from "@/lib/push/new-message-content-utils";

export const REALTIME_FALLBACK_INTERVAL_MS = 60_000;
export const REALTIME_HEARTBEAT_INTERVAL_MS = 25_000;
export const REALTIME_RECONNECT_MAX_MS = 30_000;
const BROWSER_NOTIFICATIONS_ENABLED_KEY = "mymailbox:browser-notifications-enabled";

export function areBrowserNotificationsEnabled(): boolean {
	try {
		return window.localStorage.getItem(BROWSER_NOTIFICATIONS_ENABLED_KEY) !== "false";
	} catch {
		return true;
	}
}

export function setBrowserNotificationsEnabled(enabled: boolean): void {
	window.localStorage.setItem(BROWSER_NOTIFICATIONS_ENABLED_KEY, String(enabled));
}

export function getRealtimeWebSocketUrl(): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	return `${protocol}//${window.location.host}/api/realtime`;
}

export function getReconnectDelay(attempt: number): number {
	return Math.min(1_000 * 2 ** attempt, REALTIME_RECONNECT_MAX_MS);
}

export function parseNewMessageEvent(value: string): NewMessageEvent | null {
	try {
		const payload = JSON.parse(value) as Partial<NewMessageEvent>;
		if (
			payload.type !== "new_message" ||
			typeof payload.messageId !== "string" ||
			typeof payload.mailboxId !== "string" ||
			typeof payload.from !== "string"
		) {
			return null;
		}

		return {
			type: "new_message",
			messageId: payload.messageId,
			mailboxId: payload.mailboxId,
			from: payload.from,
			fromName: typeof payload.fromName === "string" ? payload.fromName : null,
			subject: typeof payload.subject === "string" ? payload.subject : null,
			...(payload.category === "promotions" || payload.category === "transactions" ? { category: payload.category } : {}),
			...(payload.tab === "promotions" || payload.tab === "transactions" ? { tab: payload.tab } : {}),
		};
	} catch {
		return null;
	}
}

/** A promotion or a transaction raises its own unread count and nothing else; other mail keeps relying on the counts refetch the event triggers. */
export function countsDeltaForNewMessage(event: NewMessageEvent): MessageCountsDelta | null {
	if (event.category === "promotions") return { promotionsUnreadDelta: 1 };
	if (event.category === "transactions") return { transactionsUnreadDelta: 1 };
	return null;
}

export async function showBrowserNewMessageNotification(event: NewMessageEvent): Promise<void> {
	if (
		typeof Notification === "undefined" ||
		Notification.permission !== "granted" ||
		!areBrowserNotificationsEnabled() ||
		document.visibilityState === "visible"
	) {
		return;
	}
	if (await hasActivePushSubscription().catch(() => false)) return;

	try {
		// Same content as Web Push.
		const content = buildNewMessagePushContent(event);
		const notification = new Notification(content.title, {
			body: content.body,
			icon: "/icon-96.png",
			tag: content.tag,
		});
		notification.onclick = () => {
			window.focus();
			window.location.assign(content.url);
			notification.close();
		};
	} catch {
		// The in-app new message popup still handles this email.
	}
}
