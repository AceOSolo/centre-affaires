CREATE TABLE `request_alert_recipients` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`request_type` enum('salles','bureaux','domiciliation','vehicules','materiel','autres') NOT NULL,
	`staff_member_id` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `request_alert_recipients_id` PRIMARY KEY(`id`),
	CONSTRAINT `request_alert_recipients_member_key` UNIQUE(`tenant_id`,`request_type`,`staff_member_id`)
);
--> statement-breakpoint
ALTER TABLE `auth_users` ADD `password_change_required` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `request_alert_recipients` ADD CONSTRAINT `request_alert_recipients_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `request_alert_recipients` ADD CONSTRAINT `request_alert_recipients_staff_member_id_staff_members_id_fk` FOREIGN KEY (`staff_member_id`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `request_alert_recipients_member_idx` ON `request_alert_recipients` (`staff_member_id`);
