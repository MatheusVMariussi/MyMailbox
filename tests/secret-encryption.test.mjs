import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-encryption-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export * from "./src/lib/security/encryption.ts"; export * from "./src/lib/security/base64url.ts";`,
		resolveDir: root,
		sourcefile: "encryption-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	logLevel: "silent",
});
const m = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const keyA = Buffer.alloc(32, 7).toString("base64");
const keyB = Buffer.alloc(32, 9).toString("base64");

test("a secret survives a round trip and each encryption uses a fresh IV", async () => {
	const first = await m.encryptSecret("1//refresh-token", keyA);
	const second = await m.encryptSecret("1//refresh-token", keyA);
	assert.match(first, /^v1\.[\w-]+\.[\w-]+$/);
	assert.notEqual(first, second);
	assert.equal(await m.decryptSecret(first, keyA), "1//refresh-token");
});

test("a value from another key or a tampered value is refused", async () => {
	const stored = await m.encryptSecret("secret", keyA);
	await assert.rejects(() => m.decryptSecret(stored, keyB), m.DecryptionError);
	const [version, iv, data] = stored.split(".");
	const flipped = data.slice(0, -2) + (data.at(-2) === "A" ? "B" : "A") + data.at(-1);
	await assert.rejects(() => m.decryptSecret(`${version}.${iv}.${flipped}`, keyA), m.DecryptionError);
	await assert.rejects(() => m.decryptSecret("v0.x.y", keyA), m.DecryptionError);
});

test("the key must be 32 bytes, as openssl rand -base64 32 prints it", () => {
	assert.equal(m.decodeEncryptionKey(keyA).length, 32);
	assert.equal(m.decodeEncryptionKey(Buffer.alloc(32, 1).toString("base64url")).length, 32);
	assert.throws(() => m.decodeEncryptionKey(undefined), m.EncryptionKeyError);
	assert.throws(() => m.decodeEncryptionKey(Buffer.alloc(16).toString("base64")), m.EncryptionKeyError);
});

test("base64url round-trips arbitrary bytes", () => {
	const bytes = new Uint8Array([0, 251, 255, 62, 63, 128]);
	assert.deepEqual(m.base64UrlToBytes(m.bytesToBase64Url(bytes)), bytes);
	assert.equal(m.bytesToBase64Url(new Uint8Array([251, 255])), "-_8");
	assert.equal(m.base64UrlToBytes("not base64!"), null);
});
