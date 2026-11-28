import { base64UrlToBytes, bytesToBase64Url } from "./base64url";

/**
 * At-rest encryption for secrets kept in D1 (connected accounts' OAuth refresh tokens): AES-256-GCM
 * with a random 96-bit IV per value. The stored form is `v1.<iv>.<ciphertext+tag>` in base64url, so a
 * later key or algorithm change can tell old values apart.
 */
const FORMAT_VERSION = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;

export class EncryptionKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EncryptionKeyError";
	}
}

export class DecryptionError extends Error {
	constructor() {
		super("The stored secret could not be decrypted");
		this.name = "DecryptionError";
	}
}

/** Reads a 32-byte key given as standard base64 (`openssl rand -base64 32`) or base64url. */
export function decodeEncryptionKey(material: string | undefined): Uint8Array<ArrayBuffer> {
	const trimmed = material?.trim();
	if (!trimmed) throw new EncryptionKeyError("The encryption key is not configured");
	const bytes = base64UrlToBytes(trimmed.replace(/=+$/g, ""));
	if (!bytes || bytes.length !== KEY_BYTES) throw new EncryptionKeyError("The encryption key must be 32 bytes in base64");
	return bytes;
}

async function importKey(material: string | undefined): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", decodeEncryptionKey(material), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plaintext: string, keyMaterial: string | undefined): Promise<string> {
	const key = await importKey(keyMaterial);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)));
	return `${FORMAT_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
}

/** Throws DecryptionError for a value written with another key, tampered with, or in an unknown format. */
export async function decryptSecret(payload: string, keyMaterial: string | undefined): Promise<string> {
	const key = await importKey(keyMaterial);
	const [version, ivPart, dataPart, extra] = payload.split(".");
	if (version !== FORMAT_VERSION || !ivPart || !dataPart || extra !== undefined) throw new DecryptionError();
	const iv = base64UrlToBytes(ivPart);
	const data = base64UrlToBytes(dataPart);
	if (!iv || iv.length !== IV_BYTES || !data) throw new DecryptionError();
	try {
		const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
		return new TextDecoder().decode(plaintext);
	} catch {
		throw new DecryptionError();
	}
}
