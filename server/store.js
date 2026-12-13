'use strict';
/**
 * BeraChat storage layer.
 *
 * Two implementations behind one async interface:
 *  - PgStore     : Neon/Postgres, isolated `berachat` schema (DATABASE_URL set)
 *  - MemoryStore : in-memory fallback for local tests (no DATABASE_URL)
 *
 * IDs are app-generated UUID strings and timestamps are ISO strings at this
 * boundary, so both stores return identical shapes:
 *   user    {id, username, passwordHash, phone, name, about, photoUrl,
 *            isSystem, lastSeenAt, createdAt}
 *   chat    {id, type, name, description, ownerId, createdAt}
 *   member  {chatId, userId, role, archived, muted, lastReadAt, joinedAt}
 *   message {id, chatId, senderId, type, body, mediaUrl, replyToId,
 *            editedAt, deleted, createdAt}
 *   reaction{messageId, userId, emoji}
 */
const crypto = require('crypto');

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const toIso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/* ------------------------------------------------------------------ */
/* In-memory store                                                     */
/* ------------------------------------------------------------------ */
class MemoryStore {
  constructor() {
    this.kind = 'memory';
    this.users = new Map();
    this.chats = new Map();
    this.members = []; // {chatId,userId,...}
    this.messages = new Map();
    this.reactions = []; // {messageId,userId,emoji}
    this.blocks = []; // {blockerId,blockedId}
  }

  async init() {}

  /* users */
  async createUser(u) {
    const user = { about: '', photoUrl: null, isSystem: false, lastSeenAt: null, ...u, id: u.id || uuid(), createdAt: u.createdAt || nowIso() };
    this.users.set(user.id, user);
    return { ...user };
  }
  async getUserById(id) { const u = this.users.get(id); return u ? { ...u } : null; }
  async getUserByUsername(username) {
    for (const u of this.users.values()) if (u.username === username) return { ...u };
    return null;
  }
  async getUserByPhone(phone) {
    for (const u of this.users.values()) if (phone && u.phone === phone) return { ...u };
    return null;
  }
  async findUsersByPhones(phones) {
    const set = new Set(phones);
    return [...this.users.values()].filter((u) => u.phone && set.has(u.phone)).map((u) => ({ ...u }));
  }
  async searchUsers(q, excludeId) {
    const needle = q.toLowerCase();
    return [...this.users.values()]
      .filter((u) => u.id !== excludeId && (u.username.includes(needle) || (u.name || '').toLowerCase().includes(needle)))
      .slice(0, 50).map((u) => ({ ...u }));
  }
  async updateUser(id, fields) {
    const u = this.users.get(id);
    if (!u) return null;
    Object.assign(u, fields);
    return { ...u };
  }

  /* chats + members */
  async createChat(c) {
    const chat = { name: null, description: null, ownerId: null, ...c, id: c.id || uuid(), createdAt: c.createdAt || nowIso() };
    this.chats.set(chat.id, chat);
    return { ...chat };
  }
  async getChat(id) { const c = this.chats.get(id); return c ? { ...c } : null; }
  async addMember(chatId, userId, role = 'member') {
    let m = this.members.find((x) => x.chatId === chatId && x.userId === userId);
    if (!m) {
      m = { chatId, userId, role, archived: false, muted: false, lastReadAt: null, joinedAt: nowIso() };
      this.members.push(m);
    }
    return { ...m };
  }
  async getMember(chatId, userId) {
    const m = this.members.find((x) => x.chatId === chatId && x.userId === userId);
    return m ? { ...m } : null;
  }
  async getMembers(chatId) { return this.members.filter((m) => m.chatId === chatId).map((m) => ({ ...m })); }
  async getMemberships(userId) { return this.members.filter((m) => m.userId === userId).map((m) => ({ ...m })); }
  async findDm(userA, userB) {
    for (const chat of this.chats.values()) {
      if (chat.type !== 'dm') continue;
      const ids = this.members.filter((m) => m.chatId === chat.id).map((m) => m.userId);
      if (ids.length === 2 && ids.includes(userA) && ids.includes(userB)) return { ...chat };
    }
    return null;
  }
  async findSavedChat(userId) {
    for (const chat of this.chats.values()) {
      if (chat.type === 'saved' && chat.ownerId === userId) return { ...chat };
    }
    return null;
  }
  async setMemberState(chatId, userId, fields) {
    const m = this.members.find((x) => x.chatId === chatId && x.userId === userId);
    if (!m) return null;
    if (fields.archived !== undefined) m.archived = !!fields.archived;
    if (fields.muted !== undefined) m.muted = !!fields.muted;
    if (fields.lastReadAt !== undefined) m.lastReadAt = fields.lastReadAt;
    return { ...m };
  }

  /* messages */
  async createMessage(msg) {
    const message = {
      type: 'text', body: null, mediaUrl: null, replyToId: null,
      editedAt: null, deleted: false, ...msg,
      id: msg.id || uuid(), createdAt: msg.createdAt || nowIso(),
    };
    this.messages.set(message.id, message);
    return { ...message };
  }
  async getMessage(id) { const m = this.messages.get(id); return m ? { ...m } : null; }
  async listMessages(chatId, { limit = 100, before = null } = {}) {
    let list = [...this.messages.values()].filter((m) => m.chatId === chatId);
    list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    if (before) list = list.filter((m) => m.createdAt < before);
    return list.slice(-limit).map((m) => ({ ...m }));
  }
  async lastMessage(chatId) {
    const list = await this.listMessages(chatId, { limit: 1 });
    return list.length ? list[0] : null;
  }
  async unreadCount(chatId, userId, lastReadAt) {
    let n = 0;
    for (const m of this.messages.values()) {
      if (m.chatId !== chatId || m.senderId === userId || m.deleted) continue;
      if (!lastReadAt || m.createdAt > lastReadAt) n++;
    }
    return n;
  }
  async updateMessage(id, fields) {
    const m = this.messages.get(id);
    if (!m) return null;
    Object.assign(m, fields);
    return { ...m };
  }

  /* reactions */
  async setReaction(messageId, userId, emoji) {
    const i = this.reactions.findIndex((r) => r.messageId === messageId && r.userId === userId);
    if (i >= 0 && this.reactions[i].emoji === emoji) {
      this.reactions.splice(i, 1); // same emoji again = toggle off
    } else if (i >= 0) {
      this.reactions[i].emoji = emoji;
    } else {
      this.reactions.push({ messageId, userId, emoji });
    }
    return this.listReactions(messageId);
  }
  async listReactions(messageId) {
    return this.reactions.filter((r) => r.messageId === messageId).map((r) => ({ ...r }));
  }
  async listReactionsForMessages(messageIds) {
    const set = new Set(messageIds);
    return this.reactions.filter((r) => set.has(r.messageId)).map((r) => ({ ...r }));
  }

  /* blocks */
  async setBlock(blockerId, blockedId, blocked) {
    const i = this.blocks.findIndex((b) => b.blockerId === blockerId && b.blockedId === blockedId);
    if (blocked && i < 0) this.blocks.push({ blockerId, blockedId });
    if (!blocked && i >= 0) this.blocks.splice(i, 1);
    return blocked;
  }
  async isBlockedEither(a, b) {
    return this.blocks.some(
      (x) => (x.blockerId === a && x.blockedId === b) || (x.blockerId === b && x.blockedId === a)
    );
  }
  async listBlocks(blockerId) {
    return this.blocks.filter((b) => b.blockerId === blockerId).map((b) => b.blockedId);
  }
}

/* ------------------------------------------------------------------ */
/* Postgres store (isolated `berachat` schema)                         */
/* ------------------------------------------------------------------ */
const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS berachat;
CREATE TABLE IF NOT EXISTS berachat.users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  phone TEXT UNIQUE,
  name TEXT,
  about TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.chats (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('dm','group','channel','saved')),
  name TEXT,
  description TEXT,
  owner_id TEXT REFERENCES berachat.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.chat_members (
  chat_id TEXT NOT NULL REFERENCES berachat.chats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  muted BOOLEAN NOT NULL DEFAULT FALSE,
  last_read_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS berachat.messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES berachat.chats(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES berachat.users(id),
  type TEXT NOT NULL DEFAULT 'text',
  body TEXT,
  media_url TEXT,
  reply_to_id TEXT,
  edited_at TIMESTAMPTZ,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_messages_chat_idx
  ON berachat.messages (chat_id, created_at);
CREATE TABLE IF NOT EXISTS berachat.reactions (
  message_id TEXT NOT NULL REFERENCES berachat.messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS berachat.blocks (
  blocker_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);
`;

const mapUser = (r) => r && ({
  id: r.id, username: r.username, passwordHash: r.password_hash, phone: r.phone,
  name: r.name, about: r.about || '', photoUrl: r.photo_url, isSystem: !!r.is_system,
  lastSeenAt: toIso(r.last_seen_at), createdAt: toIso(r.created_at),
});
const mapChat = (r) => r && ({
  id: r.id, type: r.type, name: r.name, description: r.description,
  ownerId: r.owner_id, createdAt: toIso(r.created_at),
});
const mapMember = (r) => r && ({
  chatId: r.chat_id, userId: r.user_id, role: r.role, archived: !!r.archived,
  muted: !!r.muted, lastReadAt: toIso(r.last_read_at), joinedAt: toIso(r.joined_at),
});
const mapMessage = (r) => r && ({
  id: r.id, chatId: r.chat_id, senderId: r.sender_id, type: r.type, body: r.body,
  mediaUrl: r.media_url, replyToId: r.reply_to_id, editedAt: toIso(r.edited_at),
  deleted: !!r.deleted, createdAt: toIso(r.created_at),
});
const mapReaction = (r) => ({ messageId: r.message_id, userId: r.user_id, emoji: r.emoji });

class PgStore {
  constructor(connectionString) {
    this.kind = 'postgres';
    const { Pool } = require('pg');
    this.pool = new Pool({
      connectionString,
      // Neon requires TLS; local Postgres usually does not. Only relax
      // verification for hosted endpoints that present a valid chain via
      // the system CA bundle anyway.
      ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: false },
      max: 5,
    });
  }

  async init() {
    await this.pool.query(SCHEMA_SQL);
  }
  q(text, params) { return this.pool.query(text, params); }

  /* users */
  async createUser(u) {
    const { rows } = await this.q(
      `INSERT INTO berachat.users (id, username, password_hash, phone, name, about, photo_url, is_system)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [u.id || uuid(), u.username, u.passwordHash, u.phone || null, u.name || null,
       u.about || '', u.photoUrl || null, !!u.isSystem]
    );
    return mapUser(rows[0]);
  }
  async getUserById(id) {
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE id=$1', [id]);
    return mapUser(rows[0]) || null;
  }
  async getUserByUsername(username) {
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE username=$1', [username]);
    return mapUser(rows[0]) || null;
  }
  async getUserByPhone(phone) {
    if (!phone) return null;
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE phone=$1', [phone]);
    return mapUser(rows[0]) || null;
  }
  async findUsersByPhones(phones) {
    if (!phones.length) return [];
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE phone = ANY($1)', [phones]);
    return rows.map(mapUser);
  }
  async searchUsers(q, excludeId) {
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    const { rows } = await this.q(
      `SELECT * FROM berachat.users
        WHERE id <> $2 AND (username ILIKE $1 OR name ILIKE $1)
        ORDER BY username LIMIT 50`,
      [like, excludeId]
    );
    return rows.map(mapUser);
  }
  async updateUser(id, fields) {
    const cols = { name: 'name', about: 'about', photoUrl: 'photo_url', lastSeenAt: 'last_seen_at' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) { vals.push(fields[k]); sets.push(`${col}=$${vals.length}`); }
    }
    if (!sets.length) return this.getUserById(id);
    vals.push(id);
    const { rows } = await this.q(
      `UPDATE berachat.users SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals
    );
    return mapUser(rows[0]) || null;
  }

  /* chats + members */
  async createChat(c) {
    const { rows } = await this.q(
      `INSERT INTO berachat.chats (id, type, name, description, owner_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [c.id || uuid(), c.type, c.name || null, c.description || null, c.ownerId || null]
    );
    return mapChat(rows[0]);
  }
  async getChat(id) {
    const { rows } = await this.q('SELECT * FROM berachat.chats WHERE id=$1', [id]);
    return mapChat(rows[0]) || null;
  }
  async addMember(chatId, userId, role = 'member') {
    const { rows } = await this.q(
      `INSERT INTO berachat.chat_members (chat_id, user_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (chat_id, user_id) DO UPDATE SET role = berachat.chat_members.role
       RETURNING *`,
      [chatId, userId, role]
    );
    return mapMember(rows[0]);
  }
  async getMember(chatId, userId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.chat_members WHERE chat_id=$1 AND user_id=$2', [chatId, userId]
    );
    return mapMember(rows[0]) || null;
  }
  async getMembers(chatId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.chat_members WHERE chat_id=$1 ORDER BY joined_at', [chatId]
    );
    return rows.map(mapMember);
  }
  async getMemberships(userId) {
    const { rows } = await this.q('SELECT * FROM berachat.chat_members WHERE user_id=$1', [userId]);
    return rows.map(mapMember);
  }
  async findDm(userA, userB) {
    const { rows } = await this.q(
      `SELECT c.* FROM berachat.chats c
        JOIN berachat.chat_members m1 ON m1.chat_id = c.id AND m1.user_id = $1
        JOIN berachat.chat_members m2 ON m2.chat_id = c.id AND m2.user_id = $2
       WHERE c.type = 'dm'
         AND (SELECT COUNT(*) FROM berachat.chat_members m WHERE m.chat_id = c.id) = 2
       LIMIT 1`,
      [userA, userB]
    );
    return mapChat(rows[0]) || null;
  }
  async findSavedChat(userId) {
    const { rows } = await this.q(
      "SELECT * FROM berachat.chats WHERE type='saved' AND owner_id=$1 LIMIT 1", [userId]
    );
    return mapChat(rows[0]) || null;
  }
  async setMemberState(chatId, userId, fields) {
    const cols = { archived: 'archived', muted: 'muted', lastReadAt: 'last_read_at' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) { vals.push(fields[k]); sets.push(`${col}=$${vals.length}`); }
    }
    if (!sets.length) return this.getMember(chatId, userId);
    vals.push(chatId, userId);
    const { rows } = await this.q(
      `UPDATE berachat.chat_members SET ${sets.join(', ')}
        WHERE chat_id=$${vals.length - 1} AND user_id=$${vals.length} RETURNING *`, vals
    );
    return mapMember(rows[0]) || null;
  }

  /* messages */
  async createMessage(msg) {
    const { rows } = await this.q(
      `INSERT INTO berachat.messages (id, chat_id, sender_id, type, body, media_url, reply_to_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [msg.id || uuid(), msg.chatId, msg.senderId, msg.type || 'text',
       msg.body || null, msg.mediaUrl || null, msg.replyToId || null]
    );
    return mapMessage(rows[0]);
  }
  async getMessage(id) {
    const { rows } = await this.q('SELECT * FROM berachat.messages WHERE id=$1', [id]);
    return mapMessage(rows[0]) || null;
  }
  async listMessages(chatId, { limit = 100, before = null } = {}) {
    const params = [chatId];
    let where = 'chat_id=$1';
    if (before) { params.push(before); where += ` AND created_at < $${params.length}`; }
    params.push(limit);
    const { rows } = await this.q(
      `SELECT * FROM (SELECT * FROM berachat.messages WHERE ${where}
        ORDER BY created_at DESC LIMIT $${params.length}) t ORDER BY created_at ASC`,
      params
    );
    return rows.map(mapMessage);
  }
  async lastMessage(chatId) {
    const list = await this.listMessages(chatId, { limit: 1 });
    return list.length ? list[0] : null;
  }
  async unreadCount(chatId, userId, lastReadAt) {
    const { rows } = await this.q(
      `SELECT COUNT(*)::int AS n FROM berachat.messages
        WHERE chat_id=$1 AND sender_id <> $2 AND deleted = FALSE
          AND ($3::timestamptz IS NULL OR created_at > $3)`,
      [chatId, userId, lastReadAt || null]
    );
    return rows[0].n;
  }
  async updateMessage(id, fields) {
    const cols = { body: 'body', editedAt: 'edited_at', deleted: 'deleted' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) { vals.push(fields[k]); sets.push(`${col}=$${vals.length}`); }
    }
    if (!sets.length) return this.getMessage(id);
    vals.push(id);
    const { rows } = await this.q(
      `UPDATE berachat.messages SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals
    );
    return mapMessage(rows[0]) || null;
  }

  /* reactions */
  async setReaction(messageId, userId, emoji) {
    const { rows } = await this.q(
      'SELECT emoji FROM berachat.reactions WHERE message_id=$1 AND user_id=$2', [messageId, userId]
    );
    if (rows.length && rows[0].emoji === emoji) {
      await this.q('DELETE FROM berachat.reactions WHERE message_id=$1 AND user_id=$2', [messageId, userId]);
    } else {
      await this.q(
        `INSERT INTO berachat.reactions (message_id, user_id, emoji) VALUES ($1,$2,$3)
         ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
        [messageId, userId, emoji]
      );
    }
    return this.listReactions(messageId);
  }
  async listReactions(messageId) {
    const { rows } = await this.q('SELECT * FROM berachat.reactions WHERE message_id=$1', [messageId]);
    return rows.map(mapReaction);
  }
  async listReactionsForMessages(messageIds) {
    if (!messageIds.length) return [];
    const { rows } = await this.q(
      'SELECT * FROM berachat.reactions WHERE message_id = ANY($1)', [messageIds]
    );
    return rows.map(mapReaction);
  }

  /* blocks */
  async setBlock(blockerId, blockedId, blocked) {
    if (blocked) {
      await this.q(
        `INSERT INTO berachat.blocks (blocker_id, blocked_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`,
        [blockerId, blockedId]
      );
    } else {
      await this.q('DELETE FROM berachat.blocks WHERE blocker_id=$1 AND blocked_id=$2', [blockerId, blockedId]);
    }
    return blocked;
  }
  async isBlockedEither(a, b) {
    const { rows } = await this.q(
      `SELECT 1 FROM berachat.blocks
        WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1`,
      [a, b]
    );
    return rows.length > 0;
  }
  async listBlocks(blockerId) {
    const { rows } = await this.q(
      'SELECT blocked_id FROM berachat.blocks WHERE blocker_id=$1', [blockerId]
    );
    return rows.map((r) => r.blocked_id);
  }
}

function createStore() {
  const url = process.env.DATABASE_URL;
  if (url) return new PgStore(url);
  return new MemoryStore();
}

module.exports = { createStore, MemoryStore, PgStore, uuid, nowIso };
