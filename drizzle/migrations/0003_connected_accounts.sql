CREATE TABLE `connected_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`provider` text NOT NULL,
	`email` text NOT NULL,
	`refresh_token_enc` text NOT NULL,
	`scopes` text NOT NULL,
	`status` text DEFAULT 'importing' NOT NULL,
	`last_error` text,
	`history_id` text,
	`writeback_cursor` integer DEFAULT 0 NOT NULL,
	`import_total` integer DEFAULT 0 NOT NULL,
	`import_done` integer DEFAULT 0 NOT NULL,
	`import_page_token` text,
	`sync_lease_until` integer,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connected_accounts_mailbox_idx` ON `connected_accounts` (`mailbox_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `connected_accounts_provider_email_idx` ON `connected_accounts` (`provider`,`email`);--> statement-breakpoint
CREATE INDEX `connected_accounts_user_idx` ON `connected_accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `connected_label_map` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` text NOT NULL,
	`remote_label_id` text NOT NULL,
	`label_id` text,
	`remote_name` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `connected_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`label_id`) REFERENCES `labels`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connected_label_map_remote_idx` ON `connected_label_map` (`account_id`,`remote_label_id`);--> statement-breakpoint
CREATE INDEX `connected_label_map_label_idx` ON `connected_label_map` (`label_id`);--> statement-breakpoint
CREATE TABLE `connected_message_refs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_thread_id` text,
	`message_id` text,
	`remote_labels` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `connected_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connected_message_refs_remote_idx` ON `connected_message_refs` (`account_id`,`remote_id`);--> statement-breakpoint
CREATE INDEX `connected_message_refs_state_idx` ON `connected_message_refs` (`account_id`,`state`);--> statement-breakpoint
CREATE INDEX `connected_message_refs_message_idx` ON `connected_message_refs` (`message_id`);--> statement-breakpoint
CREATE TABLE `oauth_states` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`code_verifier` text NOT NULL,
	`session_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `oauth_states_expires_idx` ON `oauth_states` (`expires_at`);--> statement-breakpoint
CREATE INDEX `oauth_states_user_idx` ON `oauth_states` (`user_id`);