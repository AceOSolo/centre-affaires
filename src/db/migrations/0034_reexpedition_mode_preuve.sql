CREATE TABLE `mail_forward_mode_settings` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`mode` enum('simple','registered','registered_ar') NOT NULL,
	`enabled` boolean NOT NULL,
	`indicative_price_cents` int,
	`currency` char(3) NOT NULL DEFAULT 'EUR',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `mail_forward_mode_settings_id` PRIMARY KEY(`id`),
	CONSTRAINT `mail_forward_mode_settings_mode_key` UNIQUE(`tenant_id`,`mode`),
	CONSTRAINT `mail_forward_mode_settings_price_valid` CHECK(`mail_forward_mode_settings`.`indicative_price_cents` is null or `mail_forward_mode_settings`.`indicative_price_cents` between 0 and 100000)
);
--> statement-breakpoint
ALTER TABLE `notification_deliveries` MODIFY COLUMN `event` enum('mail_received','mail_scanned','mail_request_submitted','mail_request_done','mail_request_refused','booking_request_submitted','booking_request_accepted','booking_request_refused','booking_confirmed','booking_cancelled','invoice_issued','invoice_reminder','contract_activated','inspection_to_sign','inspection_signed','member_invited','offer_requested','mail_batch_received','mail_none','domiciliation_request_submitted','client_broadcast','staff_invited','request_received','client_document_received','client_document_refused','booking_changed_by_client','booking_cancelled_by_client','proposal_remitted','proposal_accepted','mail_request_started') NOT NULL;--> statement-breakpoint
ALTER TABLE `notification_templates` MODIFY COLUMN `event` enum('mail_received','mail_scanned','mail_request_submitted','mail_request_done','mail_request_refused','booking_request_submitted','booking_request_accepted','booking_request_refused','booking_confirmed','booking_cancelled','invoice_issued','invoice_reminder','contract_activated','inspection_to_sign','inspection_signed','member_invited','offer_requested','mail_batch_received','mail_none','domiciliation_request_submitted','client_broadcast','staff_invited','request_received','client_document_received','client_document_refused','booking_changed_by_client','booking_cancelled_by_client','proposal_remitted','proposal_accepted','mail_request_started') NOT NULL;--> statement-breakpoint
ALTER TABLE `mail_requests` ADD `forward_mode` enum('simple','registered','registered_ar');--> statement-breakpoint
ALTER TABLE `mail_requests` ADD `forward_proof_storage_key` varchar(255);--> statement-breakpoint
ALTER TABLE `mail_requests` ADD `forward_proof_content_type` varchar(100);--> statement-breakpoint
ALTER TABLE `mail_requests` ADD `forward_proof_byte_size` int;--> statement-breakpoint
ALTER TABLE `mail_requests` ADD `forward_proof_key_version` smallint;--> statement-breakpoint
ALTER TABLE `mail_requests` ADD CONSTRAINT `mail_requests_forward_proof_key` UNIQUE(`forward_proof_storage_key`);--> statement-breakpoint
ALTER TABLE `mail_forward_mode_settings` ADD CONSTRAINT `mail_forward_mode_settings_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mail_requests` ADD CONSTRAINT `mail_requests_forward_mode_valid` CHECK (`mail_requests`.`forward_mode` is null or `mail_requests`.`kind` = 'forward');--> statement-breakpoint
ALTER TABLE `mail_requests` ADD CONSTRAINT `mail_requests_forward_proof_valid` CHECK ((`mail_requests`.`forward_proof_storage_key` is null and `mail_requests`.`forward_proof_content_type` is null
            and `mail_requests`.`forward_proof_byte_size` is null and `mail_requests`.`forward_proof_key_version` is null)
        or (`mail_requests`.`forward_proof_storage_key` is not null and `mail_requests`.`forward_proof_content_type` is not null
            and `mail_requests`.`forward_proof_byte_size` is not null and `mail_requests`.`forward_proof_key_version` is not null
            and `mail_requests`.`kind` = 'forward' and `mail_requests`.`status` = 'done'
            and `mail_requests`.`forward_proof_content_type` in ('application/pdf', 'image/jpeg', 'image/png')
            and `mail_requests`.`forward_proof_byte_size` > 0 and `mail_requests`.`forward_proof_key_version` > 0));