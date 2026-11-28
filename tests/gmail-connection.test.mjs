import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("gmail-connection", `
	export { createGmailAuthorization, consumeGmailAuthorization, getGoogleOAuthConfig, isGmailConnectionConfigured, ConnectionsNotConfiguredError } from "./src/lib/connections/gmail-oauth.ts";
	export { buildAuthorizationUrl, pkceChallenge, hasGmailAccess, connectionResultPath, GMAIL_MODIFY_SCOPE } from "./src/lib/connections/gmail-oauth-utils.ts";
	export { connectGmailAccount, disconnectConnectedAccount, listConnectedAccounts, isConnectedMailbox, ConnectionTakenError, MissingRefreshTokenError } from "./src/lib/connections/accounts.ts";
	export { decryptSecret } from "./src/lib/security/encryption.ts";
`);

const KEY = Buffer.alloc(32, 3).toString("base64");
const CONFIG = { clientId: "client-id", clientSecret: "client-secret", redirectUri: "https://mail.example/api/connections/gmail/callback" };
const seed = `
	INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES
		('admin', 'admin@example.com', 'hash', 'Admin', 'admin', 1, 1),
		('member', 'member@example.com', 'hash', 'Member Name', 'user', 0, 1);
	INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('dom-real', 'admin', 'example.com', 'zone-1', 'active', 1);
`;

async function setup(t) {
	const database = await newDatabase(t, seed);
	const env = { ...database.env, CONNECTED_ACCOUNTS_KEY: KEY, GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret" };
	globalThis.__testEnv = env;
	t.after(() => { delete globalThis.__testEnv; });
	return { ...database, env };
}

const fakeClient = (emailAddress) => ({ getProfile: async () => ({ emailAddress, historyId: "100", messagesTotal: 3 }) });
const tokens = (refreshToken = "1//refresh") => ({ accessToken: "ya29.access", expiresAt: new Date(Date.now() + 3_600_000), refreshToken, scope: `openid email ${app.GMAIL_MODIFY_SCOPE}` });

test("the consent URL asks for offline gmail.modify access with PKCE", async () => {
	const url = new URL(app.buildAuthorizationUrl({ ...CONFIG, state: "s1", codeChallenge: "c1" }));
	assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
	assert.equal(url.searchParams.get("scope"), `openid email ${app.GMAIL_MODIFY_SCOPE}`);
	assert.equal(url.searchParams.get("access_type"), "offline");
	assert.equal(url.searchParams.get("prompt"), "consent");
	assert.equal(url.searchParams.get("code_challenge_method"), "S256");
	assert.equal(url.searchParams.get("redirect_uri"), CONFIG.redirectUri);
	const verifier = "a-verifier-of-enough-length-for-the-pkce-rules-1234";
	assert.equal(await app.pkceChallenge(verifier), createHash("sha256").update(verifier).digest("base64url"));
});

test("a state works once, for the session that started it, within ten minutes", async (t) => {
	const { db } = await setup(t);
	const start = new Date("2026-11-28T10:00:00Z");
	const url = new URL(await app.createGmailAuthorization(db, CONFIG, { userId: "member", sessionToken: "session-a", now: start }));
	const state = url.searchParams.get("state");
	assert.equal(await app.consumeGmailAuthorization(db, { state, sessionToken: "session-b", now: start }), null, "another session cannot use it");
	// The wrong session already spent it: a state is single-use whoever presents it.
	assert.equal(await app.consumeGmailAuthorization(db, { state, sessionToken: "session-a", now: start }), null);

	const secondUrl = new URL(await app.createGmailAuthorization(db, CONFIG, { userId: "member", sessionToken: "session-a", now: start }));
	const second = secondUrl.searchParams.get("state");
	const claimed = await app.consumeGmailAuthorization(db, { state: second, sessionToken: "session-a", now: new Date(start.getTime() + 60_000) });
	assert.equal(claimed.userId, "member");
	assert.equal(await app.pkceChallenge(claimed.codeVerifier), secondUrl.searchParams.get("code_challenge"), "the stored verifier matches the challenge sent to Google");
	assert.equal(await app.consumeGmailAuthorization(db, { state: second, sessionToken: "session-a", now: start }), null, "used once");

	const late = new URL(await app.createGmailAuthorization(db, CONFIG, { userId: "member", sessionToken: "session-a", now: start })).searchParams.get("state");
	assert.equal(await app.consumeGmailAuthorization(db, { state: late, sessionToken: "session-a", now: new Date(start.getTime() + 11 * 60_000) }), null, "expired");
});

test("the installation needs the client, the secret and a 32-byte key", () => {
	assert.equal(app.isGmailConnectionConfigured({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", CONNECTED_ACCOUNTS_KEY: KEY }), true);
	assert.equal(app.isGmailConnectionConfigured({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }), false);
	assert.equal(app.isGmailConnectionConfigured({ GOOGLE_CLIENT_ID: "id", CONNECTED_ACCOUNTS_KEY: KEY }), false);
	assert.throws(() => app.getGoogleOAuthConfig({}, "https://mail.example"), app.ConnectionsNotConfiguredError);
	assert.equal(app.getGoogleOAuthConfig({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", CONNECTED_ACCOUNTS_KEY: KEY }, "https://mail.example").redirectUri, "https://mail.example/api/connections/gmail/callback");
});

test("gmail.modify must survive the consent screen", () => {
	assert.equal(app.hasGmailAccess(`openid ${app.GMAIL_MODIFY_SCOPE} email`), true);
	assert.equal(app.hasGmailAccess("openid email"), false);
	assert.equal(app.connectionResultPath({ connected: "me@gmail.com" }), "/settings/connected-accounts?connected=me%40gmail.com");
	assert.equal(app.connectionResultPath({ error: "denied" }), "/settings/connected-accounts?error=denied");
});

test("connecting creates a gmail.com mailbox and stores the token encrypted", async (t) => {
	const { env, sqlite } = await setup(t);
	const result = await app.connectGmailAccount(env, { user: { id: "member", name: "Member Name" }, tokens: tokens(), client: fakeClient("Member.Personal@gmail.com") });
	assert.equal(result.email, "member.personal@gmail.com");
	assert.equal(result.reconnected, false);
	const mailbox = sqlite.prepare("SELECT m.user_id, m.local_part, m.display_name, m.use_all_domains, d.hostname, d.status, d.user_id AS domain_owner FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?").get(result.mailboxId);
	assert.deepEqual({ ...mailbox }, { user_id: "member", local_part: "member.personal", display_name: "Member Name", use_all_domains: 0, hostname: "gmail.com", status: "external", domain_owner: "admin" });
	const account = sqlite.prepare("SELECT refresh_token_enc, status FROM connected_accounts WHERE id = ?").get(result.accountId);
	assert.equal(account.status, "importing");
	assert.doesNotMatch(account.refresh_token_enc, /refresh/);
	assert.equal(await app.decryptSecret(account.refresh_token_enc, KEY), "1//refresh");
});

test("connecting again updates the token; another user cannot take the address", async (t) => {
	const { env, sqlite, db } = await setup(t);
	const first = await app.connectGmailAccount(env, { user: { id: "member", name: "Member" }, tokens: tokens(), client: fakeClient("me@gmail.com") });
	sqlite.prepare("UPDATE connected_accounts SET status = 'reauth_required', history_id = '900' WHERE id = ?").run(first.accountId);
	const again = await app.connectGmailAccount(env, { user: { id: "member", name: "Member" }, tokens: tokens("1//newer"), client: fakeClient("me@gmail.com") });
	assert.equal(again.reconnected, true);
	assert.equal(again.accountId, first.accountId);
	const row = sqlite.prepare("SELECT status, refresh_token_enc FROM connected_accounts WHERE id = ?").get(first.accountId);
	assert.equal(row.status, "active", "a reconnected account that had synced resumes");
	assert.equal(await app.decryptSecret(row.refresh_token_enc, KEY), "1//newer");
	await assert.rejects(() => app.connectGmailAccount(env, { user: { id: "admin", name: "Admin" }, tokens: tokens(), client: fakeClient("me@gmail.com") }), app.ConnectionTakenError);
	assert.equal((await app.listConnectedAccounts(db, "member")).length, 1);
	await assert.rejects(() => app.connectGmailAccount(env, { user: { id: "member", name: "M" }, tokens: tokens(null), client: fakeClient("other@gmail.com") }), app.MissingRefreshTokenError);
});

test("disconnecting revokes the token and either keeps the mailbox or deletes its mail", async (t) => {
	const database = await setup(t);
	const { env, sqlite } = database;
	const revoked = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => { revoked.push(String(init?.body)); return new Response(null, { status: 200 }); };
	t.after(() => { globalThis.fetch = originalFetch; });

	const kept = await app.connectGmailAccount(env, { user: { id: "member", name: "M" }, tokens: tokens("1//keep"), client: fakeClient("keep@gmail.com") });
	assert.equal(await app.disconnectConnectedAccount(env, { userId: "admin", accountId: kept.accountId, keepCopies: true }), false, "only the owner disconnects");
	assert.equal(await app.isConnectedMailbox(database.db, kept.mailboxId), true, "a live connection's inbox is removed by disconnecting");
	assert.equal(await app.disconnectConnectedAccount(env, { userId: "member", accountId: kept.accountId, keepCopies: true }), true);
	assert.equal(await app.isConnectedMailbox(database.db, kept.mailboxId), false, "a kept archive is an ordinary inbox again");
	assert.match(revoked[0], /token=1%2F%2Fkeep/);
	assert.ok(sqlite.prepare("SELECT 1 FROM mailboxes WHERE id = ?").get(kept.mailboxId), "kept as a local archive");

	const gone = await app.connectGmailAccount(env, { user: { id: "member", name: "M" }, tokens: tokens(), client: fakeClient("gone@gmail.com") });
	sqlite.exec(`INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, status, read, starred, created_at) VALUES ('msg-1', 'member', '${gone.mailboxId}', 'inbound', 'a@b.c', 'gone@gmail.com', 'received', 0, 0, 1)`);
	await app.disconnectConnectedAccount(env, { userId: "member", accountId: gone.accountId, keepCopies: false });
	assert.equal(sqlite.prepare("SELECT 1 FROM mailboxes WHERE id = ?").get(gone.mailboxId), undefined);
	assert.equal(sqlite.prepare("SELECT 1 FROM messages WHERE id = 'msg-1'").get(), undefined);
});
