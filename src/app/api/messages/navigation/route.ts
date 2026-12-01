import { NextResponse } from "next/server";
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { scheduledMessageCondition } from "@/lib/email/scheduled";
import { draftsVisibleTo } from "@/lib/email/draft-access";
import { getDb } from "@/db";
import { messages } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { categoryScopeCondition } from "@/lib/promotions/settings";
import { isMessageCategory } from "@/lib/promotions/classify-utils";
import { hasLabelCondition, labelViewStatusCondition } from "@/lib/labels/service";
import { parseLabelFilter } from "@/lib/labels/label-utils";
import { parseProjectParam } from "@/lib/projects/project-utils";
import { projectFilterCondition } from "@/lib/projects/service";
import { getMailboxAccessLevel, listAccessibleMailboxIds } from "@/lib/mailboxes/access";
import { SearchQueryError, searchScopeExclusion } from "@/lib/search/conditions";
import { buildSearchFilter } from "@/lib/search/service";
import { getRequestTimeZone } from "@/lib/time/utils";
import { rowConversationKey } from "../utils";
import type { MessageFolder } from "@/hooks/types";
import type { MessageNavigationEntry } from "./types";

const folders: MessageFolder[] = ["inbox", "promotions", "transactions", "starred", "snoozed", "sent", "scheduled", "archived", "spam", "trash"];

export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

	const params = new URL(request.url).searchParams;
	const folder = params.get("folder") as MessageFolder | null;
	if (!folder || !folders.includes(folder)) {
		return NextResponse.json({ error: "Invalid folder" }, { status: 400 });
	}

	const mailboxId = params.get("mailboxId");
	const labelIds = parseLabelFilter(params.get("labelId"));
	if (labelIds === false) return NextResponse.json({ error: "Too many labels" }, { status: 400 });
	const labelId = labelIds ? labelIds.join(",") : null;
	const projectId = parseProjectParam(params.get("projectId"));
	const query = params.get("q")?.trim();
	// Prev/next of a search walk the search, which spans every folder (the list's `scope=search`).
	const searching = params.get("scope") === "search" && !!query;
	const grouped = params.get("group") === "thread";
	const around = params.get("around");
	const windowSize = Math.min(Math.max(Number(params.get("limit") ?? 250) || 250, 25), 1000);
	if (isMessageCategory(folder) && labelId) return NextResponse.json({ error: "Invalid folder" }, { status: 400 });
	const db = getDb(env);
	const conditions: SQL[] = [];
	// The mailboxes the request can see: the promotions modes below are looked up for exactly these.
	let scope: string[] = [];
	if (mailboxId) {
		const access = await getMailboxAccessLevel(db, user, mailboxId);
		if (!access?.canRead) return NextResponse.json({ error: "Mailbox not found" }, { status: 404 });
		conditions.push(eq(messages.mailboxId, mailboxId));
		scope = [mailboxId];
	} else {
		const accessibleIds = await listAccessibleMailboxIds(db, user);
		scope = accessibleIds;
		conditions.push(accessibleIds.length > 0
			? inArray(messages.mailboxId, accessibleIds)
			: eq(messages.userId, user.id));
	}

	conditions.push(draftsVisibleTo(user.id));
	if (projectId) conditions.push(projectFilterCondition(projectId));
	if (query) {
		try {
			const search = await buildSearchFilter(db, { query, timeZone: getRequestTimeZone(request, user.timeZone) }, { mailboxIds: scope, userId: user.id });
			if (search.condition) conditions.push(search.condition);
			const exclusion = searching ? searchScopeExclusion(search.folders) : null;
			if (exclusion) conditions.push(exclusion);
		} catch (error) {
			if (error instanceof SearchQueryError) return NextResponse.json({ error: error.message }, { status: 400 });
			throw error;
		}
	}

	if (searching) {
		// Composer templates are stored as messages but never listed.
		conditions.push(ne(messages.status, "template"));
	} else if (labelIds) {
		// A label view, whatever `folder` the reader came with: the same predicate as the list.
		conditions.push(hasLabelCondition(labelIds), labelViewStatusCondition);
	} else if (folder === "inbox") {
		conditions.push(eq(messages.direction, "inbound"));
		conditions.push(eq(messages.status, "received"));
		conditions.push(or(isNull(messages.snoozedUntil), lte(messages.snoozedUntil, new Date()))!);
		// Same predicate as the list, so reader prev/next never steps onto a row the list hides.
		const hidden = await categoryScopeCondition(db, scope, "inbox");
		if (hidden) conditions.push(hidden);
	} else if (isMessageCategory(folder)) {
		conditions.push(eq(messages.status, "received"));
		conditions.push(or(isNull(messages.snoozedUntil), lte(messages.snoozedUntil, new Date()))!);
		conditions.push((await categoryScopeCondition(db, scope, folder))!);
	} else if (folder === "starred") {
		conditions.push(eq(messages.starred, true));
	} else if (folder === "snoozed") {
		conditions.push(eq(messages.status, "received"));
		conditions.push(gt(messages.snoozedUntil, new Date()));
	} else if (folder === "sent") {
		conditions.push(eq(messages.direction, "outbound"));
		conditions.push(eq(messages.status, "sent"));
	} else if (folder === "scheduled") {
		conditions.push(scheduledMessageCondition(db));
	} else {
		conditions.push(eq(messages.status, folder));
	}

	const { rows, hasNewer, hasOlder } = await loadNavigationRows(db, conditions, around, windowSize);

	const entries: MessageNavigationEntry[] = [];
	if (grouped) {
		const byThread = new Map<string, MessageNavigationEntry>();
		for (const row of rows) {
			const key = rowConversationKey(row, searching);
			const unread = row.direction === "inbound" && !row.read;
			const existing = byThread.get(key);
			if (existing) existing.unread ||= unread;
			else byThread.set(key, { id: row.id, unread });
		}
		// push(...spread) passes each entry as an argument and RangeErrors on
		// large folders (~100k+ messages); append in a loop instead.
		for (const entry of byThread.values()) entries.push(entry);
	} else {
		for (const row of rows) {
			entries.push({ id: row.id, unread: row.direction === "inbound" && !row.read });
		}
	}

	return NextResponse.json({ messages: entries, hasNewer, hasOlder });
}

const NAV_COLUMNS = {
	id: messages.id,
	read: messages.read,
	direction: messages.direction,
	threadId: messages.threadId,
	status: messages.status,
};

type NavigationRow = {
	id: string;
	read: boolean;
	direction: "inbound" | "outbound";
	threadId: string | null;
	status: string;
};

type NavigationRows = {
	rows: NavigationRow[];
	hasNewer: boolean;
	hasOlder: boolean;
};

async function loadNavigationRows(
	db: AppDatabase,
	conditions: SQL[],
	around: string | null,
	windowSize: number,
): Promise<NavigationRows> {
	const base = and(...conditions);
	const fullList = async (): Promise<NavigationRows> => ({
		rows: await db
			.select(NAV_COLUMNS)
			.from(messages)
			.where(base)
			.orderBy(desc(messages.createdAt), desc(messages.id)),
		hasNewer: false,
		hasOlder: false,
	});
	if (!around) return fullList();

	const [anchor] = await db
		.select({ id: messages.id, createdAt: messages.createdAt })
		.from(messages)
		.where(and(base, eq(messages.id, around)))
		.limit(1);
	if (!anchor) return fullList();

	const newer = or(
		gt(messages.createdAt, anchor.createdAt),
		and(eq(messages.createdAt, anchor.createdAt), gt(messages.id, anchor.id)),
	)!;
	const olderOrAnchor = or(
		lt(messages.createdAt, anchor.createdAt),
		and(eq(messages.createdAt, anchor.createdAt), lte(messages.id, anchor.id)),
	)!;
	const [newerRows, olderRows] = await Promise.all([
		db.select(NAV_COLUMNS).from(messages)
			.where(and(base, newer))
			.orderBy(asc(messages.createdAt), asc(messages.id))
			.limit(windowSize + 1),
		db.select(NAV_COLUMNS).from(messages)
			.where(and(base, olderOrAnchor))
			.orderBy(desc(messages.createdAt), desc(messages.id))
			.limit(windowSize + 2),
	]);
	const hasNewer = newerRows.length > windowSize;
	const hasOlder = olderRows.length > windowSize + 1;
	const nearerNewer = hasNewer ? newerRows.slice(0, windowSize) : newerRows;
	const nearerOlder = hasOlder ? olderRows.slice(0, windowSize + 1) : olderRows;
	// Newest-first: newer rows reversed, the anchor, then older rows.
	return {
		rows: [...nearerNewer.reverse(), ...nearerOlder],
		hasNewer,
		hasOlder,
	};
}
