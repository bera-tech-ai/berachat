# WhatsApp Android UI spec for the BeraChat rebuild

Measured 2026-12-13 from Bera's own reference screenshots (WhatsApp, dark theme,
13 shots taken 11:24 EAT) plus web research. **App.js was not edited.**

## How to read this / measurement method

- Screenshots are 720×1533 px. Calibrated against BeraChat's own screenshots
  from the same phone (known 72dp rows pitch at 117px, known 56dp FAB is 88px
  wide): **1dp = 1.625px, screen width ≈ 443dp**. All dp below = px ÷ 1.625,
  rounded to the nearest standard value.
- Confidence tags: **[M]** measured off Bera's screenshots · **[S]** standard
  WhatsApp Android value, not directly measurable in the shots · **[W]** web source.
- The handwriting-style font in the screenshots is Bera's **device font**, not
  WhatsApp's. Do not copy it. WhatsApp uses the system font (Roboto on Android).
- Phone numbers visible in the reference shots are deliberately not reproduced here.
- Screens NOT in the reference set: Updates/Status list, status viewer,
  conversation header (obscured by a floating avatar overlay in the shots),
  Calls, Communities. Those sections are [S] and should be phone-verified.

## ⚠️ Headline finding: the palette in the brief is the OLD dark theme

The colours in the task brief (`#0B141A` bg, `#111B21` surface, `#202C33`,
`#00A884` accent) are WhatsApp's pre-2024 / WhatsApp-Web dark palette — and
they are exactly what App.js uses today (lines 36–43). Bera's actual WhatsApp
runs the newer, darker theme. Sampled pixels:

| Token | Brief / App.js today | **Bera's WhatsApp [M]** | Used for |
|---|---|---|---|
| `bg` | `#0B141A` | **`#0B1014`** | app background everywhere |
| `surface` | `#111B21` | **`#13181C`** | menus, QR card, emoji panel, code boxes, share circles |
| `raised` | `#1F2C34` | **`#1F272A`** | incoming bubble, composer pill |
| `searchFill` | `#1F2C34` | **`#23282C`** | search pill |
| `sheet` | `#111B21` | **`#1C2A33`** | account-switcher bottom sheet (bluer than other surfaces) |
| `chipSelected` / `navPill` | `#0A332C` / `#1F2C34` | **`#103629`** | selected filter chip, selected nav pill |
| `brightGreen` | — (accent `#00A884` used instead) | **`#21C063`** sampled (≈ brand `#25D366` family) | FAB, send/mic button, primary CTA, unread badges, nav dot, check circle, camera badge, typing text, link text |
| `out` (own bubble) | `#005C4B` | `#005C4B` [S/W] — not cleanly sampleable in the shots; verify on phone | own message bubble |
| `text` | `#E9EDEF` | `#E9EDEF` ✓ | primary text |
| `muted` | `#8696A0` | `#8696A0` ✓ approx | secondary text, icons |
| `blue` (read ticks) | `#53BDEB` | `#53BDEB` ✓ [W] | read receipts only |
| `accent` teal | `#00A884` | still present for links/labels in older surfaces [W] | keep as secondary accent, **stop using it for FAB/send/badges/CTA** |
| divider | `rgba(134,150,160,.15)` | hairline, barely visible; row dividers start at text edge, not full width [M] | |

Primary CTA buttons in current WhatsApp are **bright green with dark text**
(`#0B1014`-ish), not teal with white text. That is the single most visible
difference after the background.

Light theme (unchanged, [S/W]): bg `#FFFFFF`, surface `#F0F2F5`, own bubble
`#D9FDD3`, incoming `#FFFFFF`, text `#111B21`, muted `#667781`, accent `#00A884`,
selected chip `#D9FDD3`. App.js light palette (lines 45–50) is already right.

## Typography [M sizes, S weights]

System font only, no custom `fontFamily`. Letter-spacing 0 everywhere.

| Element | Size | Weight | Colour |
|---|---|---|---|
| Main title ("WhatsApp"/"BeraChat", "Updates") | 22sp | 700 | text |
| Sub-screen title ("Profile", "Linked devices", "Enter code") | 19–20sp | 500 | text |
| Chat row name | 17sp | 500 (400 if read, in some builds) | text |
| Chat row preview | 14–15sp | 400 | muted (text if unread, bright green if typing) |
| Chat row time | 12sp | 400 (600 + bright green if unread) | muted |
| Search placeholder/input | 16sp | 400 | muted / text |
| Filter chip | 14sp | 500 | muted → `#D9FDD3` selected |
| Archived row | 16sp | 400 | text, count muted 14sp |
| Bottom nav label | 12sp | 400, selected 600 | text |
| Conversation name / subtitle | 17sp / 13sp | 500 / 400 | text / muted |
| Bubble text | 16sp, line-height 21 | 400 | text |
| Bubble timestamp | 11sp | 400 | `rgba(233,237,239,.6)` — text at 60%, not a grey [W] |
| Date chip | 12.5sp | 500 | muted on raised |
| Settings row title / subtitle | 16–17sp / 14sp | 400 / 400 | text / muted |
| Settings profile name | 24sp | 500 | text |
| Section label ("Status", "Recent updates", "DEVICE STATUS") | 14sp (13sp caps variant) | 500–600 | muted |
| Overflow menu item | 16sp | 400 | text |
| Primary button | 15–16sp | 600 | dark on bright green |
| Emoji section label ("Recents") | 14sp | 500 | muted |
| Sheet body / account name / number | 15sp / 16sp / 14sp | 400 / 500 / 400 | text / text / muted |
| Enter-code instructions / warning | 14sp / 13sp | 400 | muted, "Learn more" bright green |

## Chats tab [M]

- **Header:** height ~56dp, title left padding 16dp, camera + overflow icons
  24dp in 40–48dp touch targets at right. No search icon (search is the pill).
  No green header bar — header bg = app bg.
- **Search pill:** height **47dp**, radius 24 (full pill), side margins **12dp**,
  fill `#23282C`, magnifier 20–24dp muted at left padding 16, placeholder
  "Ask Meta AI or Search" 16sp muted. Gap title→pill ~4dp, pill→chips ~10dp.
- **Filter chips:** height **32dp**, radius 16, gap 8dp, left padding 12dp,
  horizontal scroll. Unselected: **transparent fill, 1dp outline**
  (`rgba(134,150,160,.35)` approx), text muted. Selected: fill `#103629`,
  text `#D9FDD3`. Count inside chip ("Unread 5", "Groups 1") same size,
  muted/green. Trailing **"+" chip is a 32dp circle**, outline style.
  Order: All · Unread · Favourites · Groups · + (custom lists after) [W: filters
  launched Apr 2024, Favourites + custom lists Oct 2024].
- **Archived row:** ~56dp, archive icon 24dp muted centred in the 49dp avatar
  slot, title 16sp, count right-aligned **muted** (not green, not bold).
- **Chat row:** pitch **72–74dp**, left padding 12dp, right padding 14dp,
  **avatar 49dp** circle, gap avatar→text ~14dp (text starts ≈75dp).
  Name 17sp + time 12sp on first line; preview 14sp single line, ellipsis.
  Divider: hairline under text block only (inset to text edge).
  Unread: time bright green 600, preview text colour, **badge bright green,
  min-width 20dp, height 20dp, radius 10, dark 12sp bold number**.
  Typing preview: "typing…" in bright green. Ticks before preview when own
  message: 16dp wide double-tick glyph, muted, blue `#53BDEB` when read.
  Verified badge: small green/white check seal ~16dp after name.
- **FAB:** **56×56dp squircle, radius 16**, bright green, dark icon
  (chat-bubble-with-+), right margin 16dp, bottom gap ~16dp above nav.
  A circular Meta-AI avatar (~48dp) floats above it in current WhatsApp —
  BeraChat equivalent would be the Bera AI shortcut; optional.
- **Overflow menu:** card width **~194dp**, right margin 4dp, top just under
  header, fill `#13181C`, radius 12, vertical padding 8dp, item height **48dp**,
  text 16sp, left padding 18dp. Items in ref: New group · Broadcast lists ·
  Linked devices · Starred · Read all · Events · Settings.

## Bottom navigation [M]

- **4 tabs only: Chats · Updates · Communities · Calls.** There is no "You"
  tab — profile/settings are reached via the overflow menu / profile header.
  (A floating pill nav is in beta per WABetaInfo, Nov 2026 [W], but Bera's
  phone has the classic full-width bar — build the classic bar.)
- Bar height **64dp** + gesture inset, bg = app bg (not a lighter surface),
  hairline top divider.
- Selected: pill **~64×32dp, radius 16, fill `#103629`**, filled icon 24dp,
  label 12sp weight 600. Unselected: outline icon 24dp, label 400.
- Badges sit at the pill's top-right: count badge bright green, height 18dp,
  min-width 18dp, radius 9, dark 11sp bold text; Updates uses a plain
  **bright-green dot ~10dp** (no number) when there are unseen statuses.
  Calls can carry a count badge too.

## Conversation [M bubble/composer, S header]

- **Header [S]:** height 56dp, bg = app bg (not surface), back arrow,
  **avatar 40dp**, name 17sp/500 + subtitle 13sp muted ("online", "last seen…",
  "typing…" in bright green), right icons 24dp: video, voice, overflow.
- **Wallpaper:** near-black `#0B1014` base with doodle pattern at very low
  contrast (pattern lines ≈ `#14191D`). Date chip: raised fill, radius 8,
  padding 12×5, 12.5sp muted, centred.
- **Bubble:** radius **8dp** (ref corners read 8–12; 8 is the classic value [W]),
  padding **8dp horizontal, 6dp vertical**, text 16sp/21.
  Incoming fill `#1F272A`, own fill `#005C4B`.
  **Max width:** long bubbles in the ref span ~92% of screen width [M] — wider
  than the classic 75–80% [W]. Recommend `maxWidth: '88%'` and phone-verify;
  80% (current) reads visibly narrower than the ref.
  **Tail:** first bubble of a group has the top corner on the sender side
  squared to radius 0–2 (incoming top-left, own top-right) [W]; grouped
  follow-ups keep full radius. Side margin 8–10dp. Group gap 2dp,
  between groups ~10dp.
  **Timestamp:** 11sp, bottom-right inside bubble, `rgba(233,237,239,.6)`,
  with ticks after it on own messages; on media-only bubbles it sits on a
  `rgba(0,0,0,.45)` pill, white text.
  Sender name (groups): 13sp bold, per-user colour, above text.
  Quote block: `rgba(0,0,0,.22)` fill, 4dp left bar accent, radius 6.
- **Composer:** row padding 6dp horizontal, gap 6dp.
  Pill: min-height **47dp**, radius 24, fill `#1F272A`, emoji icon 26dp muted
  at left, input 16sp, attach + camera 24dp muted at right (hidden once typing).
  **Send/mic button: 47dp circle, bright green `#21C063`, dark icon**
  (paper-plane ~20dp / mic ~22dp). It swaps mic↔send on text presence.
  Composer bg behind pill = wallpaper, no bar.

## Emoji panel [M]

- Panel bg `#13181C`, top corners radius ~16, drag handle **32×4dp** muted,
  centred, 8dp from top.
- Top row: search icon 24dp left, centre **segmented pill ~140×32dp,
  fill `#2B3034`, radius 16** (emoji/GIF/sticker switch), backspace icon right.
- **10 columns**, cell pitch ~44dp, glyph ~28–30sp. Section labels
  ("Recents", "Smileys & People") 14sp muted, left padding 16dp.
  Recents row first, then categories in one continuous scroll.
- Bottom category bar: 9 icons 24dp muted, selected gets a circular outline
  ring (not colour change alone), bar height ~48dp.
- Panel height ≈ keyboard height (~300–340dp on this phone).

## Settings ("You") [M]

- Header: back arrow left; search, QR, edit icons 24dp right. Doodle-pattern
  band behind the top ~180dp, fading into bg.
- **Avatar 160dp** centred, thought/status bubble pill above it
  (fill `#23282C`, radius 18, text 15sp muted, small tail dot).
  Name 24sp centred with chevron-down 20dp muted (account switcher trigger).
- **Settings row:** pitch **~72dp** (title bands every ~116px), icon **24dp
  muted** at left padding ~20dp, text starts ≈65dp, title 16–17sp,
  subtitle 14sp muted directly under. No dividers between rows.
  Ref order: Subscriptions · Linked devices · Account · Privacy · Lists ·
  Chats · Appearance · Broadcasts · Events · Notifications · Storage and
  data · Parental controls · Accessibility · App language · Help and
  feedback · Invite a friend.
- No QR/Scan chips on this screen — QR is the header icon.

## Profile (edit) [M]

- Avatar **160dp** centred, **camera badge 47dp bright-green circle** with
  dark camera icon overlapping bottom-right.
- Field rows: icon 24dp muted left (~20dp padding), label 13sp muted above
  value 16sp text, row pitch ~72dp, no underline boxes. Empty/action values
  ("Set About", "Reserve username", "Add links") in **bright green 14–15sp**.
  Fields: Name · About · Username · Phone · Links.

## Status / Updates [S — not in ref set, phone-verify]

- Section labels 14sp muted ("Status", "Recent updates", "Viewed updates",
  "Channels" + "Explore" pill button right, raised fill, radius 16, 14sp).
- Row 72dp, avatar 49dp. **Ring:** outer diameter avatar+8, stroke 2.5dp,
  bright green unviewed / `rgba(134,150,160,.55)` viewed, segment gaps ~4dp
  for multiple statuses. "My status" plus-badge: 22dp bright green circle,
  white +, 2dp bg-coloured border, bottom-right of avatar.
  Pencil (text status) icon right of My-status row; camera FAB + pencil
  secondary FAB on this tab.
- **Viewer:** black bg, progress segments top (height 2.5dp, radius 2,
  `rgba(255,255,255,.35)` track, white fill, 4dp gaps, 10dp side padding),
  header avatar 40dp + name 17sp/600 white + time 13sp white-75%,
  caption centred 16sp white above a reply composer (transparent pill,
  1dp white-50% border), tap zones left 32% / right 68%.

## Linked devices [M]

- Illustration ~160dp tall centred (phone+laptop, green accents), caption
  14sp muted centred with bright-green "Learn more".
- **CTA: full-width pill, height 40dp, side margins 22dp, radius 20,
  bright green, dark 15sp/600 text** ("Link a device").
- "DEVICE STATUS" caps section label 13sp muted + hint 13sp; device row 72dp,
  browser/app icon 40dp, name 16sp, "Last active…" 14sp muted.
  E2E note 13sp muted with lock icon. "SERVICES" section, row with 40dp
  raised circle icon + chevron right.

## QR / Profile sharing [M]

- **Segmented control:** height **40dp**, side margins 16dp, radius 20,
  1dp outline; selected half fill `#3E474E`, text 15sp; unselected transparent.
- **Card:** width **~288dp** centred, fill `#13181C`, radius 16,
  avatar **56dp** overlapping top edge, name 17sp centred,
  **QR white box ~172dp square, radius 12**, link text bright green 15sp
  centred under QR, card padding ~20dp.
- Disclaimer 13sp muted centred, "Learn more" bright green.
- "Send link via" label 14sp muted; share targets: **48dp circles fill
  `#13181C`**, icon 24dp, label 12sp muted under, 5 across.
- Scan screen [M]: instruction 15sp muted centred, large dark card
  (~288dp wide, radius 16) with illustration, **"OK" bright-green pill
  height 40dp**, "Link with phone number instead" 14sp text centred at bottom.

## Account switcher sheet [M]

- Bottom sheet fill **`#1C2A33`**, top radius **24dp**, drag handle 32×4dp,
  scrim `rgba(0,0,0,.5)` over dimmed settings.
- Intro text 15sp, padding 20dp. **Inner card:** side margins 16dp,
  1dp outline `rgba(134,150,160,.35)`, radius 16, transparent fill.
  Account row: avatar 49dp, name 16sp/500, number 14sp muted,
  **check = 24dp bright-green filled circle, dark tick**, right side.
  Add row: **49dp dark circle (`#0B1014`) with white +**, label 16sp.
  Row height ~72dp inside card.

## Enter code (link with phone number) [M]

- Title "Enter code" 19sp, instructions 14sp muted, side padding 20dp,
  "Learn more" bright green.
- **8 boxes in two groups of 4 with a dash between:** box **39×42dp**,
  gap ~5dp, radius 10, fill `#13181C`; focused box **2dp bright-green border**,
  others no visible border. Digit 20sp centred. Row left-aligned at 20dp.
- Warning "Never enter a code if you didn't request it." 13sp muted centred
  under boxes.

---

# Audit: App.js (5,062 lines) vs this spec

App.js is already close on geometry (its header comment, lines 1–4, claims
reference measurements and mostly delivers). The gaps are mainly **palette
generation** (old theme), **bright-green usage**, and a few structural items.
Line refs are to the file as audited 2026-12-13.

## Already matching — don't touch
Chat row 72dp / avatar 49 / name 17 / preview 14 / time 12 (4917–4926) ·
chip height 32 (4907) · FAB 56 radius 16 (4937) · menu item ~48dp, text 16,
radius 12 (4962–4968) · bubble radius 8, padding 8/6, text 16/21, meta 11sp
at 65% (5011–5021) · tail-corner squaring (3555–3560 approx) · settings icon
24, title 16.5 (4996–5000, 1802–1812) · edit-profile avatar 160 (2030) ·
status ring outer+8, stroke 2.5, segment gaps (238–260) · status viewer
segments/avatar/caption (839–1010) · emoji panel height = keyboard height
(3970) · account sheet handle/radius (1911–1945) · system font only.

## Gaps, in priority order

### P1 — visible on every screen
1. **Palette is the old theme** (36–43): bg `#0B141A`→`#0B1014`,
   surface `#111B21`→`#13181C`, raised/input/inc `#1F2C34`→`#1F272A`,
   chip fill → transparent+outline, chipActive `#0A332C`→`#103629`,
   pillNav `#1F2C34`→`#103629`. Add `bright: '#21C063'`, `searchFill: '#23282C'`,
   `sheet: '#1C2A33'`. Keep out `#005C4B`, text, muted, blue.
2. **Accent teal used where WhatsApp uses bright green:** FAB bg (4939),
   sendBtn bg (5046), badge bg (4928), navBadge bg (4958), plusBadge (4934),
   typing colour (496), unread time colour (489), archived count (640),
   primaryBtn (4983 — also white text → dark text, height 48→40, radius 24→20).
   All → `C.bright` with dark icon/text where filled.
3. **Bottom nav has 5 tabs incl. "You"** (757–763); ref has 4. Decision needed:
   drop You (settings via overflow, like WhatsApp) or keep 5 knowingly.
   Either way: bar bg surface→bg (4949), pill 56×30→64×32 (4954),
   Updates badge should be a **dot**, not a number (760, 4957–4961).
4. **Chips are filled; ref chips are outline** (4907–4912): unselected
   transparent + 1dp outline, text muted; selected `#103629`/`#D9FDD3`.
   Counts missing inside Unread/Groups chips (618–627); "+" chip should be
   a 32dp circle, currently a pill (626).
5. **Search pill:** height 40→47, fill raised→`#23282C`, side margin 12 ✓
   (4902–4905, usage ~600). Placeholder/icon: ref magnifier muted; App.js
   shows a teal sparkle (604) — fine as Bera AI branding, but colour → bright/muted.

### P2 — screen-level
6. **Composer/send:** composerBox minHeight 48→47 ✓-ish, fill raised→`#1F272A`
   via palette; sendBtn 48→47 circle bright green, icon colour dark ✓ (5045–5048).
   Attach/camera hide-on-typing already matches.
7. **Bubble maxWidth 80%** (3550) vs ref ~92% → try 88%, phone-verify.
   Bubble side margin: list paddingHorizontal 10 ✓.
8. **Ticks are text glyphs** "✓✓" letterSpacing −2 (366–370) — renders thin/
   uneven vs WhatsApp's drawn double-tick ~16×10dp. Replace with an SVG/icon
   path, muted / `#53BDEB` read.
9. **Settings/You tab:** avatar 96 (1856) → **160**; camera badge 34→47 bright
   green dark icon; status bubble should sit **above** avatar with tail dot,
   currently below (1870–1880); QR/Scan chips row (1882–1895) doesn't exist in
   ref — QR is a header icon; header should be back+search+QR+edit, currently
   MainHeader "Settings"+menu (1850). Settings rows: minHeight 64→72 pitch
   (4997), text start 62→65dp. Row order/subtitles mostly match; ref has
   Parental controls, no Bots (Bots is a BeraChat extra — keep, it's a feature).
10. **Profile edit:** avatar 160 ✓ (2030), camera badge 46 ✓ size but teal→bright;
    fields use accent label + underline (4973–4981) — ref: muted label, no
    underline, green action values. Save button → bright/dark (4982).
11. **QR screen:** card is accent-teal with dark text (2999) — ref card is
    `#13181C`, avatar 56 overlapping top (App.js 72 inside, 3000), QR 208→~172
    in white radius-12 box (3008), link bright green, segmented Share/Scan
    control missing, share-target circles missing.
12. **Linked devices:** CTA via primaryBtn (fix in #2); illustration missing;
    pairing-code entry is a plain text field (~2985) — ref "Enter code" is
    **8 boxes 39×42, dash after 4th, green focus border** (new component).
    Code display 34sp letterspaced is fine for showing, not entering.
13. **Account switcher:** sheet bg surface→`#1C2A33`, top radius 20→24 (1915);
    rows should sit inside an outlined radius-16 card with intro text;
    check icon teal outline → 24dp bright filled circle; Add row icon is
    accent circle (1940 approx) → dark circle white +; avatar 49 ✓.
14. **Emoji panel:** 8 columns at 12.5% (4112) → **10 columns**, glyph 26→28sp;
    panel bg surface→`#13181C` via palette; missing drag handle, search icon,
    centre segmented pill, section labels, Recents-first continuous scroll;
    category selected state is teal colour → circular outline ring (4122+).
    Only 6 categories (~40 emoji each, lines 74–81) vs full set — content gap,
    not just style.
15. **Overflow menu:** minWidth 210 (4963) → ~194; fill raised→`#13181C` via
    palette; item labels: "Broadcasts"→"Broadcast lists", missing "Events",
    extra "New community" (680–688). Menu top offset TOP_INSET+6 — ref sits
    just under header; verify on phone.

### P3 — polish
16. **Headers:** screenHeader bg surface (4898) → bg; mainTitle 22/600 → 700
    (4895); conversation header avatar 40 ✓ but header bg surface→bg, subtitle
    typing → bright green.
17. **Archived row:** count accent bold (640) → muted regular; row height
    72→~56.
18. **Date chip / pinned banner / reply bar** fills follow palette change;
    pinned banner bg surface→`#13181C`.
19. **Wallpaper doodle** (3120 approx): dots at 4.5–10% opacity — ref pattern
    is line doodles barely above bg; current dot grid reads different. Lower
    priority, but it's the conversation backdrop.
20. **Light theme** is already correct; only bright-green CTA/badge treatment
    should carry over (dark text on bright green in both themes).

## Sources
- Bera's reference screenshots, `~/workspace/user/media_library/image/`,
  2026-12-13 11:24 EAT batch (WhatsApp) and 11:17 batch (BeraChat, calibration).
- https://themeandcolor.com/blog/whatsapp-dark-mode-colors — old palette tokens, contrast.
- https://www.sebiomo.com/writing/whatsapp-chat — bubble tail corner, palette.
- https://about.fb.com/news/2024/04/whatsapp-chat-filters/ — chat filters launch.
- https://wabetainfo.com/whatsapp-introduces-a-new-bottom-navigation-bar-on-android/ — floating nav beta (not in Bera's build; do not build yet).
- https://www.notebookcheck.net/WhatsApp-introduces-new-easy-to-use-bottom-navigation-bar-for-Android.821008.0.html — 2024 bottom-nav redesign.
