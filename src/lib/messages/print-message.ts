/**
 * "Save as PDF": the open message laid out as a sheet (title, header rows, the body exactly as the reader
 * renders it, attachment names) and handed to the browser's print dialog, whose "Save as PDF" names the
 * file after the subject. It prints the current document with every other element hidden, which every
 * browser supports, the installed iPhone app included; nothing is sent anywhere.
 */

const ROOT_ID = "mymailbox-print-root";
const STYLE_ID = "mymailbox-print-style";
/** How long images of the copied body may take before the dialog opens anyway. */
const IMAGE_WAIT_MS = 3_000;
/** iOS can report the dialog closed before it captured the page, so the sheet outlives it briefly. */
const CLEANUP_DELAY_MS = 1_000;

export type PrintableMessage = {
	title: string;
	/** Label and value pairs under the title (from, to, cc, date); empty values are left out. */
	rows: Array<[label: string, value: string | null | undefined]>;
	attachmentsLabel: string;
	attachments: string[];
	/** The reader's body host (an EmailHtmlRenderer, whose shadow tree is copied), plain text, or nothing. */
	body: { host: HTMLElement } | { text: string } | null;
};

const PRINT_CSS = `
@media screen { #${ROOT_ID} { display: none !important; } }
@media print {
	@page { margin: 14mm; }
	html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; }
	body > *:not(#${ROOT_ID}) { display: none !important; }
	/* Mail is designed with its backgrounds (banners, buttons); browsers drop them in print unless told not to. Inherited into the body's shadow tree. */
	#${ROOT_ID} { display: block !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; color: #111; background: #fff; color-scheme: light; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
	#${ROOT_ID} h1 { margin: 0 0 10px; font-size: 20px; font-weight: 600; line-height: 1.25; }
	#${ROOT_ID} dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0 0 12px; font-size: 12px; color: #444; }
	#${ROOT_ID} dt { font-weight: 600; color: #222; }
	#${ROOT_ID} dd { margin: 0; overflow-wrap: anywhere; }
	#${ROOT_ID} .print-rule { border: 0; border-top: 1px solid #ddd; margin: 0 0 14px; }
	#${ROOT_ID} pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
	#${ROOT_ID} .print-attachments { margin-top: 16px; padding-top: 10px; border-top: 1px solid #ddd; font-size: 12px; color: #444; }
	#${ROOT_ID} .print-attachments ul { margin: 4px 0 0; padding-left: 18px; }
}`;

function ensureStyle(): void {
	if (document.getElementById(STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = STYLE_ID;
	style.textContent = PRINT_CSS;
	document.head.appendChild(style);
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (className) node.className = className;
	return node;
}

/** A copy of the rendered body: its shadow tree (styles and the prepared mail) under a new host. */
function copyBody(body: PrintableMessage["body"]): { node: HTMLElement; images: HTMLImageElement[] } | null {
	if (!body) return null;
	if ("text" in body) return { node: element("pre", body.text), images: [] };
	const source = body.host.shadowRoot;
	if (!source) return null;
	const host = element("div");
	const shadow = host.attachShadow({ mode: "open" });
	for (const node of Array.from(source.childNodes)) shadow.appendChild(node.cloneNode(true));
	const images = Array.from(shadow.querySelectorAll("img"));
	// A lazy image under a sheet hidden on screen would never load.
	for (const image of images) image.loading = "eager";
	return { node: host, images };
}

function waitForImages(images: HTMLImageElement[]): Promise<void> {
	const pending = images.filter((image) => !image.complete);
	if (pending.length === 0) return Promise.resolve();
	const loaded = Promise.all(pending.map((image) => new Promise<void>((resolve) => {
		image.addEventListener("load", () => resolve(), { once: true });
		image.addEventListener("error", () => resolve(), { once: true });
	})));
	return Promise.race([loaded.then(() => undefined), new Promise<void>((resolve) => window.setTimeout(resolve, IMAGE_WAIT_MS))]);
}

export async function printMessage(message: PrintableMessage): Promise<void> {
	ensureStyle();
	document.getElementById(ROOT_ID)?.remove();
	const root = element("div");
	root.id = ROOT_ID;
	root.setAttribute("aria-hidden", "true");
	root.appendChild(element("h1", message.title));
	const rows = element("dl");
	for (const [label, value] of message.rows) {
		if (!value) continue;
		rows.appendChild(element("dt", label));
		rows.appendChild(element("dd", value));
	}
	root.appendChild(rows);
	root.appendChild(element("hr", undefined, "print-rule"));
	const body = copyBody(message.body);
	if (body) root.appendChild(body.node);
	if (message.attachments.length > 0) {
		const section = element("div", undefined, "print-attachments");
		const list = element("ul");
		for (const name of message.attachments) list.appendChild(element("li", name));
		section.appendChild(element("strong", message.attachmentsLabel));
		section.appendChild(list);
		root.appendChild(section);
	}
	document.body.appendChild(root);
	await waitForImages(body?.images ?? []);

	const previousTitle = document.title;
	// "Save as PDF" proposes the document title as the file name.
	document.title = message.title;
	const cleanup = () => {
		window.removeEventListener("afterprint", cleanup);
		window.setTimeout(() => {
			root.remove();
			if (document.title === message.title) document.title = previousTitle;
		}, CLEANUP_DELAY_MS);
	};
	window.addEventListener("afterprint", cleanup);
	window.print();
}
