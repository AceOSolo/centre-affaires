CREATE TABLE `domiciliation_agreements` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`client_id` char(36) NOT NULL,
	`proposal_id` char(36),
	`model_id` char(36),
	`status` enum('remitted','signed','validated','withdrawn') NOT NULL DEFAULT 'remitted',
	`file_name` varchar(200) NOT NULL,
	`storage_key` varchar(255) NOT NULL,
	`encryption_key_version` smallint NOT NULL,
	`byte_size` int NOT NULL,
	`sha256` char(64) NOT NULL,
	`remitted_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`remitted_by` char(36) NOT NULL,
	`signed_at` datetime(3),
	`signed_by_member_id` char(36),
	`signer_name` varchar(120),
	`signer_ip` varchar(64),
	`signer_user_agent` varchar(300),
	`validated_at` datetime(3),
	`validated_by` char(36),
	`withdrawn_at` datetime(3),
	`withdrawn_by` char(36),
	`withdrawal_reason` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`open_live` tinyint GENERATED ALWAYS AS (if(status in ('remitted', 'signed'), 1, null)) VIRTUAL,
	CONSTRAINT `domiciliation_agreements_id` PRIMARY KEY(`id`),
	CONSTRAINT `domiciliation_agreements_tenant_id_id_key` UNIQUE(`tenant_id`,`id`),
	CONSTRAINT `domiciliation_agreements_storage_key_key` UNIQUE(`storage_key`),
	CONSTRAINT `domiciliation_agreements_open_key` UNIQUE(`tenant_id`,`client_id`,`open_live`),
	CONSTRAINT `domiciliation_agreements_byte_size_valid` CHECK(`domiciliation_agreements`.`byte_size` between 1 and 10485760),
	CONSTRAINT `domiciliation_agreements_sha256_format` CHECK(REGEXP_LIKE(`domiciliation_agreements`.`sha256`, '^[0-9a-f]{64}$', 'c')),
	CONSTRAINT `domiciliation_agreements_file_name_valid` CHECK(trim(`domiciliation_agreements`.`file_name`) <> ''),
	CONSTRAINT `domiciliation_agreements_signature_traced` CHECK((`domiciliation_agreements`.`signed_at` is null and `domiciliation_agreements`.`signed_by_member_id` is null and `domiciliation_agreements`.`signer_name` is null and `domiciliation_agreements`.`signer_ip` is null and `domiciliation_agreements`.`signer_user_agent` is null)
        or (`domiciliation_agreements`.`signed_at` is not null and `domiciliation_agreements`.`signed_by_member_id` is not null and `domiciliation_agreements`.`signer_name` is not null and trim(`domiciliation_agreements`.`signer_name`) <> '')),
	CONSTRAINT `domiciliation_agreements_status_consistent` CHECK((`domiciliation_agreements`.`status` = 'remitted' and `domiciliation_agreements`.`signed_at` is null and `domiciliation_agreements`.`validated_at` is null and `domiciliation_agreements`.`validated_by` is null and `domiciliation_agreements`.`withdrawn_at` is null and `domiciliation_agreements`.`withdrawn_by` is null)
        or (`domiciliation_agreements`.`status` = 'signed' and `domiciliation_agreements`.`signed_at` is not null and `domiciliation_agreements`.`validated_at` is null and `domiciliation_agreements`.`validated_by` is null and `domiciliation_agreements`.`withdrawn_at` is null and `domiciliation_agreements`.`withdrawn_by` is null)
        or (`domiciliation_agreements`.`status` = 'validated' and `domiciliation_agreements`.`signed_at` is not null and `domiciliation_agreements`.`validated_at` is not null and `domiciliation_agreements`.`validated_by` is not null and `domiciliation_agreements`.`withdrawn_at` is null and `domiciliation_agreements`.`withdrawn_by` is null)
        or (`domiciliation_agreements`.`status` = 'withdrawn' and `domiciliation_agreements`.`validated_at` is null and `domiciliation_agreements`.`withdrawn_at` is not null and `domiciliation_agreements`.`withdrawn_by` is not null))
);
--> statement-breakpoint
CREATE TABLE `domiciliation_contract_models` (
	`id` char(36) NOT NULL DEFAULT (uuid()),
	`tenant_id` char(36) NOT NULL DEFAULT '01999f00-0000-7000-8000-000000000001',
	`file_name` varchar(200) NOT NULL,
	`storage_key` varchar(255) NOT NULL,
	`encryption_key_version` smallint NOT NULL,
	`byte_size` int NOT NULL,
	`sha256` char(64) NOT NULL,
	`uploaded_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `domiciliation_contract_models_id` PRIMARY KEY(`id`),
	CONSTRAINT `domiciliation_contract_models_tenant_id_id_key` UNIQUE(`tenant_id`,`id`),
	CONSTRAINT `domiciliation_contract_models_storage_key_key` UNIQUE(`storage_key`),
	CONSTRAINT `domiciliation_contract_models_byte_size_valid` CHECK(`domiciliation_contract_models`.`byte_size` between 1 and 10485760),
	CONSTRAINT `domiciliation_contract_models_sha256_format` CHECK(REGEXP_LIKE(`domiciliation_contract_models`.`sha256`, '^[0-9a-f]{64}$', 'c')),
	CONSTRAINT `domiciliation_contract_models_file_name_valid` CHECK(trim(`domiciliation_contract_models`.`file_name`) <> '')
);
--> statement-breakpoint
ALTER TABLE `notification_deliveries` MODIFY COLUMN `event` enum('mail_received','mail_scanned','mail_request_submitted','mail_request_done','mail_request_refused','booking_request_submitted','booking_request_accepted','booking_request_refused','booking_confirmed','booking_cancelled','invoice_issued','invoice_reminder','contract_activated','inspection_to_sign','inspection_signed','member_invited','offer_requested','mail_batch_received','mail_none','domiciliation_request_submitted','client_broadcast','staff_invited','request_received','client_document_received','client_document_refused','booking_changed_by_client','booking_cancelled_by_client','proposal_remitted','proposal_accepted','mail_request_started','domiciliation_contract_remitted','domiciliation_contract_signed','domiciliation_contract_validated') NOT NULL;--> statement-breakpoint
ALTER TABLE `notification_deliveries` MODIFY COLUMN `related_type` enum('mail_item','mail_request','booking','invoice','contract','inspection','client_member','offer','mail_batch','proposal','client_broadcast','staff_member','client_document','domiciliation_agreement');--> statement-breakpoint
ALTER TABLE `notification_templates` MODIFY COLUMN `event` enum('mail_received','mail_scanned','mail_request_submitted','mail_request_done','mail_request_refused','booking_request_submitted','booking_request_accepted','booking_request_refused','booking_confirmed','booking_cancelled','invoice_issued','invoice_reminder','contract_activated','inspection_to_sign','inspection_signed','member_invited','offer_requested','mail_batch_received','mail_none','domiciliation_request_submitted','client_broadcast','staff_invited','request_received','client_document_received','client_document_refused','booking_changed_by_client','booking_cancelled_by_client','proposal_remitted','proposal_accepted','mail_request_started','domiciliation_contract_remitted','domiciliation_contract_signed','domiciliation_contract_validated') NOT NULL;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_remitted_by_staff_members_id_fk` FOREIGN KEY (`remitted_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_validated_by_staff_members_id_fk` FOREIGN KEY (`validated_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_withdrawn_by_staff_members_id_fk` FOREIGN KEY (`withdrawn_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_client_fk` FOREIGN KEY (`tenant_id`,`client_id`) REFERENCES `clients`(`tenant_id`,`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_proposal_fk` FOREIGN KEY (`tenant_id`,`proposal_id`) REFERENCES `proposals`(`tenant_id`,`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_model_fk` FOREIGN KEY (`tenant_id`,`model_id`) REFERENCES `domiciliation_contract_models`(`tenant_id`,`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_agreements` ADD CONSTRAINT `domiciliation_agreements_signer_fk` FOREIGN KEY (`tenant_id`,`client_id`,`signed_by_member_id`) REFERENCES `client_members`(`tenant_id`,`client_id`,`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_contract_models` ADD CONSTRAINT `domiciliation_contract_models_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `domiciliation_contract_models` ADD CONSTRAINT `domiciliation_contract_models_uploaded_by_staff_members_id_fk` FOREIGN KEY (`uploaded_by`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `domiciliation_agreements_client_idx` ON `domiciliation_agreements` (`tenant_id`,`client_id`,`remitted_at`);--> statement-breakpoint
CREATE INDEX `domiciliation_agreements_status_idx` ON `domiciliation_agreements` (`tenant_id`,`status`);--> statement-breakpoint
CREATE INDEX `domiciliation_contract_models_tenant_idx` ON `domiciliation_contract_models` (`tenant_id`,`created_at`);