# BeraChat (Expo app)

WhatsApp-style messaging app, own BeraChat branding. Plain JS, single `App.js`,
state-based navigation (no react-navigation).

- Expo ~57 / React 19.2.3 / React Native 0.86.3 (mirrors Cinemax), expo-audio for voice notes.
- Package `space.beratech.berachat`, version 1.0.0 (versionCode 1), scheme `berachat`.
- Server URL default `https://berachat-beratech.manus.space` (placeholder) — editable on the
  login screen (Server settings) and in Profile, stored in AsyncStorage.
- Implements the agreed API contract: auth, contacts/discover, user search, chats/groups/channels,
  messages (send/edit/delete/react/read/join), raw-body `/api/upload`, WS `/ws?token=` live events.
- Status and Calls tabs are honest "coming soon" placeholders. Contacts discovery is manual
  phone-number paste in v1 (no device address-book reading yet).

Run: `npm install && npx expo start`. Build APK via EAS or GitHub Actions (expo prebuild + gradle).
