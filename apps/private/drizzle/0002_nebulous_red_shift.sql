CREATE TABLE `calendar_publication` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`hash` text NOT NULL,
	`payload` text NOT NULL,
	`status` text NOT NULL,
	`error` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE `publications` ADD `tokens` integer;