export const DEFAULT_OUTBOUND_ATTACHMENT_MAX_MB = 25;
/** Workers hold each file in a 128 MB isolate while it is read and sent, so 25 MB is the most an administrator can allow. */
export const OUTBOUND_ATTACHMENT_CEILING_MB = 25;
/** Cloudflare Email Sending sends files over this size as download links. */
export const CLOUD_ATTACHMENT_THRESHOLD_BYTES = 3_000_000;

/** A stored or submitted limit forced into 1 to the ceiling; unusable values give the default. */
export function clampOutboundAttachmentMb(value: number | null | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_OUTBOUND_ATTACHMENT_MAX_MB;
	return Math.min(Math.max(Math.trunc(value), 1), OUTBOUND_ATTACHMENT_CEILING_MB);
}

const LEGACY_REQUEST_BODY_BYTES = 30 * 1024 * 1024;
const CLOUDFLARE_MESSAGE_LIMIT_BYTES = 5 * 1024 * 1024;
const MIME_SAFETY_MARGIN_BYTES = 256 * 1024;

/** An error message when the files break the administrator's limit (each file and all files together), else null. */
export function outgoingSizeError(sizes: number[], maxMb: number): string | null {
	const maxBytes = maxMb * 1_000_000;
	if (sizes.some((size) => size > maxBytes) || sizes.reduce((total, size) => total + size, 0) > maxBytes) {
		return `Attachments exceed the administrator's ${maxMb} MB outgoing limit`;
	}
	return null;
}

/** Largest request body a send or upload may carry: the old 30 MiB cap until the limit is raised, then room for a base64 body. */
export function requestBodyLimit(maxMb: number): number {
	if (maxMb <= DEFAULT_OUTBOUND_ATTACHMENT_MAX_MB) return LEGACY_REQUEST_BODY_BYTES;
	return Math.ceil((maxMb * 1_000_000 * 4) / 3) + 5 * 1024 * 1024;
}

/** What one sending path carries as real attachments; anything past it goes as a download link. */
export type DeliveryLimits = {
	/** Largest single file sent as an attachment. */
	directMaxBytes: number;
	/** Budget for the whole encoded message (base64 grows files by a third). */
	messageMaxBytes: number;
	/** Named in the error when even links cannot fit the message. */
	label: string;
};

/** Cloudflare Email Sending: 5 MiB per message, so files over 3 MB become links. */
export const CLOUDFLARE_DELIVERY: DeliveryLimits = {
	directMaxBytes: CLOUD_ATTACHMENT_THRESHOLD_BYTES,
	messageMaxBytes: CLOUDFLARE_MESSAGE_LIMIT_BYTES,
	label: "Cloudflare's 5 MiB",
};

/**
 * A connected Gmail account (messages.send upload, 35 MB per message). Gmail would take 25 MB of files,
 * but the Worker holds each file, its base64 and the whole message in memory at once, so files go as
 * attachments up to about 15 MB in total and as links beyond that.
 */
export const GMAIL_DELIVERY: DeliveryLimits = {
	directMaxBytes: 15_000_000,
	messageMaxBytes: 21 * 1024 * 1024,
	label: "Gmail's",
};

/**
 * For each file, true when it must go as a Shared Files link instead of an attachment.
 * `baseBytes` is the size of the message without its files (the provider counts the whole encoded message).
 */
export function planAttachmentDelivery(sizes: number[], baseBytes: number, limits: DeliveryLimits = CLOUDFLARE_DELIVERY): boolean[] {
	let used = baseBytes;
	return sizes.map((size) => {
		const encoded = Math.ceil(size / 3) * 4 + 2048;
		const direct = size <= limits.directMaxBytes && used + encoded <= limits.messageMaxBytes - MIME_SAFETY_MARGIN_BYTES;
		if (direct) used += encoded;
		return !direct;
	});
}
