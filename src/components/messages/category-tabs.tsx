"use client";

import { useEffect, type MouseEvent } from "react";
import Link from "next/link";
import { useLanguage } from "@/components/language-provider";
import type { MessageCounts } from "@/hooks/types";
import type { TranslationKey } from "@/lib/i18n/types";
import type { MoveTarget } from "@/lib/promotions/move-utils";
import { CATEGORY_HREFS } from "@/lib/promotions/route-utils";
import { cn } from "@/lib/utils";
import { CATEGORY_TARGET_ICONS } from "./category-target-icons";

type CategoryTab = { id: MoveTarget; href: string; labelKey: TranslationKey; tone: string; bar: string };

/** In tab order. The colours match the category chips: General keeps the accent, Promotions amber, Transactions emerald. */
const TABS: readonly CategoryTab[] = [
	{ id: "inbox", href: CATEGORY_HREFS.inbox, labelKey: "navigation.general", tone: "text-accent", bar: "bg-accent" },
	{ id: "promotions", href: CATEGORY_HREFS.promotions, labelKey: "navigation.promotions", tone: "text-amber-500", bar: "bg-amber-500" },
	{ id: "transactions", href: CATEGORY_HREFS.transactions, labelKey: "navigation.transactions", tone: "text-emerald-500", bar: "bg-emerald-500" },
];

/** Height of the phone bar; the floating Compose button and the toasts sit above it while it is on screen. */
const BAR_HEIGHT = "3.5rem";
/** Tailwind's `md` breakpoint, below which the bar shows. */
const PHONE_QUERY = "(max-width: 767.98px)";

/**
 * Opens another tab without a router navigation. The URL changes through the History API, which the router follows
 * (`usePathname`), so the Inbox layout stays mounted and only the list swaps, without waiting for the server. A
 * modified click (new tab, new window) keeps the link's own behaviour, and so does the tab already open.
 */
function switchTab(event: MouseEvent<HTMLAnchorElement>, href: string) {
	if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	window.history.pushState(null, "", href);
}

function unreadLabel(unread: number): string {
	return unread > 99 ? "99+" : String(unread);
}

type CategoryTabsProps = {
	active: MoveTarget;
	folders: MessageCounts["folders"];
	/** `strip`: under the list header (tablet and desktop). `bar`: the phone's bottom bar. */
	variant: "strip" | "bar";
	className?: string;
};

/**
 * The Inbox's General · Promotions · Transactions tabs, each a link to its view with its unread count. The strip sits
 * under the list header; on a phone the same tabs form a bottom bar, which also lifts the floating Compose button.
 */
export function CategoryTabs({ active, folders, variant, className }: CategoryTabsProps) {
	const { t } = useLanguage();

	useEffect(() => {
		if (variant !== "bar") return;
		// Only where the bar is on screen (phones): wider layouts hide it and must not make room for it.
		const root = document.documentElement;
		const phone = window.matchMedia(PHONE_QUERY);
		const apply = () => {
			if (phone.matches) root.style.setProperty("--bottom-bar-height", BAR_HEIGHT);
			else root.style.removeProperty("--bottom-bar-height");
		};
		apply();
		phone.addEventListener("change", apply);
		return () => {
			phone.removeEventListener("change", apply);
			root.style.removeProperty("--bottom-bar-height");
		};
	}, [variant]);

	if (variant === "bar") {
		return (
			<nav aria-label={t("navigation.categoryTabs")} className={cn("flex h-14 shrink-0 border-t border-line bg-ground", className)}>
				{TABS.map((tab) => {
					const Icon = CATEGORY_TARGET_ICONS[tab.id];
					const current = tab.id === active;
					const unread = folders[tab.id].unread;
					return (
						<Link
							key={tab.id}
							href={tab.href}
							onClick={current ? undefined : (event) => switchTab(event, tab.href)}
							aria-current={current ? "page" : undefined}
							className={cn(
								"relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 active:bg-surface-2",
								current ? "text-ink" : "text-ink-muted",
							)}
						>
							<span className="relative">
								<Icon className={cn("h-5 w-5", current && tab.tone)} />
								{unread > 0 && (
									<span aria-hidden="true" className="absolute -right-3 -top-1.5 min-w-4 rounded-full bg-accent px-1 text-center font-mono text-[10px] leading-4 text-white tabular-nums">
										{unreadLabel(unread)}
									</span>
								)}
							</span>
							<span className="max-w-full truncate px-1">{t(tab.labelKey)}</span>
							{unread > 0 && <span className="sr-only">{t("navigation.unreadCount", { count: unread })}</span>}
						</Link>
					);
				})}
			</nav>
		);
	}

	return (
		<nav aria-label={t("navigation.categoryTabs")} className={cn("flex shrink-0 items-stretch gap-0.5 border-b border-line px-2", className)}>
			{TABS.map((tab) => {
				const Icon = CATEGORY_TARGET_ICONS[tab.id];
				const current = tab.id === active;
				const unread = folders[tab.id].unread;
				return (
					<Link
						key={tab.id}
						href={tab.href}
						onClick={current ? undefined : (event) => switchTab(event, tab.href)}
						aria-current={current ? "page" : undefined}
						className={cn(
							"group relative flex min-w-0 items-center gap-1.5 rounded-t-md px-2.5 py-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 @[28rem]:gap-2 @[28rem]:px-3",
							current ? "text-ink" : "text-ink-muted hover:bg-surface-2 hover:text-ink",
						)}
					>
						{/* A narrow list column (the split view) keeps the words and drops the icons. */}
						<Icon className={cn("hidden h-4 w-4 shrink-0 transition-colors @[28rem]:block", current ? tab.tone : "group-hover:text-ink-soft")} />
						<span className="truncate">{t(tab.labelKey)}</span>
						{unread > 0 && (
							<>
								<span aria-hidden="true" className={cn("shrink-0 rounded-full px-1.5 font-mono text-[10px] leading-4 tabular-nums", current ? "bg-accent text-white" : "bg-surface-3 text-ink-soft")}>
									{unreadLabel(unread)}
								</span>
								<span className="sr-only">{t("navigation.unreadCount", { count: unread })}</span>
							</>
						)}
						{current && <span aria-hidden="true" className={cn("absolute inset-x-2 -bottom-px h-0.5 rounded-full", tab.bar)} />}
					</Link>
				);
			})}
		</nav>
	);
}
