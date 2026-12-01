import { normalizeEmailAddress } from "@/lib/email/address";
import type { BulkMailVerdict } from "@/lib/email/bulk-mail";

/** `mailboxes`-scoped sender key. A longer address is `null`, never truncated. */
const MAX_SENDER_ADDRESS = 191;

/** Lower-cased bare address of a From header value, or null when empty or too long to index. */
export function toSenderAddress(from: string): string | null {
	const address = normalizeEmailAddress(from);
	return address && address.length <= MAX_SENDER_ADDRESS ? address : null;
}

/** What `messages.category` can say besides "not classified" (null) and the manual "not a category" marker (`primary`). */
export type MessageCategory = "promotions" | "transactions";
/** Every category, in tab order (after the general inbox). */
export const MESSAGE_CATEGORIES: readonly MessageCategory[] = ["promotions", "transactions"];
export function isMessageCategory(value: unknown): value is MessageCategory {
	return value === "promotions" || value === "transactions";
}

/** A per-sender choice: always the inbox, or always one category. */
export type CategoryOverride = "inbox" | MessageCategory;

/**
 * The user's per-sender override beats everything; people the user wrote to (manual or outbound contacts)
 * belong in the inbox; then orders, payments and deliveries (`transactional`, see transactional-mail.ts) beat
 * the marketing headers, since store receipts often carry List-Unsubscribe; discussion lists and plain mail
 * are never promotions.
 */
export function decideCategory(input: { verdict: BulkMailVerdict; transactional?: boolean; override?: CategoryOverride | null; correspondent?: boolean }): MessageCategory | null {
	if (input.override) return input.override === "inbox" ? null : input.override;
	if (input.correspondent) return null;
	if (input.transactional) return "transactions";
	return input.verdict.kind === "marketing" ? "promotions" : null;
}
