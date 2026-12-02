import { MAILTO_PARAM, PENDING_MAILTO_KEY, parseMailto, parsePendingMailto, pendingMailtoRecord } from "./mailto-utils";
import type { MailtoFields } from "./mailto-utils";

/**
 * Called before a signed-out visitor is sent to sign in: when the page is the compose page opened with a
 * mailto: link, the link waits in this tab's session storage, so signing in does not lose it.
 */
export function rememberPendingMailto(): void {
	try {
		if (window.location.pathname.replace(/\/+$/, "") !== "/compose") return;
		const link = new URLSearchParams(window.location.search).get(MAILTO_PARAM);
		if (link === null || !parseMailto(link)) return;
		sessionStorage.setItem(PENDING_MAILTO_KEY, pendingMailtoRecord(link, Date.now()));
	} catch {
		// Without storage the link is lost, as it was before.
	}
}

/** The waiting link, at most once and only while fresh. */
export function takePendingMailto(): MailtoFields | null {
	try {
		const record = sessionStorage.getItem(PENDING_MAILTO_KEY);
		if (record === null) return null;
		sessionStorage.removeItem(PENDING_MAILTO_KEY);
		return parsePendingMailto(record, Date.now());
	} catch {
		return null;
	}
}
