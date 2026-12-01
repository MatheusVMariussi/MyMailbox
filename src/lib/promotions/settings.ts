import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { getDb } from "@/db";
import { mailboxPromotionSettings, messages } from "@/db/schema";
import { matchNothing } from "@/db/sql";
import { selectInBatches } from "@/lib/db-params";
import { MESSAGE_CATEGORIES, type MessageCategory } from "@/lib/promotions/classify-utils";

export { MESSAGE_CATEGORIES };

/** `('promotions', 'transactions')` as SQL text: fixed values, never user input. */
export const CATEGORY_LIST = sql.raw(`(${MESSAGE_CATEGORIES.map((category) => `'${category}'`).join(", ")})`);

type Db = ReturnType<typeof getDb>;
export type PromotionMode = "off" | "show" | "separate";

/** Modes of the mailboxes that have a settings row. A mailbox without a row is `off`. */
export async function loadPromotionModes(db: Db, mailboxIds: string[]): Promise<Map<string, PromotionMode>> {
	const rows = await selectInBatches(mailboxIds, (batch) => db.select({ mailboxId: mailboxPromotionSettings.mailboxId, mode: mailboxPromotionSettings.mode })
		.from(mailboxPromotionSettings)
		.where(inArray(mailboxPromotionSettings.mailboxId, batch)));
	return new Map(rows.map((row) => [row.mailboxId, row.mode]));
}


/**
 * Inbox rows, minus promotions and transactions in the given `separate` mailboxes. `undefined` when no mailbox hides
 * them. A manual `primary` stays. `otherIds` are the remaining mailboxes in scope; the shorter of the two lists is bound,
 * because D1 allows 100 parameters per query.
 */
export function inboxVisibleCondition(separateIds: string[], otherIds: string[]): SQL | undefined {
	if (separateIds.length === 0) return undefined;
	const inScope = separateIds.length <= otherIds.length ? notInArray(messages.mailboxId, separateIds) : inArray(messages.mailboxId, otherIds);
	// The categories are constants written into the SQL, so they cost none of D1's 100 bound parameters.
	return or(isNull(messages.category), sql`${messages.category} NOT IN ${CATEGORY_LIST}`, inScope);
}

/** One category's rows of the given mailboxes (those whose mode is not off). Matches nothing when all of them are off. The shorter list is bound. */
export function categoryVisibleCondition(category: MessageCategory, onIds: string[], offIds: string[]): SQL {
	if (onIds.length === 0) return matchNothing;
	const inScope = onIds.length <= offIds.length ? inArray(messages.mailboxId, onIds) : notInArray(messages.mailboxId, offIds);
	return and(eq(messages.category, category), inScope)!;
}

/**
 * The category predicate of a received-mail list, shared by the list route and reader navigation so both always agree:
 * a category view lists that category in mailboxes whose mode is not off, `inbox` hides the categories of `separate`
 * mailboxes (undefined when none is). `scope` is the mailboxes the request can see.
 */
export async function categoryScopeCondition(db: Db, scope: string[], view: MessageCategory | "inbox"): Promise<SQL | undefined> {
	const modes = await loadPromotionModes(db, scope);
	if (view !== "inbox") return categoryVisibleCondition(view, scope.filter((id) => (modes.get(id) ?? "off") !== "off"), scope.filter((id) => (modes.get(id) ?? "off") === "off"));
	return inboxVisibleCondition(scope.filter((id) => modes.get(id) === "separate"), scope.filter((id) => modes.get(id) !== "separate"));
}
