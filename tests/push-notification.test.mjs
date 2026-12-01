import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "node_modules", "mymailbox-push-notification-test-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: { push: join(root, "src/lib/push/new-message-content-utils.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	packages: "external",
	logLevel: "silent",
});

const { buildNewMessagePushContent } = await import(pathToFileURL(join(outDir, "push.mjs")).href);

const payload = {
	type: "new_message",
	messageId: "msg_123",
	mailboxId: "mbx_123",
	from: "alerts@example.test",
	fromName: "Example",
	subject: "Your verification code",
};

test("a notification is the sender as title and the subject as text, nothing more", () => {
	const content = buildNewMessagePushContent(payload);
	assert.equal(content.title, "Example");
	assert.equal(content.body, "Your verification code");
	assert.equal(content.tag, "msg_123");
	assert.equal(content.url, "/inbox/msg_123");
	assert.doesNotMatch(`${content.title} ${content.body}`, /alerts@example\.test|From /);
});

test("without a name the title is the bare address, and without a subject the text says so", () => {
	const unnamed = buildNewMessagePushContent({ ...payload, from: '"Header Name" <alerts@example.test>', fromName: null, subject: "  " });
	assert.equal(unnamed.title, "alerts@example.test");
	assert.equal(unnamed.body, "No subject");
	const renamed = buildNewMessagePushContent({ ...payload, from: '"Header Name" <alerts@example.test>', fromName: "Manual Name" });
	assert.equal(renamed.title, "Manual Name");
});

test("tapping a notification opens the message in the tab that lists it", () => {
	assert.equal(buildNewMessagePushContent({ ...payload, category: "transactions", tab: "transactions" }).url, "/inbox/transactions/msg_123");
	assert.equal(buildNewMessagePushContent({ ...payload, category: "promotions", tab: "promotions" }).url, "/inbox/promotions/msg_123");
	assert.equal(buildNewMessagePushContent({ ...payload, category: "transactions" }).url, "/inbox/msg_123");
});
