"use client";

import Link from "next/link";
import { confirmDestructive, alertDialog } from "@/components/ui/confirm-dialog";
import { useRouter } from "next/navigation";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import { ChevronLeft, ChevronRight, ListFilter, Mail, MailOpen, Paperclip, Star, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { useMailSearch } from "@/components/mail-search/mail-search-context";
import { useSelectedMailbox } from "@/components/mailbox-provider";
import { usePageLoading } from "@/components/page-loading";
import { formatScheduledSendTime } from "./scheduled-send-utils";
import { useHasHover, useIsDesktop, useIsMobile } from "@/components/sidebar-mobile-utils";
import { useMessageCounts } from "@/hooks/use-message-counts";
import { useMessages } from "@/hooks/use-messages";
import type { BulkMessageAction } from "@/app/api/messages/bulk/types";
import type { Message } from "@/hooks/types";
import { setMessageDragData } from "@/lib/messages/drag-utils";
import { BulkMessageToolbar } from "./bulk-message-toolbar";
import { MessageListRefreshButton } from "./message-list-refresh-button";
import { PullToRefresh } from "./pull-to-refresh";
import { useMessageListRefresh } from "./use-message-list-refresh";
import { useMessageListState } from "./message-list-state";
import { getEmptyPageOffset } from "./page-offset";
import { SwipeableRow } from "./swipeable-row";
import { MessageRowActionSheet } from "./message-row-action-sheet";
import { getRowSwipeActions, supportsRowSheet } from "./message-row-action-sheet-utils";
import { useLongPress } from "./use-long-press";
import { MessageListRowActions } from "./message-list-row-actions";
import { dispatchMessageCountsDelta, toggleMessageStar } from "./message-list-row-actions-utils";
import { useMessageNavigation } from "./message-navigation";
import { rememberOpenedUnreadMessage } from "./message-detail-navigation-utils";
import { useConversationView } from "./use-conversation-view";
import { OpenedIndicator } from "./message-open-status";
import { MessageNotesPopover, NoteBadge } from "./message-notes-popover";
import type { MessageFolderConfig, MessageFolderPageProps, MessageListRowProps, RowMessageAction, SelectedMessage } from "./types";
import {
	formatMessageListTimestamp,
	getPageRange,
	getMessageParty,
	getMessagePartyClassName,
	getMessagePreview,
	getUnreadFlipCount,
	isMessageListRowUnread,
	formatEmailPageTitle,
	getMailboxAddress,
	runBulkMessageAction,
	emptyMessageFolder,
} from "./utils";
import {
	getEmptyFolderConfirm,
	getEmptyFolderLabel,
	offersEmptyFolder,
	getPermanentDeleteFolderLabel,
	getPermanentDeleteConfirmText,
	PartialDeleteError,
	supportsPermanentDelete,
} from "@/lib/messages/permanent-delete-utils";
import clsx from "clsx";
import { DueFollowUps } from "@/components/follow-ups/due-follow-ups";
import { LabelChips } from "@/components/labels/label-chips";
import { useListScope } from "@/components/list-scope-provider";
import { ProjectDot } from "@/components/projects/project-dot";
import { useProjects } from "@/components/projects/use-projects";
import { sumLabelCounts } from "@/lib/labels/group-utils";
import { useScopeLabels } from "./use-scope-labels";
import { ListEmptyState } from "./list-empty-state";
import { useListKeyboard } from "./use-list-keyboard";
import { toPathSegment } from "./reading-pane-utils";
import { applyRowSelection, getSelectionRange, isRangeSelectEvent, reconcileSelection, toSelectedRow } from "./message-selection-utils";
import { useHotkeys } from "@/components/shortcuts/use-hotkeys";
import { useShortcutsActive } from "@/components/shortcuts/shortcuts-enabled-context";
import { getUserTimeZone, zonedDateFields } from "@/lib/time/utils";
import { moveMessagesToCategory } from "@/lib/promotions/move-client";
import { cn } from "@/lib/utils";
import { canMoveCategory, categoryChipOf, moveTargetsFor, type MoveTarget } from "@/lib/promotions/move-utils";
import { isMessageCategory } from "@/lib/promotions/classify-utils";
import { hasActivePromotions, hasCategoryTabs, mergeUnreadDeltas, negateUnreadDeltas, unreadDeltas, type UnreadDeltas } from "@/lib/promotions/ui-utils";
import { CategoryTabs } from "./category-tabs";
import { MailboxSourceBar, MailboxSourceChip } from "@/components/mailbox-source-chip";

const pageSize = 25;

function supportsRowActions(folder: MessageFolderConfig["folder"]): boolean {
	return folder === "inbox" || folder === "promotions" || folder === "transactions" || folder === "snoozed" || folder === "archived" || folder === "spam" || folder === "trash";
}

/** Whether the action takes the row out of the folder that is on screen. A label view keeps archived and inbox mail. */
function removesMessageFromFolder(config: MessageFolderConfig, action: RowMessageAction, labelId?: string): boolean {
	if (action === "trash" || action === "spam") return true;
	if (action === "label") return false;
	if (action === "unlabel") return !!config.labelId && config.labelId === labelId;
	// "Move to" a label adds it and takes received, spam and trashed mail out of where it was.
	if (action === "move") return !config.labelId && ["inbox", "promotions", "transactions", "snoozed", "spam", "trash"].includes(config.folder);
	if (config.labelId) return action === "delete";
	if (action === "archive") return true;
	if (action === "inbox") {
		return config.folder === "archived" || config.folder === "spam" || config.folder === "trash";
	}
	if (action === "delete") return config.folder === "trash" || config.folder === "spam";
	return false;
}

function getRowMessageIds(message: Message): string[] {
	return message.threadMessageIds ?? [message.id];
}

/** Whether the browser is still showing this message in this folder's reader. */
function isCurrentMessageRoute(hrefPrefix: string, messageId: string): boolean {
	if (typeof window === "undefined") return false;
	const pathname = window.location.pathname.replace(/\/+$/, "");
	const prefix = hrefPrefix.replace(/\/+$/, "");
	return pathname === `${prefix}/${encodeURIComponent(messageId)}`;
}

let todayCacheZone = "";
let todayCacheValue = "";
let todayCacheExpiresAt = 0;

function getTodayKey(): string {
	const zone = getUserTimeZone();
	const now = Date.now();
	if (todayCacheZone !== zone || now >= todayCacheExpiresAt) {
		todayCacheZone = zone;
		todayCacheExpiresAt = now + 60_000;
		todayCacheValue = zonedDateFields(new Date(now), zone).toISOString().slice(0, 10);
	}
	return todayCacheValue;
}

function MessageListRowComponent({
	message,
	config,
	selected,
	active = false,
	opening = false,
	compact = false,
	currentAccountName,
	onSelectedChange,
	onMessageAction,
	onOpening,
	onSnoozeChange,
	showCompactRowActions = false,
	dragMessageIds,
	todayKey,
	promotionMode,
	canMovePromotions = false,
	labelsById,
	project,
	cursor = false,
	selectionMode = false,
	sourceMailbox = null,
	showSourceBar = false,
}: MessageListRowProps) {
	const { t } = useLanguage();
	const Icon = config.icon;
	const [read, setRead] = useState(message.read);
	const [threadUnread, setThreadUnread] = useState(message.threadUnread);
	const [starred, setStarred] = useState(message.starred);
	// Follow server updates to each flag independently, keeping local optimistic values otherwise.
	const [prevFlags, setPrevFlags] = useState({ read: message.read, threadUnread: message.threadUnread, starred: message.starred });
	if (message.read !== prevFlags.read || message.threadUnread !== prevFlags.threadUnread || message.starred !== prevFlags.starred) {
		setPrevFlags({ read: message.read, threadUnread: message.threadUnread, starred: message.starred });
		if (message.read !== prevFlags.read) setRead(message.read);
		if (message.threadUnread !== prevFlags.threadUnread) setThreadUnread(message.threadUnread);
		if (message.starred !== prevFlags.starred) setStarred(message.starred);
	}
	const rowMessage = useMemo(
		() => ({ ...message, read, starred, threadUnread }),
		[message, read, starred, threadUnread],
	);
	const unread = isMessageListRowUnread(rowMessage);
	const draggable = config.folder === "inbox" && message.direction === "inbound";
	const party = getMessageParty(rowMessage, config.folder, currentAccountName, t);
	const preview = getMessagePreview(rowMessage, config.folder, t);
	const href = `${config.hrefPrefix}/${message.id}`;
	const navigation = useMessageNavigation(href, rowMessage);

	// Which folder counts a read flip on this row moves; see unreadDeltas.
	const rowDeltas = useCallback((flip: number) => unreadDeltas({ folder: config.folder, labelId: config.labelId, mode: promotionMode, category: message.category }, flip), [config.folder, config.labelId, promotionMode, message.category]);

	const runRowAction = useCallback(async (action: RowMessageAction, labelId?: string) => {
		const previousRead = read;
		const previousThreadUnread = threadUnread;
		const unreadDelta = action !== "read" && action !== "unread"
			? null
			: rowDeltas(getUnreadFlipCount(rowMessage, action === "read") * (action === "read" ? -1 : 1));
		if (action === "read") setRead(true);
		if (action === "unread") setRead(false);
		// Grouped rows derive their unread styling from the thread count, so it must change with the row.
		if (message.threadMessageIds) {
			if (action === "read") setThreadUnread(0);
			if (action === "unread") setThreadUnread(message.threadMessageIds.length);
		}
		if (unreadDelta) dispatchMessageCountsDelta(unreadDelta);
		try {
			await onMessageAction(message.id, action, labelId);
		} catch (error) {
			if (action === "read" || action === "unread") {
				setRead(previousRead);
				setThreadUnread(previousThreadUnread);
				if (unreadDelta) dispatchMessageCountsDelta(negateUnreadDeltas(unreadDelta)!);
			}
			throw error;
		}
	}, [message.id, message.threadMessageIds, onMessageAction, read, rowDeltas, rowMessage, threadUnread]);

	const categoryTargets = useMemo(() => (canMovePromotions ? moveTargetsFor(message.category) : undefined), [canMovePromotions, message.category]);
	const moveToCategory = useCallback((target: MoveTarget) => {
		void moveMessagesToCategory({ messageIds: getRowMessageIds(message), target, mailboxId: message.mailboxId, senderAddress: message.senderAddress });
	}, [message]);
	const chipCategory = categoryChipOf({ folder: config.folder, labelId: config.labelId, mode: promotionMode, category: message.category });
	const promotionChip = chipCategory
		? <span className={cn("ms-2 inline-flex shrink-0 items-center rounded-md px-1.5 text-[11px] font-medium leading-5 ring-1 ring-inset", chipCategory === "promotions" ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-emerald-50 text-emerald-800 ring-emerald-200")}>{t(chipCategory === "promotions" ? "promotions.chip" : "transactions.chip")}</span>
		: null;

	// Every list swipes, following the message's own status (see getRowSwipeActions).
	const swipe = compact ? getRowSwipeActions(config.folder, { status: message.status, direction: message.direction, snoozed: !!message.snoozedUntil }) : null;
	// Phones have no hover rail, so holding a row opens every action for it in a bottom sheet.
	const [sheetOpen, setSheetOpen] = useState(false);
	const [sheetMounted, setSheetMounted] = useState(false);
	const openSheet = useCallback(() => {
		setSheetMounted(true);
		setSheetOpen(true);
	}, []);
	const longPress = useLongPress(openSheet, compact && supportsRowSheet(config.folder, message.status));
	// With a selection going, a tap on a phone toggles the row (as the checkbox does) instead of opening it.
	const touchTap = useRef(false);
	const toggleStar = useCallback(() => {
		void toggleMessageStar(message.id, !starred).then((result) => setStarred(result.starred)).catch(() => alertDialog(t("message.error.star")));
	}, [message.id, starred, t]);
	// Shift+click (or Shift+Space) on a checkbox extends the selection from the last row toggled.
	const changeSelected = (event: ChangeEvent<HTMLInputElement>) => onSelectedChange(message.id, event.target.checked, isRangeSelectEvent(event.nativeEvent));
	// Shift+mousedown would also stretch the page's text selection over the rows in between.
	const keepTextSelection = (event: MouseEvent<HTMLInputElement>) => {
		if (event.shiftKey) event.preventDefault();
	};

	function onMessageNavigate(event: MouseEvent<HTMLAnchorElement>) {
		if (selectionMode && touchTap.current) {
			event.preventDefault();
			onSelectedChange(message.id, !selected);
			return;
		}
		const plainClick = !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
		if (plainClick) onOpening?.(message.id);
		if (!read && plainClick) {
			rememberOpenedUnreadMessage(message.id);
			const previousThreadUnread = threadUnread;
			setRead(true);
			if (previousThreadUnread !== undefined) setThreadUnread(Math.max(0, previousThreadUnread - 1));
			const openDelta = message.direction === "inbound" ? rowDeltas(-1) : null;
			if (openDelta) dispatchMessageCountsDelta(openDelta);
			void runBulkMessageAction([message.id], "read", false, undefined, { undo: false }).catch(() => {
				setRead(false);
				setThreadUnread(previousThreadUnread);
				if (openDelta) dispatchMessageCountsDelta(negateUnreadDeltas(openDelta)!);
			});
		}
		navigation.onNavigate(event, !read);
	}

	if (compact) {
		const highlighted = active || opening;
		const showCheckbox = selectionMode || selected;
		const timestamp = message.scheduledAt ? formatScheduledSendTime(message.scheduledAt, t) : formatMessageListTimestamp(message.createdAt, todayKey);
		const compactRow = (
			<div
				role={swipe ? undefined : "listitem"}
				data-message-row={message.id}
				{...longPress}
				onPointerDownCapture={(event) => {
					touchTap.current = event.pointerType !== "mouse";
				}}
				className={clsx(
					"group relative flex gap-2.5 py-2.5 pl-3 pr-3 transition-colors duration-150 ease-out-soft motion-reduce:transition-none",
					// Holding a row must not select its text or open the browser's link preview.
					longPress && "select-none [-webkit-touch-callout:none]",
					sheetOpen && "bg-neutral-50",
					highlighted
						? "bg-accent-soft"
						: selected
							? "bg-accent-soft/50"
							// neutral-50 is surface-2 in both themes; the hover rail paints the same surface behind its buttons.
							: "hover:bg-neutral-50 focus-within:bg-neutral-50",
					cursor && !highlighted && "bg-neutral-50 ring-1 ring-inset ring-accent",
					draggable && "cursor-grab active:cursor-grabbing",
				)}
				draggable={draggable}
				onDragStart={(event) => {
					if (!draggable) return;
					setMessageDragData(event.dataTransfer, { messageIds: dragMessageIds ?? message.threadMessageIds ?? [message.id] });
				}}
			>
				{highlighted && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
				{/* The open row's edge belongs to the accent bar; every other row of a mixed list shows its mailbox's colour. */}
				{showSourceBar && !highlighted && <MailboxSourceBar mailbox={sourceMailbox} className="left-1" />}
				{/* The project dot holds the leading slot; the checkbox takes it over on hover, focus and in selection mode.
				    Without hover (phones) the checkbox always shows, with a 40px hit area, and the dot sits by the sender. */}
				<label className="relative z-10 mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center [@media(hover:none)]:-mx-2.5 [@media(hover:none)]:-mb-2.5 [@media(hover:none)]:-mt-2 [@media(hover:none)]:box-content [@media(hover:none)]:h-5 [@media(hover:none)]:w-5 [@media(hover:none)]:p-2.5">
					{project && (
						<ProjectDot
							name={project.name}
							color={project.color}
							className={clsx("transition-opacity duration-150 motion-reduce:transition-none [@media(hover:none)]:hidden", showCheckbox ? "opacity-0" : "group-hover:opacity-0 group-focus-within:opacity-0")}
						/>
					)}
					<Checkbox
						checked={selected}
						onChange={changeSelected}
						onMouseDown={keepTextSelection}
						className={clsx(
							"absolute inset-0 h-4 w-4 rounded border-line-strong transition-opacity duration-150 focus-visible:opacity-100 motion-reduce:transition-none [@media(hover:none)]:static [@media(hover:none)]:h-5 [@media(hover:none)]:w-5",
							showCheckbox ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
						)}
						aria-label={t("list.selectFrom", { sender: party })}
					/>
				</label>
				<Link
					href={href}
					onClick={config.folder === "drafts" ? undefined : onMessageNavigate}
					onPointerEnter={config.folder === "drafts" ? undefined : navigation.prefetch}
					onPointerLeave={config.folder === "drafts" ? undefined : navigation.cancelPrefetch}
					onFocus={config.folder === "drafts" ? undefined : navigation.prefetch}
					onBlur={config.folder === "drafts" ? undefined : navigation.cancelPrefetch}
					onTouchStart={config.folder === "drafts" ? undefined : navigation.prefetchNow}
					aria-current={active ? "true" : undefined}
					className="min-w-0 flex-1 rounded-sm focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
				>
					<span className="flex min-w-0 items-center gap-2">
						<span className={clsx("min-w-0 text-sm leading-5", getMessagePartyClassName(rowMessage, config.folder))}>
							{unread && <span className="sr-only">{t("list.unread")} </span>}
							{party}
						</span>
						{project && <ProjectDot name={project.name} color={project.color} className="hidden [@media(hover:none)]:inline-block" />}
						{(message.threadCount ?? 1) > 1 && (
							<span className="shrink-0 rounded bg-surface-3 px-1 font-mono text-[10px] leading-4 text-ink-muted tabular-nums" aria-label={t("list.threadCount", { count: message.threadCount ?? 1 })}>{message.threadCount}</span>
						)}
						<NoteBadge count={message.noteCount} className="shrink-0" />
						{promotionChip}
						<MailboxSourceChip mailbox={sourceMailbox} className="ms-2" />
						<span className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
							{message.hasAttachments && <Paperclip className="h-3.5 w-3.5 text-ink-muted" role="img" aria-label={t("list.hasAttachments")} />}
							{starred && <Star className="h-3.5 w-3.5 fill-warm text-warm" role="img" aria-label={t("list.starred")} />}
							<time dateTime={message.createdAt} className={clsx("font-mono text-[11px] leading-5 tabular-nums", unread ? "font-medium text-ink" : "text-ink-muted")}>
								<OpenedIndicator count={message.openCount} />
								{timestamp}
							</time>
						</span>
					</span>
					<span className="mt-0.5 flex min-w-0 items-center gap-2">
						<span className={clsx("min-w-0 truncate text-[13px] leading-5", unread ? "font-semibold text-ink" : "text-ink-soft")}>
							{message.subject ?? t("list.noSubject")}
						</span>
						{labelsById && <LabelChips labelIds={message.labelIds} labelsById={labelsById} exclude={config.labelId} className="min-w-0 max-w-[50%] shrink" />}
					</span>
					<span className="mt-0.5 block truncate text-xs leading-5 text-ink-muted">
						{preview}
					</span>
				</Link>
				{showCompactRowActions && supportsRowActions(config.folder) && message.direction === "inbound" && (
					<MessageListRowActions
						message={rowMessage}
						folder={config.folder}
						labelId={config.labelId}
						onAction={runRowAction}
						compact
						active={highlighted}
						onSnoozeChange={onSnoozeChange}
						categoryTargets={categoryTargets}
						onCategoryMove={moveToCategory}
					/>
				)}
			</div>
		);
		const sheet = sheetMounted && (
			<MessageRowActionSheet
				open={sheetOpen}
				onOpenChange={setSheetOpen}
				message={rowMessage}
				party={party}
				onAction={runRowAction}
				onToggleStar={toggleStar}
				onSelect={() => onSelectedChange(message.id, true)}
				onSnoozeChange={onSnoozeChange}
				categoryTargets={categoryTargets}
				onCategoryMove={moveToCategory}
			/>
		);
		if (!swipe) return <>{compactRow}{sheet}</>;
		return (
			<>
				<SwipeableRow
					role="listitem"
					startAction={swipe.readToggle ? {
						label: read ? t("list.markUnread") : t("list.markRead"),
						icon: read ? Mail : MailOpen,
						className: "bg-blue-600",
						onTrigger: () => void runRowAction(read ? "unread" : "read").catch(() => undefined),
					} : null}
					endAction={swipe.trash ? {
						label: t("common.delete"),
						icon: Trash2,
						className: "bg-red-600",
						onTrigger: () => void runRowAction("trash").catch(() => undefined),
					} : null}
				>
					{compactRow}
				</SwipeableRow>
				{sheet}
			</>
		);
	}

	// The full-width list (reading pane off): one line per conversation, Gmail-style.
	const className = clsx(
		"group relative grid min-h-11 w-full grid-cols-[24px_32px_minmax(160px,80px)_1fr_auto] items-center gap-3 px-6 text-left text-sm transition-colors duration-150 ease-out-soft hover:z-10 hover:bg-surface-2 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-inset has-[a:focus-visible]:ring-accent motion-reduce:transition-none",
		active || opening ? "bg-accent-soft" : selected ? "bg-accent-soft/50" : cursor && "bg-surface-2 ring-1 ring-inset ring-accent",
		draggable && "cursor-grab active:cursor-grabbing",
	);
	const content = (
		<>
			{showSourceBar && <MailboxSourceBar mailbox={sourceMailbox} className="left-2" />}
			{config.folder === "inbox" && message.direction === "inbound" && (
				<Tooltip label={starred ? t("list.starred") : t("list.notStarred")}>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="relative z-10"
						onClick={() => {
							void toggleMessageStar(message.id, !starred).then((result) => setStarred(result.starred)).catch(() => alertDialog(t("message.error.star")));
						}}
						aria-label={t("message.star")}
						aria-pressed={starred}
					>
						<Icon className={`h-4 w-4 ${starred ? "fill-warm text-warm" : "text-ink-muted/60"}`} />
					</Button>
				</Tooltip>
			)}
			{(config.folder !== "inbox" || message.direction !== "inbound") && (
				<Icon className="h-4 w-4 text-ink-muted/60" />
			)}
			<span className={getMessagePartyClassName(rowMessage, config.folder)}>
				{project && <ProjectDot name={project.name} color={project.color} className="me-1.5 align-middle" />}
				{unread && <span className="sr-only">{t("list.unread")} </span>}
				{party}

				{(message.threadCount ?? 1) > 1 && (
					<span className="ml-2 rounded bg-surface-3 px-1 font-mono text-[10px] leading-4 text-ink-muted tabular-nums" aria-label={t("list.threadCount", { count: message.threadCount ?? 1 })}>{message.threadCount}</span>
				)}
			</span>
			<span className="flex min-w-0 items-center text-ink-soft">
				{/* A fixed slot keeps every subject aligned, with or without notes. */}
				<span className="w-11 shrink-0">
					{message.noteCount ? <MessageNotesPopover messageId={message.id} count={message.noteCount} preview={message.notePreview} /> : null}
				</span>
				{labelsById && <LabelChips labelIds={message.labelIds} labelsById={labelsById} exclude={config.labelId} className="mr-2 max-w-[45%]" />}
				<Link
					href={href}
					onClick={config.folder === "drafts" ? undefined : onMessageNavigate}
					onPointerEnter={config.folder === "drafts" ? undefined : navigation.prefetch}
					onPointerLeave={config.folder === "drafts" ? undefined : navigation.cancelPrefetch}
					onFocus={config.folder === "drafts" ? undefined : navigation.prefetch}
					onBlur={config.folder === "drafts" ? undefined : navigation.cancelPrefetch}
					onTouchStart={config.folder === "drafts" ? undefined : navigation.prefetchNow}
					aria-current={active ? "true" : undefined}
					className="min-w-0 truncate focus-visible:outline-none after:absolute after:inset-0"
				>
					<span className={unread ? "font-semibold text-ink" : ""}>
						{rowMessage.subject ?? t("list.noSubject")}
					</span>
					<span className="text-ink-muted"> - {getMessagePreview(rowMessage, config.folder, t)}</span>
				</Link>
				{promotionChip}
				<MailboxSourceChip mailbox={sourceMailbox} className="ms-2" />
				{message.hasAttachments && <Paperclip className="ml-2 h-3.5 w-3.5 shrink-0 text-ink-muted" role="img" aria-label={t("list.hasAttachments")} />}
			</span>
			<time
				dateTime={message.createdAt}
				className={clsx("min-w-[96px] whitespace-nowrap text-right font-mono text-[11px] tabular-nums group-hover:opacity-0", unread ? "font-medium text-ink" : "text-ink-muted")}
			>
				<OpenedIndicator count={message.openCount} />
				{message.scheduledAt ? formatScheduledSendTime(message.scheduledAt, t) : formatMessageListTimestamp(message.createdAt, todayKey)}
			</time>
		</>
	);

	if (config.folder === "drafts") {
		return (
			<div role="listitem" data-message-row={message.id} className={className}>
				<Checkbox
					checked={selected}
					onChange={changeSelected}
					onMouseDown={keepTextSelection}
					className="relative z-10 h-4 w-4 rounded border-line-strong"
					aria-label={t("list.selectMessage")}
				/>
				{content}
			</div>
		);
	}

	return (
		<div
			role="listitem"
			data-message-row={message.id}
			className={className}
			draggable={draggable}
			onDragStart={(event) => {
				if (!draggable) return;
				setMessageDragData(event.dataTransfer, { messageIds: dragMessageIds ?? message.threadMessageIds ?? [message.id] });
			}}
		>
			<Checkbox
				checked={selected}
				onChange={changeSelected}
				onMouseDown={keepTextSelection}
				className="relative z-10 h-4 w-4 rounded border-line-strong"
				aria-label={t("list.selectFrom", { sender: party })}
			/>
			{content}
			{supportsRowActions(config.folder) && message.direction === "inbound" && (
				<MessageListRowActions
					message={rowMessage}
					folder={config.folder}
					labelId={config.labelId}
					onAction={runRowAction}
					onSnoozeChange={onSnoozeChange}
					categoryTargets={categoryTargets}
					onCategoryMove={moveToCategory}
				/>
			)}
		</div>
	);
}

const MessageListRow = memo(MessageListRowComponent);

export function MessageFolderPage({
	config,
	compact = false,
	selectedMessageId,
}: MessageFolderPageProps) {
	const { t } = useLanguage();
	const { query } = useMailSearch();
	// A search spans every folder (the list asks with scope=search), so the page is about its results, not the folder.
	const isSearching = !!query.trim();
	const title = isSearching ? t("search.results") : config.titleKey ? t(config.titleKey) : config.title;
	const { selectedMailbox, mailboxes: accessibleMailboxes } = useSelectedMailbox();
	// What the list shows: every accessible mailbox by default, or one; optionally one project.
	const scope = useListScope();
	const mailboxesLoading = scope.isLoading;
	const router = useRouter();
	const isMobile = useIsMobile();
	const isDesktop = useIsDesktop();
	const hasHover = useHasHover();
	const compactRowActions = compact && isDesktop && hasHover;
	// Row actions can resolve after the reader has moved. Compare against the
	// message that is open now, not the one that was open when the request began.
	const selectedMessageIdRef = useRef(selectedMessageId);
	const listState = useMessageListState();

	useLayoutEffect(() => {
		selectedMessageIdRef.current = selectedMessageId;
	}, [selectedMessageId]);
	const usesSharedListState = listState !== null;
	const [internalOffset, setInternalOffset] = useState(0);
	const [internalSelectedMessages, setInternalSelectedMessages] = useState<SelectedMessage[]>([]);
	const [internalUnreadOnly, setInternalUnreadOnly] = useState(false);
	const [pendingBulkAction, setPendingBulkAction] = useState(false);
	const [emptyingFolder, setEmptyingFolder] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [openingMessageId, setOpeningMessageId] = useState<string | null>(null);
	const openingTimer = useRef<number | null>(null);
	const [conversationView] = useConversationView();
	const visibleOpeningMessageId = openingMessageId === selectedMessageId ? null : openingMessageId;
	const todayKey = getTodayKey();

	useEffect(() => () => {
		if (openingTimer.current) window.clearTimeout(openingTimer.current);
	}, []);

	const markMessageOpening = useCallback((messageId: string) => {
		setOpeningMessageId(messageId);
		if (openingTimer.current) window.clearTimeout(openingTimer.current);
		openingTimer.current = window.setTimeout(() => setOpeningMessageId(null), 3000);
	}, []);
	const grouped = conversationView && config.folder !== "drafts";
	const offset = listState?.offset ?? internalOffset;
	const setOffset = listState?.setOffset ?? setInternalOffset;
	const selectedMessages = listState?.selectedMessages ?? internalSelectedMessages;
	const setSelectedMessages = listState?.setSelectedMessages ?? setInternalSelectedMessages;
	const unreadOnly = listState?.unreadOnly ?? internalUnreadOnly;
	const setUnreadOnly = listState?.setUnreadOnly ?? setInternalUnreadOnly;
	const { messages, isLoading, total, limit, updateMessages, isRefused } = useMessages(config.folder, scope.mailboxId, {
		query,
		limit: pageSize,
		offset,
		read: unreadOnly ? "unread" : "all",
		group: grouped ? "thread" : undefined,
		projectId: scope.projectId,
	}, !mailboxesLoading, config.labelId);
	const { counts, isLoading: countsLoading } = useMessageCounts(scope.mailboxId, !mailboxesLoading, scope.projectId);
	const { labelsById } = useScopeLabels();
	const { projects } = useProjects();
	const projectsById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
	// In "All inboxes" a row says when it came from a connected account (Gmail).
	const mailboxById = useMemo(() => new Map(accessibleMailboxes.map((mailbox) => [mailbox.id, mailbox])), [accessibleMailboxes]);
	// Only a list that mixes mailboxes paints each row's mailbox colour: with one mailbox every row would match.
	const listsSeveralMailboxes = !scope.mailboxId && accessibleMailboxes.length > 1;
	const scopeProject = scope.projectId ? projectsById.get(scope.projectId) : undefined;
	const getPromotionMode = useCallback((message: Message): "show" | "separate" | undefined => counts.promotionModes?.[message.mailboxId ?? ""], [counts.promotionModes]);
	// Only received mail in Inbox or Promotions moves between them, in mailboxes with Promotions on that the user manages.
	const canMovePromotions = useCallback((message: Message) => (isMessageCategory(config.folder) || (config.folder === "inbox" && !config.labelId)) && canMoveCategory({
		mode: counts.promotionModes?.[message.mailboxId ?? ""],
		permission: accessibleMailboxes.find((mailbox) => mailbox.id === message.mailboxId)?.permission,
		direction: message.direction,
		status: message.status,
	}), [accessibleMailboxes, config.folder, config.labelId, counts.promotionModes]);
	// A category view with every mailbox off is empty by design; say so and point at the setting.
	const promotionsOff = isMessageCategory(config.folder) && !isSearching && !mailboxesLoading && !countsLoading && !hasActivePromotions(counts.promotionModes);
	// General · Promotions · Transactions: the Inbox and the category views share tabs once a mailbox in scope separates them.
	const categoryTab: MoveTarget | null = !config.labelId && !isSearching && (config.folder === "inbox" || isMessageCategory(config.folder)) && hasCategoryTabs(counts.promotionModes, scope.mailboxId ?? null)
		? (config.folder as MoveTarget)
		: null;
	usePageLoading(mailboxesLoading || isLoading, true);
	const headerIcons = config.headerIcons ?? [];
	const hasActiveFilters = isSearching;
	const folderCount = isSearching
		? undefined
		: config.labelId
			? sumLabelCounts(config.labelId, counts.labels)
			: counts.folders[config.folder];
	const titleTotal = folderCount?.total ?? total;
	const titleUnread = folderCount?.unread ?? 0;
	const mailboxAddress = getMailboxAddress(selectedMailbox);
	const currentAccountName = selectedMailbox?.displayName ?? selectedMailbox?.localPart;
	const pageRange = getPageRange(offset, messages.length, total);
	// The empty list says what it listed, as a shell command (`ls inbox`, `ls labels/clientes`).
	const emptyListPath = config.labelId ? `labels/${toPathSegment(config.title)}` : (config.hrefPrefix.replace(/^\/+/, "") || config.folder);
	const selectedIds = useMemo(
		() => selectedMessages.map((message) => message.id),
		[selectedMessages],
	);
	const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
	const shortcutsEnabled = useShortcutsActive();
	// `l` opens "Label as" and `v` opens "Move to" for the selection (the reader handles them for the open message).
	const [labelMenuRequest, setLabelMenuRequest] = useState<{ kind: "label" | "move"; key: number } | null>(null);
	const selectionShortcuts = useMemo(() => [
		{ key: "l", label: t("labels.labelAs"), category: "Actions" as const, action: () => setLabelMenuRequest({ kind: "label", key: Date.now() }) },
		{ key: "v", label: t("common.moveTo"), category: "Actions" as const, action: () => setLabelMenuRequest({ kind: "move", key: Date.now() }) },
	], [t]);
	// Beside the reading pane the selection bar lives in the pane and owns `l`/`v`; otherwise the list header does.
	const paneBeside = compact && isDesktop;
	useHotkeys(selectionShortcuts, { enabled: shortcutsEnabled && selectedIds.length > 0 && !paneBeside });
	const allVisibleSelected = messages.length > 0 && messages.every((message) => selectedIdSet.has(message.id));
	// In conversation view a row stands for every message of its thread in this
	// folder, so actions and drags carry all of them.
	const expandSelectedIds = useCallback(
		(ids: string[]) =>
			ids.flatMap((id) => getRowMessageIds(messages.find((message) => message.id === id) ?? { id } as Message)),
		[messages],
	);
	const selectedDragIds = useMemo(() => expandSelectedIds(selectedIds), [expandSelectedIds, selectedIds]);

	// A split-layout list keeps this state in MessageSplitLayout, which resets
	// it when the list view changes. Standalone lists (drafts) own it here.
	useEffect(() => {
		if (usesSharedListState) return;
		setOffset(0);
		setSelectedMessages([]);
	}, [usesSharedListState, query, scope.mailboxId, scope.projectId, config.folder, config.labelId, unreadOnly, grouped, setOffset, setSelectedMessages]);

	const previousOffset = useRef(offset);
	useEffect(() => {
		if (previousOffset.current === offset) return;
		previousOffset.current = offset;
		setSelectedMessages([]);
	}, [offset, setSelectedMessages]);

	useEffect(() => {
		const originalTitle = document.title;
		return () => {
			document.title = originalTitle;
		};
	}, []);

	useEffect(() => {
		if (mailboxesLoading) return;
		document.title = formatEmailPageTitle({
			location: title,
			inbox: config.folder === "inbox" && !config.labelId && !isSearching,
			total: titleTotal,
			unread: titleUnread,
			emailAddress: mailboxAddress,
		});
	}, [title, config.folder, config.labelId, isSearching, mailboxAddress, mailboxesLoading, titleTotal, titleUnread]);

	// Rows that left the list leave the selection; the others follow the list (read state, labels).
	useEffect(() => {
		if (isLoading) return;
		setSelectedMessages((current) => reconcileSelection(current, messages));
	}, [messages, isLoading, setSelectedMessages]);

	useEffect(() => {
		if (isLoading || messages.length > 0) return;
		const nextOffset = getEmptyPageOffset(offset, total, limit);
		if (nextOffset === null) return;
		setOffset(nextOffset);
	}, [isLoading, offset, messages.length, total, limit, setOffset]);

	// The last row whose checkbox was toggled; a Shift+click extends the selection from it.
	const selectionAnchor = useRef<string | null>(null);
	const updateSelectedMessage = useCallback((messageId: string, selected: boolean, extend = false) => {
		const ids = messages.map((message) => message.id);
		if (!ids.includes(messageId)) return;
		const rangeIds = new Set((extend && getSelectionRange(ids, selectionAnchor.current, messageId)) || [messageId]);
		selectionAnchor.current = messageId;
		const rows = messages.filter((message) => rangeIds.has(message.id)).map(toSelectedRow);
		setSelectedMessages((current) => applyRowSelection(current, rows, selected));
	}, [messages, setSelectedMessages]);

	const handleMessageAction = useCallback((messageId: string, action: RowMessageAction, labelId?: string) => {
		setActionError(null);
		const affectedIds = expandSelectedIds([messageId]);
		return runBulkMessageAction(affectedIds, action, action !== "read" && action !== "unread", labelId).then(() => {
			const currentSelectedMessageId = selectedMessageIdRef.current;
			if (!currentSelectedMessageId || !removesMessageFromFolder(config, action, labelId)) return;
			if (!affectedIds.includes(currentSelectedMessageId)) return;
			if (isCurrentMessageRoute(config.hrefPrefix, currentSelectedMessageId)) router.push(config.hrefPrefix);
		}).catch((error) => {
			setActionError(error instanceof PartialDeleteError ? t("actions.error.deleteSkipped") : t("actions.error.update"));
			throw error;
		});
	}, [config, expandSelectedIds, router, t]);

	const handleSnoozeChange = useCallback((messageId: string, snoozed: boolean) => {
		const currentSelectedMessageId = selectedMessageIdRef.current;
		if (!currentSelectedMessageId || messageId !== currentSelectedMessageId) return;
		const removesOpenMessage = snoozed
			? config.folder === "inbox" && !config.labelId
			: config.folder === "snoozed";
		if (removesOpenMessage && isCurrentMessageRoute(config.hrefPrefix, currentSelectedMessageId)) router.push(config.hrefPrefix);
	}, [config.folder, config.labelId, config.hrefPrefix, router]);

	function toggleAllVisible(selected: boolean) {
		const visibleIds = new Set(messages.map((message) => message.id));
		setSelectedMessages((current) => {
			if (!selected) {
				return current.filter((message) => !visibleIds.has(message.id));
			}

			const next = new Map(current.map((message) => [message.id, message]));
			for (const message of messages) {
				next.set(message.id, toSelectedRow(message));
			}
			return Array.from(next.values());
		});
	}

	// Emptying acts on the whole folder, never on search results.
	const permanentDeleteFolder = !isSearching && !config.labelId && supportsPermanentDelete(config.folder) ? config.folder : null;
	// The unified view empties the folder of every mailbox the user manages.
	const emptyTargets = scope.mailboxId
		? [scope.mailboxId]
		: accessibleMailboxes.filter((mailbox) => !mailbox.permission || mailbox.permission === "full_access").map((mailbox) => mailbox.id);
	async function emptyFolder() {
		if (!permanentDeleteFolder || emptyTargets.length === 0) return;
		if (!await confirmDestructive(getEmptyFolderConfirm(permanentDeleteFolder, t, emptyTargets.length))) return;
		setEmptyingFolder(true);
		try {
			for (const mailboxId of emptyTargets) await emptyMessageFolder(mailboxId, permanentDeleteFolder);
			setOffset(0);
		} catch (error) {
			console.error(error);
			void alertDialog(t("list.emptyFailed", { folder: getPermanentDeleteFolderLabel(permanentDeleteFolder, t) }));
		} finally {
			setEmptyingFolder(false);
		}
	}

	useEffect(() => {
		if (!actionError) return;
		const timer = setTimeout(() => setActionError(null), 6000);
		return () => clearTimeout(timer);
	}, [actionError]);

	async function runSelectedActionReportingErrors(action: BulkMessageAction, labelId?: string) {
		await runActionReportingErrors(selectedIds, action, labelId);
	}

	async function runActionReportingErrors(ids: string[], action: BulkMessageAction, labelId?: string) {
		setActionError(null);
		try {
			await runActionOn(ids, action, labelId);
		} catch (error) {
			setActionError(error instanceof PartialDeleteError ? t("actions.error.deleteSkipped") : t("actions.error.update"));
		}
	}

	/** Runs a bulk action on these rows (the selection, or the keyboard cursor's row). */
	async function runActionOn(rowIds: string[], action: BulkMessageAction, labelId?: string) {
		if (rowIds.length === 0) return;
		const idSet = new Set(rowIds);
		if (action === "delete") {
			const ids = expandSelectedIds(rowIds);
			if (!await confirmDestructive(getPermanentDeleteConfirmText(ids.length, t))) return;
		}

		setPendingBulkAction(true);
		const previousReadStates = new Map(messages
			.filter((message) => idSet.has(message.id))
			.map((message) => [message.id, { read: message.read, threadUnread: message.threadUnread }]));
		const previousSelectedRead = new Map(selectedMessages.map((message) => [message.id, message.read]));
		const readValue = action === "read" ? true : action === "unread" ? false : null;
		const countsDelta = readValue === null
			? null
			: messages
				.filter((message) => idSet.has(message.id))
				.reduce<UnreadDeltas | null>((total, message) => mergeUnreadDeltas(total, unreadDeltas(
					{ folder: config.folder, labelId: config.labelId, mode: getPromotionMode(message), category: message.category },
					getUnreadFlipCount(message, readValue) * (readValue ? -1 : 1),
				)), null);
		if (readValue !== null) {
			updateMessages((current) => current.map((message) =>
				idSet.has(message.id)
					? { ...message, read: readValue, ...(message.threadMessageIds ? { threadUnread: readValue ? 0 : message.threadMessageIds.length } : {}) }
					: message,
			));
			setSelectedMessages((current) => current.map((message) => (idSet.has(message.id) ? { ...message, read: readValue } : message)));
			if (countsDelta) dispatchMessageCountsDelta(countsDelta);
		}
		try {
			await runBulkMessageAction(expandSelectedIds(rowIds), action, true, labelId);
			setSelectedMessages((current) => current.filter((message) => !idSet.has(message.id)));
		} catch (error) {
			if (readValue !== null) {
				// Roll back only the fields this action optimistically changed, and only
				// on the rows it touched; another action must not be clobbered.
				updateMessages((current) => current.map((message) => {
					const previous = previousReadStates.get(message.id);
					if (!previous) return message;
					return {
						...message,
						read: previous.read,
						...(message.threadMessageIds ? { threadUnread: previous.threadUnread } : {}),
					};
				}));
				setSelectedMessages((current) => current.map((message) => {
					const previous = previousSelectedRead.get(message.id);
					return previous === undefined ? message : { ...message, read: previous };
				}));
				if (countsDelta) dispatchMessageCountsDelta(negateUnreadDeltas(countsDelta)!);
			}
			throw error;
		} finally {
			setPendingBulkAction(false);
		}
	}

	const cursorRowId = useListKeyboard({
		messages,
		config,
		selectedMessageId,
		selectedIds,
		selectedIdSet,
		paneBeside,
		enabled: shortcutsEnabled,
		navigate: (href) => router.push(href),
		runAction: (ids, action) => void runActionReportingErrors(ids, action),
		toggleSelected: updateSelectedMessage,
		updateMessages,
		onError: setActionError,
		t,
	});

	const listScrollRef = useRef<HTMLDivElement>(null);
	const reportRefreshFailure = useCallback(() => setActionError(t("list.refreshFailed")), [t]);
	const { refreshing, refresh } = useMessageListRefresh(reportRefreshFailure);
	const refreshButton = (
		<MessageListRefreshButton
			disabled={mailboxesLoading}
			refreshing={refreshing}
			onRefresh={() => void refresh()}
		/>
	);

	return (
		<div className="@container flex h-full min-h-0 flex-col">
			<div className={clsx("flex h-12 shrink-0 items-center gap-3 border-b border-line", compact ? "pl-3 pr-2" : "px-4.5 md:px-6")}>
				{selectedMessageId ? <h2 className="sr-only">{title}</h2> : <h1 className="sr-only">{title}</h1>}
				<div className="flex min-w-0 flex-1 items-center gap-2.5">
					<Tooltip label={t("list.selectAll")}>
						<Checkbox
							checked={allVisibleSelected}
							disabled={messages.length === 0}
							onChange={(event) => toggleAllVisible(event.target.checked)}
							className="h-4 w-4 rounded border-line-strong"
							aria-label={t("list.selectAll")}
						/>
					</Tooltip>
					{!compact && refreshButton}
					{selectedIds.length > 0 && !paneBeside ? (
						<BulkMessageToolbar
							selectedMessages={selectedMessages}
							onAction={runSelectedActionReportingErrors}
							onClearSelection={() => setSelectedMessages([])}
							pending={pendingBulkAction}
							folder={config.labelId ? undefined : config.folder}
							openMenu={labelMenuRequest}
						/>
					) : (
						(compact || isMobile) && (
							<span className="flex min-w-0 items-center gap-2">
								{/* With tabs, the active tab names the list. */}
								{!categoryTab && <p aria-hidden="true" className="min-w-0 truncate pl-0.5 font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</p>}
								{/* The project filter applies to every folder; say so where the list is named. */}
								{scopeProject && (
									<span className="inline-flex min-w-0 shrink items-center gap-1.5 rounded-md border border-line bg-surface-2 px-1.5 text-[11px] font-medium leading-[18px] text-ink-soft" data-list-project="">
										<ProjectDot name={scopeProject.name} color={scopeProject.color} className="h-1.5 w-1.5" />
										<span className="truncate">{scopeProject.name}</span>
									</span>
								)}
							</span>
						)
					)}
				</div>
				{(selectedIds.length === 0 || paneBeside) && (
					<div className="flex shrink-0 items-center gap-0.5 text-ink-muted">
						{/* A narrow list column drops the range before it would squeeze the title. */}
						<span className={clsx("mr-1.5 hidden whitespace-nowrap font-mono text-[11px] tabular-nums text-ink-muted", pageRange.total > 0 && (scopeProject ? "@[30rem]:inline" : "@[23rem]:inline"))}>
							{t("list.range", { start: pageRange.start, end: pageRange.end, total: pageRange.total })}
						</span>
						{compact && refreshButton}
						<Tooltip label={t("list.previousPage")}>
							<Button
								variant="ghost"
								size="sm"
								className="h-8 w-8 px-0 hover:bg-surface-2 hover:text-ink focus-visible:ring-accent focus-visible:ring-offset-0"
								disabled={offset === 0 || isLoading}
								onClick={() => setOffset(Math.max(offset - limit, 0))}
								aria-label={t("list.previousPage")}
							>
								<ChevronLeft className="h-4 w-4" />
							</Button>
						</Tooltip>
						<Tooltip label={t("list.nextPage")}>
							<Button
								variant="ghost"
								size="sm"
								className="h-8 w-8 px-0 hover:bg-surface-2 hover:text-ink focus-visible:ring-accent focus-visible:ring-offset-0"
								disabled={offset + messages.length >= total || isLoading}
								onClick={() => setOffset(offset + limit)}
								aria-label={t("list.nextPage")}
							>
								<ChevronRight className="h-4 w-4" />
							</Button>
						</Tooltip>
						{config.folder === "inbox" && (
							<Tooltip label={unreadOnly ? t("list.showingUnread") : t("list.showUnreadOnly")}>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={t("list.showUnreadOnly")}
									aria-pressed={unreadOnly}
									onClick={() => setUnreadOnly((current) => !current)}
									className={clsx("h-8 w-8 px-0 focus-visible:ring-accent focus-visible:ring-offset-0", unreadOnly ? "bg-accent-soft text-accent hover:bg-accent-soft" : "hover:bg-surface-2 hover:text-ink")}
								>
									<ListFilter className="h-4 w-4" />
								</Button>
							</Tooltip>
						)}
						{offersEmptyFolder(permanentDeleteFolder, selectedIds.length) && (
							<Tooltip label={getEmptyFolderLabel(permanentDeleteFolder, t)}>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={getEmptyFolderLabel(permanentDeleteFolder, t)}
									disabled={emptyingFolder || isLoading || total === 0}
									onClick={() => void emptyFolder()}
									className="gap-1.5 text-xs font-medium text-red-600 hover:text-red-700 focus-visible:ring-accent focus-visible:ring-offset-0"
								>
									<Trash2 className="h-4 w-4" />
									{!compact && <span className="max-md:hidden">{emptyingFolder ? t("list.emptying") : getEmptyFolderLabel(permanentDeleteFolder, t)}</span>}
								</Button>
							</Tooltip>
						)}
						{!compact && headerIcons.map((Icon, index) => (
							<Icon key={index} className="h-4 w-4" />
						))}
					</div>
				)}
			</div>

			{categoryTab && <CategoryTabs variant="strip" active={categoryTab} folders={counts.folders} className="max-md:hidden" />}

			{actionError && (
				<p role="alert" className="shrink-0 border-b border-red-100 bg-red-50 px-6 py-2 text-sm font-medium text-red-700">
					{actionError}
				</p>
			)}

			{/* Phones keep the last rows clear of the floating Compose button. */}
			<div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-stable max-md:pb-24">
				<PullToRefresh scrollRef={listScrollRef} onRefresh={refresh} refreshing={refreshing} disabled={mailboxesLoading} />
				{config.folder === "inbox" && !config.labelId && !isSearching && offset === 0 && !mailboxesLoading && <DueFollowUps mailboxId={scope.mailboxId ?? undefined} />}
				<div role="list" aria-label={title} className="divide-y divide-line">
					{messages.map((message) => (
						<MessageListRow
							key={message.id}
							message={message}
							config={config}
							selected={selectedIdSet.has(message.id)}
							active={message.id === selectedMessageId}
							opening={message.id === visibleOpeningMessageId}
							onOpening={markMessageOpening}
							compact={compact || isMobile}
							currentAccountName={currentAccountName}
							onSelectedChange={updateSelectedMessage}
							onMessageAction={handleMessageAction}
							onSnoozeChange={handleSnoozeChange}
							showCompactRowActions={compactRowActions}
							dragMessageIds={selectedIdSet.has(message.id) ? selectedDragIds : undefined}
							todayKey={todayKey}
							promotionMode={getPromotionMode(message)}
							canMovePromotions={canMovePromotions(message)}
							labelsById={labelsById}
							project={message.projectId ? projectsById.get(message.projectId) : undefined}
							cursor={message.id === cursorRowId}
							selectionMode={selectedIds.length > 0}
							sourceMailbox={scope.mailboxId ? null : mailboxById.get(message.mailboxId ?? "")}
							showSourceBar={listsSeveralMailboxes}
						/>
					))}
				</div>
				{!isLoading && messages.length === 0 && promotionsOff && (
					<p className="px-6 py-4 text-sm text-ink-muted">
						{t("folder.empty.promotionsOff")}{" "}
						<Link href="/settings/inbox" className="font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
							{t("folder.empty.promotionsOffLink")}
						</Link>
					</p>
				)}
				{!isLoading && messages.length === 0 && !promotionsOff && (
					<ListEmptyState
						command={isSearching ? `grep "${query.trim()}"` : `ls ${emptyListPath}`}
						result={isRefused ? t("list.empty.refused") : isSearching ? t("list.empty.noMatches") : t("list.empty.nothing")}
						message={isRefused ? t("search.invalid") : hasActiveFilters ? t("list.noMatch") : config.emptyTextKey ? t(config.emptyTextKey) : config.emptyText}
					/>
				)}
			</div>
			{categoryTab && <CategoryTabs variant="bar" active={categoryTab} folders={counts.folders} className="md:hidden" />}
		</div>
	);
}
