/** Unpadded base64url (RFC 4648 §5), as used in tokens, PKCE and Gmail's raw messages. */
export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Decodes base64url (padded or not); null when the value is not valid base64url. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
	try {
		const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
		const binary = atob(padded);
		return Uint8Array.from(binary, (character) => character.charCodeAt(0));
	} catch {
		return null;
	}
}
