ALTER TABLE `crm_connections` ADD `push_invoices` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `crm_consumptions` ADD `crm_batch` varchar(64);