ALTER TABLE `proposals` DROP CONSTRAINT `proposals_status_dates`;--> statement-breakpoint
ALTER TABLE `proposals` ADD `remitted_at` datetime(3);--> statement-breakpoint
ALTER TABLE `proposals` ADD `remitted_by_staff_id` char(36);--> statement-breakpoint
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_status_dates` CHECK ((`proposals`.`status` in ('draft') or `proposals`.`validated_at` is not null or `proposals`.`status` = 'cancelled')
        and (`proposals`.`status` not in ('sent', 'accepted', 'refused') or `proposals`.`sent_at` is not null or `proposals`.`remitted_at` is not null)
        and ((`proposals`.`status` in ('accepted', 'refused')) = (`proposals`.`outcome_at` is not null))
        and ((`proposals`.`status` = 'cancelled') = (`proposals`.`cancelled_at` is not null)));--> statement-breakpoint
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_remitted_by_staff_id_staff_members_id_fk` FOREIGN KEY (`remitted_by_staff_id`) REFERENCES `staff_members`(`id`) ON DELETE restrict ON UPDATE no action;