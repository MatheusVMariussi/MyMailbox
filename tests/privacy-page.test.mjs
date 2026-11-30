import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(root, "node_modules", "mymailbox-privacy-page-"));
after(() => rmSync(temp, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			import { createElement } from "react";
			import { renderToStaticMarkup } from "react-dom/server";
			import { LanguageProvider } from "./src/components/language-provider";
			import { PrivacyClient } from "./src/app/privacy/privacy-client";
			export * from "./src/app/privacy/utils";
			export function renderPrivacy(locale, messages) {
				return renderToStaticMarkup(createElement(LanguageProvider, { initialLocale: locale, initialMessages: messages }, createElement(PrivacyClient)));
			}
		`,
		resolveDir: root,
		sourcefile: "privacy-entry.tsx",
		loader: "tsx",
	},
	outfile: join(temp, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
	alias: { "@": join(root, "src") },
	banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
	plugins: [{
		name: "next-link-stub",
		setup(builder) {
			builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: "next/link", namespace: "stub" }));
			builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
				contents: 'import { createElement } from "react"; export default function Link({ href, children, ...props }) { return createElement("a", { href, ...props }, children); }',
				loader: "js",
				resolveDir: root,
			}));
		},
	}],
});
const m = await import(pathToFileURL(join(temp, "entry.mjs")).href);
const ptBR = JSON.parse(readFileSync(join(root, "public/locales/pt-BR.json"), "utf8"));

test("splitTemplate puts slots between the surrounding text", () => {
	assert.deepEqual(m.splitTemplate("adheres to the {policy}, including"), [
		{ kind: "text", text: "adheres to the " },
		{ kind: "slot", name: "policy" },
		{ kind: "text", text: ", including" },
	]);
	assert.deepEqual(m.splitTemplate("{a}{b}"), [{ kind: "slot", name: "a" }, { kind: "slot", name: "b" }]);
	assert.deepEqual(m.splitTemplate("plain"), [{ kind: "text", text: "plain" }]);
	assert.deepEqual(m.splitTemplate(""), []);
});

test("the policy date is the same calendar day in every language", () => {
	assert.equal(m.formatPolicyDate("en", "2026-11-30"), "November 30, 2026");
	assert.equal(m.formatPolicyDate("pt-BR", "2026-11-30"), "30 de novembro de 2026");
	assert.equal(m.formatPolicyDate("en", "2026-01-01"), "January 1, 2026");
});

test("the English page carries Google's Limited Use disclosure and both links", () => {
	const html = m.renderPrivacy("en");
	assert.match(html, /<h1[^>]*>Privacy policy<\/h1>/);
	assert.match(html, /use and transfer to any other app of information received from Google APIs will adhere to the/);
	assert.match(html, /including the Limited Use requirements/);
	assert.ok(html.includes(`href="${m.GOOGLE_USER_DATA_POLICY_URL}"`), "links the User Data Policy");
	assert.ok(html.includes(`href="${m.GOOGLE_PERMISSIONS_URL}"`), "links the Google Account permissions page");
	assert.match(html, /rel="noopener noreferrer"/);
	assert.doesNotMatch(html, /\{(policy|permissions|appName|date)\}/, "no placeholder is left unfilled");
	assert.match(html, /href="\/login"/);
});

test("the Portuguese page renders from its own catalog", () => {
	const html = m.renderPrivacy("pt-BR", ptBR);
	assert.match(html, /<h1[^>]*>Política de privacidade<\/h1>/);
	assert.match(html, /Atualizada em 30 de novembro de 2026/);
	assert.match(html, /requisitos de Uso Limitado/);
	assert.ok(html.includes(`href="${m.GOOGLE_USER_DATA_POLICY_URL}"`));
	assert.doesNotMatch(html, /\{(policy|permissions|appName|date)\}/);
});

test("the privacy route stays public", () => {
	const page = readFileSync(join(root, "src/app/privacy/page.tsx"), "utf8");
	assert.doesNotMatch(page, /AuthGuard|requireUser|requireSessionUser|redirect\(/, "Google's consent screen must reach it without a session");
});
