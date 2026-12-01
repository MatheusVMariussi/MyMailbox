import { PROJECT_COLOR_VALUES } from "@/lib/projects/colors";

/** How a user tells a mailbox apart in mixed lists: a palette colour and a short tag, either optional. */
export type MailboxAppearance = { color: string | null; tag: string | null };

export const MAILBOX_TAG_MAX_LENGTH = 16;

/**
 * Reads a PUT body. A colour must come from the project palette, a tag is trimmed, kept to 16 characters
 * and stripped of control characters; empty values clear. `null` for both removes the appearance.
 */
export function parseMailboxAppearance(body: unknown): MailboxAppearance | { error: string } {
	if (!body || typeof body !== "object") return { error: "Expected a JSON object" };
	const { color, tag } = body as { color?: unknown; tag?: unknown };
	if (color !== undefined && color !== null && typeof color !== "string") return { error: "color must be a string or null" };
	if (tag !== undefined && tag !== null && typeof tag !== "string") return { error: "tag must be a string or null" };
	const normalizedColor = typeof color === "string" && color.trim() ? color.trim().toLowerCase() : null;
	if (normalizedColor && !(PROJECT_COLOR_VALUES as readonly string[]).includes(normalizedColor)) return { error: "color must be one of the palette colours" };
	// eslint-disable-next-line no-control-regex -- control characters are what this removes
	const cleanedTag = typeof tag === "string" ? tag.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
	if (cleanedTag.length > MAILBOX_TAG_MAX_LENGTH) return { error: `tag is at most ${MAILBOX_TAG_MAX_LENGTH} characters` };
	return { color: normalizedColor, tag: cleanedTag || null };
}

export function isEmptyAppearance(appearance: MailboxAppearance | null | undefined): boolean {
	return !appearance || (!appearance.color && !appearance.tag);
}
