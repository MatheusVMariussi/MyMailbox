/**
 * Gmail system labels and how they map onto a message's local state, both ways. Gmail has no folders:
 * a message is in the inbox because it carries INBOX, archived because it carries none of INBOX, TRASH
 * and SPAM. Locally those are `messages.status` values; read and starred are UNREAD and STARRED.
 */
import { DEFAULT_LABEL_COLOR } from "@/lib/labels/colors";

export const GMAIL_LABEL = {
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

/** The labels write-back owns; any other system label (SENT, IMPORTANT, CATEGORY_*) is left as Gmail has it. */
const MANAGED_SYSTEM_LABELS: readonly string[] = [GMAIL_LABEL.INBOX, GMAIL_LABEL.UNREAD, GMAIL_LABEL.STARRED, GMAIL_LABEL.TRASH, GMAIL_LABEL.SPAM];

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
	return labelIds.includes(GMAIL_LABEL.SENT) && !labelIds.includes(GMAIL_LABEL.INBOX) ? "outbound" : "inbound";
}

export function localStateFromLabels(labelIds: readonly string[], direction: MailDirection): LocalMailState {
	const has = (label: string) => labelIds.includes(label);
	const status: LocalMailStatus = has(GMAIL_LABEL.TRASH)
		? "trash"
		: has(GMAIL_LABEL.SPAM)
			? "spam"
			: has(GMAIL_LABEL.INBOX)
				? "received"
				: direction === "outbound"
					? "sent"
					: "archived";
	return { status, read: !has(GMAIL_LABEL.UNREAD), starred: has(GMAIL_LABEL.STARRED) };
}

export function categoryFromLabels(labelIds: readonly string[]): "promotions" | null {
	return labelIds.includes(GMAIL_LABEL.PROMOTIONS) ? "promotions" : null;
}

/** Drafts are never mirrored; Spam and Trash are left out of imports (a known message that moves there is followed). */
export function isImportable(labelIds: readonly string[]): boolean {
	return !labelIds.includes(GMAIL_LABEL.DRAFT) && !labelIds.includes(GMAIL_LABEL.SPAM) && !labelIds.includes(GMAIL_LABEL.TRASH);
}

/**
 * The labels Gmail should carry for this local state. It starts from what Gmail has, so labels this app
 * does not own survive, then sets the managed system labels from the state and the mapped user labels
 * from the message's local labels (`mappedRemoteLabels` is every user label that has a local twin).
 */
export function desiredRemoteLabels(input: {
	current: readonly string[];
	state: LocalMailState;
	remoteUserLabels: readonly string[];
	mappedRemoteLabels: ReadonlySet<string>;
}): string[] {
	const kept = input.current.filter((label) => !MANAGED_SYSTEM_LABELS.includes(label) && !input.mappedRemoteLabels.has(label));
	const system: string[] = [];
	if (input.state.status === "received") system.push(GMAIL_LABEL.INBOX);
	if (input.state.status === "trash") system.push(GMAIL_LABEL.TRASH);
	if (input.state.status === "spam") system.push(GMAIL_LABEL.SPAM);
	if (!input.state.read) system.push(GMAIL_LABEL.UNREAD);
	if (input.state.starred) system.push(GMAIL_LABEL.STARRED);
	return sortedLabels([...kept, ...system, ...input.remoteUserLabels]);
}

export type RemoteLabelChange = { trash: boolean; untrash: boolean; add: string[]; remove: string[] };

/** What to send Gmail: TRASH moves through trash/untrash (modify does not take it), the rest through modify. */
export function remoteLabelChange(current: readonly string[], desired: readonly string[]): RemoteLabelChange {
	const now = new Set(current);
	const want = new Set(desired);
	return {
		trash: want.has(GMAIL_LABEL.TRASH) && !now.has(GMAIL_LABEL.TRASH),
		untrash: now.has(GMAIL_LABEL.TRASH) && !want.has(GMAIL_LABEL.TRASH),
		add: sortedLabels([...want].filter((label) => !now.has(label) && label !== GMAIL_LABEL.TRASH)),
		remove: sortedLabels([...now].filter((label) => !want.has(label) && label !== GMAIL_LABEL.TRASH)),
	};
}

export function isEmptyChange(change: RemoteLabelChange): boolean {
	return !change.trash && !change.untrash && change.add.length === 0 && change.remove.length === 0;
}

/** A Gmail label's background colour when it has one, else the app's default label colour. */
export function localLabelColor(color: { backgroundColor?: string } | undefined): string {
	const value = color?.backgroundColor?.trim();
	return value && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_LABEL_COLOR;
}
