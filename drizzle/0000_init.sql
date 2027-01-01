CREATE TABLE `chats` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`working_directory` text,
	`work_mode` integer DEFAULT false NOT NULL,
	`always_allow` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`reasoning` text,
	`reasoning_ms` integer,
	`duration_ms` integer,
	`tool_calls` text,
	`tool_call_id` text,
	`usage` text,
	`is_error` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`sort_order` integer NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `messages_chat_order_idx` ON `messages` (`chat_id`,`sort_order`);