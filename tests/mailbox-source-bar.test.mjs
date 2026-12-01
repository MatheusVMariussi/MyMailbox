import assert from "node:assert/strict";
import test from "node:test";
import { loadComponent } from "./helpers/dom-component.mjs";

// In "All inboxes" each row of a mailbox with a colour gets a thin bar in that colour at its leading edge.
const { MailboxSourceBar } = await loadComponent("src/components/mailbox-source-chip.tsx", {
	"@/components/language-provider": `export function useLanguage() { return { t: (key) => key }; }`,
});
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");

async function render(t, mailbox) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	t.after(async () => { await act(async () => root.unmount()); container.remove(); });
	await act(async () => { root.render(createElement(MailboxSourceBar, { mailbox, className: "left-1" })); });
	return container.querySelector("[data-mailbox-bar]");
}

const mailbox = (appearance) => ({ provider: "gmail", localPart: "me", hostname: "gmail.com", appearance });

test("a mailbox with a colour gets a decorative bar in that colour", async (t) => {
	const bar = await render(t, mailbox({ color: "#2563eb", tag: null }));
	assert.ok(bar, "the bar is drawn");
	assert.equal(bar.getAttribute("aria-hidden"), "true", "the chip names the mailbox; the bar is decoration");
	assert.equal(bar.style.backgroundColor, "rgb(37, 99, 235)");
	assert.match(bar.className, /\babsolute\b/);
	assert.match(bar.className, /\bleft-1\b/);
});

test("a mailbox without a colour, or no mailbox, gets no bar", async (t) => {
	assert.equal(await render(t, mailbox({ color: null, tag: "work" })), null);
	assert.equal(await render(t, mailbox(null)), null);
	assert.equal(await render(t, null), null);
});
