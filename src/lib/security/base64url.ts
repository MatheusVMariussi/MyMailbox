/** Unpadded base64url (RFC 4648 §5), as used in tokens, PKCE and Gmail's raw messages. */
export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Characters decoded per `atob` call; a multiple of 4, so every slice but the last decodes on its own. */
const DECODE_SLICE = 1 << 20;
const PAD = 61; // "="

/**
 * Decodes base64url, or standard base64 (`openssl rand -base64` keys), padded or not; null when the
 * value is not valid. A Gmail raw message can be 25 MB, so it is decoded slice by slice into one
 * buffer: whole-value copies (and `Uint8Array.from(string)`, which first lists every character)
 * pushed a large message past the Worker's 128 MB.
 */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
	try {
		const source = /\s/.test(value) ? value.replace(/\s+/g, "") : value;
		let end = source.length;
		// At most two padding characters, as atob allows.
		while (end > 0 && source.length - end < 2 && source.charCodeAt(end - 1) === PAD) end--;
		if (end % 4 === 1) return null;
		const bytes = new Uint8Array(Math.floor((end * 3) / 4));
		let offset = 0;
		for (let start = 0; start < end; start += DECODE_SLICE) {
			const stop = Math.min(start + DECODE_SLICE, end);
			const slice = source.slice(start, stop).replace(/[-_]/g, (character) => (character === "-" ? "+" : "/"));
			const binary = atob(slice + "=".repeat((4 - (slice.length % 4)) % 4));
			for (let index = 0; index < binary.length; index++) bytes[offset + index] = binary.charCodeAt(index);
			offset += binary.length;
		}
		return offset === bytes.length ? bytes : null;
	} catch {
		return null;
	}
}
