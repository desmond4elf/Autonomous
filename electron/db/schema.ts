import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ToolCallRecord, UsageInfo } from '../shared';

export const chats = sqliteTable('chats', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  workingDirectory: text('working_directory'),
  workMode: integer('work_mode', { mode: 'boolean' }).notNull().default(false),
  alwaysAllow: integer('always_allow', { mode: 'boolean' }).notNull().default(false),
  /** 'ask' | 'auto-edit' | 'full' */
  permissionLevel: text('permission_level').notNull().default('ask'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    chatId: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant', 'tool'] }).notNull(),
    content: text('content').notNull().default(''),
    reasoning: text('reasoning'),
    reasoningMs: integer('reasoning_ms'),
    durationMs: integer('duration_ms'),
    toolCalls: text('tool_calls', { mode: 'json' }).$type<ToolCallRecord[]>(),
    toolCallId: text('tool_call_id'),
    usage: text('usage', { mode: 'json' }).$type<UsageInfo>(),
    isError: integer('is_error', { mode: 'boolean' }).notNull().default(false),
    replyToId: text('reply_to_id'),
    replyQuote: text('reply_quote'),
    replyRole: text('reply_role'),
    createdAt: integer('created_at').notNull(),
    sortOrder: integer('sort_order').notNull(),
  },
  (table) => [index('messages_chat_order_idx').on(table.chatId, table.sortOrder)],
);

export type ChatRow = typeof chats.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
