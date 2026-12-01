ALTER TABLE `crm_connections` MODIFY COLUMN `connector` enum('dolibarr','axonaut','hubspot','odoo','pipedrive','salesforce','sellsy','zoho') NOT NULL DEFAULT 'dolibarr';--> statement-breakpoint
ALTER TABLE `crm_exchanges` MODIFY COLUMN `connector` enum('dolibarr','axonaut','hubspot','odoo','pipedrive','salesforce','sellsy','zoho') NOT NULL;--> statement-breakpoint
ALTER TABLE `crm_links` MODIFY COLUMN `connector` enum('dolibarr','axonaut','hubspot','odoo','pipedrive','salesforce','sellsy','zoho') NOT NULL;--> statement-breakpoint
ALTER TABLE `crm_invoices` MODIFY COLUMN `connector` enum('dolibarr','axonaut','hubspot','odoo','pipedrive','salesforce','sellsy','zoho') NOT NULL;--> statement-breakpoint
ALTER TABLE `crm_connections` ADD `sync_state` json;