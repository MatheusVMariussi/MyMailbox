import type { ContactNameSource } from "@/lib/contacts/types";
import { getPartyDisplayName } from "@/lib/contacts/utils";
import type { NewMessageNotification } from "@/lib/realtime/types";
import type { MessageCategory } from "@/lib/promotions/classify-utils";
import { inboxTabOf } from "@/lib/promotions/route-utils";

type NewMessageNotificationInput = {
	messageId: string;
	mailboxId: string;
	fromAddr: string;
	contact: ContactNameSource | null;
	subject: string | null;
	category?: MessageCategory | null;
	/** The mailbox's category mode: in `separate` the message is listed in its category's tab, which links follow. */
	mode?: string;
};

/**
 * The realtime and push payload for a stored inbound message. The contact row
 * may carry the first name ever learned for a shared address, so the label is
 * resolved from this message's own From header first. The category travels with it so the windows can raise
 * the unread count of its tab, and so does the tab that lists it (`separate` mode), so a tap opens the message there.
 */
export function buildNewMessageNotification(input: NewMessageNotificationInput): NewMessageNotification {
	const tab = inboxTabOf(input.category, input.mode);
	return {
		type: "new_message",
		messageId: input.messageId,
		mailboxId: input.mailboxId,
		from: input.fromAddr,
		fromName: getPartyDisplayName(input.fromAddr, input.contact),
		subject: input.subject,
		...(input.category ? { category: input.category } : {}),
		...(tab ? { tab } : {}),
	};
}
