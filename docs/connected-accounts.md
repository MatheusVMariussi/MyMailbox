# Connected accounts (Gmail)

A connected account brings an existing Gmail mailbox into MyMailbox, both ways. Its mail is imported into
its own inbox, which you pick from the inbox switcher at the top of the sidebar, or read alongside your
other inboxes in "All inboxes". Reading, starring, archiving, trashing, reporting spam and labels done here
show up in Gmail, and changes made in Gmail show up here. Replies and new mail from that inbox go out
through Gmail itself, from your Gmail address, and appear in Gmail's Sent folder.

Connections are made by each user under **Settings → Connected accounts**, after confirming their identity
(password or passkey), on Google's own consent screen.

## What it can and cannot do

- **Permission.** The connection asks for `gmail.modify`. It can read, label, archive, trash and send mail,
  but Google does not let it delete anything permanently. "Delete forever" here removes the copy in
  MyMailbox and leaves the message in Gmail's Trash, which Gmail empties after 30 days.
- **First import.** Everything except Trash, Spam and Drafts.
- **Label colours.** Gmail only offers its own palette. A colour picked here goes to Gmail as the
  closest Gmail colour, and the colour here stays as picked. A label that got its colour from Gmail
  follows Gmail when it is changed there. A Gmail label without a colour shows the default colour here
  and stays uncoloured in Gmail. Once a colour has been picked here, a change made in Gmail is put back
  on the next sync.
- **Messages that cannot be imported.** A message gets three tries, and a run that goes down while
  importing it (a message too large for the Worker's memory, for example) counts as one. Once it has
  failed, the rest of the mailbox goes first, and a retried message over 25 MB is not downloaded again.
  A message left out stays in Gmail, and Connected accounts shows how many there are. A refused Gmail
  request (rate limit, outage) does not use up a try.
- **Attachments.** Sent through Gmail, files go as real attachments up to about 15 MB in total (the
  Worker holds the whole message in memory); larger files go as 30-day download links, as they do above
  3 MB for mail sent through Cloudflare.
- **Unsubscribing.** A mailto: unsubscribe from a connected inbox is sent through Gmail and appears in
  Gmail's Sent folder.
- **Staying in sync.** Changes made here reach Gmail within seconds. New Gmail mail and changes made in
  Gmail arrive within seconds when instant delivery is set up (below), and otherwise within five
  minutes, on the scheduled sync.
- **Not synced.**
  - Gmail drafts.
  - Snoozing, which only exists in MyMailbox.
  - Gmail's own spam verdicts are used; MyMailbox's spam filter, auto-reply and domain routing rules do
    not apply to a connected inbox.
- **Disconnecting.**
  - It revokes the connection at Google; nothing in Gmail changes.
  - You choose whether to keep the imported mail as a local archive or delete it from MyMailbox.

## Setting it up (installation owner)

Connecting needs a Google OAuth client and an encryption key for the stored tokens. Until the three
values below are set, the Connected accounts page explains that the feature is not configured.

1. **Google Cloud project.**
   - In the [Google Cloud console](https://console.cloud.google.com/), create a project.
   - Enable the **Gmail API** for it.
2. **Consent screen.**
   - Under **Google Auth Platform → Branding**, fill in the app name and support email, the
     **application home page** (`<APP_URL>`) and the **privacy policy link** (`<APP_URL>/privacy`, a
     public page every installation serves). Google refuses to publish without the last two. Leave the
     logo empty: uploading one makes Google require verification, which for `gmail.modify` includes a
     paid security assessment.
   - Under **Google Auth Platform**, choose the **External** audience.
   - Under **Data Access**, add the scopes `openid`, `email` and `https://www.googleapis.com/auth/gmail.modify`.
   - Publish the app to **In production**. An app left in **Testing** issues logins that expire after
     seven days. An unverified app works for the few accounts you connect yourself: Google shows a
     "Google hasn't verified this app" screen once, which you pass with **Advanced → Continue**.
3. **OAuth client.**
   - Under **Clients**, create a client of type **Web application**.
   - Add this authorized redirect URI: `<APP_URL>/api/connections/gmail/callback`, using the public
     origin of your installation.
   - For local development, also add `http://localhost:3000/api/connections/gmail/callback`.
4. **Secrets.** Store the client and a fresh key on the Worker:
   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   openssl rand -base64 32 | npx wrangler secret put CONNECTED_ACCOUNTS_KEY
   ```
   For `npm run dev`, put the same three names in `.dev.vars`.
5. **Migration.** Apply migration `0003_connected_accounts` from the database card in Admin, or run
   `wrangler d1 migrations apply DB --remote`.

### Instant delivery (optional)

Without it, Gmail changes arrive on the five-minute sync. With it, Gmail tells the installation through
Google Cloud Pub/Sub, within seconds. It fits Pub/Sub's free tier.

1. In the same Google Cloud project as the OAuth client, enable the **Cloud Pub/Sub API**.
2. Create a **service account** (no roles), for example `mymailbox-pubsub-push`.
3. Create a **topic**, for example `mymailbox-gmail`, without a default subscription. In its
   permissions, give `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role.
4. Create a **push subscription** on the topic:
   - endpoint `<APP_URL>/api/connections/gmail/push`;
   - authentication on, with the service account from step 2;
   - audience exactly equal to the endpoint;
   - expiration "never", and retry with exponential backoff.
5. Add two values to `vars` in `wrangler.install.json`, then deploy:
   - `GMAIL_PUBSUB_TOPIC`: `projects/<project id>/topics/mymailbox-gmail`;
   - `GMAIL_PUSH_SERVICE_ACCOUNT`: the service account's email.

Each connected mailbox is watched as soon as it connects, and every watch is renewed hourly, so
accounts connected before this was set up start within the hour. The endpoint accepts only tokens that
Google signed for that service account and audience. A push only asks for a sync run, which then reads
Gmail with the account's own access.

`CONNECTED_ACCOUNTS_KEY` encrypts every stored Google token (AES-256-GCM). If it is lost or changed, the
stored tokens can no longer be read and each account must be reconnected; the imported mail is kept.
Connected accounts and their tokens are not part of backups: after a restore, reconnect the accounts, and
the restored mail is matched again instead of imported twice.
