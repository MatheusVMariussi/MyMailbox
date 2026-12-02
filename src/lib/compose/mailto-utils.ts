/**
 * mailto: links (RFC 6068). A desktop browser that hands MyMailbox its email links (the manifest's
 * `protocol_handlers`, or Settings → Inbox, which calls `navigator.registerProtocolHandler`) opens
 * `/compose?mailto=<the whole link>`, and the composer starts from what the link asks for.
 */

/** What a mailto: link asks a new message to start with. */
export type MailtoFields = {
	to: string[];
	cc: string[];
	bcc: string[];
	subject: string;
	body: string;
};

/** The query parameter that carries the link to the compose page. */
export const MAILTO_PARAM = "mailto";

/** The handler URL a browser is given; it replaces `%s` with the whole link. */
export const MAILTO_HANDLER_URL = `/compose?${MAILTO_PARAM}=%s`;

/** A link that arrives while signed out waits here, in this tab only, until the inbox opens. */
export const PENDING_MAILTO_KEY = "mymailbox:pending-mailto";

/** How long a waiting link stays good: long enough to sign in, short enough not to surprise later. */
export const PENDING_MAILTO_TTL_MS = 30 * 60 * 1000;

// Any site can link here, so what a link can put in the composer is bounded.
const MAX_LINK_LENGTH = 100_000;
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 500;
const MAX_BODY_LENGTH = 50_000;

function decode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		// A stray "%" leaves the text as it came.
		return value;
	}
}

function addAddresses(list: string[], value: string) {
	for (const part of value.split(",")) {
		const address = part.trim();
		if (address && list.length < MAX_RECIPIENTS) list.push(address);
	}
}

/**
 * Reads a mailto: link: the addresses before "?", then its to, cc, bcc, subject and body fields (names in
 * any case; other fields are ignored). As RFC 6068 says, "+" is a plus sign, not a space. The subject is
 * one line, the body keeps its line breaks, and both are plain text. Null when it is not a mailto: link.
 */
export function parseMailto(link: string): MailtoFields | null {
	const text = link.trim();
	if (text.length > MAX_LINK_LENGTH || !/^mailto:/i.test(text)) return null;
	const rest = text.slice("mailto:".length);
	const question = rest.indexOf("?");
	const fields: MailtoFields = { to: [], cc: [], bcc: [], subject: "", body: "" };
	addAddresses(fields.to, decode(question < 0 ? rest : rest.slice(0, question)));
	let subject: string | null = null;
	let body: string | null = null;
	for (const pair of question < 0 ? [] : rest.slice(question + 1).split("&")) {
		if (!pair) continue;
		const equals = pair.indexOf("=");
		const name = decode(equals < 0 ? pair : pair.slice(0, equals)).trim().toLowerCase();
		const value = decode(equals < 0 ? "" : pair.slice(equals + 1));
		if (name === "to" || name === "cc" || name === "bcc") addAddresses(fields[name], value);
		// A repeated subject or body keeps the first.
		else if (name === "subject") subject ??= value;
		else if (name === "body") body ??= value;
	}
	fields.subject = (subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUBJECT_LENGTH);
	fields.body = (body ?? "").replace(/\r\n?/g, "\n").slice(0, MAX_BODY_LENGTH);
	return fields;
}

/** A waiting link as stored under PENDING_MAILTO_KEY. */
export function pendingMailtoRecord(link: string, now: number): string {
	return JSON.stringify({ link, at: now });
}

/** Reads a waiting link back: its fields while it is fresh, else null (also for anything malformed). */
export function parsePendingMailto(record: string | null, now: number): MailtoFields | null {
	if (!record) return null;
	try {
		const saved = JSON.parse(record) as { link?: unknown; at?: unknown };
		if (typeof saved.link !== "string" || typeof saved.at !== "number") return null;
		if (now - saved.at > PENDING_MAILTO_TTL_MS || saved.at > now) return null;
		return parseMailto(saved.link);
	} catch {
		return null;
	}
}
