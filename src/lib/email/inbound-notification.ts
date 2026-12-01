import type { ContactNameSource } from "@/lib/contacts/types";
import { getPartyDisplayName } from "@/lib/contacts/utils";
import type { NewMessageNotification } from "@/lib/realtime/types";
import type { MessageCategory } from "@/lib/promotions/classify-utils";

type NewMessageNotificationInput = {
	messageId: string;
	mailboxId: string;
	fromAddr: string;
	contact: ContactNameSource | null;
	subject: string | null;
	category?: MessageCategory | null;
};

/**
 * The realtime and push payload for a stored inbound message. The contact row
 * may carry the first name ever learned for a shared address, so the label is
 * resolved from this message's own From header first. Only Promotions travel with it: the windows use the
 * category for the Promotions unread count, and a transaction is announced like any inbox mail.
 */
export function buildNewMessageNotification(input: NewMessageNotificationInput): NewMessageNotification {
	return {
		type: "new_message",
		messageId: input.messageId,
		mailboxId: input.mailboxId,
		from: input.fromAddr,
		fromName: getPartyDisplayName(input.fromAddr, input.contact),
		subject: input.subject,
		...(input.category === "promotions" ? { category: "promotions" as const } : {}),
	};
}
