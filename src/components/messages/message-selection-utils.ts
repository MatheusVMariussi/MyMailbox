import type { SelectedMessage } from "./types";

type ListRow = { id: string; read: boolean; threadUnread?: number; mailboxId: string | null; labelIds?: readonly string[] };

/**
 * A list row as it enters the selection: a conversation counts as read only when none of its messages is unread,
 * its mailbox decides which labels the selection can take, and its labels check them in "Label as".
 */
export function toSelectedRow(message: ListRow): SelectedMessage {
	return { id: message.id, read: message.read && !(message.threadUnread ?? 0), mailboxId: message.mailboxId, labelIds: message.labelIds ?? [] };
}

function sameSelectedRow(a: SelectedMessage, b: SelectedMessage): boolean {
	return a.read === b.read && a.mailboxId === b.mailboxId &&
		a.labelIds.length === b.labelIds.length && a.labelIds.every((labelId, index) => labelId === b.labelIds[index]);
}

/**
 * The selection after the list changed: rows that left it drop out, and the others take its current read state
 * and labels. An unchanged selection keeps its identity.
 */
export function reconcileSelection(current: SelectedMessage[], messages: readonly ListRow[]): SelectedMessage[] {
	const listed = new Map(messages.map((message) => [message.id, message]));
	let changed = false;
	const next: SelectedMessage[] = [];
	for (const row of current) {
		const message = listed.get(row.id);
		if (!message) {
			changed = true;
			continue;
		}
		const fresh = toSelectedRow(message);
		const same = sameSelectedRow(row, fresh);
		next.push(same ? row : fresh);
		changed ||= !same;
	}
	return changed ? next : current;
}

/** The mailboxes of the selected rows, each once, in selection order. */
export function getSelectionMailboxIds(rows: readonly SelectedMessage[]): string[] {
	return [...new Set(rows.flatMap((row) => (row.mailboxId ? [row.mailboxId] : [])))];
}

/** How many selected rows carry each label, by name: the menus list same-named labels of several mailboxes as one. */
export function countSelectedLabels(rows: readonly SelectedMessage[], labelsById: ReadonlyMap<string, { name: string }>): Map<string, number> {
	const tally = new Map<string, number>();
	for (const row of rows) {
		const names = new Set(row.labelIds.map((labelId) => labelsById.get(labelId)?.name ?? labelId));
		for (const name of names) tally.set(name, (tally.get(name) ?? 0) + 1);
	}
	return tally;
}

/**
 * The row ids from the anchor (the last row whose checkbox was toggled) to the clicked row, both included,
 * in list order. Null when either is not on the page, so the click toggles only its own row.
 */
export function getSelectionRange(ids: readonly string[], anchorId: string | null, targetId: string): string[] | null {
	if (!anchorId) return null;
	const from = ids.indexOf(anchorId);
	const to = ids.indexOf(targetId);
	if (from === -1 || to === -1) return null;
	return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** Checks or unchecks these rows, keeping the rest of the selection and its order; an unchanged selection keeps its identity. */
export function applyRowSelection(current: SelectedMessage[], rows: readonly SelectedMessage[], selected: boolean): SelectedMessage[] {
	const rowIds = new Set(rows.map((row) => row.id));
	if (!selected) {
		const remaining = current.filter((row) => !rowIds.has(row.id));
		return remaining.length === current.length ? current : remaining;
	}
	const present = new Set(current.map((row) => row.id));
	const added = rows.filter((row) => !present.has(row.id));
	return added.length === 0 ? current : [...current, ...added];
}

/** A checkbox change made with Shift held (click or Shift+Space) extends the selection from the anchor. */
export function isRangeSelectEvent(nativeEvent: Event): boolean {
	return "shiftKey" in nativeEvent && nativeEvent.shiftKey === true;
}
