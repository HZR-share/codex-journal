CREATE TABLE `billing_fx` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`revision` integer NOT NULL,
	`effective` text NOT NULL,
	`rate` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `billing_fx_revision_idx` ON `billing_fx` (`revision`);--> statement-breakpoint
CREATE TABLE `billing_prices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`revision` integer NOT NULL,
	`model` text NOT NULL,
	`effective` text NOT NULL,
	`input` text NOT NULL,
	`cached` text NOT NULL,
	`output` text NOT NULL,
	`source` text NOT NULL,
	`verified` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `billing_prices_revision_idx` ON `billing_prices` (`revision`);--> statement-breakpoint
CREATE TABLE `billing_revisions` (
	`revision` integer PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL
);
