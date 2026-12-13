# BeraChat Server

Backend for BeraChat: REST + WebSocket chat with DMs, groups, channels,
saved messages, reactions, typing, presence, read/delivered ticks, media
uploads, and a seeded **Bera AI** system user (`@beraai`).

- Node 20+, plain JavaScript (CommonJS)
- Dependencies: `ws`, `pg` only
- Passwords hashed with `crypto.scrypt`; auth tokens are JWT-like
  HMAC-SHA256 tokens signed manually (no extra deps)
- Storage: Neon/Postgres in an isolated `berachat` schema when
  `DATABASE_URL` is set; otherwise an in-memory store with the same
  interface (local testing only — data is lost on restart)

## Run locally

```bash
cd server
npm install
npm start            # listens on 0.0.0.0:$PORT (default 3000)
npm test             # end-to-end test against the in-memory store
```

Without `DATABASE_URL` the server uses the in-memory store, which is
enough to try the API and run the tests.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No (default `3000`) | Port to bind on `0.0.0.0` |
| `DATABASE_URL` | For production | Neon/Postgres connection string. On boot the server creates the `berachat` schema and tables if they don't exist. Without it, in-memory fallback. |
| `TOKEN_SECRET` | **Yes in production** | Secret used to sign auth tokens (HMAC-SHA256). If unset, a dev default is used — never ship that. `JWT_SECRET` is accepted as an alias. |
| `GROQ_API_KEY` | No | Bera AI's brain. When set, replies come from Groq chat completions (system prompt + last ~10 DM messages). Never logged. |
| `GROQ_MODEL` | No (default `llama-3.3-70b-versatile`) | Groq model name. |
| `GROQ_BASE_URL` | No (default `https://api.groq.com/openai/v1`) | Groq API base; `/chat/completions` is appended. Override for tests/mocks. |
| `CASPER_API_URL` | No | Casper fallback endpoint for Bera AI replies (used when Groq is unset or fails). The server POSTs `{message, prompt, username}` as JSON and accepts `reply` / `response` / `message` / `data.reply` / OpenAI-style `choices[0].message.content` in the response. |
| `CASPER_API_KEY` | No | Sent as `Authorization: Bearer <key>` to the Casper endpoint. |

Brain ladder: Groq → Casper → canned. If neither is configured (or both
calls fail), Bera AI replies with an
honest canned message saying its AI brain isn't connected yet — it never
pretends to have answered.

Never commit real values for these variables; set them in the host's
environment settings.

## API summary

Auth: `Authorization: Bearer <token>` on everything except
`/health`, `/media/*`, `/api/register`, `/api/login`.
CORS is `*` on all responses.

| Method & path | Body / notes |
| --- | --- |
| `GET /health` | `{ok, service, store, time}` |
| `POST /api/register` | `{username, password, phone, name}` — username + phone unique. Auto-creates Saved Messages chat and a Bera AI welcome DM. Returns `{token, user}` |
| `POST /api/login` | `{username, password}` (username or phone) → `{token, user}` |
| `GET /api/me` | Current user |
| `PATCH /api/me` | `{name, about, photoUrl}` |
| `POST /api/contacts/discover` | `{phones: [...]}` → `{users}` registered matches (phones normalized to digits) |
| `GET /api/users/search?q=` | Search by username/name |
| `POST /api/chats` | `{userId}` — 1-1 DM, idempotent (same chat returned) |
| `POST /api/groups` | `{name, memberIds}` |
| `POST /api/channels` | `{name, description}` — only owner/admins can post |
| `GET /api/chats` | Chat list with last message + unread count, newest first |
| `GET /api/chats/:id/messages?limit=&before=` | History, oldest → newest |
| `POST /api/chats/:id/messages` | `{type: text\|image\|audio, body, mediaUrl, replyToId}` |
| `PATCH /api/messages/:id` | Edit own message `{body}` |
| `DELETE /api/messages/:id` | Delete own message for everyone |
| `POST /api/messages/:id/react` | `{emoji}` — same emoji again toggles off |
| `POST /api/chats/:id/read` | Mark read (broadcasts read tick) |
| `POST /api/chats/:id/join` | Join a group / subscribe to a channel |
| `POST /api/chats/:id/state` | `{archived, muted}` |
| `POST /api/users/:id/block` | `{blocked: true\|false}` (default true) |
| `POST /api/upload` | Raw body, `Content-Type: image/*` or `audio/*`, max 25 MB → `{url: "/media/<file>"}` |
| `GET /media/<file>` | Serves an uploaded file from `server/uploads/` |

### WebSocket

Connect to `/ws?token=<token>`. Server → client events:

- `connected` `{userId}`
- `message:new` `{chatId, message}`
- `message:edit` `{chatId, message}`
- `message:delete` `{chatId, messageId, message}`
- `message:react` `{chatId, messageId, reactions}`
- `message:delivered` `{chatId, messageId, deliveredTo}` (to the sender)
- `message:read` `{chatId, userId, readAt}`
- `typing` `{chatId, userId, typing}`
- `presence` `{userId, online, lastSeenAt}`

Client → server: `{type: "typing", chatId, typing}`,
`{type: "read", chatId}`, `{type: "ping"}`.

Events are broadcast to the members of the relevant chat.

## Database

With `DATABASE_URL` set, boot creates (if missing) the isolated
`berachat` schema with tables: `users`, `chats`
(`type` = `dm`/`group`/`channel`/`saved`), `chat_members`
(`role`, `archived`, `muted`, `last_read_at`), `messages`
(`reply_to_id`, `edited_at`, `deleted`), `reactions`, `blocks`.
Nothing outside the `berachat` schema is touched, so it can share a Neon
database with other apps.

Uploaded media is stored on disk under `server/uploads/` and served at
`/media/<file>`. Note: on hosts with ephemeral filesystems, uploads are
lost on redeploy/restart — move to object storage before relying on them.

## Deploy on BeraHost

1. Push this repo to GitHub as a **public** repo (BeraHost clones public
   repos; it has no GitHub account connected for private ones).
   The server lives in the `server/` folder — if BeraHost asks for a root
   directory / start command, point it at `server` with start command
   `npm start` (install runs automatically from `package.json`).
   Do **not** name any folder `public/`, `dist/`, `build/` or `out/` —
   BeraHost treats those as static-only sites.
2. Create a new **web app** deployment on BeraHost from that repo.
   The server binds `0.0.0.0` on `$PORT`, as BeraHost expects.
3. Set environment variables on the deployment (type them in the
   dashboard yourself — never paste secrets into chat):
   - `DATABASE_URL` — your Neon connection string
   - `TOKEN_SECRET` — a long random string
   - `CASPER_API_URL` / `CASPER_API_KEY` — optional, for live Bera AI replies
4. Deploy, then check `https://<your-deployment>/health` returns
   `{"ok":true,...,"store":"postgres"}`. If `store` says `memory`,
   `DATABASE_URL` isn't reaching the app.
5. Point the BeraChat app at the deployment URL for REST and
   `wss://<your-deployment>/ws?token=...` for WebSocket.
   Note BeraHost serves sites under a path prefix (`/web/<slug>/...`) in
   some setups — if so, the app base URL must include that prefix, and
   `/media/...` URLs returned by upload are relative to the server root.

## Files

- `server.js` — HTTP routes, WebSocket, auth, Bera AI, uploads
- `store.js` — storage layer: Postgres (`berachat` schema) + in-memory
  implementations behind one interface
- `test.js` — end-to-end test (`npm test`), spawns the server in-memory
- `uploads/` — uploaded media (git-ignored)
