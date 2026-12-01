export interface NewMessageNotification {
	/** The message's full From header, e.g. `"Name" <address>`. */
	from: string;
	/** Resolved sender label: a manually named contact, otherwise this message's From name. */
	fromName: string | null;
	mailboxId: string;
	messageId: string;
	subject: string | null;
	/** Set for bulk mail; omitted otherwise. */
	category?: "promotions" | "transactions";
	/** The Inbox tab that lists the message, when its mailbox separates categories into tabs; omitted for General. */
	tab?: "promotions" | "transactions";
	type: "new_message";
}

export interface MailboxRevisionRow {
	mailbox_id: string;
	revision: number;
	permission: string;
}

export interface RevisionPing {
	type: "ping";
	revision: string | null;
}

export interface RevisionNotification {
	type: "revision";
	revision: string;
	changed: boolean;
}

export interface RealtimeNotificationRequest {
	userIds: string[];
	payload: NewMessageNotification;
}
