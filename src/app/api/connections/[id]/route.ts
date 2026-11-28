import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { disconnectConnectedAccount } from "@/lib/connections/accounts";

type RouteParams = { params: Promise<{ id: string }> };

/** Disconnects an account; `?keepCopies=1` keeps its mailbox and mail as a local archive. */
export async function DELETE(request: Request, { params }: RouteParams) {
	const { id } = await params;
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const keepCopies = new URL(request.url).searchParams.get("keepCopies") === "1";
	const removed = await disconnectConnectedAccount(env, { userId: auth.user.id, accountId: id, keepCopies });
	if (!removed) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
