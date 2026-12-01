/**
 * Remote labels: how every provider states a message, and how that maps onto the local state, both ways.
 * The vocabulary is Gmail's system labels (Gmail states messages in it natively; another provider translates
 * its folders and flags into it) plus the provider's user label ids, and `connected_message_refs.remote_labels`
 * snapshots are stored in it. There are no folders: a message is in the inbox because it carries INBOX,
 * archived because it carries none of INBOX, TRASH and SPAM. Locally those are `messages.status` values;
 * read and starred are UNREAD and STARRED.
 */
export const REMOTE_LABEL = {
	INBOX: "INBOX",
	UNREAD: "UNREAD",
	STARRED: "STARRED",
	TRASH: "TRASH",
	SPAM: "SPAM",
	SENT: "SENT",
	DRAFT: "DRAFT",
	PROMOTIONS: "CATEGORY_PROMOTIONS",
} as const;

export type LocalMailStatus = "received" | "archived" | "trash" | "spam" | "sent";
export type LocalMailState = { status: LocalMailStatus; read: boolean; starred: boolean };
export type MailDirection = "inbound" | "outbound";

/** The labels write-back owns; any other system label (SENT, IMPORTANT, CATEGORY_*) is left as the provider has it. */
const MANAGED_SYSTEM_LABELS: readonly string[] = [REMOTE_LABEL.INBOX, REMOTE_LABEL.UNREAD, REMOTE_LABEL.STARRED, REMOTE_LABEL.TRASH, REMOTE_LABEL.SPAM];

export function sortedLabels(labelIds: readonly string[]): string[] {
	return [...new Set(labelIds)].sort();
}

export function sameLabels(left: readonly string[], right: readonly string[]): boolean {
	const a = sortedLabels(left);
	const b = sortedLabels(right);
	return a.length === b.length && a.every((label, index) => label === b[index]);
}

export function parseLabelSnapshot(value: string | null | undefined): string[] {
	try {
		const parsed = JSON.parse(value ?? "[]") as unknown;
		return Array.isArray(parsed) ? sortedLabels(parsed.filter((item): item is string => typeof item === "string")) : [];
	} catch {
		return [];
	}
}

export function labelSnapshot(labelIds: readonly string[]): string {
	return JSON.stringify(sortedLabels(labelIds));
}

/** Mail only in Sent is ours; a message to oneself is both sent and received, and counts as received. */
export function directionFromLabels(labelIds: readonly string[]): MailDirection {
	return labelIds.includes(REMOTE_LABEL.SENT) && !labelIds.includes(REMOTE_LABEL.INBOX) ? "outbound" : "inbound";
}

export function localStateFromLabels(labelIds: readonly string[], direction: MailDirection): LocalMailState {
	const has = (label: string) => labelIds.includes(label);
	const status: LocalMailStatus = has(REMOTE_LABEL.TRASH)
		? "trash"
		: has(REMOTE_LABEL.SPAM)
			? "spam"
			: has(REMOTE_LABEL.INBOX)
				? "received"
				: direction === "outbound"
					? "sent"
					: "archived";
	return { status, read: !has(REMOTE_LABEL.UNREAD), starred: has(REMOTE_LABEL.STARRED) };
}

/**
 * The category of an imported inbound message: the user's choice for the sender first, then an order, payment
 * or delivery (`transactional`, our own detector), since Gmail files some receipts under Promotions and its
 * Updates holds far more than transactions; otherwise Gmail's Promotions label.
 */
export function categoryOfConnectedMail(labelIds: readonly string[], transactional: boolean, override: "inbox" | "promotions" | "transactions" | null = null): "promotions" | "transactions" | null {
	if (override) return override === "inbox" ? null : override;
	if (transactional) return "transactions";
	return labelIds.includes(REMOTE_LABEL.PROMOTIONS) ? "promotions" : null;
}

/** Drafts are never mirrored; Spam and Trash are left out of imports (a known message that moves there is followed). */
export function isImportable(labelIds: readonly string[]): boolean {
	return !labelIds.includes(REMOTE_LABEL.DRAFT) && !labelIds.includes(REMOTE_LABEL.SPAM) && !labelIds.includes(REMOTE_LABEL.TRASH);
}

/**
 * The remote labels the provider should carry for this local state. It starts from what the provider has,
 * so labels this app does not own survive, then sets the managed system labels from the state and the
 * mapped user labels from the message's local labels (`mappedRemoteLabels` is every user label that has a
 * local twin).
 */
export function desiredRemoteLabels(input: {
	current: readonly string[];
	state: LocalMailState;
	remoteUserLabels: readonly string[];
	mappedRemoteLabels: ReadonlySet<string>;
}): string[] {
	const kept = input.current.filter((label) => !MANAGED_SYSTEM_LABELS.includes(label) && !input.mappedRemoteLabels.has(label));
	const system: string[] = [];
	if (input.state.status === "received") system.push(REMOTE_LABEL.INBOX);
	if (input.state.status === "trash") system.push(REMOTE_LABEL.TRASH);
	if (input.state.status === "spam") system.push(REMOTE_LABEL.SPAM);
	if (!input.state.read) system.push(REMOTE_LABEL.UNREAD);
	if (input.state.starred) system.push(REMOTE_LABEL.STARRED);
	return sortedLabels([...kept, ...system, ...input.remoteUserLabels]);
}

export type RemoteLabelChange = { trash: boolean; untrash: boolean; add: string[]; remove: string[] };

/**
 * The way from `current` to `desired`: moving into or out of TRASH, and the other labels to add and remove
 * (Gmail sends TRASH through trash/untrash, since modify does not take it, and the rest through modify).
 */
export function remoteLabelChange(current: readonly string[], desired: readonly string[]): RemoteLabelChange {
	const now = new Set(current);
	const want = new Set(desired);
	return {
		trash: want.has(REMOTE_LABEL.TRASH) && !now.has(REMOTE_LABEL.TRASH),
		untrash: now.has(REMOTE_LABEL.TRASH) && !want.has(REMOTE_LABEL.TRASH),
		add: sortedLabels([...want].filter((label) => !now.has(label) && label !== REMOTE_LABEL.TRASH)),
		remove: sortedLabels([...now].filter((label) => !want.has(label) && label !== REMOTE_LABEL.TRASH)),
	};
}
