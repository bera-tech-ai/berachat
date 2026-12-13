# BeraChat — Speed Audit (2026-12-13)

Scope: `app/App.js` (5,062 lines, 242 KB, single file), Expo SDK 57 / RN 0.86.3,
server `https://berahost-fbeiqtj7.manus.space/web/site-417bb0b41e6a14`.
No code was edited. Latency measured with curl from the VM (egress proxy in path;
phone-on-mobile-data numbers will differ, usually worse).

## TL;DR

1. **The server/platform floor is the #1 cost.** Even a 24-byte 401 takes ~0.55 s on a
   fresh connection; keep-alive floor is ~0.23 s. Authenticated `/api/chats` for a
   brand-new account with **2 chats** takes **0.92–1.12 s** fresh, ~0.50 s keep-alive.
   The app fires 4+ such requests at startup and a full chat-list refetch on almost
   every action, so perceived slowness is mostly request count × platform latency.
2. **Zero `React.memo` in the app**, and all live state (wsEvent, typing, presence)
   lives in the root `App` component with a fresh `ctx` object every render — every
   WebSocket event re-renders the whole tree, every keystroke re-renders every
   visible message bubble.
3. **44 MB APK is mostly universal-ABI native libs** (4 architectures ×
   Hermes + expo-video/CameraX/audio/image). Per-ABI split or AAB should cut it to
   roughly 15–20 MB. No `eas.json`, `android/`, or `gradle.properties` in the repo,
   so build config (R8/shrink/ABIs) is wherever the APK was built — not auditable here.
4. Startup is better than it looks: chat list and messages are cache-first from
   AsyncStorage. The waste is after first paint (sequential + duplicate refetches).

---

## 1. Server latency (measured)

Fresh connection per request (new TLS each time), 3–5 samples:

| Endpoint | Status | Total time | Size |
|---|---|---|---|
| `GET /health` | 200 | 0.58–1.01 s | 85 B |
| `GET /api/chats` (no auth) | 401 | 0.53–0.64 s | 24 B |
| `GET /api/me` (no auth) | 401 | 0.45–0.67 s (one 4.22 s outlier) | 24 B |
| `GET /api/status` (no auth) | 401 | 0.48–0.61 s | 24 B |
| `POST /api/register` (throwaway test acct) | 201 | 1.65 s | 784 B |
| `GET /api/chats` (auth, 2 chats) | 200 | **0.92–1.12 s** | 2,091 B |
| `GET /api/me` (auth) | 200 | 0.67–0.74 s | 376 B |
| `GET /api/status` (auth) | 200 | 0.85–1.06 s | 3,128 B |
| `GET /api/lists` (auth) | 200 | 0.59–0.73 s | 155 B |
| `GET /api/calls` (auth) | 200 | 0.56–0.96 s | 12 B |
| `GET /api/communities` (auth) | 200 | 0.89–1.11 s | 890 B |
| `GET /api/chats/:id/messages` (auth, 1 msg) | 200 | 0.77–0.80 s | 510 B |
| `POST /api/login` (wrong password) | 401 | 0.77 s | — |

Keep-alive (connection reused, the way RN `fetch` behaves after the first call):

- `/health` ×5: 0.74 s first, then **0.23–0.24 s** each.
- `/api/chats` (auth) ×5: 1.27 s first, then **0.49–0.53 s** each.
- TLS handshake alone: 0.18–0.21 s. DNS/connect negligible from VM.
- Startup trio (`/api/me` + `/api/chats` + `/api/status`): 1.42 s wall in parallel;
  sequential me→chats (the app's actual pattern) 1.37 s for just those two.

Reading: ~0.23 s is platform/proxy floor (Manus + Cloudflare in front of a
no-op health check). Auth adds a DB token lookup; `/api/chats` adds ~0.27 s over
floor even with 2 chats — see N+1 below. Payload sizes are small; this is latency,
not bandwidth. A real account with 50+ chats/groups will be materially slower on
`/api/chats` than the 2-chat test account.

### Server-side causes

- **N+1 in `GET /api/chats`** (`server.js:1197`, `serializeChat` at :233): per chat
  it runs `getMembers`, then `getUserById` **per member**, plus `lastMessage`,
  `getPinnedMessage`, `unreadCount` — ~5 + members queries per chat. `Promise.all`
  parallelises, but 50 chats ≈ 300+ queries against Neon through the pool.
  Fix: one SQL query (join memberships/chats/last message/unread) or at minimum
  batch member/user lookups. Biggest server win available.
- **Chat-list payload carries full `members[]` plus duplicated `peer`** (~1 KB/chat
  measured: 2,091 B for 2 chats). List rows only need peer (DM) or memberCount
  (group). Trimming `members` from the light payload cuts size and the per-member
  queries above. (Conversation screen can fetch full members on open.)
- **`/api/status` returns 3.1 KB / ~0.9 s for a fresh account** and is fetched at
  every startup whether or not the Updates tab is opened. Defer until tab focus,
  or fold into a bootstrap call (below). It also does a `getUserById` per status
  owner (small N+1).
- **Gzip**: `sendJson` gzips >1 KB when accepted, and the response did carry
  `Content-Encoding: gzip` — but the body arrived as plain JSON at full length
  (2,091 B), i.e. something in the proxy chain decompressed it (possibly our VM
  egress proxy). Verify from a phone/direct connection that gzip survives to the
  app; if the Manus/Cloudflare layer strips it, larger chat lists pay full size.
- No `Cache-Control`/ETag on API GETs (media uploads do have immutable caching —
  good). A short private cache or ETag/304 on `/api/chats` would help repeat loads,
  though the WS-driven refetch pattern (below) matters more.

## 2. Request pattern (client) — too many full refetches

- **Startup fires 4 requests**: `/api/me` → *then* `/api/chats` sequentially
  (`App.js:4558` — `refreshChats()` is called after awaiting `/api/me`), plus
  `/api/status` (effect on `refreshStatus`) and `/api/lists` (ChatsTab mount).
  Fix: fire me/chats/status in parallel, or one `GET /api/bootstrap`
  {me, chats, status, lists}. At ~0.5 s/request keep-alive this is the difference
  between ~0.5 s and ~1.4 s to fully fresh.
- **`refreshChats()` (full list) runs on**: every `message:new/edit/delete` WS
  event, opening a chat, popping back from any screen, sending, forwarding.
  One incoming message = full N+1 list query. Fix: patch the one chat row from
  the WS payload (it already contains the message); refetch only on reconnect.
- **`refreshStatus` identity depends on `viewedStatusIds`**, and an effect runs it
  on identity change — marking a status viewed triggers a full status refetch.
- **ChatsTab refetches `/api/lists` whenever `chats.length` changes** — i.e. after
  most refreshes above.
- **Tabs unmount on switch** (`tab === 'chats' && <ChatsTab/>` etc.), so every tab
  switch remounts and refetches (Calls, Communities, Updates all load on mount).
  Keep visited tabs mounted (display:none) or cache their data in root state.
- WS reconnect is fixed 3 s, no backoff/jitter, no heartbeat ping — a dropped
  socket on mobile data can sit dead until TCP timeout, then reconnect storms
  hit the same slow endpoints. Add ping + exponential backoff.

## 3. Re-render patterns

Counts in App.js: `useState` ×150, `useEffect` ×35, `useCallback` ×33,
`useMemo` ×6, **`React.memo` ×0**, inline `style={{…}}` ×256, inline arrow
handlers ×~195, `.map(` ×93, `ScrollView` ×29.

- **Root-state blast radius**: `wsEvent`, `typingUsers`, `presence`, `chats`,
  `statusData` all live in `App`; `ctx` is a new object literal every render
  (~:4870). Every WS event (typing, presence, ticks…) re-renders the entire
  mounted tree. With no memo anywhere, `ChatRow`, `Bubble`, `Avatar`, `UserRow`
  all re-render every time.
- **Conversation screen**: composer `text` state lives in the same component as
  the message FlatList → **every keystroke re-renders all visible bubbles**
  (plus `recordSecs` ticking every second while recording). Extract the composer
  into its own component; memo `Bubble`.
- **ChatsTab**: `list` is rebuilt (filter ×3 + sort) in the render body, not
  memoised; sort comparator calls `pinnedIds.includes` per comparison.
  New array identity each render also defeats FlatList diffing. `useMemo` it.
- **Inline `renderItem`/handlers** on all 10 FlatLists (`onPress={() => openChat(item)}`)
  — fine once rows are memoised with stable callbacks taking the item id.
- **FlatList config is actually good** and uniform: `windowSize={7}`,
  `initialNumToRender={12}`, `maxToRenderPerBatch={10}`, `removeClippedSubviews`
  on all 10 lists; chat list has `getItemLayout` (72 dp). Message list has no
  `getItemLayout` (variable heights — expected) and isn't `inverted`: it renders
  from the top then `scrollToEnd` on every `onContentSizeChange`, which causes
  visible jump/flicker on open and on each new message/image load. Inverted list
  (or `initialScrollIndex`) is the standard fix.
- `items`/`byId` in ConversationScreen are correctly memoised — good.
- Emoji/status/settings grids via ScrollView+map are small; not a problem.

Ranked client fixes: (1) memo `ChatRow`/`Bubble`/`Avatar`/`UserRow` + stable
callbacks; (2) split composer state out of ConversationScreen; (3) stop putting
`wsEvent` in root state — event emitter/subscription per screen, or at least
memoise `ctx` and pass narrow props; (4) memoise ChatsTab `list`;
(5) inverted message list.

## 4. Bundle / APK size (44 MB)

- Deps: expo 57, expo-video, expo-camera, expo-audio, expo-image,
  expo-image-picker, expo-contacts, expo-clipboard, react-native-svg,
  react-native-qrcode-svg, @expo/vector-icons (Ionicons **and**
  MaterialCommunityIcons — two icon fonts + glyph maps), async-storage.
- Native weight: expo-video (Media3/ExoPlayer), expo-camera (CameraX),
  expo-audio, expo-image (Glide) each ship `.so`/AARs **per ABI**. A universal
  APK carries arm64-v8a + armeabi-v7a + x86 + x86_64 — typically 55–70% of a
  44 MB universal APK is duplicate-ABI native code. Hermes engine itself is
  several MB per ABI. JS side is small: App.js is 242 KB source; assets total
  44 KB. This is not a JS-size problem.
- **No `eas.json`, `android/`, or `gradle.properties` in the repo** — so whether
  R8 minify/shrink-resources, Hermes, and ABI splits were on for the 44 MB build
  can't be verified from here. Expo SDK 57 defaults: Hermes on, New Architecture
  on. If the APK came from a default EAS/`expo run` release build, R8 is likely
  **off** unless enabled via `expo-build-properties`
  (`android.enableMinifyInReleaseBuilds`, `enableShrinkResourcesInReleaseBuilds`).
- Fixes ranked: (1) ship **AAB** (Play) or per-ABI APKs — arm64-only sideload APK
  is the single biggest cut (est. 44 MB → ~15–20 MB); drop x86/x86_64 at minimum
  (emulator-only). (2) Enable R8 minify + shrink resources. (3) Drop one icon
  font if feasible (MaterialCommunityIcons is used ~a dozen times vs Ionicons
  everywhere — replacing those with Ionicons equivalents removes a whole font).
  (4) Lazy-import camera/video/QR screens — doesn't shrink APK (native code is
  bundled regardless) but reduces startup JS parse/eval.
- Verify with `unzip -l app.apk | sort` / APK Analyzer before/after; don't guess
  which `.so` dominates.

## 5. Startup path

Good already:
- Chat list renders instantly from `berachat.chatsCache` (≤200 chats), messages
  from `berachat.msgs.<id>` (last 200) — cache-first, network behind. 
- 9 AsyncStorage reads at boot are parallel (`Promise.all`, :4462).
- Cache writes are debounced (500 ms chats / 400 ms messages).

Costs:
- **Spinner gate**: `if (!booted)` renders a bare `ActivityIndicator`, and there's
  no `expo-splash-screen` `preventAutoHideAsync` — splash hides, then spinner,
  then content. Hold the splash until `booted` for a single transition.
- 9 separate `getItem` calls → one `multiGet` (minor, but free).
- **All screens + camera/video/audio/contacts/QR/svg are top-level imports** in
  one 5,062-line module — the whole app parses/evaluates before first frame.
  Hermes bytecode softens this; splitting rarely-used screens (ScanQr, Bots,
  LinkedDevices, Storage…) behind lazy imports is the structural fix.
- After first paint, the 4-request startup burst (§2) runs at ~0.5–1.1 s each;
  `refreshing` spinner + list replacement can visibly reshuffle the cached list.
- `useAudioRecorder` is instantiated on every ConversationScreen mount even if
  the user never records (minor).

## 6. Concrete fixes, ranked by impact/effort

| # | Fix | Expected gain |
|---|---|---|
| 1 | Stop full `/api/chats` refetch per WS message/pop/open/send — patch row locally, refetch on reconnect only | Removes the most frequent ~0.5–1.1 s request |
| 2 | Server: single-query `/api/chats` (kill N+1), trim `members[]` from light payload | Chats endpoint toward the ~0.25 s floor; scales with chat count |
| 3 | Parallelise startup (or `/api/bootstrap`); defer `/api/status` to Updates tab | Fresh data ~1.4 s → ~0.5 s after launch |
| 4 | `React.memo` ChatRow/Bubble/Avatar/UserRow + stable callbacks; composer state split | Typing/scrolling jank, WS-event re-render storms |
| 5 | AAB or arm64-only APK; drop x86 ABIs | 44 MB → est. 15–20 MB download |
| 6 | R8 minify + shrink resources via expo-build-properties (verify current state first) | Further APK cut, faster class loading |
| 7 | Keep tabs mounted / cache tab data; memoise ChatsTab list | Instant tab switches, no refetch per switch |
| 8 | Inverted message FlatList; hold splash until booted; multiGet | No scroll jump on open; cleaner startup |
| 9 | WS heartbeat + backoff; verify gzip survives proxy to phone | Fewer dead-socket stalls; smaller payloads on mobile data |
| 10 | Drop MaterialCommunityIcons (replace ~12 uses); lazy-import heavy screens | Smaller APK + faster first frame |

## Notes / caveats

- Auth timings used a throwaway account registered for this audit
  (`perfaudit…`, 2 seeded chats: Bera AI + Saved Messages). Real accounts with
  many chats/groups/members will see worse `/api/chats` numbers due to the N+1.
- One 4.22 s outlier on unauthenticated `/api/me` suggests occasional platform
  stalls (cold instance / proxy). Worth watching; client timeouts/retries on
  idempotent GETs would mask these.
- HEAD requests return 401 with empty body through the proxy — not used by the
  app, noted only so nobody health-checks with HEAD.
- APK internals weren't available to inspect; size analysis is from
  package.json/app.json + standard Expo/RN native footprint. Confirm with
  APK Analyzer on the actual 44 MB file.
