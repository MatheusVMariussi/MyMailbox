import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mymailbox-gmail-label-colors-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export * from "./src/lib/connections/gmail-label-colors.ts";
			export { LABEL_COLOR_VALUES, DEFAULT_LABEL_COLOR } from "./src/lib/labels/colors.ts";
		`,
		resolveDir: root,
		sourcefile: "gmail-label-colors-entry.ts",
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

const BLACK = "#000000";
const WHITE = "#ffffff";

test("the palette is Gmail's 102 allowed colours", () => {
	assert.equal(m.GMAIL_LABEL_COLORS.length, 102);
	assert.equal(new Set(m.GMAIL_LABEL_COLORS).size, 102);
	assert.deepEqual([m.GMAIL_LABEL_COLORS[0], m.GMAIL_LABEL_COLORS[8], m.GMAIL_LABEL_COLORS[101]], ["#000000", "#fb4c2f", "#16a765"]);
	for (const color of m.GMAIL_LABEL_COLORS) assert.match(color, /^#[0-9a-f]{6}$/);
});

test("no app colour is a Gmail colour, which is how a label's colour tells where it was chosen", () => {
	for (const color of m.LABEL_COLOR_VALUES) assert.equal(m.isGmailLabelColor(color), false, color);
});

test("each app colour goes to Gmail as a palette colour of the same family, with readable text", () => {
	// Blue, purple, pink, red, orange, amber, green, teal.
	const expected = {
		"#2563eb": "#3c78d8",
		"#7c3aed": "#8e63ce",
		"#db2777": "#b65775",
		"#dc2626": "#cc3a21",
		"#ea580c": "#fb4c2f",
		"#d97706": "#cf8933",
		"#16a34a": "#16a765",
		"#0d9488": "#2a9c68",
	};
	for (const [app, gmail] of Object.entries(expected)) {
		assert.deepEqual(m.gmailLabelColorFor(app), { backgroundColor: gmail, textColor: WHITE }, app);
	}
	assert.equal(new Set(Object.values(expected)).size, 8, "distinct colours here stay distinct in Gmail");
	assert.equal(m.gmailLabelColorFor("#ffad47").textColor, BLACK, "Gmail's light colours get black text");
	assert.equal(m.gmailLabelColorFor("#ffffff").textColor, BLACK, "light backgrounds get black text");
	assert.equal(m.gmailLabelColorFor("#000000").textColor, WHITE, "dark backgrounds get white text");
	assert.equal(m.gmailLabelColorFor("#fb4c2f").backgroundColor, "#fb4c2f", "a Gmail colour maps to itself");
});

test("a colour chosen here is sent to Gmail, unless it is already there", () => {
	assert.deepEqual(m.reconcileLabelColor("#dc2626", undefined), { kind: "push", color: m.gmailLabelColorFor("#dc2626") });
	assert.deepEqual(m.reconcileLabelColor("#dc2626", { backgroundColor: "#4a86e8", textColor: WHITE }), { kind: "push", color: m.gmailLabelColorFor("#dc2626") });
	assert.deepEqual(m.reconcileLabelColor("#dc2626", { backgroundColor: "#cc3a21", textColor: WHITE }), { kind: "none" });
});

test("an uncoloured Gmail label shown in the default colour stays uncoloured in Gmail", () => {
	assert.deepEqual(m.reconcileLabelColor(m.DEFAULT_LABEL_COLOR, undefined), { kind: "none" });
	assert.deepEqual(m.reconcileLabelColor(m.DEFAULT_LABEL_COLOR, {}), { kind: "none" });
});

test("a colour that came from Gmail follows Gmail", () => {
	assert.deepEqual(m.reconcileLabelColor("#16a766", { backgroundColor: "#16a766", textColor: WHITE }), { kind: "none" });
	assert.deepEqual(m.reconcileLabelColor("#16a766", { backgroundColor: "#FB4C2F", textColor: WHITE }), { kind: "adopt", color: "#fb4c2f" });
	assert.deepEqual(m.reconcileLabelColor("#16a766", undefined), { kind: "adopt", color: m.DEFAULT_LABEL_COLOR }, "colour removed in Gmail");
});

test("a label new from Gmail takes its Gmail colour here, or the default colour", () => {
	assert.equal(m.localLabelColor({ backgroundColor: "#FB4C2F" }), "#fb4c2f");
	assert.equal(m.localLabelColor(undefined), "#2563eb");
});
