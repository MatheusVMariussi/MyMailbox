import type { PermanentDeleteFolder } from "@/app/api/messages/bulk/types";
import { defaultTranslator, type Translator } from "../i18n/utils";

const folderLabelKeys = { trash: "navigation.trash", spam: "navigation.spam" } as const;

export function getPermanentDeleteFolderLabel(folder: PermanentDeleteFolder, t: Translator = defaultTranslator): string {
	return t(folderLabelKeys[folder]);
}

/** Whether the folder being viewed offers "Delete forever" and "Empty …". */
export function supportsPermanentDelete(folder: string | null | undefined): folder is PermanentDeleteFolder {
	return folder === "trash" || folder === "spam";
}

export function getEmptyFolderLabel(folder: PermanentDeleteFolder, t: Translator = defaultTranslator): string {
	return t("list.emptyFolder", { folder: getPermanentDeleteFolderLabel(folder, t) });
}

export function getPermanentDeleteConfirmText(count: number, t: Translator = defaultTranslator): string {
	return t("delete.confirm", { count });
}

/**
 * The confirmation for emptying Trash or Spam: named "Empty …", saying it takes what is not on this page,
 * and with no count, because the cached folder total (conversations, possibly stale) once announced 173
 * where the server emptied 296. From the unified view (`mailboxCount` above one) it empties that folder in
 * every mailbox the user manages, and the text says so.
 */
export function getEmptyFolderConfirm(folder: PermanentDeleteFolder, t: Translator = defaultTranslator, mailboxCount = 1): { title: string; message: string; confirmLabel: string } {
	const vars = { folder: getPermanentDeleteFolderLabel(folder, t), mailboxes: mailboxCount };
	return {
		title: t("empty.confirm.title", vars),
		message: mailboxCount > 1 ? t("empty.confirm.everyMailbox", vars) : t("empty.confirm.body", vars),
		confirmLabel: getEmptyFolderLabel(folder, t),
	};
}

/** "Empty …" sits next to the select-all box; while rows are selected it is hidden, so a delete means the selection. */
export function offersEmptyFolder(folder: PermanentDeleteFolder | null, selectedCount: number): folder is PermanentDeleteFolder {
	return folder !== null && selectedCount === 0;
}

/** Some of the requested messages were not in Trash or Spam any more, so the server kept them. */
export class PartialDeleteError extends Error {
	constructor(readonly skipped: number) {
		super("Some messages could not be deleted");
	}
}

export async function throwIfDeleteSkipped(response: Response, action: string): Promise<void> {
	if (action !== "delete") return;
	const result = (await response.json().catch(() => null)) as { skipped?: number } | null;
	if (!result?.skipped) return;
	window.dispatchEvent(new Event("mymailbox:messages-changed"));
	throw new PartialDeleteError(result.skipped);
}
