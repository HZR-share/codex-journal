ALTER TABLE `events` ADD `source` text DEFAULT 'codex' NOT NULL;--> statement-breakpoint
ALTER TABLE `events` ADD `cached_known` integer DEFAULT 1 NOT NULL;