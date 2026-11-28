import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("external-domain", `
	export { ensureExternalDomain, ExternalDomainConflictError } from "./src/lib/domains/external.ts";
	export { listUserDomains, getDomainForUser } from "./src/lib/domains/service.ts";
	export { getMailboxDomainAddresses } from "./src/lib/mailboxes/domain-addresses.ts";
	export { resolveInboundAddress } from "./src/lib/email/routing.ts";
	export { getMailboxNotificationUserIds } from "./src/lib/realtime/utils.ts";
	export { getPrimaryDomain, hasPrimaryDomain } from "./src/lib/user.ts";
	export { listProjectDomains } from "./src/lib/projects/service.ts";
`);

// The admin owns example.com and a use-all-domains mailbox `admin@`; a second user has a Gmail
// mailbox whose provider row (gmail.com) the admin owns, as a connection would create it.
const seed = `
	INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES
		('admin', 'admin@example.com', 'hash', 'Admin', 'admin', 1, 1),
		('member', 'member@example.com', 'hash', 'Member', 'user', 0, 1);
	INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES
		('dom-real', 'admin', 'example.com', 'zone-1', 'active', 'cloudflare', 1);
	INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, use_all_domains, created_at) VALUES
		('mb-admin', 'admin', 'dom-real', 'admin', 'personal', 1, 1);
`;

async function withGmail(t) {
	const database = await newDatabase(t, seed);
	const gmailDomainId = await app.ensureExternalDomain(database.db, "Gmail.com", "admin");
	database.sqlite.exec(`
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, use_all_domains, created_at)
		VALUES ('mb-gmail', 'member', '${gmailDomainId}', 'member.personal', 'personal', 0, 1);
	`);
	return { ...database, gmailDomainId };
}

test("the provider row is created once, as an external manual-zone domain", async (t) => {
	const { db, sqlite, gmailDomainId } = await withGmail(t);
	assert.equal(await app.ensureExternalDomain(db, "gmail.com", "admin"), gmailDomainId, "a second connection reuses the row");
	const row = sqlite.prepare("SELECT hostname, status, zone_id, sending_provider, receiving_provider FROM domains WHERE id = ?").get(gmailDomainId);
	assert.deepEqual({ ...row }, { hostname: "gmail.com", status: "external", zone_id: "manual", sending_provider: "none", receiving_provider: "none" });
});

test("a managed domain cannot be turned into a provider row", async (t) => {
	const { db } = await newDatabase(t, seed);
	await assert.rejects(() => app.ensureExternalDomain(db, "example.com", "admin"), app.ExternalDomainConflictError);
});

test("domain lists, domain routes and the primary domain never expose the provider row", async (t) => {
	const { env, gmailDomainId } = await withGmail(t);
	globalThis.__testEnv = env;
	t.after(() => { delete globalThis.__testEnv; });
	assert.deepEqual((await app.listUserDomains(env, "admin")).map((domain) => domain.hostname), ["example.com"]);
	assert.equal(await app.getDomainForUser(env, "admin", gmailDomainId), null);
	assert.equal((await app.getPrimaryDomain(env)).hostname, "example.com");
});

test("a use-all-domains mailbox does not spread onto the provider domain", async (t) => {
	const { db } = await withGmail(t);
	const addresses = await app.getMailboxDomainAddresses(db, { id: "mb-admin", domainId: "dom-real", localPart: "admin", useAllDomains: true });
	assert.deepEqual(addresses, ["admin@example.com"]);
});

test("a connected mailbox is exactly its own address", async (t) => {
	const { db, gmailDomainId } = await withGmail(t);
	// Even with use_all_domains set by hand, it never spreads over the owner's managed domains.
	const addresses = await app.getMailboxDomainAddresses(db, { id: "mb-gmail", domainId: gmailDomainId, localPart: "member.personal", useAllDomains: true });
	assert.deepEqual(addresses, ["member.personal@gmail.com"]);
});

test("mail addressed to the provider domain never resolves to a mailbox", async (t) => {
	const { db } = await withGmail(t);
	assert.equal(await app.resolveInboundAddress(db, "admin@gmail.com", "stranger@example.net"), null, "a stranger's admin@gmail.com is not the admin's mailbox");
	assert.equal(await app.resolveInboundAddress(db, "member.personal@gmail.com", "stranger@example.net"), null);
	const real = await app.resolveInboundAddress(db, "admin@example.com", "someone@example.net");
	assert.equal(real?.mailbox?.mailboxId, "mb-admin");
});

test("new connected mail notifies the mailbox owner, not the provider row's owner", async (t) => {
	const { env } = await withGmail(t);
	assert.deepEqual(await app.getMailboxNotificationUserIds(env, "mb-gmail", "member"), ["member"]);
});

test("projects offer the provider domain only through the user's own connected mailbox", async (t) => {
	const { db } = await withGmail(t);
	const adminDomains = await app.listProjectDomains(db, { id: "admin", email: "admin@example.com", role: "admin" });
	assert.deepEqual(adminDomains.map((domain) => domain.hostname), ["example.com"]);
	const memberDomains = await app.listProjectDomains(db, { id: "member", email: "member@example.com", role: "user" });
	assert.deepEqual(memberDomains.map((domain) => domain.hostname), ["gmail.com"]);
});
