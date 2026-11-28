import { createMimeMessage, type MailboxAddrObject } from "mimetext/browser";
import type { OutboundProviderMessage } from "@/lib/email/outbound-provider-types";

/** Headers the MIME builder writes itself; a caller's copy would be a duplicate. */
const BUILDER_HEADERS = new Set(["from", "to", "cc", "bcc", "subject", "date", "message-id", "mime-version", "content-type", "content-transfer-encoding"]);

/** "Name <addr>" (the name possibly quoted) or a bare address, as the mail pipeline formats them. */
export function toMailbox(value: string): MailboxAddrObject {
	const match = value.trim().match(/^(.*?)\s*<([^<>]+)>$/);
	if (!match) return { addr: value.trim() };
	const name = match[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(["\\])/g, "$1");
	return name ? { addr: match[2].trim(), name } : { addr: match[2].trim() };
}

/** Base64 in 76-character lines (RFC 2045), for bodies and attachments alike. */
function bytesToWrappedBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	}
	return (btoa(binary).match(/.{1,76}/g) ?? []).join("\r\n");
}

/** A non-ASCII file name as an RFC 2047 encoded word, which Gmail and mail clients decode in the name parameters. */
function headerSafeFilename(filename: string): string {
	if (/^[\x20-\x7e]*$/.test(filename)) return filename;
	return `=?UTF-8?B?${bytesToWrappedBase64(new TextEncoder().encode(filename)).replace(/\r\n/g, "")}?=`;
}

/** Text parts go out base64-encoded: UTF-8 bodies stay intact through any relay, and no line is too long. */
function textPart(contentType: string, text: string) {
	return { contentType, data: bytesToWrappedBase64(new TextEncoder().encode(text)), encoding: "base64" as const, charset: "UTF-8" };
}

/**
 * The RFC 5322 message for a send that goes through a connected account's own provider (Gmail), from
 * the same structure the Cloudflare binding takes: text and HTML alternatives, attachments and inline
 * images (by Content-ID), threading headers. Non-ASCII names and subjects are RFC 2047 encoded and every
 * part is base64, so the text returned is plain ASCII.
 */
export function buildRawMessage(message: OutboundProviderMessage, options: { messageId: string; date?: Date }): string {
	const mime = createMimeMessage();
	mime.setSender(toMailbox(message.from));
	mime.setTo(message.to.map(toMailbox));
	if (message.cc?.length) mime.setCc(message.cc.map(toMailbox));
	// Gmail delivers to Bcc recipients from the raw message and strips the header before sending.
	if (message.bcc?.length) mime.setBcc(message.bcc.map(toMailbox));
	mime.setSubject(message.subject ?? "");
	mime.setHeader("Message-ID", `<${options.messageId}>`);
	if (options.date) mime.setHeader("Date", options.date.toUTCString().replace(/GMT|UTC/gi, "+0000"));
	for (const [name, value] of Object.entries(message.headers ?? {})) {
		if (!value || BUILDER_HEADERS.has(name.toLowerCase())) continue;
		mime.setHeader(name, value);
	}
	if (message.text) mime.addMessage(textPart("text/plain", message.text));
	if (message.html) mime.addMessage(textPart("text/html", message.html));
	if (!message.text && !message.html) mime.addMessage(textPart("text/plain", ""));
	for (const attachment of message.attachments ?? []) {
		const inline = attachment.disposition === "inline" && !!attachment.contentId;
		mime.addAttachment({
			filename: headerSafeFilename(attachment.filename),
			contentType: attachment.type || "application/octet-stream",
			data: bytesToWrappedBase64(new Uint8Array(attachment.content)),
			inline,
			...(inline ? { headers: { "Content-ID": `<${attachment.contentId!.replace(/^<|>$/g, "")}>` } } : {}),
		});
	}
	return mime.asRaw();
}
