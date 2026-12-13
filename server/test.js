'use strict';
/**
 * BeraChat end-to-end test.
 * Spawns the server with the in-memory store (no DATABASE_URL), then:
 * register 2 users, discover contacts, DM via REST, WebSocket receives the
 * message, group + channel post, edit/delete/react, read ticks, typing,
 * presence, upload, saved messages + Bera AI welcome/reply, archive/mute/block.
 * Exit code 0 = all passed.
 */
const { spawn } = require('child_process');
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

async function api(method, pathName, { token, body, raw, contentType } = {}) {
  const res = await fetch(BASE + pathName, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(contentType ? { 'Content-Type': contentType } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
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

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
