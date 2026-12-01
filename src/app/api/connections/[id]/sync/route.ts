import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { connectedAccounts } from "@/db/schema";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { enqueueConnectedSync } from "@/lib/connections/sync-queue";

type RouteParams = { params: Promise<{ id: string }> };

/** Runs a sync of one connected account now instead of at the next five-minute tick. */
export async function POST(request: Request, { params }: RouteParams) {
	const { id } = await params;
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const [account] = await getDb(env)
		.select({ id: connectedAccounts.id })
		.from(connectedAccounts)
		.where(and(eq(connectedAccounts.id, id), eq(connectedAccounts.userId, auth.user.id)))
		.limit(1);
	if (!account) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
	await enqueueConnectedSync(env, account.id, { waitForRunningSync: true });
	return NextResponse.json({ ok: true });
}
