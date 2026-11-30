import type { SelectedMessage } from "./types";

/** A list row as it enters the selection: a conversation counts as read only when none of its messages is unread. */
export function toSelectedRow(message: { id: string; read: boolean; threadUnread?: number }): SelectedMessage {
	return { id: message.id, read: message.read && !(message.threadUnread ?? 0) };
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
