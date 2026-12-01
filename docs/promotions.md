# Categories (Promotions, Transactions) and Subscriptions

MyMailbox can set two kinds of machine mail apart from person-to-person mail: **Promotions** (bulk marketing) and **Transactions** (orders, payments and deliveries; sign-in codes, security alerts and account notices stay in the main inbox on purpose). It is off for every mailbox until you turn it on, and when it is off nothing about that mailbox changes.

## Turning it on

**Settings → Inbox → Categories** has one choice per mailbox you fully manage:

| Mode | Inbox | Promotions and Transactions | Notifications |
| --- | --- | --- | --- |
| Off (default) | Unchanged | Hidden | Unchanged |
| Label in Inbox | Unchanged, each message carries a "Promotion" or "Transaction" chip | Their own lists in the sidebar | Unchanged |
| Separate into tabs | The Inbox becomes the **General** tab; both categories leave it and its unread count | Tabs **General · Promotions · Transactions** above the list (a bottom bar on phones), each with its unread count | Promotions are not announced (open windows still refresh); transactions are |

In **All inboxes** the tabs show as soon as one mailbox separates its categories; the General tab hides only that mailbox's categories. Shortcuts: `g p` opens Promotions, `g r` Transactions.

People with read-only or send-only access to a shared mailbox see its mode but cannot change it, and cannot move, override or trash mail.

Turning a mailbox on for the first time sorts the last 90 days of mail in the background (25 messages every 5 minutes, and at most 2,000 messages a day across the installation). Settings shows the progress; a large mailbox simply takes several days. If the job stalls three times in a row it stops and Settings shows the error with a **Try again** button.

## How mail is classified

Each new message is classified once when it arrives. The first rule that answers wins:

1. Your choice for the sender (**Always for <sender>**, or Subscriptions).
2. Mail from people you have written to stays in the inbox.
3. **Transactions**: order, invoice or delivery markup that stores embed for mail clients (schema.org `Order`, `Invoice`, `ParcelDelivery`), or a subject about an order, a payment or a delivery, in Portuguese or English (see `src/lib/email/transactional-mail.ts`). A subject that reads like an offer (a percentage, a coupon, a discount, an abandoned cart) is never a transaction.
4. **Promotions**: the headers `List-Unsubscribe`, `List-Id`, `Precedence`, `Feedback-ID` and known sending-service fingerprints (see `src/lib/email/bulk-mail.ts`). Discussion lists are not promotions.

For a connected Gmail account, steps 1 and 3 apply, then Gmail's own Promotions label.

- **Move to Inbox / Promotions / Transactions** on a message sets that message. A toast then offers **Always for <sender>**. Moving to Inbox is remembered, so the background sorting never moves that message back.
- A sender choice re-files that sender's received, unfiled mail from the **last 90 days, at most 500 messages per request**. The result says how many moved and how many were left unchanged (older than 90 days, or beyond the 500 limit). Choosing again continues.
- Search: `category:promotions`, `category:transactions` (or `transacoes`), `category:primary` (or `geral`: no category).
- Webhooks: `message.inbound` gains a `category` field (`"promotions"`, `"transactions"` for orders, payments and deliveries, or `null`).
- JMAP: promotions carry the read-only keyword `$promotion`, which can be filtered with `hasKeyword` and `notKeyword`, in mailboxes where Promotions is on; with it off, JMAP is exactly as it was. The JMAP Inbox always contains promotions, whatever the mode.

## Subscriptions

**Subscriptions** (under More, and linked from Settings) lists the senders of promotions from the last 90 days: messages, last received, read rate, and whether you unsubscribed. Spam and Trash are not counted.

- **Unsubscribe** uses the same one-click, email or web-page flow as the message reader.
- **Unsubscribe and trash** unsubscribes, then moves that sender's mail to Trash.
- **Block** adds a rule that sends mail from the address to Trash.
- **Trash all** moves that exact sender's unstarred, unfiled mail from the last 90 days to Trash, at most 500 messages per request. You see a count first, and the result says how many moved and how many were left. Mail you moved to Trash stays there for the usual retention period.

Each message moved writes change-log rows on the database, so the limits keep one click from using up a small database's daily write allowance.

## Database write budget

D1 Free allows 100,000 row writes a day. Each promoted message costs about 6 writes: the row, its indexes and the change-log entry. The background sort therefore reads at most 25 messages per run and at most 2,000 messages a day for the whole installation, whatever the number of mailboxes: 2,000 x 6 = 12,000 writes, about an eighth of the allowance, so mail arriving that day keeps its room. The day is the UTC day, counted in `mailbox_promotion_settings.backfill_day` and `backfill_day_rows`. When the allowance is used up, jobs stay queued and continue after midnight UTC. Move to Promotions and Trash all are bounded by 500 messages per request for the same reason.
