import { formatSenderName } from "@/lib/email/sender-label";
import { inboxMessagePath } from "@/lib/promotions/route-utils";
import type { NewMessageNotification } from "@/lib/realtime/types";

/** What a notification shows and where tapping it goes (an in-app path). */
export type PushContent = {
	title: string;
	body: string;
	tag: string;
	url: string;
};

const TITLE_MAX = 120;
const BODY_MAX = 180;

/**
 * A new message's notification, the same for Web Push and the browser's own: who sent it as the title, the subject
 * as the text, nothing else (the operating system already names the app). Tapping it opens the message in the Inbox
 * tab that lists it.
 */
export function buildNewMessagePushContent(payload: NewMessageNotification): PushContent {
	return {
		title: formatSenderName(payload.from, payload.fromName).slice(0, TITLE_MAX),
		body: (payload.subject?.trim() || "No subject").slice(0, BODY_MAX),
		tag: payload.messageId,
		url: inboxMessagePath(payload.messageId, payload.tab),
	};
}
