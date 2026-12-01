import { useEffect, useState } from "react";
import type { MessageCounts, MessageCountsDelta } from "./types";
import { hasPendingOverlay, subscribePendingOverlay } from "@/lib/messages/field-store";
import { registerMessageRefresh } from "./message-refresh";
import { hasMembershipOverlay, subscribeMembership } from "@/lib/messages/membership-store";
import { applyCountsDelta } from "./counts-delta-utils";
import { clearMessageCountsCache, fetchMessageCounts, peekMessageCounts } from "./utils";

const REFRESH_DEBOUNCE_MS = 150;

const emptyCounts: MessageCounts = {
	folders: {
		inbox: { total: 0, unread: 0 },
		promotions: { total: 0, unread: 0 },
		transactions: { total: 0, unread: 0 },
		starred: { total: 0, unread: 0 },
		snoozed: { total: 0, unread: 0 },
		sent: { total: 0, unread: 0 },
		scheduled: { total: 0, unread: 0 },
		drafts: { total: 0, unread: 0 },
		archived: { total: 0, unread: 0 },
		spam: { total: 0, unread: 0 },
		trash: { total: 0, unread: 0 },
	},
	labels: {},
	projects: {},
	mailboxes: [],
};

/** Counts for one mailbox or all (null); a project narrows the folder counts, never the per-project ones. */
export function useMessageCounts(mailboxId?: string | null, enabled = true, projectId?: string | null) {
	// Counts already known (this page load's, or the installed app's last ones) paint at once; the load replaces them.
	const [counts, setCounts] = useState<MessageCounts>(() => (enabled ? peekMessageCounts(mailboxId, projectId) : undefined) ?? emptyCounts);
	const [isLoading, setIsLoading] = useState(() => enabled && !peekMessageCounts(mailboxId, projectId));
	if (!enabled && isLoading) setIsLoading(false);

	useEffect(() => {
		if (!enabled) return;

		let cancelled = false;
		let refreshTimer: number | null = null;
		let requestNumber = 0;
		const hasPending = () => hasPendingOverlay() || hasMembershipOverlay();

		async function loadCounts(force = false, showLoading = true) {
			const currentRequest = ++requestNumber;
			if (showLoading) setIsLoading(true);
			try {
				const nextCounts = await fetchMessageCounts(mailboxId, force, projectId);
				if (!cancelled && currentRequest === requestNumber && !hasPending()) {
					setCounts(nextCounts ?? emptyCounts);
				}
			} finally {
				if (!cancelled && currentRequest === requestNumber) setIsLoading(false);
			}
		}

		function scheduleCountsLoad() {
			if (document.visibilityState !== "visible") return;
			if (refreshTimer) window.clearTimeout(refreshTimer);
			refreshTimer = window.setTimeout(() => {
				refreshTimer = null;
				// The cache was cleared above, so hooks refreshing for the same change share one request.
				void loadCounts().catch(() => undefined);
			}, REFRESH_DEBOUNCE_MS);
		}

		// A pending undo has not settled on the server yet. Keep the optimistic
		// one-shot delta on screen and fetch authoritative counts only afterwards.
		if (hasPending()) {
			clearMessageCountsCache();
		} else {
			void loadCounts(false, !peekMessageCounts(mailboxId, projectId)).catch(() => undefined);
		}
		const unregisterRefresh = registerMessageRefresh(() => loadCounts(false, false));
		function onMessagesChanged() {
			if (hasPending()) return;
			clearMessageCountsCache();
			scheduleCountsLoad();
		}
		function onMessageCountsDelta(event: Event) {
			const detail = (event as CustomEvent<MessageCountsDelta>).detail;
			if (!detail) return;
			setCounts((current) => applyCountsDelta(current, detail));
		}
		function onPendingChange() {
			// Invalidate a load that started before the overlay changed so its
			// server value cannot land on top of the optimistic state.
			requestNumber += 1;
			clearMessageCountsCache();
			if (hasPending()) {
				if (refreshTimer) window.clearTimeout(refreshTimer);
				refreshTimer = null;
				setIsLoading(false);
				return;
			}
			scheduleCountsLoad();
		}
		const unsubscribePending = subscribePendingOverlay(onPendingChange);
		const unsubscribeMembership = subscribeMembership(onPendingChange);
		window.addEventListener("mymailbox:messages-changed", onMessagesChanged);
		window.addEventListener("mymailbox:message-counts-changed", onMessagesChanged);
		window.addEventListener("mymailbox:message-counts-delta", onMessageCountsDelta);

		return () => {
			cancelled = true;
			unregisterRefresh();
			window.removeEventListener("mymailbox:messages-changed", onMessagesChanged);
			window.removeEventListener("mymailbox:message-counts-changed", onMessagesChanged);
			window.removeEventListener("mymailbox:message-counts-delta", onMessageCountsDelta);
			unsubscribePending();
			unsubscribeMembership();
			if (refreshTimer) window.clearTimeout(refreshTimer);
		};
	}, [enabled, mailboxId, projectId]);

	return { counts, isLoading };
}
