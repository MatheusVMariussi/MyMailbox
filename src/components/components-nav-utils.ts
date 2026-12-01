import { getMessageQueryParams, fetchMessageList } from "@/hooks/utils";
import type { MessageFolder } from "@/hooks/types";
import { categoryOfPath } from "@/lib/promotions/route-utils";
import type { NavLink } from "./components-nav-types";

export type MailboxPrefetchOptions = {
	query?: string;
	grouped?: boolean;
	projectId?: string | null;
};

export async function preloadMailboxPage(href: string, mailboxId?: string, options: MailboxPrefetchOptions = {}) {
	const labelMatch = href.match(/^\/labels\/([^/]+)$/);
	const folder = (labelMatch ? "inbox" : categoryOfPath(href) ?? href.slice(1)) as MessageFolder;
	const supportedFolders: MessageFolder[] = ["inbox", "promotions", "transactions", "starred", "snoozed", "sent", "scheduled", "drafts", "archived", "spam", "trash"];
	if (!supportedFolders.includes(folder)) return;

	const params = getMessageQueryParams(
		folder,
		mailboxId,
		{
			query: options.query?.trim() || undefined,
			read: "all",
			limit: 25,
			offset: 0,
			group: options.grouped && folder !== "drafts" ? "thread" : undefined,
			projectId: options.projectId,
		},
		labelMatch ? decodeURIComponent(labelMatch[1]) : undefined,
	);
	await fetchMessageList(params).catch(() => undefined);
}

function isAtOrBelow(pathname: string, href: string): boolean {
	return pathname === href || pathname.startsWith(`${href}/`);
}

/** A sidebar entry is highlighted on its page and below it, except under paths another entry owns (Inbox's categories). */
export function isNavLinkActive(pathname: string, link: Pick<NavLink, "href" | "activeExcept">): boolean {
	if (!link.href || !isAtOrBelow(pathname, link.href)) return false;
	return !link.activeExcept?.some((href) => isAtOrBelow(pathname, href));
}
