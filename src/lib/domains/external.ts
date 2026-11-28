import { and, eq, ne, type SQL } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { domains } from "@/db/schema";
import { newId } from "@/lib/ids";

/**
 * A provider's domain (gmail.com) holding the mailboxes of connected accounts. `mailboxes.domain_id` is
 * NOT NULL, so a connected mailbox still points at a `domains` row, which gives it its address through the
 * usual mailbox-to-domain join. The row is never a managed domain: it is not routed, set up, listed or
 * offered anywhere, and every `status = 'active'` filter (inbound resolution, `use_all_domains`, alias and
 * account pickers) skips it on its own.
 */
export const EXTERNAL_DOMAIN_STATUS = "external";

/** The Cloudflare helpers skip `manual` zones, so a call that reaches an external row does nothing. */
export const EXTERNAL_DOMAIN_ZONE = "manual";

export class ExternalDomainConflictError extends Error {
	constructor(readonly hostname: string) {
		super(`${hostname} cannot be both a managed domain and the provider domain of connected accounts`);
		this.name = "ExternalDomainConflictError";
	}
}

export function isExternalDomain(domain: { status: string } | null | undefined): boolean {
	return domain?.status === EXTERNAL_DOMAIN_STATUS;
}

/** Matches managed domains only; add it to every query that lists or manages domains (`status` is NOT NULL). */
export function managedDomainCondition(): SQL {
	return ne(domains.status, EXTERNAL_DOMAIN_STATUS);
}

/** `managedDomainCondition` combined with another condition (undefined conditions are dropped). */
export function managedDomainsWhere(...conditions: (SQL | undefined)[]): SQL {
	return and(managedDomainCondition(), ...conditions) as SQL;
}

/**
 * The external row for a provider hostname, created on first use. Owned by `ownerUserId` (the primary
 * admin): account deletion hands it to the next primary admin instead of letting the owner cascade take
 * every connected mailbox with it. Refuses a hostname this installation manages as a real domain.
 */
export async function ensureExternalDomain(db: AppDatabase, hostname: string, ownerUserId: string): Promise<string> {
	const normalized = hostname.trim().toLowerCase();
	const [existing] = await db.select({ id: domains.id, status: domains.status }).from(domains).where(eq(domains.hostname, normalized)).limit(1);
	if (existing) {
		if (!isExternalDomain(existing)) throw new ExternalDomainConflictError(normalized);
		return existing.id;
	}
	const id = newId("dom");
	await db.insert(domains).values({
		id,
		userId: ownerUserId,
		hostname: normalized,
		zoneId: EXTERNAL_DOMAIN_ZONE,
		status: EXTERNAL_DOMAIN_STATUS,
		sendingProvider: "none",
		receivingProvider: "none",
		routingEnabled: false,
		sendingEnabled: false,
		dnsSkipped: true,
	}).onConflictDoNothing();
	// A concurrent first connection may have inserted the same hostname.
	const [row] = await db.select({ id: domains.id, status: domains.status }).from(domains).where(eq(domains.hostname, normalized)).limit(1);
	if (!row || !isExternalDomain(row)) throw new ExternalDomainConflictError(normalized);
	return row.id;
}
