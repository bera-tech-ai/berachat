'use strict';
/* Offline-first harness: queue while unreachable, flush on reconnect,
   idempotent retry (no duplicates), merge/backoff/network detection. */
const { spawn } = require('child_process');
const path = require('path');

let passed = 0; let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ok - ${name}`); }
  else { failed++; console.log(`  FAIL - ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const off = await import(path.join(__dirname, '..', 'app', 'offline.js'));
  check('network error detected', off.isNetworkError(new Error('Network request failed')));
  check('503 is network', off.isNetworkError(Object.assign(new Error('x'), { network: true })));
  check('401 not network', !off.isNetworkError(new Error('Unauthorized 401')));
  check('backoff grows and caps', off.backoffDelay(0) === 1000 && off.backoffDelay(3) === 8000 && off.backoffDelay(99) === 30000);
  const merged = off.mergeMessages(
    [{ id: 'a', createdAt: '2026-01-01T00:00:00Z' }, { id: 'local-1', clientMsgId: 'local-1', createdAt: '2026-01-01T00:01:00Z' }],
    [{ id: 'local-1', clientMsgId: 'local-1', createdAt: '2026-01-01T00:01:00Z', status: 'pending' },
     { id: 'local-2', clientMsgId: 'local-2', createdAt: '2026-01-01T00:02:00Z', status: 'pending' }],
  );
  check('merge dedupes sent, keeps pending', merged.length === 3 && merged[2].id === 'local-2');
  let q = off.enqueueOutbox([], { id: 'x' });
  q = off.enqueueOutbox(q, { id: 'x' });
  check('enqueue dedupes', q.length === 1);

  // Spawn server (in-memory).
  const PORT = 3461;
  const BASE = `http://127.0.0.1:${PORT}`;
  const proc = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '', TOKEN_SECRET: 'offline-test-secret' },
    stdio: 'ignore',
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(`${BASE}/health`); if (r.ok) break; } catch { /* wait */ }
      await sleep(200);
    }
    const reg = await (await fetch(`${BASE}/api/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'offlinetester', password: 'secret123', phone: '0712345678', name: 'Offline Tester' }),
    })).json();
    check('registered', !!reg.token);
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };
    const open = await (await fetch(`${BASE}/api/bera-ai/open`, { method: 'POST', headers: auth, body: '{}' })).json();
    const chatId = (open.chat || open).id;
    check('bera ai chat opens', !!chatId);

    // Simulate offline: queue 2 messages, flush against a dead port fails
    // as network error and keeps the queue; then flush live in order.
    let queue = [];
    for (const body of ['offline one', 'offline two']) {
      const id = off.localId();
      queue = off.enqueueOutbox(queue, { id, chatId, payload: { type: 'text', body } });
    }
    async function flush(base) {
      while (queue.length) {
        const item = queue[0];
        try {
          const res = await fetch(`${base}/api/chats/${item.chatId}/messages`, {
            method: 'POST', headers: auth,
            body: JSON.stringify({ ...item.payload, clientMsgId: item.id }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          await res.json();
          queue = queue.filter((x) => x.id !== item.id);
        } catch (e) {
          if (off.isNetworkError(e) || /fetch failed/.test(String(e.message))) return false;
          throw e;
        }
      }
      return true;
    }
    const offlineFlush = await flush('http://127.0.0.1:9');
    check('offline flush keeps queue', offlineFlush === false && queue.length === 2);
    const firstId = queue[0].id;
    const onlineFlush = await flush(BASE);
    check('reconnect flush sends all', onlineFlush === true && queue.length === 0);

    // Retry same clientMsgId (lost response) must not duplicate.
    const retry = await (await fetch(`${BASE}/api/chats/${chatId}/messages`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ type: 'text', body: 'offline one', clientMsgId: firstId }),
    })).json();
    check('retry returns same message', (retry.message || retry).id === firstId);
    const msgs = await (await fetch(`${BASE}/api/chats/${chatId}/messages`, { headers: auth })).json();
    const mine = (msgs.messages || []).filter((m) => m.body === 'offline one');
    check('no duplicate after retry', mine.length === 1, `count=${mine.length}`);
    const bodies = (msgs.messages || []).map((m) => m.body);
    check('order preserved', bodies.indexOf('offline one') < bodies.indexOf('offline two'));
  } finally {
    proc.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
