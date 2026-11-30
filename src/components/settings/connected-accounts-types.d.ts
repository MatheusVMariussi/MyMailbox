export type ConnectedAccountStatus = "importing" | "active" | "reauth_required" | "error";

export type ConnectedAccountSummary = {
	id: string;
	provider: "gmail";
	email: string;
	mailboxId: string;
	status: ConnectedAccountStatus;
	lastError: string | null;
	importTotal: number;
	importDone: number;
	/** Messages the import gave up on; they stay in Gmail. */
	importSkipped: number;
	lastSyncedAt: string | null;
	createdAt: string;
};

export type ConnectedAccountsState = {
	/** The installation has a Google OAuth client and a token key. */
	configured: boolean;
	/** Migration 0003 is applied. */
	migrated: boolean;
	accounts: ConnectedAccountSummary[];
};

/** What the callback put in the query string when it sent the browser back. */
export type ConnectionOutcome = { kind: "connected"; email: string } | { kind: "error"; code: string } | null;
