CREATE TABLE `mailbox_appearance` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`color` text,
	`tag` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mailbox_appearance_user_mailbox_idx` ON `mailbox_appearance` (`user_id`,`mailbox_id`);--> statement-breakpoint
CREATE INDEX `mailbox_appearance_mailbox_idx` ON `mailbox_appearance` (`mailbox_id`);