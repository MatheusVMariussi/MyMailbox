"use client";

import { useMemo, useState } from "react";
import { Archive, ArchiveRestore, ChevronDown, FolderInput, Inbox, Mail, MailOpen, MoreVertical, ShieldAlert, ShieldCheck, Tag, Trash2, Undo2, X } from "@/components/icons";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { LabelMenu } from "@/components/labels/label-menu";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { countSelectedLabels, getSelectionMailboxIds } from "./message-selection-utils";
import { useScopeLabels } from "./use-scope-labels";
import { Tooltip } from "@/components/ui/tooltip";
import { labelGroupsForMailboxes } from "@/lib/labels/group-utils";
import { supportsPermanentDelete } from "@/lib/messages/permanent-delete-utils";
import type { BulkMessageAction } from "@/app/api/messages/bulk/types";
import type { BulkMessageToolbarProps } from "./types";

const menuItemClass = "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-neutral-700 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-neutral-100";

export function BulkMessageToolbar({
	selectedMessages,
	hideSelectedCount = false,
	onAction,
	onClearSelection,
	pending,
	folder,
	openMenu,
}: BulkMessageToolbarProps) {
	const { t } = useLanguage();
	const [menu, setMenu] = useState<"label" | "move" | null>(null);
	// A keyboard shortcut (`l`, `v`) opens a menu by bumping the request key.
	const [handledRequest, setHandledRequest] = useState(openMenu?.key ?? 0);
	if (openMenu && openMenu.key !== handledRequest) {
		setHandledRequest(openMenu.key);
		setMenu(openMenu.kind);
	}
	const selectedCount = selectedMessages.length;
	const hasUnreadSelection = selectedMessages.some((message) => !message.read);
	// A label belongs to one mailbox: the menus offer only the names every selected message's mailbox has, and
	// the server applies, per message, the label of that name in the message's own mailbox.
	const { labels: scopeLabels, labelsById } = useScopeLabels();
	const mailboxIds = useMemo(() => getSelectionMailboxIds(selectedMessages), [selectedMessages]);
	const labels = useMemo(() => labelGroupsForMailboxes(scopeLabels, mailboxIds), [scopeLabels, mailboxIds]);
	const labelCounts = useMemo(() => countSelectedLabels(selectedMessages, labelsById), [selectedMessages, labelsById]);
	const emptyText = mailboxIds.length > 1 ? t("labels.noneShared") : undefined;
	// "Label as" checks a label every selected row has, and picking it then removes it.
	const labelState = (labelId: string) => {
		const name = labels.find((label) => label.id === labelId)?.name;
		const count = name ? labelCounts.get(name) ?? 0 : 0;
		return count === 0 ? false : count >= selectedCount ? true : "indeterminate" as const;
	};
	// In archived, spam and trash the usual button would be a no-op, so it becomes the way back to the inbox.
	const archive = folder === "archived"
		? { action: "inbox", label: t("common.unarchive"), Icon: ArchiveRestore }
		: { action: "archive", label: t("common.archive"), Icon: Archive };
	const spam = folder === "spam"
		? { action: "inbox", label: t("common.notSpam"), Icon: ShieldCheck }
		: { action: "spam", label: t("common.reportSpam"), Icon: ShieldAlert };
	const trash = folder === "trash"
		? { action: "inbox", label: t("common.restore"), Icon: Undo2 }
		: { action: "trash", label: t("common.delete"), Icon: Trash2 };
	// Trash and Spam also offer the irreversible delete; the page confirms before running it.
	const canDeleteForever = supportsPermanentDelete(folder);
	const moveOptions = [
		{ value: "inbox", label: t("navigation.inbox"), Icon: Inbox, hidden: folder === "inbox" || folder === "promotions" || folder === "transactions" },
		{ value: "archive", label: t("navigation.archived"), Icon: Archive, hidden: folder === "archived" },
		{ value: "spam", label: t("navigation.spam"), Icon: ShieldAlert, hidden: folder === "spam" },
		{ value: "trash", label: t("navigation.trash"), Icon: Trash2, hidden: folder === "trash" },
	].filter((option) => !option.hidden);
	return (
		<div className="flex min-w-0 items-center gap-2 text-neutral-600 w-full" data-bulk-toolbar="">
			{!hideSelectedCount && (
				<span className="mr-2 text-sm font-medium text-neutral-800">
					{t("common.selectedCount", { count: selectedCount })}
				</span>
			)}
			<span className="flex-1 md:hidden" />
			<Tooltip label={archive.label} className="max-md:hidden">
				<Button variant="ghost" size="sm" onClick={() => onAction(archive.action as BulkMessageAction)} disabled={pending} aria-label={archive.label}>
					<archive.Icon className="h-4 w-4" />
				</Button>
			</Tooltip>
			<Tooltip label={spam.label} className="max-md:hidden">
				<Button variant="ghost" size="sm" onClick={() => onAction(spam.action as BulkMessageAction)} disabled={pending} aria-label={spam.label}>
					<spam.Icon className="h-4 w-4" />
				</Button>
			</Tooltip>
			<Tooltip label={trash.label}>
				<Button variant="ghost" size="sm" onClick={() => onAction(trash.action as BulkMessageAction)} disabled={pending} aria-label={trash.label}>
					<trash.Icon className="h-4 w-4" />
				</Button>
			</Tooltip>
			{canDeleteForever && (
				<Tooltip label={t("common.deleteForever")}>
					<Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700" onClick={() => onAction("delete")} disabled={pending} aria-label={t("common.deleteForever")}>
						<Trash2 className="h-4 w-4" />
					</Button>
				</Tooltip>
			)}
			<Tooltip label={hasUnreadSelection ? t("common.markRead") : t("common.markUnread")}>
				<Button
					variant="ghost"
					size="sm"
					onClick={() => onAction(hasUnreadSelection ? "read" : "unread")}
					disabled={pending}
					aria-label={hasUnreadSelection ? t("common.markRead") : t("common.markUnread")}
				>
					{hasUnreadSelection ? <MailOpen className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
				</Button>
			</Tooltip>
			<span className="flex-1 max-md:hidden" />
			<LabelMenu
				mode="label"
				labels={labels}
				labelState={labelState}
				onPick={(labelId, add) => onAction(add ? "label" : "unlabel", labelId)}
				open={menu === "label"}
				onOpenChange={(open) => setMenu(open ? "label" : null)}
				emptyText={emptyText}
				disabled={pending}
				trigger={
					<Button variant="ghost" size="sm" className="max-md:hidden gap-1.5 bg-white text-xs font-medium text-neutral-700" disabled={pending} aria-label={t("labels.labelAs")} data-bulk-label-as="">
						<Tag className="h-4 w-4" />
						{t("labels.labelAs")}
						<ChevronDown className="h-3.5 w-3.5 text-neutral-500" />
					</Button>
				}
			/>
			<LabelMenu
				mode="move"
				labels={labels}
				onPick={(labelId) => onAction("move", labelId)}
				open={menu === "move"}
				onOpenChange={(open) => setMenu(open ? "move" : null)}
				emptyText={emptyText}
				disabled={pending}
				before={moveOptions.map(({ value, label, Icon }) => (
					<DropdownMenu.Item key={value} className={menuItemClass} onSelect={() => onAction(value as BulkMessageAction)}><Icon className="h-4 w-4" />{label}</DropdownMenu.Item>
				))}
				trigger={
					<Button variant="ghost" size="sm" className="max-md:hidden gap-1.5 bg-white text-xs font-medium text-neutral-700" disabled={pending} aria-label={t("common.moveSelected")} data-bulk-move-to="">
						<FolderInput className="h-4 w-4" />
						{t("common.moveTo")}
						<ChevronDown className="h-3.5 w-3.5 text-neutral-500" />
					</Button>
				}
			/>
			<Tooltip label={t("common.clearSelection")} className="max-md:hidden">
				<Button variant="ghost" size="sm" onClick={onClearSelection} disabled={pending} aria-label={t("common.clearSelection")}>
					<X className="h-4 w-4" />
				</Button>
			</Tooltip>
			<DropdownMenu.Root>
				<DropdownMenu.Trigger asChild>
					<Button variant="ghost" size="sm" className="md:hidden" disabled={pending} aria-label={t("common.moreActions")}>
						<MoreVertical className="h-4 w-4" />
					</Button>
				</DropdownMenu.Trigger>
				<DropdownMenu.Portal>
					<DropdownMenu.Content align="end" sideOffset={4} className="z-[130] min-w-44 rounded-xl border border-neutral-200 bg-white p-1 shadow-xl md:hidden">
						<DropdownMenu.Item className={menuItemClass} onSelect={() => onAction(archive.action as BulkMessageAction)}><archive.Icon className="h-4 w-4" />{archive.label}</DropdownMenu.Item>
						<DropdownMenu.Item className={menuItemClass} onSelect={() => onAction(spam.action as BulkMessageAction)}><spam.Icon className="h-4 w-4" />{spam.label}</DropdownMenu.Item>
						{canDeleteForever && (
							<DropdownMenu.Item className={`${menuItemClass} text-red-600`} onSelect={() => onAction("delete")}><Trash2 className="h-4 w-4" />{t("common.deleteForever")}</DropdownMenu.Item>
						)}
						<DropdownMenu.Separator className="my-1 h-px bg-neutral-100" />
						<DropdownMenu.Item className={menuItemClass} onSelect={onClearSelection}><X className="h-4 w-4" />{t("common.clearSelection")}</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Portal>
			</DropdownMenu.Root>
		</div>
	);
}
