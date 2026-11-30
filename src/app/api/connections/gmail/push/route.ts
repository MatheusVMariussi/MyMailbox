import { getEnv } from "@/lib/cloudflare";
import { handleGmailPush } from "@/lib/connections/gmail-push";

// Public on purpose: Pub/Sub calls it, authenticated by Google's OIDC token rather than a session.
export async function POST(request: Request) {
	return handleGmailPush(getEnv(), request);
}
