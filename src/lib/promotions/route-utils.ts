import { isMessageCategory, type MessageCategory } from "@/lib/promotions/classify-utils";
import type { MoveTarget } from "@/lib/promotions/move-utils";

/**
 * The Inbox's views. The categories nest under `/inbox` so that switching tabs, or opening a message from one, stays
 * inside the Inbox layout: a different top-level segment makes the router unmount the whole list and show the
 * dashboard's loading state while the server answers.
 */
export const CATEGORY_HREFS: Readonly<Record<MoveTarget, string>> = {
	inbox: "/inbox",
	promotions: "/inbox/promotions",
	transactions: "/inbox/transactions",
};

/** The Inbox view a path shows: `/inbox/promotions/<id>` is Promotions, `/inbox/<id>` General. Null outside the Inbox. */
export function categoryOfPath(pathname: string): MoveTarget | null {
	const [first, second] = pathname.split("/").slice(1);
	if (first !== "inbox") return null;
	return isMessageCategory(second) ? second : "inbox";
}

/** Where a URL from before the categories moved under the Inbox (`/promotions`, `/promotions/<id>`) lives now. */
export function movedCategoryPath(category: MessageCategory, rest: readonly string[] = []): string {
	return [CATEGORY_HREFS[category], ...rest.map((segment) => encodeURIComponent(segment))].join("/");
}

/** The Inbox tab that lists a new message: its category's when its mailbox separates categories into tabs, General otherwise. */
export function inboxTabOf(category: MessageCategory | null | undefined, mode: string | undefined): MessageCategory | undefined {
	return category && mode === "separate" ? category : undefined;
}

/** A message's reader inside an Inbox tab (General when `tab` is omitted). */
export function inboxMessagePath(messageId: string, tab?: MoveTarget): string {
	return `${CATEGORY_HREFS[tab ?? "inbox"]}/${encodeURIComponent(messageId)}`;
}
