# Security notes for inbound mail

## First-run setup

Until the first admin account exists, `/setup` can create that account and provision DNS and Email Routing with the operator's `CF_TOKEN`. Every setup request (`/api/setup/prepare`, `/api/setup/domain`, `/api/setup/domain/mx` and `/api/auth/register`) must therefore carry the `SETUP_TOKEN` Worker secret, which the setup page asks for. The token is hashed and compared in constant time, and each request spends the per-IP sign-in budget. Without the secret, setup is refused on every host except `localhost` and `127.0.0.1`. Only one primary admin can exist (a unique index enforces it), and a database error while checking for one keeps setup closed. The one public setup route, `GET /api/setup/status`, answers only whether an admin and a primary domain exist; the domain's name comes from `/api/setup/prepare`, behind the token.

## Deleted attachments stay in the original message

Deleting an attachment removes its stored file and its row, so it can no longer be
downloaded, previewed or shared. The message's original MIME (`rawR2Key`) is a faithful
copy of what arrived and is not rewritten, so **Download original** and the JMAP raw
blob still contain the attachment bytes. Delete the whole message to remove the original.

Public shared-file links stop working as soon as the message is moved to trash or spam
or its mailbox is disabled; they also expire on their own.

## Authentication results

SPF, DKIM and DMARC come from the `Authentication-Results` header Cloudflare Email Routing
writes (authserv-id `mx.cloudflare.net`). A failure in any such clause wins over a pass.

The message details panel (`readCloudflareAuthentication` in `src/lib/email/provider-trace.ts`) shows the
topmost `Authentication-Results` only, and only when its authserv-id is exactly `mx.cloudflare.net`, it
comes before every header of the sender's message, and that leading block also holds Cloudflare's own trace
(its `Received` hop, `Received-SPF` or ARC record): Cloudflare prepends its trace, so anything lower down
was written by the sender. Mail with no such header is shown as unverified.

Sender-written `Authentication-Results`, `Received-SPF` and `Received` headers are never
trusted.

## Webhooks

Webhook URLs must be `https://` on a public host. Redirects are not followed, and hooks
saved before this rule are re-checked at delivery. Mail filed as spam or trash does not
trigger `message.inbound`. A webhook copies message content to the URL, so creating one, changing its URL, adding events or switching a disabled one back on needs the same fresh proof as other sensitive changes (step-up action `webhook.change`); existing webhooks keep working, and switching one off or rotating the secret needs none.

## Forwarding loop guard

Mail MyMailbox forwards carries `X-MyMailbox-Forwarded`, an HMAC keyed with a server secret
(`CF_TOKEN` or `CF_API_KEY`). A sender cannot switch forwarding
off by adding the header. With none of those set the header falls back to `1`.

## Attachments

MyMailbox does not run an antivirus engine. What it does instead:

* Every attachment is judged from its name and type: programs and scripts, macro-enabled
  Office files, double extensions such as `invoice.pdf.exe`, hidden bidi characters, and
  containers that hide other files (HTML, SVG, disk images, archives).
* ZIP files are inspected without extracting anything: the file names in the central
  directory are read with two bounded range requests (at most 1000 entries and 1 MiB of
  directory). Password-protected or unreadable archives are flagged.
* A flagged attachment shows the reasons in the viewer, and the download stays disabled
  until the user ticks "I understand the risk". The server refuses an unacknowledged
  download of a flagged file with HTTP 409, so a direct link cannot bypass it.

This stops one-click downloads of things that are dangerous by design. It does not find
malware in an ordinary-looking PDF or image; put ClamAV or a provider scan in front of the
server if you need that.

## Web sessions

The web app signs in with the `ep_session` cookie only: it is `HttpOnly`, `SameSite=Lax` and `Secure` on HTTPS, and the session token never appears in a response body or in browser storage, so a script injected into a page cannot read it. A session token sent as `Authorization: Bearer` is not accepted anywhere; API keys and app passwords keep their own Bearer and Basic authentication. Every state-changing request that authenticates with the cookie must come from the app's own origin (`Sec-Fetch-Site: same-origin`, or a matching `Origin`), whatever other headers it carries.

So that the installed app opens at once, the browser keeps a copy of what the mail views first show: the mailboxes, labels, projects, counts and the first page of each folder (senders, subjects and snippets, not message bodies or attachments). It lives in the page's `localStorage` under a key that changes at every sign-in, is deleted at sign-out and sign-in, and is replaced by the server's answer within a second of opening. The service worker stores only the page shell (the same HTML for every account) and the build's static files, never API answers. On a shared computer, sign out rather than closing the tab.

## Sign-in throttling

* **Per IP:** sign-in, the second step, step-up, first-run setup and app-password guesses spend the `LOGIN_RATE_LIMIT` (or `DEVICE_LOGIN_RATE_LIMIT`) binding. In production a missing binding refuses the request and logs why; a binding that throws lets the request through (so a limiter outage does not lock everyone out) and logs the error.
* **Per account, across all IPs:** at most 10 wrong passwords in 15 minutes, shared between sign-in, step-up, inline confirmations of security changes and the current password on a password change (so a stolen session is not a password oracle), and at most 5 wrong second-factor codes in 15 minutes, shared between the login second step and step-up. Each attempt is recorded in `audit_logs` (`auth.password_failed`, `auth.second_factor_failed`) before the secret is checked, so parallel guesses count; a correct one removes its own entry. Passkey sign-in does not spend the password budget.
* **A locked account looks like a wrong password:** once the budget is spent, password sign-in answers `401 invalid_credentials` (the same status, body and headers as a wrong password or an unknown email) until the window passes, even for the right password, and logs the lockout on the server. A distinct answer would tell an attacker that the address has an account. Step-up, inline confirmations and password changes, which already know the signed-in user, still answer `429`.
* **Timing:** an unknown email records an attempt that counts against no account and costs one bcrypt comparison against a dummy hash, as a passkey-only account and a locked account do, so a guess takes about as long whatever the address. A lockout additionally deletes its own attempt row, one small write.
* **Trade-off:** anyone who knows an address can lock its password sign-in for 15 minutes with 10 wrong guesses (spread over any number of IPs), and the owner then sees only "Invalid email or password." Passkeys are unaffected, so an account with a passkey can still sign in; otherwise wait for the window to pass. Unknown addresses are never locked; their guesses are bounded by the per-IP limiter.

## Content-Security-Policy

In production no inline script runs unless the server allowed it for that response:

* Every HTML page gets a fresh random nonce (`worker.ts` with `src/lib/security/document-csp.ts`). The Worker puts it in a `Content-Security-Policy` request header for vinext, which stamps it on every inline script the framework emits (the RSC payload, the navigation bootstrap, React's streaming scripts, module preloads), and sends the same policy on the response. A nonce a client sends is replaced, never used.
* The three constant inline scripts the app renders itself (theme and sidebar bootstrap in the root layout, the splash guard) are allowed by SHA-256 hash, computed from the same constants (`src/lib/security/inline-scripts.ts`). A new inline script must be added there or it is blocked.
* Responses that are not HTML pages carry the same policy without a nonce. `style-src` keeps `'unsafe-inline'`: email bodies, React style props and the Turnstile widget set inline styles.
* `connect-src` is `'self'` (which covers the same-host realtime WebSocket) plus Turnstile; `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` (with `X-Frame-Options: DENY`). Attachment previews are the one exception: the attachment route sends its own sandboxed policy with `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, because the attachment viewer frames PDFs. On Workers a route's own security headers are the ones that ship; `next.config.ts` only fills in headers a route did not set.

The development server keeps `'unsafe-inline'` and `'unsafe-eval'` for Vite's client and hot reload.

## App passwords

An app password lets a mail app sign in without your account password and without a second step, so it is treated like any other security change:

- Creating one needs a fresh confirmation (password plus authenticator code, or a passkey) that is good for that action only and can be used once. The same confirmation is required to create an API key that carries the `jmap` scope (Settings > API keys), since that key signs in the same way.
- It is 16 random characters, stored only as a SHA-256 digest, and shown once. It is limited to JMAP and to the mailboxes you pick. It cannot call the `/api` endpoints or open the web app.
- JMAP accepts an app password (or any JMAP key) as a Bearer token or as the password of HTTP Basic, never the account password. Basic shares the guess limit below but is still accepted over plain HTTP for compatibility with existing LAN clients; put it behind HTTPS so the key is not sent in the clear. Bearer is not rate limited.
- Wrong guesses are rate limited: a secret the server has not verified recently spends a per-client budget (by IP address, IPv6 by /64) before it is looked up. A request with no known IP is limited per key being guessed rather than in one shared bucket. The limiter is the platform rate-limit binding (`DEVICE_LOGIN_RATE_LIMIT`, or `LOGIN_RATE_LIMIT`); in production a missing binding refuses the request instead of leaving guesses unlimited.
- Settings > App passwords shows when each one was last used, over which protocol and from which IP address, and revokes it at once.
- Changing or resetting the password, changing two-step sign-in, an administrator resetting the account and "sign out everywhere" delete every app password and older JMAP-only key (keys created before app passwords existed whose only scope is `jmap`, the ones listed under App passwords). API keys that combine `jmap` with other scopes (send, read) are general API keys and are not revoked; revoke them under Settings > API keys.
