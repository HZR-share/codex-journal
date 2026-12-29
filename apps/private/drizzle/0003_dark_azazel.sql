CREATE TABLE `project_name_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` text NOT NULL,
	`previous_name` text NOT NULL,
	`previous_origin` text NOT NULL,
	`previous_version` integer NOT NULL,
	`previous_quality` integer NOT NULL,
	`replacement_name` text NOT NULL,
	`changed_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `project_sources` ADD `source_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `project_sources` ADD `source_alias` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `name_origin` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `naming_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `name_quality` integer DEFAULT 0 NOT NULL;