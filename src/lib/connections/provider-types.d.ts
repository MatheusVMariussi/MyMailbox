import type { ConnectedAccount } from "./accounts";

/** The providers a connected account can use. */
export type ConnectedProviderKind = ConnectedAccount["provider"];

/**
 * A message as the provider has it. `labels` is its state in remote labels (remote-state-utils.ts): Gmail's
 * system labels (INBOX, UNREAD, STARRED, TRASH, SPAM, SENT, DRAFT, CATEGORY_PROMOTIONS) plus the provider's
 * user label ids. Gmail states it natively; another provider translates its folders and flags into it.
 */
export type RemoteMessageState = {
	id: string;
	/** The provider's conversation, so a reply can be filed in it. */
	threadId: string;
	labels: string[];
	/** The provider's size estimate in bytes, when it gives one. */
	size?: number;
};

/** A downloaded message. */
export type RemoteMessageContent = RemoteMessageState & {
	/** When the provider received it; null leaves it to the Date header. */
	receivedAt: Date | null;
	/** The raw RFC 5322 bytes, decoded on demand; null when they cannot be read. */
	bytes(): Uint8Array<ArrayBuffer> | null;
};

export type RemoteMessageRef = { id: string; threadId: string };

/** A user label of the provider (a Gmail label). `color` is its hex colour, or null when it has none. */
export type RemoteLabel = { id: string; name: string; color: string | null };

/** Which way a mirrored label's colour goes, as the provider's palette decides. */
export type LabelColorAction = { kind: "none" } | { kind: "push" } | { kind: "adopt"; color: string };

/** What changed at the provider since a position. */
export type RemoteChanges = {
	/** Messages added or changed; the sync reads each one's current state. */
	touched: string[];
	/** Messages deleted for good. */
	deleted: string[];
	/** Where the next read starts. */
	position: string;
	/** False when there was more than one read takes; the next run reads on from `position`. */
	complete: boolean;
};

/**
 * What the sync engine (sync.ts, writeback.ts, send.ts) needs from a mail provider (gmail-provider.ts).
 * Ids, page tokens and positions are the provider's own opaque strings. A call the provider refuses throws
 * ProviderApiError, a position it no longer keeps ChangePositionExpiredError (provider-errors.ts).
 */
export type ConnectedProvider = {
	/** The provider's name, for logs. */
	readonly name: string;
	/** Where the provider's change feed stands now: `listChanges` starts from it. */
	currentPosition(): Promise<string>;
	/** One page of the messages the first import brings in (none in Spam, Trash or Drafts). */
	listImportable(pageToken: string | undefined, pageSize: number): Promise<{ messages: RemoteMessageRef[]; nextPageToken?: string }>;
	/** The messages added, changed and deleted since `position`, as far as one bounded read goes. */
	listChanges(position: string): Promise<RemoteChanges>;
	getMessageState(id: string): Promise<RemoteMessageState | null>;
	getMessage(id: string): Promise<RemoteMessageContent | null>;
	/**
	 * Brings a message from its `current` remote labels to the `desired` ones. Returns the labels the provider
	 * reports afterwards (a change made there meanwhile included), or null when the message is gone there.
	 */
	applyMessageState(id: string, current: readonly string[], desired: readonly string[]): Promise<string[] | null>;
	/** Moves a message to the provider's Trash (it was deleted for good here); null when it is gone there. */
	trashMessage(id: string): Promise<string[] | null>;
	/** The user labels; system labels are message state, not labels. */
	listLabels(): Promise<RemoteLabel[]>;
	/** `color` is the local colour; the provider takes its nearest own colour. */
	createLabel(name: string, color?: string): Promise<RemoteLabel>;
	renameLabel(id: string, name: string): Promise<RemoteLabel>;
	setLabelColor(id: string, color: string): Promise<void>;
	deleteLabel(id: string): Promise<void>;
	labelColorAction(localColor: string, remote: RemoteLabel): LabelColorAction;
	/** The colour a local label takes from its provider twin. */
	localLabelColor(remote: RemoteLabel): string;
	/** Sends an RFC 5322 message from the account; `threadId` files it in an existing conversation. */
	sendMessage(rfc822: string, threadId: string | null): Promise<RemoteMessageState>;
	/** The Message-ID the provider kept for a message (it may replace the one it was given). */
	getInternetMessageId(id: string): Promise<string | null>;
};
