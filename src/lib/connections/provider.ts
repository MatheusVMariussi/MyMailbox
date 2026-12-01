import type { AppDatabase } from "@/db";
import { createAccountGmailClient, type ConnectedAccount } from "./accounts";
import { createGmailProvider } from "./gmail-provider";
import type { ConnectedProvider } from "./provider-types";

/** The provider a connected account syncs and sends through, signed in with the account's stored grant. */
export function createAccountProvider(env: CloudflareEnv, db: AppDatabase, account: ConnectedAccount): ConnectedProvider {
	switch (account.provider) {
		case "gmail":
			return createGmailProvider(createAccountGmailClient(env, db, account));
	}
}
