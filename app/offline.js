// Offline-first helpers (pure, unit-tested in server/offline-test.js).
export function isNetworkError(e) {
  if (!e) return false;
  if (e.network === true) return true;
  const m = String(e.message || e).toLowerCase();
  return /network request failed|failed to fetch|network error|timed out|timeout|abort|econn|socket|connection|offline|502|503|504|bad gateway|service unavailable|gateway timeout/.test(m)
    && !/unauthor|401|403|404|400/.test(m);
}
export function backoffDelay(attempt, base = 1000, cap = 30000) {
  return Math.min(cap, base * 2 ** Math.min(attempt, 6));
}
// Merge server messages with local pending (outbox) ones: server wins by id
// and by clientMsgId; pending keep their place at the end in queue order.
export function mergeMessages(serverMsgs, pendingMsgs) {
  const server = Array.isArray(serverMsgs) ? serverMsgs : [];
  const pending = Array.isArray(pendingMsgs) ? pendingMsgs : [];
  const ids = new Set(server.map((m) => String(m.id)));
  const clientIds = new Set(server.map((m) => m.clientMsgId).filter(Boolean).map(String));
  const extra = pending.filter((m) => !ids.has(String(m.id)) && !clientIds.has(String(m.clientMsgId || m.id)));
  return [...server, ...extra].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}
export function enqueueOutbox(queue, item) {
  const q = Array.isArray(queue) ? queue : [];
  if (q.some((x) => x.id === item.id)) return q;
  return [...q, item];
}
export function localId() {
  return 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
