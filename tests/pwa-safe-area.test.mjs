import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function layouts(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return layouts(path);
		return name === "layout.tsx" ? [path] : [];
	});
}

// A layout that draws a full-viewport shell (h-dvh / 100dvh) is a standalone screen in an installed app,
// so its root must take the safe-area padding from the shared `safe-area` utility in globals.css.
test("every full-viewport app shell uses the safe-area utility", () => {
	const shells = layouts(join(root, "src/app")).filter((file) => /[" ]h-dvh[" ]|[" ]h-\[100dvh\][" ]/.test(readFileSync(file, "utf8")));
	assert.ok(shells.length >= 4, "expected the dashboard, admin, calendar and settings shells");
	for (const file of shells) {
		assert.match(readFileSync(file, "utf8"), /className="safe-area /, relative(root, file));
	}
});

test("the safe-area utility pads all four sides, the bottom through --safe-area-bottom", () => {
	const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
	const block = css.match(/@utility safe-area \{([^}]*)\}/)?.[1] ?? "";
	for (const side of ["top", "right", "left"]) {
		assert.match(block, new RegExp(`padding-${side}: env\\(safe-area-inset-${side}\\);`));
	}
	assert.match(block, /padding-bottom: var\(--safe-area-bottom\);/);
	assert.match(css, /:root \{\s*--safe-area-bottom: env\(safe-area-inset-bottom, 0px\);\s*\}/);
	assert.match(css, /:root\[data-short-viewport\] \{\s*--safe-area-bottom: 0px;\s*\}/);
});

function sourceFiles(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.(tsx?|css)$/.test(name) ? [path] : [];
	});
}

// iOS 26 leaves the installed app's window a status bar short of the screen and draws the home indicator's
// band itself; the variable drops the inset there, so a bottom inset read straight from env() pads twice.
test("bottom insets go through --safe-area-bottom", () => {
	const offenders = sourceFiles(join(root, "src"))
		.filter((file) => !file.endsWith(join("app", "globals.css")))
		.filter((file) => readFileSync(file, "utf8").includes("safe-area-inset-bottom"))
		.map((file) => relative(root, file));
	assert.deepEqual(offenders, []);
});

/** Runs the inline viewport script against a fake iOS window; returns whether it marked the viewport short. */
async function runViewportScript({ standalone, innerWidth, innerHeight, screenWidth = 402, screenHeight = 874 }) {
	const { viewportBootstrapScript, SHORT_VIEWPORT_ATTRIBUTE } = await import("../src/components/viewport-inset-utils.ts");
	const attributes = new Set();
	const listeners = [];
	const fakeWindow = {
		navigator: standalone === undefined ? {} : { standalone },
		document: { documentElement: { toggleAttribute: (name, on) => (on ? attributes.add(name) : attributes.delete(name)) } },
		screen: { width: screenWidth, height: screenHeight },
		innerWidth,
		innerHeight,
		addEventListener: (type, listener) => listeners.push([type, listener]),
	};
	const names = Object.keys(fakeWindow);
	new Function(...names, viewportBootstrapScript)(...names.map((name) => fakeWindow[name]));
	return { short: attributes.has(SHORT_VIEWPORT_ATTRIBUTE), listeners };
}

test("the viewport script marks an installed iOS app whose window stops short of the screen", async () => {
	// iOS 26 (WebKit 301994): an 874pt screen, an 812pt window.
	const buggy = await runViewportScript({ standalone: true, innerWidth: 402, innerHeight: 812 });
	assert.equal(buggy.short, true);
	assert.deepEqual(buggy.listeners.map(([type]) => type), ["resize"]);
	// A window that reaches the bottom keeps the home indicator's inset.
	assert.equal((await runViewportScript({ standalone: true, innerWidth: 402, innerHeight: 874 })).short, false);
	// Landscape: iOS still reports portrait screen values.
	assert.equal((await runViewportScript({ standalone: true, innerWidth: 874, innerHeight: 402 })).short, false);
	// A Safari tab (or any browser without navigator.standalone) is never touched.
	assert.equal((await runViewportScript({ standalone: false, innerWidth: 402, innerHeight: 700 })).short, false);
	assert.equal((await runViewportScript({ standalone: undefined, innerWidth: 402, innerHeight: 700 })).short, false);
});

// Pages and shells without one of those layouts still reach the notch once viewportFit is "cover".
// Each must use the `safe-area` utility or its own env(safe-area-inset-*) padding on the root element.
test("layout-less pages, auth shell, skeletons and the mobile drawer clear the safe areas", () => {
	const files = [
		["src/components/auth/auth-shell.tsx", /pt-\[env\(safe-area-inset-top\)\]/, /pl-\[env\(safe-area-inset-left\)\]/],
		["src/components/route-skeleton.tsx", /safe-area flex h-dvh/, /safe-area flex h-dvh/],
		["src/components/sidebar-aside.tsx", /pb-\[var\(--safe-area-bottom\)\]/, /md:pb-0/],
	];
	for (const [file, a, b] of files) {
		const text = readFileSync(join(root, file), "utf8");
		assert.match(text, a, file);
		assert.match(text, b, file);
	}
	const skeleton = readFileSync(join(root, "src/components/route-skeleton.tsx"), "utf8");
	assert.equal(skeleton.match(/h-dvh flex-col/g)?.length, skeleton.match(/safe-area flex h-dvh flex-col/g)?.length);
});

test("the shells already padded by a layout are not padded twice", () => {
	const text = readFileSync(join(root, "src/components/loading-transition.tsx"), "utf8");
	assert.doesNotMatch(text, /safe-area/);
});
