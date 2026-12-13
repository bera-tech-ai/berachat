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
 *            isSystem, lastSeenAt, createdAt, privacy{lastSeen,photo,about}}
 *   chat    {id, type, name, description, ownerId, createdAt}
 *   member  {chatId, userId, role, archived, muted, pinned, lastReadAt, joinedAt}
 *   message {id, chatId, senderId, type, body, mediaUrl, replyToId,
 *            editedAt, deleted, pinned, createdAt}
 *   reaction{messageId, userId, emoji}
 *   status  {id, userId, type, text, mediaUrl, bg, createdAt, expiresAt}
 *   statusView {statusId, viewerId, viewedAt}
 *   broadcast {id, ownerId, name, memberIds, createdAt}
 *   starred {userId, messageId, createdAt}
 */
const crypto = require('crypto');

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const toIso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());

const DEFAULT_PRIVACY = { lastSeen: 'everyone', photo: 'everyone', about: 'everyone' };
/** Privacy values are 'everyone' | 'nobody'; anything else fails closed to 'nobody'
 *  when explicitly set, and missing keys default to 'everyone'. */
function normalizePrivacy(privacy, base = DEFAULT_PRIVACY) {
  const out = { ...base };
  if (privacy && typeof privacy === 'object') {
    for (const k of ['lastSeen', 'photo', 'about']) {
      if (privacy[k] !== undefined) out[k] = privacy[k] === 'everyone' ? 'everyone' : 'nobody';
    }
  }
  return out;
}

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
    this.statuses = new Map();
    this.statusViews = []; // {statusId,viewerId,viewedAt}
    this.broadcasts = new Map();
    this.broadcastMembers = []; // {broadcastId,userId}
    this.starred = []; // {userId,messageId,createdAt}
  }

  async init() {}

  /* users */
  async createUser(u) {
    const user = { about: '', photoUrl: null, isSystem: false, lastSeenAt: null, ...u, id: u.id || uuid(), createdAt: u.createdAt || nowIso() };
    user.privacy = normalizePrivacy(u.privacy);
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
      m = { chatId, userId, role, archived: false, muted: false, pinned: false, lastReadAt: null, joinedAt: nowIso() };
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
    if (fields.pinned !== undefined) m.pinned = !!fields.pinned;
    if (fields.lastReadAt !== undefined) m.lastReadAt = fields.lastReadAt;
    return { ...m };
  }

  /* messages */
  async createMessage(msg) {
    const message = {
      type: 'text', body: null, mediaUrl: null, replyToId: null,
      editedAt: null, deleted: false, pinned: false, ...msg,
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
  async listBlockedEitherIds(userId) {
    const ids = new Set();
    for (const b of this.blocks) {
      if (b.blockerId === userId) ids.add(b.blockedId);
      if (b.blockedId === userId) ids.add(b.blockerId);
    }
    return [...ids];
  }

  /* pinned message */
  async getPinnedMessage(chatId) {
    const list = [...this.messages.values()]
      .filter((m) => m.chatId === chatId && m.pinned && !m.deleted)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    return list.length ? { ...list[list.length - 1] } : null;
  }

  /* statuses */
  async createStatus(st) {
    const status = {
      text: null, mediaUrl: null, bg: null, ...st,
      id: st.id || uuid(), createdAt: st.createdAt || nowIso(),
    };
    this.statuses.set(status.id, status);
    return { ...status };
  }
  async getStatus(id) { const st = this.statuses.get(id); return st ? { ...st } : null; }
  async listActiveStatuses(now = nowIso()) {
    return [...this.statuses.values()]
      .filter((st) => st.expiresAt > now)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map((st) => ({ ...st }));
  }
  async deleteStatus(id) { return this.statuses.delete(id); }
  async addStatusView(statusId, viewerId) {
    let v = this.statusViews.find((x) => x.statusId === statusId && x.viewerId === viewerId);
    if (!v) {
      v = { statusId, viewerId, viewedAt: nowIso() };
      this.statusViews.push(v);
    }
    return { ...v };
  }
  async listStatusViews(statusId) {
    return this.statusViews.filter((v) => v.statusId === statusId).map((v) => ({ ...v }));
  }
  async listStatusViewsForStatuses(statusIds) {
    const set = new Set(statusIds);
    return this.statusViews.filter((v) => set.has(v.statusId)).map((v) => ({ ...v }));
  }

  /* broadcast lists */
  async createBroadcast(b) {
    const broadcast = { id: b.id || uuid(), ownerId: b.ownerId, name: b.name, createdAt: b.createdAt || nowIso() };
    this.broadcasts.set(broadcast.id, broadcast);
    for (const userId of [...new Set(b.memberIds || [])]) {
      this.broadcastMembers.push({ broadcastId: broadcast.id, userId });
    }
    return this.getBroadcast(broadcast.id);
  }
  async getBroadcast(id) {
    const b = this.broadcasts.get(id);
    if (!b) return null;
    return {
      ...b,
      memberIds: this.broadcastMembers.filter((m) => m.broadcastId === id).map((m) => m.userId),
    };
  }
  async listBroadcasts(ownerId) {
    const out = [];
    for (const b of this.broadcasts.values()) {
      if (b.ownerId === ownerId) out.push(await this.getBroadcast(b.id));
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }
  async deleteBroadcast(id) {
    this.broadcastMembers = this.broadcastMembers.filter((m) => m.broadcastId !== id);
    return this.broadcasts.delete(id);
  }

  /* starred messages */
  async toggleStar(userId, messageId) {
    const i = this.starred.findIndex((x) => x.userId === userId && x.messageId === messageId);
    if (i >= 0) { this.starred.splice(i, 1); return false; }
    this.starred.push({ userId, messageId, createdAt: nowIso() });
    return true;
  }
  async listStarred(userId) {
    return this.starred.filter((x) => x.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((x) => ({ ...x }));
  }
  async starredMessageIds(userId, messageIds) {
    const set = messageIds ? new Set(messageIds) : null;
    return this.starred
      .filter((x) => x.userId === userId && (!set || set.has(x.messageId)))
      .map((x) => x.messageId);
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
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS privacy JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE berachat.chat_members ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE berachat.messages ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS berachat.statuses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('text','image','video')),
  text TEXT,
  media_url TEXT,
  bg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS berachat_statuses_expiry_idx
  ON berachat.statuses (expires_at);
CREATE INDEX IF NOT EXISTS berachat_statuses_user_idx
  ON berachat.statuses (user_id, created_at);
CREATE TABLE IF NOT EXISTS berachat.status_views (
  status_id TEXT NOT NULL REFERENCES berachat.statuses(id) ON DELETE CASCADE,
  viewer_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (status_id, viewer_id)
);
CREATE TABLE IF NOT EXISTS berachat.broadcasts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_broadcasts_owner_idx
  ON berachat.broadcasts (owner_id, created_at);
CREATE TABLE IF NOT EXISTS berachat.broadcast_members (
  broadcast_id TEXT NOT NULL REFERENCES berachat.broadcasts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  PRIMARY KEY (broadcast_id, user_id)
);
CREATE TABLE IF NOT EXISTS berachat.starred (
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES berachat.messages(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS berachat_starred_user_idx
  ON berachat.starred (user_id, created_at DESC);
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
  privacy: normalizePrivacy(r.privacy || {}),
});
const mapChat = (r) => r && ({
  id: r.id, type: r.type, name: r.name, description: r.description,
  ownerId: r.owner_id, createdAt: toIso(r.created_at),
});
const mapMember = (r) => r && ({
  chatId: r.chat_id, userId: r.user_id, role: r.role, archived: !!r.archived,
  muted: !!r.muted, pinned: !!r.pinned, lastReadAt: toIso(r.last_read_at), joinedAt: toIso(r.joined_at),
});
const mapMessage = (r) => r && ({
  id: r.id, chatId: r.chat_id, senderId: r.sender_id, type: r.type, body: r.body,
  mediaUrl: r.media_url, replyToId: r.reply_to_id, editedAt: toIso(r.edited_at),
  deleted: !!r.deleted, pinned: !!r.pinned, createdAt: toIso(r.created_at),
});
const mapReaction = (r) => ({ messageId: r.message_id, userId: r.user_id, emoji: r.emoji });
const mapStatus = (r) => r && ({
  id: r.id, userId: r.user_id, type: r.type, text: r.text, mediaUrl: r.media_url,
  bg: r.bg, createdAt: toIso(r.created_at), expiresAt: toIso(r.expires_at),
});
const mapStatusView = (r) => ({ statusId: r.status_id, viewerId: r.viewer_id, viewedAt: toIso(r.viewed_at) });
const mapBroadcast = (r) => r && ({
  id: r.id, ownerId: r.owner_id, name: r.name, createdAt: toIso(r.created_at),
  memberIds: r.member_ids || [],
});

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
      `INSERT INTO berachat.users (id, username, password_hash, phone, name, about, photo_url, is_system, privacy)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [u.id || uuid(), u.username, u.passwordHash, u.phone || null, u.name || null,
       u.about || '', u.photoUrl || null, !!u.isSystem, JSON.stringify(normalizePrivacy(u.privacy))]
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
    const cols = { name: 'name', about: 'about', photoUrl: 'photo_url', lastSeenAt: 'last_seen_at', privacy: 'privacy' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) {
        vals.push(k === 'privacy' ? JSON.stringify(normalizePrivacy(fields[k])) : fields[k]);
        sets.push(`${col}=$${vals.length}`);
      }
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
    const cols = { archived: 'archived', muted: 'muted', pinned: 'pinned', lastReadAt: 'last_read_at' };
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
    const cols = { body: 'body', editedAt: 'edited_at', deleted: 'deleted', pinned: 'pinned' };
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
  async listBlockedEitherIds(userId) {
    const { rows } = await this.q(
      `SELECT blocked_id AS id FROM berachat.blocks WHERE blocker_id=$1
       UNION SELECT blocker_id AS id FROM berachat.blocks WHERE blocked_id=$1`,
      [userId]
    );
    return rows.map((r) => r.id);
  }

  /* pinned message */
  async getPinnedMessage(chatId) {
    const { rows } = await this.q(
      `SELECT * FROM berachat.messages
        WHERE chat_id=$1 AND pinned = TRUE AND deleted = FALSE
        ORDER BY created_at DESC LIMIT 1`,
      [chatId]
    );
    return mapMessage(rows[0]) || null;
  }

  /* statuses */
  async createStatus(st) {
    const { rows } = await this.q(
      `INSERT INTO berachat.statuses (id, user_id, type, text, media_url, bg, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [st.id || uuid(), st.userId, st.type, st.text || null, st.mediaUrl || null,
       st.bg || null, st.expiresAt]
    );
    return mapStatus(rows[0]);
  }
  async getStatus(id) {
    const { rows } = await this.q('SELECT * FROM berachat.statuses WHERE id=$1', [id]);
    return mapStatus(rows[0]) || null;
  }
  async listActiveStatuses(now = nowIso()) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.statuses WHERE expires_at > $1 ORDER BY created_at ASC', [now]
    );
    return rows.map(mapStatus);
  }
  async deleteStatus(id) {
    const { rowCount } = await this.q('DELETE FROM berachat.statuses WHERE id=$1', [id]);
    return rowCount > 0;
  }
  async addStatusView(statusId, viewerId) {
    const { rows } = await this.q(
      `INSERT INTO berachat.status_views (status_id, viewer_id) VALUES ($1,$2)
       ON CONFLICT (status_id, viewer_id) DO UPDATE SET viewed_at = berachat.status_views.viewed_at
       RETURNING *`,
      [statusId, viewerId]
    );
    return mapStatusView(rows[0]);
  }
  async listStatusViews(statusId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.status_views WHERE status_id=$1 ORDER BY viewed_at ASC', [statusId]
    );
    return rows.map(mapStatusView);
  }
  async listStatusViewsForStatuses(statusIds) {
    if (!statusIds.length) return [];
    const { rows } = await this.q(
      'SELECT * FROM berachat.status_views WHERE status_id = ANY($1)', [statusIds]
    );
    return rows.map(mapStatusView);
  }

  /* broadcast lists */
  async createBroadcast(b) {
    const id = b.id || uuid();
    await this.q(
      'INSERT INTO berachat.broadcasts (id, owner_id, name) VALUES ($1,$2,$3)',
      [id, b.ownerId, b.name]
    );
    const memberIds = [...new Set(b.memberIds || [])];
    if (memberIds.length) {
      await this.q(
        `INSERT INTO berachat.broadcast_members (broadcast_id, user_id)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [id, memberIds]
      );
    }
    return this.getBroadcast(id);
  }
  async getBroadcast(id) {
    const { rows } = await this.q(
      `SELECT b.*, COALESCE(array_agg(m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS member_ids
         FROM berachat.broadcasts b
         LEFT JOIN berachat.broadcast_members m ON m.broadcast_id = b.id
        WHERE b.id = $1 GROUP BY b.id`,
      [id]
    );
    return mapBroadcast(rows[0]) || null;
  }
  async listBroadcasts(ownerId) {
    const { rows } = await this.q(
      `SELECT b.*, COALESCE(array_agg(m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS member_ids
         FROM berachat.broadcasts b
         LEFT JOIN berachat.broadcast_members m ON m.broadcast_id = b.id
        WHERE b.owner_id = $1 GROUP BY b.id ORDER BY b.created_at ASC`,
      [ownerId]
    );
    return rows.map(mapBroadcast);
  }
  async deleteBroadcast(id) {
    const { rowCount } = await this.q('DELETE FROM berachat.broadcasts WHERE id=$1', [id]);
    return rowCount > 0;
  }

  /* starred messages */
  async toggleStar(userId, messageId) {
    const { rowCount } = await this.q(
      'DELETE FROM berachat.starred WHERE user_id=$1 AND message_id=$2', [userId, messageId]
    );
    if (rowCount > 0) return false;
    await this.q(
      `INSERT INTO berachat.starred (user_id, message_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`,
      [userId, messageId]
    );
    return true;
  }
  async listStarred(userId) {
    const { rows } = await this.q(
      `SELECT user_id, message_id, created_at FROM berachat.starred
        WHERE user_id=$1 ORDER BY created_at DESC`,
      [userId]
    );
    return rows.map((r) => ({ userId: r.user_id, messageId: r.message_id, createdAt: toIso(r.created_at) }));
  }
  async starredMessageIds(userId, messageIds) {
    if (messageIds && !messageIds.length) return [];
    const params = [userId];
    let where = 'user_id=$1';
    if (messageIds) { params.push(messageIds); where += ` AND message_id = ANY($${params.length})`; }
    const { rows } = await this.q(`SELECT message_id FROM berachat.starred WHERE ${where}`, params);
    return rows.map((r) => r.message_id);
  }
}

function createStore() {
  const url = process.env.DATABASE_URL;
  if (url) return new PgStore(url);
  return new MemoryStore();
}

module.exports = { createStore, MemoryStore, PgStore, uuid, nowIso, normalizePrivacy, DEFAULT_PRIVACY };
