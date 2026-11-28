import { authFetch } from "@/lib/auth/client";
import { requestError } from "@/lib/http/client-error";
import type { TranslationKey } from "@/lib/i18n/types";
import type { ConnectedAccountsState, ConnectedAccountSummary, ConnectionOutcome } from "./connected-accounts-types";

export async function loadConnectedAccounts(): Promise<ConnectedAccountsState> {
	const res = await authFetch("/api/connections", { cache: "no-store" });
	const data = (await res.json().catch(() => ({}))) as Partial<ConnectedAccountsState> & { error?: unknown };
	if (!res.ok) throw requestError(data, "Could not load connected accounts");
	return { configured: !!data.configured, migrated: data.migrated !== false, accounts: data.accounts ?? [] };
}

/** Spends the step-up token and returns Google's consent URL. */
export async function startGmailConnection(stepUpToken: string): Promise<string> {
	const res = await authFetch("/api/connections/gmail/start", {
		method: "POST",
		redirectOnUnauthorized: false,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ stepUpToken }),
	});
	const data = (await res.json().catch(() => ({}))) as { url?: string; error?: unknown; code?: unknown };
	if (!res.ok || !data.url) throw requestError(data, "Could not start the connection");
	return data.url;
}

export async function disconnectAccount(id: string, keepCopies: boolean): Promise<void> {
	const res = await authFetch(`/api/connections/${encodeURIComponent(id)}${keepCopies ? "?keepCopies=1" : ""}`, { method: "DELETE" });
	if (!res.ok) throw requestError((await res.json().catch(() => ({}))) as { error?: unknown }, "Could not disconnect the account");
}

export async function syncAccountNow(id: string): Promise<void> {
	const res = await authFetch(`/api/connections/${encodeURIComponent(id)}/sync`, { method: "POST" });
	if (!res.ok) throw requestError((await res.json().catch(() => ({}))) as { error?: unknown }, "Could not start a sync");
}

export function readConnectionOutcome(search: string): ConnectionOutcome {
	const params = new URLSearchParams(search);
	const connected = params.get("connected");
	if (connected) return { kind: "connected", email: connected };
	const error = params.get("error");
	return error ? { kind: "error", code: error } : null;
}

const ERROR_KEYS: Record<string, TranslationKey> = {
	denied: "connections.error.denied",
	invalid_state: "connections.error.invalidState",
	missing_scope: "connections.error.missingScope",
	no_refresh_token: "connections.error.noRefreshToken",
	conflict: "connections.error.conflict",
	taken: "connections.error.taken",
};

export function connectionErrorKey(code: string): TranslationKey {
	return ERROR_KEYS[code] ?? "connections.error.failed";
}

/** Import progress as a whole percentage; null before the message count is known. */
export function importPercent(account: Pick<ConnectedAccountSummary, "importTotal" | "importDone">): number | null {
	if (account.importTotal <= 0) return null;
	return Math.min(100, Math.floor((account.importDone / account.importTotal) * 100));
}

export function isSyncing(accounts: ConnectedAccountSummary[]): boolean {
	return accounts.some((account) => account.status === "importing");
}
