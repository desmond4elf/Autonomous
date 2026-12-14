ALTER TABLE `chats` ADD `permission_level` text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
UPDATE `chats` SET `permission_level` = 'full' WHERE `always_allow` = 1;
