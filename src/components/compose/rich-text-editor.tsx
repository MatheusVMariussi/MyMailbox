"use client";

import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent, MouseEvent } from "react";
import {
	Bold,
	Italic,
	Link2,
	List,
	ListOrdered,
	Quote,
	RemoveFormatting,
	Strikethrough,
	Underline,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { EmailHtmlRenderer } from "@/components/messages/email-html-renderer";
import { sanitizeEmailHtml, sanitizeEditorHtml } from "@/lib/email/html";
import type { RichTextEditorProps, ToolbarCommand } from "./rich-text-editor-types";

const TOOLBAR_BUTTON = "rounded-md p-1.5 text-ink-muted transition-colors duration-150 ease-out-soft hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50";
const SHEET_TOOLBAR_BUTTON = "shrink-0 rounded-lg p-3 text-ink-muted transition-colors duration-150 ease-out-soft active:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50";

const COMMANDS: ToolbarCommand[] = [
	{ command: "bold", labelKey: "editor.bold", icon: Bold },
	{ command: "italic", labelKey: "editor.italic", icon: Italic },
	{ command: "underline", labelKey: "editor.underline", icon: Underline },
	{ command: "strikeThrough", labelKey: "editor.strikethrough", icon: Strikethrough },
	{ command: "insertUnorderedList", labelKey: "editor.bulletedList", icon: List },
	{ command: "insertOrderedList", labelKey: "editor.numberedList", icon: ListOrdered },
	{ command: "formatBlock", labelKey: "editor.quote", icon: Quote, value: "blockquote" },
];

/**
 * A small HTML editor built on contentEditable. It stays deliberately light:
 * inline styles, lists, quotes and links, with pasted content flattened to
 * text so a message never carries another site's markup.
 */
export function RichTextEditor({
	id,
	value,
	onChange,
	quotedHtml,
	disabled,
	placeholder,
	className,
	editableClassName,
	toolbarVisible = true,
	toolbarClassName,
	toolbarStart,
	toolbarEnd,
	footerContent,
	sheet = false,
	leadingContent,
	formatOpen = false,
	showPlaceholder = false,
}: RichTextEditorProps) {
	const { t } = useLanguage();
	const editorRef = useRef<HTMLDivElement | null>(null);
	const [active, setActive] = useState<Record<string, boolean>>({});
	const [linkOpen, setLinkOpen] = useState(false);
	const [linkUrl, setLinkUrl] = useState("");
	const [showQuoted, setShowQuoted] = useState(false);
	const savedRange = useRef<Range | null>(null);
	const lastEmitted = useRef<string | null>(null);

	// Keep the DOM in step with the value without resetting the caret on every keystroke.
	useEffect(() => {
		const element = editorRef.current;
		if (!element) return;
		if (lastEmitted.current !== null && value === lastEmitted.current) return;
		const safeValue = sanitizeEditorHtml(value);
		if (element.innerHTML !== safeValue) element.innerHTML = safeValue;
		lastEmitted.current = null;
	}, [value]);

	useEffect(() => {
		function refresh() {
			const element = editorRef.current;
			if (!element || !element.contains(document.activeElement)) return;
			const next: Record<string, boolean> = {};
			for (const item of COMMANDS) {
				if (item.command === "formatBlock") {
					next[item.command] = document.queryCommandValue("formatBlock").toLowerCase() === "blockquote";
				} else {
					next[item.command] = document.queryCommandState(item.command);
				}
			}
			setActive(next);
		}
		document.addEventListener("selectionchange", refresh);
		return () => document.removeEventListener("selectionchange", refresh);
	}, []);

	function emit() {
		// Export validated original resource addresses, never the blocked preview placeholders.
		const output = sanitizeEmailHtml(editorRef.current?.innerHTML ?? "", { forOutgoing: true }) ?? "";
		lastEmitted.current = output;
		onChange(output);
	}

	function run(command: string, commandValue?: string) {
		editorRef.current?.focus();
		if (command === "formatBlock" && active.formatBlock) {
			document.execCommand("formatBlock", false, "div");
		} else {
			document.execCommand(command, false, commandValue);
		}
		emit();
	}

	function openLink() {
		const selection = window.getSelection();
		savedRange.current = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
		setLinkUrl("");
		setLinkOpen(true);
	}

	function applyLink() {
		const url = linkUrl.trim();
		setLinkOpen(false);
		if (!url) return;
		const href = /^(https?:|mailto:)/i.test(url) ? url : `https://${url}`;
		editorRef.current?.focus();
		const selection = window.getSelection();
		if (savedRange.current && selection) {
			selection.removeAllRanges();
			selection.addRange(savedRange.current);
		}
		if (selection && selection.isCollapsed) {
			// The URL field is untrusted text: build the anchor with DOM APIs so it is never parsed as HTML.
			const anchor = document.createElement("a");
			anchor.setAttribute("href", href);
			anchor.textContent = href;
			document.execCommand("insertHTML", false, anchor.outerHTML);
		} else {
			document.execCommand("createLink", false, href);
		}
		emit();
	}

	function onPaste(event: ClipboardEvent<HTMLDivElement>) {
		event.preventDefault();
		const text = event.clipboardData.getData("text/plain");
		document.execCommand("insertText", false, text);
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
			event.preventDefault();
			openLink();
		}
	}

	// With nothing written yet, a tap on the empty area below the signature writes on the first line, above
	// it, where the browser would put the caret after the signature. A tap on the signature itself stays there.
	function onClick(event: MouseEvent<HTMLDivElement>) {
		const element = editorRef.current;
		const selection = window.getSelection();
		if (!showPlaceholder || !element || event.target !== element || !selection || !selection.isCollapsed) return;
		const range = document.createRange();
		range.setStart(element, 0);
		range.collapse(true);
		selection.removeAllRanges();
		selection.addRange(range);
	}

	// Opening the formatting row shortens the sheet's scroll area; keep the line being written in view.
	const sheetScrollRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const element = editorRef.current;
		const scroller = sheetScrollRef.current;
		const selection = window.getSelection();
		if (!sheet || !element || !scroller || !selection?.rangeCount || !element.contains(selection.focusNode)) return;
		const caret = selection.getRangeAt(0).getBoundingClientRect();
		const box = caret.height ? caret : (selection.focusNode instanceof Element ? selection.focusNode : selection.focusNode?.parentElement)?.getBoundingClientRect();
		if (!box) return;
		const bounds = scroller.getBoundingClientRect();
		if (box.bottom > bounds.bottom) scroller.scrollTop += box.bottom - bounds.bottom + 12;
		else if (box.top < bounds.top) scroller.scrollTop -= bounds.top - box.top + 12;
	}, [formatOpen, sheet]);

	// The phone sheet's formatting row takes thumbs, not a pointer: larger targets.
	const formatButtonClass = sheet ? SHEET_TOOLBAR_BUTTON : TOOLBAR_BUTTON;
	const formatButtons = (
		<>
		{COMMANDS.map((item) => (
			<Tooltip key={item.command} label={t(item.labelKey)}>
				<button
					type="button"
					aria-label={t(item.labelKey)}
					aria-pressed={!!active[item.command]}
					disabled={disabled}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => run(item.command, item.value)}
					className={cn(
						formatButtonClass,
						active[item.command] && "bg-surface-3 text-ink",
					)}
				>
					<item.icon className="h-4 w-4" />
				</button>
			</Tooltip>
		))}
		<Tooltip label={t("editor.insertLinkHint")}>
			<button
				type="button"
				aria-label={t("editor.insertLink")}
				disabled={disabled}
				onMouseDown={(event) => event.preventDefault()}
				onClick={openLink}
				className={formatButtonClass}
			>
				<Link2 className="h-4 w-4" />
			</button>
		</Tooltip>
		<Tooltip label={t("editor.clearFormatting")}>
			<button
				type="button"
				aria-label={t("editor.clearFormatting")}
				disabled={disabled}
				onMouseDown={(event) => event.preventDefault()}
				onClick={() => run("removeFormat")}
				className={formatButtonClass}
			>
				<RemoveFormatting className="h-4 w-4" />
			</button>
		</Tooltip>
		</>
	);

	const editable = (
		<div
			ref={editorRef}
			id={id}
			role="textbox"
			aria-multiline="true"
			aria-label={t("editor.messageBody")}
			contentEditable={!disabled}
			suppressContentEditableWarning
			data-placeholder={placeholder}
			onInput={emit}
			onBlur={emit}
			onPaste={onPaste}
			onKeyDown={onKeyDown}
			onClick={onClick}
			className={cn(
				"email-body max-w-none px-4 py-3 text-sm leading-relaxed text-ink outline-none",
				"min-h-32 grow shrink-0 empty:before:pointer-events-none empty:before:text-ink-muted empty:before:content-[attr(data-placeholder)]",
				// Over the first line, out of the flow, so the caret and the signature below stay where they are.
				showPlaceholder && "relative before:pointer-events-none before:absolute before:text-ink-muted before:content-[attr(data-placeholder)]",
				sheet && "text-base",
				disabled && "cursor-not-allowed opacity-60",
				editableClassName,
			)}
		/>
	);

	const quoted = quotedHtml && (
		<div className="shrink-0 px-4 pb-3">
			<button
				type="button"
				onClick={() => setShowQuoted((open) => !open)}
				aria-expanded={showQuoted}
				aria-label={showQuoted ? t("editor.hideQuoted") : t("editor.showQuoted")}
				className="rounded-full border border-line bg-surface-2 px-2 text-xs leading-5 text-ink-muted hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:px-3 max-md:leading-7"
				title={showQuoted ? t("editor.hideQuoted") : t("editor.showQuoted")}
			>
				•••
			</button>
			{showQuoted && (
				<EmailHtmlRenderer className="mt-2" html={quotedHtml} preserveLeadingQuote />
			)}
		</div>
	);

	const linkPopover = linkOpen && toolbarVisible && (
		<div
			className={cn(
				"absolute bottom-full z-10 mb-1 flex items-center gap-2 rounded-lg border border-line bg-surface-1 p-2 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.45)]",
				sheet ? "inset-x-2" : "left-2",
			)}
		>
			<input
				autoFocus
				value={linkUrl}
				onChange={(event) => setLinkUrl(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						applyLink();
					}
					if (event.key === "Escape") setLinkOpen(false);
				}}
				placeholder="https://example.com"
				aria-label={t("editor.insertLink")}
				type={sheet ? "url" : "text"}
				className={cn(
					"h-8 rounded-md border border-line bg-surface-2 px-2 font-mono text-[13px] text-ink outline-none placeholder:text-ink-muted focus:border-accent",
					// 16px on phones: iOS zooms into any smaller field.
					sheet ? "h-10 min-w-0 flex-1 text-base" : "w-64",
				)}
			/>
			<button type="button" onClick={applyLink} className={cn("rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700", sheet && "h-10 px-4 text-sm")}>
				{t("editor.apply")}
			</button>
		</div>
	);

	if (sheet) {
		// Phone sheet: one scroll for the fields, the body and the attachments, so a long message pushes
		// the fields away instead of being squeezed under them; the bar stays on the keyboard.
		return (
			<div className={cn("flex min-h-0 flex-1 flex-col", className)}>
				<div ref={sheetScrollRef} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
					{leadingContent}
					{editable}
					{quoted}
					{footerContent}
				</div>
				<div className="relative shrink-0 border-t border-line bg-surface-1">
					{formatOpen && (
						<div role="toolbar" aria-label={t("editor.formatting")} className="flex items-center gap-0.5 overflow-x-auto border-b border-line px-1.5 py-1 [scrollbar-width:none]">
							{formatButtons}
						</div>
					)}
					<div className={cn("flex items-center gap-1 px-1.5 py-1", toolbarClassName)}>
						{toolbarStart}
						{toolbarEnd}
					</div>
					{linkPopover}
				</div>
			</div>
		);
	}

	return (
		<div className={cn("flex min-h-0 flex-1 flex-col", className)}>
			<div className={cn("sticky top-0 z-10 flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line bg-surface-1 px-2 py-1 md:hidden", !toolbarVisible && "hidden")}>{formatButtons}</div>
			<div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
				{leadingContent}
				{editable}
				{quoted}
			</div>
			{footerContent}
			<div
				inert={!toolbarVisible}
				className="relative grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
				style={{ gridTemplateRows: toolbarVisible ? "1fr" : "0fr" }}
			>
				<div className="min-h-0 overflow-hidden">
					<div className={cn("relative flex items-center gap-0.5 max-md:gap-2 border-t border-line px-4 py-2.5 max-md:border-t-0", toolbarClassName)}>
						{toolbarStart}
						<div className="contents max-md:hidden">{formatButtons}</div>
						{toolbarEnd}
					</div>
				</div>
				{linkPopover}
			</div>
		</div>
	);
}
