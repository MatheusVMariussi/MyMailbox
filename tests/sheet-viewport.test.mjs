import assert from "node:assert/strict";
import test from "node:test";
import { getSheetViewportStyle } from "../src/components/compose/sheet-viewport-utils.ts";

const box = (overrides = {}) => ({ width: 402, height: 812, offsetTop: 0, offsetLeft: 0, scale: 1, ...overrides });

test("sheet fills the visual viewport and pads for the home indicator when no keyboard is open", () => {
	const style = getSheetViewportStyle(box(), 812);
	assert.equal(style.top, "0px");
	assert.equal(style.height, "812px");
	assert.equal(style.width, "402px");
	assert.equal(style.padding, "var(--safe-area-bottom)");
	assert.equal(style.keyboardOpen, false);
});

test("with the keyboard up the sheet ends where the keyboard starts and drops the bottom padding", () => {
	const style = getSheetViewportStyle(box({ height: 420 }), 812);
	assert.equal(style.top, "0px");
	assert.equal(style.height, "420px");
	assert.equal(style.padding, "0px");
	assert.equal(style.keyboardOpen, true);
});

test("when iOS scrolls the page to reveal a field, the sheet follows the visible area, not the window", () => {
	// innerHeight is never read: WebKit reports the visual height there, which once left the sheet's
	// bottom (and its send bar) under the keyboard.
	const style = getSheetViewportStyle(box({ height: 420, offsetTop: 180 }), 812);
	assert.equal(style.top, "180px");
	assert.equal(style.height, "420px");
});

test("a zoomed page keeps the sheet on screen and is not mistaken for an open keyboard", () => {
	const scale = 16 / 14;
	const style = getSheetViewportStyle(box({ width: 402 / scale, height: 812 / scale, offsetLeft: 30, offsetTop: 40, scale }), 812);
	assert.equal(style.left, "30px");
	assert.equal(style.width, `${Math.round(402 / scale)}px`);
	assert.equal(style.keyboardOpen, false);
});
