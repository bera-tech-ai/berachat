// BeraChat — own branding, reference-scale layout (dp/sp measurements
// matched to the reference app: 49dp avatars, 72dp rows, 17sp names,
// 14sp previews, 16sp bubbles, pill composer, bottom nav with pill indicator).
// System font only (Roboto on Android) — no custom fontFamily anywhere.
// Plain JS, state-based navigation. Server contract: existing REST/WS plus
// status / broadcasts / star / pin / privacy endpoints, all handled
// gracefully when a field or endpoint is missing.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Animated, Appearance, BackHandler, FlatList,
  Keyboard, KeyboardAvoidingView, Linking, Modal, PanResponder, Platform, Pressable,
  ScrollView, Share, StatusBar as RNStatusBar, StyleSheet, Switch, Text,
  TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
// SDK 57: the old getContactsAsync API lives in the legacy entry point;
// importing it from there avoids the deprecation alert.
import * as Contacts from 'expo-contacts/legacy';
import * as Clipboard from 'expo-clipboard';
import { useVideoPlayer, VideoView } from 'expo-video';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioRecorder } from 'expo-audio';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import QRCode from 'react-native-qrcode-svg';
import Svg, { Circle, Defs, LinearGradient as SvgGradient, Stop } from 'react-native-svg';
import { Image as ExpoImage } from 'expo-image';
import { CameraView, useCameraPermissions } from 'expo-camera';
import NetInfo from '@react-native-community/netinfo';
import { isNetworkError, backoffDelay, mergeMessages, enqueueOutbox, localId } from './offline';

/* ---------------- palette (dark green) ---------------- */
const DARK = {
  bg: '#0B1014', surface: '#13181C', header: '#0B1014', raised: '#1F272A',
  input: '#1F272A', accent: '#00A884', accentDim: '#008069', out: '#005C4B',
  inc: '#1F272A', text: '#E9EDEF', muted: '#8696A0', divider: 'rgba(134,150,160,0.12)',
  blue: '#53BDEB', danger: '#F15C6D', tick: 'rgba(233,237,239,0.6)',
  chip: 'transparent', chipActive: '#103629', pillNav: '#103629', wallpaper: '#0B1014',
  bright: '#21C063', searchFill: '#23282C', sheet: '#1C2A33',
};
const LIGHT = {
  bg: '#FFFFFF', surface: '#F0F2F5', header: '#F0F2F5', raised: '#F0F2F5',
  input: '#F0F2F5', accent: '#00A884', accentDim: '#008069', out: '#D9FDD3',
  inc: '#FFFFFF', text: '#111B21', muted: '#667781', divider: 'rgba(17,27,33,0.12)',
  blue: '#53BDEB', danger: '#EA0038', tick: 'rgba(17,27,33,0.55)',
  chip: 'transparent', chipActive: '#D9FDD3', pillNav: '#D9FDD3', wallpaper: '#ECE5DD',
  bright: '#21C063', searchFill: '#F0F2F5', sheet: '#FFFFFF',
};
const C = { ...DARK };
const CHAT_THEMES = [
  ['green', 'Bera green', '#00A884', '#005C4B', '#D9FDD3'],
  ['teal', 'Teal', '#008069', '#004D40', '#C8E6C9'],
  ['blue', 'Blue', '#1E88E5', '#0D47A1', '#BBDEFB'],
  ['purple', 'Purple', '#7C4DFF', '#4527A0', '#D1C4E9'],
  ['pink', 'Pink', '#E91E63', '#880E4F', '#F8BBD0'],
  ['orange', 'Orange', '#FB8C00', '#E65100', '#FFE0B2'],
];
// App-wide preferences, persisted in AsyncStorage ('berachat.prefs').
const PREFS = {
  theme: 'dark', chatTheme: 'green', fontScale: 1, animations: true,
  wallpaper: 'pattern', language: 'en', autoDownloadPhotos: true,
  autoDownloadVideos: false, autoDownloadAudio: true,
};
function applyPrefs() {
  const mode = PREFS.theme === 'system'
    ? (Appearance.getColorScheme() === 'light' ? 'light' : 'dark') : PREFS.theme;
  Object.assign(C, mode === 'light' ? LIGHT : DARK);
  const th = CHAT_THEMES.find(([k]) => k === PREFS.chatTheme) || CHAT_THEMES[0];
  C.accent = th[2];
  C.out = mode === 'light' ? th[4] : th[3];
  if (PREFS.wallpaper && PREFS.wallpaper.startsWith('#')) C.wallpaper = PREFS.wallpaper;
  if (typeof makeStyles === 'function') s = makeStyles();
}
// Clarity: keep WhatsApp typography scale even if device font size is large.
Text.defaultProps = { ...(Text.defaultProps || {}), maxFontSizeMultiplier: 1.15 };
TextInput.defaultProps = { ...(TextInput.defaultProps || {}), maxFontSizeMultiplier: 1.15 };
const DEVICE_NAME = Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android phone' : 'BeraChat device';
const APP_VERSION = '1.5.4';
const DEFAULT_SERVER = 'https://berahost-fbeiqtj7.manus.space/web/site-3505dbe3f081e4';
const LEGACY_SERVERS = ['https://berachat-beratech.manus.space', 'https://berahost-fbeiqtj7.manus.space/web/site-5013b0359df25b', 'https://berahost-fbeiqtj7.manus.space/web/site-417bb0b41e6a14'];
const REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
const EMOJI_CATS = [
  ['happy-outline', 'Smileys', ['😀','😂','🤣','😊','😍','😘','😎','🤔','😴','😭','😡','🥳','😅','😉','🙂','🙃','😇','🤩','😋','🤨','😐','😬','🥺','😱','🤯','🥰','🥱','😏','😌','🙄','😤','🤗','🫡','🤫','🤭','🫠','😵','🥴','🤠','😈']],
  ['people-outline', 'People', ['👍','👏','🙏','💪','🤝','👋','✌️','🤞','👌','🙌','👎','✋','🖐️','🤟','🤙','👊','✊','🫶','💅','🧠','👀','👂','👃','🦶']],
  ['heart-outline', 'Hearts', ['❤️','💔','💙','💚','💛','🧡','💜','🖤','🤍','💕','💞','💓','💗','💖','💘','💝','🔥','⭐','🌟','✨','💯','🎉','🎊','🏆']],
  ['paw-outline', 'Animals', ['🐶','🐱','🦁','🐯','🐮','🐷','🐸','🐵','🦋','🐝','🦅','🐠','🌸','🌹','🌻','🌴','☀️','🌙','🌈','⚡','❄️','🌊']],
  ['fast-food-outline', 'Food', ['🍔','🍕','🍟','🌭','🍗','🍖','🥩','🍳','🥗','🍎','🍌','🍉','🍇','🍓','🥑','☕','🍺','🥤','🍰','🎂']],
  ['football-outline', 'Activities', ['⚽','🏀','🏈','🎾','🏐','🎱','🏓','🥊','🎮','🎵','🎸','🎤','🎧','🎬','🚗','✈️','🚀','💰','💵','📱','💻','⌚']],
];
const EMOJIS = ['😀','😂','🤣','😊','😍','😘','😎','🤔','😴','😭','😡','🥳','👍','👏','🙏','💪','🔥','❤️','💯','🎉','😅','😉','🙂','🙃','😇','🤩','😋','🤨','😐','😬','🥺','😱','🤯','🥰','🥱','🤝','👋','✌️','🤞','👌','🙌','💔','💙','💚','⭐','🌟','☀️','🌙','⚽','🎵','🍔','☕'];
const STATUS_COLORS = ['#00A884', '#7C4DFF', '#E91E63', '#FF7043', '#1E88E5', '#00897B', '#5E35B1', '#C62828', '#2E7D32', '#111B21'];
const TOP_INSET = Platform.OS === 'android' ? (RNStatusBar.currentHeight || 24) : 47;

/* ---------------- helpers ---------------- */
const trimSlash = (s) => (s || '').trim().replace(/\/+$/, '');
const asArray = (data, keys) => {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  return [];
};
const uid = (u) => u?.id ?? u?.userId;
const userAvatar = (u) => u?.photoUrl || u?.avatarUrl || u?.avatar || null;
const memberUser = (m) => m?.user || m;
function chatPeer(chat, me) {
  if (!chat) return null;
  if (chat.peer) return chat.peer;
  if (chat.otherUser) return chat.otherUser;
  const other = (chat.members || []).map(memberUser).find((u) => uid(u) !== me?.id);
  return chat.type === 'dm' ? other || null : null;
}
function chatTitle(chat, me) {
  if (!chat) return '';
  if (chat.type === 'saved') return chat.name || 'Saved Messages';
  if (chat.type === 'dm') { const p = chatPeer(chat, me); return p?.name || p?.username || chat.name || 'Chat'; }
  return chat.name || 'Chat';
}
function chatAvatar(chat, me) {
  if (chat?.type === 'dm') return userAvatar(chatPeer(chat, me));
  return chat?.photoUrl || chat?.avatarUrl || chat?.iconUrl || null;
}
function senderOf(msg, chat) {
  if (msg?.sender) return msg.sender;
  const m = (chat?.members || []).map(memberUser).find((u) => uid(u) === msg?.senderId);
  return m || null;
}
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtClock(ts);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  if (now - d < 7 * 864e5) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}
const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase() : '');
function fmtDayLabel(ts) {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
function fmtLastSeen(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return `last seen today at ${fmtClock(ts)}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `last seen yesterday at ${fmtClock(ts)}`;
  return `last seen ${d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' })} at ${fmtClock(ts)}`;
}
function msgPreview(m, me) {
  if (!m) return '';
  if (m.deleted) return 'This message was deleted';
  if (m.type === 'image') return m.body ? `📷 ${m.body}` : '📷 Photo';
  if (m.type === 'audio') return '🎤 Voice message';
  if (m.type === 'video') return '🎥 Video';
  return m.body || '';
}
const AV_COLORS = ['#00A884', '#7C4DFF', '#FF7043', '#29B6F6', '#EC407A', '#9CCC65', '#FFCA28', '#26A69A', '#5C6BC0', '#EF5350'];
const nameColor = (name) => {
  let h = 0; const s = String(name || '?');
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % AV_COLORS.length;
  return AV_COLORS[h];
};

/* ---------------- API ---------------- */
function makeApi(server, token) {
  const base = trimSlash(server);
  async function req(method, path, body, attempt = 0) {
    let res;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        res = await fetch(base + path, {
          method, signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } finally { clearTimeout(timer); }
    } catch (e) {
      // Connectivity failure: retry reads with backoff, then surface a
      // flagged network error so callers stay silent instead of popup.
      if (method === 'GET' && attempt < 2) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt, 600, 4000)));
        return req(method, path, body, attempt + 1);
      }
      const err = new Error('Network request failed'); err.network = true; throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if ([502, 503, 504].includes(res.status) && method === 'GET' && attempt < 2) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt, 600, 4000)));
        return req(method, path, body, attempt + 1);
      }
      const err = new Error(data.error || data.message || `Request failed (${res.status})`);
      if ([502, 503, 504].includes(res.status)) err.network = true;
      throw err;
    }
    return data;
  }
  return {
    get: (p) => req('GET', p), post: (p, b) => req('POST', p, b ?? {}),
    patch: (p, b) => req('PATCH', p, b), put: (p, b) => req('PUT', p, b), del: (p) => req('DELETE', p),
    abs: (url) => (!url ? url : url.startsWith('http') || url.startsWith('file:') ? url : base + (url.startsWith('/') ? url : '/' + url)),
    async upload(uri, mime) {
      // Derive the mime from the file extension when the picker/recorder
      // gives us nothing useful (missing or octet-stream) — the server
      // rejects uploads it cannot type. ?ext= is sent as a second hint.
      const clean = String(uri || '').split(/[?#]/)[0];
      const ext = (clean.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
      const byExt = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
        webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
        mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', '3gp': 'video/3gpp',
        webm: 'video/webm', mkv: 'video/x-matroska',
        m4a: 'audio/m4a', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac',
        ogg: 'audio/ogg', opus: 'audio/opus', caf: 'audio/x-caf', amr: 'audio/amr',
        pdf: 'application/pdf',
      };
      const usable = mime && mime !== 'application/octet-stream' ? mime : null;
      const finalMime = usable || byExt[ext] || 'application/octet-stream';
      const finalExt = ext || Object.keys(byExt).find((k) => byExt[k] === finalMime) || '';
      const blob = await (await fetch(uri)).blob();
      let res;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60000);
        try {
          res = await fetch(base + '/api/upload' + (finalExt ? `?ext=${encodeURIComponent(finalExt)}` : ''), {
            method: 'POST', signal: controller.signal,
            headers: { 'Content-Type': finalMime, 'Accept-Encoding': 'identity', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: blob,
          });
        } finally { clearTimeout(timer); }
      } catch { const err = new Error('Network request failed'); err.network = true; throw err; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !(data.url || data.mediaUrl)) throw new Error(data.error || `Upload failed (${res.status})`);
      return data.url || data.mediaUrl;
    },
  };
}

/* Connectivity failures never popup — banner + silent retry instead. */
function alertError(e) {
  if (isNetworkError(e)) return;
  Alert.alert('BeraChat', e?.message || 'Something went wrong.');
}

/* ---------------- shared UI ---------------- */
/* Cached image (memory + disk) so avatars/photos don't re-download or
   flicker on scroll/relaunch. Maps RN resizeMode -> expo-image contentFit. */
function CachedImage({ source, style, resizeMode }) {
  const uri = source?.uri;
  return (
    <ExpoImage
      source={uri ? { uri } : source}
      style={style}
      contentFit={resizeMode === 'contain' ? 'contain' : resizeMode === 'stretch' ? 'fill' : 'cover'}
      cachePolicy="memory-disk"
      allowDownscaling={false}
      recyclingKey={uri || undefined}
      transition={0}
    />
  );
}

const Avatar = React.memo(function Avatar({ name, size = 49, uri, icon }) {
  if (uri) return <CachedImage source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.raised }} />;
  const label = (name || '?').trim();
  const initials = label.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: nameColor(label), alignItems: 'center', justifyContent: 'center' }}>
      {icon
        ? <Ionicons name={icon} size={size * 0.5} color="#fff" />
        : <Text style={{ color: '#fff', fontWeight: '600', fontSize: size * 0.36 }}>{initials}</Text>}
    </View>
  );
});

/* Bera AI presence, Meta AI style: gradient ring (blue->purple->pink->
   orange) around a dark centre with a sparkle. */
const isBeraAiUser = (u) => !!u && (u.username === 'beraai' || u.name === 'Bera AI');
const isBeraAiChat = (chat, me) => chat?.type === 'dm' && isBeraAiUser(chatPeer(chat, me));
function BeraAiAvatar({ size = 49 }) {
  const r = size / 2;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Defs>
          <SvgGradient id="beraAiRing" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#2E7CF6" />
            <Stop offset="0.45" stopColor="#8B5CF6" />
            <Stop offset="0.75" stopColor="#EC4899" />
            <Stop offset="1" stopColor="#F59E0B" />
          </SvgGradient>
        </Defs>
        <Circle cx={r} cy={r} r={r - 1.6} fill="#13181C" stroke="url(#beraAiRing)" strokeWidth={3} />
      </Svg>
      <MaterialCommunityIcons name="creation" size={size * 0.46} color="#E9EDEF" />
    </View>
  );
}

/* Segmented status ring: green = unviewed, grey = viewed. Gaps are punched
   with background-coloured dots at each segment boundary. */
function RingAvatar({ name, uri, size = 49, segments = 1, viewed = false, ringBg = C.bg }) {
  const outer = size + 8;
  const gaps = [];
  if (segments > 1) {
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2 - Math.PI / 2;
      const r = outer / 2 - 1.5;
      gaps.push(
        <View key={i} style={{
          position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: ringBg,
          left: outer / 2 + Math.cos(a) * r - 2, top: outer / 2 + Math.sin(a) * r - 2,
        }} />,
      );
    }
  }
  return (
    <View style={{ width: outer, height: outer, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{
        position: 'absolute', width: outer, height: outer, borderRadius: outer / 2,
        borderWidth: 2.5, borderColor: viewed ? 'rgba(134,150,160,0.55)' : C.accent,
      }} />
      {gaps}
      <Avatar name={name} uri={uri} size={size} />
    </View>
  );
}

function IconBtn({ name, size = 24, color = C.text, onPress, style, lib }) {
  const Icon = lib === 'mci' ? MaterialCommunityIcons : Ionicons;
  return (
    <Pressable onPress={onPress} hitSlop={6} style={[{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }, style]}
      android_ripple={{ color: 'rgba(233,237,239,0.12)', borderless: true, radius: 20 }}>
      <Icon name={name} size={size} color={color} />
    </Pressable>
  );
}

/* Sub-screen header: back arrow, 19sp title, 13sp subtitle, right icons. */
function ScreenHeader({ title, subtitle, onBack, right, onTitlePress, avatar }) {
  return (
    <View style={s.screenHeader}>
      {onBack && <IconBtn name="arrow-back" onPress={onBack} style={{ marginLeft: -6, marginRight: 2 }} />}
      <Pressable style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }} onPress={onTitlePress} disabled={!onTitlePress}>
        {avatar}
        <View style={{ flex: 1, marginLeft: avatar ? 10 : 0 }}>
          <Text style={s.screenTitle} numberOfLines={1}>{title}</Text>
          {!!subtitle && <Text style={s.screenSub} numberOfLines={1}>{subtitle}</Text>}
        </View>
      </Pressable>
      {right}
    </View>
  );
}

/* Main tab header: 22sp semibold title, camera / search / menu (24dp). */
function MainHeader({ title, onCamera, onSearch, onMenu, right }) {
  return (
    <View style={s.mainHeader}>
      <Text style={s.mainTitle}>{title}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {right}
        {onCamera && <IconBtn name="camera-outline" onPress={onCamera} />}
        {onSearch && <IconBtn name="search" onPress={onSearch} />}
        {onMenu && <IconBtn name="ellipsis-vertical" onPress={onMenu} />}
      </View>
    </View>
  );
}

function SearchPill({ value, onChangeText, placeholder = 'Search', autoFocus, inputRef }) {
  return (
    <View style={s.searchPill}>
      <Ionicons name="search" size={20} color={C.muted} />
      <TextInput
        ref={inputRef}
        style={s.searchInput} placeholder={placeholder} placeholderTextColor={C.muted}
        value={value} onChangeText={onChangeText} autoFocus={autoFocus}
        returnKeyType="search" autoCorrect={false}
      />
      {!!value && <IconBtn name="close" size={20} color={C.muted} onPress={() => onChangeText('')} style={{ width: 32, height: 32 }} />}
    </View>
  );
}

function SectionLabel({ children, style }) {
  return <Text style={[s.sectionLabel, style]}>{children}</Text>;
}

function EmptyState({ icon, lib, title, hint }) {
  const Icon = lib === 'mci' ? MaterialCommunityIcons : Ionicons;
  return (
    <View style={s.empty}>
      {icon && <Icon name={icon} size={56} color={C.muted} />}
      <Text style={s.emptyTitle}>{title}</Text>
      {!!hint && <Text style={s.hintCenter}>{hint}</Text>}
    </View>
  );
}

/* Dropdown menu anchored top-right (overflow style). */
function MenuModal({ visible, onClose, items }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1 }} onPress={onClose}>
        <View style={s.menuCard}>
          {items.map((it) => (
            <Pressable key={it.label} style={s.menuRow}
              onPress={() => { onClose(); it.onPress?.(); }}
              android_ripple={{ color: 'rgba(233,237,239,0.08)' }}>
              <Text style={[s.menuText, it.danger && { color: C.danger }]}>{it.label}</Text>
            </Pressable>
          ))}
        </View>
      </Pressable>
    </Modal>
  );
}

function Fab({ icon, lib, onPress, secondary }) {
  const Icon = lib === 'mci' ? MaterialCommunityIcons : Ionicons;
  return (
    <Pressable onPress={onPress} style={[s.fab, secondary && s.fabSecondary]}
      android_ripple={{ color: 'rgba(11,20,26,0.25)', borderless: false }}>
      <Icon name={icon} size={secondary ? 22 : 24} color={secondary ? C.accent : '#0B141A'} />
    </Pressable>
  );
}

function Ticks({ status, size = 16 }) {
  if (status === 'pending' || status === 'queued') {
    return <Ionicons name="time-outline" size={size} color={C.tick} />;
  }
  if (status === 'failed') return <Ionicons name="alert-circle" size={size} color={C.danger} />;
  const color = status === 'read' ? C.blue : C.tick;
  return <Ionicons name={status === 'sent' ? 'checkmark' : 'checkmark-done'} size={size} color={color} />;
}

function useUserSearch(api) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(async () => {
      setBusy(true);
      try { setResults(asArray(await api.get(`/api/users/search?q=${encodeURIComponent(q.trim())}`), ['users', 'results'])); }
      catch { setResults([]); } finally { setBusy(false); }
    }, 320);
    return () => clearTimeout(t);
  }, [q, api]);
  return { q, setQ, results, busy };
}

const UserRow = React.memo(function UserRow({ user, api, selected, onPress, subtitle, right }) {
  const name = user.name || user.username;
  return (
    <Pressable style={s.row} onPress={onPress} android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      <Avatar name={name} size={49} uri={api ? api.abs(userAvatar(user)) : userAvatar(user)} />
      <View style={s.rowBody}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={s.rowTitle} numberOfLines={1}>{name}</Text>
          {(user.isSystem || user.isBot) && (
            <MaterialCommunityIcons name="check-decagram" size={16} color={C.bright} style={{ marginLeft: 5 }} />
          )}
        </View>
        <Text style={s.rowPreview} numberOfLines={1}>
          {subtitle || `@${user.username}${user.about ? ' · ' + user.about : ''}`}
        </Text>
      </View>
      {right}
      {selected !== undefined && (
        <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={selected ? C.accent : C.muted} />
      )}
    </Pressable>
  );
});

/* ---------------- Auth ---------------- */
function AuthScreen({ server, setServer, onAuthed, onCancel }) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [showServer, setShowServer] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!username.trim() || !password) return Alert.alert('BeraChat', 'Enter your username and password.');
    if (mode === 'register' && !phone.trim()) return Alert.alert('BeraChat', 'Phone number is required so friends can find you.');
    setBusy(true);
    try {
      const api = makeApi(server, null);
      const data = mode === 'register'
        ? await api.post('/api/register', { username: username.trim(), password, phone: phone.trim(), name: name.trim() || username.trim(), deviceName: DEVICE_NAME })
        : await api.post('/api/login', { username: username.trim(), password, deviceName: DEVICE_NAME });
      if (!data.token) throw new Error('Server did not return a token.');
      onAuthed(data.token, data.user || null);
    } catch (e) { Alert.alert('BeraChat', isNetworkError(e) ? 'No connection right now. Try again when you are back online.' : e.message); } finally { setBusy(false); }
  }

  return (
    <ScrollView contentContainerStyle={s.authWrap} keyboardShouldPersistTaps="handled">
      <Pressable onLongPress={() => setShowServer(!showServer)} delayLongPress={800}>
        <View style={s.logoBubble}><Text style={s.logoB}>B</Text></View>
      </Pressable>
      <Text style={s.appName}>BeraChat</Text>
      <Text style={s.authSub}>{mode === 'login' ? 'Welcome back' : 'Create your account'}</Text>
      {mode === 'register' && (
        <TextInput style={s.field} placeholder="Your name" placeholderTextColor={C.muted} value={name} onChangeText={setName} />
      )}
      <TextInput style={s.field} placeholder="Username" placeholderTextColor={C.muted} value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} />
      {mode === 'register' && (
        <TextInput style={s.field} placeholder="Phone number (e.g. 0712345678)" placeholderTextColor={C.muted} value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      )}
      <TextInput style={s.field} placeholder="Password" placeholderTextColor={C.muted} value={password} onChangeText={setPassword} secureTextEntry />
      <Pressable style={s.primaryBtn} onPress={submit} disabled={busy}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>{mode === 'login' ? 'Log in' : 'Register'}</Text>}
      </Pressable>
      {!!onCancel && (
        <Pressable onPress={onCancel} hitSlop={8}>
          <Text style={[s.link, { color: C.muted }]}>Cancel — back to my account</Text>
        </Pressable>
      )}
      <Pressable onPress={() => setMode(mode === 'login' ? 'register' : 'login')} hitSlop={8}>
        <Text style={s.link}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Log in'}</Text>
      </Pressable>
      {showServer && (
        <View style={{ width: '100%', marginTop: 20 }}>
          <Text style={s.hint}>BeraChat server URL (saved on this phone):</Text>
          <TextInput style={s.field} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} placeholder={DEFAULT_SERVER} placeholderTextColor={C.muted} />
        </View>
      )}
    </ScrollView>
  );
}

/* ---------------- Chat list ---------------- */
const ChatRow = React.memo(function ChatRow({ chat, ctx, onPress, onLongPress }) {
  const { me, api, typingChats, pinnedIds } = ctx;
  const title = chatTitle(chat, me);
  const unread = chat.unreadCount || 0;
  const typing = !!typingChats[chat.id];
  const pinned = chat.pinned || pinnedIds.includes(String(chat.id));
  const last = chat.lastMessage;
  const mine = last && last.senderId === me.id;
  const senderFirst = (senderOf(last, chat)?.name || '').split(' ')[0];
  const senderPrefix = chat.type === 'group' && last
    ? (mine ? 'You: ' : senderFirst ? `${senderFirst}: ` : '') : '';
  return (
    <Pressable style={s.row} onPress={onPress} onLongPress={onLongPress} delayLongPress={350}
      android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      {isBeraAiChat(chat, me) ? <BeraAiAvatar size={49} /> : (
        <Avatar
          name={title} size={49} uri={api.abs(chatAvatar(chat, me))}
          icon={chat.type === 'saved' ? 'bookmark' : chat.type === 'channel' ? 'megaphone' : chat.type === 'group' ? 'people' : undefined}
        />
      )}
      <View style={[s.rowBody, s.rowDivider]}>
        <View style={s.rowTop}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 }}>
            <Text style={s.rowTitle} numberOfLines={1}>{title}</Text>
            {isBeraAiChat(chat, me) && <MaterialCommunityIcons name="check-decagram" size={16} color={C.bright} />}
          </View>
          <Text style={[s.rowTime, unread > 0 && { color: C.bright, fontWeight: '600' }]}>
            {fmtTime(last?.createdAt || chat.updatedAt || chat.createdAt)}
          </Text>
        </View>
        <View style={[s.rowTop, { marginTop: 2 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 4 }}>
            {mine && last && !last.deleted && <Ticks status={last.status || 'delivered'} />}
            <Text style={[s.rowPreview, typing && { color: C.bright }, unread > 0 && { color: C.text }]} numberOfLines={1}>
              {typing ? 'typing…' : senderPrefix + (last ? msgPreview(last, me) : chat.description || '')}
            </Text>
          </View>
          {chat.favourite && <Ionicons name="heart" size={14} color={C.accent} />}
          {chat.muted && <Ionicons name="volume-mute" size={16} color={C.muted} />}
          {pinned && <MaterialCommunityIcons name="pin" size={16} color={C.muted} style={{ transform: [{ rotate: '45deg' }] }} />}
          {unread > 0 && (
            <View style={s.badge}><Text style={s.badgeText}>{unread > 99 ? '99+' : unread}</Text></View>
          )}
        </View>
      </View>
    </Pressable>
  );
});
const CHAT_FILTERS = [['all', 'All'], ['unread', 'Unread'], ['favourites', 'Favourites'], ['groups', 'Groups']];

function ChatsTab({ ctx }) {
  const { chats, me, api, openChat, push, refreshChats, refreshing, setTab } = ctx;
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(false);
  const [msgResults, setMsgResults] = useState([]);
  const [rowMenu, setRowMenu] = useState(null);
  const [lists, setLists] = useState([]);
  const searchRef = useRef(null);

  useEffect(() => {
    api.get('/api/lists')
      .then((d) => setLists(asArray(d, ['lists', 'results']).filter((l) => !l.system && l.id !== 'favourites')))
      .catch(() => setLists([]));
  }, [api]);

  // Message search: try the search endpoints, stay silent if not built yet.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setMsgResults([]); return undefined; }
    const t = setTimeout(async () => {
      for (const path of [`/api/search/messages?q=${encodeURIComponent(q)}`, `/api/search?q=${encodeURIComponent(q)}`]) {
        try {
          const data = await api.get(path);
          const found = asArray(data, ['messages', 'results']);
          if (found.length) { setMsgResults(found); return; }
        } catch { /* endpoint may not exist yet */ }
      }
      setMsgResults([]);
    }, 400);
    return () => clearTimeout(t);
  }, [query, api]);

  async function openBeraAI() {
    const existing = chats.find((c) => isBeraAiChat(c, me));
    if (existing) { openChat(existing); return; }
    // Offline-first: open the cached/synthetic Bera AI chat immediately.
    // Messages typed there queue in the outbox and send on reconnect;
    // the server DM id is resolved during outbox flush. No popup, ever.
    const cachedId = ctx.beraAiChatId;
    openChat({
      id: cachedId || 'bera-ai-local', type: 'dm', name: 'Bera AI',
      peer: { id: 'beraai', username: 'beraai', name: 'Bera AI' },
      members: [{ user: me }, { user: { id: 'beraai', username: 'beraai', name: 'Bera AI' } }],
    });
    if (ctx.online) {
      api.post('/api/bera-ai/open').then((data) => {
        const chat = data.chat || data;
        if (chat?.id) { ctx.setBeraAiChatId?.(chat.id); ctx.refreshChats?.(); }
      }).catch(() => {});
    }
  }


  const q = query.trim().toLowerCase();
  const pinnedSet = useMemo(() => new Set(ctx.pinnedIds.map(String)), [ctx.pinnedIds]);
  const archived = chats.filter((c) => c.archived);
  const activeList = lists.find((l) => `list:${l.id}` === filter);
  const listChatIds = activeList
    ? (activeList.chatIds || activeList.memberIds || (activeList.chats || []).map((c) => c.id ?? c)).map(String)
    : null;
  const list = useMemo(() => chats
    .filter((c) => !c.archived)
    .filter((c) => filter === 'all' ? true
      : filter === 'unread' ? (c.unreadCount || 0) > 0
      : filter === 'favourites' ? !!c.favourite
      : filter === 'groups' ? c.type === 'group'
      : listChatIds ? listChatIds.includes(String(c.id))
      : true)
    .filter((c) => !q || chatTitle(c, me).toLowerCase().includes(q)
      || (c.lastMessage?.body || '').toLowerCase().includes(q))
    .slice()
    .sort((a, b) => {
      const pa = a.pinned || pinnedSet.has(String(a.id)) ? 1 : 0;
      const pb = b.pinned || pinnedSet.has(String(b.id)) ? 1 : 0;
      return pb - pa;
    }), [chats, filter, q, me, pinnedSet, lists]);

  const chips = [...CHAT_FILTERS, ...lists.map((l) => [`list:${l.id}`, l.name || 'List'])];

  return (
    <View style={{ flex: 1 }}>
      <MainHeader
        title="BeraChat"
        onCamera={() => ctx.postStatusFromCamera()}
        onSearch={() => searchRef.current?.focus()}
        onMenu={() => setMenu(true)}
      />
      <View style={{ paddingHorizontal: 12 }}>
        <View style={s.searchPill}>
          <Pressable onPress={openBeraAI} hitSlop={8}>
            <MaterialCommunityIcons name="creation" size={20} color="#8B5CF6" />
          </Pressable>
          <TextInput
            ref={searchRef}
            style={s.searchInput} placeholder="Ask Bera AI or Search" placeholderTextColor={C.muted}
            value={query} onChangeText={setQuery} returnKeyType="search" autoCorrect={false}
            onSubmitEditing={() => { if (!query.trim()) openBeraAI(); }}
          />
          {!!query && <IconBtn name="close" size={20} color={C.muted} onPress={() => setQuery('')} style={{ width: 32, height: 32 }} />}
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
        contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }}>
        {chips.map(([key, label]) => {
          const count = key === 'unread' ? chats.filter((c) => !c.archived && (c.unreadCount || 0) > 0).length
            : key === 'groups' ? chats.filter((c) => !c.archived && c.type === 'group').length : 0;
          return (
          <Pressable key={key} onPress={() => setFilter(key)}
            style={[s.chip, filter === key && s.chipActive]}>
            <Text style={[s.chipText, filter === key && { color: '#D9FDD3' }]}>{label}{count ? ` ${count}` : ''}</Text>
          </Pressable>
          );
        })}
        <Pressable onPress={() => push({ name: 'lists' })} style={[s.chip, { width: 32, paddingHorizontal: 0 }]}>
          <Ionicons name="add" size={18} color={C.muted} />
        </Pressable>
      </ScrollView>
      <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
        data={list}
        keyExtractor={(c) => String(c.id)}
        refreshing={refreshing}
        onRefresh={refreshChats}
        ListHeaderComponent={!q && (archived.length || !chats.some((c) => isBeraAiChat(c, me))) ? (
          <View>
            {!chats.some((c) => isBeraAiChat(c, me)) && filter === 'all' && (
              <Pressable style={s.row} onPress={openBeraAI}
                android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
                <BeraAiAvatar size={49} />
                <View style={[s.rowBody, s.rowDivider]}>
                  <View style={s.rowTop}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Text style={s.rowTitle}>Bera AI</Text>
                      <MaterialCommunityIcons name="check-decagram" size={16} color={C.bright} />
                    </View>
                  </View>
                  <Text style={s.rowPreview} numberOfLines={1}>Ask me anything</Text>
                </View>
              </Pressable>
            )}
            {archived.length ? (
          <Pressable style={s.row} onPress={() => push({ name: 'archived' })}
            android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
            <View style={{ width: 49, alignItems: 'center' }}>
              <Ionicons name="archive-outline" size={24} color={C.muted} />
            </View>
            <View style={[s.rowBody, s.rowDivider]}>
              <View style={s.rowTop}>
                <Text style={s.rowTitle}>Archived</Text>
                <Text style={s.rowTime}>{archived.length}</Text>
              </View>
            </View>
          </Pressable>
            ) : null}
          </View>
        ) : null}
        renderItem={({ item }) => (
          <ChatRow chat={item} ctx={ctx} onPress={() => openChat(item)} onLongPress={() => setRowMenu(item)} />
        )}
        ListFooterComponent={q && msgResults.length ? (
          <View>
            <SectionLabel>Messages</SectionLabel>
            {msgResults.map((m) => {
              const chat = chats.find((c) => String(c.id) === String(m.chatId));
              return (
                <Pressable key={String(m.id)} style={s.row} onPress={() => chat && openChat(chat)}>
                  <Avatar name={chat ? chatTitle(chat, me) : '?'} size={49} uri={chat ? api.abs(chatAvatar(chat, me)) : null} />
                  <View style={[s.rowBody, s.rowDivider]}>
                    <View style={s.rowTop}>
                      <Text style={s.rowTitle} numberOfLines={1}>{chat ? chatTitle(chat, me) : 'Message'}</Text>
                      <Text style={s.rowTime}>{fmtTime(m.createdAt)}</Text>
                    </View>
                    <Text style={s.rowPreview} numberOfLines={1}>{msgPreview(m, me)}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        ListEmptyComponent={(
          <EmptyState icon="chatbubbles-outline"
            title={q ? 'No results found' : filter === 'favourites' ? 'No favourite chats yet' : filter === 'unread' ? 'No unread chats' : 'No chats yet'}
            hint={q ? `Nothing matches “${query.trim()}”.`
              : filter === 'favourites' ? 'Long-press a chat and tap Add to favourites.'
              : 'Tap the green button to start chatting.'} />
        )}
        contentContainerStyle={{ paddingBottom: 96 }}
      />
      <Pressable onPress={openBeraAI} accessibilityLabel="Ask Bera AI"
        style={{
          position: 'absolute', right: 22, bottom: 92, width: 44, height: 44, borderRadius: 22,
          backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center', elevation: 5,
          shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
        }}
        android_ripple={{ color: 'rgba(139,92,246,0.25)', borderless: true, radius: 22 }}>
        <BeraAiAvatar size={40} />
      </Pressable>
      <Fab icon="chatbubble" onPress={() => push({ name: 'newChat' })} />
      <MenuModal visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'New group', onPress: () => push({ name: 'newGroup' }) },
        { label: 'New community', onPress: () => push({ name: 'newCommunity' }) },
        { label: 'Broadcast lists', onPress: () => push({ name: 'broadcasts' }) },
        { label: 'Linked devices', onPress: () => push({ name: 'linkedDevices' }) },
        { label: 'Starred', onPress: () => push({ name: 'starred' }) },
        { label: 'Read all', onPress: () => ctx.readAllChats() },
        { label: 'Events', onPress: () => push({ name: 'events' }) },
        { label: 'Settings', onPress: () => push({ name: 'you' }) },
      ]} />
      <Modal visible={!!rowMenu} transparent animationType="fade" onRequestClose={() => setRowMenu(null)}>
        <Pressable style={s.modalBg} onPress={() => setRowMenu(null)}>
          <View style={s.actionSheet}>
            <Text style={[s.rowTitle, { paddingHorizontal: 8, paddingBottom: 8 }]} numberOfLines={1}>
              {rowMenu ? chatTitle(rowMenu, me) : ''}
            </Text>
            {rowMenu && [
              {
                icon: 'pin-outline', label: (rowMenu.pinned || ctx.pinnedIds.includes(String(rowMenu.id))) ? 'Unpin chat' : 'Pin chat',
                onPress: () => ctx.togglePinChat(rowMenu),
              },
              {
                icon: rowMenu.favourite ? 'heart-dislike-outline' : 'heart-outline',
                label: rowMenu.favourite ? 'Remove from favourites' : 'Add to favourites',
                onPress: () => ctx.toggleFavourite(rowMenu),
              },
              {
                icon: rowMenu.muted ? 'volume-high-outline' : 'volume-mute-outline',
                label: rowMenu.muted ? 'Unmute notifications' : 'Mute notifications',
                onPress: () => ctx.toggleMuteChat(rowMenu),
              },
              {
                icon: 'archive-outline', label: rowMenu.archived ? 'Unarchive chat' : 'Archive chat',
                onPress: () => ctx.archiveChat(rowMenu, !rowMenu.archived),
              },
              {
                icon: 'information-circle-outline', label: rowMenu.type === 'dm' ? 'View contact' : 'Chat info',
                onPress: () => push({ name: 'info', chat: rowMenu }),
              },
            ].map((it) => (
              <Pressable key={it.label} style={s.actionRow} onPress={() => { setRowMenu(null); it.onPress(); }}>
                <Ionicons name={it.icon} size={22} color={C.muted} />
                <Text style={s.actionText}>{it.label}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function ArchivedScreen({ ctx, pop }) {
  const archived = ctx.chats.filter((c) => c.archived);
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Archived" onBack={pop} />
      <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
        data={archived}
        keyExtractor={(c) => String(c.id)}
        renderItem={({ item }) => (
          <ChatRow chat={item} ctx={ctx} onPress={() => ctx.openChat(item)}
            onLongPress={() => Alert.alert('BeraChat', `Unarchive “${chatTitle(item, ctx.me)}”?`, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Unarchive', onPress: () => ctx.archiveChat(item, false) },
            ])} />
        )}
        ListEmptyComponent={<EmptyState icon="archive-outline" title="No archived chats" hint="Archived chats will show here. Long-press a chat to archive it." />}
      />
    </View>
  );
}

/* ---------------- Bottom navigation ---------------- */
function BottomNav({ ctx }) {
  const { tab, setTab, chats, me, api, statusUnread } = ctx;
  const unreadChats = chats.filter((c) => (c.unreadCount || 0) > 0).length;
  const tabs = [
    { key: 'chats', label: 'Chats', icon: 'chatbubble', outline: 'chatbubble-outline', badge: unreadChats },
    { key: 'updates', label: 'Updates', icon: 'disc', outline: 'disc-outline', badge: statusUnread, dot: statusUnread > 0 },
    { key: 'communities', label: 'Communities', icon: 'people', outline: 'people-outline' },
    { key: 'calls', label: 'Calls', icon: 'call', outline: 'call-outline' },
  ];
  return (
    <View style={s.bottomNav}>
      {tabs.map((t) => {
        const active = tab === t.key;
        return (
          <Pressable key={t.key} style={s.navItem} onPress={() => setTab(t.key)}
            android_ripple={{ color: 'rgba(233,237,239,0.08)', borderless: true }}>
            <View style={[s.navPill, active && { backgroundColor: C.pillNav }]}>
              {t.avatar ? (
                <Avatar name={me?.name || me?.username} size={24} uri={api.abs(userAvatar(me))} />
              ) : (
                <Ionicons name={active ? t.icon : t.outline} size={24} color={C.text} />
              )}
              {!!t.badge && (t.dot ? (
                <View style={[s.navBadge, { minWidth: 10, width: 10, height: 10, borderRadius: 5, paddingHorizontal: 0 }]} />
              ) : (
                <View style={s.navBadge}>
                  <Text style={s.navBadgeText}>{t.badge > 99 ? '99+' : t.badge}</Text>
                </View>
              ))}
            </View>
            <Text style={[s.navLabel, active && { fontWeight: '600' }]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ---------------- Status / Updates ---------------- */
/* Normalise whatever shape /api/status returns into grouped updates. */
function normalizeStatus(data, me, viewedIds) {
  let mine = [];
  let groups = [];
  const isGroup = (x) => x && (Array.isArray(x.statuses) || Array.isArray(x.items));
  const toGroup = (user, items, extra = {}) => ({
    user,
    items: items.slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
    latest: items.reduce((mx, i) => (new Date(i.createdAt) > new Date(mx?.createdAt || 0) ? i : mx), null),
    viewed: items.every((i) => i.viewed || i.seen || i.viewedByMe || viewedIds.includes(String(i.id))),
    muted: !!extra.muted,
  });
  const flat = (arr) => {
    const byUser = {};
    arr.forEach((st) => {
      const u = st.user || st.author || { id: st.userId, name: st.userName || st.name, username: st.username, photoUrl: st.photoUrl || st.avatarUrl };
      const key = String(uid(u) ?? st.userId);
      if (key === String(me?.id)) { mine.push(st); return; }
      byUser[key] = byUser[key] || { user: u, items: [] };
      byUser[key].items.push(st);
    });
    return Object.values(byUser).map((g) => toGroup(g.user, g.items));
  };
  if (Array.isArray(data)) groups = flat(data);
  else if (data && typeof data === 'object') {
    if (Array.isArray(data.mine)) mine = data.mine;
    if (Array.isArray(data.myStatus)) mine = data.myStatus;
    const recent = data.recent || data.updates || data.statuses || data.groups || [];
    if (recent.length && isGroup(recent[0])) {
      groups = recent.map((g) => toGroup(g.user || g.author || g, g.statuses || g.items || [], g));
    } else if (recent.length) groups = flat(recent);
    if (Array.isArray(data.viewed)) {
      groups = groups.concat(data.viewed.map((g) => isGroup(g)
        ? { ...toGroup(g.user || g, g.statuses || g.items || []), viewed: true }
        : toGroup(g.user || { id: g.userId, name: g.name }, [g])));
    }
  }
  // Server returns own status as a group too — split it into `mine`.
  const own = groups.filter((g) => String(uid(g.user)) === String(me?.id));
  if (own.length && !mine.length) mine = own.flatMap((g) => g.items);
  groups = groups.filter((g) => String(uid(g.user)) !== String(me?.id));
  mine = mine.slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  groups.sort((a, b) => new Date(b.latest?.createdAt || 0) - new Date(a.latest?.createdAt || 0));
  return { mine, groups };
}

function StatusVideo({ uri, paused }) {
  const player = useVideoPlayer(uri ? { uri } : null, (p) => { p.loop = false; if (!paused) p.play(); });
  useEffect(() => {
    try { if (paused) player.pause(); else player.play(); } catch { /* player may be released */ }
  }, [paused, player]);
  return <VideoView player={player} style={{ flex: 1, width: '100%' }} contentFit="contain" nativeControls={false} />;
}

function StatusViewer({ ctx, group, isMine, onClose }) {
  const { api, me } = ctx;
  const items = group.items;
  const [idx, setIdx] = useState(() => {
    const firstUnviewed = items.findIndex((i) => !i.viewed && !ctx.viewedStatusIds.includes(String(i.id)));
    return isMine || firstUnviewed < 0 ? 0 : firstUnviewed;
  });
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [reply, setReply] = useState('');
  const [viewers, setViewers] = useState(null);
  const [viewerExtra, setViewerExtra] = useState(null);
  const [myReaction, setMyReaction] = useState(null);
  const item = items[idx];
  const DURATION = item?.type === 'video' ? 30000 : item?.type === 'voice' ? 30000 : 5000;

  useEffect(() => { setProgress(0); }, [idx]);
  useEffect(() => {
    if (!item || paused || viewers) return undefined;
    const started = Date.now() - progress * DURATION;
    const t = setInterval(() => {
      const p = (Date.now() - started) / DURATION;
      if (p >= 1) {
        clearInterval(t);
        if (idx < items.length - 1) setIdx(idx + 1); else onClose();
      } else setProgress(p);
    }, 50);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, paused, viewers, item?.id]);

  useEffect(() => {
    if (item && !isMine) ctx.markStatusViewed(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  if (!item) return null;
  const user = isMine ? me : group.user;
  const bg = item.bg || item.bgColor || item.backgroundColor || item.color || '#1F2C34';

  async function sendReply(text) {
    const body = (text ?? reply).trim();
    if (!body) return;
    ctx.queueMessage({ id: localId(), kind: 'statusReply', statusId: item.id, ownerId: me.id, payload: { text: body } });
    setReply('');
  }
  async function showViewers() {
    setPaused(true);
    try {
      const data = await api.get(`/api/status/${item.id}/viewers`);
      setViewers(asArray(data, ['viewers', 'users']));
      setViewerExtra(data);
    } catch {
      setViewers([]);
      setViewerExtra(null);
    }
  }
  async function react(emoji) {
    const next = myReaction === emoji ? '' : emoji;
    setMyReaction(next || null);
    try { await api.post(`/api/status/${item.id}/react`, { emoji: next }); }
    catch (e) { if (!isNetworkError(e)) alertError(e); }
  }
  async function reshare() {
    try {
      await api.post(`/api/status/${item.id}/reshare`, {});
      ctx.refreshStatus();
      Alert.alert('BeraChat', 'Shared to your status.');
    } catch (e) { alertError(e); }
  }

  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <View style={{ flex: 1, backgroundColor: item.type === 'text' ? bg : '#000' }}>
          {item.type === 'image' && item.mediaUrl ? (
            <CachedImage source={{ uri: api.abs(item.mediaUrl) }} style={{ flex: 1, width: '100%' }} resizeMode="contain" />
          ) : item.type === 'video' && item.mediaUrl ? (
            <StatusVideo key={item.id} uri={api.abs(item.mediaUrl)} paused={paused} />
          ) : item.type === 'voice' && item.mediaUrl ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: item.bg || '#1F2C34' }}>
              <Ionicons name="mic" size={56} color="#fff" />
              <View style={{ marginTop: 20, backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8 }}>
                <VoiceNote uri={api.abs(item.mediaUrl)} mine={false}
                  name={user?.name || user?.username} avatarUri={api.abs(userAvatar(user))} />
              </View>
              {!!item.text && <Text style={{ color: '#fff', fontSize: 17, textAlign: 'center', marginTop: 16 }}>{item.text}</Text>}
            </View>
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
              <Text style={{ color: '#fff', fontSize: 28, lineHeight: 36, textAlign: 'center', fontWeight: '500' }}>
                {item.body || item.text || item.caption || ''}
              </Text>
            </View>
          )}
          {!!((item.caption || item.text) && item.type !== 'text' && item.type !== 'voice') && (
            <Text style={{ color: '#fff', fontSize: 16, textAlign: 'center', padding: 12 }}>{item.caption || item.text}</Text>
          )}
          {!!item.musicTitle && (
            <View style={{ position: 'absolute', top: 110, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 9 }}>
              <Ionicons name="musical-notes" size={20} color="#fff" />
              <View>
                <Text style={{ color: '#fff', fontSize: 15, fontWeight: '600' }}>{item.musicTitle}</Text>
                {!!item.musicArtist && <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 13 }}>{item.musicArtist}</Text>}
              </View>
            </View>
          )}
          {!!item.question && (
            <View style={{ position: 'absolute', bottom: 130, alignSelf: 'center', backgroundColor: '#fff', borderRadius: 16, paddingHorizontal: 18, paddingVertical: 12, maxWidth: '84%' }}>
              <Text style={{ color: '#111B21', fontSize: 16, fontWeight: '600', textAlign: 'center' }}>❓ {item.question}</Text>
              {!isMine && <Text style={{ color: '#667781', fontSize: 13, textAlign: 'center', marginTop: 3 }}>Reply below to answer</Text>}
            </View>
          )}
          {!!item.mentionedMe && (
            <View style={{ position: 'absolute', top: 110, right: 12, backgroundColor: C.bright, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5 }}>
              <Text style={{ color: '#0B141A', fontSize: 12.5, fontWeight: '700' }}>@ Mentioned you</Text>
            </View>
          )}
          {/* tap zones: left = previous, right = next, hold = pause */}
          <Pressable style={{ position: 'absolute', left: 0, top: 90, bottom: 90, width: '32%' }}
            onPress={() => (idx > 0 ? setIdx(idx - 1) : onClose())}
            onPressIn={() => setPaused(true)} onPressOut={() => setPaused(false)} />
          <Pressable style={{ position: 'absolute', right: 0, top: 90, bottom: 90, width: '68%' }}
            onPress={() => (idx < items.length - 1 ? setIdx(idx + 1) : onClose())}
            onPressIn={() => setPaused(true)} onPressOut={() => setPaused(false)} />
        </View>

        {/* progress segments + header */}
        <View style={{ position: 'absolute', top: TOP_INSET, left: 0, right: 0, paddingHorizontal: 10 }}>
          <View style={{ flexDirection: 'row', gap: 4 }}>
            {items.map((it, i) => (
              <View key={String(it.id ?? i)} style={{ flex: 1, height: 2.5, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' }}>
                <View style={{
                  height: '100%', backgroundColor: '#fff',
                  width: i < idx ? '100%' : i === idx ? `${Math.round(progress * 100)}%` : '0%',
                }} />
              </View>
            ))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10 }}>
            <IconBtn name="arrow-back" color="#fff" onPress={onClose} />
            <Avatar name={user?.name || user?.username} size={40} uri={api.abs(userAvatar(user))} />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={{ color: '#fff', fontSize: 17, fontWeight: '600' }} numberOfLines={1}>
                {isMine ? 'My status' : user?.name || user?.username}
              </Text>
              <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 13 }}>
                {fmtTime(item.createdAt)}{fmtTime(item.createdAt) !== fmtClock(item.createdAt) ? `, ${fmtClock(item.createdAt)}` : ''}
              </Text>
            </View>
            <IconBtn name="ellipsis-vertical" color="#fff" onPress={() => {
              if (isMine) {
                Alert.alert('My status', 'Choose an action', [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Edit caption', onPress: () => {
                      Alert.prompt ? Alert.prompt('Edit caption', '', async (v) => {
                        try {
                          await api.patch(`/api/status/${item.id}`, { text: v || '' });
                          ctx.refreshStatus(); onClose();
                        } catch (e) { alertError(e); }
                      }, 'plain-text', item.text || '')
                        : Alert.alert('BeraChat', 'Caption editing is not available on this device.');
                    },
                  },
                  {
                    text: 'Delete', style: 'destructive',
                    onPress: async () => {
                      try { await api.del(`/api/status/${item.id}`); ctx.refreshStatus(); onClose(); }
                      catch (e) { alertError(e); }
                    },
                  },
                ]);
              } else {
                Alert.alert(user?.name || 'Status', `Posted ${fmtTime(item.createdAt)} at ${fmtClock(item.createdAt)}.`, [
                  { text: 'Cancel', style: 'cancel' },
                  ...((item.allowReshare || item.mentionedMe)
                    ? [{ text: 'Share to my status', onPress: reshare }] : []),
                  {
                    text: `Mute ${user?.name || 'status'}`, onPress: async () => {
                      try {
                        await api.post('/api/status/mute', { userId: uid(user), muted: true });
                        ctx.refreshStatus(); onClose();
                      } catch (e) { alertError(e); }
                    },
                  },
                ]);
              }
            }} />
          </View>
        </View>

        {/* bottom: viewers (own) or reply bar */}
        <View style={{ paddingHorizontal: 12, paddingBottom: 18, paddingTop: 8, backgroundColor: '#000' }}>
          {isMine ? (
            <Pressable onPress={showViewers} style={{ alignItems: 'center', gap: 2 }}>
              <Ionicons name="eye-outline" size={24} color="#fff" />
              <Text style={{ color: '#fff', fontSize: 13 }}>
                {item.viewCount ?? item.views ?? item.viewersCount ?? 0}
              </Text>
            </Pressable>
          ) : (
            <>
            <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginBottom: 10 }}>
              {REACTIONS.map((e) => (
                <Pressable key={e} onPress={() => react(e)} hitSlop={4}
                  style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: myReaction === e ? 'rgba(33,192,99,0.35)' : 'rgba(255,255,255,0.12)' }}>
                  <Text style={{ fontSize: 22 }}>{e}</Text>
                </Pressable>
              ))}
              {(item.allowReshare || item.mentionedMe) && (
                <Pressable onPress={reshare} hitSlop={4}
                  style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.12)' }}>
                  <Ionicons name="arrow-redo" size={20} color="#fff" />
                </Pressable>
              )}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={[s.composerBox, { backgroundColor: 'transparent', borderWidth: 1, borderColor: 'rgba(255,255,255,0.5)' }]}>
                <TextInput style={[s.composerInput, { color: '#fff' }]} placeholder={item.question ? 'Answer…' : 'Reply'}
                  placeholderTextColor="rgba(255,255,255,0.7)" value={reply} onChangeText={setReply}
                  onFocus={() => setPaused(true)} onBlur={() => setPaused(false)} />
              </View>
              {reply.trim() ? (
                <Pressable style={s.sendBtn} onPress={() => sendReply()}>
                  <Ionicons name="send" size={20} color="#0B141A" />
                </Pressable>
              ) : (
                <Pressable onPress={() => react('❤️')} hitSlop={8}>
                  <Ionicons name={myReaction === '❤️' ? 'heart' : 'heart-outline'} size={30}
                    color={myReaction === '❤️' ? C.bright : '#fff'} />
                </Pressable>
              )}
            </View>
            </>
          )}
        </View>

        <Modal visible={viewers !== null} transparent animationType="slide"
          onRequestClose={() => { setViewers(null); setPaused(false); }}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}
            onPress={() => { setViewers(null); setPaused(false); }}>
            <Pressable style={{ backgroundColor: C.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18, maxHeight: '65%', paddingBottom: 20 }}>
              <Text style={[s.rowTitle, { padding: 16 }]}>
                Viewed by {viewers?.length ?? item.viewCount ?? 0}
              </Text>
              {!!viewerExtra?.audience && (
                <Text style={[s.hint, { paddingHorizontal: 16, marginBottom: 8 }]}>
                  Audience: {viewerExtra.audience.mode === 'only' ? `Only share with (${viewerExtra.audience.ids.length})`
                    : viewerExtra.audience.mode === 'except' ? `My contacts except (${viewerExtra.audience.ids.length})`
                    : 'My contacts'}
                  {viewerExtra.audience.mentions?.length ? ` · ${viewerExtra.audience.mentions.length} mentioned` : ''}
                  {viewerExtra.audience.allowReshare ? ' · Resharing allowed' : ''}
                </Text>
              )}
              {(viewerExtra?.replies || []).length > 0 && (
                <View style={{ paddingHorizontal: 16, marginBottom: 10 }}>
                  <Text style={{ color: C.text, fontWeight: '600', marginBottom: 6 }}>
                    {item.question ? 'Sticker responses' : 'Replies'}
                  </Text>
                  {viewerExtra.replies.slice(-5).map((r) => (
                    <Text key={r.id} style={{ color: C.muted, fontSize: 14, marginBottom: 3 }}>
                      {r.user?.name || r.user?.username || 'Someone'}: {r.text}
                    </Text>
                  ))}
                </View>
              )}
              <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
                data={viewers || []}
                keyExtractor={(v, i) => String(uid(v.user || v) ?? i)}
                renderItem={({ item: v }) => {
                  const u = v.user || v;
                  return (
                    <View style={s.row}>
                      <Avatar name={u.name || u.username} size={49} uri={api.abs(userAvatar(u))} />
                      <View style={[s.rowBody, s.rowDivider]}>
                        <Text style={s.rowTitle} numberOfLines={1}>
                          {u.name || u.username}{v.liked ? '  💚' : v.reaction ? `  ${v.reaction}` : ''}
                        </Text>
                        <Text style={s.rowPreview}>{v.viewedAt || v.createdAt ? fmtTime(v.viewedAt || v.createdAt) : `@${u.username || ''}`}</Text>
                      </View>
                    </View>
                  );
                }}
                ListEmptyComponent={<Text style={[s.hint, { paddingHorizontal: 16 }]}>No views yet.</Text>}
              />
            </Pressable>
          </Pressable>
        </Modal>
      </View>
    </Modal>
  );
}

/* Post a status: text on a colour, or photo/video from gallery/camera. */
function statusPeople(ctx) {
  const seen = new Map();
  (ctx.chats || []).forEach((c) => {
    if (c.type === 'dm' && c.peer && String(c.peer.id) !== String(ctx.me.id)) {
      seen.set(String(c.peer.id), c.peer);
    }
  });
  return [...seen.values()];
}

function PostStatusScreen({ ctx, pop, initial }) {
  const { api } = ctx;
  const [text, setText] = useState('');
  const [color, setColor] = useState(STATUS_COLORS[0]);
  const [media, setMedia] = useState(initial || null); // {uri, mime, type}
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [audience, setAudience] = useState('contacts'); // contacts|except|only
  const [audienceIds, setAudienceIds] = useState({});
  const [mentions, setMentions] = useState({});
  const [musicTitle, setMusicTitle] = useState('');
  const [musicArtist, setMusicArtist] = useState('');
  const [question, setQuestion] = useState('');
  const [allowReshare, setAllowReshare] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const people = statusPeople(ctx);

  useEffect(() => {
    api.get('/api/status/privacy').then((d) => {
      if (d.audience) {
        setAudience(d.audience.mode || 'contacts');
        const ids = {};
        (d.audience.ids || []).forEach((id) => { ids[id] = true; });
        setAudienceIds(ids);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleVoice() {
    try {
      if (recording) {
        await recorder.stop();
        setRecording(false);
        if (recorder.uri) setMedia({ uri: recorder.uri, mime: 'audio/m4a', type: 'voice' });
      } else {
        const perm = await AudioModule.requestRecordingPermissionsAsync();
        if (!perm.granted) return Alert.alert('BeraChat', 'Microphone permission is needed for voice status.');
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
        setRecording(true);
      }
    } catch (e) {
      setRecording(false);
      if (!isNetworkError(e)) Alert.alert('BeraChat', `Voice status failed: ${e.message}`);
    }
  }
  const toggleIn = (setter) => (id) => setter((prev) => {
    const next = { ...prev };
    if (next[id]) delete next[id]; else next[id] = true;
    return next;
  });

  async function pick(fromCamera) {
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('BeraChat', 'Permission is needed to add a photo or video.');
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.8 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.8 });
      if (res.canceled || !res.assets?.length) return;
      const a = res.assets[0];
      setMedia({ uri: a.uri, mime: a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg'), type: a.type === 'video' ? 'video' : 'image' });
    } catch (e) { alertError(e); }
  }

  async function post() {
    if (!media && !text.trim()) return Alert.alert('BeraChat', 'Write something or add a photo, video or voice note.');
    const extra = {
      audience,
      audienceIds: audience === 'contacts' ? [] : Object.keys(audienceIds),
      mentions: (media && (media.type === 'image' || media.type === 'video'))
        ? Object.keys(mentions).slice(0, 5) : [],
      musicTitle: musicTitle.trim() || undefined,
      musicArtist: musicArtist.trim() || undefined,
      question: question.trim() || undefined,
      allowReshare,
    };
    // Queue through the outbox: posts instantly online, waits offline.
    if (media) {
      ctx.queueMessage({
        id: localId(), kind: 'status', ownerId: ctx.me.id,
        payload: { type: media.type, text: caption.trim() || undefined, bg: color, ...extra },
        localUri: media.uri, mime: media.mime,
      });
    } else {
      ctx.queueMessage({
        id: localId(), kind: 'status', ownerId: ctx.me.id,
        payload: { type: 'text', text: text.trim(), bg: color, ...extra },
      });
    }
    pop();
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScreenHeader title="Status" onBack={pop}
        right={(
          <View style={{ flexDirection: 'row' }}>
            <IconBtn name={recording ? 'stop-circle' : 'mic-outline'} onPress={toggleVoice} />
            <IconBtn name="images-outline" onPress={() => pick(false)} />
            <IconBtn name="camera-outline" onPress={() => pick(true)} />
          </View>
        )} />
      {media ? (
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          {media.type === 'video'
            ? <StatusVideo uri={media.uri} paused={false} />
            : media.type === 'voice'
              ? (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color }}>
                  <Ionicons name="mic" size={56} color="#fff" />
                  <Text style={{ color: '#fff', fontSize: 17, marginTop: 12 }}>Voice status ready</Text>
                </View>
              )
              : <CachedImage source={{ uri: media.uri }} style={{ flex: 1, width: '100%' }} resizeMode="contain" />}
          <IconBtn name="close" color="#fff" onPress={() => setMedia(null)}
            style={{ position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 20 }} />
        </View>
      ) : (
        <View style={{ flex: 1, backgroundColor: color, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
          <TextInput
            style={{ color: '#fff', fontSize: 28, lineHeight: 36, textAlign: 'center', width: '100%', fontWeight: '500' }}
            placeholder="Type a status" placeholderTextColor="rgba(255,255,255,0.65)"
            value={text} onChangeText={setText} multiline autoFocus maxLength={700}
          />
        </View>
      )}
      {!media && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
          contentContainerStyle={{ padding: 12, gap: 10 }}>
          {STATUS_COLORS.map((c) => (
            <Pressable key={c} onPress={() => setColor(c)}
              style={{
                width: 40, height: 40, borderRadius: 20, backgroundColor: c,
                borderWidth: color === c ? 3 : 1, borderColor: color === c ? C.accent : C.divider,
              }} />
          ))}
        </ScrollView>
      )}
      <View style={{ paddingHorizontal: 14, paddingVertical: 8, backgroundColor: C.surface }}>
        <Pressable onPress={() => setExtrasOpen(!extrasOpen)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="people-outline" size={20} color={C.accent} />
          <Text style={{ color: C.text, fontSize: 15, flex: 1 }}>
            {audience === 'only' ? `Only share with (${Object.keys(audienceIds).length})`
              : audience === 'except' ? `My contacts except (${Object.keys(audienceIds).length})`
              : 'My contacts'}
          </Text>
          <Ionicons name={extrasOpen ? 'chevron-up' : 'chevron-down'} size={20} color={C.muted} />
        </Pressable>
        {extrasOpen && (
          <ScrollView style={{ maxHeight: 320 }} showsVerticalScrollIndicator={false}>
            {[['contacts', 'My contacts'], ['except', 'My contacts except…'], ['only', 'Only share with…']].map(([mode, label]) => (
              <Pressable key={mode} onPress={() => setAudience(mode)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 }}>
                <Ionicons name={audience === mode ? 'radio-button-on' : 'radio-button-off'} size={22}
                  color={audience === mode ? C.accent : C.muted} />
                <Text style={{ color: C.text, fontSize: 15 }}>{label}</Text>
              </Pressable>
            ))}
            {audience !== 'contacts' && people.map((u) => (
              <Pressable key={String(u.id)} onPress={() => toggleIn(setAudienceIds)(String(u.id))}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingLeft: 32 }}>
                <Ionicons name={audienceIds[u.id] ? 'checkbox' : 'square-outline'} size={22}
                  color={audienceIds[u.id] ? C.accent : C.muted} />
                <Text style={{ color: C.text, fontSize: 15 }}>{u.name || u.username}</Text>
              </Pressable>
            ))}
            {audience !== 'contacts' && !people.length && (
              <Text style={s.hint}>Chat with someone first — people you chat with appear here.</Text>
            )}
            <Text style={{ color: C.muted, fontSize: 13, marginTop: 12, marginBottom: 4 }}>
              Mention up to 5 people (photo/video status)
            </Text>
            {people.map((u) => (
              <Pressable key={`m-${u.id}`} onPress={() => toggleIn(setMentions)(String(u.id))}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 }}>
                <Ionicons name={mentions[u.id] ? 'checkbox' : 'square-outline'} size={22}
                  color={mentions[u.id] ? C.accent : C.muted} />
                <Text style={{ color: C.text, fontSize: 15 }}>@{u.username || u.name}</Text>
              </Pressable>
            ))}
            <TextInput style={[s.composerInput, { backgroundColor: C.raised, borderRadius: 10, paddingHorizontal: 12, marginTop: 10 }]}
              placeholder="🎵 Music title (sticker)" placeholderTextColor={C.muted}
              value={musicTitle} onChangeText={setMusicTitle} />
            <TextInput style={[s.composerInput, { backgroundColor: C.raised, borderRadius: 10, paddingHorizontal: 12, marginTop: 8 }]}
              placeholder="Music artist" placeholderTextColor={C.muted}
              value={musicArtist} onChangeText={setMusicArtist} />
            <TextInput style={[s.composerInput, { backgroundColor: C.raised, borderRadius: 10, paddingHorizontal: 12, marginTop: 8 }]}
              placeholder="❓ Question sticker — ask something" placeholderTextColor={C.muted}
              value={question} onChangeText={setQuestion} />
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12 }}>
              <Text style={{ color: C.text, fontSize: 15, flex: 1 }}>Allow resharing</Text>
              <Switch value={allowReshare} onValueChange={setAllowReshare}
                trackColor={{ true: C.accentDim, false: C.raised }} thumbColor={allowReshare ? C.accent : C.muted} />
            </View>
          </ScrollView>
        )}
      </View>
      <View style={s.composer}>
        {media && (
          <View style={s.composerBox}>
            <TextInput style={s.composerInput} placeholder="Add a caption…" placeholderTextColor={C.muted}
              value={caption} onChangeText={setCaption} />
          </View>
        )}
        <View style={{ flex: media ? 0 : 1 }} />
        <Pressable style={s.sendBtn} onPress={post} disabled={busy}>
          {busy ? <ActivityIndicator color="#0B141A" size="small" /> : <Ionicons name="send" size={20} color="#0B141A" />}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function UpdatesTab({ ctx }) {
  const { me, api, chats, push, openChat, statusData, refreshStatus } = ctx;
  const [viewer, setViewer] = useState(null); // {group, isMine}
  const [menu, setMenu] = useState(false);
  const { mine, groups } = statusData;
  const recent = groups.filter((g) => !g.viewed && !g.muted);
  const viewed = groups.filter((g) => g.viewed && !g.muted);
  const mutedGroups = groups.filter((g) => g.muted);
  const [mutedOpen, setMutedOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [privacyMode, setPrivacyMode] = useState('contacts');
  const [privacyIds, setPrivacyIds] = useState({});
  const people = statusPeople(ctx);

  async function openPrivacy() {
    try {
      const d = await api.get('/api/status/privacy');
      if (d.audience) {
        setPrivacyMode(d.audience.mode || 'contacts');
        const ids = {};
        (d.audience.ids || []).forEach((id) => { ids[id] = true; });
        setPrivacyIds(ids);
      }
    } catch { /* keep defaults */ }
    setPrivacyOpen(true);
  }
  async function savePrivacy() {
    try {
      await api.put('/api/status/privacy', {
        mode: privacyMode,
        ids: privacyMode === 'contacts' ? [] : Object.keys(privacyIds),
      });
      setPrivacyOpen(false);
      Alert.alert('BeraChat', 'Status privacy saved. It applies to new status updates.');
    } catch (e) { alertError(e); }
  }
  function muteGroup(g) {
    Alert.alert(g.user?.name || 'Status', g.muted
      ? 'Unmute this status? Their updates return to Recent updates.'
      : 'Mute this status? Their updates move to the Muted section. They can still see yours.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: g.muted ? 'Unmute' : 'Mute', onPress: async () => {
          try {
            await api.post('/api/status/mute', { userId: uid(g.user), muted: !g.muted });
            refreshStatus();
          } catch (e) { alertError(e); }
        },
      },
    ]);
  }
  const channels = chats.filter((c) => c.type === 'channel');

  useEffect(() => { refreshStatus(); }, []); // statusData is cached; refresh silently

  const statusRow = (g) => (
    <Pressable key={String(uid(g.user))} style={s.row}
      onPress={() => setViewer({ group: g, isMine: false })}
      onLongPress={() => muteGroup(g)}
      android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      <RingAvatar name={g.user?.name || g.user?.username} uri={api.abs(userAvatar(g.user))}
        size={49} segments={g.items.length} viewed={g.viewed} />
      <View style={[s.rowBody, s.rowDivider, { marginLeft: 11 }]}>
        <Text style={s.rowTitle} numberOfLines={1}>{g.user?.name || g.user?.username}</Text>
        <Text style={s.rowPreview}>{fmtTime(g.latest?.createdAt)}, {fmtClock(g.latest?.createdAt)}</Text>
      </View>
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      <MainHeader title="Updates" onCamera={() => ctx.postStatusFromCamera()}
        onSearch={() => ctx.setTab('chats')} onMenu={() => setMenu(true)} />
      <ScrollView contentContainerStyle={{ paddingBottom: 110 }}>
        <SectionLabel>Status</SectionLabel>
        <Pressable style={s.row} android_ripple={{ color: 'rgba(233,237,239,0.06)' }}
          onPress={() => (mine.length ? setViewer({ group: { user: me, items: mine }, isMine: true }) : push({ name: 'postStatus' }))}>
          <View>
            {mine.length
              ? <RingAvatar name={me?.name || me?.username} uri={api.abs(userAvatar(me))} size={49} segments={mine.length} />
              : <Avatar name={me?.name || me?.username} size={49} uri={api.abs(userAvatar(me))} />}
            <View style={s.plusBadge}><Ionicons name="add" size={16} color="#fff" /></View>
          </View>
          <View style={[s.rowBody, { marginLeft: mine.length ? 11 : 15 }]}>
            <Text style={s.rowTitle}>My status</Text>
            <Text style={s.rowPreview} numberOfLines={1}>
              {mine.length ? `${fmtTime(mine[mine.length - 1].createdAt)}, ${fmtClock(mine[mine.length - 1].createdAt)} · Tap to view` : 'Tap to add status update'}
            </Text>
          </View>
          <IconBtn name="pencil" color={C.muted} onPress={() => push({ name: 'postStatus' })} />
        </Pressable>

        {recent.length > 0 && <SectionLabel>Recent updates</SectionLabel>}
        {recent.map(statusRow)}
        {viewed.length > 0 && <SectionLabel>Viewed updates</SectionLabel>}
        {viewed.map(statusRow)}
        {mutedGroups.length > 0 && (
          <>
            <Pressable onPress={() => setMutedOpen(!mutedOpen)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 16 }}>
              <SectionLabel>Muted updates</SectionLabel>
              <Ionicons name={mutedOpen ? 'chevron-up' : 'chevron-down'} size={20} color={C.muted} />
            </Pressable>
            {mutedOpen && mutedGroups.map(statusRow)}
          </>
        )}
        {!groups.length && (
          <Text style={[s.hint, { paddingHorizontal: 16, marginTop: 6 }]}>
            No status updates yet. When your contacts post, they'll appear here for 24 hours.
          </Text>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 12, marginTop: 14 }}>
          <SectionLabel style={{ marginTop: 0 }}>Channels</SectionLabel>
          <Pressable onPress={() => push({ name: 'exploreChannels' })} hitSlop={8}
            style={{ backgroundColor: C.chip, borderRadius: 16, paddingHorizontal: 14, height: 32, justifyContent: 'center' }}>
            <Text style={{ color: C.text, fontSize: 14, fontWeight: '500' }}>Explore</Text>
          </Pressable>
        </View>
        <Text style={[s.hint, { paddingHorizontal: 16 }]}>Stay updated on topics that matter to you. Find channels to follow below.</Text>
        {channels.map((c) => (
          <ChatRow key={String(c.id)} chat={c} ctx={ctx} onPress={() => openChat(c)} />
        ))}
        <Pressable style={s.row} onPress={() => push({ name: 'exploreChannels' })}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="compass-outline" size={24} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>Find channels</Text>
            <Text style={s.rowPreview}>Explore and join channels</Text>
          </View>
        </Pressable>
        <Pressable style={s.row} onPress={() => push({ name: 'newChannel' })}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="add" size={24} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>Create channel</Text>
            <Text style={s.rowPreview}>Share updates with followers</Text>
          </View>
        </Pressable>
      </ScrollView>
      <Fab icon="camera" onPress={() => ctx.postStatusFromCamera()} />
      <Pressable style={s.fabSecondaryWrap} onPress={() => push({ name: 'postStatus' })}>
        <MaterialCommunityIcons name="pencil" size={20} color={C.accent} />
      </Pressable>
      <MenuModal visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'Status privacy', onPress: openPrivacy },
        { label: 'Create channel', onPress: () => push({ name: 'newChannel' }) },
        { label: 'Settings', onPress: () => push({ name: 'you' }) },
      ]} />
      {viewer && (
        <StatusViewer ctx={ctx} group={viewer.group} isMine={viewer.isMine}
          onClose={() => { setViewer(null); refreshStatus(); }} />
      )}
      <Modal visible={privacyOpen} transparent animationType="slide" onRequestClose={() => setPrivacyOpen(false)}>
        <View style={{ flex: 1, backgroundColor: C.bg, paddingTop: TOP_INSET }}>
          <ScreenHeader title="Status privacy" onBack={() => setPrivacyOpen(false)} />
          <Text style={[s.hint, { paddingHorizontal: 16, marginBottom: 8 }]}>
            Who can see your status updates. Changes apply to new updates, not ones already shared.
          </Text>
          <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
            {[['contacts', 'My contacts'], ['except', 'My contacts except…'], ['only', 'Only share with…']].map(([mode, label]) => (
              <Pressable key={mode} onPress={() => setPrivacyMode(mode)} style={s.row}>
                <Ionicons name={privacyMode === mode ? 'radio-button-on' : 'radio-button-off'} size={24}
                  color={privacyMode === mode ? C.accent : C.muted} />
                <View style={[s.rowBody, s.rowDivider, { marginLeft: 12 }]}>
                  <Text style={s.rowTitle}>{label}</Text>
                </View>
              </Pressable>
            ))}
            {privacyMode !== 'contacts' && people.map((u) => (
              <Pressable key={String(u.id)} style={s.row}
                onPress={() => setPrivacyIds((prev) => {
                  const next = { ...prev };
                  if (next[u.id]) delete next[u.id]; else next[u.id] = true;
                  return next;
                })}>
                <Avatar name={u.name || u.username} size={49} uri={api.abs(userAvatar(u))} />
                <View style={[s.rowBody, s.rowDivider, { marginLeft: 12, flexDirection: 'row', alignItems: 'center' }]}>
                  <Text style={[s.rowTitle, { flex: 1 }]}>{u.name || u.username}</Text>
                  <Ionicons name={privacyIds[u.id] ? 'checkbox' : 'square-outline'} size={24}
                    color={privacyIds[u.id] ? C.accent : C.muted} />
                </View>
              </Pressable>
            ))}
            {privacyMode !== 'contacts' && !people.length && (
              <Text style={[s.hint, { paddingHorizontal: 16 }]}>
                Chat with someone first — people you chat with appear here.
              </Text>
            )}
            <Pressable style={[s.primaryBtn, { margin: 16 }]} onPress={savePrivacy}>
              <Text style={s.primaryBtnText}>Save</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

function ExploreChannelsScreen({ ctx, pop }) {
  const { api, chats, openChat, push } = ctx;
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(true);
  const mine = chats.filter((c) => c.type === 'channel');
  const mineIds = new Set(mine.map((c) => String(c.id)));

  useEffect(() => {
    (async () => {
      for (const path of ['/api/channels', '/api/channels/explore']) {
        try {
          const data = await api.get(path);
          const list = asArray(data, ['channels', 'results']);
          if (list.length) { setFound(list); setBusy(false); return; }
        } catch { /* try next */ }
      }
      setFound([]);
      setBusy(false);
    })();
  }, [api]);

  async function join(channel) {
    try {
      const data = await api.post(`/api/chats/${channel.id}/join`);
      await ctx.refreshChats();
      openChat(data.chat || channel);
    } catch (e) { alertError(e); }
  }

  const others = (found || []).filter((c) => !mineIds.has(String(c.id)));
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Explore channels" onBack={pop} />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        {mine.length > 0 && <SectionLabel>Channels you follow</SectionLabel>}
        {mine.map((c) => <ChatRow key={String(c.id)} chat={c} ctx={ctx} onPress={() => openChat(c)} />)}
        <SectionLabel>Find channels to follow</SectionLabel>
        {busy ? <ActivityIndicator color={C.accent} style={{ marginTop: 24 }} />
          : others.length ? others.map((c) => (
            <View key={String(c.id)} style={s.row}>
              <Avatar name={c.name} size={49} uri={api.abs(chatAvatar(c, ctx.me))} icon="megaphone" />
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle} numberOfLines={1}>{c.name}</Text>
                <Text style={s.rowPreview} numberOfLines={1}>
                  {c.description || `${c.memberCount ?? c.followers ?? ''} followers`.trim()}
                </Text>
              </View>
              <Pressable onPress={() => join(c)}
                style={{ backgroundColor: C.chipActive, borderRadius: 16, paddingHorizontal: 16, height: 32, justifyContent: 'center' }}>
                <Text style={{ color: '#D9FDD3', fontSize: 14, fontWeight: '600' }}>Follow</Text>
              </Pressable>
            </View>
          )) : (
            <Text style={[s.hint, { paddingHorizontal: 16 }]}>
              No other channels to explore yet. Create one and invite people to follow it.
            </Text>
          )}
        <Pressable style={[s.primaryBtn, { marginHorizontal: 16, marginTop: 20 }]} onPress={() => push({ name: 'newChannel' })}>
          <Text style={s.primaryBtnText}>Create channel</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

/* ---------------- Communities + Broadcasts ---------------- */
function normalizeBroadcasts(data) {
  return asArray(data, ['broadcasts', 'lists', 'results']).map((b) => ({
    ...b,
    members: b.members || b.recipients || b.memberIds?.map((id) => ({ id })) || [],
  }));
}
const communityGroups = (c) => c?.groups || c?.chats || [];
const communityName = (c) => c?.name || 'Community';

function CommunitiesTab({ ctx }) {
  const { chats, push, openChat, api } = ctx;
  const [communities, setCommunities] = useState(null);
  const [menu, setMenu] = useState(false);
  const groups = chats.filter((c) => c.type === 'group');

  const load = useCallback(async () => {
    try { setCommunities(asArray(await api.get('/api/communities'), ['communities', 'results'])); }
    catch { setCommunities([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const mine = (communities || []).filter((c) => c.isMember !== false && c.joined !== false);
  const discover = (communities || []).filter((c) => c.isMember === false || c.joined === false);

  async function join(c) {
    try {
      await api.post(`/api/communities/${c.id}/join`);
      await load();
      push({ name: 'community', community: c });
    } catch (e) { alertError(e); }
  }

  const communityRow = (c, isMine) => (
    <Pressable key={String(c.id)} style={s.row}
      onPress={() => push({ name: 'community', community: c })}
      android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      <Avatar name={communityName(c)} size={49} uri={api.abs(c.photoUrl || c.avatarUrl || c.iconUrl)} icon="people" />
      <View style={[s.rowBody, s.rowDivider]}>
        <Text style={s.rowTitle} numberOfLines={1}>{communityName(c)}</Text>
        <Text style={s.rowPreview} numberOfLines={1}>
          {c.description || `${communityGroups(c).length || c.groupCount || 0} groups${c.memberCount ? ` · ${c.memberCount} members` : ''}`}
        </Text>
      </View>
      {!isMine && (
        <Pressable onPress={() => join(c)}
          style={{ backgroundColor: C.chipActive, borderRadius: 16, paddingHorizontal: 16, height: 32, justifyContent: 'center' }}>
          <Text style={{ color: '#D9FDD3', fontSize: 14, fontWeight: '600' }}>Join</Text>
        </Pressable>
      )}
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      <MainHeader title="Communities" onMenu={() => setMenu(true)} />
      <ScrollView contentContainerStyle={{ paddingBottom: 110 }}>
        <Pressable style={s.row} onPress={() => push({ name: 'newCommunity' })}
          android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="people" size={24} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>New community</Text>
            <Text style={s.rowPreview}>Bring your groups together in one place</Text>
          </View>
        </Pressable>

        <SectionLabel>Your communities</SectionLabel>
        {communities === null
          ? <ActivityIndicator color={C.accent} style={{ marginTop: 16 }} />
          : mine.length ? mine.map((c) => communityRow(c, true))
          : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No communities yet. Create one, or join one below.</Text>}

        {discover.length > 0 && <SectionLabel>Discover communities</SectionLabel>}
        {discover.map((c) => communityRow(c, false))}

        <SectionLabel>Your groups</SectionLabel>
        {groups.length ? groups.map((g) => (
          <ChatRow key={String(g.id)} chat={g} ctx={ctx} onPress={() => openChat(g)} />
        )) : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No groups yet. Create one to chat with many people at once.</Text>}
      </ScrollView>
      <Fab icon="people" onPress={() => push({ name: 'newCommunity' })} />
      <MenuModal visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'New community', onPress: () => push({ name: 'newCommunity' }) },
        { label: 'New group', onPress: () => push({ name: 'newGroup' }) },
        { label: 'Broadcasts', onPress: () => push({ name: 'broadcasts' }) },
        { label: 'Settings', onPress: () => push({ name: 'you' }) },
      ]} />
    </View>
  );
}

function NewCommunityScreen({ ctx, pop }) {
  const { api, push } = ctx;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the community a name.');
    setBusy(true);
    try {
      const data = await api.post('/api/communities', { name: name.trim(), description: description.trim() || undefined });
      const community = data.community || data;
      ctx.refreshChats();
      pop();
      if (community?.id) push({ name: 'community', community });
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
      <ScreenHeader title="New community" onBack={pop} />
      <View style={{ alignItems: 'center', paddingVertical: 24 }}>
        <View style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="people-outline" size={42} color={C.muted} />
        </View>
      </View>
      <View style={{ paddingHorizontal: 20 }}>
        <Text style={s.label}>Community name</Text>
        <TextInput style={s.underlineField} placeholder="e.g. Bera Tech family" placeholderTextColor={C.muted}
          value={name} onChangeText={setName} maxLength={100} autoFocus />
        <Text style={s.label}>Description</Text>
        <TextInput style={[s.underlineField, { minHeight: 64, textAlignVertical: 'top' }]}
          placeholder="What is this community about? (optional)" placeholderTextColor={C.muted}
          value={description} onChangeText={setDescription} multiline maxLength={500} />
        <Text style={s.hint}>A community brings related groups together, with an announcement group for admins.</Text>
        <Pressable style={[s.primaryBtn, { marginTop: 10 }]} onPress={create} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Create community</Text>}
        </Pressable>
      </View>
    </ScrollView>
  );
}

function CommunityDetailScreen({ ctx, pop, community: initial }) {
  const { api, chats, openChat } = ctx;
  const [community, setCommunity] = useState(initial);
  const [newGroupName, setNewGroupName] = useState('');
  const [adding, setAdding] = useState(false); // 'create' | 'existing' | null
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api.get(`/api/communities/${initial.id}`);
      setCommunity(data.community || data);
    } catch { /* keep what we have */ }
  }, [api, initial.id]);
  useEffect(() => { load(); }, [load]);

  const groups = communityGroups(community);
  const announcement = community.announcementGroup || community.announcement
    || groups.find((g) => g.announcement || g.isAnnouncement || g.type === 'announcement');
  const normalGroups = groups.filter((g) => String(g.id) !== String(announcement?.id));
  const isMember = community.isMember !== false && community.joined !== false;
  const myGroupIds = new Set(groups.map((g) => String(g.id)));
  const addable = chats.filter((c) => c.type === 'group' && !myGroupIds.has(String(c.id)));

  async function join() {
    setBusy(true);
    try { await api.post(`/api/communities/${community.id}/join`); await load(); ctx.refreshChats(); }
    catch (e) { alertError(e); } finally { setBusy(false); }
  }
  async function addGroup(payload) {
    setBusy(true);
    try {
      await api.post(`/api/communities/${community.id}/groups`, payload);
      setAdding(null); setNewGroupName('');
      await load(); ctx.refreshChats();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  const groupRow = (g, label) => {
    const chat = chats.find((c) => String(c.id) === String(g.id)) || g;
    return (
      <Pressable key={String(g.id)} style={s.row} onPress={() => openChat(chat)}
        android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
        <Avatar name={g.name || chatTitle(chat, ctx.me)} size={49}
          uri={api.abs(g.photoUrl || g.avatarUrl || chatAvatar(chat, ctx.me))}
          icon={label ? 'megaphone' : 'people'} />
        <View style={[s.rowBody, s.rowDivider]}>
          <Text style={s.rowTitle} numberOfLines={1}>{g.name || chatTitle(chat, ctx.me)}</Text>
          <Text style={s.rowPreview} numberOfLines={1}>
            {label || g.description || (g.lastMessage ? msgPreview(g.lastMessage, ctx.me) : 'Group')}
          </Text>
        </View>
        {(chat.unreadCount || g.unreadCount) > 0 && (
          <View style={s.badge}><Text style={s.badgeText}>{chat.unreadCount || g.unreadCount}</Text></View>
        )}
      </Pressable>
    );
  };

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title={communityName(community)}
        subtitle={`${groups.length} groups${community.memberCount ? ` · ${community.memberCount} members` : ''}`}
        onBack={pop}
        avatar={<Avatar name={communityName(community)} size={40}
          uri={api.abs(community.photoUrl || community.avatarUrl || community.iconUrl)} icon="people" />} />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        {!!community.description && (
          <Text style={[s.hint, { paddingHorizontal: 16, marginTop: 12 }]}>{community.description}</Text>
        )}
        {!isMember && (
          <Pressable style={[s.primaryBtn, { marginHorizontal: 16 }]} onPress={join} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Join community</Text>}
          </Pressable>
        )}
        {!!announcement && <SectionLabel>Announcements</SectionLabel>}
        {!!announcement && groupRow(announcement, 'Announcement group')}
        <SectionLabel>Groups</SectionLabel>
        {normalGroups.length ? normalGroups.map((g) => groupRow(g))
          : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No groups in this community yet.</Text>}
        {isMember && (
          <>
            <Pressable style={s.row} onPress={() => setAdding(adding === 'create' ? null : 'create')}>
              <View style={[s.roundBtn, { backgroundColor: '#0B1014' }]}>
                <Ionicons name="add" size={24} color="#fff" />
              </View>
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle}>Create a group</Text>
                <Text style={s.rowPreview}>Add a new group to this community</Text>
              </View>
            </Pressable>
            {adding === 'create' && (
              <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
                <TextInput style={s.underlineField} placeholder="Group name" placeholderTextColor={C.muted}
                  value={newGroupName} onChangeText={setNewGroupName} autoFocus maxLength={100} />
                <Pressable style={s.primaryBtn} disabled={busy || !newGroupName.trim()}
                  onPress={() => addGroup({ name: newGroupName.trim() })}>
                  {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Create group</Text>}
                </Pressable>
              </View>
            )}
            <Pressable style={s.row} onPress={() => setAdding(adding === 'existing' ? null : 'existing')}>
              <View style={[s.roundBtn, { backgroundColor: C.raised }]}>
                <Ionicons name="link-outline" size={22} color={C.accent} />
              </View>
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle}>Add an existing group</Text>
                <Text style={s.rowPreview}>Bring one of your groups in</Text>
              </View>
            </Pressable>
            {adding === 'existing' && (addable.length ? addable.map((g) => (
              <Pressable key={String(g.id)} style={s.row} onPress={() => addGroup({ groupId: g.id })}>
                <Avatar name={chatTitle(g, ctx.me)} size={49} uri={api.abs(chatAvatar(g, ctx.me))} icon="people" />
                <View style={[s.rowBody, s.rowDivider]}>
                  <Text style={s.rowTitle} numberOfLines={1}>{chatTitle(g, ctx.me)}</Text>
                  <Text style={s.rowPreview}>Tap to add to this community</Text>
                </View>
                <Ionicons name="add-circle-outline" size={26} color={C.accent} />
              </Pressable>
            )) : <Text style={[s.hint, { paddingHorizontal: 16 }]}>All your groups are already here, or you have none yet.</Text>)}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function BroadcastsScreen({ ctx, pop }) {
  const { api, push } = ctx;
  const [broadcasts, setBroadcasts] = useState([]);
  const load = useCallback(async () => {
    try { setBroadcasts(normalizeBroadcasts(await api.get('/api/broadcasts'))); }
    catch { setBroadcasts([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Broadcasts" onBack={pop} />
      <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
        <Pressable style={s.row} onPress={() => push({ name: 'newBroadcast' })}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <MaterialCommunityIcons name="broadcast" size={24} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>New broadcast</Text>
            <Text style={s.rowPreview}>Message many people at once</Text>
          </View>
        </Pressable>
        <SectionLabel>Your broadcast lists</SectionLabel>
        {broadcasts.length ? broadcasts.map((b) => (
          <Pressable key={String(b.id)} style={s.row}
            onPress={() => push({ name: 'broadcast', broadcast: b })}
            onLongPress={() => Alert.alert('BeraChat', `Delete broadcast list “${b.name || 'Broadcast'}”?`, [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Delete', style: 'destructive',
                onPress: async () => {
                  try { await api.del(`/api/broadcasts/${b.id}`); load(); }
                  catch (e) { alertError(e); }
                },
              },
            ])}>
            <Avatar name={b.name || 'Broadcast'} size={49} icon="megaphone" />
            <View style={[s.rowBody, s.rowDivider]}>
              <View style={s.rowTop}>
                <Text style={s.rowTitle} numberOfLines={1}>{b.name || 'Broadcast list'}</Text>
                <Text style={s.rowTime}>{fmtTime(b.lastMessage?.createdAt || b.updatedAt)}</Text>
              </View>
              <Text style={s.rowPreview} numberOfLines={1}>
                {b.lastMessage ? msgPreview(b.lastMessage, ctx.me) : `${b.members.length} recipients`}
              </Text>
            </View>
          </Pressable>
        )) : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No broadcast lists yet.</Text>}
      </ScrollView>
      <Fab icon="add" onPress={() => push({ name: 'newBroadcast' })} />
    </View>
  );
}

function BroadcastScreen({ ctx, pop, broadcast }) {
  const { api } = ctx;
  const [text, setText] = useState('');
  const [sent, setSent] = useState([]);
  const [busy, setBusy] = useState(false);
  const members = broadcast.members || [];

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/broadcasts/${broadcast.id}/send`, { text: body });
      setSent((prev) => [...prev, { id: Date.now(), body, createdAt: new Date().toISOString() }]);
      setText('');
      ctx.refreshChats();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScreenHeader title={broadcast.name || 'Broadcast list'}
        subtitle={`${members.length} recipients`} onBack={pop}
        avatar={<Avatar name={broadcast.name || 'Broadcast'} size={40} icon="megaphone" />} />
      <View style={{ backgroundColor: C.surface, paddingHorizontal: 16, paddingVertical: 10 }}>
        <Text style={s.hint}>
          Recipients get this as a normal message in your chat with them. Only people who have
          saved your number will receive broadcast messages.
        </Text>
        {!!members.length && (
          <Text style={[s.rowPreview, { marginTop: 2 }]} numberOfLines={2}>
            {members.map((m) => (m.user || m).name || (m.user || m).username).filter(Boolean).join(', ')}
          </Text>
        )}
      </View>
      <Wallpaper>
        <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 20 }}>
          {sent.map((m) => (
            <View key={m.id} style={[s.bubbleWrap, { alignItems: 'flex-end' }]}>
              <View style={[s.bubble, { backgroundColor: C.out, borderTopRightRadius: 0 }]}>
                <Text style={s.msgText}>{m.body}</Text>
                <View style={s.metaRow}><Text style={s.meta}>{fmtClock(m.createdAt)}</Text><Ticks status="delivered" /></View>
              </View>
            </View>
          ))}
          {!sent.length && (
            <View style={s.dateChipWrap}><Text style={s.dateChip}>Send a message to {members.length} people</Text></View>
          )}
        </ScrollView>
      </Wallpaper>
      <View style={s.composer}>
        <View style={s.composerBox}>
          <TextInput style={s.composerInput} placeholder="Message" placeholderTextColor={C.muted}
            value={text} onChangeText={setText} multiline />
        </View>
        <Pressable style={s.sendBtn} onPress={send} disabled={busy || !text.trim()}>
          {busy ? <ActivityIndicator color="#0B141A" size="small" /> : <Ionicons name="send" size={20} color="#0B141A" />}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

/* ---------------- Calls (links + log; live calling coming soon) ---------------- */
function CallsTab({ ctx }) {
  const { api, chats, me, openChat, push } = ctx;
  const [menu, setMenu] = useState(false);
  const [log, setLog] = useState(null);
  const [link, setLink] = useState(null); // {code,url,type}
  const favourites = chats.filter((c) => c.favourite && c.type === 'dm');

  const load = useCallback(async () => {
    try { setLog(asArray(await api.get('/api/calls'), ['calls', 'log', 'results'])); }
    catch { setLog([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function createLink(type) {
    try {
      const data = await api.post('/api/calls/link', { type });
      const url = data.url || (data.code ? `berachat://call/${data.code}` : null);
      if (!url) throw new Error('Server did not return a call link.');
      setLink({ ...data, url, type });
    } catch (e) { alertError(e); }
  }
  function chooseLinkType() {
    Alert.alert('Create call link', 'Anyone with the link can join once calling launches.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Video', onPress: () => createLink('video') },
      { text: 'Voice', onPress: () => createLink('audio') },
    ]);
  }
  async function attemptCall(chat, type) {
    const peer = chatPeer(chat, me);
    try {
      await api.post('/api/calls/log', { type, chatId: chat.id, peerId: peer ? uid(peer) : undefined, direction: 'outgoing', status: 'failed' });
      load();
    } catch { /* log endpoint may not be live yet */ }
    Alert.alert('BeraChat',
      `${type === 'video' ? 'Video' : 'Voice'} calling is coming soon — it is not live in this version yet, so nobody was rung. You can create a call link to share, or message ${peer?.name || 'them'} instead.`,
      [
        { text: 'Message instead', onPress: () => openChat(chat) },
        { text: 'OK', style: 'cancel' },
      ]);
  }

  return (
    <View style={{ flex: 1 }}>
      <MainHeader title="Calls" onSearch={() => ctx.setTab('chats')} onMenu={() => setMenu(true)} />
      <ScrollView contentContainerStyle={{ paddingBottom: 110 }}>
        <Pressable style={s.row} onPress={chooseLinkType}
          android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="link" size={22} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>Create call link</Text>
            <Text style={s.rowPreview}>Share a link for your BeraChat call</Text>
          </View>
        </Pressable>
        {!!link && (
          <View style={{ marginHorizontal: 16, marginVertical: 8, backgroundColor: C.surface, borderRadius: 14, padding: 14 }}>
            <Text style={[s.rowTitle, { fontSize: 15 }]}>{link.type === 'video' ? 'Video' : 'Voice'} call link</Text>
            <Text style={[s.rowPreview, { marginVertical: 6 }]} selectable>{link.url}</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable style={[s.chip, s.chipActive]}
                onPress={async () => { await Clipboard.setStringAsync(link.url); Alert.alert('BeraChat', 'Call link copied.'); }}>
                <Text style={[s.chipText, { color: '#D9FDD3' }]}>Copy link</Text>
              </Pressable>
              <Pressable style={[s.chip, s.chipActive]}
                onPress={() => Share.share({ message: `Join my BeraChat call: ${link.url}` })}>
                <Text style={[s.chipText, { color: '#D9FDD3' }]}>Share link</Text>
              </Pressable>
            </View>
          </View>
        )}

        <SectionLabel>Favourites</SectionLabel>
        {favourites.length ? favourites.map((c) => {
          const peer = chatPeer(c, me);
          return (
            <View key={String(c.id)} style={s.row}>
              <Avatar name={chatTitle(c, me)} size={49} uri={api.abs(chatAvatar(c, me))} />
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle} numberOfLines={1}>{chatTitle(c, me)}</Text>
                <Text style={s.rowPreview} numberOfLines={1}>{peer?.phone || `@${peer?.username || ''}`}</Text>
              </View>
              <IconBtn name="call-outline" color={C.accent} onPress={() => attemptCall(c, 'audio')} />
              <IconBtn name="videocam-outline" color={C.accent} onPress={() => attemptCall(c, 'video')} />
            </View>
          );
        }) : (
          <Pressable style={s.row} onPress={() => ctx.setTab('chats')}>
            <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
              <Ionicons name="heart" size={22} color="#0B141A" />
            </View>
            <View style={[s.rowBody, s.rowDivider]}>
              <Text style={s.rowTitle}>Add favourite</Text>
              <Text style={s.rowPreview}>Long-press a chat and tap Add to favourites</Text>
            </View>
          </Pressable>
        )}

        <SectionLabel>Recent</SectionLabel>
        {log === null ? <ActivityIndicator color={C.accent} style={{ marginTop: 16 }} />
          : log.length ? log.map((entry, i) => {
            const user = entry.user || entry.peer || entry.contact || {};
            const name = entry.name || user.name || user.username || 'BeraChat call';
            const type = entry.type || 'audio';
            return (
              <View key={String(entry.id ?? i)} style={s.row}>
                <Avatar name={name} size={49} uri={api.abs(userAvatar(user))} icon={entry.code ? 'link' : undefined} />
                <View style={[s.rowBody, s.rowDivider]}>
                  <Text style={[s.rowTitle, /missed/i.test(entry.status || '') && { color: C.danger }]} numberOfLines={1}>{name}</Text>
                  <Text style={s.rowPreview} numberOfLines={1}>
                    {type === 'video' ? 'Video' : 'Voice'}{entry.status ? ` · ${entry.status}` : ''} · {fmtTime(entry.createdAt || entry.startedAt)}
                  </Text>
                </View>
                <Ionicons name={type === 'video' ? 'videocam-outline' : 'call-outline'} size={22} color={C.accent} />
              </View>
            );
          }) : (
            <EmptyState icon="call-outline" title="No calls yet"
              hint="Voice and video calling is coming soon — it is not live in this version yet. Call links and your call log will appear here." />
          )}
        <Text style={[s.hint, { paddingHorizontal: 16, marginTop: 8 }]}>
          Honest note: live voice/video calling is still being built. Nothing rings yet — links and logs are ready for when it launches.
        </Text>
      </ScrollView>
      <Fab icon="call" onPress={chooseLinkType} />
      <MenuModal visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'Create call link', onPress: chooseLinkType },
        { label: 'Settings', onPress: () => push({ name: 'you' }) },
      ]} />
    </View>
  );
}

/* ---------------- You / Profile / Settings ---------------- */
function SettingsRow({ icon, lib, title, subtitle, onPress, danger, right }) {
  const Icon = lib === 'mci' ? MaterialCommunityIcons : Ionicons;
  return (
    <Pressable style={s.settingsRow} onPress={onPress} android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      <Icon name={icon} size={24} color={danger ? C.danger : C.muted} style={{ marginHorizontal: 4 }} />
      <View style={{ flex: 1, marginLeft: 14 }}>
        <Text style={[s.settingsTitle, danger && { color: C.danger }]}>{title}</Text>
        {!!subtitle && <Text style={s.rowPreview} numberOfLines={1}>{subtitle}</Text>}
      </View>
      {right}
    </Pressable>
  );
}

function YouTab({ ctx }) {
  const { me, api, push } = ctx;
  const [menu, setMenu] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusText, setStatusText] = useState(me?.statusText || '');

  async function saveStatus() {
    const value = statusText.trim();
    setEditingStatus(false);
    try {
      const data = await api.patch('/api/me', { statusText: value });
      ctx.setMe(data.user || { ...me, statusText: value });
    } catch (e) { alertError(e); }
  }

  const rows = [
    ['diamond-outline', 'Subscriptions', 'Free plan · Premium coming soon', 'subscriptions'],
    ['laptop-outline', 'Linked devices', 'Use BeraChat on other devices', 'linkedDevices'],
    ['hardware-chip-outline', 'Bots', 'Create bots and manage bot tokens', 'bots'],
    ['key-outline', 'Account', 'Security, username, phone', 'account'],
    ['lock-closed-outline', 'Privacy', 'Last seen, profile photo, about', 'privacy'],
    ['list-outline', 'Lists', 'Favourites and your chat lists', 'lists'],
    ['chatbubbles-outline', 'Chats', 'Wallpaper and chat settings', 'chatSettings'],
    ['color-palette-outline', 'Appearance', 'Theme and chat colour', 'appearance'],
    ['megaphone-outline', 'Broadcasts', 'Message many people at once', 'broadcasts'],
    ['calendar-outline', 'Events', 'Plan and RSVP to events', 'events'],
    ['notifications-outline', 'Notifications', 'Message tones and alerts', 'notifications'],
    ['folder-outline', 'Storage and data', 'Usage and auto-download', 'storage'],
    ['accessibility-outline', 'Accessibility', 'Font size and animations', 'accessibility'],
    ['language-outline', 'App language', 'English', 'language'],
    ['help-circle-outline', 'Help and feedback', 'FAQ, contact us, about', 'help'],
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={s.mainHeader}>
        <Pressable onPress={() => ctx.pop()} hitSlop={10} style={{ marginRight: 8 }}>
          <Ionicons name="arrow-back" size={24} color={C.text} />
        </Pressable>
        <Text style={[s.mainTitle, { flex: 1 }]} numberOfLines={1}>{me?.name || me?.username}</Text>
        <IconBtn name="search" onPress={() => push({ name: 'newChat' })} />
        <IconBtn name="qr-code-outline" onPress={() => push({ name: 'qr' })} />
        <IconBtn name="pencil" onPress={() => push({ name: 'editProfile' })} />
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={{ alignItems: 'center', paddingTop: 14, paddingHorizontal: 20 }}>
          <Pressable onPress={() => { setStatusText(me?.statusText || ''); setEditingStatus(true); }}
            style={{
              marginBottom: 10, backgroundColor: C.searchFill, borderRadius: 18,
              paddingHorizontal: 16, paddingVertical: 10, maxWidth: '92%',
            }}>
            <Text style={{ color: me?.statusText ? C.text : C.muted, fontSize: 15, textAlign: 'center' }} numberOfLines={2}>
              {me?.statusText || 'Add a status…'}
            </Text>
          </Pressable>
          <Pressable onPress={() => push({ name: 'editProfile' })}>
            <Avatar name={me?.name || me?.username} size={160} uri={api.abs(userAvatar(me))} />
            <View style={[s.plusBadge, { width: 47, height: 47, borderRadius: 23.5, right: 4, bottom: 4 }]}>
              <Ionicons name="camera" size={22} color="#0B1014" />
            </View>
          </Pressable>
          <Pressable style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12, gap: 2 }}
            onPress={() => setSwitcher(true)} hitSlop={8}>
            <Text style={{ color: C.text, fontSize: 24, fontWeight: '600' }} numberOfLines={1}>
              {me?.name || me?.username}
            </Text>
            <Ionicons name="chevron-down" size={20} color={C.muted} />
          </Pressable>
          <Text style={[s.rowPreview, { fontSize: 15, marginTop: 2 }]} numberOfLines={1}>
            @{me?.username}{me?.phone ? ` · ${me.phone}` : ''}
          </Text>
        </View>
        <View style={{ height: 1, backgroundColor: C.divider, marginVertical: 14 }} />
        {rows.map(([icon, title, subtitle, screen]) => (
          <SettingsRow key={screen} icon={icon} title={title} subtitle={subtitle}
            onPress={() => push({ name: screen })} />
        ))}
        <SettingsRow icon="person-add-outline" title="Invite a friend" subtitle="Share BeraChat with people you know"
          onPress={() => Share.share({ message: `Chat with me on BeraChat! Find me as @${me?.username}.` })} />
        <SettingsRow icon="star-outline" title="Starred messages" subtitle="Messages you starred"
          onPress={() => push({ name: 'starred' })} />
        <View style={{ height: 1, backgroundColor: C.divider, marginVertical: 6 }} />
        <SettingsRow icon="log-out-outline" title="Log out" danger
          onPress={() => Alert.alert('BeraChat', 'Log out of this account on this phone?', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Log out', style: 'destructive', onPress: ctx.logout },
          ])} />
        <Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>BeraChat {APP_VERSION} by Bera Tech</Text>
      </ScrollView>

      {/* account switcher */}
      <Modal visible={switcher} transparent animationType="slide" onRequestClose={() => setSwitcher(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}
          onPress={() => setSwitcher(false)}>
          <Pressable style={{ backgroundColor: C.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 28, paddingTop: 10 }}>
            <View style={{ alignSelf: 'center', width: 32, height: 4, borderRadius: 2, backgroundColor: C.muted, marginBottom: 12 }} />
            {(ctx.accounts || []).map((acc) => {
              const current = String(acc.user?.id) === String(me?.id) && acc.server === ctx.server;
              return (
                <Pressable key={`${acc.server}:${acc.user?.id || acc.user?.username}`} style={s.row}
                  onPress={() => { setSwitcher(false); if (!current) ctx.switchAccount(acc); }}>
                  <Avatar name={acc.user?.name || acc.user?.username} size={49}
                    uri={makeApi(acc.server, null).abs(userAvatar(acc.user))} />
                  <View style={[s.rowBody, s.rowDivider]}>
                    <Text style={s.rowTitle} numberOfLines={1}>{acc.user?.name || acc.user?.username}</Text>
                    <Text style={s.rowPreview} numberOfLines={1}>@{acc.user?.username}{acc.user?.phone ? ` · ${acc.user.phone}` : ''}</Text>
                  </View>
                  {current && <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: C.bright, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="checkmark" size={16} color="#0B1014" /></View>}
                </Pressable>
              );
            })}
            <Pressable style={s.row} onPress={() => { setSwitcher(false); ctx.addAccount(); }}>
              <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
                <Ionicons name="add" size={24} color="#0B141A" />
              </View>
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle}>Add BeraChat account</Text>
                <Text style={s.rowPreview}>Log in or register another account</Text>
              </View>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* status bubble editor */}
      <Modal visible={editingStatus} transparent animationType="fade" onRequestClose={() => setEditingStatus(false)}>
        <Pressable style={s.modalBg} onPress={() => setEditingStatus(false)}>
          <Pressable style={[s.actionSheet, { padding: 18 }]}>
            <Text style={[s.rowTitle, { marginBottom: 10 }]}>Your status</Text>
            <TextInput style={s.field} placeholder="What's on your mind?" placeholderTextColor={C.muted}
              value={statusText} onChangeText={setStatusText} maxLength={80} autoFocus />
            <Pressable style={s.primaryBtn} onPress={saveStatus}>
              <Text style={s.primaryBtnText}>Save status</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <MenuModal visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'Profile', onPress: () => push({ name: 'editProfile' }) },
        { label: 'My QR code', onPress: () => push({ name: 'qr' }) },
        { label: 'Scan code', onPress: () => push({ name: 'scanQr' }) },
        { label: 'Starred messages', onPress: () => push({ name: 'starred' }) },
      ]} />
    </View>
  );
}

function EditProfileScreen({ ctx, pop }) {
  const { api, me, setMe } = ctx;
  const [name, setName] = useState(me?.name || '');
  const [about, setAbout] = useState(me?.about || '');
  const [statusText, setStatusText] = useState(me?.statusText || '');
  const [username, setUsername] = useState(me?.username || '');
  const [phone, setPhone] = useState(me?.phone || '');
  const [links, setLinks] = useState(Array.isArray(me?.links) ? me.links : []);
  const [avatarUri, setAvatarUri] = useState(api.abs(userAvatar(me)));
  const [busy, setBusy] = useState(false);

  async function pickAvatar() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('BeraChat', 'Photo permission is needed to set a profile photo.');
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85, allowsEditing: true, aspect: [1, 1] });
      if (res.canceled || !res.assets?.length) return;
      setBusy(true);
      const url = await api.upload(res.assets[0].uri, res.assets[0].mimeType);
      const data = await api.patch('/api/me', { avatarUrl: url, photoUrl: url });
      const user = data.user || { ...me, photoUrl: url, avatarUrl: url };
      setMe(user);
      setAvatarUri(api.abs(url));
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true);
    try {
      const cleanLinks = links
        .map((l) => ({ label: (l.label || '').trim(), url: (l.url || '').trim() }))
        .filter((l) => l.url)
        .map((l) => ({ label: l.label || l.url, url: /^https?:\/\//i.test(l.url) ? l.url : `https://${l.url}` }));
      const payload = { name: name.trim(), about: about.trim(), statusText: statusText.trim(), links: cleanLinks };
      if (username.trim() && username.trim() !== me?.username) payload.username = username.trim();
      if (phone.trim() && phone.trim() !== me?.phone) payload.phone = phone.trim();
      const data = await api.patch('/api/me', payload);
      setMe(data.user || { ...me, ...payload });
      Alert.alert('BeraChat', 'Profile saved.');
      pop();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }

  const fieldRow = (icon, label, value, setValue, props = {}, hint) => (
    <View style={{ flexDirection: 'row', paddingHorizontal: 20, paddingTop: 16 }}>
      <Ionicons name={icon} size={22} color={C.muted} style={{ marginTop: 22, marginRight: 18 }} />
      <View style={{ flex: 1 }}>
        <Text style={s.label}>{label}</Text>
        <TextInput style={s.underlineField} value={value} onChangeText={setValue}
          placeholderTextColor={C.muted} {...props} />
        {!!hint && <Text style={[s.hint, { fontSize: 13 }]}>{hint}</Text>}
      </View>
    </View>
  );

  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Profile" onBack={pop}
        right={<IconBtn name="qr-code-outline" color={C.accent} onPress={() => ctx.push({ name: 'qr' })} />} />
      <View style={{ alignItems: 'center', paddingVertical: 22 }}>
        <Pressable onPress={pickAvatar}>
          <Avatar name={me?.name || me?.username} size={160} uri={avatarUri} />
          <View style={[s.plusBadge, { width: 46, height: 46, borderRadius: 23, right: 4, bottom: 4 }]}>
            <Ionicons name="camera" size={22} color="#fff" />
          </View>
        </Pressable>
        {busy && <ActivityIndicator color={C.accent} style={{ marginTop: 10 }} />}
      </View>
      {fieldRow('person-outline', 'Name', name, setName, { placeholder: 'Your name' },
        'This is not your username. This name will be visible to your BeraChat contacts.')}
      {fieldRow('information-circle-outline', 'About', about, setAbout,
        { placeholder: 'Hey there! I am using BeraChat.' })}
      {fieldRow('chatbubble-ellipses-outline', 'Status', statusText, setStatusText,
        { placeholder: "What's on your mind?", maxLength: 80 })}
      {fieldRow('at-outline', 'Username', username, setUsername,
        { placeholder: 'username', autoCapitalize: 'none', autoCorrect: false })}
      {fieldRow('call-outline', 'Phone', phone, setPhone,
        { placeholder: '0712345678', keyboardType: 'phone-pad' })}

      <View style={{ flexDirection: 'row', paddingHorizontal: 20, paddingTop: 16 }}>
        <Ionicons name="link-outline" size={22} color={C.muted} style={{ marginTop: 22, marginRight: 18 }} />
        <View style={{ flex: 1 }}>
          <Text style={s.label}>Links</Text>
          {links.map((link, i) => (
            <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <TextInput style={[s.underlineField, { marginBottom: 0 }]} value={link.label || ''}
                  placeholder="Label (e.g. Instagram)" placeholderTextColor={C.muted}
                  onChangeText={(v) => setLinks(links.map((l, j) => (j === i ? { ...l, label: v } : l)))} />
                <TextInput style={s.underlineField} value={link.url || ''}
                  placeholder="https://…" placeholderTextColor={C.muted}
                  autoCapitalize="none" autoCorrect={false} keyboardType="url"
                  onChangeText={(v) => setLinks(links.map((l, j) => (j === i ? { ...l, url: v } : l)))} />
              </View>
              <IconBtn name="trash-outline" color={C.danger}
                onPress={() => setLinks(links.filter((_, j) => j !== i))} />
            </View>
          ))}
          <Pressable style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 }}
            onPress={() => setLinks([...links, { label: '', url: '' }])}>
            <Ionicons name="add-circle-outline" size={22} color={C.accent} />
            <Text style={{ color: C.accent, fontSize: 15, fontWeight: '600' }}>Add link</Text>
          </Pressable>
        </View>
      </View>

      <Pressable style={[s.primaryBtn, { marginHorizontal: 20, marginTop: 18 }]} onPress={save} disabled={busy}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Save</Text>}
      </Pressable>
    </ScrollView>
  );
}

const PRIVACY_OPTIONS = [['everyone', 'Everyone'], ['contacts', 'My contacts'], ['nobody', 'Nobody']];
function PrivacyScreen({ ctx, pop }) {
  const { api, me, setMe } = ctx;
  const [privacy, setPrivacy] = useState(me?.privacy || { lastSeen: 'everyone', photo: 'everyone', about: 'everyone' });
  const [editing, setEditing] = useState(null); // 'lastSeen' | 'photo' | 'about'

  useEffect(() => {
    AsyncStorage.getItem('berachat.privacy').then((v) => {
      if (v && !me?.privacy) { try { setPrivacy(JSON.parse(v)); } catch { /* ignore */ } }
    }).catch(() => {});
  }, [me]);

  async function choose(key, value) {
    const next = { ...privacy, [key]: value };
    setPrivacy(next);
    setEditing(null);
    AsyncStorage.setItem('berachat.privacy', JSON.stringify(next)).catch(() => {});
    try {
      const data = await api.patch('/api/me', { privacy: next });
      if (data.user) setMe(data.user);
    } catch { /* saved on this phone; server may not support privacy yet */ }
  }

  const label = (v) => PRIVACY_OPTIONS.find(([k]) => k === v)?.[1] || 'Everyone';
  const rows = [
    ['lastSeen', 'Last seen and online', 'eye-outline'],
    ['photo', 'Profile photo', 'image-outline'],
    ['about', 'About', 'information-circle-outline'],
  ];
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Privacy" onBack={pop} />
      <SectionLabel>Who can see my personal info</SectionLabel>
      {rows.map(([key, title, icon]) => (
        <SettingsRow key={key} icon={icon} title={title} subtitle={label(privacy[key])}
          onPress={() => setEditing(key)} />
      ))}
      <Text style={[s.hint, { paddingHorizontal: 20, marginTop: 14 }]}>
        If you don't share your last seen, you won't be able to see other people's last seen.
      </Text>
      <Modal visible={!!editing} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <Pressable style={s.modalBg} onPress={() => setEditing(null)}>
          <Pressable style={s.actionSheet}>
            <Text style={[s.rowTitle, { padding: 8 }]}>
              {rows.find(([k]) => k === editing)?.[1]}
            </Text>
            {PRIVACY_OPTIONS.map(([value, text]) => (
              <Pressable key={value} style={s.actionRow} onPress={() => choose(editing, value)}>
                <Ionicons name={privacy[editing] === value ? 'radio-button-on' : 'radio-button-off'}
                  size={22} color={privacy[editing] === value ? C.accent : C.muted} />
                <Text style={s.actionText}>{text}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function StarredScreen({ ctx, pop }) {
  const { api, chats, me, openChat } = ctx;
  const [items, setItems] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const data = await api.get('/api/starred');
        const remote = asArray(data, ['messages', 'starred', 'results']);
        const remoteIds = new Set(remote.map((m) => String(m.id)));
        setItems([...remote, ...(ctx.localStarred || []).filter((m) => !remoteIds.has(String(m.id)))]);
      } catch { setItems(ctx.localStarred || []); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Starred messages" onBack={pop} />
      {items === null ? <ActivityIndicator color={C.accent} style={{ marginTop: 32 }} /> : (
        <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
          data={items}
          keyExtractor={(m, i) => String(m.id ?? i)}
          renderItem={({ item: m }) => {
            const chat = chats.find((c) => String(c.id) === String(m.chatId));
            const sender = m.senderId === me.id ? 'You' : (senderOf(m, chat)?.name || chatTitle(chat, me) || 'Chat');
            return (
              <Pressable style={{ paddingHorizontal: 14, paddingVertical: 10 }}
                onPress={() => chat && openChat(chat)}>
                <View style={s.rowTop}>
                  <Text style={{ color: C.text, fontSize: 15, fontWeight: '600' }} numberOfLines={1}>
                    {sender}{chat && chat.type !== 'dm' ? ` · ${chatTitle(chat, me)}` : ''}
                  </Text>
                  <Text style={s.rowTime}>{fmtTime(m.createdAt)}</Text>
                </View>
                <View style={[s.bubble, { backgroundColor: m.senderId === me.id ? C.out : C.inc, alignSelf: 'flex-start', marginTop: 6 }]}>
                  {m.type === 'image' && m.mediaUrl
                    ? <CachedImage source={{ uri: api.abs(m.mediaUrl) }} style={{ width: 200, height: 150, borderRadius: 6 }} resizeMode="cover" />
                    : <Text style={s.msgText}>{msgPreview(m, me)}</Text>}
                  <View style={s.metaRow}><Text style={s.meta}>{fmtClock(m.createdAt)}</Text></View>
                </View>
              </Pressable>
            );
          }}
          ListEmptyComponent={(
            <EmptyState icon="star-outline" title="No starred messages"
              hint="Long-press a message and tap Star to keep it here." />
          )}
        />
      )}
    </View>
  );
}

function ToggleSettingsScreen({ ctx, pop, kind }) {
  const isNotif = kind === 'notifications';
  const [on, setOn] = useState(true);
  const [enterSend, setEnterSend] = useState(false);
  const key = isNotif ? 'berachat.notif' : 'berachat.wallpaperDots';
  useEffect(() => {
    AsyncStorage.getItem(key).then((v) => { if (v !== null) setOn(v === '1'); }).catch(() => {});
    AsyncStorage.getItem('berachat.enterSend').then((v) => setEnterSend(v === '1')).catch(() => {});
  }, [key]);
  function toggle(v) {
    setOn(v);
    AsyncStorage.setItem(key, v ? '1' : '0').catch(() => {});
    if (!isNotif) ctx.setPref('wallpaper', v ? 'pattern' : 'solid');
  }
  const sw = (value, fn) => (
    <Switch value={value} onValueChange={fn}
      trackColor={{ true: C.accentDim, false: C.raised }} thumbColor={value ? C.accent : C.muted} />
  );
  if (isNotif) {
    return (
      <View style={{ flex: 1 }}>
        <ScreenHeader title="Notifications" onBack={pop} />
        <SettingsRow icon="notifications-outline" title="Message notifications"
          subtitle="Show alerts for new messages" right={sw(on, toggle)} />
        <Text style={[s.hint, { paddingHorizontal: 20, marginTop: 12 }]}>
          Push notifications are not in this version yet — this setting is saved on this phone for when they arrive.
        </Text>
      </View>
    );
  }
  const wallpapers = [
    ['pattern', 'BeraChat pattern'], ['solid', 'Solid'],
    ['#0B141A', 'Midnight'], ['#102A43', 'Deep blue'], ['#1B2A1E', 'Forest'],
    ['#2A1B2E', 'Plum'], ['#ECE5DD', 'Classic light'],
  ];
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Chats" onBack={pop} />
      <SectionLabel>Chat wallpaper</SectionLabel>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 16, gap: 12 }}>
        {wallpapers.map(([value, label]) => {
          const active = (ctx.prefs.wallpaper || 'pattern') === value;
          return (
            <Pressable key={value} onPress={() => ctx.setPref('wallpaper', value)}
              style={{ alignItems: 'center', width: 72 }}>
              <View style={{
                width: 64, height: 96, borderRadius: 10,
                backgroundColor: value.startsWith('#') ? value : C.wallpaper,
                borderWidth: active ? 3 : 1, borderColor: active ? C.accent : C.divider,
                alignItems: 'center', justifyContent: 'center',
              }}>
                {value === 'pattern' && <Text style={{ color: C.muted, fontSize: 18 }}>•••</Text>}
                {active && <Ionicons name="checkmark-circle" size={22} color={C.accent} />}
              </View>
              <Text style={{ color: C.muted, fontSize: 12, marginTop: 4, textAlign: 'center' }}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      <SectionLabel>Chat settings</SectionLabel>
      <SettingsRow icon="image-outline" title="Chat wallpaper pattern"
        subtitle="Subtle pattern behind conversations" right={sw(on, toggle)} />
      <SettingsRow icon="return-down-forward-outline" title="Enter is send"
        subtitle="Pressing enter sends the message"
        right={sw(enterSend, (v) => { setEnterSend(v); AsyncStorage.setItem('berachat.enterSend', v ? '1' : '0').catch(() => {}); })} />
      <SettingsRow icon="archive-outline" title="Archived chats"
        subtitle="Chats you archived" onPress={() => ctx.push({ name: 'archived' })} />
      <SettingsRow icon="star-outline" title="Starred messages"
        subtitle="Messages you starred" onPress={() => ctx.push({ name: 'starred' })} />
    </ScrollView>
  );
}

/* ---------------- Settings: account / lists / appearance / events / etc ---------------- */
function AccountScreen({ ctx, pop }) {
  const { me, api, push } = ctx;
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  async function changePassword() {
    if (!currentPw || newPw.length < 6) return Alert.alert('BeraChat', 'Enter your current password and a new one (at least 6 characters).');
    setBusy(true);
    try {
      await api.post('/api/me/password', { currentPassword: currentPw, newPassword: newPw });
      setChanging(false); setCurrentPw(''); setNewPw('');
      Alert.alert('BeraChat', 'Password changed.');
    } catch (e) {
      Alert.alert('BeraChat', /404|not found/i.test(e.message)
        ? 'Changing your password in the app is not available on this server yet.'
        : e.message);
    } finally { setBusy(false); }
  }
  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Account" onBack={pop} />
      <SettingsRow icon="person-outline" title="Profile" subtitle={`${me?.name || ''} · @${me?.username || ''}`}
        onPress={() => push({ name: 'editProfile' })} />
      <SettingsRow icon="at-outline" title="Username" subtitle={`@${me?.username || ''}`}
        onPress={() => push({ name: 'editProfile' })} />
      <SettingsRow icon="call-outline" title="Phone number" subtitle={me?.phone || 'Not set'}
        onPress={() => push({ name: 'editProfile' })} />
      <SettingsRow icon="qr-code-outline" title="My QR code" subtitle="Let people scan to chat with you"
        onPress={() => push({ name: 'qr' })} />
      <SectionLabel>Security</SectionLabel>
      <SettingsRow icon="lock-closed-outline" title="Change password"
        subtitle="Update the password for this account" onPress={() => setChanging(!changing)} />
      {changing && (
        <View style={{ paddingHorizontal: 20 }}>
          <TextInput style={s.field} placeholder="Current password" placeholderTextColor={C.muted}
            value={currentPw} onChangeText={setCurrentPw} secureTextEntry />
          <TextInput style={s.field} placeholder="New password" placeholderTextColor={C.muted}
            value={newPw} onChangeText={setNewPw} secureTextEntry />
          <Pressable style={s.primaryBtn} onPress={changePassword} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Change password</Text>}
          </Pressable>
        </View>
      )}
      <SettingsRow icon="shield-checkmark-outline" title="Privacy" subtitle="Who can see your info"
        onPress={() => push({ name: 'privacy' })} />
      <SettingsRow icon="laptop-outline" title="Linked devices" subtitle="Devices signed in to your account"
        onPress={() => push({ name: 'linkedDevices' })} />
      <Text style={[s.hint, { paddingHorizontal: 20, marginTop: 14 }]}>
        Your chats are stored on the BeraChat server so your linked devices stay in sync.
        Never share your password or pairing codes with anyone.
      </Text>
    </ScrollView>
  );
}

function ListsScreen({ ctx, pop }) {
  const { api, chats, me, openChat } = ctx;
  const [lists, setLists] = useState(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState({});
  const [openList, setOpenList] = useState(null);
  const favourites = chats.filter((c) => c.favourite);

  const load = useCallback(async () => {
    try { setLists(asArray(await api.get('/api/lists'), ['lists', 'results']).filter((l) => !l.system && l.id !== 'favourites')); }
    catch { setLists([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const listChats = (l) => {
    const ids = (l.chatIds || l.memberIds || (l.chats || []).map((c) => c.id ?? c)).map(String);
    return chats.filter((c) => ids.includes(String(c.id)));
  };

  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the list a name.');
    try {
      await api.post('/api/lists', { name: name.trim(), chatIds: Object.keys(picked) });
      setCreating(false); setName(''); setPicked({});
      load();
    } catch (e) { alertError(e); }
  }
  function remove(l) {
    Alert.alert('BeraChat', `Delete list “${l.name}”? Your chats stay — only the list goes.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          try { await api.del(`/api/lists/${l.id}`); setOpenList(null); load(); }
          catch (e) { alertError(e); }
        },
      },
    ]);
  }

  if (openList) {
    const inList = openList === 'favourites' ? favourites : listChats(openList);
    return (
      <View style={{ flex: 1 }}>
        <ScreenHeader title={openList === 'favourites' ? 'Favourites' : openList.name}
          subtitle={`${inList.length} chats`} onBack={() => setOpenList(null)}
          right={openList !== 'favourites'
            ? <IconBtn name="trash-outline" color={C.danger} onPress={() => remove(openList)} /> : null} />
        <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews data={inList} keyExtractor={(c) => String(c.id)}
          renderItem={({ item }) => <ChatRow chat={item} ctx={ctx} onPress={() => openChat(item)} />}
          ListEmptyComponent={<EmptyState icon="list-outline" title="No chats in this list yet"
            hint="Long-press a chat to add it to favourites, or create a list with chats picked." />} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Lists" onBack={pop} />
      <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
        <Pressable style={s.row} onPress={() => setOpenList('favourites')}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="heart" size={22} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>Favourites</Text>
            <Text style={s.rowPreview}>{favourites.length} chats</Text>
          </View>
        </Pressable>
        <SectionLabel>Your lists</SectionLabel>
        {lists === null ? <ActivityIndicator color={C.accent} style={{ marginTop: 16 }} />
          : lists.length ? lists.map((l) => (
            <Pressable key={String(l.id)} style={s.row} onPress={() => setOpenList(l)}
              onLongPress={() => remove(l)}>
              <View style={[s.roundBtn, { backgroundColor: C.raised }]}>
                <Ionicons name="list" size={22} color={C.accent} />
              </View>
              <View style={[s.rowBody, s.rowDivider]}>
                <Text style={s.rowTitle} numberOfLines={1}>{l.name}</Text>
                <Text style={s.rowPreview}>{listChats(l).length} chats · long-press to delete</Text>
              </View>
            </Pressable>
          )) : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No custom lists yet. Make one for family, work, or anything.</Text>}
        {creating && (
          <View style={{ paddingHorizontal: 16, marginTop: 10 }}>
            <Text style={s.label}>List name</Text>
            <TextInput style={s.underlineField} placeholder="e.g. Family" placeholderTextColor={C.muted}
              value={name} onChangeText={setName} autoFocus maxLength={60} />
            <SectionLabel style={{ paddingHorizontal: 0 }}>Add chats</SectionLabel>
            {chats.filter((c) => !c.archived).map((c) => (
              <Pressable key={String(c.id)} style={[s.row, { paddingLeft: 0 }]}
                onPress={() => setPicked((p) => {
                  const n = { ...p };
                  if (n[c.id]) delete n[c.id]; else n[c.id] = true;
                  return n;
                })}>
                <Avatar name={chatTitle(c, me)} size={44} uri={api.abs(chatAvatar(c, me))} />
                <View style={[s.rowBody, s.rowDivider]}>
                  <Text style={s.rowTitle} numberOfLines={1}>{chatTitle(c, me)}</Text>
                </View>
                <Ionicons name={picked[c.id] ? 'checkmark-circle' : 'ellipse-outline'}
                  size={26} color={picked[c.id] ? C.accent : C.muted} />
              </Pressable>
            ))}
            <Pressable style={[s.primaryBtn, { marginTop: 14 }]} onPress={create}>
              <Text style={s.primaryBtnText}>Create list</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
      <Fab icon={creating ? 'close' : 'add'} onPress={() => setCreating(!creating)} />
    </View>
  );
}

function AppearanceScreen({ ctx, pop }) {
  const { prefs, setPref } = ctx;
  const radio = (active) => (
    <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={22}
      color={active ? C.accent : C.muted} />
  );
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Appearance" onBack={pop} />
      <SectionLabel>Theme</SectionLabel>
      {[['dark', 'Dark'], ['light', 'Light'], ['system', 'System default']].map(([value, label]) => (
        <SettingsRow key={value} icon={value === 'light' ? 'sunny-outline' : value === 'dark' ? 'moon-outline' : 'phone-portrait-outline'}
          title={label} right={radio(prefs.theme === value)}
          onPress={() => setPref('theme', value)} />
      ))}
      <SectionLabel>Chat theme colour</SectionLabel>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 16, gap: 14 }}>
        {CHAT_THEMES.map(([key, label, accent]) => (
          <Pressable key={key} onPress={() => setPref('chatTheme', key)} style={{ alignItems: 'center', width: 64 }}>
            <View style={{
              width: 52, height: 52, borderRadius: 26, backgroundColor: accent,
              borderWidth: prefs.chatTheme === key ? 3 : 0, borderColor: C.text,
              alignItems: 'center', justifyContent: 'center',
            }}>
              {prefs.chatTheme === key && <Ionicons name="checkmark" size={24} color="#fff" />}
            </View>
            <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <SectionLabel>App icon</SectionLabel>
      <SettingsRow icon="apps-outline" title="App icon" subtitle="BeraChat green (more icons coming soon)"
        onPress={() => Alert.alert('BeraChat', 'Custom app icons are coming soon. The BeraChat icon stays for now.')} />
    </ScrollView>
  );
}

function EventsScreen({ ctx, pop }) {
  const { api, me } = ctx;
  const [events, setEvents] = useState(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', location: '', date: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setEvents(asArray(await api.get('/api/events'), ['events', 'results'])); }
    catch { setEvents([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function create() {
    if (!form.title.trim()) return Alert.alert('BeraChat', 'Give the event a title.');
    if (!form.date.trim() || Number.isNaN(new Date(form.date.trim()).getTime())) return Alert.alert('BeraChat', 'Add a valid date and time, e.g. 2026-12-25 14:00.');
    setBusy(true);
    try {
      await api.post('/api/events', {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        location: form.location.trim() || undefined,
        startsAt: form.date.trim() ? new Date(form.date.trim()).toISOString() : undefined,
        date: form.date.trim() || undefined,
      });
      setCreating(false);
      setForm({ title: '', description: '', location: '', date: '' });
      load();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  async function rsvp(event, status) {
    setEvents((prev) => (prev || []).map((e) => (String(e.id) === String(event.id) ? { ...e, myRsvp: status, rsvp: status } : e)));
    try { await api.post(`/api/events/${event.id}/rsvp`, { status }); load(); }
    catch (e) { alertError(e); load(); }
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Events" onBack={pop} />
      <ScrollView contentContainerStyle={{ paddingBottom: 100 }} keyboardShouldPersistTaps="handled">
        {creating && (
          <View style={{ paddingHorizontal: 20, paddingTop: 8 }}>
            <Text style={s.label}>Event title</Text>
            <TextInput style={s.underlineField} placeholder="e.g. Family lunch" placeholderTextColor={C.muted}
              value={form.title} onChangeText={(v) => setForm({ ...form, title: v })} autoFocus />
            <Text style={s.label}>When (e.g. 2026-12-25 14:00)</Text>
            <TextInput style={s.underlineField} placeholder="2026-12-25 14:00" placeholderTextColor={C.muted}
              value={form.date} onChangeText={(v) => setForm({ ...form, date: v })} />
            <Text style={s.label}>Location</Text>
            <TextInput style={s.underlineField} placeholder="Where is it?" placeholderTextColor={C.muted}
              value={form.location} onChangeText={(v) => setForm({ ...form, location: v })} />
            <Text style={s.label}>Description</Text>
            <TextInput style={[s.underlineField, { minHeight: 56, textAlignVertical: 'top' }]}
              placeholder="Details (optional)" placeholderTextColor={C.muted}
              value={form.description} onChangeText={(v) => setForm({ ...form, description: v })} multiline />
            <Pressable style={[s.primaryBtn, { marginTop: 12 }]} onPress={create} disabled={busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Create event</Text>}
            </Pressable>
          </View>
        )}
        {events === null ? <ActivityIndicator color={C.accent} style={{ marginTop: 24 }} />
          : events.length ? events.map((e) => {
            const when = e.startsAt || e.date || e.startAt;
            const mine = e.myRsvp || e.rsvp || e.myStatus;
            const counts = e.rsvpCounts || {};
            return (
              <View key={String(e.id)} style={{ marginHorizontal: 14, marginTop: 12, backgroundColor: C.surface, borderRadius: 16, padding: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
                    <Ionicons name="calendar" size={22} color="#0B141A" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.rowTitle} numberOfLines={2}>{e.title || e.name}</Text>
                    <Text style={s.rowPreview}>
                      {when ? `${fmtDayLabel(when)} · ${fmtClock(when)}` : 'Date to be confirmed'}
                      {e.location ? ` · ${e.location}` : ''}
                    </Text>
                  </View>
                </View>
                {!!e.description && <Text style={[s.hint, { marginTop: 10, marginBottom: 0 }]}>{e.description}</Text>}
                {!!(counts.going || e.goingCount) && (
                  <Text style={[s.rowPreview, { marginTop: 6 }]}>{counts.going || e.goingCount} going</Text>
                )}
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
                  {[['going', 'Going'], ['maybe', 'Maybe'], ['declined', "Can't go"]].map(([value, label]) => (
                    <Pressable key={value} onPress={() => rsvp(e, value)}
                      style={[s.chip, mine === value && s.chipActive, { flex: 1 }]}>
                      <Text style={[s.chipText, mine === value && { color: '#D9FDD3' }]}>{label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            );
          }) : !creating && (
            <EmptyState icon="calendar-outline" title="No events yet"
              hint="Create an event and invite people to RSVP." />
          )}
      </ScrollView>
      <Fab icon={creating ? 'close' : 'add'} onPress={() => setCreating(!creating)} />
    </View>
  );
}

function StorageScreen({ ctx, pop }) {
  const { prefs, setPref, chats } = ctx;
  const [usage, setUsage] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const keys = await AsyncStorage.getAllKeys();
        const pairs = await AsyncStorage.multiGet(keys);
        const bytes = pairs.reduce((sum, [, v]) => sum + (v ? v.length : 0), 0);
        setUsage(bytes);
      } catch { setUsage(0); }
    })();
  }, []);
  const sw = (value, fn) => (
    <Switch value={value} onValueChange={fn}
      trackColor={{ true: C.accentDim, false: C.raised }} thumbColor={value ? C.accent : C.muted} />
  );
  const fmtBytes = (b) => (b == null ? '…' : b < 1024 ? `${b} B` : b < 1024 * 1024
    ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Storage and data" onBack={pop} />
      <View style={{ marginHorizontal: 16, marginTop: 14, backgroundColor: C.surface, borderRadius: 16, padding: 16 }}>
        <Text style={s.rowTitle}>BeraChat on this phone</Text>
        <Text style={[s.rowPreview, { marginTop: 4 }]}>
          App data: {fmtBytes(usage)} · {chats.length} chats
        </Text>
        <Text style={[s.hint, { marginTop: 8, marginBottom: 0 }]}>
          Photos, videos and voice notes are stored on the BeraChat server and loaded when you open a chat,
          so they take little space on this phone.
        </Text>
      </View>
      <SectionLabel>Auto-download media</SectionLabel>
      <SettingsRow icon="image-outline" title="Photos" subtitle="Download photos automatically"
        right={sw(!!prefs.autoDownloadPhotos, (v) => setPref('autoDownloadPhotos', v))} />
      <SettingsRow icon="videocam-outline" title="Videos" subtitle="Download videos automatically"
        right={sw(!!prefs.autoDownloadVideos, (v) => setPref('autoDownloadVideos', v))} />
      <SettingsRow icon="mic-outline" title="Audio" subtitle="Download voice notes automatically"
        right={sw(!!prefs.autoDownloadAudio, (v) => setPref('autoDownloadAudio', v))} />
    </ScrollView>
  );
}

function AccessibilityScreen({ ctx, pop }) {
  const { prefs, setPref } = ctx;
  const sizes = [[0.85, 'Small'], [1, 'Medium'], [1.15, 'Large'], [1.3, 'Extra large']];
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Accessibility" onBack={pop} />
      <SectionLabel>Chat font size</SectionLabel>
      {sizes.map(([value, label]) => (
        <SettingsRow key={label} icon="text-outline" title={label}
          subtitle={label === 'Medium' ? 'Default size' : undefined}
          right={(
            <Ionicons name={prefs.fontScale === value ? 'radio-button-on' : 'radio-button-off'}
              size={22} color={prefs.fontScale === value ? C.accent : C.muted} />
          )}
          onPress={() => setPref('fontScale', value)} />
      ))}
      <View style={{ marginHorizontal: 16, marginTop: 10, alignItems: 'flex-start' }}>
        <View style={[s.bubble, { backgroundColor: C.out }]}>
          <Text style={[s.msgText, { fontSize: 16 * (prefs.fontScale || 1), lineHeight: 21 * (prefs.fontScale || 1) }]}>
            This is how your chat text will look.
          </Text>
        </View>
      </View>
      <SectionLabel>Motion</SectionLabel>
      <SettingsRow icon="sparkles-outline" title="Animations" subtitle="Screen and message animations"
        right={(
          <Switch value={prefs.animations !== false}
            onValueChange={(v) => setPref('animations', v)}
            trackColor={{ true: C.accentDim, false: C.raised }}
            thumbColor={prefs.animations !== false ? C.accent : C.muted} />
        )} />
    </ScrollView>
  );
}

function LanguageScreen({ ctx, pop }) {
  const { prefs, setPref } = ctx;
  const langs = [['en', 'English'], ['sw', 'Kiswahili (coming soon)']];
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="App language" onBack={pop} />
      {langs.map(([value, label]) => (
        <SettingsRow key={value} icon="language-outline" title={label}
          subtitle={value === 'en' ? 'BeraChat speaks English for now' : 'Not available yet'}
          right={(
            <Ionicons name={prefs.language === value ? 'radio-button-on' : 'radio-button-off'}
              size={22} color={prefs.language === value ? C.accent : C.muted} />
          )}
          onPress={() => (value === 'en'
            ? setPref('language', value)
            : Alert.alert('BeraChat', 'Kiswahili is coming soon. BeraChat stays in English for now.'))} />
      ))}
    </View>
  );
}

function HelpScreen({ ctx, pop }) {
  const faqs = [
    ['How do I add a friend?', 'Tap the green button on Chats, search their username, or find contacts from your phone book. You can also scan their QR code from Settings.'],
    ['How do linked devices work?', 'Open Settings → Linked devices, get a pairing code, then enter it on the other device to sign in there.'],
    ['Can I call people?', 'Voice and video calling is coming soon. For now you can create call links and message as usual.'],
    ['Where are my chats stored?', 'On the BeraChat server, so your linked devices stay in sync.'],
  ];
  const [open, setOpen] = useState(null);
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Help and feedback" onBack={pop} />
      <SectionLabel>Frequently asked questions</SectionLabel>
      {faqs.map(([q, a], i) => (
        <View key={q}>
          <SettingsRow icon="help-circle-outline" title={q}
            right={<Ionicons name={open === i ? 'chevron-up' : 'chevron-down'} size={20} color={C.muted} />}
            onPress={() => setOpen(open === i ? null : i)} />
          {open === i && <Text style={[s.hint, { paddingHorizontal: 20 }]}>{a}</Text>}
        </View>
      ))}
      <SectionLabel>Contact us</SectionLabel>
      <SettingsRow icon="mail-outline" title="Email Bera Tech" subtitle="Tell us what is not working"
        onPress={() => Linking.openURL('mailto:beratech00@gmail.com?subject=BeraChat%20feedback').catch(() => {})} />
      <SettingsRow icon="share-outline" title="Invite a friend" subtitle="Share BeraChat"
        onPress={() => Share.share({ message: `Chat with me on BeraChat! Find me as @${ctx.me?.username}.` })} />
      <SectionLabel>About</SectionLabel>
      <SettingsRow icon="information-circle-outline" title="BeraChat" subtitle={`Version ${APP_VERSION} · by Bera Tech`} />
    </ScrollView>
  );
}

function SubscriptionsScreen({ ctx, pop }) {
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Subscriptions" onBack={pop} />
      <View style={{ marginHorizontal: 16, marginTop: 16, backgroundColor: C.surface, borderRadius: 18, padding: 20, alignItems: 'center' }}>
        <Ionicons name="diamond-outline" size={44} color={C.accent} />
        <Text style={[s.rowTitle, { fontSize: 20, marginTop: 10 }]}>You are on the Free plan</Text>
        <Text style={[s.hintCenter, { marginTop: 8 }]}>
          Chats, groups, communities, channels, status, broadcasts and linked devices are all free.
        </Text>
      </View>
      <View style={{ marginHorizontal: 16, marginTop: 14, backgroundColor: C.chipActive, borderRadius: 18, padding: 20 }}>
        <Text style={[s.rowTitle, { color: '#D9FDD3' }]}>BeraChat Premium — coming soon</Text>
        <Text style={{ color: '#D9FDD3', fontSize: 14, lineHeight: 20, marginTop: 8 }}>
          Premium is being built. There is nothing to pay for yet, and no payment will be taken in this version.
        </Text>
      </View>
    </ScrollView>
  );
}


/* ---------------- Settings: Bots (Bot API) ---------------- */
function BotsScreen({ ctx, pop }) {
  const { api } = ctx;
  const [bots, setBots] = useState([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const [freshToken, setFreshToken] = useState(null); // {bot, token} shown once

  const load = useCallback(async () => {
    try { setBots((await api.get('/api/bots')).bots || []); }
    catch (e) { alertError(e); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function createBot() {
    const uname = username.trim().toLowerCase().replace(/^@/, '');
    if (!name.trim() || !uname) { Alert.alert('BeraChat', 'Give your bot a name and a username.'); return; }
    if (!uname.endsWith('bot')) { Alert.alert('BeraChat', 'Bot username must end with "bot", e.g. beraai_bot.'); return; }
    setBusy(true);
    try {
      const data = await api.post('/api/bots', { username: uname, name: name.trim(), about: about.trim() });
      setCreating(false); setName(''); setUsername(''); setAbout('');
      setFreshToken({ bot: data.bot, token: data.token });
      load();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }

  function botActions(bot) {
    Alert.alert(bot.name || bot.username, `@${bot.username}${bot.hasToken ? '' : ' · token revoked'}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'New token', onPress: () => Alert.alert('BeraChat',
          'Create a new token? The old token stops working immediately.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'New token', onPress: async () => {
                try {
                  const data = await api.post(`/api/bots/${bot.id}/rotate-token`, {});
                  setFreshToken({ bot: data.bot, token: data.token }); load();
                } catch (e) { alertError(e); }
              },
            },
          ]),
      },
      {
        text: 'Revoke token', style: 'destructive',
        onPress: () => Alert.alert('BeraChat', 'Revoke this bot token? The bot goes offline until you create a new token.', [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Revoke', style: 'destructive', onPress: async () => {
              try { await api.del(`/api/bots/${bot.id}`); load(); }
              catch (e) { alertError(e); }
            },
          },
        ]),
      },
    ]);
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Bots" onBack={pop} />
      <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
        <Text style={[s.hint, { paddingHorizontal: 16, paddingVertical: 12 }]}>
          Bots are BeraChat accounts for developers. Create one, copy its token, and connect
          it with the BeraChat SDK or the Baileys-compat adapter — no QR pairing.
          Anyone can find and message your bot by its username.
        </Text>
        <Pressable style={s.row} onPress={() => setCreating(true)}>
          <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
            <Ionicons name="add" size={24} color="#0B141A" />
          </View>
          <View style={[s.rowBody, s.rowDivider]}>
            <Text style={s.rowTitle}>Create bot</Text>
            <Text style={s.rowPreview}>Get a token for the SDK / Baileys-compat</Text>
          </View>
        </Pressable>
        <SectionLabel>Your bots</SectionLabel>
        {bots.length ? bots.map((bot) => (
          <Pressable key={String(bot.id)} style={s.row} onPress={() => botActions(bot)}>
            <Avatar name={bot.name || bot.username} size={49} uri={api.abs(userAvatar(bot))} icon="hardware-chip" />
            <View style={[s.rowBody, s.rowDivider]}>
              <Text style={s.rowTitle} numberOfLines={1}>{bot.name || bot.username}</Text>
              <Text style={s.rowPreview} numberOfLines={1}>
                @{bot.username}{bot.online ? ' · online' : ''}{bot.hasToken ? '' : ' · token revoked'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={C.muted} />
          </Pressable>
        )) : <Text style={[s.hint, { paddingHorizontal: 16 }]}>No bots yet. Create your first bot above.</Text>}
      </ScrollView>

      <Modal visible={creating} transparent animationType="fade" onRequestClose={() => setCreating(false)}>
        <Pressable style={s.modalBg} onPress={() => setCreating(false)}>
          <Pressable style={[s.actionSheet, { padding: 18 }]}>
            <Text style={[s.rowTitle, { marginBottom: 10 }]}>Create bot</Text>
            <TextInput style={s.field} placeholder="Bot name, e.g. Bera AI" placeholderTextColor={C.muted}
              value={name} onChangeText={setName} maxLength={80} autoFocus />
            <TextInput style={[s.field, { marginTop: 10 }]} placeholder="Username, e.g. beraai_bot"
              placeholderTextColor={C.muted} value={username} onChangeText={setUsername}
              autoCapitalize="none" autoCorrect={false} maxLength={32} />
            <TextInput style={[s.field, { marginTop: 10 }]} placeholder="About (optional)"
              placeholderTextColor={C.muted} value={about} onChangeText={setAbout} maxLength={200} />
            <Pressable style={[s.primaryBtn, { marginTop: 14 }]} onPress={createBot} disabled={busy}>
              <Text style={s.primaryBtnText}>{busy ? 'Creating…' : 'Create bot'}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={!!freshToken} transparent animationType="fade" onRequestClose={() => setFreshToken(null)}>
        <Pressable style={s.modalBg} onPress={() => setFreshToken(null)}>
          <Pressable style={[s.actionSheet, { padding: 18 }]}>
            <Text style={[s.rowTitle, { marginBottom: 6 }]}>Bot token — copy it now</Text>
            <Text style={[s.hint, { marginBottom: 10 }]}>
              This token for @{freshToken?.bot?.username} is shown once. Keep it secret —
              anyone with it controls your bot. Put it in your bot env as BERACHAT_BOT_TOKEN.
            </Text>
            <Text selectable style={{ color: C.text, fontSize: 13, backgroundColor: C.raised, borderRadius: 10, padding: 12 }}>
              {freshToken?.token}
            </Text>
            <Pressable style={[s.primaryBtn, { marginTop: 14 }]}
              onPress={async () => {
                await Clipboard.setStringAsync(String(freshToken?.token || ''));
                Alert.alert('BeraChat', 'Bot token copied.');
              }}>
              <Text style={s.primaryBtnText}>Copy token</Text>
            </Pressable>
            <Pressable style={{ alignItems: 'center', paddingVertical: 12 }} onPress={() => setFreshToken(null)}>
              <Text style={{ color: C.muted, fontSize: 15 }}>Done</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function LinkedDevicesScreen({ ctx, pop }) {
  const { api } = ctx;
  const [devices, setDevices] = useState(null);
  const [pairCode, setPairCode] = useState(null);
  const [enterCode, setEnterCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [selected, setSelected] = useState(null);
  const [rename, setRename] = useState('');

  const load = useCallback(async () => {
    try { setDevices(asArray(await api.get('/api/devices'), ['devices', 'results'])); }
    catch { setDevices([]); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function getPairCode() {
    setBusy(true);
    try {
      const data = await api.post('/api/devices/pair-code');
      if (!data.code) throw new Error('Server did not return a pairing code.');
      setPairCode(data);
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  async function linkThisDevice() {
    const code = enterCode.trim();
    if (!code) return Alert.alert('BeraChat', 'Enter the pairing code from the other device.');
    setBusy(true);
    try {
      const data = await api.post('/api/auth/link', { code, deviceName: DEVICE_NAME });
      if (!data.token) throw new Error('Server did not return a token.');
      setEnterCode(''); setLinkOpen(false);
      ctx.onAuthed(data.token, data.user || null);
      Alert.alert('BeraChat', 'This device is now linked.');
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  async function saveRename() {
    const name = rename.trim();
    if (!name || !selected) return;
    setBusy(true);
    try {
      await api.patch(`/api/devices/${selected.id}`, { name });
      setSelected(null); load();
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  function logOutDevice(d) {
    Alert.alert('Log out this device?', `“${d.name || 'Device'}” will be signed out of your account and will need to sign in again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log out', style: 'destructive',
        onPress: async () => {
          try {
            const data = await api.del(`/api/devices/${d.id}`);
            setSelected(null);
            if (data.current || d.current || d.isCurrent) { ctx.logout && ctx.logout(); return; }
            load();
          } catch (e) { alertError(e); }
        },
      },
    ]);
  }
  const deviceIcon = (d) => /chrome|browser|web|laptop|ubuntu|windows|mac/i.test(d.name || '')
    ? 'logo-chrome' : /iphone|ios|android|phone/i.test(d.name || '') ? 'phone-portrait-outline' : 'laptop-outline';

  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Linked devices" onBack={pop} />
      {/* Illustration: phone + laptop, WhatsApp-style */}
      <View style={{ alignItems: 'center', paddingTop: 28, paddingHorizontal: 28 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
          <View style={{ width: 62, height: 104, borderRadius: 12, borderWidth: 3, borderColor: '#D9FDD3', backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', zIndex: 2, marginRight: -14 }}>
            <View style={{ width: 30, height: 4, borderRadius: 2, backgroundColor: C.muted, position: 'absolute', top: 8 }} />
            <Ionicons name="chatbubble-ellipses" size={28} color={C.bright} />
          </View>
          <View style={{ alignItems: 'center' }}>
            <View style={{ width: 128, height: 88, borderRadius: 8, borderWidth: 3, borderColor: C.bright, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="heart" size={30} color={C.bright} />
            </View>
            <View style={{ width: 148, height: 10, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, backgroundColor: C.bright }} />
          </View>
        </View>
        <Text style={{ color: C.muted, fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 22 }}>
          You can link other devices to this account.{' '}
          <Text style={{ color: C.bright }} onPress={() => Alert.alert('BeraChat', 'Linked devices stay signed in to your account. Tap a device below to rename it or log it out.')}>Learn more</Text>
        </Text>
        <Pressable style={[s.primaryBtn, { alignSelf: 'stretch', marginTop: 18, height: 48, borderRadius: 24 }]}
          onPress={() => { setLinkOpen(true); if (!pairCode) getPairCode(); }}>
          <Text style={s.primaryBtnText}>Link a device</Text>
        </Pressable>
      </View>

      <View style={{ height: 1, backgroundColor: C.divider, marginTop: 28, marginHorizontal: 20 }} />
      <Text style={{ color: C.muted, fontSize: 13, fontWeight: '600', letterSpacing: 0.5, paddingHorizontal: 20, marginTop: 18 }}>DEVICE STATUS</Text>
      <Text style={{ color: C.muted, fontSize: 14, paddingHorizontal: 20, marginTop: 4 }}>Tap a device to rename it or log out.</Text>
      {devices === null ? <ActivityIndicator color={C.bright} style={{ marginTop: 16 }} />
        : devices.length ? devices.map((d) => (
          <Pressable key={String(d.id)} style={[s.row, { paddingVertical: 12 }]}
            onPress={() => { setSelected(d); setRename(d.name || ''); }}>
            <View style={[s.roundBtn, { backgroundColor: C.raised, width: 49, height: 49, borderRadius: 25 }]}>
              <Ionicons name={deviceIcon(d)} size={24} color={C.muted} />
            </View>
            <View style={[s.rowBody, s.rowDivider]}>
              <Text style={s.rowTitle} numberOfLines={1}>
                {d.name || 'Device'}{d.current || d.isCurrent ? ' (this device)' : ''}
              </Text>
              <Text style={s.rowPreview} numberOfLines={1}>
                {d.lastActive || d.lastActiveAt
                  ? `Last active ${fmtTime(d.lastActive || d.lastActiveAt)} at ${fmtClock(d.lastActive || d.lastActiveAt)}`
                  : 'Active now'}
              </Text>
            </View>
          </Pressable>
        )) : <Text style={[s.hint, { paddingHorizontal: 20, marginTop: 12 }]}>No linked devices yet.</Text>}

      <View style={{ flexDirection: 'row', justifyContent: 'center', paddingHorizontal: 32, marginTop: 22 }}>
        <Ionicons name="lock-closed" size={13} color={C.muted} style={{ marginTop: 2, marginRight: 5 }} />
        <Text style={{ color: C.muted, fontSize: 13, lineHeight: 18, textAlign: 'center' }}>
          Your personal messages are <Text style={{ color: C.bright }}>end-to-end encrypted</Text> on all your devices.
        </Text>
      </View>

      <View style={{ height: 1, backgroundColor: C.divider, marginTop: 26, marginHorizontal: 20 }} />
      <Text style={{ color: C.muted, fontSize: 13, fontWeight: '600', letterSpacing: 0.5, paddingHorizontal: 20, marginTop: 18 }}>SERVICES</Text>
      <Pressable style={[s.row, { paddingVertical: 12 }]}
        onPress={() => Alert.alert('BeraChat', 'Connected calendars are coming soon.')}>
        <View style={[s.roundBtn, { backgroundColor: C.raised, width: 49, height: 49, borderRadius: 25 }]}>
          <Ionicons name="calendar-outline" size={24} color={C.text} />
        </View>
        <View style={[s.rowBody, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
          <Text style={s.rowTitle}>Connected calendars</Text>
          <Ionicons name="chevron-forward" size={20} color={C.muted} />
        </View>
      </Pressable>

      {/* Link flow (pairing code lives here, not on the main screen) */}
      <Modal visible={linkOpen} transparent animationType="slide" onRequestClose={() => setLinkOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }} onPress={() => setLinkOpen(false)}>
          <Pressable style={{ backgroundColor: C.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 34 }} onPress={() => {}}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: C.muted, alignSelf: 'center', marginBottom: 16 }} />
            <Text style={{ color: C.text, fontSize: 19, fontWeight: '600' }}>Link a device</Text>
            <Text style={[s.hint, { marginTop: 6 }]}>On the other device, open BeraChat, choose “Link this device”, then enter this code:</Text>
            {pairCode ? (
              <View style={{ alignItems: 'center', marginVertical: 16 }}>
                <Text selectable style={{ color: C.text, fontSize: 36, fontWeight: '700', letterSpacing: 4 }}>{pairCode.code}</Text>
                {!!pairCode.expiresAt && <Text style={[s.rowPreview, { marginTop: 4 }]}>Expires {fmtClock(pairCode.expiresAt)}</Text>}
                <Pressable style={[s.chip, s.chipActive, { marginTop: 12 }]}
                  onPress={async () => { await Clipboard.setStringAsync(String(pairCode.code)); Alert.alert('BeraChat', 'Pairing code copied.'); }}>
                  <Text style={[s.chipText, { color: '#D9FDD3' }]}>Copy code</Text>
                </Pressable>
              </View>
            ) : <ActivityIndicator color={C.bright} style={{ marginVertical: 20 }} />}
            <Pressable style={[s.primaryBtn, { height: 48, borderRadius: 24 }]} onPress={getPairCode} disabled={busy}>
              <Text style={s.primaryBtnText}>Get a new code</Text>
            </Pressable>
            <View style={{ height: 1, backgroundColor: C.divider, marginVertical: 20 }} />
            <Text style={{ color: C.text, fontSize: 16, fontWeight: '600' }}>Link this device to another account</Text>
            <Text style={[s.hint, { marginTop: 4 }]}>Enter the code shown on the other account. This signs this phone in to that account.</Text>
            <TextInput style={s.field} placeholder="Pairing code" placeholderTextColor={C.muted}
              value={enterCode} onChangeText={setEnterCode} autoCapitalize="characters" autoCorrect={false} />
            <Pressable style={[s.primaryBtn, { height: 48, borderRadius: 24 }]} onPress={linkThisDevice} disabled={busy}>
              {busy ? <ActivityIndicator color="#0B1014" /> : <Text style={s.primaryBtnText}>Link this device</Text>}
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Device actions: rename / log out */}
      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }} onPress={() => setSelected(null)}>
          <Pressable style={{ backgroundColor: C.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 34 }} onPress={() => {}}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: C.muted, alignSelf: 'center', marginBottom: 16 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={[s.roundBtn, { backgroundColor: C.raised, width: 49, height: 49, borderRadius: 25 }]}>
                <Ionicons name={selected ? deviceIcon(selected) : 'laptop-outline'} size={24} color={C.muted} />
              </View>
              <View style={{ marginLeft: 14, flex: 1 }}>
                <Text style={s.rowTitle} numberOfLines={1}>{selected?.name || 'Device'}{selected?.current ? ' (this device)' : ''}</Text>
                <Text style={s.rowPreview} numberOfLines={1}>
                  {selected?.lastActive ? `Last active ${fmtTime(selected.lastActive)} at ${fmtClock(selected.lastActive)}` : 'Active now'}
                </Text>
              </View>
            </View>
            <Text style={[s.hint, { marginTop: 18 }]}>Device name</Text>
            <TextInput style={s.field} value={rename} onChangeText={setRename} placeholder="Device name"
              placeholderTextColor={C.muted} autoCorrect={false} maxLength={60} />
            <Pressable style={[s.primaryBtn, { height: 48, borderRadius: 24 }]} onPress={saveRename} disabled={busy || !rename.trim()}>
              {busy ? <ActivityIndicator color="#0B1014" /> : <Text style={s.primaryBtnText}>Save name</Text>}
            </Pressable>
            <Pressable style={{ alignItems: 'center', paddingVertical: 16 }} onPress={() => selected && logOutDevice(selected)}>
              <Text style={{ color: C.danger, fontSize: 16, fontWeight: '600' }}>Log out</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </ScrollView>
  );
}

function QrScreen({ ctx, pop }) {
  const { me, api, push } = ctx;
  const value = `berachat://user/${me?.username || ''}`;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="My QR code" onBack={pop}
        right={<IconBtn name="scan-outline" onPress={() => push({ name: 'scanQr' })} />} />
      <View style={{ flexDirection: 'row', marginHorizontal: 16, marginTop: 12, height: 40, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(134,150,160,0.35)', overflow: 'hidden' }}>
        <View style={{ flex: 1, backgroundColor: '#3E474E', alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: C.text, fontSize: 15 }}>My code</Text>
        </View>
        <Pressable style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }} onPress={() => push({ name: 'scanQr' })}>
          <Text style={{ color: C.text, fontSize: 15 }}>Scan code</Text>
        </Pressable>
      </View>
      <View style={{ alignItems: 'center', paddingTop: 8, paddingHorizontal: 24 }}>
        <View style={{ backgroundColor: C.surface, borderRadius: 16, padding: 20, alignItems: 'center', width: '100%', maxWidth: 288, marginTop: 28 }}>
          <Avatar name={me?.name || me?.username} size={56} uri={api.abs(userAvatar(me))} />
          <Text style={{ color: C.text, fontSize: 17, fontWeight: '600', marginTop: 12 }} numberOfLines={1}>
            {me?.name || me?.username}
          </Text>
          <Text style={{ color: C.muted, fontSize: 14 }} numberOfLines={1}>
            @{me?.username}{me?.phone ? ` · ${me.phone}` : ''}
          </Text>
          <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, marginTop: 18 }}>
            <QRCode value={value} size={172} color="#111B21" backgroundColor="#fff" />
          </View>
          <Text style={{ color: C.bright, fontSize: 15, marginTop: 14, textAlign: 'center' }}>
            Scan this code with BeraChat to start chatting with me.
          </Text>
        </View>
        <Pressable style={[s.primaryBtn, { alignSelf: 'stretch', marginTop: 22 }]}
          onPress={() => Share.share({ message: `Chat with me on BeraChat: @${me?.username} (${value})` })}>
          <Text style={s.primaryBtnText}>Share my code</Text>
        </Pressable>
        <Pressable style={[s.chip, { height: 42, paddingHorizontal: 22, marginTop: 6 }]}
          onPress={() => push({ name: 'scanQr' })}>
          <Ionicons name="scan-outline" size={18} color={C.text} />
          <Text style={[s.chipText, { color: C.text, marginLeft: 6 }]}>Scan a code instead</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

function parseScannedUser(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed.username) return String(parsed.username).replace(/^@/, '');
    if (parsed.phone) return String(parsed.phone);
  } catch { /* not JSON */ }
  const m = text.match(/berachat:\/\/user\/([^/?#\s]+)/i)
    || text.match(/[?&]username=([^&#\s]+)/i)
    || text.match(/^@?([a-z0-9_.-]{2,})$/i);
  return m ? decodeURIComponent(m[1]) : null;
}

function ScanQrScreen({ ctx, pop }) {
  const { api, openChat, me } = ctx;
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const handled = useRef(false);

  async function openUser(raw) {
    if (busy) return;
    const username = parseScannedUser(raw);
    if (!username) return Alert.alert('BeraChat', 'That code is not a BeraChat user code.');
    if (username.toLowerCase() === String(me?.username || '').toLowerCase()) {
      return Alert.alert('BeraChat', 'That is your own code.');
    }
    setBusy(true);
    try {
      const found = asArray(
        await api.get(`/api/users/search?q=${encodeURIComponent(username)}`),
        ['users', 'results'],
      );
      const user = found.find((u) => String(u.username || '').toLowerCase() === username.toLowerCase())
        || found.find((u) => String(u.phone || '').replace(/\D/g, '').endsWith(username.replace(/\D/g, '').slice(-9)))
        || found[0];
      if (!user) throw new Error(`No BeraChat user found for “${username}”.`);
      const data = await api.post('/api/chats', { userId: uid(user) });
      openChat(data.chat || data);
    } catch (e) {
      handled.current = false;
      alertError(e);
    } finally { setBusy(false); }
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Scan code" onBack={pop} />
      {permission?.granted ? (
        <View style={{ height: 340, margin: 16, borderRadius: 20, overflow: 'hidden', backgroundColor: '#000' }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              if (handled.current) return;
              handled.current = true;
              openUser(data);
            }}
          />
          <View pointerEvents="none" style={{
            position: 'absolute', top: '18%', left: '18%', right: '18%', bottom: '18%',
            borderWidth: 3, borderColor: C.accent, borderRadius: 18,
          }} />
        </View>
      ) : (
        <View style={{ padding: 24, alignItems: 'center' }}>
          <Ionicons name="scan-outline" size={56} color={C.muted} />
          <Text style={[s.hintCenter, { marginVertical: 12 }]}>
            Camera permission is needed to scan a BeraChat QR code.
          </Text>
          <Pressable style={[s.primaryBtn, { alignSelf: 'stretch' }]} onPress={requestPermission}>
            <Text style={s.primaryBtnText}>Allow camera</Text>
          </Pressable>
        </View>
      )}
      <View style={{ paddingHorizontal: 20 }}>
        <Text style={s.hint}>Point the camera at a BeraChat QR code, or type a username instead:</Text>
        <TextInput style={s.field} placeholder="Username" placeholderTextColor={C.muted}
          value={manual} onChangeText={setManual} autoCapitalize="none" autoCorrect={false} />
        <Pressable style={s.primaryBtn} onPress={() => openUser(manual)} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Open chat</Text>}
        </Pressable>
      </View>
    </View>
  );
}

/* ---------------- Wallpaper ---------------- */
function Wallpaper({ children }) {
  const mode = PREFS.wallpaper || 'pattern';
  const bg = mode.startsWith('#') ? mode : C.wallpaper;
  return (
    <View style={{ flex: 1, backgroundColor: bg }}>
      {mode === 'pattern' && (
        <View pointerEvents="none" style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          flexDirection: 'row', flexWrap: 'wrap', opacity: 0.5,
        }}>
          {Array.from({ length: 260 }).map((_, i) => (
            <View key={i} style={{
              width: 3, height: 3, borderRadius: 1.5, margin: 13,
              backgroundColor: i % 7 === 0 ? 'rgba(0,168,132,0.10)' : 'rgba(233,237,239,0.045)',
            }} />
          ))}
        </View>
      )}
      {children}
    </View>
  );
}

/* ---------------- New chat / contacts / pickers ---------------- */
async function discoverPhones(api, phones) {
  const unique = [...new Set(phones.map((p) => String(p).replace(/[^\d+]/g, '')).filter((p) => p.replace(/\D/g, '').length >= 7))];
  const found = [];
  for (let i = 0; i < unique.length; i += 200) {
    const data = await api.post('/api/contacts/discover', { phones: unique.slice(i, i + 200) });
    found.push(...asArray(data, ['users', 'matches', 'contacts', 'found']));
  }
  return found;
}

function NewChatScreen({ ctx, pop }) {
  const { api, push, openChat, me } = ctx;
  const { q, setQ, results, busy } = useUserSearch(api);
  const [contacts, setContacts] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menu, setMenu] = useState(false);

  async function start(user) {
    try {
      const data = await api.post('/api/chats', { userId: user.id });
      openChat(data.chat || data);
    } catch (e) { alertError(e); }
  }
  async function messageYourself() {
    try {
      const data = await api.post('/api/chats', { userId: me.id });
      openChat(data.chat || data);
    } catch (e) { alertError(e); }
  }

  const syncContacts = useCallback(async (silent) => {
    setSyncing(true);
    try {
      const perm = silent ? await Contacts.getPermissionsAsync() : await Contacts.requestPermissionsAsync();
      if (perm.status !== 'granted') {
        if (!silent) Alert.alert('BeraChat', 'Contacts permission is needed to find friends from your phone book. You can still search by username.');
        return;
      }
      const { data } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers],
      });
      const entries = [];
      (data || []).forEach((c) => {
        (c.phoneNumbers || []).forEach((p) => {
          if (p.number) entries.push({ name: c.name || p.number, phone: p.number });
        });
      });
      if (!entries.length) { setContacts({ onApp: [], invite: [] }); return; }
      // Auto-sync to the BeraChat account (server stores hashed numbers only).
      let found = [];
      try {
        const data = await api.post('/api/contacts/sync', { contacts: entries.slice(0, 2000) });
        found = asArray(data, ['users']);
        if (data.newlySynced > 0 && found.length && !silent) {
          // new contacts detected since last sync
        }
      } catch { found = await discoverPhones(api, entries.map((e) => e.phone)); }
      const foundPhones = new Set(found.map((u) => String(u.phone || '').replace(/\D/g, '').slice(-9)));
      const seen = new Set();
      setContacts({
        onApp: found,
        invite: entries.filter((e) => !foundPhones.has(e.phone.replace(/\D/g, '').slice(-9)))
          .filter((e) => {
            const k = e.phone.replace(/\D/g, '').slice(-9);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          }).slice(0, 100),
      });
    } catch (e) { if (!silent) alertError(e); } finally { setSyncing(false); }
  }, [api]);
  useEffect(() => { syncContacts(true); }, [syncContacts]);

  const searching = q.trim().length >= 2;
  const count = contacts ? contacts.onApp.length + contacts.invite.length : null;
  const greenRow = (icon, label, onPress, right) => (
    <Pressable style={s.row} onPress={onPress} android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
      <View style={{ width: 49, height: 49, borderRadius: 25, backgroundColor: C.bright, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={icon} size={24} color="#0B1014" />
      </View>
      <View style={[s.rowBody, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}>
        <Text style={s.rowTitle}>{label}</Text>
        {right}
      </View>
    </Pressable>
  );

  const header = (
    <View>
      {greenRow('people', 'New group', () => push({ name: 'newGroup' }))}
      {greenRow('person-add', 'New contact', () => push({ name: 'newContact' }),
        <Pressable hitSlop={10} onPress={() => push({ name: 'scanQr' })}>
          <Ionicons name="qr-code-outline" size={24} color={C.muted} />
        </Pressable>)}
      {greenRow('people-circle', 'New community', () => push({ name: 'newCommunity' }))}
      {greenRow('calendar', 'New event', () => push({ name: 'events' }))}
      {!searching && (
        <>
          <Text style={{ color: C.muted, fontSize: 14, fontWeight: '500', paddingHorizontal: 20, marginTop: 18, marginBottom: 6 }}>
            Contacts on BeraChat
          </Text>
          <Pressable style={s.row} onPress={messageYourself} android_ripple={{ color: 'rgba(233,237,239,0.06)' }}>
            <Avatar name={me?.name || me?.username} size={49} uri={api.abs(userAvatar(me))} />
            <View style={s.rowBody}>
              <Text style={s.rowTitle} numberOfLines={1}>{me?.name || me?.username} (You)</Text>
              <Text style={s.rowPreview} numberOfLines={1}>Message yourself</Text>
            </View>
          </Pressable>
          {!contacts && (
            <Pressable style={s.row} onPress={() => syncContacts(false)}>
              <View style={{ width: 49, height: 49, borderRadius: 25, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
                {syncing ? <ActivityIndicator color={C.bright} size="small" /> : <Ionicons name="sync" size={22} color={C.bright} />}
              </View>
              <View style={s.rowBody}>
                <Text style={s.rowTitle}>Find contacts from phone book</Text>
                <Text style={s.rowPreview}>See who is already on BeraChat</Text>
              </View>
            </Pressable>
          )}
        </>
      )}
      {searching && <SectionLabel>Search results</SectionLabel>}
      {busy && <ActivityIndicator color={C.bright} style={{ marginTop: 10 }} />}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', height: 56, paddingLeft: 4, paddingRight: 8 }}>
        <IconBtn name="arrow-back" onPress={pop} />
        <View style={{ flex: 1, marginLeft: 8 }}>
          <Text style={{ color: C.text, fontSize: 20, fontWeight: '500' }}>Select contact</Text>
          <Text style={{ color: C.muted, fontSize: 13 }}>
            {count === null ? 'BeraChat contacts' : `${count} contact${count === 1 ? '' : 's'}`}
          </Text>
        </View>
        <IconBtn name="search" onPress={() => setSearchOpen((v) => !v)} />
        <IconBtn name="ellipsis-vertical" onPress={() => setMenu(true)} />
      </View>
      {searchOpen && (
        <View style={{ paddingHorizontal: 12, paddingBottom: 6 }}>
          <SearchPill value={q} onChangeText={setQ} placeholder="Search name or username" autoFocus />
        </View>
      )}
      <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
        data={searching ? results : contacts?.onApp || []}
        keyExtractor={(u, i) => String(u.id ?? i)}
        ListHeaderComponent={header}
        renderItem={({ item }) => (
          <UserRow user={item} api={api} onPress={() => start(item)}
            subtitle={item.about || item.statusText || `@${item.username}`} />
        )}
        ListFooterComponent={!searching && contacts?.invite?.length ? (
          <View>
            <Text style={{ color: C.muted, fontSize: 14, fontWeight: '500', paddingHorizontal: 20, marginTop: 18, marginBottom: 6 }}>
              Invite to BeraChat
            </Text>
            {contacts.invite.map((e) => (
              <Pressable key={e.phone} style={s.row}
                onPress={() => Share.share({ message: 'Chat with me on BeraChat! Download it and find me there.' })}>
                <Avatar name={e.name} size={49} />
                <View style={s.rowBody}>
                  <Text style={s.rowTitle} numberOfLines={1}>{e.name}</Text>
                  <Text style={s.rowPreview} numberOfLines={1}>{e.phone}</Text>
                </View>
                <Text style={{ color: C.bright, fontWeight: '600', fontSize: 14 }}>Invite</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        ListEmptyComponent={
          searching && !busy
            ? <Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>No BeraChat user found for “{q.trim()}”.</Text>
            : null
        }
        contentContainerStyle={{ paddingBottom: 40 }}
      />
      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={{ flex: 1 }} onPress={() => setMenu(false)}>
          <View style={{ position: 'absolute', top: 52, right: 8, width: 220, backgroundColor: C.surface, borderRadius: 12, paddingVertical: 8, elevation: 8 }}>
            {[['Contact settings', () => push({ name: 'contactSettings' })],
              ['Invite a friend', () => Share.share({ message: 'Chat with me on BeraChat! Download it and find me there.' })],
              ['Contacts', () => syncContacts(false)],
              ['Refresh', () => syncContacts(false)],
              ['Help', () => push({ name: 'help' })]]
              .map(([label, fn]) => (
                <Pressable key={label} style={{ height: 48, justifyContent: 'center', paddingHorizontal: 18 }}
                  onPress={() => { setMenu(false); fn(); }}>
                  <Text style={{ color: C.text, fontSize: 16 }}>{label}</Text>
                </Pressable>
              ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function ContactSettingsScreen({ ctx, pop }) {
  const { api, push } = ctx;
  const [saveContacts, setSaveContacts] = useState(true);
  const [blocked, setBlocked] = useState([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const data = await api.get('/api/contacts/settings');
        setSaveContacts(data.settings ? !!data.settings.saveContacts : true);
        setBlocked(asArray(data, ['blocked']));
      } catch { /* keep defaults */ } finally { setLoaded(true); }
    })();
  }, [api]);
  async function toggle(v) {
    setSaveContacts(v);
    try { await api.put('/api/contacts/settings', { saveContacts: v }); }
    catch (e) { setSaveContacts(!v); alertError(e); }
  }
  async function unblock(u) {
    try {
      await api.post(`/api/users/${u.id}/block`, { blocked: false });
      setBlocked((b) => b.filter((x) => x.id !== u.id));
    } catch (e) { alertError(e); }
  }
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title="Contact settings" onBack={pop} />
      <Text style={{ color: C.muted, fontSize: 14, fontWeight: '500', paddingHorizontal: 20, marginTop: 14 }}>Blocked accounts</Text>
      {!loaded ? <ActivityIndicator color={C.bright} style={{ marginTop: 14 }} />
        : blocked.length ? blocked.map((u) => (
          <Pressable key={String(u.id)} style={s.row} onPress={() => Alert.alert('BeraChat', `Unblock ${u.name || u.username}?`, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Unblock', onPress: () => unblock(u) },
          ])}>
            <Avatar name={u.name || u.username} size={49} uri={api.abs(userAvatar(u))} />
            <View style={s.rowBody}>
              <Text style={s.rowTitle} numberOfLines={1}>{u.name || u.username}</Text>
              <Text style={s.rowPreview} numberOfLines={1}>Tap to unblock</Text>
            </View>
          </Pressable>
        )) : <Text style={{ color: C.muted, fontSize: 15, paddingHorizontal: 20, marginTop: 8 }}>None</Text>}

      <View style={{ height: 1, backgroundColor: C.divider, marginHorizontal: 20, marginTop: 24 }} />
      <Text style={{ color: C.muted, fontSize: 14, fontWeight: '500', paddingHorizontal: 20, marginTop: 18 }}>BeraChat contacts</Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 20, marginTop: 10 }}>
        <View style={{ flex: 1, paddingRight: 16 }}>
          <Text style={{ color: C.text, fontSize: 16 }}>Save contacts to BeraChat</Text>
          <Text style={{ color: C.muted, fontSize: 14, lineHeight: 20, marginTop: 4 }}>
            Contacts are saved to your BeraChat account so you can see who is on BeraChat on any device.
            Only a hashed form of each number is stored. Turn this off to delete saved contacts from your account.
          </Text>
        </View>
        <Switch value={saveContacts} onValueChange={toggle}
          trackColor={{ false: C.raised, true: C.bright }} thumbColor={saveContacts ? '#0B1014' : C.muted} />
      </View>
      <Pressable style={[s.row, { marginTop: 18 }]} onPress={() => push({ name: 'newChat' })}>
        <View style={{ width: 49, height: 49, borderRadius: 25, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="sync" size={22} color={C.bright} />
        </View>
        <View style={s.rowBody}>
          <Text style={s.rowTitle}>Refresh contacts</Text>
          <Text style={s.rowPreview}>Sync your phone book again</Text>
        </View>
      </Pressable>
    </ScrollView>
  );
}

const COUNTRIES = [
  { flag: '🇰🇪', name: 'Kenya', code: '+254' },
  { flag: '🇺🇬', name: 'Uganda', code: '+256' },
  { flag: '🇹🇿', name: 'Tanzania', code: '+255' },
  { flag: '🇳🇬', name: 'Nigeria', code: '+234' },
  { flag: '🇿🇦', name: 'South Africa', code: '+27' },
  { flag: '🇺🇸', name: 'United States', code: '+1' },
  { flag: '🇬🇧', name: 'United Kingdom', code: '+44' },
];

function NewContactScreen({ ctx, pop }) {
  const { api, push, openChat } = ctx;
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [showPhone, setShowPhone] = useState(false);
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState(COUNTRIES[0]);
  const [countryOpen, setCountryOpen] = useState(false);
  const [syncNumber, setSyncNumber] = useState(true);
  const [showUsername, setShowUsername] = useState(false);
  const [username, setUsername] = useState('');
  const [syncTo, setSyncTo] = useState('Device');
  const [syncToOpen, setSyncToOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const fullPhone = showPhone && phone.trim()
    ? `${country.code}${phone.replace(/\D/g, '').replace(/^0+/, '')}` : '';
  const valid = !!first.trim() && (fullPhone.replace(/\D/g, '').length >= 9 || username.trim().length >= 3);

  const outlined = (label, value, setValue, props = {}) => (
    <View style={{ marginHorizontal: 20, marginTop: 18 }}>
      <Text style={{ color: C.muted, fontSize: 13, marginLeft: 14, marginBottom: -8, zIndex: 1, alignSelf: 'flex-start', backgroundColor: C.bg, paddingHorizontal: 4 }}>{label}</Text>
      <TextInput value={value} onChangeText={setValue} placeholderTextColor={C.muted}
        style={{ borderWidth: 1, borderColor: 'rgba(134,150,160,0.45)', borderRadius: 12, color: C.text, fontSize: 16, paddingHorizontal: 16, paddingVertical: 14 }}
        {...props} />
    </View>
  );
  const addPill = (label, onPress) => (
    <Pressable onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', marginLeft: 20, marginTop: 22, borderWidth: 1, borderColor: 'rgba(134,150,160,0.45)', borderRadius: 24, paddingHorizontal: 18, height: 44 }}>
      <Ionicons name="add" size={20} color={C.bright} />
      <Text style={{ color: C.text, fontSize: 15, marginLeft: 6 }}>{label}</Text>
    </Pressable>
  );

  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    const name = `${first.trim()} ${last.trim()}`.trim();
    try {
      if (syncNumber && fullPhone) {
        const perm = await Contacts.requestPermissionsAsync();
        if (perm.status === 'granted') {
          await Contacts.addContactAsync({
            [Contacts.Fields.FirstName]: first.trim(),
            [Contacts.Fields.LastName]: last.trim(),
            [Contacts.Fields.PhoneNumbers]: [{ label: 'mobile', number: fullPhone }],
          }).catch(() => {});
        }
      }
      let found = null;
      if (fullPhone) found = (await discoverPhones(api, [fullPhone]).catch(() => []))[0] || null;
      if (!found && username.trim()) {
        const data = await api.get(`/api/users/search?q=${encodeURIComponent(username.trim().replace(/^@/, ''))}`).catch(() => ({}));
        found = asArray(data, ['users', 'results'])
          .find((u) => u.username === username.trim().replace(/^@/, '').toLowerCase()) || null;
      }
      if (found) {
        Alert.alert('BeraChat', `${name} is on BeraChat as @${found.username}.`, [
          { text: 'Later', style: 'cancel', onPress: pop },
          {
            text: 'Message', onPress: async () => {
              const data = await api.post('/api/chats', { userId: found.id });
              openChat(data.chat || data);
            },
          },
        ]);
      } else {
        Alert.alert('BeraChat', `Contact saved${syncNumber && fullPhone ? ' to your phone' : ''}. They are not on BeraChat yet — invite them from Select contact.`,
          [{ text: 'OK', onPress: pop }]);
      }
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="New contact" onBack={pop}
        right={<IconBtn name="qr-code-outline" onPress={() => push({ name: 'scanQr' })} />} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 30 }}>
        {outlined('First name', first, setFirst, { autoFocus: true, autoCapitalize: 'words' })}
        {outlined('Last name', last, setLast, { autoCapitalize: 'words' })}

        {!showPhone && addPill('Add phone number', () => setShowPhone(true))}
        {showPhone && (
          <View style={{ marginHorizontal: 20, marginTop: 22 }}>
            <Text style={{ color: C.bright, fontSize: 13, marginLeft: 14, marginBottom: -8, zIndex: 1, alignSelf: 'flex-start', backgroundColor: C.bg, paddingHorizontal: 4 }}>Phone</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: C.bright, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
              <Pressable style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 10 }} onPress={() => setCountryOpen(true)}>
                <Text style={{ fontSize: 22 }}>{country.flag}</Text>
                <Text style={{ color: C.text, fontSize: 16, marginLeft: 8 }}>{country.code}</Text>
                <Ionicons name="chevron-down" size={16} color={C.muted} style={{ marginLeft: 2 }} />
              </Pressable>
              <View style={{ width: 1, height: 28, backgroundColor: C.divider }} />
              <TextInput value={phone} onChangeText={setPhone} placeholder="712 345 678" placeholderTextColor={C.muted}
                keyboardType="phone-pad" autoFocus
                style={{ flex: 1, color: C.text, fontSize: 16, paddingHorizontal: 12, paddingVertical: 10 }} />
              <Pressable hitSlop={8} onPress={() => { setShowPhone(false); setPhone(''); }}>
                <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: '#F15C6D', alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="remove" size={18} color="#fff" />
                </View>
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 16, paddingHorizontal: 4 }}>
              <Text style={{ color: C.text, fontSize: 15 }}>Sync number to device</Text>
              <Switch value={syncNumber} onValueChange={setSyncNumber}
                trackColor={{ false: C.raised, true: C.bright }} thumbColor={syncNumber ? '#0B1014' : C.muted} />
            </View>
            {syncNumber && (
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6, paddingHorizontal: 4 }}>
                <Ionicons name="checkmark-circle" size={16} color={C.bright} />
                <Text style={{ color: C.muted, fontSize: 13, marginLeft: 6 }}>This number will be saved to your phone contacts.</Text>
              </View>
            )}
          </View>
        )}

        {!showUsername && addPill('Add username', () => setShowUsername(true))}
        {showUsername && outlined('Username', username, setUsername, { autoCapitalize: 'none', autoCorrect: false, placeholder: '@username' })}

        <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 28 }}>
          <Text style={{ color: C.muted, fontSize: 15 }}>Sync to</Text>
          <Pressable onPress={() => setSyncToOpen(true)}
            style={{ flexDirection: 'row', alignItems: 'center', marginLeft: 14, borderWidth: 1, borderColor: 'rgba(134,150,160,0.45)', borderRadius: 24, paddingHorizontal: 16, height: 42 }}>
            <Ionicons name="phone-portrait-outline" size={17} color={C.muted} />
            <Text style={{ color: C.text, fontSize: 15, marginLeft: 8 }}>{syncTo}</Text>
            <Ionicons name="chevron-down" size={16} color={C.muted} style={{ marginLeft: 6 }} />
          </Pressable>
        </View>
      </ScrollView>

      <View style={{ paddingHorizontal: 20, paddingBottom: 22, paddingTop: 8 }}>
        <Pressable onPress={save} disabled={!valid || busy}
          style={{ height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', backgroundColor: valid ? C.bright : C.raised }}>
          {busy ? <ActivityIndicator color="#0B1014" />
            : <Text style={{ color: valid ? '#0B1014' : C.muted, fontSize: 16, fontWeight: '600' }}>Save</Text>}
        </Pressable>
      </View>

      <Modal visible={countryOpen} transparent animationType="slide" onRequestClose={() => setCountryOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }} onPress={() => setCountryOpen(false)}>
          <Pressable style={{ backgroundColor: C.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 34 }} onPress={() => {}}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: C.muted, alignSelf: 'center', marginBottom: 14 }} />
            <Text style={{ color: C.text, fontSize: 18, fontWeight: '600', marginBottom: 8 }}>Choose country</Text>
            {COUNTRIES.map((c) => (
              <Pressable key={c.code} style={{ flexDirection: 'row', alignItems: 'center', height: 54 }}
                onPress={() => { setCountry(c); setCountryOpen(false); }}>
                <Text style={{ fontSize: 24 }}>{c.flag}</Text>
                <Text style={{ color: C.text, fontSize: 16, marginLeft: 14, flex: 1 }}>{c.name}</Text>
                <Text style={{ color: C.muted, fontSize: 15 }}>{c.code}</Text>
                {country.code === c.code && <Ionicons name="checkmark-circle" size={22} color={C.bright} style={{ marginLeft: 10 }} />}
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={syncToOpen} transparent animationType="slide" onRequestClose={() => setSyncToOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }} onPress={() => setSyncToOpen(false)}>
          <Pressable style={{ backgroundColor: C.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 34 }} onPress={() => {}}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: C.muted, alignSelf: 'center', marginBottom: 14 }} />
            <Text style={{ color: C.text, fontSize: 18, fontWeight: '600', marginBottom: 8 }}>Sync to</Text>
            {['Device', 'BeraChat only'].map((o) => (
              <Pressable key={o} style={{ flexDirection: 'row', alignItems: 'center', height: 54 }}
                onPress={() => { setSyncTo(o); setSyncToOpen(false); if (o === 'BeraChat only') setSyncNumber(false); }}>
                <Ionicons name={o === 'Device' ? 'phone-portrait-outline' : 'chatbubble-outline'} size={22} color={C.muted} />
                <Text style={{ color: C.text, fontSize: 16, marginLeft: 14, flex: 1 }}>{o}</Text>
                {syncTo === o && <Ionicons name="checkmark-circle" size={22} color={C.bright} />}
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

/* Manual paste fallback for contact discovery. */
function ContactsScreen({ ctx, pop }) {
  const { api, openChat } = ctx;
  const [text, setText] = useState('');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  async function discover() {
    const phones = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
    if (!phones.length) return Alert.alert('BeraChat', 'Paste at least one phone number.');
    setBusy(true);
    try { setFound(await discoverPhones(api, phones)); }
    catch (e) { alertError(e); } finally { setBusy(false); }
  }
  async function start(user) {
    try {
      const data = await api.post('/api/chats', { userId: user.id });
      openChat(data.chat || data);
    } catch (e) { alertError(e); }
  }
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Find contacts" onBack={pop} />
      <View style={{ padding: 16, paddingBottom: 4 }}>
        <Text style={s.hint}>Paste phone numbers (one per line, or separated by commas) to see who is on BeraChat.</Text>
        <TextInput style={[s.field, { minHeight: 110, textAlignVertical: 'top' }]}
          placeholder={'0712345678\n+254722000000'} placeholderTextColor={C.muted}
          value={text} onChangeText={setText} multiline keyboardType="phone-pad" />
        <Pressable style={s.primaryBtn} onPress={discover} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Check who's on BeraChat</Text>}
        </Pressable>
      </View>
      {found !== null && (
        <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews data={found} keyExtractor={(u, i) => String(u.id ?? i)}
          renderItem={({ item }) => (
            <UserRow user={item} api={api} subtitle={item.phone ? `${item.phone} · @${item.username}` : undefined} onPress={() => start(item)} />
          )}
          ListEmptyComponent={<Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>None of those numbers are on BeraChat yet.</Text>} />
      )}
    </View>
  );
}

/* Multi-select member picker (username search + phone-book matches). */
function MemberPicker({ ctx, picked, setPicked }) {
  const { api } = ctx;
  const { q, setQ, results, busy } = useUserSearch(api);
  const [contactUsers, setContactUsers] = useState([]);
  const toggle = (user) => setPicked((p) => {
    const n = { ...p };
    if (n[user.id]) delete n[user.id]; else n[user.id] = user;
    return n;
  });
  async function loadContacts() {
    try {
      const perm = await Contacts.requestPermissionsAsync();
      if (perm.status !== 'granted') return Alert.alert('BeraChat', 'Contacts permission was not granted.');
      const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers] });
      const phones = [];
      (data || []).forEach((c) => (c.phoneNumbers || []).forEach((p) => p.number && phones.push(p.number)));
      setContactUsers(await discoverPhones(api, phones));
    } catch (e) { alertError(e); }
  }
  const pickedList = Object.values(picked);
  const list = q.trim().length >= 2 ? results : contactUsers;
  return (
    <View style={{ flex: 1 }}>
      {pickedList.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10, gap: 14 }}>
          {pickedList.map((u) => (
            <Pressable key={String(u.id)} onPress={() => toggle(u)} style={{ alignItems: 'center', width: 60 }}>
              <View>
                <Avatar name={u.name || u.username} size={49} uri={api.abs(userAvatar(u))} />
                <View style={[s.plusBadge, { backgroundColor: C.muted }]}>
                  <Ionicons name="close" size={13} color="#0B141A" />
                </View>
              </View>
              <Text style={{ color: C.text, fontSize: 12, marginTop: 4 }} numberOfLines={1}>{(u.name || u.username).split(' ')[0]}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      <View style={{ paddingHorizontal: 12 }}>
        <SearchPill value={q} onChangeText={setQ} placeholder="Search by username" />
      </View>
      {busy && <ActivityIndicator color={C.accent} style={{ marginTop: 8 }} />}
      <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
        data={list}
        keyExtractor={(u) => String(u.id)}
        renderItem={({ item }) => (
          <UserRow user={item} api={api} selected={!!picked[item.id]} onPress={() => toggle(item)} />
        )}
        ListEmptyComponent={q.trim().length < 2 ? (
          <Pressable style={s.row} onPress={loadContacts}>
            <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
              <Ionicons name="people" size={22} color="#0B141A" />
            </View>
            <View style={[s.rowBody, s.rowDivider]}>
              <Text style={s.rowTitle}>Add from phone contacts</Text>
              <Text style={s.rowPreview}>Show contacts who are on BeraChat</Text>
            </View>
          </Pressable>
        ) : !busy ? (
          <Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>No user found for “{q.trim()}”.</Text>
        ) : null}
      />
    </View>
  );
}

function NewGroupScreen({ ctx, pop }) {
  const { api, openChat } = ctx;
  const [name, setName] = useState('');
  const [picked, setPicked] = useState({});
  const memberIds = Object.keys(picked);
  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the group a name.');
    if (!memberIds.length) return Alert.alert('BeraChat', 'Pick at least one member.');
    try {
      const data = await api.post('/api/groups', { name: name.trim(), memberIds });
      openChat(data.chat || data.group || data);
    } catch (e) { alertError(e); }
  }
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="New group" subtitle={memberIds.length ? `${memberIds.length} selected` : 'Add members'} onBack={pop} />
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 14, gap: 14 }}>
        <View style={[s.roundBtn, { backgroundColor: C.raised }]}>
          <Ionicons name="camera" size={22} color={C.muted} />
        </View>
        <TextInput style={[s.underlineField, { flex: 1, marginBottom: 0 }]} placeholder="Group name"
          placeholderTextColor={C.muted} value={name} onChangeText={setName} maxLength={100} />
      </View>
      <MemberPicker ctx={ctx} picked={picked} setPicked={setPicked} />
      {memberIds.length > 0 && name.trim() !== '' && (
        <Fab icon="checkmark" onPress={create} />
      )}
    </View>
  );
}

function NewBroadcastScreen({ ctx, pop }) {
  const { api, push, replace } = ctx;
  const [name, setName] = useState('');
  const [picked, setPicked] = useState({});
  const memberIds = Object.keys(picked);
  async function create() {
    if (!memberIds.length) return Alert.alert('BeraChat', 'Pick at least one recipient.');
    try {
      const data = await api.post('/api/broadcasts', {
        name: name.trim() || `Broadcast (${memberIds.length})`,
        memberIds,
        recipientIds: memberIds,
      });
      const b = data.broadcast || data.list || data;
      replace({ name: 'broadcast', broadcast: { ...b, members: Object.values(picked) } });
    } catch (e) { alertError(e); }
  }
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="New broadcast" subtitle={memberIds.length ? `${memberIds.length} recipients` : 'Add recipients'} onBack={pop} />
      <View style={{ paddingHorizontal: 16, paddingTop: 14 }}>
        <TextInput style={s.underlineField} placeholder="Broadcast list name (optional)"
          placeholderTextColor={C.muted} value={name} onChangeText={setName} maxLength={60} />
      </View>
      <MemberPicker ctx={ctx} picked={picked} setPicked={setPicked} />
      {memberIds.length > 0 && <Fab icon="checkmark" onPress={create} />}
    </View>
  );
}

function NewChannelScreen({ ctx, pop }) {
  const { api, openChat } = ctx;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the channel a name.');
    setBusy(true);
    try {
      const data = await api.post('/api/channels', { name: name.trim(), description: description.trim() });
      openChat(data.chat || data.channel || data);
    } catch (e) { alertError(e); } finally { setBusy(false); }
  }
  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
      <ScreenHeader title="New channel" onBack={pop} />
      <View style={{ alignItems: 'center', paddingVertical: 24 }}>
        <View style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="megaphone-outline" size={42} color={C.muted} />
        </View>
      </View>
      <View style={{ paddingHorizontal: 20 }}>
        <Text style={s.label}>Channel name</Text>
        <TextInput style={s.underlineField} placeholder="e.g. Bera Tech updates" placeholderTextColor={C.muted}
          value={name} onChangeText={setName} maxLength={100} />
        <Text style={s.label}>Description</Text>
        <TextInput style={[s.underlineField, { minHeight: 64, textAlignVertical: 'top' }]}
          placeholder="What is this channel about? (optional)" placeholderTextColor={C.muted}
          value={description} onChangeText={setDescription} multiline maxLength={500} />
        <Text style={s.hint}>Only you (the admin) can post. Anyone can follow and read.</Text>
        <Pressable style={[s.primaryBtn, { marginTop: 10 }]} onPress={create} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>Create channel</Text>}
        </Pressable>
      </View>
    </ScrollView>
  );
}

/* ---------------- Conversation ---------------- */
function VoiceNote({ uri, mine, avatarUri, name }) {
  const player = useAudioPlayer(uri ? { uri } : null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const sub = player?.addListener?.('playbackStatusUpdate', (st) => {
      if (st?.didJustFinish) setPlaying(false);
    });
    return () => sub?.remove?.();
  }, [player]);
  async function toggle() {
    try {
      await setAudioModeAsync({ playsInSilentMode: true });
      if (playing) { player.pause(); setPlaying(false); }
      else {
        if (player.currentTime > 0 && player.duration && player.currentTime >= player.duration) await player.seekTo(0);
        player.play(); setPlaying(true);
      }
    } catch (e) { Alert.alert('BeraChat', `Could not play voice note: ${e.message}`); }
  }
  return (
    <Pressable style={s.voiceRow} onPress={toggle}>
      <View>
        <Avatar name={name} size={40} uri={avatarUri} />
        <View style={{ position: 'absolute', right: -3, bottom: -3, backgroundColor: mine ? C.out : C.inc, borderRadius: 9 }}>
          <MaterialCommunityIcons name="microphone" size={16} color={C.accent} />
        </View>
      </View>
      <Ionicons name={playing ? 'pause' : 'play'} size={28} color={mine ? '#D9FDD3' : C.text} />
      <View style={s.voiceBars}>
        {[8, 14, 20, 10, 24, 16, 26, 12, 18, 9, 22, 14, 25, 11, 17, 8, 20, 13, 23, 10, 15, 19, 9, 12].map((h, i) => (
          <View key={i} style={{ width: 3, height: h, borderRadius: 2, backgroundColor: mine ? 'rgba(217,253,211,0.65)' : C.muted }} />
        ))}
      </View>
    </Pressable>
  );
}

const Bubble = React.memo(function Bubble({ msg, chat, ctx, replyMsg, groupedPrev, onLongPress, onReply, tickStatus, selecting, selected, onToggleSelect }) {
  const { me, api } = ctx;
  const fontScale = ctx.prefs?.fontScale || 1;
  const msgTextStyle = [s.msgText, { fontSize: 16 * fontScale, lineHeight: 21 * fontScale }];
  const mine = msg.senderId === me.id;
  const sender = senderOf(msg, chat);
  const reactions = msg.reactions || [];
  const counts = {};
  reactions.forEach((r) => { counts[r.emoji] = (counts[r.emoji] || 0) + 1; });
  const showSender = !mine && !groupedPrev && (chat.type === 'group' || chat.type === 'channel') && sender?.name;
  const tail = !groupedPrev;

  const tx = useRef(new Animated.Value(0)).current;
  const replyRef = useRef(onReply);
  replyRef.current = onReply;
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onPanResponderMove: (_, g) => { tx.setValue(Math.max(0, Math.min(g.dx, 72))); },
    onPanResponderRelease: (_, g) => {
      if (g.dx > 52) replyRef.current();
      Animated.spring(tx, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(tx, { toValue: 0, useNativeDriver: true }).start(),
  })).current;

  return (
    <View style={[s.bubbleWrap, mine ? { alignItems: 'flex-end' } : { alignItems: 'flex-start' },
      { marginTop: groupedPrev ? 2 : 10 },
      selecting && { flexDirection: 'row', alignItems: 'center', backgroundColor: selected ? 'rgba(33,192,99,0.14)' : 'transparent', borderRadius: 8, paddingHorizontal: 4 }]}> 
      {selecting && (
        <Pressable onPress={() => onToggleSelect(msg)} hitSlop={8} style={{ marginRight: 6 }}>
          <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={selected ? C.bright : C.muted} />
        </Pressable>
      )}
      <Animated.View style={{ transform: [{ translateX: tx }], maxWidth: '88%' }} {...pan.panHandlers}>
        <View style={{
          position: 'absolute', left: -38, top: '50%', marginTop: -14, width: 28, height: 28, borderRadius: 14,
          backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center',
        }}>
          <Ionicons name="arrow-undo" size={15} color={C.text} />
        </View>
        <Pressable onLongPress={() => onLongPress(msg)} onPress={selecting ? () => onToggleSelect(msg) : undefined} delayLongPress={320}
          style={[s.bubble, {
            backgroundColor: mine ? C.out : C.inc,
            borderTopRightRadius: mine && tail ? 0 : 8,
            borderTopLeftRadius: !mine && tail ? 0 : 8,
            padding: msg.type === 'image' && msg.mediaUrl && !msg.deleted ? 3 : undefined,
            paddingHorizontal: msg.type === 'image' && msg.mediaUrl && !msg.deleted ? 3 : 8,
            paddingTop: msg.type === 'image' && msg.mediaUrl && !msg.deleted ? 3 : 6,
            paddingBottom: msg.type === 'image' && msg.mediaUrl && !msg.deleted ? 3 : 6,
          }]}>
          {!!showSender && <Text style={[s.senderName, { color: nameColor(sender.name) }]}>{sender.name}</Text>}
          {!!msg.forwarded && !msg.deleted && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginBottom: 2 }}>
              <Ionicons name="arrow-redo" size={12} color={C.muted} style={{ transform: [{ scaleX: -1 }] }} />
              <Text style={{ color: C.muted, fontSize: 12.5, fontStyle: 'italic' }}>Forwarded</Text>
            </View>
          )}
          {!!replyMsg && (
            <View style={s.quote}>
              <Text style={s.quoteName} numberOfLines={1}>
                {replyMsg.senderId === me.id ? 'You' : senderOf(replyMsg, chat)?.name || 'Message'}
              </Text>
              <Text style={s.quoteBody} numberOfLines={2}>{msgPreview(replyMsg, me)}</Text>
            </View>
          )}
          {msg.deleted ? (
            <Text style={[...msgTextStyle, { fontStyle: 'italic', color: C.muted }]}>🚫 This message was deleted</Text>
          ) : msg.type === 'image' && msg.mediaUrl ? (
            <>
              <CachedImage source={{ uri: api.abs(msg.mediaUrl) }} style={s.msgImage} resizeMode="cover" />
              {!!msg.body && <Text style={[...msgTextStyle, { paddingHorizontal: 5, paddingTop: 4 }]}>{msg.body}</Text>}
            </>
          ) : msg.type === 'video' && msg.mediaUrl ? (
            <View style={{ width: 240, height: 240, borderRadius: 6, overflow: 'hidden', backgroundColor: '#000' }}>
              <StatusVideo uri={api.abs(msg.mediaUrl)} paused />
              {!!msg.body && <Text style={[...msgTextStyle, { padding: 6 }]}>{msg.body}</Text>}
            </View>
          ) : msg.type === 'audio' && msg.mediaUrl ? (
            <VoiceNote uri={api.abs(msg.mediaUrl)} mine={mine}
              name={mine ? me.name : sender?.name} avatarUri={api.abs(userAvatar(mine ? me : sender))} />
          ) : (
            <Text style={msgTextStyle}>{msg.body}</Text>
          )}
          <View style={[s.metaRow, msg.type === 'image' && !msg.body && !msg.deleted
            ? { position: 'absolute', right: 8, bottom: 7, backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 8, paddingHorizontal: 5, paddingVertical: 1 }
            : null]}>
            {!!(msg.editedAt || msg.edited) && !msg.deleted && <Text style={s.meta}>edited</Text>}
            {msg.starred && <Ionicons name="star" size={11} color={C.tick} />}
            {msg.pinned && <MaterialCommunityIcons name="pin" size={11} color={C.tick} style={{ transform: [{ rotate: '45deg' }] }} />}
            <Text style={[s.meta, msg.type === 'image' && !msg.body && { color: '#fff' }]}>{fmtClock(msg.createdAt)}</Text>
            {mine && !msg.deleted && <Ticks status={tickStatus} size={11} />}
          </View>
        </Pressable>
      </Animated.View>
      {Object.keys(counts).length > 0 && (
        <View style={[s.reactPill, mine ? { marginRight: 8 } : { marginLeft: 8 }]}>
          <Text style={{ fontSize: 13, color: C.text }}>
            {Object.entries(counts).map(([e, n]) => (n > 1 ? `${e} ${n}` : e)).join(' ')}
          </Text>
        </View>
      )}
    </View>
  );
});
function ConversationScreen({ ctx, pop, chat: initialChat }) {
  const { api, me, subscribeWs, typingUsers, presence, sendTyping, push } = ctx;
  const [chat, setChat] = useState(initialChat);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [forwardMsg, setForwardMsg] = useState(null);
  const [forwardList, setForwardList] = useState(null);
  const [selectedIds, setSelectedIds] = useState({});
  const [infoMsg, setInfoMsg] = useState(null);
  const [infoData, setInfoData] = useState(null);
  const [reactPickerMsg, setReactPickerMsg] = useState(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiCat, setEmojiCat] = useState(0); // -1 = recents
  const [recentEmojis, setRecentEmojis] = useState([]);
  const [kbHeight, setKbHeight] = useState(0);
  const lastKbHeight = useRef(300);
  const inputRef = useRef(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchIdx, setSearchIdx] = useState(0);
  const [readAt, setReadAt] = useState(null);
  const [deliveredIds, setDeliveredIds] = useState({});
  const [joined, setJoined] = useState(
    initialChat.isMember !== false
    && (initialChat.members ? initialChat.members.some((m) => uid(memberUser(m)) === me.id) : true),
  );
  const listRef = useRef(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const isChannel = chat.type === 'channel';
  const isGroup = chat.type === 'group';
  const myMember = (chat.members || []).find((m) => uid(memberUser(m)) === me.id);
  const isAdmin = ['owner', 'admin'].includes(myMember?.role) || chat.ownerId === me.id || chat.adminId === me.id || chat.myRole === 'admin';
  const canPost = joined && (!isChannel || isAdmin);
  const typing = (typingUsers[chat.id] || []).filter((id) => id !== me.id);
  const peer = chatPeer(chat, me);
  const peerOnline = presence[peer?.id] === 'online' || presence[peer?.id] === true || peer?.online;
  const memberNames = (chat.members || []).map((m) => {
    const u = memberUser(m);
    return uid(u) === me.id ? 'You' : (u.name || u.username || '').split(' ')[0];
  }).filter(Boolean);
  const isAi = isBeraAiChat(chat, me);
  const subtitle = isAi ? (typing.length ? 'typing…' : 'AI assistant · always here')
    : typing.length ? 'typing…'
    : isChannel ? `${chat.memberCount ?? chat.members?.length ?? ''} followers`.trim()
    : isGroup ? memberNames.join(', ')
    : chat.type === 'saved' ? 'Message yourself'
    : peerOnline ? 'online'
    : fmtLastSeen(presence[peer?.id]?.lastSeenAt || peer?.lastSeenAt);

  const markRead = useCallback(() => { api.post(`/api/chats/${chat.id}/read`).catch(() => {}); }, [api, chat.id]);

  // Instant open: cached messages render immediately, network refreshes behind.
  useEffect(() => {
    let alive = true;
    (async () => {
      const pendingLocal = () => (ctx.outboxRef?.current || ctx.outbox || [])
        .filter((x) => !x.kind && (String(x.chatId) === String(chat.id)
          || (chat.id === 'bera-ai-local' && x.chatId === 'bera-ai-local')))
        .map((x) => x.optimistic).filter(Boolean);
      try {
        const cached = await AsyncStorage.getItem(`berachat.msgs.${chat.id}`);
        if (alive) {
          const parsed = cached ? JSON.parse(cached) : [];
          const merged = mergeMessages(Array.isArray(parsed) ? parsed : [], pendingLocal());
          if (merged.length) { setMessages(merged); setLoading(false); }
        }
      } catch { /* no cache yet */ }
      if (chat.id === 'bera-ai-local') { if (alive) setLoading(false); return; }
      try {
        const data = await api.get(`/api/chats/${chat.id}/messages`);
        if (alive) setMessages(mergeMessages(asArray(data, ['messages']), pendingLocal()));
        markRead();
      } catch { /* offline: cached messages + banner, no popup */ }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  // Keep the message cache fresh (last 200) for instant re-open.
  useEffect(() => {
    if (!messages.length) return undefined;
    const t = setTimeout(() => {
      AsyncStorage.setItem(`berachat.msgs.${chat.id}`, JSON.stringify(messages.slice(-200))).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [messages, chat.id]);

  // Movable composer: track the real keyboard height on Android + iOS.
  // app.json uses softwareKeyboardLayoutMode "pan", so we lift the whole
  // screen (message list + composer + send/mic button) by that height
  // ourselves — the bar always sits directly on top of the keyboard.
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        const h = e.endCoordinates?.height || 0;
        if (h > 0) { lastKbHeight.current = h; setKbHeight(h); }
        setEmojiOpen(false);
      },
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKbHeight(0),
    );
    AsyncStorage.getItem('berachat.recentEmojis')
      .then((v) => { if (v) setRecentEmojis(JSON.parse(v)); }).catch(() => {});
    return () => { show.remove(); hide.remove(); };
  }, []);

  function toggleEmoji() {
    if (emojiOpen) {
      setEmojiOpen(false);
      inputRef.current?.focus();
    } else {
      Keyboard.dismiss();
      setKbHeight(0);
      setEmojiOpen(true);
    }
  }
  function pickEmoji(e) {
    setText((prev) => prev + e);
    setRecentEmojis((prev) => {
      const next = [e, ...prev.filter((x) => x !== e)].slice(0, 32);
      AsyncStorage.setItem('berachat.recentEmojis', JSON.stringify(next)).catch(() => {});
      return next;
    });
  }

  useEffect(() => {
    if (!recording) return undefined;
    setRecordSecs(0);
    const t = setInterval(() => setRecordSecs((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  // Live events for this chat (subscription, no root re-render)
  useEffect(() => subscribeWs((ev) => {
    const m = ev.message || ev;
    const forThis = String(ev.chatId ?? m.chatId ?? chat.id) === String(chat.id);
    if (!forThis) return;
    if (ev.type === 'outbox:sent') {
      setMessages((prev) => {
        const without = prev.filter((x) => x.id !== ev.localId);
        return without.some((x) => x.id === ev.message.id) ? without : [...without, ev.message];
      });
    } else if (ev.type === 'outbox:failed') {
      setMessages((prev) => prev.map((x) => (x.id === ev.localId ? { ...x, status: 'failed' } : x)));
    } else if (ev.type === 'message:new') {
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      if (m.senderId !== me.id) markRead();
    } else if (ev.type === 'message:edit') {
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, ...m } : x)));
    } else if (ev.type === 'message:delete') {
      const id = ev.messageId || m.id;
      setMessages((prev) => prev.map((x) => (x.id === id ? { ...x, deleted: true, body: null, mediaUrl: null } : x)));
    } else if (ev.type === 'message:react') {
      const id = ev.messageId || m.id;
      setMessages((prev) => prev.map((x) => (x.id === id
        ? { ...x, reactions: ev.reactions || m.reactions || x.reactions } : x)));
    } else if (ev.type === 'message:read' && ev.userId !== me.id) {
      setReadAt(ev.readAt || new Date().toISOString());
    } else if (ev.type === 'message:delivered') {
      if (ev.messageId) setDeliveredIds((prev) => ({ ...prev, [ev.messageId]: true }));
    } else if (ev.type === 'ticks') {
      if (ev.status === 'read') setReadAt(new Date().toISOString());
    }
  }), [subscribeWs, chat.id, me.id, markRead]);

  const tickStatus = useCallback((msg) => {
    if (msg.status === 'pending' || msg.status === 'failed') return msg.status;
    if (msg.status) return msg.status;
    if (readAt && new Date(msg.createdAt) <= new Date(readAt)) return 'read';
    if (msg.readBy?.length) return 'read';
    return 'delivered';
  }, [readAt]);

  function send(payload, media) {
    // Optimistic + outbox: bubble appears instantly with a clock, sends
    // immediately when online, queues silently when offline (WhatsApp way).
    const id = localId();
    const optimistic = {
      id, clientMsgId: id, chatId: chat.id, senderId: me.id,
      type: payload.type || 'text', body: payload.body || null,
      mediaUrl: media?.uri || payload.mediaUrl || null,
      replyToId: payload.replyToId || null,
      createdAt: new Date().toISOString(), status: 'pending',
    };
    setMessages((prev) => [...prev, optimistic]);
    ctx.queueMessage({
      id, chatId: chat.id, ownerId: me.id, optimistic,
      payload: { ...payload, replyToId: payload.replyToId && !String(payload.replyToId).startsWith('local-') ? payload.replyToId : undefined },
      localUri: media?.uri, mime: media?.mime,
    });
    return optimistic;
  }

  async function onSendText() {
    const body = text.trim();
    if (!body || sending) return;
    try {
      if (editing) {
        setMessages((prev) => prev.map((x) => (x.id === editing.id
          ? { ...x, body, editedAt: new Date().toISOString() } : x)));
        ctx.queueMessage({ id: localId(), kind: 'edit', messageId: editing.id, ownerId: me.id, payload: { body } });
        setEditing(null);
      } else {
        send({ type: 'text', body, replyToId: replyTo?.id || undefined });
        setReplyTo(null);
      }
      setText('');
    } finally { setSending(false); }
  }

  async function sendMedia(asset) {
    const isVideo = asset.type === 'video';
    send({
      type: isVideo ? 'video' : 'image',
      body: text.trim() || undefined,
      replyToId: replyTo?.id || undefined,
    }, { uri: asset.uri, mime: asset.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg') });
    setText(''); setReplyTo(null);
  }

  async function onPickMedia(fromCamera) {
    setAttachOpen(false);
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('BeraChat', 'Permission is needed to send photos and videos.');
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.8 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.8 });
      if (res.canceled || !res.assets?.length) return;
      await sendMedia(res.assets[0]);
    } catch (e) { alertError(e); }
  }

  async function onMic() {
    try {
      if (recording) {
        await recorder.stop();
        setRecording(false);
        const uri = recorder.uri;
        if (!uri) return Alert.alert('BeraChat', 'Recording came back empty.');
        send({ type: 'audio', replyToId: replyTo?.id || undefined }, { uri, mime: 'audio/m4a' });
        setReplyTo(null);
      } else {
        const perm = await AudioModule.requestRecordingPermissionsAsync();
        if (!perm.granted) return Alert.alert('BeraChat', 'Microphone permission is needed for voice notes.');
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
        setRecording(true);
      }
    } catch (e) {
      setRecording(false);
      if (!isNetworkError(e)) Alert.alert('BeraChat', `Voice note failed: ${e.message}`);
    } finally { setSending(false); }
  }

  async function join() {
    try {
      const data = await api.post(`/api/chats/${chat.id}/join`);
      if (data.chat) setChat(data.chat);
      setJoined(true);
      ctx.refreshChats();
    } catch (e) { alertError(e); }
  }

  async function act(kind, msg, emoji) {
    setActionMsg(null);
    try {
      if (kind === 'reply') setReplyTo(msg);
      else if (kind === 'copy') await Clipboard.setStringAsync(msg.body || '');
      else if (kind === 'forward') setForwardMsg(msg);
      else if (kind === 'edit') { setEditing(msg); setText(msg.body || ''); }
      else if (kind === 'react') {
        const mineNow = (msg.reactions || []).find((r) => r.userId === me.id)?.emoji;
        const next = mineNow === emoji ? '' : emoji;
        const data = await api.post(`/api/messages/${msg.id}/react`, { emoji: next });
        setMessages((prev) => prev.map((x) => (x.id === msg.id
          ? { ...x, reactions: data.reactions || [...(x.reactions || []).filter((r) => r.userId !== me.id), ...(next ? [{ emoji: next, userId: me.id }] : [])] }
          : x)));
      } else if (kind === 'star') {
        const next = !msg.starred;
        setMessages((prev) => prev.map((x) => (x.id === msg.id ? { ...x, starred: next } : x)));
        try { await api.post(`/api/messages/${msg.id}/star`, { starred: next }); }
        catch { ctx.setLocalStarred(msg, next); }
      } else if (kind === 'pin') {
        const next = !msg.pinned;
        setMessages((prev) => prev.map((x) => (x.id === msg.id ? { ...x, pinned: next } : x)));
        try { await api.post(`/api/messages/${msg.id}/pin`, { pinned: next }); } catch { /* kept locally */ }
      } else if (kind === 'select') {
        setSelectedIds({ [msg.id]: true });
      } else if (kind === 'info') {
        setInfoMsg(msg); setInfoData(null);
        try { setInfoData(await api.get(`/api/messages/${msg.id}/info`)); }
        catch { setInfoData({ receipts: [] }); }
      } else if (kind === 'delete') {
        const mineMsg = msg.senderId === me.id;
        Alert.alert('Delete message?', mineMsg
          ? 'Delete for everyone removes it for all participants. Delete for me removes it only on your account.'
          : 'This message will be removed only on your account.', [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete for me', onPress: async () => {
              try {
                await api.del(`/api/messages/${msg.id}?scope=me`);
                setMessages((prev) => prev.filter((x) => x.id !== msg.id));
                ctx.refreshChats();
              } catch (e) { alertError(e); }
            },
          },
          ...(mineMsg ? [{
            text: 'Delete for everyone', style: 'destructive', onPress: async () => {
              try {
                await api.del(`/api/messages/${msg.id}`);
                setMessages((prev) => prev.map((x) => (x.id === msg.id ? { ...x, deleted: true, body: null, mediaUrl: null } : x)));
                ctx.refreshChats();
              } catch (e) { alertError(e); }
            },
          }] : []),
        ]);
      }
    } catch (e) { alertError(e); }
  }

  async function forwardTo(target) {
    const list = forwardList || (forwardMsg ? [forwardMsg] : []);
    setForwardMsg(null); setForwardList(null); setSelectedIds({});
    if (!list.length) return;
    list.filter((m) => !m.deleted).forEach((msg) => {
      ctx.queueMessage({
        id: localId(), chatId: target.id, ownerId: me.id,
        payload: {
          type: msg.type || 'text', body: msg.body || undefined,
          mediaUrl: msg.mediaUrl || undefined, forwarded: true,
        },
      });
    });
    Alert.alert('BeraChat', `Forwarded ${list.length} message${list.length > 1 ? 's' : ''} to ${chatTitle(target, me)}.`);
  }

  const selectedMsgs = messages.filter((m) => selectedIds[m.id]);
  const selecting = selectedMsgs.length > 0;
  function toggleSelect(msg) {
    setSelectedIds((prev) => {
      const next = { ...prev };
      if (next[msg.id]) delete next[msg.id]; else next[msg.id] = true;
      return next;
    });
  }
  async function deleteSelected() {
    const list = selectedMsgs;
    const mineCount = list.filter((m) => m.senderId === me.id && !m.deleted).length;
    Alert.alert(`Delete ${list.length} message${list.length > 1 ? 's' : ''}?`,
      mineCount ? 'Delete for everyone applies to your messages; the rest are deleted for you only.'
        : 'These will be removed only on your account.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete for me', onPress: async () => {
            for (const m of list) { try { await api.del(`/api/messages/${m.id}?scope=me`); } catch { /* keep going */ } }
            setMessages((prev) => prev.filter((x) => !selectedIds[x.id]));
            setSelectedIds({}); ctx.refreshChats();
          },
        },
        ...(mineCount ? [{
          text: 'Delete for everyone', style: 'destructive', onPress: async () => {
            for (const m of list) {
              try {
                if (m.senderId === me.id && !m.deleted) await api.del(`/api/messages/${m.id}`);
                else await api.del(`/api/messages/${m.id}?scope=me`);
              } catch { /* keep going */ }
            }
            setMessages((prev) => prev
              .filter((x) => !(selectedIds[x.id] && x.senderId !== me.id))
              .map((x) => (selectedIds[x.id] ? { ...x, deleted: true, body: null, mediaUrl: null } : x)));
            setSelectedIds({}); ctx.refreshChats();
          },
        }] : []),
      ]);
  }

  // Build list items with date chips + grouping.
  const items = useMemo(() => {
    const out = [];
    let lastDay = null;
    messages.forEach((msg, i) => {
      const day = new Date(msg.createdAt).toDateString();
      if (day !== lastDay) {
        out.push({ kind: 'date', id: `date-${day}`, label: fmtDayLabel(msg.createdAt) });
        lastDay = day;
      }
      const prev = messages[i - 1];
      const groupedPrev = !!prev && prev.senderId === msg.senderId
        && new Date(prev.createdAt).toDateString() === day
        && new Date(msg.createdAt) - new Date(prev.createdAt) < 5 * 60 * 1000;
      out.push({ kind: 'msg', id: String(msg.id), msg, groupedPrev });
    });
    return out;
  }, [messages]);

  const byId = useMemo(() => {
    const map = {};
    messages.forEach((m) => { map[m.id] = m; });
    return map;
  }, [messages]);

  const pinnedMsg = messages.filter((m) => m.pinned && !m.deleted).slice(-1)[0];
  const searchMatches = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return [];
    return items.map((it, i) => (it.kind === 'msg' && (it.msg.body || '').toLowerCase().includes(q) ? i : -1)).filter((i) => i >= 0);
  }, [searchQ, items]);

  function jumpToMatch(delta) {
    if (!searchMatches.length) return;
    const next = (searchIdx + delta + searchMatches.length) % searchMatches.length;
    setSearchIdx(next);
    listRef.current?.scrollToIndex({ index: searchMatches[next], animated: true, viewPosition: 0.4 });
  }

  const callSoon = (kind) => Alert.alert('BeraChat', `${kind} calls are coming soon — not in this version yet.`);

  const panelHeight = Math.min(Math.max(lastKbHeight.current, 280), 360);
  return (
    <View style={{ flex: 1, paddingBottom: emojiOpen ? 0 : kbHeight }}>
      {selecting ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 10, backgroundColor: C.surface }}>
          <IconBtn name="close" onPress={() => setSelectedIds({})} />
          <Text style={{ flex: 1, color: C.text, fontSize: 18, fontWeight: '600' }}>{selectedMsgs.length} selected</Text>
          <IconBtn name="copy-outline" onPress={async () => {
            await Clipboard.setStringAsync(selectedMsgs.map((m) => m.body || '').filter(Boolean).join('\n'));
            setSelectedIds({});
          }} />
          <IconBtn name="star-outline" onPress={async () => {
            for (const m of selectedMsgs) { try { await api.post(`/api/messages/${m.id}/star`, { starred: true }); } catch { /* offline */ } }
            setMessages((prev) => prev.map((x) => (selectedIds[x.id] ? { ...x, starred: true } : x)));
            setSelectedIds({});
          }} />
          <IconBtn name="arrow-redo-outline" onPress={() => setForwardList(selectedMsgs)} />
          <IconBtn name="trash-outline" onPress={deleteSelected} />
        </View>
      ) : (
      <ScreenHeader
        title={chatTitle(chat, me)} subtitle={subtitle} onBack={pop}
        avatar={isAi ? <BeraAiAvatar size={40} /> : <Avatar name={chatTitle(chat, me)} size={40} uri={api.abs(chatAvatar(chat, me))}
          icon={chat.type === 'saved' ? 'bookmark' : isChannel ? 'megaphone' : isGroup ? 'people' : undefined} />}
        onTitlePress={() => push({ name: 'info', chat })}
        right={(
          <View style={{ flexDirection: 'row' }}>
            {!isChannel && !isAi && chat.type !== 'saved' && <IconBtn name="videocam-outline" onPress={() => callSoon('Video')} />}
            {!isChannel && !isAi && chat.type !== 'saved' && <IconBtn name="call-outline" onPress={() => callSoon('Voice')} />}
            <IconBtn name="ellipsis-vertical" onPress={() => setMenuOpen(true)} />
          </View>
        )}
      />
      )}
      {searchOpen && (
        <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: C.surface, paddingHorizontal: 8, paddingBottom: 8 }}>
          <View style={{ flex: 1, paddingHorizontal: 4 }}>
            <SearchPill value={searchQ} onChangeText={(v) => { setSearchQ(v); setSearchIdx(0); }} placeholder="Search…" autoFocus />
          </View>
          <Text style={{ color: C.muted, fontSize: 13, marginHorizontal: 4 }}>
            {searchMatches.length ? `${searchIdx + 1}/${searchMatches.length}` : '0/0'}
          </Text>
          <IconBtn name="chevron-up" size={22} onPress={() => jumpToMatch(-1)} />
          <IconBtn name="chevron-down" size={22} onPress={() => jumpToMatch(1)} />
          <IconBtn name="close" size={22} onPress={() => { setSearchOpen(false); setSearchQ(''); }} />
        </View>
      )}
      {!!pinnedMsg && (
        <Pressable style={s.pinnedBanner}
          onPress={() => {
            const i = items.findIndex((it) => it.kind === 'msg' && it.msg.id === pinnedMsg.id);
            if (i >= 0) listRef.current?.scrollToIndex({ index: i, animated: true, viewPosition: 0.4 });
          }}>
          <MaterialCommunityIcons name="pin" size={16} color={C.accent} style={{ transform: [{ rotate: '45deg' }] }} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.accent, fontSize: 12.5, fontWeight: '600' }}>Pinned message</Text>
            <Text style={{ color: C.text, fontSize: 13.5 }} numberOfLines={1}>{msgPreview(pinnedMsg, me)}</Text>
          </View>
        </Pressable>
      )}

      <Wallpaper>
        {loading ? (
          <ActivityIndicator color={C.accent} style={{ marginTop: 40 }} />
        ) : (
          <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
            ref={listRef}
            data={items}
            keyExtractor={(it) => it.id}
            contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 14, paddingTop: 4 }}
            onContentSizeChange={() => { if (!searchOpen) listRef.current?.scrollToEnd({ animated: false }); }}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
            }}
            renderItem={({ item }) => (item.kind === 'date' ? (
              <View style={s.dateChipWrap}><Text style={s.dateChip}>{item.label}</Text></View>
            ) : (
              <Bubble
                msg={item.msg} chat={chat} ctx={ctx} groupedPrev={item.groupedPrev}
                replyMsg={item.msg.replyTo || (item.msg.replyToId ? byId[item.msg.replyToId] : null)}
                onLongPress={selecting ? toggleSelect : setActionMsg}
                selecting={selecting} selected={!!selectedIds[item.msg.id]} onToggleSelect={toggleSelect}
                onReply={() => setReplyTo(item.msg)}
                tickStatus={tickStatus(item.msg)}
              />
            ))}
            ListEmptyComponent={(
              <View style={s.dateChipWrap}>
                <Text style={s.dateChip}>No messages yet. Say hello 👋</Text>
              </View>
            )}
          />
        )}
      </Wallpaper>

      {(replyTo || editing) && (
        <View style={s.replyBar}>
          <View style={{ flex: 1 }}>
            <Text style={s.quoteName}>
              {editing ? 'Editing message' : replyTo.senderId === me.id ? 'You' : senderOf(replyTo, chat)?.name || 'Message'}
            </Text>
            <Text style={s.quoteBody} numberOfLines={1}>{msgPreview(editing || replyTo, me)}</Text>
          </View>
          <IconBtn name="close" size={22} color={C.muted}
            onPress={() => { setReplyTo(null); setEditing(null); setText(''); }} />
        </View>
      )}

      {!joined ? (
        <Pressable style={[s.primaryBtn, { margin: 14 }]} onPress={join}>
          <Text style={s.primaryBtnText}>{isChannel ? 'Follow channel' : 'Join group'}</Text>
        </Pressable>
      ) : !canPost ? (
        <View style={s.channelNote}><Text style={s.hint}>Only admins can send messages</Text></View>
      ) : (
        <>
          <View style={s.composer}>
            <View style={s.composerBox}>
              <Pressable onPress={toggleEmoji} hitSlop={6} style={{ padding: 4 }}>
                <Ionicons name={emojiOpen ? 'keypad-outline' : 'happy-outline'} size={26} color={C.muted} />
              </Pressable>
              <TextInput
                ref={inputRef}
                style={s.composerInput}
                placeholder={recording ? `● Recording ${Math.floor(recordSecs / 60)}:${String(recordSecs % 60).padStart(2, '0')}` : 'Message'}
                placeholderTextColor={recording ? C.danger : C.muted}
                value={text}
                onChangeText={(t) => { setText(t); if (t) sendTyping(chat.id); }}
                onFocus={() => setEmojiOpen(false)}
                multiline editable={!recording}
              />
              {!text.trim() && !recording && (
                <>
                  <Pressable onPress={() => setAttachOpen(true)} hitSlop={6} style={{ padding: 4 }}>
                    <Ionicons name="attach" size={24} color={C.muted} style={{ transform: [{ rotate: '-45deg' }] }} />
                  </Pressable>
                  <Pressable onPress={() => onPickMedia(true)} hitSlop={6} style={{ padding: 4 }}>
                    <Ionicons name="camera-outline" size={24} color={C.muted} />
                  </Pressable>
                </>
              )}
            </View>
            {text.trim() ? (
              <Pressable style={s.sendBtn} onPress={onSendText} disabled={sending}>
                {sending ? <ActivityIndicator color="#0B141A" size="small" /> : <Ionicons name="send" size={20} color="#0B141A" />}
              </Pressable>
            ) : (
              <Pressable style={[s.sendBtn, recording && { backgroundColor: C.danger }]} onPress={onMic} disabled={sending}>
                {sending ? <ActivityIndicator color="#0B141A" size="small" />
                  : <MaterialCommunityIcons name={recording ? 'stop' : 'microphone'} size={22} color="#0B141A" />}
              </Pressable>
            )}
          </View>
          {emojiOpen && (
            <View style={{ height: panelHeight, backgroundColor: C.surface }}>
              <ScrollView style={{ flex: 1 }}
                contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', padding: 8 }}>
                {(emojiCat === -1
                  ? (recentEmojis.length ? recentEmojis : EMOJIS.slice(0, 24))
                  : EMOJI_CATS[emojiCat][2]).map((e, i) => (
                  <Pressable key={`${e}-${i}`} onPress={() => pickEmoji(e)}
                    style={{ width: '10%', alignItems: 'center', paddingVertical: 7 }}>
                    <Text style={{ fontSize: 28 }}>{e}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View style={{
                flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center',
                paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider,
              }}>
                <Pressable onPress={() => setEmojiCat(-1)} hitSlop={6} style={{ padding: 6 }}>
                  <Ionicons name="time-outline" size={22} color={emojiCat === -1 ? C.accent : C.muted} />
                </Pressable>
                {EMOJI_CATS.map(([icon], i) => (
                  <Pressable key={icon} onPress={() => setEmojiCat(i)} hitSlop={6} style={{ padding: 6 }}>
                    <Ionicons name={icon} size={22} color={emojiCat === i ? C.accent : C.muted} />
                  </Pressable>
                ))}
                <Pressable hitSlop={6} style={{ padding: 6 }}
                  onPress={() => setText((prev) => Array.from(prev).slice(0, -1).join(''))}>
                  <Ionicons name="backspace-outline" size={22} color={C.muted} />
                </Pressable>
              </View>
            </View>
          )}
        </>
      )}

      {/* attach sheet */}
      <Modal visible={attachOpen} transparent animationType="fade" onRequestClose={() => setAttachOpen(false)}>
        <Pressable style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' }} onPress={() => setAttachOpen(false)}>
          <Pressable style={{
            backgroundColor: C.raised, margin: 12, marginBottom: 84, borderRadius: 18,
            flexDirection: 'row', paddingVertical: 20, paddingHorizontal: 8,
          }}>
            {[
              ['images', 'Gallery', '#E91E63', () => onPickMedia(false)],
              ['camera', 'Camera', '#F44336', () => onPickMedia(true)],
              ['document', 'Document', '#7C4DFF', () => { setAttachOpen(false); Alert.alert('BeraChat', 'Sending documents is not in this version yet.'); }],
              ['location', 'Location', '#2E7D32', () => { setAttachOpen(false); Alert.alert('BeraChat', 'Sharing location is not in this version yet.'); }],
            ].map(([icon, label, color, onPress]) => (
              <Pressable key={label} onPress={onPress} style={{ flex: 1, alignItems: 'center', gap: 8 }}>
                <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name={icon} size={26} color="#fff" />
                </View>
                <Text style={{ color: C.muted, fontSize: 13 }}>{label}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      {/* header menu */}
      <MenuModal visible={menuOpen} onClose={() => setMenuOpen(false)} items={[
        { label: isChannel ? 'Channel info' : isGroup ? 'Group info' : 'View contact', onPress: () => push({ name: 'info', chat }) },
        { label: 'Search', onPress: () => setSearchOpen(true) },
        { label: chat.muted ? 'Unmute notifications' : 'Mute notifications', onPress: () => ctx.toggleMuteChat(chat) },
        {
          label: 'Clear chat',
          onPress: () => Alert.alert('BeraChat', 'Clear messages on this phone? They stay on the server and other phones.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Clear', style: 'destructive', onPress: () => setMessages([]) },
          ]),
        },
        ...(chat.type === 'dm' && peer ? [{
          label: `Block ${peer.name || peer.username}`,
          danger: true,
          onPress: () => ctx.blockUser(peer, pop),
        }] : []),
      ]} />

      {/* long-press message menu */}
      <Modal visible={!!actionMsg} transparent animationType="fade" onRequestClose={() => setActionMsg(null)}>
        <Pressable style={s.modalBg} onPress={() => setActionMsg(null)}>
          <View style={{ width: '100%' }}>
            <View style={s.reactRow}>
              {[...REACTIONS, '+'].map((e) => (
                <Pressable key={e} onPress={() => (e === '+' ? (setReactPickerMsg(actionMsg), setActionMsg(null)) : act('react', actionMsg, e))} hitSlop={4}
                  style={{
                    width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: (actionMsg?.reactions || []).some((r) => r.userId === me.id && r.emoji === e)
                      ? C.chipActive : 'transparent',
                  }}>
                  {e === '+'
                    ? <Ionicons name="add" size={24} color={C.muted} />
                    : <Text style={{ fontSize: 26 }}>{e}</Text>}
                </Pressable>
              ))}
            </View>
            <View style={s.actionSheet}>
              {actionMsg && [
                ['reply', 'arrow-undo-outline', 'Reply'],
                ...(actionMsg.body ? [['copy', 'copy-outline', 'Copy']] : []),
                ...(!actionMsg.deleted ? [['forward', 'arrow-redo-outline', 'Forward']] : []),
                ['pin', actionMsg.pinned ? 'pin' : 'pin-outline', actionMsg.pinned ? 'Unpin' : 'Pin'],
                ['star', actionMsg.starred ? 'star' : 'star-outline', actionMsg.starred ? 'Unstar' : 'Star'],
                ...(actionMsg.senderId === me.id && actionMsg.type === 'text' && !actionMsg.deleted
                  ? [['edit', 'pencil-outline', 'Edit']] : []),
                ['info', 'information-circle-outline', 'Info'],
                ['select', 'checkmark-circle-outline', 'Select'],
                ['delete', 'trash-outline', 'Delete'],
              ].map(([kind, icon, label]) => (
                <Pressable key={kind} style={s.actionRow} onPress={() => act(kind, actionMsg)}>
                  <Ionicons name={icon} size={22} color={kind === 'delete' ? C.danger : C.muted} />
                  <Text style={[s.actionText, kind === 'delete' && { color: C.danger }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </Pressable>
      </Modal>

      {/* forward picker */}
      <Modal visible={!!forwardMsg || !!forwardList} transparent animationType="slide" onRequestClose={() => { setForwardMsg(null); setForwardList(null); }}>
        <View style={{ flex: 1, backgroundColor: C.bg, paddingTop: TOP_INSET }}>
          <ScreenHeader title="Forward to…" onBack={() => { setForwardMsg(null); setForwardList(null); }} />
          <FlatList windowSize={7} initialNumToRender={12} maxToRenderPerBatch={10} removeClippedSubviews
            data={ctx.chats.filter((c) => String(c.id) !== String(chat.id) && c.type !== 'channel')}
            keyExtractor={(c) => String(c.id)}
            renderItem={({ item }) => (
              <ChatRow chat={item} ctx={ctx} onPress={() => forwardTo(item)} />
            )}
            ListEmptyComponent={<EmptyState icon="arrow-redo-outline" title="No other chats" hint="Start another chat first, then forward to it." />}
          />
        </View>
      </Modal>

      {/* message info */}
      <Modal visible={!!infoMsg} transparent animationType="fade" onRequestClose={() => setInfoMsg(null)}>
        <Pressable style={s.modalBg} onPress={() => setInfoMsg(null)}>
          <View style={[s.actionSheet, { width: '92%', padding: 18 }]}>
            <Text style={{ color: C.text, fontSize: 18, fontWeight: '600', marginBottom: 12 }}>Message info</Text>
            {!!infoMsg && (
              <>
                <Text style={{ color: C.muted, fontSize: 14, marginBottom: 6 }}>
                  Sent {fmtDayLabel(infoMsg.createdAt)} at {fmtClock(infoMsg.createdAt)}
                </Text>
                {!!(infoMsg.editedAt || infoMsg.edited) && (
                  <Text style={{ color: C.muted, fontSize: 14, marginBottom: 6 }}>Edited</Text>
                )}
                {!!infoMsg.forwarded && (
                  <Text style={{ color: C.muted, fontSize: 14, marginBottom: 6 }}>Forwarded</Text>
                )}
                {(infoMsg.reactions || []).length > 0 && (
                  <Text style={{ color: C.text, fontSize: 15, marginBottom: 6 }}>
                    Reactions: {infoMsg.reactions.map((r) => r.emoji).join(' ')}
                  </Text>
                )}
                {!infoData ? (
                  <ActivityIndicator color={C.accent} style={{ marginVertical: 12 }} />
                ) : (infoData.receipts || []).length === 0 ? (
                  <Text style={{ color: C.muted, fontSize: 14 }}>No other participants.</Text>
                ) : (infoData.receipts || []).map((r) => (
                  <View key={r.userId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 }}>
                    <Ionicons name={r.readAt ? 'checkmark-done' : 'checkmark'} size={18} color={r.readAt ? C.tick : C.muted} />
                    <Text style={{ color: C.text, fontSize: 15, flex: 1 }}>{r.name || r.username || 'Participant'}</Text>
                    <Text style={{ color: C.muted, fontSize: 13 }}>
                      {r.readAt ? `Read ${fmtClock(r.readAt)}` : 'Delivered'}
                    </Text>
                  </View>
                ))}
              </>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* full emoji reaction picker */}
      <Modal visible={!!reactPickerMsg} transparent animationType="fade" onRequestClose={() => setReactPickerMsg(null)}>
        <Pressable style={s.modalBg} onPress={() => setReactPickerMsg(null)}>
          <View style={[s.actionSheet, { width: '92%', maxHeight: '60%', padding: 12 }]}>
            <Text style={{ color: C.text, fontSize: 16, fontWeight: '600', marginBottom: 8 }}>React with…</Text>
            <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {EMOJI_CATS.flatMap((c) => c[2]).filter((e, i, a) => a.indexOf(e) === i).map((e) => (
                <Pressable key={e} style={{ width: '12.5%', alignItems: 'center', paddingVertical: 8 }}
                  onPress={() => { const m = reactPickerMsg; setReactPickerMsg(null); act('react', m, e); }}>
                  <Text style={{ fontSize: 28 }}>{e}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

/* ---------------- Chat / group / channel / contact info ---------------- */
function InfoScreen({ ctx, pop, chat }) {
  const { api, me, push, openChat } = ctx;
  const [full, setFull] = useState(chat);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState({});
  const peer = chatPeer(full, me);
  const members = full.members || [];
  const myMember = members.find((m) => uid(memberUser(m)) === me.id);
  const isAdmin = ['owner', 'admin'].includes(myMember?.role) || full.ownerId === me.id;
  const title = chatTitle(full, me);
  const isDm = full.type === 'dm';

  // Refresh member list from the chats endpoint (no dedicated info endpoint).
  useEffect(() => {
    (async () => {
      try {
        const data = await api.get('/api/chats');
        const fresh = asArray(data, ['chats']).find((c) => String(c.id) === String(chat.id));
        if (fresh) setFull(fresh);
      } catch { /* keep what we have */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  async function addMembers() {
    const ids = Object.keys(picked);
    if (!ids.length) return;
    try {
      for (const id of ids) {
        await api.post(`/api/chats/${chat.id}/members`, { userId: id });
      }
      setPicked({});
      setAdding(false);
      ctx.refreshChats();
      Alert.alert('BeraChat', 'Members added.');
    } catch (e) { alertError(e); }
  }

  function leave() {
    const label = full.type === 'channel' ? 'channel' : 'group';
    Alert.alert('BeraChat', `Leave “${title}”?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Leave ${label}`, style: 'destructive',
        onPress: async () => {
          try {
            await api.post(`/api/chats/${chat.id}/leave`);
            await ctx.refreshChats();
            ctx.popToRoot();
          } catch (e) { alertError(e); }
        },
      },
    ]);
  }

  if (adding) {
    return (
      <View style={{ flex: 1 }}>
        <ScreenHeader title="Add members" onBack={() => setAdding(false)} />
        <MemberPicker ctx={ctx} picked={picked} setPicked={setPicked} />
        {Object.keys(picked).length > 0 && <Fab icon="checkmark" onPress={addMembers} />}
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 40 }}>
      <ScreenHeader title={isDm ? 'Contact info' : full.type === 'channel' ? 'Channel info' : 'Group info'} onBack={pop} />
      <View style={{ alignItems: 'center', paddingVertical: 20, paddingHorizontal: 24 }}>
        <Avatar name={title} size={128} uri={api.abs(chatAvatar(full, me))}
          icon={full.type === 'saved' ? 'bookmark' : full.type === 'channel' ? 'megaphone' : full.type === 'group' ? 'people' : undefined} />
        <Text style={{ color: C.text, fontSize: 24, fontWeight: '600', marginTop: 14, textAlign: 'center' }}>{title}</Text>
        <Text style={[s.rowPreview, { fontSize: 15, textAlign: 'center' }]}>
          {isDm
            ? `@${peer?.username || ''}${peer?.phone ? ` · ${peer.phone}` : ''}`
            : full.type === 'channel'
              ? `${full.memberCount ?? members.length} followers`
              : `Group · ${members.length} members`}
        </Text>
        {!!(full.description || peer?.about) && (
          <Text style={{ color: C.text, fontSize: 15, textAlign: 'center', marginTop: 12 }}>
            {full.description || peer?.about}
          </Text>
        )}
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', paddingVertical: 8 }}>
        {[
          ['chatbubble-outline', 'Message', () => openChat(full)],
          ['call-outline', 'Audio', () => Alert.alert('BeraChat', 'Voice calls are coming soon — not in this version yet.')],
          ['videocam-outline', 'Video', () => Alert.alert('BeraChat', 'Video calls are coming soon — not in this version yet.')],
        ].map(([icon, label, onPress]) => (
          <Pressable key={label} onPress={onPress} style={{ alignItems: 'center', gap: 6, minWidth: 76 }}>
            <View style={{ width: 52, height: 52, borderRadius: 26, borderWidth: 1, borderColor: C.divider, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name={icon} size={24} color={C.accent} />
            </View>
            <Text style={{ color: C.text, fontSize: 13.5 }}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {isDm && Array.isArray(peer?.links) && peer.links.length > 0 && (
        <>
          <View style={{ height: 8, backgroundColor: C.surface, marginVertical: 8 }} />
          {peer.links.map((link, i) => (
            <SettingsRow key={i} icon="link-outline" title={link.label || link.url} subtitle={link.url}
              onPress={() => Linking.openURL(link.url).catch(() => {})} />
          ))}
        </>
      )}
      <View style={{ height: 8, backgroundColor: C.surface, marginVertical: 8 }} />
      <SettingsRow icon={full.muted ? 'volume-mute' : 'notifications-outline'} title="Notifications"
        subtitle={full.muted ? 'Muted' : 'On'}
        right={<Switch value={!full.muted} onValueChange={() => { setFull((f) => ({ ...f, muted: !f.muted })); ctx.toggleMuteChat(full); }}
          trackColor={{ true: C.accentDim, false: C.raised }} thumbColor={!full.muted ? C.accent : C.muted} />} />
      <SettingsRow icon="star-outline" title="Starred messages"
        onPress={() => push({ name: 'starred' })} />

      {!isDm && (
        <>
          <View style={{ height: 8, backgroundColor: C.surface, marginVertical: 8 }} />
          <SectionLabel>{members.length} {full.type === 'channel' ? 'followers' : 'members'}</SectionLabel>
          {isAdmin && full.type === 'group' && (
            <Pressable style={s.row} onPress={() => setAdding(true)}>
              <View style={[s.roundBtn, { backgroundColor: C.accent }]}>
                <Ionicons name="person-add" size={22} color="#0B141A" />
              </View>
              <View style={[s.rowBody, s.rowDivider]}><Text style={s.rowTitle}>Add members</Text></View>
            </Pressable>
          )}
          {members.map((m) => {
            const u = memberUser(m);
            const role = m.role || u.role;
            return (
              <View key={String(uid(u))} style={s.row}>
                <Avatar name={u.name || u.username} size={49} uri={api.abs(userAvatar(u))} />
                <View style={[s.rowBody, s.rowDivider]}>
                  <View style={s.rowTop}>
                    <Text style={s.rowTitle} numberOfLines={1}>
                      {uid(u) === me.id ? 'You' : u.name || u.username}
                    </Text>
                    {['owner', 'admin'].includes(role) && (
                      <View style={{ borderWidth: 1, borderColor: C.accent, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
                        <Text style={{ color: C.accent, fontSize: 11 }}>{role === 'owner' ? 'Owner' : 'Admin'}</Text>
                      </View>
                    )}
                  </View>
                  <Text style={s.rowPreview} numberOfLines={1}>
                    {u.about || `@${u.username || ''}`}
                  </Text>
                </View>
              </View>
            );
          })}
        </>
      )}

      <View style={{ height: 8, backgroundColor: C.surface, marginVertical: 8 }} />
      {isDm && peer && (
        <SettingsRow icon="ban-outline" title={`Block ${peer.name || peer.username}`} danger
          onPress={() => ctx.blockUser(peer, ctx.popToRoot)} />
      )}
      {!isDm && full.type !== 'saved' && (
        <SettingsRow icon="exit-outline" danger
          title={full.type === 'channel' ? 'Unfollow channel' : 'Exit group'}
          onPress={leave} />
      )}
    </ScrollView>
  );
}

/* ---------------- App root ---------------- */
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch() {}
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Text style={{ color: C.text, fontSize: 18, fontWeight: '600', marginBottom: 8 }}>Something went wrong</Text>
        <Text style={{ color: C.muted, fontSize: 14, textAlign: 'center', marginBottom: 20 }}>
          This screen hit a problem. Your chats are safe on this phone.
        </Text>
        <Pressable onPress={() => this.setState({ error: null })}
          style={{ backgroundColor: C.bright, borderRadius: 24, paddingHorizontal: 28, height: 44, justifyContent: 'center' }}>
          <Text style={{ color: '#0B141A', fontWeight: '600', fontSize: 15 }}>Try again</Text>
        </Pressable>
      </View>
    );
  }
}

export default function App() {
  const [booted, setBooted] = useState(false);
  const [server, setServerState] = useState(DEFAULT_SERVER);
  const [token, setToken] = useState(null);
  const [me, setMeState] = useState(null);
  const [chats, setChats] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState('chats');
  const [stack, setStack] = useState([]);
  const wsListeners = useRef(new Set());
  const subscribeWs = useCallback((fn) => { wsListeners.current.add(fn); return () => wsListeners.current.delete(fn); }, []);
  const [typingUsers, setTypingUsers] = useState({});
  const [presence, setPresence] = useState({});
  const [pinnedIds, setPinnedIds] = useState([]);
  const [viewedStatusIds, setViewedStatusIds] = useState([]);
  const [statusData, setStatusData] = useState({ mine: [], groups: [] });
  const [localStarred, setLocalStarredState] = useState([]);
  const [prefs, setPrefsState] = useState({ ...PREFS });
  const [accounts, setAccounts] = useState([]);
  const [addingAccount, setAddingAccount] = useState(false);
  const [online, setOnline] = useState(true);
  const [outbox, setOutbox] = useState([]);
  const [beraAiChatId, setBeraAiChatIdState] = useState(null);
  const outboxRef = useRef([]);
  const flushingRef = useRef(false);
  const flushTimer = useRef(null);
  const wsRef = useRef(null);
  const meRef = useRef(null);
  const refreshTimer = useRef(null);
  const viewedRef = useRef([]);
  const typingTimers = useRef({});
  const lastTypingSent = useRef(0);

  const api = useMemo(() => makeApi(server, token), [server, token]);

  const setServer = useCallback((v) => {
    setServerState(v);
    AsyncStorage.setItem('berachat.server', v).catch(() => {});
  }, []);

  const setMe = useCallback((user) => {
    setMeState(user);
    if (user) {
      AsyncStorage.setItem('berachat.me', JSON.stringify(user)).catch(() => {});
      // keep the saved-accounts list in sync with profile edits
      setAccounts((prev) => {
        const next = prev.map((a) => (String(a.user?.id) === String(user.id) && a.server === server
          ? { ...a, user } : a));
        AsyncStorage.setItem('berachat.accounts', JSON.stringify(next)).catch(() => {});
        return next;
      });
    }
  }, [server]);

  const setPref = useCallback((key, value) => {
    PREFS[key] = value;
    applyPrefs();
    setPrefsState({ ...PREFS });
    AsyncStorage.setItem('berachat.prefs', JSON.stringify(PREFS)).catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      const [savedServer, savedToken, savedMe, savedPinned, savedViewed, savedStarred,
        savedPrefs, savedAccounts, savedChats, savedOutbox, savedStatus, savedBeraAiId] = await Promise.all([
        AsyncStorage.getItem('berachat.server'),
        AsyncStorage.getItem('berachat.token'),
        AsyncStorage.getItem('berachat.me'),
        AsyncStorage.getItem('berachat.pinnedChats'),
        AsyncStorage.getItem('berachat.viewedStatus'),
        AsyncStorage.getItem('berachat.localStarred'),
        AsyncStorage.getItem('berachat.prefs'),
        AsyncStorage.getItem('berachat.accounts'),
        AsyncStorage.getItem('berachat.chatsCache'),
        AsyncStorage.getItem('berachat.outbox'),
        AsyncStorage.getItem('berachat.statusCache'),
        AsyncStorage.getItem('berachat.beraAiChatId'),
      ]);
      if (savedPrefs) {
        try { Object.assign(PREFS, JSON.parse(savedPrefs)); } catch { /* ignore */ }
        applyPrefs();
        setPrefsState({ ...PREFS });
      }
      const effectiveServer = savedServer && !LEGACY_SERVERS.includes(savedServer.trim().replace(/\/+$/, ''))
        ? savedServer : DEFAULT_SERVER;
      setServerState(effectiveServer);
      if (savedToken) setToken(savedToken);
      let parsedMe = null;
      if (savedMe) { try { parsedMe = JSON.parse(savedMe); setMeState(parsedMe); } catch { /* ignore */ } }
      if (savedPinned) { try { setPinnedIds(JSON.parse(savedPinned)); } catch { /* ignore */ } }
      if (savedViewed) { try { setViewedStatusIds(JSON.parse(savedViewed)); } catch { /* ignore */ } }
      if (savedStarred) { try { setLocalStarredState(JSON.parse(savedStarred)); } catch { /* ignore */ } }
      // Instant chat list from cache; refreshChats() updates it in background.
      if (savedChats) {
        try {
          const parsed = JSON.parse(savedChats);
          if (Array.isArray(parsed)) setChats(parsed);
        } catch { /* ignore */ }
      }
      let parsedAccounts = [];
      if (savedAccounts) { try { parsedAccounts = JSON.parse(savedAccounts) || []; } catch { /* ignore */ } }
      if (!parsedAccounts.length && savedToken && parsedMe) {
        parsedAccounts = [{ token: savedToken, user: parsedMe, server: effectiveServer }];
        AsyncStorage.setItem('berachat.accounts', JSON.stringify(parsedAccounts)).catch(() => {});
      }
      setAccounts(parsedAccounts);
      if (savedOutbox) {
        try { const q = JSON.parse(savedOutbox); if (Array.isArray(q)) { outboxRef.current = q; setOutbox(q); } } catch { /* ignore */ }
      }
      if (savedStatus && parsedMe) {
        try { setStatusData(normalizeStatus(JSON.parse(savedStatus), parsedMe, viewedRef.current)); } catch { /* ignore */ }
      }
      if (savedBeraAiId) setBeraAiChatIdState(savedBeraAiId);
      setBooted(true);
    })();
  }, []);

  const refreshChatsDebounced = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => refreshChatsRef.current?.(), 1500);
  }, []);
  const refreshChatsRef = useRef(null);
  const refreshChats = useCallback(async () => {
    if (!token) return;
    setRefreshing(true);
    try {
      const list = asArray(await api.get('/api/chats'), ['chats']);
      setChats(list);
      const ai = list.find((c) => c.type === 'dm' && (c.peer?.username === 'beraai'
        || (c.members || []).some((m) => (m.user || m)?.username === 'beraai')));
      if (ai?.id) {
        setBeraAiChatIdState(ai.id);
        AsyncStorage.setItem('berachat.beraAiChatId', String(ai.id)).catch(() => {});
      }
    } catch { /* keep cached list */ }
    finally { setRefreshing(false); }
  }, [api, token]);

  refreshChatsRef.current = refreshChats;
  meRef.current = me;
  viewedRef.current = viewedStatusIds;
  useEffect(() => {
    if (!token || !chats.length) return undefined;
    const t = setTimeout(() => {
      AsyncStorage.setItem('berachat.chatsCache', JSON.stringify(chats.slice(0, 200))).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [chats, token]);

  const refreshStatus = useCallback(async () => {
    if (!token || !me) return;
    try {
      const data = await api.get('/api/status');
      setStatusData(normalizeStatus(data, me, viewedRef.current));
      AsyncStorage.setItem('berachat.statusCache', JSON.stringify(data)).catch(() => {});
    } catch { /* keep cached status — offline-first, no blanking */ }
  }, [api, token, me]);


  /* ---- Offline outbox: compose anywhere, send when connectivity returns ---- */
  const persistOutbox = useCallback((q) => {
    outboxRef.current = q;
    setOutbox(q);
    AsyncStorage.setItem('berachat.outbox', JSON.stringify(q)).catch(() => {});
  }, []);

  const setBeraAiChatId = useCallback((id) => {
    if (!id) return;
    setBeraAiChatIdState(id);
    AsyncStorage.setItem('berachat.beraAiChatId', String(id)).catch(() => {});
  }, []);

  const flushOutbox = useCallback(async () => {
    if (flushingRef.current || !token || !me) return;
    if (!outboxRef.current.length) return;
    flushingRef.current = true;
    try {
      while (outboxRef.current.length) {
        const item = outboxRef.current[0];
        if (item.ownerId && String(item.ownerId) !== String(me.id)) break;
        try {
          if (item.kind === 'edit') {
            await api.patch(`/api/messages/${item.messageId}`, { body: item.payload.body });
            persistOutbox(outboxRef.current.filter((x) => x.id !== item.id));
            continue;
          }
          if (item.kind === 'status') {
            let payload = { ...item.payload };
            if (item.localUri) payload = { ...payload, mediaUrl: await api.upload(item.localUri, item.mime) };
            await api.post('/api/status', payload);
            persistOutbox(outboxRef.current.filter((x) => x.id !== item.id));
            refreshStatusRef.current?.();
            continue;
          }
          if (item.kind === 'statusReply') {
            await api.post(`/api/status/${item.statusId}/reply`, { text: item.payload.text });
            persistOutbox(outboxRef.current.filter((x) => x.id !== item.id));
            continue;
          }
          let chatId = item.chatId;
          if (chatId === 'bera-ai-local') {
            if (beraAiChatId) chatId = beraAiChatId;
            else {
              const data = await api.post('/api/bera-ai/open');
              chatId = (data.chat || data)?.id;
              if (!chatId) throw Object.assign(new Error('Network request failed'), { network: true });
              setBeraAiChatId(chatId);
            }
          }
          let payload = { ...item.payload, clientMsgId: item.id };
          if (item.localUri) {
            const url = await api.upload(item.localUri, item.mime);
            payload = { ...payload, mediaUrl: url };
          }
          const data = await api.post(`/api/chats/${chatId}/messages`, payload);
          const message = data.message || data;
          persistOutbox(outboxRef.current.filter((x) => x.id !== item.id));
          wsListeners.current.forEach((fn) => {
            try { fn({ type: 'outbox:sent', chatId, localId: item.id, message }); } catch { /* listener */ }
          });
          setChats((prev) => prev.map((c) => (String(c.id) === String(chatId)
            ? { ...c, lastMessage: message, updatedAt: message.createdAt } : c)));
        } catch (e) {
          if (isNetworkError(e)) {
            const attempts = (item.attempts || 0) + 1;
            persistOutbox(outboxRef.current.map((x) => (x.id === item.id ? { ...x, attempts } : x)));
            clearTimeout(flushTimer.current);
            flushTimer.current = setTimeout(() => flushOutboxRef.current?.(), backoffDelay(attempts, 2000, 30000));
            break;
          }
          // Permanent rejection (blocked, bad request): drop so one bad
          // message never poisons the queue. No popup.
          persistOutbox(outboxRef.current.filter((x) => x.id !== item.id));
          wsListeners.current.forEach((fn) => {
            try { fn({ type: 'outbox:failed', chatId: item.chatId, localId: item.id }); } catch { /* listener */ }
          });
        }
      }
    } finally { flushingRef.current = false; }
  }, [api, token, me, beraAiChatId, persistOutbox, setBeraAiChatId]);
  const flushOutboxRef = useRef(null);
  const refreshStatusRef = useRef(null);
  refreshStatusRef.current = refreshStatus;
  flushOutboxRef.current = flushOutbox;

  const queueMessage = useCallback((item) => {
    persistOutbox(enqueueOutbox(outboxRef.current, { attempts: 0, createdAt: new Date().toISOString(), ...item }));
    setTimeout(() => flushOutboxRef.current?.(), 50);
  }, [persistOutbox]);

  // Connectivity: NetInfo drives the banner + auto-send on reconnect.
  useEffect(() => {
    const apply = (state) => {
      const isOn = !!state?.isConnected && state?.isInternetReachable !== false;
      setOnline(isOn);
      if (isOn) {
        setTimeout(() => flushOutboxRef.current?.(), 100);
        refreshChatsRef.current?.();
      }
    };
    NetInfo.fetch().then(apply).catch(() => {});
    const unsub = NetInfo.addEventListener(apply);
    const retry = setInterval(() => { if (outboxRef.current.length) flushOutboxRef.current?.(); }, 20000);
    return () => { unsub(); clearInterval(retry); };
  }, []);

  // Client keepalive: warm the server instance while the app is open.
  useEffect(() => {
    if (!token) return undefined;
    const ping = () => { api.get('/health').catch(() => {}); };
    const t = setInterval(ping, 4 * 60 * 1000);
    return () => clearInterval(t);
  }, [api, token]);

  useEffect(() => { if (token && me) flushOutbox(); }, [token, me, flushOutbox]);

  const activateAccount = useCallback((acc) => {
    setServerState(acc.server || DEFAULT_SERVER);
    setToken(acc.token);
    setMeState(acc.user || null);
    setChats([]);
    setStack([]);
    setTab('chats');
    setAddingAccount(false);
    AsyncStorage.multiSet([
      ['berachat.server', acc.server || DEFAULT_SERVER],
      ['berachat.token', acc.token],
      ['berachat.me', JSON.stringify(acc.user || null)],
    ]).catch(() => {});
    AsyncStorage.removeItem('berachat.chatsCache').catch(() => {});
  }, []);

  const logout = useCallback(() => {
    const remaining = accounts.filter(
      (a) => !(String(a.user?.id) === String(me?.id) && a.server === server),
    );
    setAccounts(remaining);
    AsyncStorage.setItem('berachat.accounts', JSON.stringify(remaining)).catch(() => {});
    if (remaining.length) { activateAccount(remaining[0]); return; }
    setToken(null); setMeState(null); setChats([]); setStack([]); setTab('chats');
    AsyncStorage.multiRemove(['berachat.token', 'berachat.me', 'berachat.chatsCache']).catch(() => {});
  }, [accounts, me, server, activateAccount]);

  useEffect(() => {
    if (!token) return;
    // One bootstrap request (me + chats + lists) instead of separate calls —
    // every request pays ~0.5s platform latency, so request count is speed.
    (async () => {
      try {
        const data = await api.get('/api/bootstrap');
        if (data.me?.id) setMe(data.me);
        const list = asArray(data, ['chats']);
        if (list.length) setChats(list);
        const ai = list.find((c) => c.type === 'dm' && (c.peer?.username === 'beraai'
          || (c.members || []).some((m) => (m.user || m)?.username === 'beraai')));
        if (ai?.id) setBeraAiChatId(ai.id);
      } catch (e) {
        if (/401|unauthor/i.test(e.message)) { logout(); return; }
        refreshChats(); // older server without bootstrap
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Status is cached; refresh it after startup settles, not in the first burst.
  useEffect(() => {
    const t = setTimeout(() => refreshStatus(), 3000);
    return () => clearTimeout(t);
  }, [refreshStatus]);

  // WebSocket: live messages, typing, presence, ticks, status — with reconnect.
  useEffect(() => {
    if (!token) return undefined;
    let closed = false;
    let retry;
    function connect() {
      const wsUrl = trimSlash(server).replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      ws.onmessage = (e) => {
        let ev;
        try { ev = JSON.parse(e.data); } catch { return; }
        wsListeners.current.forEach((fn) => { try { fn(ev); } catch { /* listener */ } });
        if (ev.type === 'typing' && ev.chatId && ev.userId) {
          if (ev.typing === false) {
            setTypingUsers((prev) => ({ ...prev, [ev.chatId]: (prev[ev.chatId] || []).filter((id) => id !== ev.userId) }));
            return;
          }
          setTypingUsers((prev) => ({ ...prev, [ev.chatId]: [...new Set([...(prev[ev.chatId] || []), ev.userId])] }));
          clearTimeout(typingTimers.current[`${ev.chatId}:${ev.userId}`]);
          typingTimers.current[`${ev.chatId}:${ev.userId}`] = setTimeout(() => {
            setTypingUsers((prev) => ({ ...prev, [ev.chatId]: (prev[ev.chatId] || []).filter((id) => id !== ev.userId) }));
          }, 3000);
        } else if (ev.type === 'presence' && ev.userId) {
          setPresence((prev) => ({
            ...prev,
            [ev.userId]: ev.online || ev.status === 'online'
              ? 'online'
              : { lastSeenAt: ev.lastSeenAt || null },
          }));
        } else if (ev.type === 'message:new') {
          const m = ev.message || ev;
          setChats((prev) => {
            const i = prev.findIndex((c) => String(c.id) === String(ev.chatId ?? m.chatId));
            if (i < 0) { refreshChats(); return prev; }
            const c = { ...prev[i], lastMessage: m, updatedAt: m.createdAt,
              unreadCount: m.senderId === meRef.current?.id ? (prev[i].unreadCount || 0) : (prev[i].unreadCount || 0) + 1 };
            return [c, ...prev.filter((_, j) => j !== i)];
          });
        } else if (['message:edit', 'message:delete'].includes(ev.type)) {
          refreshChatsDebounced();
        } else if (String(ev.type || '').startsWith('status')) {
          refreshStatus();
        }
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 3000); };
      ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
    }
    connect();
    return () => { closed = true; clearTimeout(retry); try { wsRef.current?.close(); } catch { /* ignore */ } };
  }, [token, server, refreshChats, refreshStatus]);

  const sendTyping = useCallback((chatId) => {
    const now = Date.now();
    if (now - lastTypingSent.current < 2000) return;
    lastTypingSent.current = now;
    try { wsRef.current?.send(JSON.stringify({ type: 'typing', chatId })); } catch { /* ignore */ }
  }, []);

  const push = useCallback((screen) => setStack((prev) => [...prev, screen]), []);
  const pop = useCallback(() => {
    setStack((prev) => prev.slice(0, -1));
  }, []);
  const replace = useCallback((screen) => setStack((prev) => [...prev.slice(0, -1), screen]), []);
  const popToRoot = useCallback(() => { setStack([]); }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length) { pop(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [stack.length, pop]);

  const openChat = useCallback((chat) => {
    if (!chat?.id) return;
    setChats((prev) => (prev.some((c) => String(c.id) === String(chat.id)) ? prev : [chat, ...prev]));
    setStack([{ name: 'chat', chat }]);
  }, []);

  const typingChats = useMemo(() => {
    const out = {};
    Object.entries(typingUsers).forEach(([chatId, users]) => {
      if (users.some((id) => id !== me?.id)) out[chatId] = true;
    });
    return out;
  }, [typingUsers, me]);

  const togglePinChat = useCallback(async (chat) => {
    const id = String(chat.id);
    const next = !(chat.pinned || pinnedIds.includes(id));
    setPinnedIds((prev) => {
      const updated = next ? [...new Set([...prev, id])] : prev.filter((x) => x !== id);
      AsyncStorage.setItem('berachat.pinnedChats', JSON.stringify(updated)).catch(() => {});
      return updated;
    });
    setChats((prev) => prev.map((c) => (String(c.id) === id ? { ...c, pinned: next } : c)));
    try { await api.post(`/api/chats/${chat.id}/pin`, { pinned: next }); } catch { /* kept on phone */ }
  }, [api, pinnedIds]);

  const toggleMuteChat = useCallback(async (chat) => {
    const next = !chat.muted;
    setChats((prev) => prev.map((c) => (String(c.id) === String(chat.id) ? { ...c, muted: next } : c)));
    try { await api.post(`/api/chats/${chat.id}/state`, { muted: next }); }
    catch { refreshChats(); }
  }, [api, refreshChats]);

  const archiveChat = useCallback(async (chat, archived = true) => {
    setChats((prev) => prev.map((c) => (String(c.id) === String(chat.id) ? { ...c, archived } : c)));
    try { await api.post(`/api/chats/${chat.id}/state`, { archived }); }
    catch { refreshChats(); }
  }, [api, refreshChats]);

  const toggleFavourite = useCallback(async (chat) => {
    const next = !chat.favourite;
    setChats((prev) => prev.map((c) => (String(c.id) === String(chat.id) ? { ...c, favourite: next } : c)));
    try { await api.post(`/api/chats/${chat.id}/favourite`, { favourite: next }); }
    catch { refreshChats(); }
  }, [api, refreshChats]);

  const readAllChats = useCallback(async () => {
    setChats((prev) => prev.map((c) => ({ ...c, unreadCount: 0 })));
    try { await api.post('/api/chats/read-all'); }
    catch { refreshChats(); }
  }, [api, refreshChats]);

  const blockUser = useCallback((user, after) => {
    Alert.alert('BeraChat', `Block ${user.name || user.username}? They won't be able to message you.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block', style: 'destructive',
        onPress: async () => {
          try {
            await api.post(`/api/users/${user.id}/block`, { blocked: true });
            await refreshChats();
            after?.();
          } catch (e) { alertError(e); }
        },
      },
    ]);
  }, [api, refreshChats]);

  const markStatusViewed = useCallback((item) => {
    setViewedStatusIds((prev) => {
      if (prev.includes(String(item.id))) return prev;
      const updated = [...prev, String(item.id)].slice(-300);
      AsyncStorage.setItem('berachat.viewedStatus', JSON.stringify(updated)).catch(() => {});
      return updated;
    });
    api.post(`/api/status/${item.id}/view`).catch(() => {});
  }, [api]);

  const setLocalStarred = useCallback((msg, starred) => {
    setLocalStarredState((prev) => {
      const updated = starred
        ? [...prev.filter((m) => m.id !== msg.id), { ...msg, starred: true }]
        : prev.filter((m) => m.id !== msg.id);
      AsyncStorage.setItem('berachat.localStarred', JSON.stringify(updated)).catch(() => {});
      return updated;
    });
  }, []);

  const postStatusFromCamera = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        push({ name: 'postStatus' });
        return;
      }
      const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.8 });
      if (res.canceled || !res.assets?.length) return;
      const a = res.assets[0];
      push({
        name: 'postStatus',
        initial: {
          uri: a.uri,
          mime: a.mimeType || (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
          type: a.type === 'video' ? 'video' : 'image',
        },
      });
    } catch {
      push({ name: 'postStatus' });
    }
  }, [push]);

  function onAuthed(newToken, user) {
    const acc = { token: newToken, user: user || me, server };
    setAccounts((prev) => {
      const next = [
        acc,
        ...prev.filter((a) => !(a.server === server
          && String(a.user?.id ?? a.user?.username) === String(acc.user?.id ?? acc.user?.username))),
      ];
      AsyncStorage.setItem('berachat.accounts', JSON.stringify(next)).catch(() => {});
      return next;
    });
    setToken(newToken);
    AsyncStorage.setItem('berachat.token', newToken).catch(() => {});
    AsyncStorage.removeItem('berachat.chatsCache').catch(() => {});
    setChats([]);
    if (user) setMeState(user);
    if (user) AsyncStorage.setItem('berachat.me', JSON.stringify(user)).catch(() => {});
    setAddingAccount(false);
    setStack([]);
    setTab('chats');
  }

  const statusUnread = statusData.groups.filter((g) => !g.viewed).length;

  const ctx = {
    api, me, setMe, chats, tab, setTab, push, pop, replace, popToRoot, openChat,
    refreshChats, refreshing, subscribeWs, typingUsers, typingChats, presence,
    sendTyping, pinnedIds, togglePinChat, toggleMuteChat, archiveChat, blockUser,
    statusData, refreshStatus, statusUnread, viewedStatusIds, markStatusViewed,
    localStarred, setLocalStarred, postStatusFromCamera, logout, server, setServer,
    prefs, setPref, accounts, onAuthed,
    switchAccount: activateAccount,
    addAccount: () => setAddingAccount(true),
    toggleFavourite, readAllChats, online, outbox, outboxRef, queueMessage, beraAiChatId, setBeraAiChatId,
  };

  if (!booted) {
    return (
      <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator color={C.accent} size="large" />
      </View>
    );
  }

  const top = stack[stack.length - 1];

  return (
    <View style={s.root}>
      <StatusBar style={C.bg === LIGHT.bg ? 'dark' : 'light'} backgroundColor={C.bg} />
      {token && me && (!online || outbox.length > 0) && (
        <View style={{ backgroundColor: C.raised, paddingVertical: 6, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name={online ? 'sync-outline' : 'cloud-offline-outline'} size={15} color={C.muted} />
          <Text style={{ color: C.muted, fontSize: 12.5 }}>
            {!online
              ? `You're offline${outbox.length ? ` · ${outbox.length} message${outbox.length > 1 ? 's' : ''} will send when you reconnect` : ' · chats are saved on this phone'}`
              : `Sending ${outbox.length} queued message${outbox.length > 1 ? 's' : ''}…`}
          </Text>
        </View>
      )}
      {addingAccount ? (
        <AuthScreen server={server} setServer={setServer} onAuthed={onAuthed}
          onCancel={() => setAddingAccount(false)} />
      ) : !token || !me ? (
        <AuthScreen server={server} setServer={setServer} onAuthed={onAuthed} />
      ) : top ? (
        <ErrorBoundary key={top.name + String(top.chat?.id || '')}>
        {top.name === 'chat' ? (
          <ConversationScreen key={String(top.chat.id)} ctx={ctx} pop={pop} chat={top.chat} />
        ) : top.name === 'info' ? (
          <InfoScreen ctx={ctx} pop={pop} chat={top.chat} />
        ) : top.name === 'newChat' ? (
          <NewChatScreen ctx={ctx} pop={pop} />
        ) : top.name === 'contactSettings' ? (
          <ContactSettingsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'newContact' ? (
          <NewContactScreen ctx={ctx} pop={pop} />
        ) : top.name === 'contacts' ? (
          <ContactsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'newGroup' ? (
          <NewGroupScreen ctx={ctx} pop={pop} />
        ) : top.name === 'newChannel' ? (
          <NewChannelScreen ctx={ctx} pop={pop} />
        ) : top.name === 'newBroadcast' ? (
          <NewBroadcastScreen ctx={ctx} pop={pop} />
        ) : top.name === 'broadcast' ? (
          <BroadcastScreen ctx={ctx} pop={pop} broadcast={top.broadcast} />
        ) : top.name === 'postStatus' ? (
          <PostStatusScreen ctx={ctx} pop={pop} initial={top.initial} />
        ) : top.name === 'exploreChannels' ? (
          <ExploreChannelsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'editProfile' ? (
          <EditProfileScreen ctx={ctx} pop={pop} />
        ) : top.name === 'privacy' ? (
          <PrivacyScreen ctx={ctx} pop={pop} />
        ) : top.name === 'starred' ? (
          <StarredScreen ctx={ctx} pop={pop} />
        ) : top.name === 'notifications' ? (
          <ToggleSettingsScreen ctx={ctx} pop={pop} kind="notifications" />
        ) : top.name === 'chatSettings' ? (
          <ToggleSettingsScreen ctx={ctx} pop={pop} kind="chats" />
        ) : top.name === 'archived' ? (
          <ArchivedScreen ctx={ctx} pop={pop} />
        ) : top.name === 'broadcasts' ? (
          <BroadcastsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'newCommunity' ? (
          <NewCommunityScreen ctx={ctx} pop={pop} />
        ) : top.name === 'community' ? (
          <CommunityDetailScreen key={String(top.community.id)} ctx={ctx} pop={pop} community={top.community} />
        ) : top.name === 'account' ? (
          <AccountScreen ctx={ctx} pop={pop} />
        ) : top.name === 'lists' ? (
          <ListsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'appearance' ? (
          <AppearanceScreen ctx={ctx} pop={pop} />
        ) : top.name === 'events' ? (
          <EventsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'storage' ? (
          <StorageScreen ctx={ctx} pop={pop} />
        ) : top.name === 'accessibility' ? (
          <AccessibilityScreen ctx={ctx} pop={pop} />
        ) : top.name === 'language' ? (
          <LanguageScreen ctx={ctx} pop={pop} />
        ) : top.name === 'help' ? (
          <HelpScreen ctx={ctx} pop={pop} />
        ) : top.name === 'subscriptions' ? (
          <SubscriptionsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'linkedDevices' ? (
          <LinkedDevicesScreen ctx={ctx} pop={pop} />
        ) : top.name === 'bots' ? (
          <BotsScreen ctx={ctx} pop={pop} />
        ) : top.name === 'you' ? (
          <YouTab ctx={ctx} pop={pop} />
        ) : top.name === 'qr' ? (
          <QrScreen ctx={ctx} pop={pop} />
        ) : top.name === 'scanQr' ? (
          <ScanQrScreen ctx={ctx} pop={pop} />
        ) : null}
        </ErrorBoundary>
      ) : (
        <>
          <ErrorBoundary key={tab}>
            {tab === 'chats' && <ChatsTab ctx={ctx} />}
            {tab === 'updates' && <UpdatesTab ctx={ctx} />}
            {tab === 'communities' && <CommunitiesTab ctx={ctx} />}
            {tab === 'calls' && <CallsTab ctx={ctx} />}
          </ErrorBoundary>
          <BottomNav ctx={ctx} />
        </>
      )}
    </View>
  );
}

/* ---------------- styles (reference measurements, dp/sp) ---------------- */
function makeStyles() {
  return StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingTop: TOP_INSET },
  mainHeader: {
    height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingLeft: 16, paddingRight: 6, backgroundColor: C.bg,
  },
  mainTitle: { color: C.text, fontSize: 22, fontWeight: '700', letterSpacing: 0 },
  screenHeader: {
    minHeight: 56, flexDirection: 'row', alignItems: 'center',
    paddingLeft: 10, paddingRight: 6, paddingVertical: 6, backgroundColor: C.bg,
  },
  screenTitle: { color: C.text, fontSize: 20, fontWeight: '500', letterSpacing: 0 },
  screenSub: { color: C.muted, fontSize: 13 },
  searchPill: {
    height: 47, borderRadius: 24, backgroundColor: C.searchFill, marginVertical: 4,
    flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, gap: 10,
  },
  searchInput: { flex: 1, color: C.text, fontSize: 16, lineHeight: 21, paddingVertical: 0 },
  chip: {
    height: 32, borderRadius: 16, backgroundColor: 'transparent',
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(134,150,160,0.4)',
    paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center',
  },
  chipActive: { backgroundColor: C.chipActive, borderColor: 'transparent' },
  chipText: { color: C.muted, fontSize: 14, fontWeight: '500' },
  sectionLabel: {
    color: C.muted, fontSize: 14, fontWeight: '500',
    paddingHorizontal: 16, marginTop: 18, marginBottom: 6,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', minHeight: 72,
    paddingLeft: 12, paddingRight: 14, paddingVertical: 8,
  },
  rowBody: { flex: 1, marginLeft: 14, justifyContent: 'center', minHeight: 56 },
  rowDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider, paddingBottom: 4 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowTitle: { color: C.text, fontSize: 17, fontWeight: '500', lineHeight: 22, letterSpacing: 0, flexShrink: 1 },
  rowTime: { color: C.muted, fontSize: 12, lineHeight: 16 },
  rowPreview: { color: C.muted, fontSize: 14, lineHeight: 19, letterSpacing: 0, flexShrink: 1 },
  badge: {
    backgroundColor: C.bright, borderRadius: 10, minWidth: 20, height: 20,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, marginLeft: 6,
  },
  badgeText: { color: '#0B141A', fontSize: 12, fontWeight: '700' },
  plusBadge: {
    position: 'absolute', right: -2, bottom: -2, width: 22, height: 22, borderRadius: 11,
    backgroundColor: C.bright, alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: C.bg,
  },
  fab: {
    position: 'absolute', right: 16, bottom: 20, width: 56, height: 56, borderRadius: 16,
    backgroundColor: C.bright, alignItems: 'center', justifyContent: 'center', elevation: 6,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
  },
  fabSecondary: { backgroundColor: C.raised },
  fabSecondaryWrap: {
    position: 'absolute', right: 22, bottom: 88, width: 44, height: 44, borderRadius: 14,
    backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', elevation: 4,
  },
  roundBtn: { width: 49, height: 49, borderRadius: 24.5, alignItems: 'center', justifyContent: 'center' },
  bottomNav: {
    height: 64, flexDirection: 'row', backgroundColor: C.bg,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider, paddingBottom: 4,
  },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  navPill: {
    width: 64, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
  },
  navLabel: { color: C.text, fontSize: 12, lineHeight: 16 },
  navBadge: {
    position: 'absolute', top: -2, right: 6, backgroundColor: C.bright, borderRadius: 9,
    minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
  },
  navBadgeText: { color: '#0B141A', fontSize: 11, fontWeight: '700' },
  menuCard: {
    position: 'absolute', top: TOP_INSET + 6, right: 8, width: 194,
    backgroundColor: C.surface, borderRadius: 12, paddingVertical: 8, elevation: 8,
    shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
  },
  menuRow: { paddingHorizontal: 18, paddingVertical: 13 },
  menuText: { color: C.text, fontSize: 16 },
  empty: { alignItems: 'center', padding: 36, gap: 10 },
  emptyTitle: { color: C.text, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  hint: { color: C.muted, fontSize: 14, lineHeight: 20, marginBottom: 10 },
  hintCenter: { color: C.muted, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  label: { color: C.accent, fontSize: 13.5, fontWeight: '600', marginBottom: 2, marginTop: 14 },
  field: {
    backgroundColor: C.raised, color: C.text, borderRadius: 10, paddingHorizontal: 14,
    paddingVertical: 13, fontSize: 16, marginBottom: 12, width: '100%',
  },
  underlineField: {
    color: C.text, fontSize: 16, paddingVertical: 8, marginBottom: 6,
    borderBottomWidth: 1.5, borderBottomColor: C.accent,
  },
  primaryBtn: {
    backgroundColor: C.bright, borderRadius: 20, height: 40, alignItems: 'center',
    justifyContent: 'center', marginVertical: 8, paddingHorizontal: 24,
  },
  primaryBtnText: { color: '#0B1014', fontSize: 16, fontWeight: '600' },
  link: { color: C.accent, fontSize: 15, marginTop: 14, textAlign: 'center' },
  authWrap: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  logoBubble: {
    width: 88, height: 88, borderRadius: 44, backgroundColor: C.accent,
    alignItems: 'center', justifyContent: 'center', marginBottom: 16,
  },
  logoB: { color: '#0B141A', fontSize: 48, fontWeight: '700' },
  appName: { color: C.text, fontSize: 32, fontWeight: '700' },
  authSub: { color: C.muted, fontSize: 16, marginVertical: 18 },
  settingsRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 72,
    paddingHorizontal: 20, paddingVertical: 8,
  },
  settingsTitle: { color: C.text, fontSize: 16.5 },
  dateChipWrap: { alignItems: 'center', marginVertical: 10 },
  dateChip: {
    backgroundColor: C.raised, color: C.muted, fontSize: 12.5, fontWeight: '500',
    paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8, overflow: 'hidden',
  },
  pinnedBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.surface,
    paddingHorizontal: 14, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider,
  },
  bubbleWrap: { paddingHorizontal: 2 },
  bubble: {
    borderRadius: 8, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 6,
    elevation: 1, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 1.5,
    shadowOffset: { width: 0, height: 1 },
  },
  senderName: { fontSize: 13, fontWeight: '700', marginBottom: 2 },
  msgText: { color: C.text, fontSize: 16, lineHeight: 21 },
  msgImage: { width: 248, height: 248, borderRadius: 6 },
  metaRow: { flexDirection: 'row', alignSelf: 'flex-end', alignItems: 'center', gap: 3, marginTop: 1, marginLeft: 14 },
  meta: { color: 'rgba(233,237,239,0.65)', fontSize: 11 },
  quote: {
    backgroundColor: 'rgba(0,0,0,0.22)', borderLeftWidth: 4, borderLeftColor: C.accent,
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, marginBottom: 4, minWidth: 160,
  },
  quoteName: { color: C.accent, fontSize: 13, fontWeight: '700' },
  quoteBody: { color: C.muted, fontSize: 13.5 },
  reactPill: {
    backgroundColor: C.raised, borderRadius: 12, paddingHorizontal: 7, paddingVertical: 2,
    marginTop: -7, borderWidth: 1.5, borderColor: C.bg, zIndex: 2,
  },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 232, paddingVertical: 2 },
  voiceBars: { flexDirection: 'row', alignItems: 'center', gap: 2, flex: 1 },
  replyBar: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.surface,
    marginHorizontal: 8, marginTop: 6, borderRadius: 12, padding: 10, gap: 8,
    borderLeftWidth: 4, borderLeftColor: C.accent,
  },
  composer: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 6, paddingVertical: 6, gap: 6 },
  composerBox: {
    flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: C.raised,
    borderRadius: 24, minHeight: 47, paddingLeft: 10, paddingRight: 8, paddingVertical: 4,
  },
  composerInput: { flex: 1, color: C.text, fontSize: 16, maxHeight: 120, paddingVertical: 6, paddingHorizontal: 4 },
  sendBtn: {
    width: 47, height: 47, borderRadius: 23.5, backgroundColor: C.bright,
    alignItems: 'center', justifyContent: 'center',
  },
  channelNote: {
    backgroundColor: C.surface, margin: 14, borderRadius: 12, padding: 14, alignItems: 'center',
  },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', paddingHorizontal: 28 },
  reactRow: {
    flexDirection: 'row', justifyContent: 'space-between', backgroundColor: C.raised,
    borderRadius: 28, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 10,
  },
  actionSheet: { backgroundColor: C.raised, borderRadius: 16, paddingVertical: 8, paddingHorizontal: 6 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 12, paddingVertical: 13 },
  actionText: { color: C.text, fontSize: 16 },
  });
}
let s = makeStyles();
