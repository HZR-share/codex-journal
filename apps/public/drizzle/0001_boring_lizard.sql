CREATE TABLE `public_calendar` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `public_notes` ADD `tokens` integer;