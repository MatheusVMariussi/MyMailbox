import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-base64url-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: { contents: `export * from "./src/lib/security/base64url.ts";`, resolveDir: root, sourcefile: "base64url-entry.ts" },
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

const decoded = (value) => {
	const bytes = m.base64UrlToBytes(value);
	return bytes ? Buffer.from(bytes) : null;
};

test("round-trips every length, padded or not", () => {
	for (let length = 0; length <= 40; length++) {
		const bytes = randomBytes(length);
		const url = bytes.toString("base64url");
		assert.deepEqual(decoded(url), bytes, `unpadded, ${length} bytes`);
		assert.deepEqual(decoded(bytes.toString("base64")), bytes, `standard alphabet with padding, ${length} bytes`);
		assert.equal(m.bytesToBase64Url(new Uint8Array(bytes)), url);
	}
});

test("a message larger than one decode slice comes back byte for byte", () => {
	// 1 MiB of characters per slice is 786,432 bytes; this crosses three slice boundaries and ends unaligned.
	const bytes = randomBytes(3 * 786_432 + 5);
	assert.deepEqual(decoded(bytes.toString("base64url")), bytes);
	assert.deepEqual(decoded(bytes.toString("base64")), bytes);
});

test("an openssl-style key (standard base64, + and /) still decodes", () => {
	const key = Buffer.from("fb7f3e2bff00ff10fe2d3c4b5a69788796a5b4c3d2e1f0ff0e1d2c3b4a596877", "hex");
	const openssl = key.toString("base64");
	assert.match(openssl, /[+/]/, "the fixture exercises the standard alphabet");
	assert.deepEqual(decoded(openssl), key);
	assert.deepEqual(decoded(`${openssl}\n`), key, "a trailing newline from a pasted secret is ignored");
});

test("invalid input gives null instead of throwing", () => {
	for (const value of ["a", "abcde", "@@@@", "ab=c", "====", "a==="]) {
		assert.equal(m.base64UrlToBytes(value), null, JSON.stringify(value));
	}
	assert.deepEqual(decoded(""), Buffer.alloc(0));
});
