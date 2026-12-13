'use strict';
/**
 * BeraChat backend — REST + WebSocket.
 * Node 20+, plain CommonJS. Deps: ws, pg only.
 * Passwords: crypto.scrypt. Tokens: JWT-like HMAC-SHA256, hand-rolled.
 * Storage: Neon Postgres (isolated `berachat` schema) when DATABASE_URL is
 * set, otherwise an in-memory store with the same interface (local tests).
 * Secrets are never logged.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { createStore, uuid, nowIso, normalizePrivacy } = require('./store');

const PORT = parseInt(process.env.PORT || '3000', 10);
const TOKEN_SECRET = process.env.TOKEN_SECRET || process.env.JWT_SECRET || 'berachat-dev-secret-change-me';
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const MAX_UPLOAD = 25 * 1024 * 1024; // 25 MB
const MAX_JSON = 1024 * 1024;

const store = createStore();

/* ------------------------------------------------------------------ */
/* Auth helpers                                                        */
/* ------------------------------------------------------------------ */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}
const b64url = (buf) => Buffer.from(buf).toString('base64url');
/** Token payload: {sub: userId, sid?: sessionId}. Old tokens without sid
 *  stay valid (back-compat); tokens with sid are checked against the
 *  sessions table so a revoked linked device stops working. */
function signToken(userId, sessionId = null) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: userId,
    ...(sessionId ? { sid: sessionId } : {}),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
  }));
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}
function parseToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${payload}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.sub || (data.exp && data.exp < Math.floor(Date.now() / 1000))) return null;
    return { userId: data.sub, sessionId: data.sid || null };
  } catch { return null; }
}
function verifyToken(token) {
  const parsed = parseToken(token);
  return parsed ? parsed.userId : null;
}
/** Resolve a token to a user, enforcing session revocation when sid present.
 *  Returns the user with .sessionId attached (null for legacy tokens). */
const hashBotToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const isBotToken = (token) => typeof token === 'string' && token.startsWith('bcb_');
async function userForToken(token) {
  // Bot API: a bot token (bcb_...) resolves to the bot user, so bots can
  // use the normal chats/groups/upload/WS surface as themselves.
  if (isBotToken(token)) {
    const bot = await store.getBotByTokenHash(hashBotToken(token));
    if (!bot) return null;
    bot.sessionId = null;
    return bot;
  }
  const parsed = parseToken(token);
  if (!parsed) return null;
  const [user, session] = await Promise.all([
    store.getUserById(parsed.userId),
    parsed.sessionId ? store.getSession(parsed.sessionId) : Promise.resolve(null),
  ]);
  if (!user) return null;
  user.sessionId = parsed.sessionId;
  if (parsed.sessionId) {
    if (!session || session.revoked || session.userId !== user.id) return null;
    // Refresh lastActive at most once a minute to avoid a write per request.
    if (!session.lastActive || Date.now() - new Date(session.lastActive).getTime() > 60000) {
      store.touchSession(session.id).catch(() => {});
    }
  }
  return user;
}
async function issueSessionToken(user, deviceName) {
  const name = String(deviceName || 'Phone').trim().slice(0, 80) || 'Phone';
  const session = await store.createSession({ userId: user.id, name });
  return {
    token: signToken(user.id, session.id),
    device: { id: session.id, name: session.name, createdAt: session.createdAt, lastActive: session.lastActive },
  };
}

/** Normalize a phone to digits only (drops +, spaces, dashes; strips 00 prefix). */
function normalizePhone(phone) {
  if (phone == null) return null;
  let digits = String(phone).replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits || null;
}

/* ------------------------------------------------------------------ */
/* Presence + WebSocket broadcast                                      */
/* ------------------------------------------------------------------ */
/** userId -> Set<WebSocket> */
const socketsByUser = new Map();
const isOnline = (userId) => {
  const set = socketsByUser.get(userId);
  return !!(set && set.size);
};

function sendToUser(userId, event) {
  const set = socketsByUser.get(userId);
  if (!set) return false;
  const raw = JSON.stringify(event);
  let delivered = false;
  for (const ws of set) {
    if (ws.readyState === ws.OPEN) { ws.send(raw); delivered = true; }
  }
  return delivered;
}
async function broadcastToChat(chatId, event, exceptUserId = null) {
  const members = await store.getMembers(chatId);
  const deliveredTo = [];
  for (const m of members) {
    if (m.userId === exceptUserId) continue;
    if (sendToUser(m.userId, event)) deliveredTo.push(m.userId);
  }
  return deliveredTo;
}
function broadcastAll(event, exceptUserId = null) {
  for (const userId of socketsByUser.keys()) {
    if (userId !== exceptUserId) sendToUser(userId, event);
  }
}

/* ------------------------------------------------------------------ */
/* Serializers                                                         */
/* ------------------------------------------------------------------ */
/**
 * Serialize a user for `viewerId` (null = some other user).
 * Privacy: privacy.{photo,about,lastSeen} = 'everyone' | 'nobody'.
 * For other viewers, 'nobody' hides photoUrl/avatarUrl (null), about (''),
 * and lastSeenAt (null) + online (false). The owner always sees everything.
 * avatarUrl is an alias of photoUrl (both always present, same value).
 */
/** Profile links: [{label,url}], http(s) only, max 10. Invalid entries dropped. */
function normalizeLinks(links) {
  if (!Array.isArray(links)) return [];
  const out = [];
  for (const item of links) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '').trim().slice(0, 500);
    if (!/^https?:\/\//i.test(url)) continue;
    const label = String(item.label || url).trim().slice(0, 50) || url;
    out.push({ label, url });
    if (out.length >= 10) break;
  }
  return out;
}
function publicUser(u, viewerId = null) {
  if (!u) return null;
  const privacy = normalizePrivacy(u.privacy || {});
  const isSelf = viewerId != null && viewerId === u.id;
  const hidePhoto = !isSelf && privacy.photo === 'nobody';
  const hideAbout = !isSelf && privacy.about === 'nobody';
  const hideLastSeen = !isSelf && privacy.lastSeen === 'nobody';
  const photoUrl = hidePhoto ? null : (u.photoUrl || null);
  return {
    id: u.id,
    username: u.username,
    name: u.name || u.username,
    about: hideAbout ? '' : (u.about || ''),
    photoUrl,
    avatarUrl: photoUrl,
    phone: u.phone || null,
    isSystem: !!u.isSystem,
    isBot: !!u.isBot,
    online: hideLastSeen ? false : isOnline(u.id),
    lastSeenAt: hideLastSeen ? null : (u.lastSeenAt || null),
    links: normalizeLinks(u.links),
    statusText: typeof u.statusText === 'string' ? u.statusText : '',
    privacy,
    createdAt: u.createdAt,
  };
}
function publicMessage(m, reactions = [], starred = false) {
  return {
    id: m.id,
    chatId: m.chatId,
    senderId: m.senderId,
    type: m.type,
    body: m.deleted ? null : m.body,
    mediaUrl: m.deleted ? null : m.mediaUrl,
    replyToId: m.replyToId || null,
    editedAt: m.editedAt || null,
    deleted: !!m.deleted,
    pinned: !!m.pinned,
    forwarded: !!m.forwarded,
    starred: !!starred,
    reactions: reactions.map((r) => ({ userId: r.userId, emoji: r.emoji })),
    createdAt: m.createdAt,
  };
}
async function serializeMessages(messages, viewerId = null) {
  const reactions = await store.listReactionsForMessages(messages.map((m) => m.id));
  const byMessage = new Map();
  for (const r of reactions) {
    if (!byMessage.has(r.messageId)) byMessage.set(r.messageId, []);
    byMessage.get(r.messageId).push(r);
  }
  const starredIds = viewerId
    ? new Set(await store.starredMessageIds(viewerId, messages.map((m) => m.id)))
    : new Set();
  return messages.map((m) => publicMessage(m, byMessage.get(m.id) || [], starredIds.has(m.id)));
}
async function serializeChat(chat, forUserId, { light = false } = {}) {
  const members = await store.getMembers(chat.id);
  const usersById = store.getUsersByIds
    ? await store.getUsersByIds(members.map((m) => m.userId)) : new Map();
  const memberUsers = await Promise.all(members.map(async (m) => {
    const u = usersById.get(m.userId) || await store.getUserById(m.userId);
    const pub = publicUser(u, forUserId);
    if (light) {
      // Chat-list payload trim: list rows only need identity + avatar.
      return {
        id: pub.id, username: pub.username, name: pub.name,
        photoUrl: pub.photoUrl, avatarUrl: pub.avatarUrl,
        online: pub.online, isSystem: pub.isSystem,
        role: m.role, joinedAt: m.joinedAt,
      };
    }
    return { ...pub, role: m.role, joinedAt: m.joinedAt };
  }));
  const mine = members.find((m) => m.userId === forUserId) || null;
  const [last, pinnedMessage, unreadCount] = await Promise.all([
    store.lastMessage(chat.id, forUserId),
    light ? Promise.resolve(null) : store.getPinnedMessage(chat.id),
    mine ? store.unreadCount(chat.id, forUserId, mine.lastReadAt) : Promise.resolve(0),
  ]);
  const peer = chat.type === 'dm'
    ? memberUsers.find((u) => u.id !== forUserId) || null
    : null;
  return {
    id: chat.id,
    type: chat.type,
    name: chat.type === 'dm' ? (peer ? peer.name : chat.name) : chat.name,
    description: chat.description || null,
    ownerId: chat.ownerId || null,
    peer,
    members: memberUsers,
    memberCount: memberUsers.length,
    archived: mine ? !!mine.archived : false,
    muted: mine ? !!mine.muted : false,
    pinned: mine ? !!mine.pinned : false,
    favourite: mine ? !!mine.favourite : false,
    communityId: chat.communityId || null,
    announcement: !!chat.announcement,
    pinnedMessageId: pinnedMessage ? pinnedMessage.id : null,
    lastReadAt: mine ? mine.lastReadAt : null,
    unreadCount,
    // Light (list) rows: last message only, no reactions/starred lookups.
    lastMessage: last
      ? (light ? publicMessage(last) : (await serializeMessages([last], forUserId))[0])
      : null,
    createdAt: chat.createdAt,
  };
}

/* ------------------------------------------------------------------ */
/* Bera AI (seeded system user)                                        */
/* ------------------------------------------------------------------ */
let beraAi = null;
async function ensureBeraAi() {
  if (beraAi) return beraAi;
  beraAi = await store.getUserByUsername('beraai');
  if (!beraAi) {
    beraAi = await store.createUser({
      username: 'beraai',
      passwordHash: hashPassword(crypto.randomBytes(32).toString('hex')),
      phone: null,
      name: 'Bera AI',
      about: 'Your Bera AI assistant',
      isSystem: true,
    });
  }
  return beraAi;
}

/** Idempotent: every account always has Saved Messages + Bera AI DM.
 *  Backfills accounts created before seeding / on an older server. */
const seededUsers = new Map(); // userId -> dm chat (seed check once per process)
async function ensureSeedChats(user) {
  if (!user || user.isSystem || user.isBot) return null;
  if (seededUsers.has(user.id)) return seededUsers.get(user.id);
  let saved = await store.findSavedChat(user.id);
  if (!saved) {
    saved = await store.createChat({ type: 'saved', name: 'Saved Messages', ownerId: user.id });
    await store.addMember(saved.id, user.id, 'owner');
  }
  const ai = await ensureBeraAi();
  let dm = await store.findDm(user.id, ai.id);
  if (!dm) {
    dm = await store.createChat({ type: 'dm', ownerId: user.id });
    await store.addMember(dm.id, user.id, 'member');
    await store.addMember(dm.id, ai.id, 'member');
    await store.createMessage({
      chatId: dm.id, senderId: ai.id, type: 'text',
      body: `Karibu BeraChat, ${user.name || user.username}! I'm Bera AI. Message me here any time \u2014 and use Saved Messages to keep notes for yourself.`,
    });
  }
  seededUsers.set(user.id, dm);
  return dm;
}

async function casperReply(text, user) {
  const url = process.env.CASPER_API_URL || process.env.CASPER_URL || null;
  const key = process.env.CASPER_API_KEY || process.env.CASPER_KEY || null;
  if (!url && !key) return null;
  if (!url) return null; // key without endpoint: nothing to call
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ message: text, prompt: text, username: user.username }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data) return null;
    const reply =
      data.reply || data.response || data.message || data.text ||
      (data.data && (data.data.reply || data.data.response || data.data.message)) ||
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
    return typeof reply === 'string' && reply.trim() ? reply.trim() : null;
  } catch {
    return null;
  }
}

const BERA_AI_SYSTEM_PROMPT =
  'You are Bera AI, the friendly assistant inside BeraChat, a chat app by BERA TECH. ' +
  'Answer helpfully, warmly and concisely. Match the user\'s language: English, Kiswahili, ' +
  'Sheng, or a natural mix. If you do not know something, say so honestly instead of inventing it.';

/**
 * Groq brain. Active when GROQ_API_KEY is set.
 * Endpoint: GROQ_BASE_URL (default https://api.groq.com/openai/v1) + /chat/completions
 * Model: GROQ_MODEL (default openai/gpt-oss-120b, fallbacks tried on 404).
 * The key is only sent as the Authorization header; it is never logged.
 */
async function groqReply(chat, sender) {
  const key = process.env.GROQ_API_KEY || null;
  if (!key) return null;
  const base = String(process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const models = process.env.GROQ_MODEL ? [process.env.GROQ_MODEL] : ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
  // Last ~10 text messages of this DM as conversation history.
  const history = (await store.listMessages(chat.id, { limit: 10 }))
    .filter((m) => !m.deleted && m.type === 'text' && m.body)
    .map((m) => ({
      role: m.senderId === beraAi.id ? 'assistant' : 'user',
      content: m.body,
    }));
  if (!history.length) return null;
  for (const model of models) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: BERA_AI_SYSTEM_PROMPT }, ...history],
        temperature: 0.7,
        max_tokens: 1024,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      console.error(`Groq reply failed: HTTP ${res.status} model ${model}`);
      continue;
    }
    const data = await res.json().catch(() => null);
    const reply = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    return typeof reply === 'string' && reply.trim() ? reply.trim() : null;
  } catch (err) {
    console.error('Groq reply failed:', err && err.name);
    continue;
  }
  }
  return null;
}

async function maybeBeraAiReply(chat, incoming, sender) {
  if (!beraAi || chat.type !== 'dm' || incoming.senderId === beraAi.id) return;
  const members = await store.getMembers(chat.id);
  if (!members.some((m) => m.userId === beraAi.id)) return;
  const text = incoming.type === 'text' ? (incoming.body || '') : '';
  // Brain ladder: Groq (when key set) -> Casper (when configured) -> canned.
  let reply = text ? await groqReply(chat, sender) : null;
  if (!reply && text) reply = await casperReply(text, sender);
  if (!reply) {
    reply = text
      ? "Hi, I'm Bera AI. My AI brain isn't connected on this server yet, so I can't answer properly — but your message reached me."
      : "Hi, I'm Bera AI. I can only read text for now — send me a text message.";
  }
  const msg = await store.createMessage({
    chatId: chat.id, senderId: beraAi.id, type: 'text', body: reply,
  });
  const [serialized] = await serializeMessages([msg]);
  await broadcastToChat(chat.id, { type: 'message:new', chatId: chat.id, message: serialized });
}

/* ------------------------------------------------------------------ */
/* HTTP plumbing                                                       */
/* ------------------------------------------------------------------ */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const zlib = require('zlib');
function sendJson(res, status, obj) {
  const raw = JSON.stringify(obj);
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    Vary: 'Accept-Encoding',
  };
  // Gzip larger JSON (chat list / history) when the client accepts it.
  const acceptEncoding = String((res.req && res.req.headers['accept-encoding']) || '');
  if (raw.length > 1024 && /\bgzip\b/.test(acceptEncoding)) {
    const gz = zlib.gzipSync(raw, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    return res.end(gz);
  }
  headers['Content-Length'] = Buffer.byteLength(raw);
  res.writeHead(status, headers);
  return res.end(raw);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req, MAX_JSON);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}
async function requireUser(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const user = await userForToken(token);
  if (!user) throw new HttpError(401, 'Unauthorized');
  return user;
}
async function requireMember(chatId, userId) {
  const chat = await store.getChat(chatId);
  if (!chat) throw new HttpError(404, 'Chat not found');
  const member = await store.getMember(chatId, userId);
  if (!member) throw new HttpError(403, 'Not a member of this chat');
  return { chat, member };
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */
async function ensureDm(userId, otherId) {
  let chat = await store.findDm(userId, otherId);
  if (!chat) {
    chat = await store.createChat({ type: 'dm', ownerId: userId });
    await store.addMember(chat.id, userId, 'member');
    await store.addMember(chat.id, otherId, 'member');
  }
  return chat;
}

const STATUS_TTL_MS = 24 * 3600 * 1000;
function publicStatusItem(st, { viewCount = 0, viewedByMe = false, viewerId = null } = {}) {
  const mine = viewerId && st.userId === viewerId;
  return {
    id: st.id,
    userId: st.userId,
    type: st.type,
    text: st.text || null,
    caption: st.type === 'text' ? null : (st.text || null),
    mediaUrl: st.mediaUrl || null,
    bg: st.bg || null,
    createdAt: st.createdAt,
    expiresAt: st.expiresAt,
    viewedByMe: !!viewedByMe,
    viewCount,
    musicTitle: st.musicTitle || null,
    musicArtist: st.musicArtist || null,
    question: st.question || null,
    allowReshare: !!st.allowReshare,
    mentionedMe: !!(viewerId && (st.mentions || []).includes(viewerId)),
    // Audience details are owner-only (WhatsApp Audience summary).
    ...(mine ? {
      audience: st.audience || 'contacts',
      audienceIds: st.audienceIds || [],
      mentions: st.mentions || [],
    } : {}),
  };
}
function statusVisibleTo(st, viewerId, blockedIds) {
  if (st.userId === viewerId) return true;
  if (blockedIds && blockedIds.has(st.userId)) return false;
  if ((st.mentions || []).includes(viewerId)) return true;
  const mode = st.audience || 'contacts';
  if (mode === 'only') return (st.audienceIds || []).includes(viewerId);
  if (mode === 'except') return !(st.audienceIds || []).includes(viewerId);
  return true; // 'contacts': everyone not blocked (no address-book graph server-side)
}
async function cleanUserIds(ids, selfId, max = 1000) {
  const out = [];
  for (const id of [...new Set(Array.isArray(ids) ? ids : [])].slice(0, max)) {
    if (typeof id !== 'string' || id === selfId) continue;
    if (await store.getUserById(id)) out.push(id);
  }
  return out;
}
function statusUser(u, viewerId) {
  const pub = publicUser(u, viewerId);
  return {
    id: pub.id, name: pub.name, username: pub.username,
    avatarUrl: pub.avatarUrl, photoUrl: pub.photoUrl,
  };
}
async function serializeBroadcast(b, viewerId) {
  const members = [];
  for (const id of b.memberIds) {
    const u = await store.getUserById(id);
    if (u) members.push(publicUser(u, viewerId));
  }
  return {
    id: b.id,
    name: b.name,
    ownerId: b.ownerId,
    memberIds: b.memberIds,
    members,
    memberCount: b.memberIds.length,
    createdAt: b.createdAt,
  };
}

/* ---- v1.2.0 serializers ---- */
async function chatTitle(chat, forUserId) {
  if (chat.type === 'dm') {
    const members = await store.getMembers(chat.id);
    const peerMember = members.find((m) => m.userId !== forUserId);
    const peer = peerMember ? await store.getUserById(peerMember.userId) : null;
    return peer ? (peer.name || peer.username) : (chat.name || 'Chat');
  }
  return chat.name || 'Chat';
}
async function serializeCommunity(community, forUserId, { detail = false } = {}) {
  const members = await store.getCommunityMembers(community.id);
  const groups = await store.listCommunityChats(community.id);
  const mine = members.find((m) => m.userId === forUserId) || null;
  const announcement = groups.find((g) => g.announcement) || null;
  const out = {
    id: community.id,
    name: community.name,
    description: community.description || null,
    ownerId: community.ownerId,
    memberCount: members.length,
    groupCount: groups.length,
    joined: !!mine,
    role: mine ? mine.role : null,
    announcementChatId: announcement ? announcement.id : null,
    createdAt: community.createdAt,
  };
  if (detail) {
    out.groups = [];
    for (const g of groups) {
      const gMembers = await store.getMembers(g.id);
      out.groups.push({
        id: g.id, chatId: g.id, type: g.type,
        name: g.name || null, title: g.name || null,
        description: g.description || null,
        announcement: !!g.announcement,
        communityId: g.communityId || null,
        memberCount: gMembers.length,
        joined: gMembers.some((m) => m.userId === forUserId),
        createdAt: g.createdAt,
      });
    }
    out.members = [];
    for (const m of members) {
      const u = await store.getUserById(m.userId);
      if (u) out.members.push({ ...publicUser(u, forUserId), role: m.role, joinedAt: m.joinedAt });
    }
  }
  return out;
}
async function serializeEvent(event, forUserId) {
  const rsvps = await store.listEventRsvps(event.id);
  const counts = { going: 0, maybe: 0, declined: 0 };
  for (const r of rsvps) if (counts[r.status] !== undefined) counts[r.status]++;
  const mine = rsvps.find((r) => r.userId === forUserId) || null;
  const creator = await store.getUserById(event.creatorId);
  return {
    id: event.id,
    title: event.title,
    description: event.description || null,
    startsAt: event.startsAt,
    chatId: event.chatId || null,
    creatorId: event.creatorId,
    creator: creator ? publicUser(creator, forUserId) : null,
    rsvps: rsvps.map((r) => ({ userId: r.userId, status: r.status })),
    rsvpCounts: counts,
    myRsvp: mine ? mine.status : null,
    createdAt: event.createdAt,
  };
}
async function serializeList(list, forUserId) {
  const chats = [];
  for (const chatId of list.chatIds) {
    const chat = await store.getChat(chatId);
    if (!chat) continue;
    const title = await chatTitle(chat, forUserId);
    chats.push({ id: chat.id, type: chat.type, name: title, title });
  }
  return {
    id: list.id, name: list.name, ownerId: list.ownerId,
    chatIds: list.chatIds, chats, createdAt: list.createdAt,
    ...(list.system ? { system: true } : {}),
  };
}
function publicDevice(session, currentSessionId) {
  return {
    id: session.id,
    name: session.name,
    createdAt: session.createdAt,
    lastActive: session.lastActive,
    current: !!currentSessionId && session.id === currentSessionId,
  };
}
/** Unambiguous code alphabet (no 0/O/1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(len) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return out;
}
function normalizePairCode(code) {
  const raw = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */
async function handleRegister(req, res) {
  const body = await readJson(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const phone = normalizePhone(body.phone);
  const name = String(body.name || username).trim();
  if (!/^[a-z0-9_]{3,32}$/.test(username)) throw new HttpError(400, 'Username must be 3-32 chars: letters, numbers, underscore');
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  if (!phone || phone.length < 7) throw new HttpError(400, 'A valid phone number is required');
  if (await store.getUserByUsername(username)) throw new HttpError(409, 'Username already taken');
  if (await store.getUserByPhone(phone)) throw new HttpError(409, 'Phone number already registered');

  const user = await store.createUser({
    username, passwordHash: hashPassword(password), phone, name,
  });

  await ensureSeedChats(user);

  const { token, device } = await issueSessionToken(user, body.deviceName);
  sendJson(res, 201, { token, user: publicUser(user, user.id), device });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  const password = String(body.password || '');
  let user = null;
  if (body.username) user = await store.getUserByUsername(String(body.username).trim().toLowerCase());
  if (!user && (body.phone || body.username)) {
    user = await store.getUserByPhone(normalizePhone(body.phone || body.username));
  }
  if (user && user.isBot) throw new HttpError(403, 'Bots sign in with a bot token, not a password');
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new HttpError(401, 'Invalid username/phone or password');
  }
  await ensureSeedChats(user).catch(() => {});
  const { token, device } = await issueSessionToken(user, body.deviceName);
  sendJson(res, 200, { token, user: publicUser(user, user.id), device });
}

const EXT_BY_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm',
  'audio/amr': 'amr', 'audio/3gpp': '3gp',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/3gpp': '3gp',
};
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  m4a: 'audio/mp4', aac: 'audio/aac', amr: 'audio/amr', mp4: 'video/mp4',
  webm: 'video/webm', mov: 'video/quicktime', '3gp': 'video/3gpp',
};

/** Sniff media type from magic bytes. Android fetch blobs often arrive as
 *  application/octet-stream (or no type at all), so the declared
 *  Content-Type cannot be trusted to exist. Returns {ext, mime} or null. */
function sniffMedia(buf) {
  if (!buf || buf.length < 3) return null;
  const starts = (...bytes) => bytes.every((b, i) => buf[i] === b);
  const ascii = (from, len) => buf.toString('ascii', from, from + len);
  if (starts(0xff, 0xd8, 0xff)) return { ext: 'jpg', mime: 'image/jpeg' };
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { ext: 'png', mime: 'image/png' };
  if (ascii(0, 4) === 'GIF8') return { ext: 'gif', mime: 'image/gif' };
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') {
    return { ext: 'wav', mime: 'audio/wav' };
  }
  if (buf.length >= 12 && ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (/^M4[ABP]/.test(brand)) return { ext: 'm4a', mime: 'audio/mp4' };
    if (brand.startsWith('3gp') || brand.startsWith('3g2')) return { ext: '3gp', mime: 'video/3gpp' };
    if (brand.startsWith('qt')) return { ext: 'mov', mime: 'video/quicktime' };
    return { ext: 'mp4', mime: 'video/mp4' };
  }
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return { ext: 'webm', mime: 'video/webm' };
  if (ascii(0, 3) === 'ID3' || starts(0xff, 0xfb) || starts(0xff, 0xf3) || starts(0xff, 0xf2)) {
    return { ext: 'mp3', mime: 'audio/mpeg' };
  }
  if (ascii(0, 4) === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' };
  if (ascii(0, 5) === '#!AMR') return { ext: 'amr', mime: 'audio/amr' };
  if (starts(0xff, 0xf1) || starts(0xff, 0xf9)) return { ext: 'aac', mime: 'audio/aac' };
  return null;
}

async function handleUpload(req, res, user, url) {
  const declared = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const declaredIsMedia = declared.startsWith('image/') || declared.startsWith('audio/') || declared.startsWith('video/');
  const buf = await readBody(req, MAX_UPLOAD);
  if (!buf.length) throw new HttpError(400, 'Empty upload');

  // 1) Magic bytes win — they fix octet-stream/empty/mislabelled uploads.
  const sniffed = sniffMedia(buf);
  let ext = null;
  let mime = null;
  if (sniffed) {
    ({ ext, mime } = sniffed);
    // WebM/Ogg containers can be audio-only; keep a declared audio type.
    if ((ext === 'webm' || ext === 'ogg') && declared.startsWith('audio/')) mime = declared;
  } else if (declaredIsMedia && EXT_BY_MIME[declared]) {
    // 2) Declared known media type (some formats have no reliable magic).
    ext = EXT_BY_MIME[declared];
    mime = declared;
  } else {
    // 3) Explicit extension hint: ?ext=jpg or X-File-Ext: jpg (known media only).
    const hint = String(
      (url && url.searchParams.get('ext')) || req.headers['x-file-ext'] || ''
    ).trim().toLowerCase().replace(/^\./, '');
    if (MIME_BY_EXT[hint]) {
      ext = hint === 'jpeg' ? 'jpg' : hint;
      mime = MIME_BY_EXT[hint];
    }
  }
  if (!ext) {
    throw new HttpError(415, 'Only image, audio or video uploads are allowed');
  }
  const filename = `${uuid()}.${ext}`;
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), buf);
  sendJson(res, 201, {
    url: `/media/${filename}`, mediaUrl: `/media/${filename}`,
    size: buf.length, contentType: mime, mime, ext,
  });
}

async function serveMedia(req, res, filename) {
  const safe = path.basename(filename);
  const filePath = path.join(UPLOAD_DIR, safe);
  if (!filePath.startsWith(UPLOAD_DIR)) throw new HttpError(400, 'Bad path');
  let stat;
  try { stat = await fs.promises.stat(filePath); }
  catch { throw new HttpError(404, 'Media not found'); }
  const ext = path.extname(safe).slice(1).toLowerCase();
  // Upload filenames are UUIDs and never change: cache forever + ETag.
  const etag = `"${safe}-${stat.size}"`;
  const baseHeaders = {
    'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'Accept-Ranges': 'bytes',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, baseHeaders);
    return res.end();
  }
  // Range support so video/audio can seek and resume instead of
  // re-downloading the whole file.
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? parseInt(range[1], 10) : 0;
    let end = range[2] ? parseInt(range[2], 10) : stat.size - 1;
    if (!range[1]) { start = Math.max(0, stat.size - parseInt(range[2], 10)); end = stat.size - 1; }
    if (start > end || start >= stat.size) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
  return fs.createReadStream(filePath).pipe(res);
}

/* ---- Bot API helpers ---- */
function newBotToken(botId) {
  return `bcb_${botId}.${crypto.randomBytes(24).toString('hex')}`;
}
function publicBot(u, viewerId = null) {
  return { ...publicUser(u, viewerId), isBot: true, ownerId: u.botOwnerId || null,
    webhookUrl: u.botWebhookUrl || null, hasToken: !!u.botTokenHash };
}
function validWebhookUrl(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(String(raw)); } catch { throw new HttpError(400, 'webhookUrl is not a valid URL'); }
  const host = u.hostname.toLowerCase();
  const allowLocal = process.env.BOT_WEBHOOK_ALLOW_LOCAL === '1';
  const isPrivate = host === 'localhost' || host.endsWith('.local') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || host === '0.0.0.0';
  if (isPrivate && !allowLocal) throw new HttpError(400, 'webhookUrl must be a public URL');
  if (u.protocol !== 'https:' && !(allowLocal && u.protocol === 'http:')) {
    throw new HttpError(400, 'webhookUrl must use https');
  }
  return u.toString();
}
/** Fire-and-forget webhook delivery to bot members of a chat. */
async function dispatchBotWebhooks(chat, message, senderId) {
  try {
    const members = await store.getMembers(chat.id);
    for (const m of members) {
      if (m.userId === senderId) continue;
      const bot = await store.getUserById(m.userId);
      if (!bot || !bot.isBot || !bot.botWebhookUrl) continue;
      const sender = await store.getUserById(senderId);
      const payload = JSON.stringify({
        event: 'message', botId: bot.id, chatId: chat.id, chatType: chat.type,
        message, sender: sender ? publicUser(sender, bot.id) : null,
      });
      const headers = { 'Content-Type': 'application/json', 'X-BeraChat-Bot': bot.id };
      if (bot.botWebhookSecret) {
        headers['X-BeraChat-Signature'] = 'sha256=' +
          crypto.createHmac('sha256', bot.botWebhookSecret).update(payload).digest('hex');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      fetch(bot.botWebhookUrl, { method: 'POST', headers, body: payload, signal: controller.signal })
        .catch(() => {}).finally(() => clearTimeout(timer));
    }
  } catch { /* webhooks never break message delivery */ }
}

async function createAndBroadcastMessage(chat, sender, { type, body, mediaUrl, replyToId, clientMsgId, forwarded }) {
  // Idempotent send: offline outbox retries reuse clientMsgId as the
  // message id, so a retry after a lost response never duplicates.
  if (clientMsgId && /^[A-Za-z0-9-]{8,80}$/.test(String(clientMsgId))) {
    const existing = await store.getMessage(String(clientMsgId));
    if (existing && existing.chatId === chat.id && existing.senderId === sender.id) {
      const [serialized] = await serializeMessages([existing], sender.id);
      return serialized;
    }
  }
  const msg = await store.createMessage({
    id: clientMsgId && /^[A-Za-z0-9-]{8,80}$/.test(String(clientMsgId)) ? String(clientMsgId) : undefined,
    chatId: chat.id, senderId: sender.id, type, body, mediaUrl, replyToId, forwarded: !!forwarded,
  });
  await store.setMemberState(chat.id, sender.id, { lastReadAt: msg.createdAt });
  const [serialized] = await serializeMessages([msg]);
  const deliveredTo = await broadcastToChat(chat.id, {
    type: 'message:new', chatId: chat.id, message: serialized,
  });
  dispatchBotWebhooks(chat, serialized, sender.id).catch(() => {});
  const [forSender] = await serializeMessages([msg], sender.id);
  // Delivered tick for the sender when another member is online.
  const othersDelivered = deliveredTo.filter((id) => id !== sender.id);
  if (othersDelivered.length) {
    sendToUser(sender.id, {
      type: 'message:delivered', chatId: chat.id, messageId: msg.id, deliveredTo: othersDelivered,
    });
  }
  return forSender;
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;
  const seg = pathname.split('/').filter(Boolean); // e.g. ['api','chats',':id','messages']

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-File-Ext',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }

  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { ok: true, service: 'berachat', store: store.kind, time: nowIso() });
  }
  if (method === 'GET' && seg[0] === 'media' && seg[1]) {
    return serveMedia(req, res, decodeURIComponent(seg.slice(1).join('/')));
  }

  if (method === 'POST' && pathname === '/api/register') return handleRegister(req, res);
  if (method === 'POST' && pathname === '/api/login') return handleLogin(req, res);

  /* Linked-device pairing: exchange a pair code for a session (no auth).
     The code is single-use and expires after 5 minutes. */
  if (method === 'POST' && (pathname === '/api/auth/link' || pathname === '/api/devices/link')) {
    const body = await readJson(req);
    const code = normalizePairCode(body.code);
    if (!code) throw new HttpError(400, 'code is required');
    const pair = await store.claimPairCode(code);
    if (!pair) throw new HttpError(401, 'Invalid or expired pairing code');
    const owner = await store.getUserById(pair.userId);
    if (!owner) throw new HttpError(401, 'Invalid or expired pairing code');
    const { token, device } = await issueSessionToken(owner, body.deviceName);
    return sendJson(res, 200, { token, user: publicUser(owner, owner.id), device });
  }

  // Everything below needs auth.
  const user = await requireUser(req);

  /* ---- Bot API: manage my bots (human users only) ---- */
  if (method === 'POST' && pathname === '/api/bots') {
    if (user.isBot) throw new HttpError(403, 'Bots cannot create bots');
    const body = await readJson(req);
    const username = String(body.username || '').trim().toLowerCase();
    const name = String(body.name || username).trim().slice(0, 80);
    if (!/^[a-z0-9_]{3,32}$/.test(username)) throw new HttpError(400, 'Bot username must be 3-32 chars: letters, numbers, underscore');
    if (!username.endsWith('bot')) throw new HttpError(400, 'Bot username must end with "bot" (e.g. beraai_bot)');
    if (await store.getUserByUsername(username)) throw new HttpError(409, 'Username already taken');
    const webhookUrl = body.webhookUrl ? validWebhookUrl(body.webhookUrl) : null;
    const botId = uuid();
    const token = newBotToken(botId);
    const webhookSecret = crypto.randomBytes(24).toString('hex');
    const bot = await store.createUser({
      id: botId, username, name,
      passwordHash: hashPassword(crypto.randomBytes(32).toString('hex')),
      phone: null, about: String(body.about || '').slice(0, 500),
      isBot: true, botOwnerId: user.id, botTokenHash: hashBotToken(token),
      botWebhookUrl: webhookUrl, botWebhookSecret: webhookSecret,
    });
    // Token + webhook secret are shown exactly once, here.
    return sendJson(res, 201, { bot: publicBot(bot, user.id), token, webhookSecret });
  }
  if (method === 'GET' && pathname === '/api/bots') {
    if (user.isBot) throw new HttpError(403, 'Bots cannot list bots');
    const bots = await store.listBots(user.id);
    return sendJson(res, 200, { bots: bots.map((b) => publicBot(b, user.id)) });
  }
  if (seg[0] === 'api' && seg[1] === 'bots' && seg[2]) {
    if (user.isBot) throw new HttpError(403, 'Bots cannot manage bots');
    const bot = await store.getUserById(seg[2]);
    if (!bot || !bot.isBot || bot.botOwnerId !== user.id) throw new HttpError(404, 'Bot not found');
    if (method === 'PATCH' && !seg[3]) {
      const body = await readJson(req);
      const fields = {};
      if (body.name !== undefined) fields.name = String(body.name).trim().slice(0, 80) || bot.name;
      if (body.about !== undefined) fields.about = String(body.about).slice(0, 500);
      if (body.photoUrl !== undefined) fields.photoUrl = body.photoUrl ? String(body.photoUrl) : null;
      if (body.webhookUrl !== undefined) fields.botWebhookUrl = body.webhookUrl ? validWebhookUrl(body.webhookUrl) : null;
      const updated = await store.updateUser(bot.id, fields);
      return sendJson(res, 200, { bot: publicBot(updated, user.id) });
    }
    if (method === 'POST' && seg[3] === 'rotate-token') {
      const token = newBotToken(bot.id);
      const webhookSecret = crypto.randomBytes(24).toString('hex');
      await store.updateUser(bot.id, { botTokenHash: hashBotToken(token), botWebhookSecret: webhookSecret });
      return sendJson(res, 200, { bot: publicBot(await store.getUserById(bot.id), user.id), token, webhookSecret });
    }
    if (method === 'DELETE' && !seg[3]) {
      await store.updateUser(bot.id, { botTokenHash: null, botWebhookUrl: null });
      return sendJson(res, 200, { ok: true, botId: bot.id, revoked: true });
    }
  }

  /* ---- Bot API: bot-token endpoints ---- */
  if (seg[0] === 'api' && seg[1] === 'bot') {
    if (!user.isBot) throw new HttpError(403, 'Bot token required (Authorization: Bearer bcb_...)');
    if (method === 'GET' && pathname === '/api/bot/me') {
      return sendJson(res, 200, { bot: publicBot(user, user.id) });
    }
    if (method === 'POST' && pathname === '/api/bot/send') {
      const body = await readJson(req);
      let chat = null;
      if (body.chatId) {
        ({ chat } = await requireMember(body.chatId, user.id));
      } else {
        let other = null;
        if (body.userId) other = await store.getUserById(body.userId);
        else if (body.username) other = await store.getUserByUsername(String(body.username).trim().toLowerCase().replace(/^@/, ''));
        else if (body.phone) other = await store.getUserByPhone(normalizePhone(body.phone));
        if (!other) throw new HttpError(404, 'Recipient not found (give chatId, userId, username or phone)');
        if (other.id === user.id) throw new HttpError(400, 'Cannot message yourself');
        if (await store.isBlockedEither(user.id, other.id)) throw new HttpError(403, 'Blocked');
        chat = await ensureDm(user.id, other.id);
      }
      const type = ['text', 'image', 'audio', 'video'].includes(body.type) ? body.type : 'text';
      const text = body.text != null ? String(body.text) : (body.body != null ? String(body.body) : null);
      const mediaUrl = body.mediaUrl ? String(body.mediaUrl) : null;
      if (type === 'text' && !text) throw new HttpError(400, 'text is required');
      if (type !== 'text' && !mediaUrl) throw new HttpError(400, 'mediaUrl is required for media messages');
      let replyToId = null;
      if (body.replyToId) {
        const original = await store.getMessage(body.replyToId);
        if (original && original.chatId === chat.id) replyToId = original.id;
      }
      const message = await createAndBroadcastMessage(chat, user, { type, body: text, mediaUrl, replyToId, forwarded: !!body.forwarded });
      return sendJson(res, 201, { message, chatId: chat.id });
    }
    if (method === 'GET' && pathname === '/api/bot/updates') {
      // Polling fallback when WebSocket is unavailable (e.g. proxy drops).
      const since = url.searchParams.get('since') || null;
      const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 500));
      const messages = await store.listRecentMessagesForUser(user.id, since, limit);
      const serialized = await serializeMessages(messages);
      return sendJson(res, 200, {
        messages: serialized,
        serverTime: nowIso(),
        nextSince: serialized.length ? serialized[serialized.length - 1].createdAt : since,
      });
    }
    if (method === 'GET' && pathname === '/api/bot/chats') {
      const memberships = await store.getMemberships(user.id);
      const chats = [];
      for (const m of memberships) {
        const chat = await store.getChat(m.chatId);
        if (chat) chats.push(await serializeChat(chat, user.id, { light: true }));
      }
      return sendJson(res, 200, { chats });
    }
    if (method === 'POST' && pathname === '/api/bot/groups') {
      const body = await readJson(req);
      const name = String(body.name || body.subject || '').trim();
      if (!name) throw new HttpError(400, 'Group name is required');
      const chat = await store.createChat({ type: 'group', name, description: body.description || null, ownerId: user.id });
      await store.addMember(chat.id, user.id, 'owner');
      for (const id of Array.isArray(body.memberIds) ? [...new Set(body.memberIds)] : []) {
        if (id !== user.id && await store.getUserById(id)) await store.addMember(chat.id, id, 'member');
      }
      return sendJson(res, 201, { chat: await serializeChat(chat, user.id) });
    }
    if (seg[2] === 'groups' && seg[3]) {
      const chatId = seg[3];
      const { chat, member } = await requireMember(chatId, user.id);
      if (method === 'GET' && !seg[4]) {
        return sendJson(res, 200, { chat: await serializeChat(chat, user.id) });
      }
      if (method === 'PATCH' && !seg[4]) {
        if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Group admin only');
        const body = await readJson(req);
        const fields = {};
        if (body.name !== undefined || body.subject !== undefined) fields.name = String(body.name || body.subject).trim().slice(0, 100);
        if (body.description !== undefined) fields.description = body.description ? String(body.description).slice(0, 500) : null;
        const updated = await store.updateChat(chatId, fields);
        await broadcastToChat(chatId, { type: 'group:update', chatId, chat: await serializeChat(updated, user.id) });
        return sendJson(res, 200, { chat: await serializeChat(updated, user.id) });
      }
      if (method === 'POST' && seg[4] === 'participants') {
        if (!['owner', 'admin'].includes(member.role)) throw new HttpError(403, 'Group admin only');
        const body = await readJson(req);
        const action = String(body.action || 'add');
        const ids = Array.isArray(body.userIds) ? [...new Set(body.userIds)] : [];
        const results = [];
        for (const id of ids) {
          if (!(await store.getUserById(id))) { results.push({ userId: id, status: 'not_found' }); continue; }
          if (action === 'add') { await store.addMember(chatId, id, 'member'); results.push({ userId: id, status: 'added' }); }
          else if (action === 'remove') { await store.removeMember(chatId, id); results.push({ userId: id, status: 'removed' }); }
          else if (action === 'promote') { await store.setMemberRole(chatId, id, 'admin'); results.push({ userId: id, status: 'promoted' }); }
          else if (action === 'demote') { await store.setMemberRole(chatId, id, 'member'); results.push({ userId: id, status: 'demoted' }); }
          else throw new HttpError(400, 'action must be add, remove, promote or demote');
        }
        await broadcastToChat(chatId, { type: 'group:participants', chatId, action, userIds: ids });
        return sendJson(res, 200, { ok: true, results, chat: await serializeChat(chat, user.id) });
      }
      if (method === 'POST' && seg[4] === 'leave') {
        await store.removeMember(chatId, user.id);
        return sendJson(res, 200, { ok: true, chatId });
      }
    }
    if (method === 'POST' && pathname === '/api/bot/typing') {
      const body = await readJson(req);
      if (!body.chatId) throw new HttpError(400, 'chatId is required');
      await requireMember(body.chatId, user.id);
      await broadcastToChat(body.chatId, { type: 'typing', chatId: body.chatId, userId: user.id, typing: body.typing !== false }, user.id);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && pathname === '/api/bot/read') {
      const body = await readJson(req);
      if (!body.chatId) throw new HttpError(400, 'chatId is required');
      await requireMember(body.chatId, user.id);
      const readAt = nowIso();
      await store.setMemberState(body.chatId, user.id, { lastReadAt: readAt });
      await broadcastToChat(body.chatId, { type: 'message:read', chatId: body.chatId, userId: user.id, readAt }, user.id);
      return sendJson(res, 200, { ok: true, readAt });
    }
    throw new HttpError(404, 'Unknown bot endpoint');
  }

  if (method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, { user: publicUser(user, user.id) });
  }
  if (method === 'PATCH' && pathname === '/api/me') {
    const body = await readJson(req);
    const fields = {};
    if (body.name !== undefined) fields.name = String(body.name).trim() || user.name;
    if (body.about !== undefined) fields.about = String(body.about);
    if (body.photoUrl !== undefined) fields.photoUrl = body.photoUrl ? String(body.photoUrl) : null;
    if (body.avatarUrl !== undefined) fields.photoUrl = body.avatarUrl ? String(body.avatarUrl) : null;
    if (body.photo_url !== undefined) fields.photoUrl = body.photo_url ? String(body.photo_url) : null;
    if (body.privacy !== undefined) {
      fields.privacy = normalizePrivacy(body.privacy, normalizePrivacy(user.privacy || {}));
    }
    if (body.links !== undefined) fields.links = normalizeLinks(body.links);
    if (body.statusText !== undefined) fields.statusText = String(body.statusText).trim().slice(0, 140);
    const updated = await store.updateUser(user.id, fields);
    return sendJson(res, 200, { user: publicUser(updated, user.id) });
  }

  if (method === 'POST' && pathname === '/api/contacts/discover') {
    const body = await readJson(req);
    const phones = Array.isArray(body.phones) ? body.phones.map(normalizePhone).filter(Boolean) : [];
    const found = await store.findUsersByPhones([...new Set(phones)]);
    return sendJson(res, 200, { users: found.filter((u) => u.id !== user.id).map((u) => publicUser(u, user.id)) });
  }

  if (method === 'GET' && pathname === '/api/contacts/settings') {
    const settings = await store.getContactSettings(user.id);
    const blockedIds = await store.listBlocked(user.id);
    const blocked = [];
    for (const id of blockedIds) { const u = await store.getUserById(id); if (u) blocked.push(publicUser(u, user.id)); }
    return sendJson(res, 200, { settings, blocked });
  }
  if (method === 'PUT' && pathname === '/api/contacts/settings') {
    const body = await readJson(req);
    const settings = await store.setContactSettings(user.id, { saveContacts: !!body.saveContacts });
    return sendJson(res, 200, { settings });
  }
  if (method === 'POST' && pathname === '/api/contacts/sync') {
    const body = await readJson(req);
    const entries = (Array.isArray(body.contacts) ? body.contacts : [])
      .map((c) => ({ name: String(c.name || '').slice(0, 80), phone: normalizePhone(c.phone) }))
      .filter((c) => c.phone && c.phone.length >= 7)
      .slice(0, 2000);
    const settings = await store.getContactSettings(user.id);
    let sync = { total: 0, added: 0 };
    if (settings.saveContacts) {
      // Store only a hash of each number, never the number itself.
      sync = await store.syncContacts(user.id, entries.map((c) => ({
        name: c.name,
        hash: crypto.createHash('sha256').update(c.phone).digest('hex'),
      })));
    }
    const found = await store.findUsersByPhones([...new Set(entries.map((c) => c.phone))]);
    return sendJson(res, 200, {
      users: found.filter((u) => u.id !== user.id).map((u) => publicUser(u, user.id)),
      synced: sync.total, newlySynced: sync.added, saveContacts: settings.saveContacts,
    });
  }

  if (method === 'GET' && pathname === '/api/users/search') {
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 200, { users: [] });
    const found = await store.searchUsers(q, user.id);
    return sendJson(res, 200, { users: found.map((u) => publicUser(u, user.id)) });
  }

  if (method === 'POST' && pathname === '/api/upload') return handleUpload(req, res, user, url);

  /* ---- chat creation ---- */
  if (method === 'POST' && pathname === '/api/chats') {
    const body = await readJson(req);
    const otherId = body.userId || body.peerId;
    if (!otherId) throw new HttpError(400, 'userId is required');
    if (otherId === user.id) {
      const saved = (await store.findSavedChat(user.id)) ||
        await store.createChat({ type: 'saved', name: 'Saved Messages', ownerId: user.id });
      await store.addMember(saved.id, user.id, 'owner');
      return sendJson(res, 200, { chat: await serializeChat(saved, user.id) });
    }
    const other = await store.getUserById(otherId);
    if (!other) throw new HttpError(404, 'User not found');
    if (await store.isBlockedEither(user.id, otherId)) throw new HttpError(403, 'Blocked');
    let chat = await store.findDm(user.id, otherId);
    let status = 200;
    if (!chat) {
      chat = await store.createChat({ type: 'dm', ownerId: user.id });
      await store.addMember(chat.id, user.id, 'member');
      await store.addMember(chat.id, otherId, 'member');
      status = 201;
    }
    return sendJson(res, status, { chat: await serializeChat(chat, user.id) });
  }

  if (method === 'POST' && pathname === '/api/groups') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Group name is required');
    const memberIds = Array.isArray(body.memberIds) ? [...new Set(body.memberIds)] : [];
    const chat = await store.createChat({ type: 'group', name, description: body.description || null, ownerId: user.id });
    await store.addMember(chat.id, user.id, 'owner');
    for (const id of memberIds) {
      if (id === user.id) continue;
      if (await store.getUserById(id)) await store.addMember(chat.id, id, 'member');
    }
    return sendJson(res, 201, { chat: await serializeChat(chat, user.id) });
  }

  if (method === 'POST' && pathname === '/api/channels') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Channel name is required');
    const chat = await store.createChat({
      type: 'channel', name, description: body.description ? String(body.description) : null, ownerId: user.id,
    });
    await store.addMember(chat.id, user.id, 'owner');
    return sendJson(res, 201, { chat: await serializeChat(chat, user.id) });
  }

  if (method === 'POST' && pathname === '/api/bera-ai/open') {
    const dm = await ensureSeedChats(user);
    if (!dm) throw new HttpError(400, 'Bera AI is not available for this account');
    return sendJson(res, 200, { chat: await serializeChat(dm, user.id) });
  }


async function chatListLight(user) {
  await ensureSeedChats(user).catch(() => {});
  const memberships = await store.getMemberships(user.id);
  const chatIds = memberships.map((m) => m.chatId);
  const [chatsById, allMembers, lastByChat, unreadByChat] = await Promise.all([
    store.getChatsByIds(chatIds),
    store.getMembersForChats(chatIds),
    store.lastMessagesForChats(chatIds, user.id),
    store.unreadCountsForChats(user.id, memberships),
  ]);
  const usersById = await store.getUsersByIds([...new Set(allMembers.map((m) => m.userId))]);
  const membersByChat = new Map();
  for (const m of allMembers) {
    if (!membersByChat.has(m.chatId)) membersByChat.set(m.chatId, []);
    membersByChat.get(m.chatId).push(m);
  }
  const chats = [];
  for (const mine of memberships) {
    const chat = chatsById.get(mine.chatId);
    if (!chat) continue;
    const memberUsers = (membersByChat.get(chat.id) || []).map((m) => {
      const pub = publicUser(usersById.get(m.userId), user.id);
      return pub ? { id: pub.id, username: pub.username, name: pub.name, photoUrl: pub.photoUrl,
        avatarUrl: pub.avatarUrl, online: pub.online, isSystem: pub.isSystem, role: m.role, joinedAt: m.joinedAt } : null;
    }).filter(Boolean);
    const peer = chat.type === 'dm' ? memberUsers.find((u) => u.id !== user.id) || null : null;
    const last = lastByChat.get(chat.id) || null;
    chats.push({
      id: chat.id, type: chat.type,
      name: chat.type === 'dm' ? (peer ? peer.name : chat.name) : chat.name,
      description: chat.description || null, ownerId: chat.ownerId || null,
      peer, members: memberUsers, memberCount: memberUsers.length,
      archived: !!mine.archived, muted: !!mine.muted, pinned: !!mine.pinned,
      favourite: !!mine.favourite, communityId: chat.communityId || null,
      announcement: !!chat.announcement, pinnedMessageId: null,
      lastReadAt: mine.lastReadAt || null,
      unreadCount: unreadByChat.get(chat.id) || 0,
      lastMessage: last ? publicMessage(last) : null,
      createdAt: chat.createdAt,
    });
  }
  chats.sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const at = a.lastMessage ? a.lastMessage.createdAt : a.createdAt;
    const bt = b.lastMessage ? b.lastMessage.createdAt : b.createdAt;
    return at < bt ? 1 : at > bt ? -1 : 0;
  });
  return chats;
}

  if (method === 'GET' && pathname === '/api/bootstrap') {
    const [chats, rawLists] = await Promise.all([chatListLight(user), store.listLists(user.id).catch(() => [])]);
    const lists = await Promise.all(rawLists.map((l) => serializeList(l, user.id)));
    return sendJson(res, 200, { me: publicUser(user, user.id), chats, lists });
  }

  if (method === 'GET' && pathname === '/api/chats') {
    return sendJson(res, 200, { chats: await chatListLight(user) });
  }

  /* ---- read all chats ---- */
  if (method === 'POST' && pathname === '/api/chats/read-all') {
    const readAt = nowIso();
    const memberships = await store.getMemberships(user.id);
    const count = await store.markAllRead(user.id, readAt);
    for (const m of memberships) {
      await broadcastToChat(m.chatId, { type: 'message:read', chatId: m.chatId, userId: user.id, readAt }, user.id);
    }
    return sendJson(res, 200, { ok: true, readAt, count });
  }

  /* ---- communities (group of groups) ---- */
  if (method === 'POST' && pathname === '/api/communities') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Community name is required');
    const community = await store.createCommunity({
      name: name.slice(0, 100),
      description: body.description ? String(body.description).slice(0, 500) : null,
      ownerId: user.id,
    });
    await store.addCommunityMember(community.id, user.id, 'admin');
    // Announcement group, auto-created inside the community.
    const announcement = await store.createChat({
      type: 'group', name: `${community.name} Announcements`,
      description: 'Community announcements', ownerId: user.id,
      communityId: community.id, announcement: true,
    });
    await store.addMember(announcement.id, user.id, 'owner');
    return sendJson(res, 201, { community: await serializeCommunity(community, user.id, { detail: true }) });
  }

  if (method === 'GET' && pathname === '/api/communities') {
    const all = await store.listCommunities();
    const communities = [];
    for (const c of all) communities.push(await serializeCommunity(c, user.id));
    // Mine first, then the rest (discoverable).
    communities.sort((a, b) => (a.joined === b.joined ? 0 : a.joined ? -1 : 1));
    return sendJson(res, 200, { communities });
  }

  if (seg[0] === 'api' && seg[1] === 'communities' && seg[2]) {
    const community = await store.getCommunity(seg[2]);
    if (!community) throw new HttpError(404, 'Community not found');

    if (method === 'GET' && !seg[3]) {
      return sendJson(res, 200, { community: await serializeCommunity(community, user.id, { detail: true }) });
    }

    if (method === 'POST' && seg[3] === 'join') {
      const existing = await store.getCommunityMember(community.id, user.id);
      if (!existing) await store.addCommunityMember(community.id, user.id, 'member');
      // Joining a community also joins its announcement group.
      const groups = await store.listCommunityChats(community.id);
      const announcement = groups.find((g) => g.announcement);
      if (announcement) await store.addMember(announcement.id, user.id, 'member');
      return sendJson(res, 200, { community: await serializeCommunity(community, user.id, { detail: true }) });
    }

    if (method === 'POST' && seg[3] === 'groups') {
      const body = await readJson(req);
      const membership = await store.getCommunityMember(community.id, user.id);
      if (!membership) throw new HttpError(403, 'Join the community first');

      if (body.groupId || body.chatId) {
        // Attach an existing group I admin/own.
        const chat = await store.getChat(body.groupId || body.chatId);
        if (!chat) throw new HttpError(404, 'Group not found');
        if (chat.type !== 'group') throw new HttpError(400, 'Only groups can be added to a community');
        const member = await store.getMember(chat.id, user.id);
        if (!member || !['owner', 'admin'].includes(member.role)) {
          throw new HttpError(403, 'Only a group admin can add it to a community');
        }
        const updated = await store.setChatCommunity(chat.id, community.id, false);
        return sendJson(res, 200, {
          chat: await serializeChat(updated, user.id),
          community: await serializeCommunity(community, user.id, { detail: true }),
        });
      }

      const name = String(body.name || '').trim();
      if (!name) throw new HttpError(400, 'Group name is required');
      const chat = await store.createChat({
        type: 'group', name: name.slice(0, 100),
        description: body.description ? String(body.description).slice(0, 500) : null,
        ownerId: user.id, communityId: community.id, announcement: false,
      });
      await store.addMember(chat.id, user.id, 'owner');
      // All current community members join the new group; extra memberIds too.
      const communityMembers = await store.getCommunityMembers(community.id);
      for (const m of communityMembers) {
        if (m.userId !== user.id) await store.addMember(chat.id, m.userId, 'member');
      }
      if (Array.isArray(body.memberIds)) {
        for (const id of [...new Set(body.memberIds)]) {
          if (id !== user.id && await store.getUserById(id)) await store.addMember(chat.id, id, 'member');
        }
      }
      return sendJson(res, 201, {
        chat: await serializeChat(chat, user.id),
        community: await serializeCommunity(community, user.id, { detail: true }),
      });
    }
  }

  /* ---- linked devices ---- */
  if (method === 'GET' && pathname === '/api/devices') {
    const sessions = await store.listSessions(user.id);
    return sendJson(res, 200, { devices: sessions.map((s) => publicDevice(s, user.sessionId)) });
  }

  if (method === 'POST' && pathname === '/api/devices/pair-code') {
    let pair = null;
    for (let attempt = 0; attempt < 10 && !pair; attempt++) {
      const code = `${randomCode(4)}-${randomCode(4)}`;
      const existing = await store.getPairCode(code);
      if (existing && !existing.usedAt && existing.expiresAt > nowIso()) continue;
      pair = await store.createPairCode({
        code, userId: user.id,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      });
    }
    if (!pair) throw new HttpError(500, 'Could not generate a pairing code');
    return sendJson(res, 201, { code: pair.code, expiresAt: pair.expiresAt });
  }

  if (method === 'PATCH' && seg[0] === 'api' && seg[1] === 'devices' && seg[2]) {
    const body = await readJson(req);
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'Device name is required');
    const renamed = await store.renameSession(seg[2], user.id, name);
    if (!renamed) throw new HttpError(404, 'Device not found');
    return sendJson(res, 200, { device: publicDevice(renamed, user.sessionId) });
  }

  if (method === 'DELETE' && seg[0] === 'api' && seg[1] === 'devices' && seg[2]) {
    const revoked = await store.revokeSession(seg[2], user.id);
    if (!revoked) throw new HttpError(404, 'Device not found');
    return sendJson(res, 200, {
      ok: true, deviceId: revoked.id,
      current: !!user.sessionId && revoked.id === user.sessionId,
    });
  }

  /* ---- events ---- */
  if (method === 'POST' && pathname === '/api/events') {
    const body = await readJson(req);
    const title = String(body.title || '').trim();
    if (!title) throw new HttpError(400, 'Event title is required');
    const startsAtDate = body.startsAt ? new Date(body.startsAt) : null;
    if (!startsAtDate || Number.isNaN(startsAtDate.getTime())) {
      throw new HttpError(400, 'A valid startsAt date is required');
    }
    let chatId = null;
    if (body.chatId) {
      await requireMember(body.chatId, user.id);
      chatId = body.chatId;
    }
    const event = await store.createEvent({
      creatorId: user.id, title: title.slice(0, 150),
      description: body.description ? String(body.description).slice(0, 1000) : null,
      startsAt: startsAtDate.toISOString(), chatId,
    });
    return sendJson(res, 201, { event: await serializeEvent(event, user.id) });
  }

  if (method === 'GET' && pathname === '/api/events') {
    const visible = await store.listVisibleEvents(user.id);
    const events = [];
    for (const e of visible) events.push(await serializeEvent(e, user.id));
    return sendJson(res, 200, { events });
  }

  if (method === 'POST' && seg[0] === 'api' && seg[1] === 'events' && seg[2] && seg[3] === 'rsvp') {
    const event = await store.getEvent(seg[2]);
    if (!event) throw new HttpError(404, 'Event not found');
    const visible = event.creatorId === user.id
      || (event.chatId && await store.getMember(event.chatId, user.id));
    if (!visible) throw new HttpError(403, 'You are not invited to this event');
    const body = await readJson(req);
    const status = String(body.status || '').trim().toLowerCase();
    if (!['going', 'maybe', 'declined'].includes(status)) {
      throw new HttpError(400, "status must be 'going', 'maybe' or 'declined'");
    }
    await store.setEventRsvp(event.id, user.id, status);
    return sendJson(res, 200, { event: await serializeEvent(event, user.id) });
  }

  /* ---- calls: links + log ---- */
  if (method === 'POST' && pathname === '/api/calls/link') {
    const body = await readJson(req).catch(() => ({}));
    const type = body.type === 'video' ? 'video' : 'audio';
    let link = null;
    for (let attempt = 0; attempt < 10 && !link; attempt++) {
      const code = randomCode(10).toLowerCase();
      if (await store.getCallLink(code)) continue;
      link = await store.createCallLink({ code, creatorId: user.id, type });
    }
    if (!link) throw new HttpError(500, 'Could not create a call link');
    return sendJson(res, 201, {
      code: link.code, type: link.type,
      url: `berachat://call/${link.code}`,
      createdAt: link.createdAt,
    });
  }

  if (method === 'POST' && pathname === '/api/calls/log') {
    const body = await readJson(req);
    const type = body.type === 'video' ? 'video' : 'audio';
    const direction = ['incoming', 'outgoing'].includes(body.direction) ? body.direction : 'outgoing';
    const status = ['completed', 'missed', 'declined', 'busy', 'failed'].includes(body.status)
      ? body.status : 'completed';
    const durationSec = Math.max(0, Math.floor(Number(body.durationSec) || 0));
    const log = await store.createCallLog({
      userId: user.id,
      peerId: body.peerId ? String(body.peerId) : null,
      type, direction, status, durationSec,
    });
    const peer = log.peerId ? await store.getUserById(log.peerId) : null;
    return sendJson(res, 201, {
      call: { ...log, peer: peer ? publicUser(peer, user.id) : null },
    });
  }

  if (method === 'GET' && pathname === '/api/calls') {
    const logs = await store.listCallLogs(user.id);
    const calls = [];
    for (const log of logs) {
      const peer = log.peerId ? await store.getUserById(log.peerId) : null;
      calls.push({ ...log, peer: peer ? publicUser(peer, user.id) : null });
    }
    return sendJson(res, 200, { calls });
  }

  /* ---- chat lists (Favourites is the built-in favourite flag) ---- */
  if (method === 'POST' && pathname === '/api/lists') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'List name is required');
    const rawIds = Array.isArray(body.chatIds) ? [...new Set(body.chatIds)] : [];
    const chatIds = [];
    for (const chatId of rawIds) {
      if (await store.getMember(chatId, user.id)) chatIds.push(chatId);
    }
    const list = await store.createList({ ownerId: user.id, name: name.slice(0, 60), chatIds });
    return sendJson(res, 201, { list: await serializeList(list, user.id) });
  }

  if (method === 'GET' && pathname === '/api/lists') {
    const memberships = await store.getMemberships(user.id);
    const favouriteIds = memberships.filter((m) => m.favourite).map((m) => m.chatId);
    const lists = [await serializeList({
      id: 'favourites', name: 'Favourites', ownerId: user.id,
      chatIds: favouriteIds, createdAt: null, system: true,
    }, user.id)];
    for (const list of await store.listLists(user.id)) {
      lists.push(await serializeList(list, user.id));
    }
    return sendJson(res, 200, { lists });
  }

  if (method === 'DELETE' && seg[0] === 'api' && seg[1] === 'lists' && seg[2]) {
    if (seg[2] === 'favourites') throw new HttpError(400, 'The Favourites list cannot be deleted');
    const list = await store.getList(seg[2]);
    if (!list || list.ownerId !== user.id) throw new HttpError(404, 'List not found');
    await store.deleteList(list.id);
    return sendJson(res, 200, { ok: true, listId: list.id });
  }

  /* ---- block ---- */
  if (method === 'POST' && seg[0] === 'api' && seg[1] === 'users' && seg[2] && seg[3] === 'block') {
    const targetId = seg[2];
    if (targetId === user.id) throw new HttpError(400, 'You cannot block yourself');
    const target = await store.getUserById(targetId);
    if (!target) throw new HttpError(404, 'User not found');
    const body = await readJson(req);
    const blocked = body.blocked !== undefined ? !!body.blocked : true;
    await store.setBlock(user.id, targetId, blocked);
    return sendJson(res, 200, { blocked, userId: targetId });
  }

  /* ---- status (24h) ---- */
  if (method === 'GET' && pathname === '/api/status/privacy') {
    const aud = normalizePrivacy(user.privacy || {}).statusAudience
      || { mode: 'contacts', ids: [] };
    return sendJson(res, 200, { audience: aud });
  }
  if ((method === 'PUT' || method === 'POST') && pathname === '/api/status/privacy') {
    const body = await readJson(req);
    const mode = ['contacts', 'except', 'only'].includes(body.mode) ? body.mode : 'contacts';
    const ids = mode === 'contacts' ? [] : await cleanUserIds(body.ids, user.id);
    const privacy = normalizePrivacy(
      { statusAudience: { mode, ids } }, normalizePrivacy(user.privacy || {})
    );
    await store.updateUser(user.id, { privacy });
    return sendJson(res, 200, { audience: privacy.statusAudience });
  }
  if (method === 'POST' && pathname === '/api/status/mute') {
    const body = await readJson(req);
    const targetId = String(body.userId || '');
    if (!targetId || targetId === user.id || !(await store.getUserById(targetId))) {
      throw new HttpError(400, 'A valid userId is required');
    }
    const muted = await store.setStatusMute(user.id, targetId, body.muted !== false);
    return sendJson(res, 200, { ok: true, userId: targetId, muted });
  }

  if (method === 'POST' && pathname === '/api/status') {
    const body = await readJson(req);
    const type = ['text', 'image', 'video', 'voice'].includes(body.type) ? body.type : null;
    if (!type) throw new HttpError(400, "type must be 'text', 'image', 'video' or 'voice'");
    const text = (body.text != null ? String(body.text)
      : body.caption != null ? String(body.caption)
      : body.body != null ? String(body.body) : '').trim() || null;
    const mediaUrl = body.mediaUrl ? String(body.mediaUrl) : null;
    const bg = (body.bg || body.bgColor || body.backgroundColor)
      ? String(body.bg || body.bgColor || body.backgroundColor).slice(0, 64) : null;
    if (type === 'text' && !text) throw new HttpError(400, 'text is required for a text status');
    if (type !== 'text' && !mediaUrl) throw new HttpError(400, 'mediaUrl is required for an image/video/voice status');
    if (text && text.length > 1000) throw new HttpError(400, 'Status text is too long (max 1000 chars)');
    // Audience: per-post, else the saved Status privacy default.
    const saved = normalizePrivacy(user.privacy || {}).statusAudience;
    const audience = ['contacts', 'except', 'only'].includes(body.audience)
      ? body.audience : (saved ? saved.mode : 'contacts');
    const audienceIds = audience === 'contacts' ? []
      : await cleanUserIds(body.audienceIds != null ? body.audienceIds : (saved ? saved.ids : []), user.id);
    const mentions = (type === 'image' || type === 'video')
      ? await cleanUserIds(body.mentions, user.id, 5) : [];
    const ttlMs = body.ttlMs != null
      ? Math.max(0, Math.min(Number(body.ttlMs) || 0, STATUS_TTL_MS))
      : STATUS_TTL_MS;
    const status = await store.createStatus({
      userId: user.id, type, text, mediaUrl, bg,
      audience, audienceIds, mentions,
      musicTitle: body.musicTitle ? String(body.musicTitle).slice(0, 120) : null,
      musicArtist: body.musicArtist ? String(body.musicArtist).slice(0, 120) : null,
      question: body.question ? String(body.question).slice(0, 200) : null,
      allowReshare: !!body.allowReshare,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    });
    const item = publicStatusItem(status, { viewerId: user.id });
    const blockedIds = new Set(await store.listBlockedEitherIds(user.id));
    for (const onlineId of socketsByUser.keys()) {
      if (onlineId !== user.id && statusVisibleTo(status, onlineId, blockedIds)) {
        sendToUser(onlineId, {
          type: 'status:new',
          status: publicStatusItem(status, { viewerId: onlineId }),
          user: statusUser(user, onlineId),
        });
      }
    }
    // Mentioned people get a DM heads-up (WhatsApp mention notification).
    for (const mentionedId of mentions) {
      try {
        const chat = await ensureDm(user.id, mentionedId);
        await createAndBroadcastMessage(chat, user, {
          type: 'text', body: '@ Mentioned you in a status update',
          mediaUrl: null, replyToId: null,
        });
      } catch { /* mention DM is best-effort */ }
    }
    return sendJson(res, 201, { status: item });
  }

  if (method === 'GET' && pathname === '/api/status') {
    const [active, blockedList, mutedList] = await Promise.all([
      store.listActiveStatuses(), store.listBlockedEitherIds(user.id), store.listStatusMutes(user.id),
    ]);
    const blockedIds = new Set(blockedList);
    const visible = active.filter((st) => statusVisibleTo(st, user.id, blockedIds));
    const mutedIds = new Set(mutedList);
    const views = await store.listStatusViewsForStatuses(visible.map((st) => st.id));
    const viewCountBy = new Map();
    const viewedByMe = new Set();
    for (const v of views) {
      viewCountBy.set(v.statusId, (viewCountBy.get(v.statusId) || 0) + 1);
      if (v.viewerId === user.id) viewedByMe.add(v.statusId);
    }
    const byUser = new Map();
    for (const st of visible) {
      if (!byUser.has(st.userId)) byUser.set(st.userId, []);
      byUser.get(st.userId).push(publicStatusItem(st, {
        viewCount: viewCountBy.get(st.id) || 0,
        viewedByMe: st.userId === user.id ? false : viewedByMe.has(st.id),
        viewerId: user.id,
      }));
    }
    const statuses = [];
    const ownersById = await store.getUsersByIds([...byUser.keys()]);
    for (const [ownerId, items] of byUser) {
      const owner = ownersById.get(ownerId);
      if (!owner || owner.isSystem) continue;
      items.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); // oldest first (play order)
      statuses.push({ user: statusUser(owner, user.id), items, muted: mutedIds.has(ownerId) });
    }
    // Own status first, then most-recently-updated first.
    statuses.sort((a, b) => {
      if (a.user.id === user.id) return -1;
      if (b.user.id === user.id) return 1;
      const at = a.items[a.items.length - 1].createdAt;
      const bt = b.items[b.items.length - 1].createdAt;
      return at < bt ? 1 : at > bt ? -1 : 0;
    });
    return sendJson(res, 200, { statuses });
  }

  if (seg[0] === 'api' && seg[1] === 'status' && seg[2]) {
    const statusId = seg[2];
    const status = await store.getStatus(statusId);
    if (!status) throw new HttpError(404, 'Status not found');
    const expired = status.expiresAt <= nowIso();

    if (method === 'POST' && seg[3] === 'view') {
      if (expired) throw new HttpError(410, 'Status has expired');
      if (status.userId !== user.id) {
        const blockedIds = new Set(await store.listBlockedEitherIds(user.id));
        if (!statusVisibleTo(status, user.id, blockedIds)) throw new HttpError(403, 'This status is not shared with you');
        await store.addStatusView(statusId, user.id);
        const views = await store.listStatusViews(statusId);
        sendToUser(status.userId, {
          type: 'status:view', statusId, viewerId: user.id, viewCount: views.length,
        });
        return sendJson(res, 200, { ok: true, statusId, viewed: true, viewCount: views.length });
      }
      const views = await store.listStatusViews(statusId);
      return sendJson(res, 200, { ok: true, statusId, viewed: true, viewCount: views.length });
    }

    if (method === 'GET' && seg[3] === 'viewers') {
      if (status.userId !== user.id) throw new HttpError(403, 'Only the status owner can see viewers');
      const [views, reactions, replies] = await Promise.all([
        store.listStatusViews(statusId),
        store.listStatusReactions(statusId),
        store.listStatusReplies(statusId),
      ]);
      const reactionBy = new Map(reactions.map((r) => [r.userId, r.emoji]));
      const viewers = [];
      for (const v of views) {
        const viewer = await store.getUserById(v.viewerId);
        if (viewer) {
          viewers.push({
            user: publicUser(viewer, user.id), viewedAt: v.viewedAt,
            liked: reactionBy.get(v.viewerId) === '❤️',
            reaction: reactionBy.get(v.viewerId) || null,
          });
        }
      }
      viewers.sort((a, b) => (a.viewedAt < b.viewedAt ? -1 : 1));
      const replyList = [];
      for (const r of replies) {
        const u = await store.getUserById(r.userId);
        replyList.push({
          id: r.id, text: r.text, createdAt: r.createdAt,
          user: u ? publicUser(u, user.id) : null,
        });
      }
      return sendJson(res, 200, {
        viewers, viewCount: viewers.length,
        reactions: reactions.map((r) => ({ userId: r.userId, emoji: r.emoji })),
        replies: replyList,
        audience: {
          mode: status.audience || 'contacts',
          ids: status.audienceIds || [],
          mentions: status.mentions || [],
          allowReshare: !!status.allowReshare,
        },
      });
    }

    if (method === 'POST' && seg[3] === 'react') {
      if (status.userId === user.id) throw new HttpError(400, 'You cannot react to your own status');
      if (expired) throw new HttpError(410, 'Status has expired');
      const blockedIds = new Set(await store.listBlockedEitherIds(user.id));
      if (!statusVisibleTo(status, user.id, blockedIds)) throw new HttpError(403, 'This status is not shared with you');
      const body = await readJson(req);
      const emoji = String(body.emoji || '').trim();
      const reactions = await store.setStatusReaction(statusId, user.id, emoji);
      sendToUser(status.userId, { type: 'status:react', statusId, userId: user.id, emoji });
      if (emoji && emoji !== '❤️') {
        // Emoji reactions land in the shared chat, labelled Status (WhatsApp).
        try {
          const chat = await ensureDm(user.id, status.userId);
          await createAndBroadcastMessage(chat, user, {
            type: 'text', body: `${emoji} Reacted to your status`,
            mediaUrl: null, replyToId: null,
          });
        } catch { /* best-effort */ }
      }
      return sendJson(res, 200, {
        ok: true, statusId, emoji: emoji || null,
        reactions: reactions.map((r) => ({ userId: r.userId, emoji: r.emoji })),
      });
    }

    if (method === 'POST' && seg[3] === 'reshare') {
      if (expired) throw new HttpError(410, 'Status has expired');
      const blockedIds = new Set(await store.listBlockedEitherIds(user.id));
      if (!statusVisibleTo(status, user.id, blockedIds)) throw new HttpError(403, 'This status is not shared with you');
      const mentioned = (status.mentions || []).includes(user.id);
      if (!status.allowReshare && !mentioned && status.userId !== user.id) {
        throw new HttpError(403, 'The owner has not allowed resharing this status');
      }
      const copy = await store.createStatus({
        userId: user.id, type: status.type, text: status.text,
        mediaUrl: status.mediaUrl, bg: status.bg,
        audience: 'contacts', audienceIds: [], mentions: [],
        musicTitle: status.musicTitle, musicArtist: status.musicArtist,
        question: status.question, allowReshare: false,
        expiresAt: new Date(Date.now() + STATUS_TTL_MS).toISOString(),
      });
      return sendJson(res, 201, { status: publicStatusItem(copy, { viewerId: user.id }) });
    }

    if (method === 'PATCH' && !seg[3]) {
      if (status.userId !== user.id) throw new HttpError(403, 'Only the status owner can edit it');
      if (Date.now() - new Date(status.createdAt).getTime() > 15 * 60 * 1000) {
        throw new HttpError(400, 'Status captions can only be edited within 15 minutes');
      }
      const body = await readJson(req);
      const text = String(body.text != null ? body.text : (body.caption || '')).trim();
      const updated = await store.updateStatus(statusId, { text: text || null });
      return sendJson(res, 200, { status: publicStatusItem(updated, { viewerId: user.id }) });
    }

    if (method === 'POST' && seg[3] === 'reply') {
      if (status.userId === user.id) throw new HttpError(400, 'You cannot reply to your own status');
      if (expired) throw new HttpError(410, 'Status has expired');
      const body = await readJson(req);
      const text = body.text != null ? String(body.text).trim() : '';
      if (!text) throw new HttpError(400, 'text is required');
      const blockedIds = new Set(await store.listBlockedEitherIds(user.id));
      if (!statusVisibleTo(status, user.id, blockedIds)) throw new HttpError(403, 'This status is not shared with you');
      await store.addStatusReply(statusId, user.id, text);
      const snippet = status.question
        ? `❓ ${String(status.question).slice(0, 120)}`
        : status.type === 'text'
        ? `"${String(status.text || '').slice(0, 120)}"`
        : `(${status.type} status${status.text ? `: ${String(status.text).slice(0, 80)}` : ''})`;
      const chat = await ensureDm(user.id, status.userId);
      const message = await createAndBroadcastMessage(chat, user, {
        type: 'text',
        body: `↩ Replied to your status: ${snippet}\n\n${text}`,
        mediaUrl: null,
        replyToId: null,
      });
      return sendJson(res, 201, { message, chatId: chat.id, statusId });
    }

    if (method === 'DELETE' && !seg[3]) {
      if (status.userId !== user.id) throw new HttpError(403, 'Only the status owner can delete it');
      await store.deleteStatus(statusId);
      broadcastAll({ type: 'status:delete', statusId, userId: user.id }, user.id);
      return sendJson(res, 200, { ok: true, statusId });
    }
  }

  /* ---- broadcast lists ---- */
  if (method === 'POST' && pathname === '/api/broadcasts') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Broadcast list name is required');
    const rawIds = Array.isArray(body.memberIds) ? [...new Set(body.memberIds)] : [];
    const memberIds = [];
    for (const id of rawIds) {
      if (id === user.id) continue;
      if (await store.getUserById(id)) memberIds.push(id);
    }
    if (!memberIds.length) throw new HttpError(400, 'memberIds must include at least one existing user');
    if (memberIds.length > 256) throw new HttpError(400, 'Broadcast list is too large (max 256)');
    const broadcast = await store.createBroadcast({ ownerId: user.id, name, memberIds });
    return sendJson(res, 201, { broadcast: await serializeBroadcast(broadcast, user.id) });
  }

  if (method === 'GET' && pathname === '/api/broadcasts') {
    const lists = await store.listBroadcasts(user.id);
    const broadcasts = [];
    for (const b of lists) broadcasts.push(await serializeBroadcast(b, user.id));
    return sendJson(res, 200, { broadcasts });
  }

  if (seg[0] === 'api' && seg[1] === 'broadcasts' && seg[2]) {
    const broadcast = await store.getBroadcast(seg[2]);
    // Owner-only: other users' lists are invisible (404, not 403).
    if (!broadcast || broadcast.ownerId !== user.id) throw new HttpError(404, 'Broadcast list not found');

    if (method === 'DELETE' && !seg[3]) {
      await store.deleteBroadcast(broadcast.id);
      return sendJson(res, 200, { ok: true, broadcastId: broadcast.id });
    }

    if (method === 'POST' && seg[3] === 'send') {
      const body = await readJson(req);
      const text = body.text != null ? String(body.text) : (body.body != null ? String(body.body) : '');
      if (!text.trim()) throw new HttpError(400, 'text is required');
      let sent = 0;
      const chatIds = [];
      for (const memberId of broadcast.memberIds) {
        const member = await store.getUserById(memberId);
        if (!member) continue;
        if (await store.isBlockedEither(user.id, memberId)) continue;
        const chat = await ensureDm(user.id, memberId);
        await createAndBroadcastMessage(chat, user, {
          type: 'text', body: text, mediaUrl: null, replyToId: null,
        });
        sent++;
        chatIds.push(chat.id);
      }
      return sendJson(res, 200, { sent, chatIds, broadcastId: broadcast.id });
    }
  }

  /* ---- starred messages ---- */
  if (method === 'GET' && pathname === '/api/starred') {
    const entries = await store.listStarred(user.id);
    const starred = [];
    for (const entry of entries) {
      const message = await store.getMessage(entry.messageId);
      if (!message || message.deleted) continue;
      const [serialized] = await serializeMessages([message], user.id);
      const chat = await store.getChat(message.chatId);
      const sender = await store.getUserById(message.senderId);
      starred.push({
        ...serialized,
        starred: true,
        starredAt: entry.createdAt,
        chat: chat ? { id: chat.id, type: chat.type, name: chat.name || null } : null,
        sender: sender ? publicUser(sender, user.id) : null,
      });
    }
    return sendJson(res, 200, { starred });
  }

  /* ---- per-chat routes ---- */
  if (seg[0] === 'api' && seg[1] === 'chats' && seg[2]) {
    const chatId = seg[2];

    if (method === 'GET' && !seg[3]) {
      const { chat } = await requireMember(chatId, user.id);
      return sendJson(res, 200, { chat: await serializeChat(chat, user.id) });
    }

    if (method === 'POST' && seg[3] === 'pin') {
      const { member } = await requireMember(chatId, user.id);
      const body = await readJson(req).catch(() => ({}));
      const pinned = body && body.pinned !== undefined ? !!body.pinned : !member.pinned;
      await store.setMemberState(chatId, user.id, { pinned });
      return sendJson(res, 200, { pinned, chatId });
    }

    if (method === 'POST' && (seg[3] === 'favourite' || seg[3] === 'favorite')) {
      const { member } = await requireMember(chatId, user.id);
      const body = await readJson(req).catch(() => ({}));
      const favourite = body && body.favourite !== undefined ? !!body.favourite
        : body && body.favorite !== undefined ? !!body.favorite
        : !member.favourite;
      await store.setMemberState(chatId, user.id, { favourite });
      return sendJson(res, 200, { ok: true, chatId, favourite });
    }

    if (method === 'GET' && seg[3] === 'messages') {
      await requireMember(chatId, user.id);
      const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 500));
      const before = url.searchParams.get('before') || null;
      // Fetch one extra to know whether an older page exists.
      const fetched = await store.listMessages(chatId, { limit: limit + 1, before, viewerId: user.id });
      const hasMore = fetched.length > limit;
      const messages = hasMore ? fetched.slice(fetched.length - limit) : fetched;
      const pinnedMessage = await store.getPinnedMessage(chatId);
      return sendJson(res, 200, {
        messages: await serializeMessages(messages, user.id),
        pinnedMessageId: pinnedMessage ? pinnedMessage.id : null,
        hasMore,
        nextBefore: hasMore && messages.length ? messages[0].createdAt : null,
      });
    }

    if (method === 'POST' && seg[3] === 'messages') {
      const { chat, member } = await requireMember(chatId, user.id);
      const body = await readJson(req);
      const type = ['text', 'image', 'audio'].includes(body.type) ? body.type : 'text';
      const text = body.body != null ? String(body.body) : null;
      const mediaUrl = body.mediaUrl ? String(body.mediaUrl) : null;
      if (type === 'text' && !text) throw new HttpError(400, 'body is required for text messages');
      if (type !== 'text' && !mediaUrl) throw new HttpError(400, 'mediaUrl is required for image/audio messages');
      if (chat.type === 'channel' && !['owner', 'admin'].includes(member.role)) {
        throw new HttpError(403, 'Only channel admins can post');
      }
      if (chat.type === 'dm') {
        const members = await store.getMembers(chatId);
        const peer = members.find((m) => m.userId !== user.id);
        if (peer && await store.isBlockedEither(user.id, peer.userId)) throw new HttpError(403, 'Blocked');
      }
      let replyToId = null;
      if (body.replyToId) {
        const original = await store.getMessage(body.replyToId);
        if (original && original.chatId === chatId) replyToId = original.id;
      }
      const serialized = await createAndBroadcastMessage(chat, user, { type, body: text, mediaUrl, replyToId, clientMsgId: body.clientMsgId, forwarded: !!body.forwarded });
      // Bera AI auto-reply (async, never blocks the sender).
      const stored = await store.getMessage(serialized.id);
      maybeBeraAiReply(chat, stored, user).catch(() => {});
      return sendJson(res, 201, { message: serialized });
    }

    if (method === 'POST' && seg[3] === 'read') {
      await requireMember(chatId, user.id);
      const readAt = nowIso();
      await store.setMemberState(chatId, user.id, { lastReadAt: readAt });
      await broadcastToChat(chatId, { type: 'message:read', chatId, userId: user.id, readAt }, user.id);
      return sendJson(res, 200, { ok: true, chatId, readAt });
    }

    if (method === 'POST' && seg[3] === 'join') {
      const chat = await store.getChat(chatId);
      if (!chat) throw new HttpError(404, 'Chat not found');
      if (!['channel', 'group'].includes(chat.type)) throw new HttpError(400, 'Only groups and channels can be joined');
      await store.addMember(chatId, user.id, 'member');
      return sendJson(res, 200, { chat: await serializeChat(chat, user.id) });
    }

    if (method === 'POST' && seg[3] === 'state') {
      await requireMember(chatId, user.id);
      const body = await readJson(req);
      const fields = {};
      if (body.archived !== undefined) fields.archived = !!body.archived;
      if (body.muted !== undefined) fields.muted = !!body.muted;
      if (body.pinned !== undefined) fields.pinned = !!body.pinned;
      if (body.favourite !== undefined) fields.favourite = !!body.favourite;
      if (body.favorite !== undefined) fields.favourite = !!body.favorite;
      const member = await store.setMemberState(chatId, user.id, fields);
      return sendJson(res, 200, {
        ok: true, chatId,
        archived: !!member.archived, muted: !!member.muted, pinned: !!member.pinned,
        favourite: !!member.favourite,
      });
    }
  }

  /* ---- per-message routes ---- */
  if (seg[0] === 'api' && seg[1] === 'messages' && seg[2]) {
    const messageId = seg[2];
    const message = await store.getMessage(messageId);
    if (!message) throw new HttpError(404, 'Message not found');

    if (method === 'PATCH' && !seg[3]) {
      if (message.senderId !== user.id) throw new HttpError(403, 'You can only edit your own messages');
      if (message.deleted) throw new HttpError(400, 'Message is deleted');
      const body = await readJson(req);
      const text = body.body != null ? String(body.body) : '';
      if (!text) throw new HttpError(400, 'body is required');
      const updated = await store.updateMessage(messageId, { body: text, editedAt: nowIso() });
      const [serialized] = await serializeMessages([updated]);
      await broadcastToChat(message.chatId, { type: 'message:edit', chatId: message.chatId, message: serialized });
      return sendJson(res, 200, { message: serialized });
    }

    if (method === 'GET' && seg[3] === 'info') {
      await requireMember(message.chatId, user.id);
      const members = await store.getMembers(message.chatId);
      const receipts = [];
      for (const m of members) {
        if (m.userId === message.senderId) continue;
        const u = await store.getUserById(m.userId);
        receipts.push({
          userId: m.userId, name: u ? u.name : null, username: u ? u.username : null,
          readAt: m.lastReadAt && m.lastReadAt >= message.createdAt ? m.lastReadAt : null,
        });
      }
      const [serialized] = await serializeMessages([message], user.id);
      return sendJson(res, 200, { message: serialized, receipts });
    }

    if (method === 'DELETE' && !seg[3]) {
      const scope = url.searchParams.get('scope');
      if (scope === 'me') {
        await requireMember(message.chatId, user.id);
        await store.hideMessage(user.id, messageId);
        return sendJson(res, 200, { ok: true, messageId, scope: 'me' });
      }
      if (message.senderId !== user.id) throw new HttpError(403, 'You can only delete your own messages for everyone');
      const updated = await store.updateMessage(messageId, { deleted: true, body: null });
      const [serialized] = await serializeMessages([updated]);
      await broadcastToChat(message.chatId, {
        type: 'message:delete', chatId: message.chatId, messageId, message: serialized,
      });
      return sendJson(res, 200, { ok: true, messageId, message: serialized });
    }

    if (method === 'POST' && seg[3] === 'star') {
      await requireMember(message.chatId, user.id);
      const body = await readJson(req).catch(() => ({}));
      const starred = body && body.starred !== undefined
        ? await store.setStar(user.id, messageId, !!body.starred)
        : await store.toggleStar(user.id, messageId);
      return sendJson(res, 200, { starred, messageId, chatId: message.chatId });
    }

    if (method === 'POST' && seg[3] === 'pin') {
      const { chat, member } = await requireMember(message.chatId, user.id);
      if (chat.type === 'channel' && !['owner', 'admin'].includes(member.role)) {
        throw new HttpError(403, 'Only channel admins can pin messages');
      }
      const body = await readJson(req).catch(() => ({}));
      const pinned = body && body.pinned !== undefined ? !!body.pinned : !message.pinned;
      const updated = await store.updateMessage(messageId, { pinned });
      const [serialized] = await serializeMessages([updated], user.id);
      const pinnedMessage = await store.getPinnedMessage(message.chatId);
      await broadcastToChat(message.chatId, {
        type: 'message:pin', chatId: message.chatId, messageId, pinned,
        pinnedMessageId: pinnedMessage ? pinnedMessage.id : null, message: serialized,
      });
      return sendJson(res, 200, {
        pinned, messageId, chatId: message.chatId,
        pinnedMessageId: pinnedMessage ? pinnedMessage.id : null,
        message: serialized,
      });
    }

    if (method === 'POST' && seg[3] === 'react') {
      await requireMember(message.chatId, user.id);
      const body = await readJson(req);
      const emoji = String(body.emoji || '').trim(); // empty = remove my reaction
      const reactions = await store.setReaction(messageId, user.id, emoji);
      const payload = {
        type: 'message:react', chatId: message.chatId, messageId,
        reactions: reactions.map((r) => ({ userId: r.userId, emoji: r.emoji })),
      };
      await broadcastToChat(message.chatId, payload);
      return sendJson(res, 200, { ok: true, messageId, reactions: payload.reactions });
    }
  }

  throw new HttpError(404, 'Not found');
}

/* ------------------------------------------------------------------ */
/* Server + WebSocket                                                  */
/* ------------------------------------------------------------------ */
const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    if (err instanceof HttpError) {
      if (!res.headersSent) sendJson(res, err.status, { error: err.message });
    } else {
      console.error('Unhandled error:', err && err.message);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    }
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const user = await userForToken(url.searchParams.get('token')).catch(() => null);
  if (!user) { ws.close(4401, 'Unauthorized'); return; }
  const userId = user.id;

  ws.userId = userId;
  ws.isAlive = true;
  if (!socketsByUser.has(userId)) socketsByUser.set(userId, new Set());
  const wasOffline = socketsByUser.get(userId).size === 0;
  socketsByUser.get(userId).add(ws);

  ws.send(JSON.stringify({ type: 'connected', userId }));
  if (wasOffline && normalizePrivacy(user.privacy || {}).lastSeen !== 'nobody') {
    broadcastAll({ type: 'presence', userId, online: true, lastSeenAt: null }, userId);
  }

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch { return; }
    try {
      if (data.type === 'typing' && data.chatId) {
        const member = await store.getMember(data.chatId, userId);
        if (!member) return;
        await broadcastToChat(data.chatId, {
          type: 'typing', chatId: data.chatId, userId, typing: data.typing !== false,
        }, userId);
      } else if (data.type === 'read' && data.chatId) {
        const member = await store.getMember(data.chatId, userId);
        if (!member) return;
        const readAt = nowIso();
        await store.setMemberState(data.chatId, userId, { lastReadAt: readAt });
        await broadcastToChat(data.chatId, { type: 'message:read', chatId: data.chatId, userId, readAt }, userId);
      } else if (data.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch { /* ignore malformed client events */ }
  });

  ws.on('close', async () => {
    const set = socketsByUser.get(userId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) {
        socketsByUser.delete(userId);
        const lastSeenAt = nowIso();
        const fresh = await store.updateUser(userId, { lastSeenAt }).catch(() => null);
        const hideLastSeen = fresh && normalizePrivacy(fresh.privacy || {}).lastSeen === 'nobody';
        broadcastAll({
          type: 'presence', userId, online: false,
          lastSeenAt: hideLastSeen ? null : lastSeenAt,
        });
      }
    }
  });
});

// Heartbeat: drop dead sockets.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
heartbeat.unref();

/**
 * Keepalive: BeraHost/Manus instances freeze without public traffic, which
 * makes the first app load after idle very slow. When PUBLIC_URL is set
 * (the public site URL, e.g. https://<host>/web/<slug>), ping our own
 * public /health through the front door every 4 minutes so the instance
 * stays warm. No-op when PUBLIC_URL is unset (local dev/tests).
 */
function startKeepalive() {
  const publicUrl = String(process.env.PUBLIC_URL || (process.env.DATABASE_URL ? 'https://berahost-fbeiqtj7.manus.space/web/site-3505dbe3f081e4' : '')).trim().replace(/\/+$/, '');
  if (!publicUrl) return null;
  const target = `${publicUrl}/health`;
  const ping = async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(target, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) console.error(`Keepalive ping: HTTP ${res.status}`);
      await res.arrayBuffer().catch(() => {});
    } catch (err) {
      console.error('Keepalive ping failed:', err && err.name);
    }
  };
  const timer = setInterval(ping, 2 * 60 * 1000);
  timer.unref();
  console.log('Keepalive self-ping enabled (every 2 min via PUBLIC_URL)');
  return timer;
}

async function main() {
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  await store.init();
  await ensureBeraAi();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`BeraChat server listening on 0.0.0.0:${PORT} (store: ${store.kind})`);
    startKeepalive();
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Failed to start:', err && err.message);
    process.exit(1);
  });
}

module.exports = { server, store };
