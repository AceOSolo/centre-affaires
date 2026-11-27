CREATE TABLE `client_mail_billing` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`client_id` char(36) NOT NULL,
	`mode` enum('per_item','monthly'),
	`updated_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `client_mail_billing_id` PRIMARY KEY(`id`),
	CONSTRAINT `client_mail_billing_client_key` UNIQUE(`tenant_id`,`client_id`)
);
--> statement-breakpoint
CREATE TABLE `mail_billing_settings` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`default_mode` enum('per_item','monthly') NOT NULL DEFAULT 'monthly',
	`monthly_day` tinyint NOT NULL DEFAULT 1,
	`updated_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `mail_billing_settings_id` PRIMARY KEY(`id`),
	CONSTRAINT `mail_billing_settings_tenant_key` UNIQUE(`tenant_id`),
	CONSTRAINT `mail_billing_settings_monthly_day_valid` CHECK(`mail_billing_settings`.`monthly_day` between 1 and 28)
);
--> statement-breakpoint
ALTER TABLE `client_mail_billing` ADD CONSTRAINT `client_mail_billing_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `client_mail_billing` ADD CONSTRAINT `client_mail_billing_updated_by_staff_members_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `client_mail_billing` ADD CONSTRAINT `client_mail_billing_client_fk` FOREIGN KEY (`tenant_id`,`client_id`) REFERENCES `clients`(`tenant_id`,`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mail_billing_settings` ADD CONSTRAINT `mail_billing_settings_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mail_billing_settings` ADD CONSTRAINT `mail_billing_settings_updated_by_staff_members_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;