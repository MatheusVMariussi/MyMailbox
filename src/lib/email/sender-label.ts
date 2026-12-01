import { getEmailAddress } from "@/lib/email/address";

// Bidi and control characters can make a display name render as something other
// than its stored text. Keep the same set the Web Push hardening used.
// eslint-disable-next-line no-control-regex
const UNSAFE_LABEL_CHARS = /[\u0000-\u001f‪-‮⁦-⁩]/g;

/**
 * The sender as an OS notification names it: the resolved display name alone, or the bare address when there is
 * no name. A message's `from` is its full `"Name" <address>` header, so only the address part is used.
 */
export function formatSenderName(from: string, name: string | null | undefined): string {
	const cleanName = (name ?? "").replace(UNSAFE_LABEL_CHARS, "").trim();
	return cleanName || getEmailAddress(from).trim() || from.replace(UNSAFE_LABEL_CHARS, "").trim();
}
