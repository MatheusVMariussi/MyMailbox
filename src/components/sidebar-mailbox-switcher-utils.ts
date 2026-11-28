import type { MailboxOption } from "./mailbox-provider";
import { getMailboxAddress, getMailboxName } from "./mailbox-selector-utils";

/** The value of the "All inboxes" choice in the switcher's radio group. */
export const ALL_INBOXES_VALUE = "all";

export type SwitcherEntry = {
	value: string;
	mailbox: MailboxOption | null;
	name: string;
	address: string;
	unread: number;
};

type UnreadCount = { mailboxId: string; unread: number };

/**
 * The switcher's choices: "All inboxes" first when there is more than one mailbox (with one it is the
 * same list), then every mailbox, each with its unread count.
 */
export function getSwitcherEntries(mailboxes: MailboxOption[], counts: UnreadCount[], allName: string): SwitcherEntry[] {
	const unreadOf = (mailboxId: string) => counts.find((count) => count.mailboxId === mailboxId)?.unread ?? 0;
	const entries = mailboxes.map((mailbox): SwitcherEntry => ({
		value: mailbox.id,
		mailbox,
		name: getMailboxName(mailbox),
		address: getMailboxAddress(mailbox),
		unread: unreadOf(mailbox.id),
	}));
	if (mailboxes.length < 2) return entries;
	const allUnread = entries.reduce((total, entry) => total + entry.unread, 0);
	return [{ value: ALL_INBOXES_VALUE, mailbox: null, name: allName, address: "", unread: allUnread }, ...entries];
}

/**
 * The entry the switcher shows as current. A scope naming a mailbox that is gone, or the unified view
 * with a single mailbox, falls back to the first entry.
 */
export function getCurrentEntry(entries: SwitcherEntry[], scopeMailboxId: string | null): SwitcherEntry | null {
	const value = scopeMailboxId ?? ALL_INBOXES_VALUE;
	return entries.find((entry) => entry.value === value) ?? entries[0] ?? null;
}

export function formatUnread(unread: number): string {
	return unread > 99 ? "99+" : String(unread);
}
