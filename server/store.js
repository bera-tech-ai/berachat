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
 *            isSystem, lastSeenAt, createdAt, privacy{lastSeen,photo,about},
 *            links[{label,url}], statusText}
 *   chat    {id, type, name, description, ownerId, createdAt,
 *            communityId, announcement}
 *   member  {chatId, userId, role, archived, muted, pinned, favourite,
 *            lastReadAt, joinedAt}
 *   session {id, userId, name, createdAt, lastActive, revoked}
 *   pairCode{code, userId, expiresAt, usedAt}
 *   community {id, name, description, ownerId, createdAt}
 *   communityMember {communityId, userId, role, joinedAt}
 *   event   {id, creatorId, title, description, startsAt, chatId, createdAt}
 *   eventRsvp {eventId, userId, status}
 *   callLink{code, creatorId, type, createdAt}
 *   callLog {id, userId, peerId, type, direction, status, durationSec, createdAt}
 *   list    {id, ownerId, name, chatIds, createdAt}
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
    if (privacy.statusAudience && typeof privacy.statusAudience === 'object') {
      const mode = ['contacts', 'except', 'only'].includes(privacy.statusAudience.mode)
        ? privacy.statusAudience.mode : 'contacts';
      out.statusAudience = {
        mode,
        ids: Array.isArray(privacy.statusAudience.ids)
          ? privacy.statusAudience.ids.filter((x) => typeof x === 'string').slice(0, 1000) : [],
      };
    } else if (base.statusAudience) out.statusAudience = base.statusAudience;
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
    this.statusReactions = []; // {statusId,userId,emoji,createdAt}
    this.statusReplies = []; // {id,statusId,userId,text,createdAt}
    this.statusMutes = []; // {userId,mutedUserId}
    this.broadcasts = new Map();
    this.broadcastMembers = []; // {broadcastId,userId}
    this.starred = []; // {userId,messageId,createdAt}
    this.messageHides = []; // {userId,messageId} delete-for-me
    this.sessions = new Map();
    this.pairCodes = new Map(); // code -> {code,userId,expiresAt,usedAt}
    this.communities = new Map();
    this.communityMembers = []; // {communityId,userId,role,joinedAt}
    this.events = new Map();
    this.eventRsvps = []; // {eventId,userId,status}
    this.callLinks = new Map();
    this.callLogs = new Map();
    this.lists = new Map();
    this.contactSync = new Map(); // userId -> Map(hash -> {name,updatedAt})
    this.contactSettings = new Map(); // userId -> {saveContacts}
  }

  async init() {}

  /* users */
  async createUser(u) {
    const user = { about: '', photoUrl: null, isSystem: false, isBot: false, botOwnerId: null, botTokenHash: null, botWebhookUrl: null, botWebhookSecret: null, lastSeenAt: null, links: [], statusText: '', ...u, id: u.id || uuid(), createdAt: u.createdAt || nowIso() };
    user.privacy = normalizePrivacy(u.privacy);
    if (!Array.isArray(user.links)) user.links = [];
    if (typeof user.statusText !== 'string') user.statusText = '';
    this.users.set(user.id, user);
    return { ...user };
  }
  async getUserById(id) { const u = this.users.get(id); return u ? { ...u } : null; }
  async getUsersByIds(ids) { const m = new Map(); for (const id of ids) { const u = this.users.get(id); if (u) m.set(id, { ...u }); } return m; }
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
  async syncContacts(userId, entries) {
    if (!this.contactSync.has(userId)) this.contactSync.set(userId, new Map());
    const m = this.contactSync.get(userId);
    let added = 0;
    for (const e of entries) { if (!m.has(e.hash)) added++; m.set(e.hash, { name: e.name || '', updatedAt: nowIso() }); }
    return { total: m.size, added };
  }
  async getContactSettings(userId) {
    return this.contactSettings.get(userId) || { saveContacts: true };
  }
  async setContactSettings(userId, settings) {
    const next = { ...(await this.getContactSettings(userId)), ...settings };
    this.contactSettings.set(userId, next);
    if (!next.saveContacts) this.contactSync.delete(userId);
    return next;
  }
  async listBlocked(userId) {
    return this.blocks.filter((b) => b.blockerId === userId).map((b) => b.blockedId);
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
  async getBotByTokenHash(hash) {
    for (const u of this.users.values()) if (u.isBot && hash && u.botTokenHash === hash) return { ...u };
    return null;
  }
  async listRecentMessagesForUser(userId, sinceIso, limit = 100) {
    const chatIds = new Set(this.members.filter((m) => m.userId === userId).map((m) => m.chatId));
    return [...this.messages.values()]
      .filter((m) => chatIds.has(m.chatId) && (!sinceIso || m.createdAt > sinceIso))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .slice(-limit).map((m) => ({ ...m }));
  }
  async listBots(ownerId) {
    return [...this.users.values()].filter((u) => u.isBot && u.botOwnerId === ownerId).map((u) => ({ ...u }));
  }
  async removeMember(chatId, userId) {
    const i = this.members.findIndex((x) => x.chatId === chatId && x.userId === userId);
    if (i >= 0) this.members.splice(i, 1);
    return i >= 0;
  }
  async setMemberRole(chatId, userId, role) {
    const m = this.members.find((x) => x.chatId === chatId && x.userId === userId);
    if (!m) return null;
    m.role = role;
    return { ...m };
  }
  async updateChat(id, fields) {
    const c = this.chats.get(id);
    if (!c) return null;
    Object.assign(c, fields);
    return { ...c };
  }

  /* chats + members */
  async createChat(c) {
    const chat = { name: null, description: null, ownerId: null, communityId: null, announcement: false, ...c, id: c.id || uuid(), createdAt: c.createdAt || nowIso() };
    chat.announcement = !!chat.announcement;
    this.chats.set(chat.id, chat);
    return { ...chat };
  }
  async getChat(id) { const c = this.chats.get(id); return c ? { ...c } : null; }
  async addMember(chatId, userId, role = 'member') {
    let m = this.members.find((x) => x.chatId === chatId && x.userId === userId);
    if (!m) {
      m = { chatId, userId, role, archived: false, muted: false, pinned: false, favourite: false, lastReadAt: null, joinedAt: nowIso() };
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

  async getChatsByIds(ids) { const m=new Map(); for (const id of ids){const c=this.chats.get(id); if(c)m.set(id,{...c});} return m; }
  async getMembersForChats(chatIds) { const set=new Set(chatIds); return this.members.filter(m=>set.has(m.chatId)).map(m=>({...m})); }
  async lastMessagesForChats(chatIds, viewerId=null) { const m=new Map(); for (const id of chatIds){const l=await this.lastMessage(id,viewerId); if(l)m.set(id,l);} return m; }
  async unreadCountsForChats(userId, memberships) { const m=new Map(); for (const mb of memberships){m.set(mb.chatId, await this.unreadCount(mb.chatId,userId,mb.lastReadAt));} return m; }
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
    if (fields.favourite !== undefined) m.favourite = !!fields.favourite;
    if (fields.lastReadAt !== undefined) m.lastReadAt = fields.lastReadAt;
    return { ...m };
  }
  async markAllRead(userId, readAt = nowIso()) {
    let count = 0;
    for (const m of this.members) {
      if (m.userId === userId) { m.lastReadAt = readAt; count++; }
    }
    return count;
  }
  async setChatCommunity(chatId, communityId, announcement = false) {
    const c = this.chats.get(chatId);
    if (!c) return null;
    c.communityId = communityId;
    c.announcement = !!announcement;
    return { ...c };
  }
  async listCommunityChats(communityId) {
    return [...this.chats.values()]
      .filter((c) => c.communityId === communityId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((c) => ({ ...c }));
  }

  /* messages */
  async createMessage(msg) {
    const message = {
      type: 'text', body: null, mediaUrl: null, replyToId: null,
      editedAt: null, deleted: false, pinned: false, forwarded: false, ...msg,
      id: msg.id || uuid(), createdAt: msg.createdAt || nowIso(),
    };
    this.messages.set(message.id, message);
    return { ...message };
  }
  async getMessage(id) { const m = this.messages.get(id); return m ? { ...m } : null; }
  async listMessages(chatId, { limit = 100, before = null, viewerId = null } = {}) {
    const hidden = viewerId ? new Set(this.messageHides.filter((h) => h.userId === viewerId).map((h) => h.messageId)) : null;
    let list = [...this.messages.values()].filter((m) => m.chatId === chatId && !(hidden && hidden.has(m.id)));
    list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    if (before) list = list.filter((m) => m.createdAt < before);
    return list.slice(-limit).map((m) => ({ ...m }));
  }
  async lastMessage(chatId, viewerId = null) {
    const list = await this.listMessages(chatId, { limit: 1, viewerId });
    return list.length ? list[0] : null;
  }
  async unreadCount(chatId, userId, lastReadAt) {
    let n = 0;
    for (const m of this.messages.values()) {
      if (m.chatId !== chatId || m.senderId === userId || m.deleted) continue;
      if (this.messageHides.some((h) => h.userId === userId && h.messageId === m.id)) continue;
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

  async hideMessage(userId, messageId) {
    if (!this.messageHides.some((h) => h.userId === userId && h.messageId === messageId)) {
      this.messageHides.push({ userId, messageId });
    }
    return true;
  }

  /* reactions */
  async setReaction(messageId, userId, emoji) {
    if (!emoji) {
      this.reactions = this.reactions.filter((r) => !(r.messageId === messageId && r.userId === userId));
      return this.listReactions(messageId);
    }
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
  async updateStatus(id, fields) {
    const st = this.statuses.get(id);
    if (!st) return null;
    Object.assign(st, fields);
    return { ...st };
  }
  async setStatusReaction(statusId, userId, emoji) {
    this.statusReactions = this.statusReactions.filter((r) => !(r.statusId === statusId && r.userId === userId));
    if (emoji) this.statusReactions.push({ statusId, userId, emoji, createdAt: nowIso() });
    return this.listStatusReactions(statusId);
  }
  async listStatusReactions(statusId) {
    return this.statusReactions.filter((r) => r.statusId === statusId).map((r) => ({ ...r }));
  }
  async addStatusReply(statusId, userId, text) {
    const reply = { id: uuid(), statusId, userId, text, createdAt: nowIso() };
    this.statusReplies.push(reply);
    return { ...reply };
  }
  async listStatusReplies(statusId) {
    return this.statusReplies.filter((r) => r.statusId === statusId).map((r) => ({ ...r }));
  }
  async setStatusMute(userId, mutedUserId, muted) {
    this.statusMutes = this.statusMutes.filter((m) => !(m.userId === userId && m.mutedUserId === mutedUserId));
    if (muted) this.statusMutes.push({ userId, mutedUserId });
    return !!muted;
  }
  async listStatusMutes(userId) {
    return this.statusMutes.filter((m) => m.userId === userId).map((m) => m.mutedUserId);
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
  async setStar(userId, messageId, starred) {
    const i = this.starred.findIndex((x) => x.userId === userId && x.messageId === messageId);
    if (starred && i < 0) this.starred.push({ userId, messageId, createdAt: nowIso() });
    if (!starred && i >= 0) this.starred.splice(i, 1);
    return !!starred;
  }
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

  /* sessions / linked devices */
  async createSession(s) {
    const session = {
      name: 'Phone', revoked: false, ...s,
      id: s.id || uuid(), createdAt: s.createdAt || nowIso(),
      lastActive: s.lastActive || s.createdAt || nowIso(),
    };
    this.sessions.set(session.id, session);
    return { ...session };
  }
  async getSession(id) { const s = this.sessions.get(id); return s ? { ...s } : null; }
  async listSessions(userId) {
    return [...this.sessions.values()]
      .filter((s) => s.userId === userId && !s.revoked)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((s) => ({ ...s }));
  }
  async renameSession(id, userId, name) {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId || s.revoked) return null;
    s.name = name;
    return { ...s };
  }
  async revokeSession(id, userId) {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId || s.revoked) return null;
    s.revoked = true;
    return { ...s };
  }
  async touchSession(id, at = nowIso()) {
    const s = this.sessions.get(id);
    if (s && !s.revoked) s.lastActive = at;
    return s ? { ...s } : null;
  }

  /* pair codes */
  async createPairCode(p) {
    const pair = { usedAt: null, ...p, createdAt: p.createdAt || nowIso() };
    this.pairCodes.set(pair.code, pair);
    return { ...pair };
  }
  async getPairCode(code) { const p = this.pairCodes.get(code); return p ? { ...p } : null; }
  /** Atomically claim a code: returns the pair only if unused + unexpired. */
  async claimPairCode(code, at = nowIso()) {
    const p = this.pairCodes.get(code);
    if (!p || p.usedAt || p.expiresAt <= at) return null;
    p.usedAt = at;
    return { ...p };
  }

  /* communities */
  async createCommunity(c) {
    const community = { description: null, ...c, id: c.id || uuid(), createdAt: c.createdAt || nowIso() };
    this.communities.set(community.id, community);
    return { ...community };
  }
  async getCommunity(id) { const c = this.communities.get(id); return c ? { ...c } : null; }
  async listCommunities() {
    return [...this.communities.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((c) => ({ ...c }));
  }
  async addCommunityMember(communityId, userId, role = 'member') {
    let m = this.communityMembers.find((x) => x.communityId === communityId && x.userId === userId);
    if (!m) {
      m = { communityId, userId, role, joinedAt: nowIso() };
      this.communityMembers.push(m);
    }
    return { ...m };
  }
  async getCommunityMember(communityId, userId) {
    const m = this.communityMembers.find((x) => x.communityId === communityId && x.userId === userId);
    return m ? { ...m } : null;
  }
  async getCommunityMembers(communityId) {
    return this.communityMembers.filter((m) => m.communityId === communityId).map((m) => ({ ...m }));
  }

  /* events */
  async createEvent(e) {
    const event = { description: null, chatId: null, ...e, id: e.id || uuid(), createdAt: e.createdAt || nowIso() };
    this.events.set(event.id, event);
    return { ...event };
  }
  async getEvent(id) { const e = this.events.get(id); return e ? { ...e } : null; }
  async listVisibleEvents(userId) {
    const myChats = new Set(this.members.filter((m) => m.userId === userId).map((m) => m.chatId));
    return [...this.events.values()]
      .filter((e) => e.creatorId === userId || (e.chatId && myChats.has(e.chatId)))
      .sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : 0))
      .map((e) => ({ ...e }));
  }
  async setEventRsvp(eventId, userId, status) {
    let r = this.eventRsvps.find((x) => x.eventId === eventId && x.userId === userId);
    if (!r) { r = { eventId, userId, status }; this.eventRsvps.push(r); }
    else r.status = status;
    return { ...r };
  }
  async listEventRsvps(eventId) {
    return this.eventRsvps.filter((r) => r.eventId === eventId).map((r) => ({ ...r }));
  }

  /* calls */
  async createCallLink(l) {
    const link = { ...l, createdAt: l.createdAt || nowIso() };
    this.callLinks.set(link.code, link);
    return { ...link };
  }
  async getCallLink(code) { const l = this.callLinks.get(code); return l ? { ...l } : null; }
  async createCallLog(l) {
    const log = { peerId: null, durationSec: 0, ...l, id: l.id || uuid(), createdAt: l.createdAt || nowIso() };
    this.callLogs.set(log.id, log);
    return { ...log };
  }
  async listCallLogs(userId, limit = 100) {
    return [...this.callLogs.values()]
      .filter((l) => l.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit).map((l) => ({ ...l }));
  }

  /* chat lists */
  async createList(l) {
    const list = { chatIds: [], ...l, id: l.id || uuid(), createdAt: l.createdAt || nowIso() };
    list.chatIds = [...new Set(list.chatIds || [])];
    this.lists.set(list.id, list);
    return { ...list, chatIds: [...list.chatIds] };
  }
  async getList(id) {
    const l = this.lists.get(id);
    return l ? { ...l, chatIds: [...l.chatIds] } : null;
  }
  async listLists(ownerId) {
    return [...this.lists.values()]
      .filter((l) => l.ownerId === ownerId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((l) => ({ ...l, chatIds: [...l.chatIds] }));
  }
  async deleteList(id) { return this.lists.delete(id); }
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
ALTER TABLE berachat.messages ADD COLUMN IF NOT EXISTS forwarded BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS berachat.message_hides (
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES berachat.messages(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, message_id)
);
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
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'contacts';
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS audience_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS mentions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS music_title TEXT;
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS music_artist TEXT;
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS question TEXT;
ALTER TABLE berachat.statuses ADD COLUMN IF NOT EXISTS allow_reshare BOOLEAN NOT NULL DEFAULT FALSE;
DO $$ BEGIN
  ALTER TABLE berachat.statuses DROP CONSTRAINT IF EXISTS statuses_type_check;
  ALTER TABLE berachat.statuses ADD CONSTRAINT statuses_type_check
    CHECK (type IN ('text','image','video','voice'));
EXCEPTION WHEN others THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS berachat.status_reactions (
  status_id TEXT NOT NULL REFERENCES berachat.statuses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (status_id, user_id)
);
CREATE TABLE IF NOT EXISTS berachat.status_replies (
  id TEXT PRIMARY KEY,
  status_id TEXT NOT NULL REFERENCES berachat.statuses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.status_mutes (
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  muted_user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, muted_user_id)
);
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
-- v1.2.0: profile links/status, favourites, communities, devices, events,
-- call links/log, chat lists. All additive; safe on existing databases.
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS links JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS status_text TEXT NOT NULL DEFAULT '';
ALTER TABLE berachat.chat_members ADD COLUMN IF NOT EXISTS favourite BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS berachat.communities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  owner_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.community_members (
  community_id TEXT NOT NULL REFERENCES berachat.communities(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id)
);
ALTER TABLE berachat.chats ADD COLUMN IF NOT EXISTS community_id TEXT REFERENCES berachat.communities(id) ON DELETE SET NULL;
ALTER TABLE berachat.chats ADD COLUMN IF NOT EXISTS announcement BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS berachat_chats_community_idx
  ON berachat.chats (community_id, created_at);
CREATE TABLE IF NOT EXISTS berachat.contact_sync (
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  phone_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, phone_hash)
);
CREATE TABLE IF NOT EXISTS berachat.contact_settings (
  user_id TEXT PRIMARY KEY REFERENCES berachat.users(id) ON DELETE CASCADE,
  save_contacts BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS berachat.sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Phone',
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_active TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_sessions_user_idx
  ON berachat.sessions (user_id, created_at);
CREATE TABLE IF NOT EXISTS berachat.pair_codes (
  code TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.events (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  starts_at TIMESTAMPTZ NOT NULL,
  chat_id TEXT REFERENCES berachat.chats(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_events_starts_idx
  ON berachat.events (starts_at);
CREATE TABLE IF NOT EXISTS berachat.event_rsvps (
  event_id TEXT NOT NULL REFERENCES berachat.events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('going','maybe','declined')),
  PRIMARY KEY (event_id, user_id)
);
CREATE TABLE IF NOT EXISTS berachat.call_links (
  code TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'audio' CHECK (type IN ('audio','video')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS berachat.call_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  peer_id TEXT,
  type TEXT NOT NULL DEFAULT 'audio',
  direction TEXT NOT NULL DEFAULT 'outgoing',
  status TEXT NOT NULL DEFAULT 'completed',
  duration_sec INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_call_logs_user_idx
  ON berachat.call_logs (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS berachat.lists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES berachat.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  chat_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS berachat_lists_owner_idx
  ON berachat.lists (owner_id, created_at);
-- Bot API: bots are users with a token instead of a password login.
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS is_bot BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS bot_owner_id TEXT REFERENCES berachat.users(id) ON DELETE CASCADE;
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS bot_token_hash TEXT;
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS bot_webhook_url TEXT;
ALTER TABLE berachat.users ADD COLUMN IF NOT EXISTS bot_webhook_secret TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS berachat_users_bot_token_idx
  ON berachat.users (bot_token_hash) WHERE bot_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS berachat_users_bot_owner_idx
  ON berachat.users (bot_owner_id) WHERE is_bot;
`;

const mapUser = (r) => r && ({
  id: r.id, username: r.username, passwordHash: r.password_hash, phone: r.phone,
  name: r.name, about: r.about || '', photoUrl: r.photo_url, isSystem: !!r.is_system,
  lastSeenAt: toIso(r.last_seen_at), createdAt: toIso(r.created_at),
  privacy: normalizePrivacy(r.privacy || {}),
  links: Array.isArray(r.links) ? r.links : [],
  statusText: r.status_text || '',
  isBot: !!r.is_bot, botOwnerId: r.bot_owner_id || null,
  botTokenHash: r.bot_token_hash || null, botWebhookUrl: r.bot_webhook_url || null,
  botWebhookSecret: r.bot_webhook_secret || null,
});
const mapChat = (r) => r && ({
  id: r.id, type: r.type, name: r.name, description: r.description,
  ownerId: r.owner_id, createdAt: toIso(r.created_at),
  communityId: r.community_id || null, announcement: !!r.announcement,
});
const mapMember = (r) => r && ({
  chatId: r.chat_id, userId: r.user_id, role: r.role, archived: !!r.archived,
  muted: !!r.muted, pinned: !!r.pinned, favourite: !!r.favourite,
  lastReadAt: toIso(r.last_read_at), joinedAt: toIso(r.joined_at),
});
const mapSession = (r) => r && ({
  id: r.id, userId: r.user_id, name: r.name, revoked: !!r.revoked,
  createdAt: toIso(r.created_at), lastActive: toIso(r.last_active),
});
const mapPairCode = (r) => r && ({
  code: r.code, userId: r.user_id, expiresAt: toIso(r.expires_at),
  usedAt: toIso(r.used_at), createdAt: toIso(r.created_at),
});
const mapCommunity = (r) => r && ({
  id: r.id, name: r.name, description: r.description,
  ownerId: r.owner_id, createdAt: toIso(r.created_at),
});
const mapCommunityMember = (r) => r && ({
  communityId: r.community_id, userId: r.user_id, role: r.role, joinedAt: toIso(r.joined_at),
});
const mapEvent = (r) => r && ({
  id: r.id, creatorId: r.creator_id, title: r.title, description: r.description,
  startsAt: toIso(r.starts_at), chatId: r.chat_id || null, createdAt: toIso(r.created_at),
});
const mapCallLink = (r) => r && ({
  code: r.code, creatorId: r.creator_id, type: r.type, createdAt: toIso(r.created_at),
});
const mapCallLog = (r) => r && ({
  id: r.id, userId: r.user_id, peerId: r.peer_id || null, type: r.type,
  direction: r.direction, status: r.status, durationSec: r.duration_sec || 0,
  createdAt: toIso(r.created_at),
});
const mapList = (r) => r && ({
  id: r.id, ownerId: r.owner_id, name: r.name,
  chatIds: Array.isArray(r.chat_ids) ? r.chat_ids : [],
  createdAt: toIso(r.created_at),
});
const mapMessage = (r) => r && ({
  id: r.id, chatId: r.chat_id, senderId: r.sender_id, type: r.type, body: r.body,
  mediaUrl: r.media_url, replyToId: r.reply_to_id, editedAt: toIso(r.edited_at),
  deleted: !!r.deleted, pinned: !!r.pinned, forwarded: !!r.forwarded, createdAt: toIso(r.created_at),
});
const mapReaction = (r) => ({ messageId: r.message_id, userId: r.user_id, emoji: r.emoji });
const mapStatus = (r) => r && ({
  id: r.id, userId: r.user_id, type: r.type, text: r.text, mediaUrl: r.media_url,
  bg: r.bg, createdAt: toIso(r.created_at), expiresAt: toIso(r.expires_at),
  audience: r.audience || 'contacts',
  audienceIds: Array.isArray(r.audience_ids) ? r.audience_ids : [],
  mentions: Array.isArray(r.mentions) ? r.mentions : [],
  musicTitle: r.music_title || null, musicArtist: r.music_artist || null,
  question: r.question || null, allowReshare: !!r.allow_reshare,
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
      max: 10,
      keepAlive: true,
      idleTimeoutMillis: 60000,
    });
  }

  async init() {
    await this.pool.query(SCHEMA_SQL);
  }
  q(text, params) { return this.pool.query(text, params); }

  /* users */
  async createUser(u) {
    const { rows } = await this.q(
      `INSERT INTO berachat.users (id, username, password_hash, phone, name, about, photo_url, is_system, privacy, links, status_text, is_bot, bot_owner_id, bot_token_hash, bot_webhook_url, bot_webhook_secret)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [u.id || uuid(), u.username, u.passwordHash, u.phone || null, u.name || null,
       u.about || '', u.photoUrl || null, !!u.isSystem, JSON.stringify(normalizePrivacy(u.privacy)),
       JSON.stringify(Array.isArray(u.links) ? u.links : []), u.statusText || '',
       !!u.isBot, u.botOwnerId || null, u.botTokenHash || null, u.botWebhookUrl || null,
       u.botWebhookSecret || null]
    );
    return mapUser(rows[0]);
  }
  async getUserById(id) {
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE id=$1', [id]);
    return mapUser(rows[0]) || null;
  }
  async getUsersByIds(ids) {
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return new Map();
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE id = ANY($1::text[])', [uniq]);
    return new Map(rows.map((r) => { const u = mapUser(r); return [u.id, u]; }));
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
  async syncContacts(userId, entries) {
    let added = 0;
    for (const e of entries) {
      const { rows } = await this.q(
        `INSERT INTO berachat.contact_sync (user_id, phone_hash, name) VALUES ($1,$2,$3)
         ON CONFLICT (user_id, phone_hash) DO UPDATE SET name=$3, updated_at=now()
         RETURNING (xmax = 0) AS inserted`,
        [userId, e.hash, e.name || '']
      );
      if (rows[0] && rows[0].inserted) added++;
    }
    const { rows } = await this.q('SELECT COUNT(*)::int AS n FROM berachat.contact_sync WHERE user_id=$1', [userId]);
    return { total: rows[0].n, added };
  }
  async getContactSettings(userId) {
    const { rows } = await this.q('SELECT save_contacts FROM berachat.contact_settings WHERE user_id=$1', [userId]);
    return { saveContacts: rows[0] ? !!rows[0].save_contacts : true };
  }
  async setContactSettings(userId, settings) {
    const next = { ...(await this.getContactSettings(userId)), ...settings };
    await this.q(
      `INSERT INTO berachat.contact_settings (user_id, save_contacts) VALUES ($1,$2)
       ON CONFLICT (user_id) DO UPDATE SET save_contacts=$2`,
      [userId, !!next.saveContacts]
    );
    if (!next.saveContacts) await this.q('DELETE FROM berachat.contact_sync WHERE user_id=$1', [userId]);
    return next;
  }
  async listBlocked(userId) {
    const { rows } = await this.q('SELECT blocked_id FROM berachat.blocks WHERE blocker_id=$1', [userId]);
    return rows.map((r) => r.blocked_id);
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
    const cols = { name: 'name', about: 'about', photoUrl: 'photo_url', lastSeenAt: 'last_seen_at', privacy: 'privacy', links: 'links', statusText: 'status_text', botTokenHash: 'bot_token_hash', botWebhookUrl: 'bot_webhook_url', botWebhookSecret: 'bot_webhook_secret' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) {
        vals.push(k === 'privacy' ? JSON.stringify(normalizePrivacy(fields[k]))
          : k === 'links' ? JSON.stringify(Array.isArray(fields[k]) ? fields[k] : [])
          : fields[k]);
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

  async listRecentMessagesForUser(userId, sinceIso, limit = 100) {
    const { rows } = await this.q(
      `SELECT m.* FROM berachat.messages m
        JOIN berachat.chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = $1
        WHERE ($2::timestamptz IS NULL OR m.created_at > $2)
        ORDER BY m.created_at DESC LIMIT $3`,
      [userId, sinceIso || null, limit]);
    return rows.map(mapMessage).reverse();
  }
  async getBotByTokenHash(hash) {
    if (!hash) return null;
    const { rows } = await this.q('SELECT * FROM berachat.users WHERE is_bot AND bot_token_hash=$1', [hash]);
    return mapUser(rows[0]) || null;
  }
  async listBots(ownerId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.users WHERE is_bot AND bot_owner_id=$1 ORDER BY created_at', [ownerId]);
    return rows.map(mapUser);
  }
  async removeMember(chatId, userId) {
    const { rowCount } = await this.q(
      'DELETE FROM berachat.chat_members WHERE chat_id=$1 AND user_id=$2', [chatId, userId]);
    return rowCount > 0;
  }
  async setMemberRole(chatId, userId, role) {
    const { rows } = await this.q(
      'UPDATE berachat.chat_members SET role=$3 WHERE chat_id=$1 AND user_id=$2 RETURNING *',
      [chatId, userId, role]);
    return mapMember(rows[0]) || null;
  }
  async updateChat(id, fields) {
    const cols = { name: 'name', description: 'description' };
    const sets = []; const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) { vals.push(fields[k]); sets.push(`${col}=$${vals.length}`); }
    }
    if (!sets.length) return this.getChat(id);
    vals.push(id);
    const { rows } = await this.q(
      `UPDATE berachat.chats SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals);
    return mapChat(rows[0]) || null;
  }

  /* chats + members */
  async createChat(c) {
    const { rows } = await this.q(
      `INSERT INTO berachat.chats (id, type, name, description, owner_id, community_id, announcement)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [c.id || uuid(), c.type, c.name || null, c.description || null, c.ownerId || null,
       c.communityId || null, !!c.announcement]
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

  async getChatsByIds(ids) {
    if (!ids.length) return new Map();
    const { rows } = await this.q('SELECT * FROM berachat.chats WHERE id = ANY($1::text[])', [ids]);
    return new Map(rows.map(r=>[r.id,mapChat(r)]));
  }
  async getMembersForChats(chatIds) {
    if (!chatIds.length) return [];
    const { rows } = await this.q('SELECT * FROM berachat.chat_members WHERE chat_id = ANY($1::text[]) ORDER BY joined_at',[chatIds]);
    return rows.map(mapMember);
  }
  async lastMessagesForChats(chatIds, viewerId=null) {
    if (!chatIds.length) return new Map();
    const { rows } = await this.q(
      `SELECT DISTINCT ON (chat_id) * FROM berachat.messages
        WHERE chat_id = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM berachat.message_hides h WHERE h.message_id=berachat.messages.id AND h.user_id=$2)
        ORDER BY chat_id, created_at DESC`,[chatIds,viewerId]);
    return new Map(rows.map(r=>[r.chat_id,mapMessage(r)]));
  }
  async unreadCountsForChats(userId, memberships) {
    if (!memberships.length) return new Map();
    const { rows } = await this.q(
      `SELECT m.chat_id, COUNT(msg.id)::int AS n FROM berachat.chat_members m
        LEFT JOIN berachat.messages msg ON msg.chat_id=m.chat_id AND msg.sender_id<>$1 AND msg.deleted=FALSE
          AND (m.last_read_at IS NULL OR msg.created_at>m.last_read_at)
          AND NOT EXISTS (SELECT 1 FROM berachat.message_hides h WHERE h.message_id=msg.id AND h.user_id=$1)
        WHERE m.user_id=$1 GROUP BY m.chat_id`,[userId]);
    return new Map(rows.map(r=>[r.chat_id,r.n]));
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
    const cols = { archived: 'archived', muted: 'muted', pinned: 'pinned', favourite: 'favourite', lastReadAt: 'last_read_at' };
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

  async markAllRead(userId, readAt = nowIso()) {
    const { rowCount } = await this.q(
      'UPDATE berachat.chat_members SET last_read_at=$1 WHERE user_id=$2', [readAt, userId]
    );
    return rowCount;
  }
  async setChatCommunity(chatId, communityId, announcement = false) {
    const { rows } = await this.q(
      'UPDATE berachat.chats SET community_id=$1, announcement=$2 WHERE id=$3 RETURNING *',
      [communityId, !!announcement, chatId]
    );
    return mapChat(rows[0]) || null;
  }
  async listCommunityChats(communityId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.chats WHERE community_id=$1 ORDER BY created_at ASC', [communityId]
    );
    return rows.map(mapChat);
  }

  /* messages */
  async createMessage(msg) {
    const { rows } = await this.q(
      `INSERT INTO berachat.messages (id, chat_id, sender_id, type, body, media_url, reply_to_id, forwarded)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [msg.id || uuid(), msg.chatId, msg.senderId, msg.type || 'text',
       msg.body || null, msg.mediaUrl || null, msg.replyToId || null, !!msg.forwarded]
    );
    return mapMessage(rows[0]);
  }
  async getMessage(id) {
    const { rows } = await this.q('SELECT * FROM berachat.messages WHERE id=$1', [id]);
    return mapMessage(rows[0]) || null;
  }
  async listMessages(chatId, { limit = 100, before = null, viewerId = null } = {}) {
    const params = [chatId];
    let where = 'chat_id=$1';
    if (viewerId) {
      params.push(viewerId);
      where += ` AND NOT EXISTS (SELECT 1 FROM berachat.message_hides h
        WHERE h.message_id = berachat.messages.id AND h.user_id = $${params.length})`;
    }
    if (before) { params.push(before); where += ` AND created_at < $${params.length}`; }
    params.push(limit);
    const { rows } = await this.q(
      `SELECT * FROM (SELECT * FROM berachat.messages WHERE ${where}
        ORDER BY created_at DESC LIMIT $${params.length}) t ORDER BY created_at ASC`,
      params
    );
    return rows.map(mapMessage);
  }
  async lastMessage(chatId, viewerId = null) {
    const list = await this.listMessages(chatId, { limit: 1, viewerId });
    return list.length ? list[0] : null;
  }
  async unreadCount(chatId, userId, lastReadAt) {
    const { rows } = await this.q(
      `SELECT COUNT(*)::int AS n FROM berachat.messages
        WHERE chat_id=$1 AND sender_id <> $2 AND deleted = FALSE
          AND ($3::timestamptz IS NULL OR created_at > $3)
          AND NOT EXISTS (SELECT 1 FROM berachat.message_hides h WHERE h.message_id = berachat.messages.id AND h.user_id = $2)`,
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

  async hideMessage(userId, messageId) {
    await this.q(
      `INSERT INTO berachat.message_hides (user_id, message_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`, [userId, messageId]
    );
    return true;
  }

  /* reactions */
  async setReaction(messageId, userId, emoji) {
    if (!emoji) {
      await this.q('DELETE FROM berachat.reactions WHERE message_id=$1 AND user_id=$2', [messageId, userId]);
      return this.listReactions(messageId);
    }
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
      `INSERT INTO berachat.statuses (id, user_id, type, text, media_url, bg, expires_at,
         audience, audience_ids, mentions, music_title, music_artist, question, allow_reshare)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14) RETURNING *`,
      [st.id || uuid(), st.userId, st.type, st.text || null, st.mediaUrl || null,
       st.bg || null, st.expiresAt, st.audience || 'contacts',
       JSON.stringify(st.audienceIds || []), JSON.stringify(st.mentions || []),
       st.musicTitle || null, st.musicArtist || null, st.question || null, !!st.allowReshare]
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
  async updateStatus(id, fields) {
    const cols = { text: 'text', bg: 'bg' };
    const sets = []; const vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (fields[k] !== undefined) { vals.push(fields[k]); sets.push(`${col}=$${vals.length}`); }
    }
    if (!sets.length) return this.getStatus(id);
    vals.push(id);
    const { rows } = await this.q(
      `UPDATE berachat.statuses SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals
    );
    return mapStatus(rows[0]) || null;
  }
  async setStatusReaction(statusId, userId, emoji) {
    if (!emoji) {
      await this.q('DELETE FROM berachat.status_reactions WHERE status_id=$1 AND user_id=$2', [statusId, userId]);
    } else {
      await this.q(
        `INSERT INTO berachat.status_reactions (status_id, user_id, emoji) VALUES ($1,$2,$3)
         ON CONFLICT (status_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
        [statusId, userId, emoji]
      );
    }
    return this.listStatusReactions(statusId);
  }
  async listStatusReactions(statusId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.status_reactions WHERE status_id=$1 ORDER BY created_at ASC', [statusId]
    );
    return rows.map((r) => ({
      statusId: r.status_id, userId: r.user_id, emoji: r.emoji, createdAt: toIso(r.created_at),
    }));
  }
  async addStatusReply(statusId, userId, text) {
    const { rows } = await this.q(
      `INSERT INTO berachat.status_replies (id, status_id, user_id, text)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [uuid(), statusId, userId, text]
    );
    const r = rows[0];
    return { id: r.id, statusId: r.status_id, userId: r.user_id, text: r.text, createdAt: toIso(r.created_at) };
  }
  async listStatusReplies(statusId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.status_replies WHERE status_id=$1 ORDER BY created_at ASC', [statusId]
    );
    return rows.map((r) => ({
      id: r.id, statusId: r.status_id, userId: r.user_id, text: r.text, createdAt: toIso(r.created_at),
    }));
  }
  async setStatusMute(userId, mutedUserId, muted) {
    if (muted) {
      await this.q(
        `INSERT INTO berachat.status_mutes (user_id, muted_user_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`, [userId, mutedUserId]
      );
    } else {
      await this.q(
        'DELETE FROM berachat.status_mutes WHERE user_id=$1 AND muted_user_id=$2',
        [userId, mutedUserId]
      );
    }
    return !!muted;
  }
  async listStatusMutes(userId) {
    const { rows } = await this.q(
      'SELECT muted_user_id FROM berachat.status_mutes WHERE user_id=$1', [userId]
    );
    return rows.map((r) => r.muted_user_id);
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
  async setStar(userId, messageId, starred) {
    if (starred) {
      await this.q(
        `INSERT INTO berachat.starred (user_id, message_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`, [userId, messageId]
      );
    } else {
      await this.q('DELETE FROM berachat.starred WHERE user_id=$1 AND message_id=$2', [userId, messageId]);
    }
    return !!starred;
  }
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

  /* sessions / linked devices */
  async createSession(s) {
    const { rows } = await this.q(
      `INSERT INTO berachat.sessions (id, user_id, name) VALUES ($1,$2,$3) RETURNING *`,
      [s.id || uuid(), s.userId, s.name || 'Phone']
    );
    return mapSession(rows[0]);
  }
  async getSession(id) {
    const { rows } = await this.q('SELECT * FROM berachat.sessions WHERE id=$1', [id]);
    return mapSession(rows[0]) || null;
  }
  async listSessions(userId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.sessions WHERE user_id=$1 AND revoked=FALSE ORDER BY created_at ASC',
      [userId]
    );
    return rows.map(mapSession);
  }
  async renameSession(id, userId, name) {
    const { rows } = await this.q(
      `UPDATE berachat.sessions SET name=$1
        WHERE id=$2 AND user_id=$3 AND revoked=FALSE RETURNING *`,
      [name, id, userId]
    );
    return mapSession(rows[0]) || null;
  }
  async revokeSession(id, userId) {
    const { rows } = await this.q(
      `UPDATE berachat.sessions SET revoked=TRUE
        WHERE id=$1 AND user_id=$2 AND revoked=FALSE RETURNING *`,
      [id, userId]
    );
    return mapSession(rows[0]) || null;
  }
  async touchSession(id, at = nowIso()) {
    const { rows } = await this.q(
      'UPDATE berachat.sessions SET last_active=$1 WHERE id=$2 AND revoked=FALSE RETURNING *',
      [at, id]
    );
    return mapSession(rows[0]) || null;
  }

  /* pair codes */
  async createPairCode(p) {
    const { rows } = await this.q(
      `INSERT INTO berachat.pair_codes (code, user_id, expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (code) DO UPDATE SET user_id=EXCLUDED.user_id,
         expires_at=EXCLUDED.expires_at, used_at=NULL, created_at=now()
       RETURNING *`,
      [p.code, p.userId, p.expiresAt]
    );
    return mapPairCode(rows[0]);
  }
  async getPairCode(code) {
    const { rows } = await this.q('SELECT * FROM berachat.pair_codes WHERE code=$1', [code]);
    return mapPairCode(rows[0]) || null;
  }
  async claimPairCode(code, at = nowIso()) {
    const { rows } = await this.q(
      `UPDATE berachat.pair_codes SET used_at=$1
        WHERE code=$2 AND used_at IS NULL AND expires_at > $1 RETURNING *`,
      [at, code]
    );
    return mapPairCode(rows[0]) || null;
  }

  /* communities */
  async createCommunity(c) {
    const { rows } = await this.q(
      `INSERT INTO berachat.communities (id, name, description, owner_id)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [c.id || uuid(), c.name, c.description || null, c.ownerId]
    );
    return mapCommunity(rows[0]);
  }
  async getCommunity(id) {
    const { rows } = await this.q('SELECT * FROM berachat.communities WHERE id=$1', [id]);
    return mapCommunity(rows[0]) || null;
  }
  async listCommunities() {
    const { rows } = await this.q('SELECT * FROM berachat.communities ORDER BY created_at ASC');
    return rows.map(mapCommunity);
  }
  async addCommunityMember(communityId, userId, role = 'member') {
    const { rows } = await this.q(
      `INSERT INTO berachat.community_members (community_id, user_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (community_id, user_id) DO UPDATE SET role = berachat.community_members.role
       RETURNING *`,
      [communityId, userId, role]
    );
    return mapCommunityMember(rows[0]);
  }
  async getCommunityMember(communityId, userId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.community_members WHERE community_id=$1 AND user_id=$2',
      [communityId, userId]
    );
    return mapCommunityMember(rows[0]) || null;
  }
  async getCommunityMembers(communityId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.community_members WHERE community_id=$1 ORDER BY joined_at ASC',
      [communityId]
    );
    return rows.map(mapCommunityMember);
  }

  /* events */
  async createEvent(e) {
    const { rows } = await this.q(
      `INSERT INTO berachat.events (id, creator_id, title, description, starts_at, chat_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [e.id || uuid(), e.creatorId, e.title, e.description || null, e.startsAt, e.chatId || null]
    );
    return mapEvent(rows[0]);
  }
  async getEvent(id) {
    const { rows } = await this.q('SELECT * FROM berachat.events WHERE id=$1', [id]);
    return mapEvent(rows[0]) || null;
  }
  async listVisibleEvents(userId) {
    const { rows } = await this.q(
      `SELECT e.* FROM berachat.events e
        WHERE e.creator_id = $1
           OR e.chat_id IN (SELECT chat_id FROM berachat.chat_members WHERE user_id = $1)
        ORDER BY e.starts_at ASC`,
      [userId]
    );
    return rows.map(mapEvent);
  }
  async setEventRsvp(eventId, userId, status) {
    const { rows } = await this.q(
      `INSERT INTO berachat.event_rsvps (event_id, user_id, status) VALUES ($1,$2,$3)
       ON CONFLICT (event_id, user_id) DO UPDATE SET status = EXCLUDED.status
       RETURNING *`,
      [eventId, userId, status]
    );
    return { eventId: rows[0].event_id, userId: rows[0].user_id, status: rows[0].status };
  }
  async listEventRsvps(eventId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.event_rsvps WHERE event_id=$1', [eventId]
    );
    return rows.map((r) => ({ eventId: r.event_id, userId: r.user_id, status: r.status }));
  }

  /* calls */
  async createCallLink(l) {
    const { rows } = await this.q(
      `INSERT INTO berachat.call_links (code, creator_id, type) VALUES ($1,$2,$3)
       ON CONFLICT (code) DO UPDATE SET creator_id=EXCLUDED.creator_id, type=EXCLUDED.type
       RETURNING *`,
      [l.code, l.creatorId, l.type || 'audio']
    );
    return mapCallLink(rows[0]);
  }
  async getCallLink(code) {
    const { rows } = await this.q('SELECT * FROM berachat.call_links WHERE code=$1', [code]);
    return mapCallLink(rows[0]) || null;
  }
  async createCallLog(l) {
    const { rows } = await this.q(
      `INSERT INTO berachat.call_logs (id, user_id, peer_id, type, direction, status, duration_sec)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [l.id || uuid(), l.userId, l.peerId || null, l.type || 'audio',
       l.direction || 'outgoing', l.status || 'completed', l.durationSec || 0]
    );
    return mapCallLog(rows[0]);
  }
  async listCallLogs(userId, limit = 100) {
    const { rows } = await this.q(
      `SELECT * FROM berachat.call_logs WHERE user_id=$1
        ORDER BY created_at DESC LIMIT $2`,
      [userId, limit]
    );
    return rows.map(mapCallLog);
  }

  /* chat lists */
  async createList(l) {
    const { rows } = await this.q(
      `INSERT INTO berachat.lists (id, owner_id, name, chat_ids) VALUES ($1,$2,$3,$4) RETURNING *`,
      [l.id || uuid(), l.ownerId, l.name, JSON.stringify([...new Set(l.chatIds || [])])]
    );
    return mapList(rows[0]);
  }
  async getList(id) {
    const { rows } = await this.q('SELECT * FROM berachat.lists WHERE id=$1', [id]);
    return mapList(rows[0]) || null;
  }
  async listLists(ownerId) {
    const { rows } = await this.q(
      'SELECT * FROM berachat.lists WHERE owner_id=$1 ORDER BY created_at ASC', [ownerId]
    );
    return rows.map(mapList);
  }
  async deleteList(id) {
    const { rowCount } = await this.q('DELETE FROM berachat.lists WHERE id=$1', [id]);
    return rowCount > 0;
  }
}

function createStore() {
  const url = process.env.DATABASE_URL;
  if (url) return new PgStore(url);
  return new MemoryStore();
}

module.exports = { createStore, MemoryStore, PgStore, uuid, nowIso, normalizePrivacy, DEFAULT_PRIVACY };
