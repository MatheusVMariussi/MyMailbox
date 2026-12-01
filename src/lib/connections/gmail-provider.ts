import { base64UrlToBytes } from "@/lib/security/base64url";
import type { GmailClient, GmailLabel, GmailMessageMeta } from "./gmail-api";
import { gmailLabelColorFor, localLabelColor, reconcileLabelColor } from "./gmail-label-colors";
import type { ConnectedProvider, RemoteChanges, RemoteLabel, RemoteMessageState } from "./provider-types";
import { remoteLabelChange } from "./remote-state-utils";

/** Everything but drafts: Spam and Trash are left out of `messages.list` unless asked for. */
const IMPORT_QUERY = "-in:drafts";
/** History pages read per run; the rest is read on the next run. */
const MAX_HISTORY_PAGES = 20;

function toState(message: GmailMessageMeta): RemoteMessageState {
	return {
		id: message.id,
		threadId: message.threadId,
		labels: message.labelIds,
		...(message.sizeEstimate !== undefined ? { size: message.sizeEstimate } : {}),
	};
}

function toRemoteLabel(label: GmailLabel): RemoteLabel {
	return { id: label.id, name: label.name, color: label.color?.backgroundColor || null };
}

function gmailColor(remote: RemoteLabel): { backgroundColor: string } | undefined {
	return remote.color ? { backgroundColor: remote.color } : undefined;
}

/** `internalDate` is milliseconds since the epoch, as a string. */
function receivedAt(internalDate: string): Date | null {
	const millis = Number(internalDate);
	return Number.isFinite(millis) && millis > 0 ? new Date(millis) : null;
}

/** Gmail's history since `position`, folded into the messages it touched and deleted. */
async function listHistoryChanges(client: GmailClient, position: string): Promise<RemoteChanges> {
	const touched = new Set<string>();
	const deleted = new Set<string>();
	let latest = position;
	let pageToken: string | undefined;
	for (let page = 0; ; page++) {
		const result = await client.listHistory(position, pageToken);
		for (const record of result.history) {
			for (const item of record.messagesAdded ?? []) touched.add(item.message.id);
			for (const item of record.labelsAdded ?? []) touched.add(item.message.id);
			for (const item of record.labelsRemoved ?? []) touched.add(item.message.id);
			for (const item of record.messagesDeleted ?? []) {
				deleted.add(item.message.id);
				touched.delete(item.message.id);
			}
			latest = record.id;
		}
		pageToken = result.nextPageToken;
		if (!pageToken) return { touched: [...touched], deleted: [...deleted], position: result.historyId, complete: true };
		// Capped: the next run reads on from the last record seen.
		if (page + 1 >= MAX_HISTORY_PAGES) return { touched: [...touched], deleted: [...deleted], position: latest, complete: false };
	}
}

/**
 * Gmail as a connected provider. Its labels are the remote-state vocabulary itself, so a message's state is
 * its `labelIds`; TRASH moves through trash/untrash (modify does not take it) and the rest through modify.
 * A Gmail history id is the change position (GmailHistoryExpiredError when Gmail no longer keeps it).
 */
export function createGmailProvider(client: GmailClient): ConnectedProvider {
	return {
		name: "Gmail",
		async currentPosition() {
			return (await client.getProfile()).historyId;
		},
		listImportable(pageToken, pageSize) {
			return client.listMessages({ query: IMPORT_QUERY, maxResults: pageSize, pageToken });
		},
		listChanges(position) {
			return listHistoryChanges(client, position);
		},
		async getMessageState(id) {
			const meta = await client.getMessageMeta(id);
			return meta ? toState(meta) : null;
		},
		async getMessage(id) {
			const message = await client.getRawMessage(id);
			if (!message) return null;
			const raw = message.raw;
			return { ...toState(message), receivedAt: receivedAt(message.internalDate), bytes: () => base64UrlToBytes(raw) };
		},
		async applyMessageState(id, current, desired) {
			const change = remoteLabelChange(current, desired);
			let labelsNow: string[] = [...current];
			let rest = change;
			if (change.trash || change.untrash) {
				const moved = change.trash ? await client.trashMessage(id) : await client.untrashMessage(id);
				// Gone in Gmail: the history reports the deletion on the next run.
				if (!moved) return null;
				// Trash and untrash move other labels too (INBOX); only what is still missing goes through modify.
				labelsNow = moved.labelIds;
				rest = remoteLabelChange(labelsNow, desired);
			}
			if (rest.add.length || rest.remove.length) {
				const modified = await client.modifyMessage(id, rest.add, rest.remove);
				if (!modified) return null;
				labelsNow = modified.labelIds;
			}
			return labelsNow;
		},
		async trashMessage(id) {
			const trashed = await client.trashMessage(id);
			return trashed ? trashed.labelIds : null;
		},
		async listLabels() {
			return (await client.listLabels()).filter((label) => label.type === "user").map(toRemoteLabel);
		},
		async createLabel(name, color) {
			// Gmail refuses any colour outside its palette, so a local colour goes as its nearest Gmail colour.
			return toRemoteLabel(await client.createLabel(name, color === undefined ? undefined : gmailLabelColorFor(color)));
		},
		async renameLabel(id, name) {
			return toRemoteLabel(await client.renameLabel(id, name));
		},
		async setLabelColor(id, color) {
			await client.setLabelColor(id, gmailLabelColorFor(color));
		},
		deleteLabel(id) {
			return client.deleteLabel(id);
		},
		labelColorAction(localColor, remote) {
			const action = reconcileLabelColor(localColor, gmailColor(remote));
			return action.kind === "push" ? { kind: "push" } : action;
		},
		localLabelColor(remote) {
			return localLabelColor(gmailColor(remote));
		},
		async sendMessage(rfc822, threadId) {
			return toState(await client.sendRawMessage(rfc822, threadId));
		},
		getInternetMessageId(id) {
			return client.getMessageHeader(id, "Message-ID");
		},
	};
}
