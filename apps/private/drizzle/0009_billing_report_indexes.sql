CREATE INDEX `events_model_day_source_idx` ON `events` (`model`,`day`,`source`);--> statement-breakpoint
CREATE INDEX `events_source_model_day_idx` ON `events` (`source`,`model`,`day`);--> statement-breakpoint
CREATE INDEX `events_occurred_id_idx` ON `events` (occurred DESC,`id`);--> statement-breakpoint
CREATE INDEX `events_task_key_idx` ON `events` (CASE WHEN thread='' THEN id ELSE thread END,`occurred`,`id`);