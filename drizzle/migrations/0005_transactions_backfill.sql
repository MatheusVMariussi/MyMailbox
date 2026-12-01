-- Transactions (orders, payments, deliveries) joined Promotions as a message category. Every mailbox classifies its
-- last 90 days again: the backfill only touches rows without a category, so manual moves and earlier promotions stay.
-- A mailbox with the mode on is queued now; one with it off goes back to idle, so turning it on queues it.
UPDATE `mailbox_promotion_settings` SET `backfill_status` = CASE WHEN `mode` = 'off' THEN 'idle' ELSE 'pending' END, `backfill_cursor` = NULL, `backfill_scanned` = 0, `backfill_stalls` = 0, `backfill_error` = NULL;--> statement-breakpoint
