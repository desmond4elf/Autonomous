import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import Database from 'better-sqlite3';
import { and, asc, desc, eq, notInArray } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';
import { normalizePermission, type PersistedChat, type PersistedMessage } from '../shared';

let sqlite: Database.Database | null = null;
let db: BetterSQLite3Database<typeof schema> | null = null;
let initError = '';

function migrationsFolder(): string {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'drizzle'),
    path.join(app.getAppPath(), 'drizzle'),
    path.join(process.cwd(), 'drizzle'),
  ];
  return candidates.find((dir) => existsSync(path.join(dir, 'meta', '_journal.json'))) ?? candidates[candidates.length - 1];
}

export function databaseFile(): string {
  return path.join(app.getPath('userData'), 'autonomous.db');
}

/** Opens the SQLite database and applies pending migrations. Safe to call more than once. */
export function initDb(): { ok: boolean; error?: string } {
  if (db) return { ok: true };
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    sqlite = new Database(databaseFile());
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    db = drizzle(sqlite, { schema });
    const folder = migrationsFolder();
    if (!existsSync(path.join(folder, 'meta', '_journal.json'))) {
      throw new Error(`Database migrations were not found (looked in ${folder}).`);
    }
    migrate(db, { migrationsFolder: folder });
    initError = '';
    return { ok: true };
  } catch (error) {
    initError = error instanceof Error ? error.message : String(error);
    console.error('[db] init failed:', error);
    try {
      sqlite?.close();
    } catch {
      // ignore
    }
    sqlite = null;
    db = null;
    return { ok: false, error: initError };
  }
}

function requireDb(): BetterSQLite3Database<typeof schema> {
  if (!db) {
    const result = initDb();
    if (!result.ok || !db) throw new Error(`Chat database is unavailable: ${result.error ?? initError}`);
  }
  return db;
}

export function closeDb(): void {
  try {
    sqlite?.close();
  } catch {
    // ignore
  }
  sqlite = null;
  db = null;
}

export function loadChats(): PersistedChat[] {
  const d = requireDb();
  const chatRows = d.select().from(schema.chats).orderBy(desc(schema.chats.updatedAt)).all();
  const messageRows = d
    .select()
    .from(schema.messages)
    .orderBy(asc(schema.messages.chatId), asc(schema.messages.sortOrder))
    .all();
  const byChat = new Map<string, PersistedMessage[]>();
  for (const row of messageRows) {
    const list = byChat.get(row.chatId) ?? [];
    list.push({
      id: row.id,
      chatId: row.chatId,
      role: row.role,
      content: row.content,
      reasoning: row.reasoning ?? null,
      reasoningMs: row.reasoningMs ?? null,
      durationMs: row.durationMs ?? null,
      toolCalls: row.toolCalls ?? null,
      toolCallId: row.toolCallId ?? null,
      usage: row.usage ?? null,
      isError: Boolean(row.isError),
      replyToId: row.replyToId ?? null,
      replyQuote: row.replyQuote ?? null,
      replyRole: row.replyRole === 'user' || row.replyRole === 'assistant' ? row.replyRole : null,
      createdAt: row.createdAt,
      sortOrder: row.sortOrder,
    });
    byChat.set(row.chatId, list);
  }
  return chatRows.map((row) => ({
    id: row.id,
    title: row.title,
    workingDirectory: row.workingDirectory ?? null,
    workMode: Boolean(row.workMode),
    alwaysAllow: Boolean(row.alwaysAllow),
    permissionLevel: normalizePermission(row.permissionLevel, Boolean(row.alwaysAllow)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    messages: byChat.get(row.id) ?? [],
  }));
}

function isPersistedChat(value: unknown): value is PersistedChat {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.title === 'string' && Array.isArray(v.messages);
}

/** Upserts a chat and all its messages; messages no longer in the chat are removed. */
export function saveChat(input: unknown): { ok: boolean; error?: string } {
  if (!isPersistedChat(input)) return { ok: false, error: 'Invalid chat' };
  const chat = input;
  const d = requireDb();
  const now = Date.now();
  d.transaction((tx) => {
    const chatValues = {
      id: chat.id,
      title: chat.title || 'New Chat',
      workingDirectory: chat.workingDirectory || null,
      workMode: Boolean(chat.workMode),
      alwaysAllow: Boolean(chat.alwaysAllow),
      permissionLevel: normalizePermission(chat.permissionLevel, Boolean(chat.alwaysAllow)),
      createdAt: Number(chat.createdAt) || now,
      updatedAt: Number(chat.updatedAt) || now,
    };
    tx.insert(schema.chats)
      .values(chatValues)
      .onConflictDoUpdate({
        target: schema.chats.id,
        set: {
          title: chatValues.title,
          workingDirectory: chatValues.workingDirectory,
          workMode: chatValues.workMode,
          alwaysAllow: chatValues.alwaysAllow,
          permissionLevel: chatValues.permissionLevel,
          updatedAt: chatValues.updatedAt,
        },
      })
      .run();

    const ids: string[] = [];
    chat.messages.forEach((message, index) => {
      if (!message || typeof message.id !== 'string') return;
      ids.push(message.id);
      const values = {
        id: message.id,
        chatId: chat.id,
        role: message.role === 'assistant' || message.role === 'tool' ? message.role : ('user' as const),
        content: typeof message.content === 'string' ? message.content : '',
        reasoning: message.reasoning || null,
        reasoningMs: message.reasoningMs ?? null,
        durationMs: message.durationMs ?? null,
        toolCalls: message.toolCalls && message.toolCalls.length ? message.toolCalls : null,
        toolCallId: message.toolCallId ?? null,
        usage: message.usage ?? null,
        isError: Boolean(message.isError),
        replyToId: message.replyToId || null,
        replyQuote: message.replyQuote || null,
        replyRole: message.replyRole === 'user' || message.replyRole === 'assistant' ? message.replyRole : null,
        createdAt: Number(message.createdAt) || now,
        sortOrder: index,
      };
      tx.insert(schema.messages)
        .values(values)
        .onConflictDoUpdate({
          target: schema.messages.id,
          set: {
            content: values.content,
            reasoning: values.reasoning,
            reasoningMs: values.reasoningMs,
            durationMs: values.durationMs,
            toolCalls: values.toolCalls,
            toolCallId: values.toolCallId,
            usage: values.usage,
            isError: values.isError,
            replyToId: values.replyToId,
            replyQuote: values.replyQuote,
            replyRole: values.replyRole,
            sortOrder: values.sortOrder,
          },
        })
        .run();
    });

    if (ids.length) {
      tx.delete(schema.messages)
        .where(and(eq(schema.messages.chatId, chat.id), notInArray(schema.messages.id, ids)))
        .run();
    } else {
      tx.delete(schema.messages).where(eq(schema.messages.chatId, chat.id)).run();
    }
  });
  return { ok: true };
}

export function deleteChat(id: unknown): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: 'Invalid chat id' };
  requireDb().delete(schema.chats).where(eq(schema.chats.id, id)).run();
  return { ok: true };
}
