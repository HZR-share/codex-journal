CREATE INDEX `events_thread_totals_idx` ON `events` (`thread`,`total`,`occurred`);--> statement-breakpoint
CREATE INDEX `thread_projects_project_idx` ON `thread_projects` (`project_id`,`thread`);