import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const project = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(project, "node_modules", "print-message-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	entryPoints: [join(project, "src/lib/messages/print-message.ts")],
	outfile: join(directory, "print.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
});

const dom = new JSDOM("<!doctype html><title>Inbox (3)</title><body><div id='app'></div></body>", { url: "https://mail.example.test/inbox/m1", pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { printMessage } = await import(pathToFileURL(join(directory, "print.mjs")).href);

function readerBody(html) {
	const host = document.createElement("div");
	host.attachShadow({ mode: "open" }).innerHTML = `<style>p{color:red}</style>${html}`;
	document.getElementById("app").appendChild(host);
	return host;
}

test("the sheet holds the header, the body as rendered and the attachment names, and is titled for the PDF", async () => {
	let printedTitle = null;
	let sheetAtPrint = null;
	window.print = () => {
		printedTitle = document.title;
		sheetAtPrint = document.getElementById("mymailbox-print-root");
	};
	const host = readerBody('<p>Hello <b>there</b></p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" loading="lazy">');
	await printMessage({
		title: "Quarterly report",
		rows: [["From", "Ana <ana@example.com>"], ["To", "me@example.com"], ["Cc", null], ["Date", "Nov 12, 2026, 17:35"]],
		attachmentsLabel: "Attachments",
		attachments: ["report.pdf"],
		body: { host },
	});

	assert.equal(printedTitle, "Quarterly report");
	assert.ok(sheetAtPrint?.isConnected);
	assert.equal(sheetAtPrint.parentElement, document.body, "a direct child of body, so the print rule hides everything else");
	assert.equal(sheetAtPrint.querySelector("h1").textContent, "Quarterly report");
	assert.deepEqual([...sheetAtPrint.querySelectorAll("dt")].map((node) => node.textContent), ["From", "To", "Date"], "empty rows are left out");
	const copied = sheetAtPrint.querySelector("div").shadowRoot;
	assert.equal(copied.querySelector("p").textContent, "Hello there");
	assert.ok(copied.querySelector("style"), "the body keeps its styles");
	assert.equal(copied.querySelector("img").loading, "eager");
	assert.match(sheetAtPrint.querySelector(".print-attachments").textContent, /report\.pdf/);
	assert.ok(document.getElementById("mymailbox-print-style"));

	window.dispatchEvent(new window.Event("afterprint"));
	await new Promise((resolve) => setTimeout(resolve, 1_100));
	assert.equal(document.getElementById("mymailbox-print-root"), null);
	assert.equal(document.title, "Inbox (3)");
});

test("header values are text, never markup, and a plain-text body is kept as text", async () => {
	let sheet = null;
	window.print = () => { sheet = document.getElementById("mymailbox-print-root"); };
	await printMessage({
		title: "<img src=x onerror=alert(1)>",
		rows: [["From", "<b>x</b>"]],
		attachmentsLabel: "Attachments",
		attachments: [],
		body: { text: "line one\n<script>alert(1)</script>" },
	});
	assert.equal(sheet.querySelector("h1").textContent, "<img src=x onerror=alert(1)>");
	assert.equal(sheet.querySelector("img"), null);
	assert.equal(sheet.querySelector("script"), null);
	assert.equal(sheet.querySelector("pre").textContent, "line one\n<script>alert(1)</script>");
	assert.equal(sheet.querySelector(".print-attachments"), null);
});
