import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { requestConnectedSyncForUser } from "./sync-queue";

/**
 * Wraps a mail-changing route so that a successful change asks for a sync run of the user's connected
 * accounts, and the change reaches Gmail in seconds instead of at the next five-minute tick. The route
 * itself is untouched; a failed request triggers nothing.
 */
export function withConnectedSync<Rest extends unknown[]>(
	handler: (request: Request, ...rest: Rest) => Promise<Response>,
): (request: Request, ...rest: Rest) => Promise<Response> {
	return async (request, ...rest) => {
		const response = await handler(request, ...rest);
		if (response.ok) {
			const env = getEnv();
			const user = await getCurrentUser(env, request).catch(() => null);
			if (user) await requestConnectedSyncForUser(env, user.id);
		}
		return response;
	};
}
