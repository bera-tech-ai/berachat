'use strict';
/**
 * BeraChat end-to-end test.
 * Spawns the server with the in-memory store (no DATABASE_URL), then:
 * register 2 users, discover contacts, DM via REST, WebSocket receives the
 * message, group + channel post, edit/delete/react, read ticks, typing,
 * presence, upload, saved messages + Bera AI welcome/reply, archive/mute/block,
 * status post/view/viewers/reply/expiry, broadcast lists, star, pin chat/message,
 * profile privacy, and the Groq brain against a local mock (GROQ_BASE_URL).
 * Exit code 0 = all passed.
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ok - ${name}`); }
  else { failed++; console.log(`  FAIL - ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, pathName, { token, body, raw, contentType, headers } = {}) {
  const res = await fetch(BASE + pathName, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(contentType ? { 'Content-Type': contentType } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
}

async function apiAt(base, method, pathName, { token, body } = {}) {
  const res = await fetch(base + pathName, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(token)}`);
    const events = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      events.push(event);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(event)) { waiters[i].resolve(event); waiters.splice(i, 1); }
      }
    });
    ws.on('error', reject);
    ws.on('open', () => {
      resolve({
        ws,
        events,
        waitFor(pred, timeoutMs = 5000) {
          const existing = events.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res2, rej2) => {
            const timer = setTimeout(() => rej2(new Error('WS event timeout')), timeoutMs);
            waiters.push({ pred, resolve: (e) => { clearTimeout(timer); res2(e); } });
          });
        },
      });
    });
  });
}

async function main() {
  const env = { ...process.env, PORT: String(PORT), TOKEN_SECRET: 'test-secret' };
  delete env.DATABASE_URL;
  delete env.CASPER_API_URL;
  delete env.CASPER_API_KEY;
  delete env.CASPER_URL;
  delete env.CASPER_KEY;
  delete env.GROQ_API_KEY;
  delete env.GROQ_MODEL;
  delete env.GROQ_BASE_URL;
  const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });

  try {
    // Wait for health.
    let healthy = false;
    for (let i = 0; i < 50; i++) {
      try {
        const r = await api('GET', '/health');
        if (r.status === 200 && r.json.ok) { healthy = true; break; }
      } catch { /* not up yet */ }
      await sleep(200);
    }
    check('GET /health', healthy, serverLog);
    if (!healthy) throw new Error('server did not start: ' + serverLog);

    /* register two users */
    const alice = await api('POST', '/api/register', {
      body: { username: 'alice', password: 'alicepass', phone: '+254 700 000 001', name: 'Alice A' },
    });
    check('register alice 201 + token', alice.status === 201 && !!alice.json.token, JSON.stringify(alice.json));
    const bob = await api('POST', '/api/register', {
      body: { username: 'bob', password: 'bobpass1', phone: '254700000002', name: 'Bob B' },
    });
    check('register bob 201 + token', bob.status === 201 && !!bob.json.token, JSON.stringify(bob.json));
    const aTok = alice.json.token;
    const bTok = bob.json.token;
    const aId = alice.json.user.id;
    const bId = bob.json.user.id;

    const dup = await api('POST', '/api/register', {
      body: { username: 'alice', password: 'whatever1', phone: '254700000099', name: 'Copy' },
    });
    check('duplicate username rejected 409', dup.status === 409);
    const dupPhone = await api('POST', '/api/register', {
      body: { username: 'alice2', password: 'whatever1', phone: '+254700000001', name: 'Copy' },
    });
    check('duplicate phone rejected 409', dupPhone.status === 409);

    const login = await api('POST', '/api/login', { body: { username: 'alice', password: 'alicepass' } });
    check('login alice', login.status === 200 && !!login.json.token);
    const badLogin = await api('POST', '/api/login', { body: { username: 'alice', password: 'wrong' } });
    check('bad login 401', badLogin.status === 401);

    const me = await api('GET', '/api/me', { token: aTok });
    check('GET /api/me', me.status === 200 && me.json.user.username === 'alice');
    const patch = await api('PATCH', '/api/me', { token: aTok, body: { about: 'Hey there', name: 'Alice A.' } });
    check('PATCH /api/me', patch.status === 200 && patch.json.user.about === 'Hey there' && patch.json.user.name === 'Alice A.');

    /* saved messages + Bera AI seeded */
    const chats0 = await api('GET', '/api/chats', { token: aTok });
    const saved = chats0.json.chats.find((c) => c.type === 'saved');
    const aiDm = chats0.json.chats.find((c) => c.type === 'dm' && c.peer && c.peer.username === 'beraai');
    check('saved-messages chat auto-created', !!saved);
    check('Bera AI DM auto-created', !!aiDm);
    check('Bera AI welcome message present', !!(aiDm && aiDm.lastMessage && /Bera AI/.test(aiDm.lastMessage.body || '')),
      JSON.stringify(aiDm && aiDm.lastMessage));

    /* contact discovery + search */
    const discover = await api('POST', '/api/contacts/discover', {
      token: aTok, body: { phones: ['+254-700-000-002', '254799999999'] },
    });
    check('contacts/discover finds bob only',
      discover.status === 200 && discover.json.users.length === 1 && discover.json.users[0].username === 'bob',
      JSON.stringify(discover.json));
    const search = await api('GET', '/api/users/search?q=bob', { token: aTok });
    check('users/search finds bob', search.status === 200 && search.json.users.some((u) => u.username === 'bob'));

    /* websocket connect both */
    const aWs = await connectWs(aTok);
    const bWs = await connectWs(bTok);
    check('websocket connected (both)', true);
    const presence = await aWs.waitFor((e) => e.type === 'presence' && e.userId === bId && e.online === true)
      .catch(() => null);
    check('presence online event', !!presence);

    /* DM via REST, idempotent */
    const dm1 = await api('POST', '/api/chats', { token: aTok, body: { userId: bId } });
    check('create DM 201', dm1.status === 201 && dm1.json.chat.type === 'dm', JSON.stringify(dm1.json));
    const dm2 = await api('POST', '/api/chats', { token: bTok, body: { userId: aId } });
    check('DM idempotent (same chat id)', dm2.status === 200 && dm2.json.chat.id === dm1.json.chat.id);
    const dmId = dm1.json.chat.id;

    const sent = await api('POST', `/api/chats/${dmId}/messages`, {
      token: aTok, body: { type: 'text', body: 'Habari Bob!' },
    });
    check('send DM message 201', sent.status === 201 && sent.json.message.body === 'Habari Bob!');
    const wsMsg = await bWs.waitFor((e) => e.type === 'message:new' && e.message && e.message.body === 'Habari Bob!')
      .catch(() => null);
    check('websocket message:new received by bob', !!wsMsg);
    const delivered = await aWs.waitFor((e) => e.type === 'message:delivered' && e.messageId === sent.json.message.id)
      .catch(() => null);
    check('delivered tick to sender', !!delivered);

    /* typing */
    bWs.ws.send(JSON.stringify({ type: 'typing', chatId: dmId, typing: true }));
    const typing = await aWs.waitFor((e) => e.type === 'typing' && e.userId === bId).catch(() => null);
    check('typing event', !!typing);

    /* unread + read ticks */
    const bobChats = await api('GET', '/api/chats', { token: bTok });
    const bobDm = bobChats.json.chats.find((c) => c.id === dmId);
    check('unread count for bob = 1', bobDm && bobDm.unreadCount === 1, JSON.stringify(bobDm && bobDm.unreadCount));
    check('chat list has last message', !!(bobDm && bobDm.lastMessage && bobDm.lastMessage.body === 'Habari Bob!'));
    const read = await api('POST', `/api/chats/${dmId}/read`, { token: bTok, body: {} });
    check('POST read ok', read.status === 200);
    const readTick = await aWs.waitFor((e) => e.type === 'message:read' && e.chatId === dmId && e.userId === bId)
      .catch(() => null);
    check('read tick event to alice', !!readTick);
    const bobChats2 = await api('GET', '/api/chats', { token: bTok });
    check('unread cleared after read', bobChats2.json.chats.find((c) => c.id === dmId).unreadCount === 0);

    /* reply */
    const reply = await api('POST', `/api/chats/${dmId}/messages`, {
      token: bTok, body: { type: 'text', body: 'Poa sana!', replyToId: sent.json.message.id },
    });
    check('reply message carries replyToId', reply.status === 201 && reply.json.message.replyToId === sent.json.message.id);

    /* edit / delete / react */
    const edited = await api('PATCH', `/api/messages/${reply.json.message.id}`, {
      token: bTok, body: { body: 'Poa sana kabisa!' },
    });
    check('edit own message', edited.status === 200 && edited.json.message.body === 'Poa sana kabisa!' && !!edited.json.message.editedAt);
    const editWs = await aWs.waitFor((e) => e.type === 'message:edit' && e.message.id === reply.json.message.id).catch(() => null);
    check('websocket message:edit', !!editWs);
    const editOther = await api('PATCH', `/api/messages/${reply.json.message.id}`, {
      token: aTok, body: { body: 'hacked' },
    });
    check('cannot edit other\'s message 403', editOther.status === 403);

    const react = await api('POST', `/api/messages/${sent.json.message.id}/react`, {
      token: bTok, body: { emoji: '❤️' },
    });
    check('react to message', react.status === 200 && react.json.reactions.length === 1 && react.json.reactions[0].emoji === '❤️',
      JSON.stringify(react.json));
    const reactWs = await aWs.waitFor((e) => e.type === 'message:react' && e.messageId === sent.json.message.id).catch(() => null);
    check('websocket message:react', !!reactWs);

    const del = await api('DELETE', `/api/messages/${reply.json.message.id}`, { token: bTok });
    check('delete own message (for everyone)', del.status === 200 && del.json.message.deleted === true && del.json.message.body === null);
    const delWs = await aWs.waitFor((e) => e.type === 'message:delete' && e.messageId === reply.json.message.id).catch(() => null);
    check('websocket message:delete', !!delWs);

    /* group */
    const group = await api('POST', '/api/groups', {
      token: aTok, body: { name: 'Test Group', memberIds: [bId] },
    });
    check('create group', group.status === 201 && group.json.chat.type === 'group' && group.json.chat.memberCount === 2);
    const gMsg = await api('POST', `/api/chats/${group.json.chat.id}/messages`, {
      token: bTok, body: { type: 'text', body: 'Group hello' },
    });
    check('group message post', gMsg.status === 201);
    const gWs = await aWs.waitFor((e) => e.type === 'message:new' && e.message.body === 'Group hello').catch(() => null);
    check('group message over websocket', !!gWs);

    /* channel: create, bob joins (subscribe), alice posts, bob cannot post */
    const channel = await api('POST', '/api/channels', {
      token: aTok, body: { name: 'Bera News', description: 'Updates' },
    });
    check('create channel', channel.status === 201 && channel.json.chat.type === 'channel');
    const join = await api('POST', `/api/chats/${channel.json.chat.id}/join`, { token: bTok, body: {} });
    check('join/subscribe channel', join.status === 200 && join.json.chat.memberCount === 2);
    const cMsg = await api('POST', `/api/chats/${channel.json.chat.id}/messages`, {
      token: aTok, body: { type: 'text', body: 'Channel announcement' },
    });
    check('channel post by owner', cMsg.status === 201);
    const cWs = await bWs.waitFor((e) => e.type === 'message:new' && e.message.body === 'Channel announcement').catch(() => null);
    check('channel post over websocket', !!cWs);
    const cMsgBob = await api('POST', `/api/chats/${channel.json.chat.id}/messages`, {
      token: bTok, body: { type: 'text', body: 'me too' },
    });
    check('subscriber cannot post to channel 403', cMsgBob.status === 403);

    /* message history */
    const history = await api('GET', `/api/chats/${dmId}/messages`, { token: aTok });
    check('message history', history.status === 200 && history.json.messages.length >= 2);
    check('reactions in history', history.json.messages.some((m) => m.reactions && m.reactions.length === 1));

    /* upload + image message + media serving */
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const upload = await api('POST', '/api/upload', { token: aTok, raw: png, contentType: 'image/png' });
    check('upload image returns /media URL', upload.status === 201 && /^\/media\/.+\.png$/.test(upload.json.url),
      JSON.stringify(upload.json));
    const mediaRes = await fetch(BASE + upload.json.url);
    check('media served static', mediaRes.status === 200 && (await mediaRes.arrayBuffer()).byteLength === png.length);
    const badUpload = await api('POST', '/api/upload', { token: aTok, raw: Buffer.from('x'), contentType: 'text/plain' });
    check('non-media upload rejected 415', badUpload.status === 415);
    const imgMsg = await api('POST', `/api/chats/${dmId}/messages`, {
      token: aTok, body: { type: 'image', mediaUrl: upload.json.url, body: 'photo' },
    });
    check('image message', imgMsg.status === 201 && imgMsg.json.message.type === 'image');

    /* saved messages post */
    const savedMsg = await api('POST', `/api/chats/${saved.id}/messages`, {
      token: aTok, body: { type: 'text', body: 'note to self' },
    });
    check('saved message post', savedMsg.status === 201);

    /* Bera AI canned reply (no Casper env) */
    await api('POST', `/api/chats/${aiDm.id}/messages`, {
      token: aTok, body: { type: 'text', body: 'Hello Bera AI' },
    });
    let aiReply = null;
    for (let i = 0; i < 25 && !aiReply; i++) {
      await sleep(200);
      const msgs = await api('GET', `/api/chats/${aiDm.id}/messages`, { token: aTok });
      aiReply = msgs.json.messages.find((m) => m.senderId !== aId && /isn't connected|Bera AI/.test(m.body || '') && m.id !== aiDm.lastMessage.id);
    }
    check('Bera AI honest canned reply', !!aiReply, JSON.stringify(aiReply));

    /* ---- status (24h) ---- */
    const carol = await api('POST', '/api/register', {
      body: { username: 'carol', password: 'carolpass', phone: '254700000003', name: 'Carol C' },
    });
    check('register carol', carol.status === 201 && !!carol.json.token);
    const cTok = carol.json.token;
    const cId = carol.json.user.id;

    const stBad = await api('POST', '/api/status', { token: aTok, body: { type: 'text' } });
    check('text status without text 400', stBad.status === 400);
    const stBad2 = await api('POST', '/api/status', { token: aTok, body: { type: 'image' } });
    check('image status without mediaUrl 400', stBad2.status === 400);

    const st1 = await api('POST', '/api/status', {
      token: aTok, body: { type: 'text', text: 'Habari status!', bg: '#075E54' },
    });
    check('post text status 201 + shape', st1.status === 201 && st1.json.status.type === 'text'
      && st1.json.status.text === 'Habari status!' && st1.json.status.bg === '#075E54'
      && st1.json.status.viewCount === 0 && st1.json.status.viewedByMe === false,
      JSON.stringify(st1.json));
    const ttlHours = (new Date(st1.json.status.expiresAt) - new Date(st1.json.status.createdAt)) / 3600000;
    check('status expires in ~24h', ttlHours > 23.9 && ttlHours <= 24.01, String(ttlHours));
    const stWs = await bWs.waitFor((e) => e.type === 'status:new' && e.status.id === st1.json.status.id)
      .catch(() => null);
    check('websocket status:new to bob', !!stWs && stWs.user.username === 'alice');

    const stImg = await api('POST', '/api/status', {
      token: aTok, body: { type: 'image', mediaUrl: upload.json.url, text: 'pic caption' },
    });
    check('post image status', stImg.status === 201 && stImg.json.status.mediaUrl === upload.json.url);
    const stBob = await api('POST', '/api/status', {
      token: bTok, body: { type: 'text', text: 'Bob status' },
    });
    check('bob posts status', stBob.status === 201);

    const bobStatuses = await api('GET', '/api/status', { token: bTok });
    const aliceGroup = bobStatuses.json.statuses.find((g) => g.user.id === aId);
    check('GET /api/status grouped by user', bobStatuses.status === 200 && !!aliceGroup
      && aliceGroup.items.length === 2 && aliceGroup.user.username === 'alice'
      && 'avatarUrl' in aliceGroup.user, JSON.stringify(bobStatuses.json));
    check('own status group first', bobStatuses.json.statuses[0].user.id === bId);
    check('unviewed flag before view', aliceGroup.items[0].viewedByMe === false && aliceGroup.items[0].viewCount === 0);

    const view = await api('POST', `/api/status/${st1.json.status.id}/view`, { token: bTok, body: {} });
    check('view status', view.status === 200 && view.json.viewed === true && view.json.viewCount === 1);
    const viewAgain = await api('POST', `/api/status/${st1.json.status.id}/view`, { token: bTok, body: {} });
    check('re-view does not double count', viewAgain.status === 200 && viewAgain.json.viewCount === 1);
    const bobStatuses2 = await api('GET', '/api/status', { token: bTok });
    const aliceItem = bobStatuses2.json.statuses.find((g) => g.user.id === aId)
      .items.find((i) => i.id === st1.json.status.id);
    check('viewedByMe + viewCount after view', aliceItem.viewedByMe === true && aliceItem.viewCount === 1);

    const viewers = await api('GET', `/api/status/${st1.json.status.id}/viewers`, { token: aTok });
    check('owner sees viewers', viewers.status === 200 && viewers.json.viewers.length === 1
      && viewers.json.viewers[0].user.id === bId && !!viewers.json.viewers[0].viewedAt,
      JSON.stringify(viewers.json));
    const viewersBob = await api('GET', `/api/status/${st1.json.status.id}/viewers`, { token: bTok });
    check('non-owner viewers 403', viewersBob.status === 403);

    const stReply = await api('POST', `/api/status/${st1.json.status.id}/reply`, {
      token: bTok, body: { text: 'Nice status!' },
    });
    check('reply to status sends DM with context', stReply.status === 201
      && stReply.json.chatId === dmId
      && /Replied to your status/.test(stReply.json.message.body)
      && /Habari status!/.test(stReply.json.message.body)
      && /Nice status!/.test(stReply.json.message.body), JSON.stringify(stReply.json));
    const stReplyWs = await aWs.waitFor((e) => e.type === 'message:new'
      && e.message && /Nice status!/.test(e.message.body || '')).catch(() => null);
    check('status reply over websocket to owner', !!stReplyWs);
    const stReplyOwn = await api('POST', `/api/status/${st1.json.status.id}/reply`, {
      token: aTok, body: { text: 'me' },
    });
    check('cannot reply to own status 400', stReplyOwn.status === 400);

    const stShort = await api('POST', '/api/status', {
      token: cTok, body: { type: 'text', text: 'gone soon', ttlMs: 30 },
    });
    check('short-ttl status posted', stShort.status === 201);
    await sleep(120);
    const afterExpiry = await api('GET', '/api/status', { token: aTok });
    check('expired status not listed', !afterExpiry.json.statuses.some((g) => g.user.id === cId));
    const viewExpired = await api('POST', `/api/status/${stShort.json.status.id}/view`, { token: aTok, body: {} });
    check('view expired status 410', viewExpired.status === 410);

    const stDel = await api('DELETE', `/api/status/${stImg.json.status.id}`, { token: bTok });
    check('non-owner cannot delete status 403', stDel.status === 403);
    const stDelOwn = await api('DELETE', `/api/status/${stImg.json.status.id}`, { token: aTok });
    check('owner deletes status', stDelOwn.status === 200 && stDelOwn.json.ok === true);

    /* ---- broadcast lists ---- */
    const bcBad = await api('POST', '/api/broadcasts', { token: aTok, body: { name: 'Empty', memberIds: [] } });
    check('broadcast without members 400', bcBad.status === 400);
    const bc = await api('POST', '/api/broadcasts', {
      token: aTok, body: { name: 'Friends', memberIds: [bId, cId, aId] },
    });
    check('create broadcast list (self excluded)', bc.status === 201 && bc.json.broadcast.name === 'Friends'
      && bc.json.broadcast.memberCount === 2 && bc.json.broadcast.members.length === 2,
      JSON.stringify(bc.json));
    const bcId = bc.json.broadcast.id;
    const bcList = await api('GET', '/api/broadcasts', { token: aTok });
    check('list own broadcasts', bcList.status === 200 && bcList.json.broadcasts.some((b) => b.id === bcId));
    const bcListBob = await api('GET', '/api/broadcasts', { token: bTok });
    check('broadcast lists are owner-only (bob sees none)', bcListBob.json.broadcasts.length === 0);
    const bcDelBob = await api('DELETE', `/api/broadcasts/${bcId}`, { token: bTok });
    check('non-owner delete broadcast 404', bcDelBob.status === 404);
    const bcSend = await api('POST', `/api/broadcasts/${bcId}/send`, {
      token: aTok, body: { text: 'Broadcast hello everyone' },
    });
    check('broadcast send -> sent=2', bcSend.status === 200 && bcSend.json.sent === 2, JSON.stringify(bcSend.json));
    const bobHist2 = await api('GET', `/api/chats/${dmId}/messages`, { token: bTok });
    check('broadcast landed in bob DM individually',
      bobHist2.json.messages.some((m) => m.body === 'Broadcast hello everyone'));
    const carolChats = await api('GET', '/api/chats', { token: cTok });
    const carolDm = carolChats.json.chats.find((c) => c.type === 'dm' && c.peer && c.peer.id === aId);
    check('broadcast created DM for carol with message',
      !!carolDm && carolDm.lastMessage && carolDm.lastMessage.body === 'Broadcast hello everyone',
      JSON.stringify(carolDm && carolDm.lastMessage));
    const bcDel = await api('DELETE', `/api/broadcasts/${bcId}`, { token: aTok });
    check('delete own broadcast', bcDel.status === 200 && bcDel.json.ok === true);
    const bcList2 = await api('GET', '/api/broadcasts', { token: aTok });
    check('broadcast gone after delete', !bcList2.json.broadcasts.some((b) => b.id === bcId));

    /* ---- star ---- */
    const star1 = await api('POST', `/api/messages/${sent.json.message.id}/star`, { token: bTok, body: {} });
    check('star message toggle on', star1.status === 200 && star1.json.starred === true);
    const starred = await api('GET', '/api/starred', { token: bTok });
    check('GET /api/starred with chat info', starred.status === 200 && starred.json.starred.length === 1
      && starred.json.starred[0].id === sent.json.message.id
      && starred.json.starred[0].starred === true
      && starred.json.starred[0].chat && starred.json.starred[0].chat.id === dmId
      && !!starred.json.starred[0].starredAt, JSON.stringify(starred.json));
    const starredAlice = await api('GET', '/api/starred', { token: aTok });
    check('starred is per-user (alice empty)', starredAlice.json.starred.length === 0);
    const histStarred = await api('GET', `/api/chats/${dmId}/messages`, { token: bTok });
    check('message.starred flag in history',
      histStarred.json.messages.find((m) => m.id === sent.json.message.id).starred === true);
    const star2 = await api('POST', `/api/messages/${sent.json.message.id}/star`, { token: bTok, body: {} });
    check('star toggle off', star2.status === 200 && star2.json.starred === false);
    const starred2 = await api('GET', '/api/starred', { token: bTok });
    check('starred empty after unstar', starred2.json.starred.length === 0);

    /* ---- pin chat ---- */
    const pinChat = await api('POST', `/api/chats/${dmId}/pin`, { token: bTok, body: {} });
    check('pin chat toggle on', pinChat.status === 200 && pinChat.json.pinned === true);
    const bobChatsPinned = await api('GET', '/api/chats', { token: bTok });
    check('pinned chat first + pinned flag', bobChatsPinned.json.chats[0].id === dmId
      && bobChatsPinned.json.chats[0].pinned === true,
      JSON.stringify(bobChatsPinned.json.chats.map((c) => [c.id === dmId, c.pinned])));
    const aliceChatsPin = await api('GET', '/api/chats', { token: aTok });
    check('pin chat is per-user (alice unpinned)',
      aliceChatsPin.json.chats.find((c) => c.id === dmId).pinned === false);
    const unpinChat = await api('POST', `/api/chats/${dmId}/pin`, { token: bTok, body: {} });
    check('pin chat toggle off', unpinChat.status === 200 && unpinChat.json.pinned === false);

    /* ---- pin message ---- */
    const pinMsg = await api('POST', `/api/messages/${sent.json.message.id}/pin`, { token: bTok, body: {} });
    check('pin message toggle on', pinMsg.status === 200 && pinMsg.json.pinned === true
      && pinMsg.json.pinnedMessageId === sent.json.message.id, JSON.stringify(pinMsg.json));
    const pinWs = await aWs.waitFor((e) => e.type === 'message:pin'
      && e.messageId === sent.json.message.id && e.pinned === true).catch(() => null);
    check('websocket message:pin', !!pinWs);
    const histPinned = await api('GET', `/api/chats/${dmId}/messages`, { token: aTok });
    check('pinnedMessageId + message.pinned in history', histPinned.json.pinnedMessageId === sent.json.message.id
      && histPinned.json.messages.find((m) => m.id === sent.json.message.id).pinned === true);
    const chatDetail = await api('GET', `/api/chats/${dmId}`, { token: aTok });
    check('GET /api/chats/:id detail with pinnedMessageId', chatDetail.status === 200
      && chatDetail.json.chat.id === dmId
      && chatDetail.json.chat.pinnedMessageId === sent.json.message.id);
    const unpinMsg = await api('POST', `/api/messages/${sent.json.message.id}/pin`, { token: aTok, body: {} });
    check('unpin message', unpinMsg.status === 200 && unpinMsg.json.pinned === false
      && unpinMsg.json.pinnedMessageId === null);

    /* ---- profile + privacy ---- */
    const prof = await api('PATCH', '/api/me', {
      token: aTok, body: { avatarUrl: '/media/avatar-alice.png', about: 'Alice about text' },
    });
    check('PATCH avatarUrl alias', prof.status === 200
      && prof.json.user.avatarUrl === '/media/avatar-alice.png'
      && prof.json.user.photoUrl === '/media/avatar-alice.png', JSON.stringify(prof.json.user));
    const searchAlice = await api('GET', '/api/users/search?q=alice', { token: bTok });
    const aliceSeen = searchAlice.json.users.find((u) => u.id === aId);
    check('photo/about visible by default (privacy everyone)',
      aliceSeen.avatarUrl === '/media/avatar-alice.png' && aliceSeen.about === 'Alice about text');
    const priv = await api('PATCH', '/api/me', {
      token: aTok, body: { privacy: { photo: 'nobody', about: 'nobody', lastSeen: 'nobody' } },
    });
    check('PATCH privacy saved + returned to owner', priv.status === 200
      && priv.json.user.privacy.photo === 'nobody'
      && priv.json.user.privacy.about === 'nobody'
      && priv.json.user.privacy.lastSeen === 'nobody'
      && priv.json.user.avatarUrl === '/media/avatar-alice.png');
    const searchAlice2 = await api('GET', '/api/users/search?q=alice', { token: bTok });
    const aliceHidden = searchAlice2.json.users.find((u) => u.id === aId);
    check('privacy nobody hides photo/about/lastSeen/online from others',
      aliceHidden.photoUrl === null && aliceHidden.avatarUrl === null
      && aliceHidden.about === '' && aliceHidden.lastSeenAt === null
      && aliceHidden.online === false, JSON.stringify(aliceHidden));
    const mePriv = await api('GET', '/api/me', { token: aTok });
    check('owner still sees own photo/about', mePriv.json.user.avatarUrl === '/media/avatar-alice.png'
      && mePriv.json.user.about === 'Alice about text');
    await api('PATCH', '/api/me', {
      token: aTok, body: { privacy: { photo: 'everyone', about: 'everyone', lastSeen: 'everyone' } },
    });

    /* ---- v1.2.0: upload sniffing (octet-stream / empty / ext hint) ---- */
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3]);
    const octetJpeg = await api('POST', '/api/upload', {
      token: aTok, raw: jpeg, contentType: 'application/octet-stream',
    });
    check('octet-stream JPEG sniffed -> .jpg + mime', octetJpeg.status === 201
      && /\.jpg$/.test(octetJpeg.json.url) && octetJpeg.json.mime === 'image/jpeg',
      JSON.stringify(octetJpeg.json));
    const octetMp4 = await api('POST', '/api/upload', {
      token: aTok, raw: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]),
      contentType: 'application/octet-stream',
    });
    check('octet-stream MP4 (ftyp) sniffed -> .mp4', octetMp4.status === 201
      && /\.mp4$/.test(octetMp4.json.url) && octetMp4.json.mime === 'video/mp4',
      JSON.stringify(octetMp4.json));
    const octetM4a = await api('POST', '/api/upload', {
      token: aTok, raw: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32]),
      contentType: 'application/octet-stream',
    });
    check('octet-stream M4A (ftypM4A) sniffed -> .m4a', octetM4a.status === 201
      && /\.m4a$/.test(octetM4a.json.url) && octetM4a.json.mime === 'audio/mp4',
      JSON.stringify(octetM4a.json));
    const extHint = await api('POST', '/api/upload?ext=mp3', {
      token: aTok, raw: Buffer.from([1, 2, 3, 4, 5]), contentType: 'application/octet-stream',
    });
    check('?ext=mp3 hint accepted for unknown bytes', extHint.status === 201
      && /\.mp3$/.test(extHint.json.url) && extHint.json.mime === 'audio/mpeg',
      JSON.stringify(extHint.json));
    const headerHint = await api('POST', '/api/upload', {
      token: aTok, raw: Buffer.from([9, 9, 9, 9]), contentType: 'application/octet-stream',
      headers: { 'X-File-Ext': 'webp' },
    });
    check('X-File-Ext header hint accepted', headerHint.status === 201
      && /\.webp$/.test(headerHint.json.url), JSON.stringify(headerHint.json));
    const unknownOctet = await api('POST', '/api/upload', {
      token: aTok, raw: Buffer.from('definitely not media'), contentType: 'application/octet-stream',
    });
    check('unknown octet-stream rejected 415', unknownOctet.status === 415);

    /* ---- v1.2.0: profile links + statusText ---- */
    const profLinks = await api('PATCH', '/api/me', {
      token: aTok,
      body: {
        links: [
          { label: 'Website', url: 'https://example.com' },
          { label: 'Bad', url: 'javascript:alert(1)' },
          { url: 'https://beratech.example' },
        ],
        statusText: 'Building BeraChat',
      },
    });
    check('PATCH links + statusText (bad url dropped)', profLinks.status === 200
      && profLinks.json.user.links.length === 2
      && profLinks.json.user.links[0].label === 'Website'
      && profLinks.json.user.statusText === 'Building BeraChat',
      JSON.stringify(profLinks.json.user));
    const searchAlice3 = await api('GET', '/api/users/search?q=alice', { token: bTok });
    const aliceLinks = searchAlice3.json.users.find((u) => u.id === aId);
    check('links/statusText visible on publicUser', aliceLinks.links.length === 2
      && aliceLinks.statusText === 'Building BeraChat');

    /* ---- v1.2.0: favourite chats ---- */
    const fav = await api('POST', `/api/chats/${dmId}/favourite`, { token: bTok, body: { favourite: true } });
    check('favourite chat on', fav.status === 200 && fav.json.favourite === true);
    const bobChatsFav = await api('GET', '/api/chats', { token: bTok });
    check('GET /api/chats favourite flag', bobChatsFav.json.chats.find((c) => c.id === dmId).favourite === true);
    const aliceChatsFav = await api('GET', '/api/chats', { token: aTok });
    check('favourite is per-user', aliceChatsFav.json.chats.find((c) => c.id === dmId).favourite === false);

    /* ---- v1.2.0: read-all ---- */
    await api('POST', `/api/chats/${dmId}/messages`, {
      token: bTok, body: { type: 'text', body: 'Unread for alice' },
    });
    const aliceBefore = await api('GET', '/api/chats', { token: aTok });
    check('alice has unread before read-all',
      aliceBefore.json.chats.find((c) => c.id === dmId).unreadCount >= 1);
    const readAll = await api('POST', '/api/chats/read-all', { token: aTok, body: {} });
    check('POST /api/chats/read-all ok', readAll.status === 200 && readAll.json.ok === true,
      JSON.stringify(readAll.json));
    const aliceAfter = await api('GET', '/api/chats', { token: aTok });
    check('all unread cleared by read-all',
      aliceAfter.json.chats.every((c) => c.unreadCount === 0),
      JSON.stringify(aliceAfter.json.chats.map((c) => c.unreadCount)));

    /* ---- v1.2.0: communities ---- */
    const comm = await api('POST', '/api/communities', {
      token: aTok, body: { name: 'Bera Tech', description: 'Builders' },
    });
    check('create community + announcement group', comm.status === 201
      && comm.json.community.name === 'Bera Tech'
      && comm.json.community.joined === true
      && comm.json.community.role === 'admin'
      && comm.json.community.memberCount === 1
      && comm.json.community.groupCount === 1
      && comm.json.community.groups[0].announcement === true
      && !!comm.json.community.announcementChatId, JSON.stringify(comm.json));
    const commId = comm.json.community.id;
    const bobCommList = await api('GET', '/api/communities', { token: bTok });
    const bobSeesComm = bobCommList.json.communities.find((c) => c.id === commId);
    check('community discoverable, not joined', !!bobSeesComm && bobSeesComm.joined === false
      && bobSeesComm.memberCount === 1 && bobSeesComm.groupCount === 1);
    const bobJoin = await api('POST', `/api/communities/${commId}/join`, { token: bTok, body: {} });
    check('join community (memberCount 2)', bobJoin.status === 200
      && bobJoin.json.community.joined === true
      && bobJoin.json.community.memberCount === 2
      && bobJoin.json.community.members.length === 2, JSON.stringify(bobJoin.json.community));
    const bobChatsComm = await api('GET', '/api/chats', { token: bTok });
    check('joining community joins announcement group',
      bobChatsComm.json.chats.some((c) => c.id === comm.json.community.announcementChatId
        && c.communityId === commId && c.announcement === true));
    const commGroup = await api('POST', `/api/communities/${commId}/groups`, {
      token: aTok, body: { name: 'General Chat' },
    });
    check('create group inside community (members added)', commGroup.status === 201
      && commGroup.json.chat.type === 'group'
      && commGroup.json.chat.communityId === commId
      && commGroup.json.chat.memberCount === 2
      && commGroup.json.community.groupCount === 2, JSON.stringify(commGroup.json));
    const bobOwnGroup = await api('POST', '/api/groups', {
      token: bTok, body: { name: 'Bob Group', memberIds: [] },
    });
    const attach = await api('POST', `/api/communities/${commId}/groups`, {
      token: bTok, body: { groupId: bobOwnGroup.json.chat.id },
    });
    check('attach existing group I admin', attach.status === 200
      && attach.json.chat.communityId === commId
      && attach.json.community.groupCount === 3, JSON.stringify(attach.json));
    const attachBad = await api('POST', `/api/communities/${commId}/groups`, {
      token: cTok, body: { groupId: commGroup.json.chat.id },
    });
    check('non-member cannot attach group 403', attachBad.status === 403);
    const commDetail = await api('GET', `/api/communities/${commId}`, { token: bTok });
    check('community detail groups + members', commDetail.status === 200
      && commDetail.json.community.groups.length === 3
      && commDetail.json.community.groups.every((g) => g.chatId && g.title)
      && commDetail.json.community.members.length === 2);

    /* ---- v1.2.0: linked devices + pair code ---- */
    const aliceLogin2 = await api('POST', '/api/login', {
      body: { username: 'alice', password: 'alicepass', deviceName: 'Alice Phone' },
    });
    check('login records device', aliceLogin2.status === 200
      && aliceLogin2.json.device && aliceLogin2.json.device.name === 'Alice Phone');
    const devices1 = await api('GET', '/api/devices', { token: aliceLogin2.json.token });
    check('GET /api/devices lists sessions + current flag', devices1.status === 200
      && devices1.json.devices.length >= 2
      && devices1.json.devices.some((d) => d.name === 'Alice Phone' && d.current === true)
      && devices1.json.devices.every((d) => d.createdAt && d.lastActive),
      JSON.stringify(devices1.json));
    const pair = await api('POST', '/api/devices/pair-code', { token: aTok, body: {} });
    check('pair-code shape XXXX-XXXX + expiry', pair.status === 201
      && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(pair.json.code)
      && new Date(pair.json.expiresAt) > new Date(), JSON.stringify(pair.json));
    const linked = await api('POST', '/api/auth/link', {
      body: { code: pair.json.code, deviceName: 'Alice Tablet' },
    });
    check('link device with pair code', linked.status === 200 && !!linked.json.token
      && linked.json.user.id === aId && linked.json.device.name === 'Alice Tablet',
      JSON.stringify(linked.json));
    const tabletMe = await api('GET', '/api/me', { token: linked.json.token });
    check('linked device token works', tabletMe.status === 200 && tabletMe.json.user.id === aId);
    const pairReuse = await api('POST', '/api/auth/link', {
      body: { code: pair.json.code, deviceName: 'Copycat' },
    });
    check('pair code is single-use 401', pairReuse.status === 401);
    const pairBad = await api('POST', '/api/auth/link', { body: { code: 'ZZZZ-ZZZZ' } });
    check('bad pair code 401', pairBad.status === 401);
    const devices2 = await api('GET', '/api/devices', { token: aTok });
    const tablet = devices2.json.devices.find((d) => d.name === 'Alice Tablet');
    check('linked device listed', !!tablet);
    const revoke = await api('DELETE', `/api/devices/${tablet.id}`, { token: aTok });
    check('revoke linked device', revoke.status === 200 && revoke.json.ok === true);
    const tabletMe2 = await api('GET', '/api/me', { token: linked.json.token });
    check('revoked device token rejected 401', tabletMe2.status === 401);
    const devices3 = await api('GET', '/api/devices', { token: aTok });
    check('revoked device no longer listed', !devices3.json.devices.some((d) => d.id === tablet.id));
    // v1.4.2: rename device + Bera AI open endpoint (idempotent seed)
    const myDevice = devices3.json.devices[0];
    const renamed = await api('PATCH', `/api/devices/${myDevice.id}`, { token: aTok, body: { name: 'Bera Galaxy A06' } });
    check('rename device', renamed.status === 200 && renamed.json.device.name === 'Bera Galaxy A06', JSON.stringify(renamed.json));
    const aiOpen = await api('POST', '/api/bera-ai/open', { token: aTok, body: {} });
    check('bera-ai/open returns AI DM', aiOpen.status === 200 && aiOpen.json.chat.peer.username === 'beraai', JSON.stringify(aiOpen.json));
    const aiOpen2 = await api('POST', '/api/bera-ai/open', { token: aTok, body: {} });
    check('bera-ai/open idempotent (same DM)', aiOpen2.json.chat.id === aiOpen.json.chat.id);
    const sync1 = await api('POST', '/api/contacts/sync', { token: aTok, body: { contacts: [{ name: 'Bob', phone: '+254700000002' }, { name: 'Nobody', phone: '+254799999999' }] } });
    check('contacts sync stores hashed + matches', sync1.status === 200 && sync1.json.synced >= 2, JSON.stringify(sync1.json));
    const cSettings = await api('GET', '/api/contacts/settings', { token: aTok });
    check('contact settings default save on + blocked list', cSettings.status === 200 && cSettings.json.settings.saveContacts === true && Array.isArray(cSettings.json.blocked));
    const cOff = await api('PUT', '/api/contacts/settings', { token: aTok, body: { saveContacts: false } });
    check('contact settings toggle off', cOff.json.settings.saveContacts === false);
    await api('PUT', '/api/contacts/settings', { token: aTok, body: { saveContacts: true } });
    // Legacy token (no sid) still valid — hand-signed with the test secret.
    const legacyHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const legacyPayload = Buffer.from(JSON.stringify({
      sub: aId, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString('base64url');
    const legacySig = crypto.createHmac('sha256', 'test-secret')
      .update(`${legacyHeader}.${legacyPayload}`).digest('base64url');
    const legacyMe = await api('GET', '/api/me', { token: `${legacyHeader}.${legacyPayload}.${legacySig}` });
    check('legacy token without session still valid', legacyMe.status === 200);

    /* ---- v1.2.0: events ---- */
    const startsAt = new Date(Date.now() + 86400000).toISOString();
    const event = await api('POST', '/api/events', {
      token: aTok, body: { title: 'Launch Party', description: 'BeraChat v1.2', startsAt, chatId: dmId },
    });
    check('create event', event.status === 201 && event.json.event.title === 'Launch Party'
      && event.json.event.chatId === dmId, JSON.stringify(event.json));
    const eventId = event.json.event.id;
    const bobEvents = await api('GET', '/api/events', { token: bTok });
    check('chat member sees event', bobEvents.json.events.some((e) => e.id === eventId));
    const carolEvents = await api('GET', '/api/events', { token: cTok });
    check('non-member does not see event', !carolEvents.json.events.some((e) => e.id === eventId));
    const rsvp = await api('POST', `/api/events/${eventId}/rsvp`, { token: bTok, body: { status: 'going' } });
    check('rsvp going + counts', rsvp.status === 200 && rsvp.json.event.myRsvp === 'going'
      && rsvp.json.event.rsvpCounts.going === 1, JSON.stringify(rsvp.json));
    const rsvpBad = await api('POST', `/api/events/${eventId}/rsvp`, { token: bTok, body: { status: 'sure' } });
    check('bad rsvp status 400', rsvpBad.status === 400);
    const rsvpCarol = await api('POST', `/api/events/${eventId}/rsvp`, { token: cTok, body: { status: 'going' } });
    check('uninvited rsvp 403', rsvpCarol.status === 403);

    /* ---- v1.2.0: call links + log ---- */
    const callLink = await api('POST', '/api/calls/link', { token: aTok, body: { type: 'video' } });
    check('call link', callLink.status === 201 && !!callLink.json.code
      && callLink.json.url === `berachat://call/${callLink.json.code}`
      && callLink.json.type === 'video', JSON.stringify(callLink.json));
    const callLog = await api('POST', '/api/calls/log', {
      token: aTok,
      body: { peerId: bId, type: 'video', direction: 'outgoing', status: 'completed', durationSec: 125 },
    });
    check('call log create', callLog.status === 201 && callLog.json.call.durationSec === 125
      && callLog.json.call.peer && callLog.json.call.peer.id === bId, JSON.stringify(callLog.json));
    const callList = await api('GET', '/api/calls', { token: aTok });
    check('call log list', callList.status === 200 && callList.json.calls.length === 1
      && callList.json.calls[0].peerId === bId);
    const bobCalls = await api('GET', '/api/calls', { token: bTok });
    check('call log is per-user', bobCalls.json.calls.length === 0);

    /* ---- v1.2.0: lists ---- */
    const list = await api('POST', '/api/lists', {
      token: bTok, body: { name: 'Work', chatIds: [dmId, 'not-a-chat'] },
    });
    check('create list (non-member chats filtered)', list.status === 201
      && list.json.list.name === 'Work'
      && list.json.list.chatIds.length === 1
      && list.json.list.chats[0].id === dmId, JSON.stringify(list.json));
    const lists = await api('GET', '/api/lists', { token: bTok });
    const favList = lists.json.lists.find((l) => l.id === 'favourites');
    check('lists include built-in Favourites + custom', !!favList && favList.system === true
      && favList.chatIds.includes(dmId)
      && lists.json.lists.some((l) => l.id === list.json.list.id), JSON.stringify(lists.json));
    const delFavList = await api('DELETE', '/api/lists/favourites', { token: bTok });
    check('Favourites list cannot be deleted 400', delFavList.status === 400);
    const delListOther = await api('DELETE', `/api/lists/${list.json.list.id}`, { token: aTok });
    check('non-owner delete list 404', delListOther.status === 404);
    const delList = await api('DELETE', `/api/lists/${list.json.list.id}`, { token: bTok });
    check('delete own list', delList.status === 200 && delList.json.ok === true);
    const unfav = await api('POST', `/api/chats/${dmId}/favourite`, { token: bTok, body: { favourite: false } });
    check('unfavourite chat', unfav.status === 200 && unfav.json.favourite === false);

    /* ---- speed: pagination + chats payload ---- */
    const page1 = await api('GET', `/api/chats/${dmId}/messages?limit=2`, { token: aTok });
    check('messages pagination limit=2 (latest page)', page1.status === 200
      && page1.json.messages.length === 2, JSON.stringify(page1.json.messages.length));
    const page2 = await api('GET',
      `/api/chats/${dmId}/messages?limit=2&before=${encodeURIComponent(page1.json.messages[0].createdAt)}`,
      { token: aTok });
    check('messages pagination before= cursor', page2.status === 200
      && page2.json.messages.length >= 1
      && page2.json.messages.every((m) => m.createdAt < page1.json.messages[0].createdAt),
      JSON.stringify(page2.json.messages.map((m) => m.createdAt)));
    const chatsPayload = await api('GET', '/api/chats', { token: aTok });
    check('chats payload: lastMessage only, no message arrays',
      chatsPayload.json.chats.every((c) => !('messages' in c)
        && (c.lastMessage === null || typeof c.lastMessage === 'object')));
    check('pagination hasMore/nextBefore', page1.json.hasMore === true && !!page1.json.nextBefore);
    const gzipRes = await fetch(`${BASE}/api/chats`, {
      headers: { Authorization: `Bearer ${aTok}`, 'Accept-Encoding': 'gzip' },
    });
    const gzipBody = await gzipRes.json();
    check('gzip JSON when accepted', gzipRes.headers.get('content-encoding') === 'gzip'
      && Array.isArray(gzipBody.chats), gzipRes.headers.get('content-encoding'));
    const rangeRes = await fetch(BASE + octetJpeg.json.url, { headers: { Range: 'bytes=0-3' } });
    check('media range request 206 + cache headers', rangeRes.status === 206
      && (await rangeRes.arrayBuffer()).byteLength === 4
      && /immutable/.test(rangeRes.headers.get('cache-control') || '')
      && !!rangeRes.headers.get('etag'),
      `${rangeRes.status} ${rangeRes.headers.get('cache-control')}`);

    /* video upload (for video status) */
    const vidUpload = await api('POST', '/api/upload', {
      token: aTok, raw: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]), contentType: 'video/mp4',
    });
    check('upload video returns /media URL', vidUpload.status === 201
      && /^\/media\/.+\.mp4$/.test(vidUpload.json.url), JSON.stringify(vidUpload.json));

    /* archive / mute / block */
    const state = await api('POST', `/api/chats/${dmId}/state`, { token: aTok, body: { archived: true, muted: true } });
    check('archive+mute state', state.status === 200 && state.json.archived === true && state.json.muted === true);
    const block = await api('POST', `/api/users/${bId}/block`, { token: aTok, body: {} });
    check('block user', block.status === 200 && block.json.blocked === true);
    const blockedMsg = await api('POST', `/api/chats/${dmId}/messages`, {
      token: bTok, body: { type: 'text', body: 'still there?' },
    });
    check('blocked user cannot DM 403', blockedMsg.status === 403);
    const unblock = await api('POST', `/api/users/${bId}/block`, { token: aTok, body: { blocked: false } });
    check('unblock user', unblock.status === 200 && unblock.json.blocked === false);

    /* auth guard */
    const noAuth = await api('GET', '/api/me');
    check('unauthenticated 401', noAuth.status === 401);

    /* presence offline */
    bWs.ws.close();
    const offline = await aWs.waitFor((e) => e.type === 'presence' && e.userId === bId && e.online === false)
      .catch(() => null);
    check('presence offline + lastSeen', !!offline && !!offline.lastSeenAt);
    aWs.ws.close();
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    if (!child.killed) child.kill('SIGKILL');
  }

  /* ---- Bera AI Groq brain (mock Groq via GROQ_BASE_URL) ---- */
  {
    let groqMode = 'ok';
    const groqRequests = [];
    const mock = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch { /* ignore */ }
        groqRequests.push({ url: req.url, auth: req.headers.authorization, body });
        if (groqMode !== 'ok') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'mock failure' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Mock Groq answer: 4' } }],
        }));
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    const mockPort = mock.address().port;
    const GROQ_PORT = PORT + 1;
    const GBASE = `http://127.0.0.1:${GROQ_PORT}`;
    const genv = {
      ...process.env, PORT: String(GROQ_PORT), TOKEN_SECRET: 'test-secret',
      GROQ_API_KEY: 'test-groq-key',
      GROQ_BASE_URL: `http://127.0.0.1:${mockPort}/openai/v1`,
    };
    delete genv.DATABASE_URL;
    delete genv.GROQ_MODEL;
    delete genv.CASPER_API_URL;
    delete genv.CASPER_API_KEY;
    const gchild = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: genv, stdio: ['ignore', 'pipe', 'pipe'] });
    let glog = '';
    gchild.stdout.on('data', (d) => { glog += d; });
    gchild.stderr.on('data', (d) => { glog += d; });
    try {
      let gHealthy = false;
      for (let i = 0; i < 50; i++) {
        try {
          const r = await apiAt(GBASE, 'GET', '/health');
          if (r.status === 200 && r.json.ok) { gHealthy = true; break; }
        } catch { /* not up yet */ }
        await sleep(200);
      }
      check('groq-mode server healthy', gHealthy, glog);
      const dave = await apiAt(GBASE, 'POST', '/api/register', {
        body: { username: 'dave', password: 'davepass', phone: '254700000004', name: 'Dave D' },
      });
      const dTok = dave.json.token;
      const dChats = await apiAt(GBASE, 'GET', '/api/chats', { token: dTok });
      const dAiDm = dChats.json.chats.find((c) => c.type === 'dm' && c.peer && c.peer.username === 'beraai');
      await apiAt(GBASE, 'POST', `/api/chats/${dAiDm.id}/messages`, {
        token: dTok, body: { type: 'text', body: 'What is 2+2?' },
      });
      let groqAnswer = null;
      for (let i = 0; i < 25 && !groqAnswer; i++) {
        await sleep(200);
        const msgs = await apiAt(GBASE, 'GET', `/api/chats/${dAiDm.id}/messages`, { token: dTok });
        groqAnswer = msgs.json.messages.find((m) => m.body === 'Mock Groq answer: 4');
      }
      check('Bera AI answers via Groq when key set', !!groqAnswer, glog);
      const greq = groqRequests[groqRequests.length - 1] || {};
      check('Groq request: endpoint + bearer key + default model',
        greq.url === '/openai/v1/chat/completions'
        && greq.auth === 'Bearer test-groq-key'
        && greq.body && greq.body.model === 'openai/gpt-oss-120b',
        JSON.stringify({ url: greq.url, model: greq.body && greq.body.model }));
      check('Groq request: system prompt + history with user question',
        !!(greq.body && Array.isArray(greq.body.messages)
          && greq.body.messages[0].role === 'system'
          && /Bera AI/.test(greq.body.messages[0].content)
          && greq.body.messages.some((m) => m.role === 'user' && m.content === 'What is 2+2?')),
        JSON.stringify(greq.body && greq.body.messages));
      check('Groq key never logged', !glog.includes('test-groq-key'));

      groqMode = 'fail';
      await apiAt(GBASE, 'POST', `/api/chats/${dAiDm.id}/messages`, {
        token: dTok, body: { type: 'text', body: 'Are you still there?' },
      });
      let fallback = null;
      for (let i = 0; i < 25 && !fallback; i++) {
        await sleep(200);
        const msgs = await apiAt(GBASE, 'GET', `/api/chats/${dAiDm.id}/messages`, { token: dTok });
        fallback = msgs.json.messages.find((m) => /isn't connected/.test(m.body || ''));
      }
      check('Groq failure falls back to canned reply', !!fallback);
    } finally {
      gchild.kill('SIGTERM');
      await sleep(300);
      if (!gchild.killed) gchild.kill('SIGKILL');
      mock.close();
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
