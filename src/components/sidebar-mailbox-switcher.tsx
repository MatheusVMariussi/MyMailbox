"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Check, ChevronDown, Plus, UsersRound } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";
import { useMessageCounts } from "@/hooks/use-message-counts";
import { cn } from "@/lib/utils";
import { AccountAvatar } from "./account-avatar";
import { useLanguage } from "./language-provider";
import { useOptionalListScope } from "./list-scope-provider";
import { useSelectedMailbox } from "./mailbox-provider";
import { useSidebar } from "./sidebar-state";
import { ALL_INBOXES_VALUE, formatUnread, getCurrentEntry, getSwitcherEntries } from "./sidebar-mailbox-switcher-utils";
import type { SwitcherEntry } from "./sidebar-mailbox-switcher-utils";
import { ProviderChip } from "./provider-chip";

function EntryAvatar({ entry, size }: { entry: SwitcherEntry; size: "xs" | "small" }) {
	if (!entry.mailbox) {
		const box = size === "xs" ? "h-7 w-7" : "h-9 w-9";
		return (
			<span className={cn(box, "flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent")} aria-hidden="true">
				<UsersRound className="h-4 w-4" />
			</span>
		);
	}
	return (
		<AccountAvatar
			name={entry.name}
			colorSeed={entry.address}
			hasAvatar={!!entry.mailbox.hasAvatar}
			avatarUrl={`/api/mailboxes/${entry.mailbox.id}/avatar`}
			size={size === "xs" ? "xs" : "small"}
		/>
	);
}

/**
 * Picks which inbox the mail lists show, from the top of the sidebar: every mailbox (the unified view)
 * or one of them, like the account switcher of a phone mail app. It writes the same list scope as the
 * avatar menu, so both stay in step.
 */
export function SidebarMailboxSwitcher() {
	const { t } = useLanguage();
	const scope = useOptionalListScope();
	const { mailboxes, setSelectedMailbox, isLoading } = useSelectedMailbox();
	const { minimal, mobile, mobileOpen, toggle } = useSidebar();
	const router = useRouter();
	const pathname = usePathname();
	const [open, setOpen] = useState(false);
	// Per-mailbox unread counts only matter while the menu is open.
	const { counts } = useMessageCounts(null, open);

	// Outside the mail views there is no list to narrow.
	if (!scope || isLoading || mailboxes.length === 0) return null;

	const entries = getSwitcherEntries(mailboxes, counts.mailboxes, t("account.allInboxes"));
	const current = getCurrentEntry(entries, scope.mailboxId);
	if (!current) return null;
	const subtitle = current.mailbox ? current.address : t("account.inboxes", { count: mailboxes.length });

	function choose(value: string) {
		const mailbox = mailboxes.find((item) => item.id === value) ?? null;
		// Picking a mailbox also makes it the composer's sender, as the avatar menu does.
		if (mailbox) setSelectedMailbox(mailbox);
		scope!.setMailboxScope(mailbox ? mailbox.id : null);
		// A route change closes the phone drawer; already on the inbox, close it here.
		if (pathname === "/inbox") {
			if (mobile && mobileOpen) toggle();
			return;
		}
		router.push("/inbox");
	}

	const triggerLabel = t("account.switchInbox", { name: current.name });
	const trigger = minimal ? (
		<button
			type="button"
			aria-label={triggerLabel}
			className="mx-auto mb-1 flex h-10 w-10 items-center justify-center rounded-full transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-2 motion-reduce:transition-none"
		>
			<EntryAvatar entry={current} size="xs" />
		</button>
	) : (
		<button
			type="button"
			aria-label={triggerLabel}
			className="group/switcher mb-3 ml-3 flex w-[calc(100%-0.75rem)] items-center gap-2.5 rounded-xl border border-line bg-surface-1 py-1.5 pl-1.5 pr-2.5 text-left transition-colors duration-150 ease-out-soft hover:border-line-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:border-line-strong data-[state=open]:bg-surface-2 motion-reduce:transition-none max-md:min-h-12"
		>
			<EntryAvatar entry={current} size="xs" />
			<span className="min-w-0 flex-1">
				<span className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-sm font-medium leading-5 text-ink">{current.name}</span>
					<ProviderChip provider={current.mailbox?.provider} />
				</span>
				<span className="block truncate font-mono text-[11px] leading-4 text-ink-muted">{subtitle}</span>
			</span>
			<ChevronDown className="h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150 group-data-[state=open]/switcher:rotate-180 motion-reduce:transition-none" />
		</button>
	);

	return (
		<DropdownMenu.Root open={open} onOpenChange={setOpen}>
			{minimal ? (
				<Tooltip label={current.name} placement="right" className="mx-auto">
					<DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
				</Tooltip>
			) : (
				<DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
			)}
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					align="start"
					side={minimal ? "right" : "bottom"}
					sideOffset={6}
					collisionPadding={8}
					className="z-[130] max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-[max(var(--radix-dropdown-menu-trigger-width),17rem)] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-neutral-200 bg-white p-1.5 shadow-lg"
				>
					<DropdownMenu.Label className="px-2.5 pb-1 pt-1.5 font-mono text-[11px] lowercase text-neutral-500">
						{`// ${t("account.inboxes", { count: mailboxes.length })}`}
					</DropdownMenu.Label>
					<DropdownMenu.RadioGroup value={current.value} onValueChange={choose}>
						{entries.map((entry) => (
							<DropdownMenu.RadioItem
								key={entry.value}
								value={entry.value}
								className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none transition-colors duration-100 data-[highlighted]:bg-neutral-100 motion-reduce:transition-none max-md:py-2.5"
							>
								<EntryAvatar entry={entry} size="small" />
								<span className="min-w-0 flex-1">
									<span className="flex items-center gap-1.5">
										<span className="truncate text-sm font-medium text-neutral-900">{entry.name}</span>
										<ProviderChip provider={entry.mailbox?.provider} />
										{entry.mailbox?.type === "shared" && (
											<UsersRound className="h-3.5 w-3.5 shrink-0 text-accent" role="img" aria-label={t("account.sharedInbox")} />
										)}
									</span>
									<span className="block truncate font-mono text-[11px] text-neutral-500">
										{entry.value === ALL_INBOXES_VALUE ? t("account.allInboxesHint") : entry.address}
									</span>
								</span>
								{entry.unread > 0 && (
									<span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-neutral-700" aria-label={t("account.unreadCount", { count: entry.unread })}>
										{formatUnread(entry.unread)}
									</span>
								)}
								<span className="flex h-4 w-4 shrink-0 items-center justify-center text-accent">
									<DropdownMenu.ItemIndicator>
										<Check className="h-4 w-4" />
									</DropdownMenu.ItemIndicator>
								</span>
							</DropdownMenu.RadioItem>
						))}
					</DropdownMenu.RadioGroup>
					<DropdownMenu.Separator className="my-1 h-px bg-neutral-100" />
					<DropdownMenu.Item
						onSelect={() => router.push("/settings/connected-accounts")}
						className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-neutral-700 outline-none transition-colors duration-100 data-[highlighted]:bg-neutral-100 motion-reduce:transition-none max-md:py-2.5"
					>
						<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-neutral-300 text-neutral-500" aria-hidden="true">
							<Plus className="h-4 w-4" />
						</span>
						{t("account.connectAccount")}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	);
}
