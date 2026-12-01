import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("gmail-push", `
	export { connectGmailAccount } from "./src/lib/connections/accounts.ts";
	export { handleGmailPush, startGmailWatch } from "./src/lib/connections/gmail-push.ts";
	export { gmailPushConfig, isNewerHistory, isWatchRenewalTick, parseGmailNotification } from "./src/lib/connections/gmail-push-utils.ts";
	export { createGoogleKeySource, verifyGoogleIdToken, GOOGLE_CERTS_URL } from "./src/lib/security/google-jwt.ts";
`);

const APP_URL = "https://mail.example.com";
const AUDIENCE = `${APP_URL}/api/connections/gmail/push`;
const SERVICE_ACCOUNT = "mymailbox-pubsub-push@project-1.iam.gserviceaccount.com";
const TOPIC = "projects/project-1/topics/mymailbox-gmail";
const EMAIL = "me@gmail.com";
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const nowSeconds = Math.floor(NOW / 1000);

const signer = await crypto.subtle.generateKey(
	{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
	true,
	["sign", "verify"],
);
const publicJwk = await crypto.subtle.exportKey("jwk", signer.publicKey);

const b64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

async function signToken(claims = {}, header = {}) {
	const head = b64url({ alg: "RS256", kid: "k1", typ: "JWT", ...header });
	const body = b64url({ iss: "https://accounts.google.com", aud: AUDIENCE, sub: "1", email: SERVICE_ACCOUNT, email_verified: true, iat: nowSeconds - 10, exp: nowSeconds + 3590, ...claims });
	const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer.privateKey, new TextEncoder().encode(`${head}.${body}`));
	return `${head}.${body}.${Buffer.from(signature).toString("base64url")}`;
}

/** Google's certificate endpoint, counting fetches; `kids` are the key ids it publishes. */
function fakeCerts(kids = ["k1"]) {
	const state = { fetches: 0, clock: NOW };
	const fetchImpl = async (url) => {
		assert.equal(String(url), app.GOOGLE_CERTS_URL);
		state.fetches += 1;
		return Response.json({ keys: kids.map((kid) => ({ ...publicJwk, kid, alg: "RS256", use: "sig" })) }, { headers: { "Cache-Control": "public, max-age=3600" } });
	};
	state.keySource = app.createGoogleKeySource(fetchImpl, () => state.clock);
	return state;
}

const expected = { audience: AUDIENCE, email: SERVICE_ACCOUNT };
const verify = (token, certs = fakeCerts()) => app.verifyGoogleIdToken(token, expected, { keySource: certs.keySource, now: NOW });

test("a token Google signed for this endpoint and service account is accepted", async () => {
	const verdict = await verify(await signToken());
	assert.equal(verdict.ok, true);
	assert.equal(verdict.claims.email, SERVICE_ACCOUNT);
});

test("tokens for another audience, signer, issuer or time are refused", async () => {
	const cases = [
		[{ aud: "https://elsewhere.example/push" }, "audience"],
		[{ email: "attacker@evil.iam.gserviceaccount.com" }, "service account"],
		[{ email_verified: false }, "service account"],
		[{ iss: "https://evil.example" }, "issuer"],
		[{ exp: nowSeconds - 120 }, "expired"],
		[{ iat: nowSeconds + 600 }, "issued in the future"],
	];
	for (const [claims, reason] of cases) {
		const verdict = await verify(await signToken(claims));
		assert.deepEqual([verdict.ok, verdict.reason], [false, reason], JSON.stringify(claims));
	}
	const wrongAudience = await verify(await signToken({ aud: "https://elsewhere.example/push" }));
	assert.equal(wrongAudience.detail, `expected ${AUDIENCE}, got https://elsewhere.example/push`, "a misconfigured subscription says what it sent");
});

test("only strict base64url tokens are read", async () => {
	const [head, body, signature] = (await signToken()).split(".");
	const standard = Buffer.from(signature, "base64url").toString("base64");
	assert.deepEqual(await verify(`${head}.${body}.${standard}`), { ok: false, reason: "malformed" });
	assert.deepEqual(await verify(`${head}.${body}.${signature}=`), { ok: false, reason: "malformed" });
});

test("a failed key fetch backs off, and cached keys keep working while Google is down", async () => {
	const state = { clock: NOW, fetches: 0, up: false };
	const fetchImpl = async () => {
		state.fetches += 1;
		if (!state.up) return new Response("down", { status: 503 });
		return Response.json({ keys: [{ ...publicJwk, kid: "k1", alg: "RS256", use: "sig" }] }, { headers: { "Cache-Control": "max-age=3600" } });
	};
	const keySource = app.createGoogleKeySource(fetchImpl, () => state.clock);
	const check = (token) => app.verifyGoogleIdToken(token, expected, { keySource, now: NOW });
	const token = await signToken();
	await assert.rejects(check(token));
	await assert.rejects(check(token));
	assert.equal(state.fetches, 1, "no fetch on every request while the endpoint is failing");
	state.clock += 31_000;
	state.up = true;
	assert.equal((await check(token)).ok, true);
	assert.equal(state.fetches, 2);
	state.clock += 3_601_000;
	state.up = false;
	assert.equal((await check(token)).ok, true, "expired keys are still used when the refresh fails");
	assert.equal(state.fetches, 3);
});

test("a tampered, unsigned or unknown-key token is refused", async () => {
	const token = await signToken();
	const [head, , signature] = token.split(".");
	const forgedBody = b64url({ iss: "https://accounts.google.com", aud: AUDIENCE, email: SERVICE_ACCOUNT, email_verified: true, iat: nowSeconds, exp: nowSeconds + 60, sub: "2" });
	assert.deepEqual(await verify(`${head}.${forgedBody}.${signature}`), { ok: false, reason: "signature" });
	assert.deepEqual(await verify(await signToken({}, { alg: "none" })), { ok: false, reason: "algorithm" });
	assert.deepEqual(await verify(await signToken({}, { kid: "k9" })), { ok: false, reason: "unknown key" });
	assert.deepEqual(await verify("not-a-token"), { ok: false, reason: "malformed" });
});

test("Google's keys are cached, and an unknown key id refetches them at most once a minute", async () => {
	const certs = fakeCerts();
	await verify(await signToken(), certs);
	await verify(await signToken(), certs);
	assert.equal(certs.fetches, 1, "a known key is served from the cache");
	const unknown = await signToken({}, { kid: "rotated" });
	await verify(unknown, certs);
	assert.equal(certs.fetches, 1, "keys fetched less than a minute ago are not fetched again for an unknown kid");
	certs.clock += 61_000;
	await verify(unknown, certs);
	await verify(unknown, certs);
	assert.equal(certs.fetches, 2, "after a minute an unknown kid refetches once, not on every forged token");
	certs.clock += 3_600_000;
	await verify(await signToken(), certs);
	assert.equal(certs.fetches, 3, "the cache follows Google's max-age");
});

test("push configuration needs the topic, the service account and APP_URL", () => {
	assert.deepEqual(app.gmailPushConfig({ GMAIL_PUBSUB_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SERVICE_ACCOUNT, APP_URL: `${APP_URL}/` }), { topic: TOPIC, serviceAccount: SERVICE_ACCOUNT, audience: AUDIENCE });
	assert.equal(app.gmailPushConfig({ GMAIL_PUBSUB_TOPIC: TOPIC, APP_URL }), null);
	assert.equal(app.gmailPushConfig({ GMAIL_PUBSUB_TOPIC: "mymailbox-gmail", GMAIL_PUSH_SERVICE_ACCOUNT: SERVICE_ACCOUNT, APP_URL }), null, "the topic is the full resource name");
});

test("notifications, history positions and the renewal tick", () => {
	const body = { message: { data: Buffer.from(JSON.stringify({ emailAddress: "Me@Gmail.com", historyId: 9876543210 })).toString("base64") } };
	assert.deepEqual(app.parseGmailNotification(body), { emailAddress: EMAIL, historyId: "9876543210" });
	assert.equal(app.parseGmailNotification({ message: { data: b64url({ historyId: "1" }) } }), null);
	assert.equal(app.parseGmailNotification(null), null);
	assert.equal(app.isNewerHistory("18446744073709551615", "18446744073709551614"), true, "history ids are compared as 64-bit numbers");
	assert.equal(app.isNewerHistory("100", "100"), false);
	assert.equal(app.isNewerHistory("100", null), true);
	assert.equal(app.isWatchRenewalTick("*/5 * * * *", Date.UTC(2026, 10, 30, 13, 0)), true);
	assert.equal(app.isWatchRenewalTick("*/5 * * * *", Date.UTC(2026, 10, 30, 13, 5)), false);
	assert.equal(app.isWatchRenewalTick("0 2 * * *", Date.UTC(2026, 10, 30, 2, 0)), false);
});

const seed = `INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_at) VALUES ('owner', 'owner@example.com', 'hash', 'Owner', 'admin', 1, 1);`;

async function setup(t, overrides = {}) {
	const database = await newDatabase(t, seed);
	const queued = [];
	const env = {
		...database.env,
		OUTBOUND_QUEUE: { send: async (body) => { queued.push(body); } },
		CONNECTED_ACCOUNTS_KEY: Buffer.alloc(32, 7).toString("base64"),
		GOOGLE_CLIENT_ID: "id",
		GOOGLE_CLIENT_SECRET: "secret",
		APP_URL,
		GMAIL_PUBSUB_TOPIC: TOPIC,
		GMAIL_PUSH_SERVICE_ACCOUNT: SERVICE_ACCOUNT,
		...overrides,
	};
	globalThis.__testEnv = env;
	t.after(() => { delete globalThis.__testEnv; });
	const client = { async getProfile() { return { emailAddress: EMAIL, historyId: "500", messagesTotal: 0 }; } };
	const connection = await app.connectGmailAccount(env, {
		user: { id: "owner", name: "Owner" },
		tokens: { accessToken: "a", expiresAt: new Date(NOW + 3_600_000), refreshToken: "1//r", scope: "x" },
		client,
	});
	database.sqlite.prepare("UPDATE connected_accounts SET history_id = '500'").run();
	const certs = fakeCerts();
	const push = async ({ email = EMAIL, historyId = "501", token, data } = {}) => {
		const notification = data ?? Buffer.from(JSON.stringify({ emailAddress: email, historyId })).toString("base64");
		const request = new Request(AUDIENCE, {
			method: "POST",
			headers: { Authorization: `Bearer ${token ?? await signToken()}`, "Content-Type": "application/json" },
			body: JSON.stringify({ message: { data: notification, messageId: "1" }, subscription: "projects/project-1/subscriptions/mymailbox-gmail-push" }),
		});
		return app.handleGmailPush(env, request, { keySource: certs.keySource, now: NOW });
	};
	return { ...database, env, queued, connection, push, certs };
}

test("a push for a connected address past its synced position asks for one sync run", async (t) => {
	const ctx = await setup(t);
	const response = await ctx.push({ historyId: "501" });
	assert.equal(response.status, 204);
	assert.equal(ctx.queued.length, 1);
	const [{ requestedAt, ...run }] = ctx.queued;
	assert.deepEqual(run, { kind: "connected.sync", accountId: ctx.connection.accountId });
	assert.ok(Math.abs(requestedAt - Date.now()) < 60_000, "stamped, so a run in progress does not swallow it");
});

test("a push the account already synced past, or for another address, is acknowledged and ignored", async (t) => {
	const ctx = await setup(t);
	assert.equal((await ctx.push({ historyId: "500" })).status, 204);
	assert.equal((await ctx.push({ email: "someone@gmail.com" })).status, 204);
	assert.equal((await ctx.push({ data: "not base64 json" })).status, 204, "an authenticated but unreadable push is not redelivered forever");
	assert.deepEqual(ctx.queued, []);
});

test("a push without a valid Google token is refused and syncs nothing", async (t) => {
	const ctx = await setup(t);
	assert.equal((await ctx.push({ token: await signToken({ aud: `${APP_URL}/other` }) })).status, 401);
	const request = new Request(AUDIENCE, { method: "POST", body: "{}" });
	assert.equal((await app.handleGmailPush(ctx.env, request, { keySource: ctx.certs.keySource, now: NOW })).status, 401);
	assert.deepEqual(ctx.queued, []);
});

test("without the push settings the endpoint does not exist", async (t) => {
	const ctx = await setup(t, { GMAIL_PUBSUB_TOPIC: undefined });
	assert.equal((await ctx.push()).status, 404);
	assert.deepEqual(ctx.queued, []);
});

test("Google's keys being unavailable asks Pub/Sub to deliver again", async (t) => {
	const ctx = await setup(t);
	const failing = app.createGoogleKeySource(async () => new Response("down", { status: 503 }), () => NOW);
	const request = new Request(AUDIENCE, { method: "POST", headers: { Authorization: `Bearer ${await signToken()}` }, body: "{}" });
	assert.equal((await app.handleGmailPush(ctx.env, request, { keySource: failing, now: NOW })).status, 503);
});

test("starting a watch uses the configured topic and never fails the caller", async () => {
	const topics = [];
	const working = { async watch(topic) { topics.push(topic); return { historyId: "1", expiration: "2" }; } };
	const env = { GMAIL_PUBSUB_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SERVICE_ACCOUNT, APP_URL };
	assert.equal(await app.startGmailWatch(env, working, "acct"), true);
	assert.deepEqual(topics, [TOPIC]);
	const failing = { async watch() { throw new Error("topic not found"); } };
	assert.equal(await app.startGmailWatch(env, failing, "acct"), false);
	assert.equal(await app.startGmailWatch({ APP_URL }, working, "acct"), false, "without push settings no watch starts");
	assert.equal(topics.length, 1);
});
