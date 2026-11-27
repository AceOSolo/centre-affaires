CREATE TABLE `google_calendar_conflicts` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`resource_id` char(36) NOT NULL,
	`booking_id` char(36) NOT NULL,
	`starts_at` datetime(3) NOT NULL,
	`ends_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `google_calendar_conflicts_id` PRIMARY KEY(`id`),
	CONSTRAINT `google_calendar_conflicts_period_valid` CHECK(`google_calendar_conflicts`.`ends_at` > `google_calendar_conflicts`.`starts_at`)
);
--> statement-breakpoint
ALTER TABLE `bookings` ADD `from_google` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `google_calendar_connections` ADD `last_read_at` datetime(3);--> statement-breakpoint
ALTER TABLE `google_calendar_connections` ADD `last_read_error_at` datetime(3);--> statement-breakpoint
ALTER TABLE `google_calendar_connections` ADD `last_read_error` text;--> statement-breakpoint
ALTER TABLE `google_calendar_conflicts` ADD CONSTRAINT `google_calendar_conflicts_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `google_calendar_conflicts` ADD CONSTRAINT `google_calendar_conflicts_booking_fk` FOREIGN KEY (`booking_id`) REFERENCES `bookings`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `google_calendar_conflicts_resource_idx` ON `google_calendar_conflicts` (`tenant_id`,`resource_id`);--> statement-breakpoint
CREATE INDEX `google_calendar_conflicts_booking_idx` ON `google_calendar_conflicts` (`tenant_id`,`booking_id`);--> statement-breakpoint
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_from_google_kind` CHECK (`bookings`.`from_google` = false or `bookings`.`kind` = 'unavailability');