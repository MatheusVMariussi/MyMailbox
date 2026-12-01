import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isMissingTableError } from "@/lib/database-errors";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { saveMailboxAppearance } from "@/lib/mailboxes/appearance";
import { parseMailboxAppearance } from "@/lib/mailboxes/appearance-utils";

type Params = { params: Promise<{ id: string }> };

/** Sets how the signed-in user sees this mailbox in mixed lists (colour and tag); anyone who can read it may. */
export async function PUT(request: Request, { params }: Params) {
	const { id } = await params;
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const db = getDb(env);
	const access = await getMailboxAccessLevel(db, auth.user, id);
	if (!access?.canRead) return NextResponse.json({ error: "Mailbox not found" }, { status: 404 });
	const parsed = parseMailboxAppearance(await request.json().catch(() => null));
	if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
	try {
		await saveMailboxAppearance(db, auth.user.id, id, parsed);
	} catch (error) {
		if (isMissingTableError(error)) return NextResponse.json({ error: "Apply the pending database migration first" }, { status: 503 });
		throw error;
	}
	return NextResponse.json({ appearance: parsed.color || parsed.tag ? parsed : null });
}
