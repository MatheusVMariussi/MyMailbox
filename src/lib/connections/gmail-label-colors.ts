import { DEFAULT_LABEL_COLOR } from "@/lib/labels/colors";

/**
 * Gmail's allowed label colours (users.labels `color`; the same list for background and text, in the
 * order of the API reference). Gmail refuses any other value.
 */
export const GMAIL_LABEL_COLORS = [
	"#000000", "#434343", "#666666", "#999999", "#cccccc", "#efefef", "#f3f3f3", "#ffffff",
	"#fb4c2f", "#ffad47", "#fad165", "#16a766", "#43d692", "#4a86e8", "#a479e2", "#f691b3",
	"#f6c5be", "#ffe6c7", "#fef1d1", "#b9e4d0", "#c6f3de", "#c9daf8", "#e4d7f5", "#fcdee8",
	"#efa093", "#ffd6a2", "#fce8b3", "#89d3b2", "#a0eac9", "#a4c2f4", "#d0bcf1", "#fbc8d9",
	"#e66550", "#ffbc6b", "#fcda83", "#44b984", "#68dfa9", "#6d9eeb", "#b694e8", "#f7a7c0",
	"#cc3a21", "#eaa041", "#f2c960", "#149e60", "#3dc789", "#3c78d8", "#8e63ce", "#e07798",
	"#ac2b16", "#cf8933", "#d5ae49", "#0b804b", "#2a9c68", "#285bac", "#653e9b", "#b65775",
	"#822111", "#a46a21", "#aa8831", "#076239", "#1a764d", "#1c4587", "#41236d", "#83334c",
	"#464646", "#e7e7e7", "#0d3472", "#b6cff5", "#0d3b44", "#98d7e4", "#3d188e", "#e3d7ff",
	"#711a36", "#fbd3e0", "#8a1c0a", "#f2b2a8", "#7a2e0b", "#ffc8af", "#7a4706", "#ffdeb5",
	"#594c05", "#fbe983", "#684e07", "#fdedc1", "#0b4f30", "#b3efd3", "#04502e", "#a2dcc1",
	"#c2c2c2", "#4986e7", "#2da2bb", "#b99aff", "#994a64", "#f691b2", "#ff7537", "#ffad46",
	"#662e37", "#ebdbde", "#cca6ac", "#094228", "#42d692", "#16a765",
] as const;

const PALETTE = new Set<string>(GMAIL_LABEL_COLORS);
const HEX = /^#[0-9a-f]{6}$/;
const BLACK = "#000000";
const WHITE = "#ffffff";

export type GmailLabelColor = { backgroundColor: string; textColor: string };
export type LabelColorAction = { kind: "none" } | { kind: "push"; color: GmailLabelColor } | { kind: "adopt"; color: string };

export function isGmailLabelColor(color: string): boolean {
	return PALETTE.has(color.trim().toLowerCase());
}

function channels(hex: string): [number, number, number] {
	const value = Number.parseInt(hex.slice(1), 16);
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
		const srgb = channel / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
}

/**
 * OKLab, so "nearest" means nearest to the eye. (CIE Lab's plain distance sent the app's blue to a Gmail
 * purple; OKLab keeps hues apart in the blues.)
 */
function toLab(hex: string): [number, number, number] {
	const [r, g, b] = channels(hex);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

let paletteLab: [string, [number, number, number]][] | null = null;

/** Relative luminance above which a label gets black text: Gmail's own presets put white on its saturated rows. */
const LIGHT_BACKGROUND = 0.4;

function textColorOn(background: string): string {
	const [r, g, b] = channels(background);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b > LIGHT_BACKGROUND ? BLACK : WHITE;
}

/** The Gmail colour nearest to an app colour, with readable text. */
export function gmailLabelColorFor(hex: string): GmailLabelColor {
	const target = toLab(hex.toLowerCase());
	paletteLab ??= GMAIL_LABEL_COLORS.map((color) => [color, toLab(color)]);
	let best: string = GMAIL_LABEL_COLORS[0];
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const [color, lab] of paletteLab) {
		const distance = (lab[0] - target[0]) ** 2 + (lab[1] - target[1]) ** 2 + (lab[2] - target[2]) ** 2;
		if (distance < bestDistance) {
			best = color;
			bestDistance = distance;
		}
	}
	return { backgroundColor: best, textColor: textColorOn(best) };
}

/**
 * What to do with a mirrored label's colour. The app's own palette shares no colour with Gmail's, so the
 * local colour says where it was chosen: a Gmail colour came from Gmail and follows Gmail (a change there,
 * or its removal, comes here); an app colour was chosen here and goes to Gmail as its nearest colour. An
 * uncoloured Gmail label shows the default colour here and is left uncoloured there.
 */
export function reconcileLabelColor(localColor: string, remote: { backgroundColor?: string } | undefined): LabelColorAction {
	const local = localColor.trim().toLowerCase();
	const remoteBackground = remote?.backgroundColor?.trim().toLowerCase();
	if (!HEX.test(local)) return { kind: "none" };
	if (isGmailLabelColor(local)) {
		const adopted = remoteBackground && isGmailLabelColor(remoteBackground) ? remoteBackground : DEFAULT_LABEL_COLOR;
		return adopted === local ? { kind: "none" } : { kind: "adopt", color: adopted };
	}
	if (!remoteBackground && local === DEFAULT_LABEL_COLOR) return { kind: "none" };
	const wanted = gmailLabelColorFor(local);
	return remoteBackground === wanted.backgroundColor ? { kind: "none" } : { kind: "push", color: wanted };
}

/** A Gmail label's background colour when it has one, else the app's default label colour. */
export function localLabelColor(color: { backgroundColor?: string } | undefined): string {
	const value = color?.backgroundColor?.trim();
	return value && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_LABEL_COLOR;
}
