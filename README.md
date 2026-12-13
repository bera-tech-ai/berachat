# BeraChat

WhatsApp-style messaging with Telegram extras: chats, groups, channels,
usernames, reactions, voice notes, ticks, typing, presence.

- `app/` — Expo React Native Android app (package `space.beratech.berachat`)
- `server/` — Node REST + WebSocket backend (Neon Postgres `berachat` schema)

## Make it live
1. Deploy `server/` on BeraHost (web app from this repo, start command `node server/server.js` or root `npm start`).
2. Set env vars: `DATABASE_URL` (Neon), `BERACHAT_SECRET` (long random string), `PORT` if required by host.
3. In the app, set Server URL (login screen → Server settings) to the deployed server URL.
