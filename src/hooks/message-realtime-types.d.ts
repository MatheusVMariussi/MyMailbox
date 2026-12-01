export interface NewMessageEvent {
	from: string;
	fromName: string | null;
	mailboxId: string;
	messageId: string;
	subject: string | null;
	/** Set for bulk mail the server filed as a promotion. */
	category?: "promotions" | "transactions";
	/** The Inbox tab that lists the message when its mailbox separates categories; omitted for General. */
	tab?: "promotions" | "transactions";
	type: "new_message";
}

export interface MessageRealtimeState {
	dismissNotification: () => void;
	notification: NewMessageEvent | null;
}

export type RealtimeChannelMessage =
	| { type: "status"; connected: boolean }
	| { type: "status_request" }
	| { type: "notification"; payload: string }
	| { type: "refresh"; detail?: Record<string, unknown> };
