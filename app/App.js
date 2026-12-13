// BeraChat — WhatsApp-style messaging, own branding. Plain JS, state-based navigation.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, KeyboardAvoidingView, Modal,
  Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { Share } from 'react-native';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioPlayer, useAudioRecorder } from 'expo-audio';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

const C = {
  header: '#075E54', surface: '#111B21', accent: '#25D366', out: '#005C4B',
  inc: '#202C33', bg: '#0B141A', text: '#E9EDEF', muted: '#8696A0',
  divider: '#222D34', input: '#2A3942', blue: '#53BDEB', danger: '#F15C6D',
};
const DEFAULT_SERVER = 'https://berahost-fbeiqtj7.manus.space/web/site-5013b0359df25b';
const LEGACY_SERVERS = ['https://berachat-beratech.manus.space'];
const REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];

// ---------- helpers ----------
const trimSlash = (s) => (s || '').trim().replace(/\/+$/, '');
const asArray = (data, keys) => {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  return [];
};
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  const hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}
const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
function chatTitle(chat, me) {
  if (!chat) return '';
  if (chat.name) return chat.name;
  if (chat.otherUser) return chat.otherUser.name || chat.otherUser.username || 'Chat';
  const other = (chat.members || []).find((m) => (m.id || m.userId) !== me?.id);
  const u = other?.user || other;
  return u?.name || u?.username || 'Chat';
}
function lastPreview(chat) {
  const m = chat.lastMessage;
  if (!m) return chat.description || '';
  if (m.deleted) return 'This message was deleted';
  if (m.type === 'image') return '📷 Photo';
  if (m.type === 'audio') return '🎤 Voice message';
  return m.body || '';
}
const AV_COLORS = ['#00A884', '#7C4DFF', '#FF7043', '#29B6F6', '#EC407A', '#9CCC65', '#FFCA28', '#26A69A'];
function Avatar({ name, size = 48, uri }) {
  if (uri) return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />;
  const label = (name || '?').trim();
  const initials = label.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
  let h = 0; for (const ch of label) h = (h * 31 + ch.charCodeAt(0)) % AV_COLORS.length;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: AV_COLORS[h], alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.38 }}>{initials}</Text>
    </View>
  );
}

// ---------- API ----------
function makeApi(server, token) {
  const base = trimSlash(server);
  async function req(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `Request failed (${res.status})`);
    return data;
  }
  return {
    get: (p) => req('GET', p), post: (p, b) => req('POST', p, b ?? {}),
    patch: (p, b) => req('PATCH', p, b), del: (p) => req('DELETE', p),
    abs: (url) => (!url ? url : url.startsWith('http') ? url : base + (url.startsWith('/') ? url : '/' + url)),
    async upload(uri, mime) {
      const blob = await (await fetch(uri)).blob();
      const res = await fetch(base + '/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': mime || 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || `Upload failed (${res.status})`);
      return data.url;
    },
  };
}

// ---------- Auth ----------
function AuthScreen({ server, setServer, onAuthed }) {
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
        ? await api.post('/api/register', { username: username.trim(), password, phone: phone.trim(), name: name.trim() || username.trim() })
        : await api.post('/api/login', { username: username.trim(), password });
      if (!data.token) throw new Error('Server did not return a token.');
      onAuthed(data.token, data.user || null);
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setBusy(false); }
  }

  return (
    <ScrollView contentContainerStyle={s.authWrap} keyboardShouldPersistTaps="handled">
      <Pressable onLongPress={() => setShowServer(!showServer)} delayLongPress={800}><View style={s.logoBubble}><Text style={s.logoB}>B</Text></View></Pressable>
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
        {busy ? <ActivityIndicator color="#0B141A" /> : <Text style={s.primaryBtnText}>{mode === 'login' ? 'Log in' : 'Register'}</Text>}
      </Pressable>
      <Pressable onPress={() => setMode(mode === 'login' ? 'register' : 'login')}>
        <Text style={s.link}>{mode === 'login' ? "New here? Create an account" : 'Already have an account? Log in'}</Text>
      </Pressable>
      {showServer && (
        <View style={{ width: '100%' }}>
          <Text style={s.hint}>BeraChat server URL (saved on this phone):</Text>
          <TextInput style={s.field} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} placeholder={DEFAULT_SERVER} placeholderTextColor={C.muted} />
        </View>
      )}
    </ScrollView>
  );
}

// ---------- Chat list / tabs ----------
function Header({ title, subtitle, onBack, right }) {
  return (
    <View style={s.header}>
      {onBack && (
        <Pressable onPress={onBack} hitSlop={10} style={{ marginRight: 4 }}>
          <Ionicons name="arrow-back" size={24} color={C.text} />
        </Pressable>
      )}
      <View style={{ flex: 1 }}>
        <Text style={s.headerTitle} numberOfLines={1}>{title}</Text>
        {!!subtitle && <Text style={s.headerSub} numberOfLines={1}>{subtitle}</Text>}
      </View>
      {right}
    </View>
  );
}

function ChatRow({ chat, me, typing, onPress }) {
  const title = chatTitle(chat, me);
  const unread = chat.unreadCount || 0;
  return (
    <Pressable style={s.row} onPress={onPress}>
      <Avatar name={title} uri={chat.avatarUrl || chat.otherUser?.avatarUrl} />
      <View style={{ flex: 1, marginLeft: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider, paddingBottom: 12 }}>
        <View style={s.rowTop}>
          <Text style={s.rowTitle} numberOfLines={1}>
            {chat.type === 'group' ? '👥 ' : chat.type === 'channel' ? '📣 ' : ''}{title}
          </Text>
          <Text style={[s.rowTime, unread > 0 && { color: C.accent, fontWeight: '700' }]}>
            {fmtTime(chat.lastMessage?.createdAt || chat.updatedAt)}
          </Text>
        </View>
        <View style={s.rowTop}>
          <Text style={[s.rowPreview, typing && { color: C.accent }]} numberOfLines={1}>
            {typing ? 'typing…' : lastPreview(chat)}
          </Text>
          {unread > 0 && (
            <View style={s.badge}><Text style={s.badgeText}>{unread > 99 ? '99+' : unread}</Text></View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

function HomeScreen({ api, me, chats, typingChats, onOpenChat, onNavigate, onRefresh, refreshing }) {
  const [tab, setTab] = useState('chats');
  const [query, setQuery] = useState('');
  const list = chats.filter((c) => (tab === 'channels' ? c.type === 'channel' : c.type !== 'channel'))
    .filter((c) => !query || chatTitle(c, me).toLowerCase().includes(query.toLowerCase()));

  return (
    <View style={{ flex: 1 }}>
      <Header
        title="BeraChat"
        right={(
          <View style={{ flexDirection: 'row', gap: 18 }}>
            <Pressable onPress={() => onNavigate('contacts')} hitSlop={8}><Ionicons name="people-outline" size={23} color={C.text} /></Pressable>
            <Pressable onPress={() => onNavigate('profile')} hitSlop={8}><Ionicons name="ellipsis-vertical" size={22} color={C.text} /></Pressable>
          </View>
        )}
      />
      <View style={s.tabs}>
        {[['chats', 'Chats'], ['channels', 'Channels'], ['status', 'Status'], ['calls', 'Calls']].map(([key, label]) => (
          <Pressable key={key} style={[s.tab, tab === key && s.tabActive]} onPress={() => setTab(key)}>
            <Text style={[s.tabText, tab === key && { color: C.accent }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {(tab === 'chats' || tab === 'channels') && (
        <View style={s.searchWrap}>
          <Ionicons name="search" size={18} color={C.muted} />
          <TextInput style={s.searchInput} placeholder="Search chats" placeholderTextColor={C.muted} value={query} onChangeText={setQuery} />
        </View>
      )}
      {tab === 'status' || tab === 'calls' ? (
        <View style={s.empty}>
          <MaterialCommunityIcons name={tab === 'status' ? 'circle-slice-8' : 'phone-outline'} size={56} color={C.muted} />
          <Text style={s.emptyTitle}>{tab === 'status' ? 'Status' : 'Calls'} — coming soon</Text>
          <Text style={s.hint}>Not built yet in this version. Chats, groups and channels work now.</Text>
        </View>
      ) : (
        <FlatList
          data={list}
          keyExtractor={(c) => String(c.id)}
          refreshing={refreshing}
          onRefresh={onRefresh}
          renderItem={({ item }) => (
            <ChatRow chat={item} me={me} typing={!!typingChats[item.id]} onPress={() => onOpenChat(item)} />
          )}
          ListEmptyComponent={(
            <View style={s.empty}>
              <Text style={s.emptyTitle}>{tab === 'channels' ? 'No channels yet' : 'No chats yet'}</Text>
              <Text style={s.hint}>Tap the green button to start.</Text>
            </View>
          )}
        />
      )}
      {(tab === 'chats' || tab === 'channels') && (
        <Pressable style={s.fab} onPress={() => onNavigate(tab === 'channels' ? 'newChannel' : 'newChat')}>
          <MaterialCommunityIcons name={tab === 'channels' ? 'bullhorn' : 'message-text'} size={26} color="#0B141A" />
        </Pressable>
      )}
    </View>
  );
}

// ---------- New chat / group / channel / contacts ----------
function UserRow({ user, selected, onPress, subtitle }) {
  return (
    <Pressable style={s.row} onPress={onPress}>
      <Avatar name={user.name || user.username} uri={user.avatarUrl} />
      <View style={{ flex: 1, marginLeft: 12 }}>
        <Text style={s.rowTitle}>{user.name || user.username}</Text>
        <Text style={s.rowPreview} numberOfLines={1}>{subtitle || `@${user.username}${user.about ? ' · ' + user.about : ''}`}</Text>
      </View>
      {selected !== undefined && (
        <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={selected ? C.accent : C.muted} />
      )}
    </Pressable>
  );
}

function useUserSearch(api) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      try { setResults(asArray(await api.get(`/api/users/search?q=${encodeURIComponent(q.trim())}`), ['users', 'results'])); }
      catch { setResults([]); } finally { setBusy(false); }
    }, 350);
    return () => clearTimeout(t);
  }, [q, api]);
  return { q, setQ, results, busy };
}

function NewChatScreen({ api, onBack, onOpenChat, onNavigate }) {
  const { q, setQ, results, busy } = useUserSearch(api);
  async function start(user) {
    try {
      const data = await api.post('/api/chats', { userId: user.id });
      onOpenChat(data.chat || data);
    } catch (e) { Alert.alert('BeraChat', e.message); }
  }
  return (
    <View style={{ flex: 1 }}>
      <Header title="New chat" onBack={onBack} />
      <Pressable style={s.row} onPress={() => onNavigate('newGroup')}>
        <View style={[s.roundBtn, { backgroundColor: C.accent }]}><Ionicons name="people" size={22} color="#0B141A" /></View>
        <Text style={[s.rowTitle, { marginLeft: 12 }]}>New group</Text>
      </Pressable>
      <Pressable style={s.row} onPress={() => onNavigate('newChannel')}>
        <View style={[s.roundBtn, { backgroundColor: C.accent }]}><MaterialCommunityIcons name="bullhorn" size={22} color="#0B141A" /></View>
        <Text style={[s.rowTitle, { marginLeft: 12 }]}>New channel</Text>
      </Pressable>
      <Pressable style={s.row} onPress={() => onNavigate('contacts')}>
        <View style={[s.roundBtn, { backgroundColor: C.accent }]}><Ionicons name="person-add" size={20} color="#0B141A" /></View>
        <Text style={[s.rowTitle, { marginLeft: 12 }]}>Find contacts by phone number</Text>
      </Pressable>
      <View style={s.searchWrap}>
        <Ionicons name="search" size={18} color={C.muted} />
        <TextInput style={s.searchInput} placeholder="Search by username" placeholderTextColor={C.muted} value={q} onChangeText={setQ} autoCapitalize="none" autoFocus />
        {busy && <ActivityIndicator color={C.accent} size="small" />}
      </View>
      <FlatList data={results} keyExtractor={(u) => String(u.id)} renderItem={({ item }) => <UserRow user={item} onPress={() => start(item)} />}
        ListEmptyComponent={q.trim().length >= 2 && !busy ? <Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>No BeraChat user found for “{q.trim()}”.</Text> : null} />
    </View>
  );
}

function NewGroupScreen({ api, onBack, onOpenChat }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState({});
  const { q, setQ, results, busy } = useUserSearch(api);
  const memberIds = Object.keys(picked);
  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the group a name.');
    if (!memberIds.length) return Alert.alert('BeraChat', 'Pick at least one member.');
    try {
      const data = await api.post('/api/groups', { name: name.trim(), memberIds });
      onOpenChat(data.chat || data.group || data);
    } catch (e) { Alert.alert('BeraChat', e.message); }
  }
  return (
    <View style={{ flex: 1 }}>
      <Header title="New group" subtitle={memberIds.length ? `${memberIds.length} selected` : 'Add members'} onBack={onBack}
        right={<Pressable onPress={create} hitSlop={8}><Text style={{ color: C.accent, fontWeight: '700', fontSize: 16 }}>Create</Text></Pressable>} />
      <TextInput style={[s.field, { margin: 14 }]} placeholder="Group name" placeholderTextColor={C.muted} value={name} onChangeText={setName} />
      <View style={s.searchWrap}>
        <Ionicons name="search" size={18} color={C.muted} />
        <TextInput style={s.searchInput} placeholder="Search members by username" placeholderTextColor={C.muted} value={q} onChangeText={setQ} autoCapitalize="none" />
        {busy && <ActivityIndicator color={C.accent} size="small" />}
      </View>
      <FlatList data={results} keyExtractor={(u) => String(u.id)}
        renderItem={({ item }) => (
          <UserRow user={item} selected={!!picked[item.id]}
            onPress={() => setPicked((p) => { const n = { ...p }; if (n[item.id]) delete n[item.id]; else n[item.id] = item; return n; })} />
        )} />
    </View>
  );
}

function NewChannelScreen({ api, onBack, onOpenChat }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    if (!name.trim()) return Alert.alert('BeraChat', 'Give the channel a name.');
    setBusy(true);
    try {
      const data = await api.post('/api/channels', { name: name.trim(), description: description.trim() });
      onOpenChat(data.chat || data.channel || data);
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setBusy(false); }
  }
  return (
    <View style={{ flex: 1 }}>
      <Header title="New channel" onBack={onBack} />
      <View style={{ padding: 16 }}>
        <Text style={s.hint}>Only you (the admin) can post. Anyone can join and read.</Text>
        <TextInput style={s.field} placeholder="Channel name" placeholderTextColor={C.muted} value={name} onChangeText={setName} />
        <TextInput style={[s.field, { minHeight: 80, textAlignVertical: 'top' }]} placeholder="Description (optional)" placeholderTextColor={C.muted} value={description} onChangeText={setDescription} multiline />
        <Pressable style={s.primaryBtn} onPress={create} disabled={busy}>
          {busy ? <ActivityIndicator color="#0B141A" /> : <Text style={s.primaryBtnText}>Create channel</Text>}
        </Pressable>
      </View>
    </View>
  );
}

function ContactsScreen({ api, onBack, onOpenChat }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  async function discover() {
    const phones = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
    if (!phones.length) return Alert.alert('BeraChat', 'Paste at least one phone number.');
    setBusy(true);
    try {
      const data = await api.post('/api/contacts/discover', { phones });
      setFound(asArray(data, ['users', 'matches', 'contacts', 'found']));
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setBusy(false); }
  }
  async function start(user) {
    try {
      const data = await api.post('/api/chats', { userId: user.id });
      onOpenChat(data.chat || data);
    } catch (e) { Alert.alert('BeraChat', e.message); }
  }
  return (
    <View style={{ flex: 1 }}>
      <Header title="Find contacts" onBack={onBack} />
      <View style={{ padding: 16, paddingBottom: 4 }}>
        <Text style={s.hint}>
          Paste phone numbers (one per line, or separated by commas) to see who is on BeraChat.
          Reading your phone's address book directly is not in this version yet — manual paste only.
        </Text>
        <TextInput style={[s.field, { minHeight: 110, textAlignVertical: 'top' }]} placeholder={'0712345678\n+254722000000'}
          placeholderTextColor={C.muted} value={text} onChangeText={setText} multiline keyboardType="phone-pad" />
        <Pressable style={s.primaryBtn} onPress={discover} disabled={busy}>
          {busy ? <ActivityIndicator color="#0B141A" /> : <Text style={s.primaryBtnText}>Check who's on BeraChat</Text>}
        </Pressable>
      </View>
      {found !== null && (
        <FlatList data={found} keyExtractor={(u, i) => String(u.id ?? i)}
          renderItem={({ item }) => <UserRow user={item} subtitle={item.phone ? `${item.phone} · @${item.username}` : undefined} onPress={() => start(item)} />}
          ListEmptyComponent={<Text style={[s.hint, { textAlign: 'center', marginTop: 24 }]}>None of those numbers are on BeraChat yet.</Text>} />
      )}
    </View>
  );
}

// ---------- Conversation ----------
function Ticks({ msg }) {
  const st = msg.status || (msg.readBy?.length ? 'read' : 'delivered');
  if (st === 'read') return <Text style={[s.tick, { color: C.blue }]}>✓✓</Text>;
  if (st === 'delivered') return <Text style={s.tick}>✓✓</Text>;
  return <Text style={s.tick}>✓</Text>;
}

function VoiceNote({ uri, mine }) {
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
      else { if (player.currentTime > 0 && player.duration && player.currentTime >= player.duration) await player.seekTo(0); player.play(); setPlaying(true); }
    } catch (e) { Alert.alert('BeraChat', `Could not play voice note: ${e.message}`); }
  }
  return (
    <Pressable style={s.voiceRow} onPress={toggle}>
      <Ionicons name={playing ? 'pause-circle' : 'play-circle'} size={36} color={mine ? '#D9FDD3' : C.accent} />
      <View style={s.voiceBars}>
        {[10, 18, 8, 22, 14, 26, 12, 20, 9, 16, 24, 11, 18, 8, 14].map((h, i) => (
          <View key={i} style={{ width: 3, height: h, borderRadius: 2, backgroundColor: mine ? '#A7C4BC' : C.muted }} />
        ))}
      </View>
      <MaterialCommunityIcons name="microphone" size={18} color={C.muted} />
    </Pressable>
  );
}

function Bubble({ msg, me, api, showSender, onLongPress }) {
  const mine = msg.senderId === me.id || msg.sender?.id === me.id;
  const reactions = msg.reactions || [];
  const counts = {};
  reactions.forEach((r) => { counts[r.emoji] = (counts[r.emoji] || 0) + 1; });
  return (
    <View style={[s.bubbleWrap, mine ? { alignItems: 'flex-end' } : { alignItems: 'flex-start' }]}>
      <Pressable onLongPress={() => onLongPress(msg)} delayLongPress={300}
        style={[s.bubble, { backgroundColor: mine ? C.out : C.inc, borderTopRightRadius: mine ? 2 : 10, borderTopLeftRadius: mine ? 10 : 2 }]}>
        {showSender && !mine && !!msg.sender?.name && <Text style={s.senderName}>{msg.sender.name}</Text>}
        {!!msg.replyTo && (
          <View style={s.quote}>
            <Text style={s.quoteName}>{msg.replyTo.sender?.name || 'Message'}</Text>
            <Text style={s.quoteBody} numberOfLines={2}>
              {msg.replyTo.deleted ? 'This message was deleted' : msg.replyTo.type === 'image' ? '📷 Photo' : msg.replyTo.type === 'audio' ? '🎤 Voice message' : msg.replyTo.body}
            </Text>
          </View>
        )}
        {msg.deleted ? (
          <Text style={[s.msgText, { fontStyle: 'italic', color: C.muted }]}>🚫 This message was deleted</Text>
        ) : msg.type === 'image' && msg.mediaUrl ? (
          <>
            <Image source={{ uri: api.abs(msg.mediaUrl) }} style={s.msgImage} resizeMode="cover" />
            {!!msg.body && <Text style={s.msgText}>{msg.body}</Text>}
          </>
        ) : msg.type === 'audio' && msg.mediaUrl ? (
          <VoiceNote uri={api.abs(msg.mediaUrl)} mine={mine} />
        ) : (
          <Text style={s.msgText}>{msg.body}</Text>
        )}
        <View style={s.metaRow}>
          {!!msg.edited && !msg.deleted && <Text style={s.meta}>edited</Text>}
          <Text style={s.meta}>{fmtClock(msg.createdAt)}</Text>
          {mine && !msg.deleted && <Ticks msg={msg} />}
        </View>
      </Pressable>
      {Object.keys(counts).length > 0 && (
        <View style={[s.reactPill, mine ? { marginRight: 6 } : { marginLeft: 6 }]}>
          <Text style={{ fontSize: 13 }}>{Object.entries(counts).map(([e, n]) => (n > 1 ? `${e} ${n}` : e)).join(' ')}</Text>
        </View>
      )}
    </View>
  );
}

function ConversationScreen({ api, me, chat, wsEvent, typingUsers, presence, sendTyping, onBack, onChatUpdated }) {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [joined, setJoined] = useState(chat.isMember !== false);
  const listRef = useRef(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const isChannel = chat.type === 'channel';
  const isAdmin = chat.myRole === 'admin' || chat.ownerId === me.id || chat.adminId === me.id;
  const canPost = joined && (!isChannel || isAdmin);
  const typing = (typingUsers[chat.id] || []).filter((id) => id !== me.id);
  const otherId = chat.otherUser?.id;
  const subtitle = typing.length ? 'typing…'
    : isChannel ? (chat.description || 'Channel')
    : chat.type === 'group' ? `${chat.members?.length || ''} members`.trim()
    : presence[otherId] === 'online' || presence[otherId] === true ? 'online' : '';

  const markRead = useCallback(() => { api.post(`/api/chats/${chat.id}/read`).catch(() => {}); }, [api, chat.id]);

  useEffect(() => {
    (async () => {
      try {
        const data = await api.get(`/api/chats/${chat.id}/messages`);
        setMessages(asArray(data, ['messages']));
        markRead();
      } catch (e) { Alert.alert('BeraChat', e.message); } finally { setLoading(false); }
    })();
  }, [api, chat.id, markRead]);

  // Live events for this chat
  useEffect(() => {
    if (!wsEvent) return;
    const ev = wsEvent.event;
    const m = ev.message || ev;
    if (ev.type === 'message:new' && String(m.chatId) === String(chat.id)) {
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      if (m.senderId !== me.id) markRead();
    } else if (ev.type === 'message:edit' && String(m.chatId ?? chat.id) === String(chat.id)) {
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, ...m, edited: true } : x)));
    } else if (ev.type === 'message:delete') {
      const id = ev.messageId || m.id;
      setMessages((prev) => prev.map((x) => (x.id === id ? { ...x, deleted: true, body: '', mediaUrl: null } : x)));
    } else if (ev.type === 'message:react') {
      const id = ev.messageId || m.id;
      setMessages((prev) => prev.map((x) => {
        if (x.id !== id) return x;
        if (Array.isArray(ev.reactions) || Array.isArray(m.reactions)) return { ...x, reactions: ev.reactions || m.reactions };
        const rest = (x.reactions || []).filter((r) => r.userId !== ev.userId);
        return { ...x, reactions: ev.emoji ? [...rest, { emoji: ev.emoji, userId: ev.userId }] : rest };
      }));
    } else if (ev.type === 'ticks' && String(ev.chatId) === String(chat.id)) {
      setMessages((prev) => prev.map((x) => (x.senderId === me.id ? { ...x, status: ev.status || 'read' } : x)));
    }
  }, [wsEvent, chat.id, me.id, markRead]);

  async function send(payload) {
    const data = await api.post(`/api/chats/${chat.id}/messages`, payload);
    const m = data.message || data;
    if (m?.id) setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
    onChatUpdated?.();
  }

  async function onSendText() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      if (editing) {
        const data = await api.patch(`/api/messages/${editing.id}`, { body });
        const m = data.message || data;
        setMessages((prev) => prev.map((x) => (x.id === editing.id ? { ...x, body, edited: true, ...(m?.id ? m : {}) } : x)));
        setEditing(null);
      } else {
        await send({ type: 'text', body, replyToId: replyTo?.id || undefined });
        setReplyTo(null);
      }
      setText('');
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setSending(false); }
  }

  async function onPickImage() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('BeraChat', 'Photo permission is needed to send images.');
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      setSending(true);
      const url = await api.upload(asset.uri, asset.mimeType || 'image/jpeg');
      await send({ type: 'image', body: text.trim() || undefined, mediaUrl: url, replyToId: replyTo?.id || undefined });
      setText(''); setReplyTo(null);
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setSending(false); }
  }

  async function onMic() {
    try {
      if (recording) {
        await recorder.stop();
        setRecording(false);
        const uri = recorder.uri;
        if (!uri) return Alert.alert('BeraChat', 'Recording came back empty.');
        setSending(true);
        const url = await api.upload(uri, 'audio/m4a');
        await send({ type: 'audio', mediaUrl: url, replyToId: replyTo?.id || undefined });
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
      Alert.alert('BeraChat', `Voice note failed: ${e.message}`);
    } finally { setSending(false); }
  }

  async function join() {
    try {
      await api.post(`/api/chats/${chat.id}/join`);
      setJoined(true);
      onChatUpdated?.();
    } catch (e) { Alert.alert('BeraChat', e.message); }
  }

  async function act(kind, msg, emoji) {
    setActionMsg(null);
    try {
      if (kind === 'reply') setReplyTo(msg);
      else if (kind === 'copy') await Share.share({ message: msg.body || '' });
      else if (kind === 'edit') { setEditing(msg); setText(msg.body || ''); }
      else if (kind === 'react') {
        await api.post(`/api/messages/${msg.id}/react`, { emoji });
        setMessages((prev) => prev.map((x) => x.id === msg.id
          ? { ...x, reactions: [...(x.reactions || []).filter((r) => r.userId !== me.id), { emoji, userId: me.id }] } : x));
      } else if (kind === 'delete') {
        await api.del(`/api/messages/${msg.id}`);
        setMessages((prev) => prev.map((x) => (x.id === msg.id ? { ...x, deleted: true, body: '', mediaUrl: null } : x)));
      }
    } catch (e) { Alert.alert('BeraChat', e.message); }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title={chatTitle(chat, me)} subtitle={subtitle} onBack={onBack}
        right={<Avatar name={chatTitle(chat, me)} size={38} uri={chat.avatarUrl || chat.otherUser?.avatarUrl} />} />
      {loading ? (
        <ActivityIndicator color={C.accent} style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => String(m.id)}
          contentContainerStyle={{ padding: 10, paddingBottom: 16 }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
          renderItem={({ item }) => (
            <Bubble msg={item} me={me} api={api} showSender={chat.type === 'group' || isChannel} onLongPress={setActionMsg} />
          )}
          ListEmptyComponent={<Text style={[s.hint, { textAlign: 'center', marginTop: 30 }]}>No messages yet. Say hello 👋</Text>}
        />
      )}

      {(replyTo || editing) && (
        <View style={s.replyBar}>
          <View style={{ flex: 1 }}>
            <Text style={s.quoteName}>{editing ? 'Editing message' : `Replying to ${replyTo.sender?.name || 'message'}`}</Text>
            <Text style={s.quoteBody} numberOfLines={1}>{(editing || replyTo).body || '📷 Media'}</Text>
          </View>
          <Pressable onPress={() => { setReplyTo(null); setEditing(null); setText(''); }} hitSlop={8}>
            <Ionicons name="close" size={22} color={C.muted} />
          </Pressable>
        </View>
      )}

      {!joined ? (
        <Pressable style={[s.primaryBtn, { margin: 14 }]} onPress={join}>
          <Text style={s.primaryBtnText}>Join {isChannel ? 'channel' : 'chat'}</Text>
        </Pressable>
      ) : !canPost ? (
        <View style={s.channelNote}><Text style={s.hint}>Only the channel admin can post here.</Text></View>
      ) : (
        <View style={s.composer}>
          <View style={s.composerBox}>
            <TextInput
              style={s.composerInput}
              placeholder={recording ? 'Recording… tap mic to send' : 'Message'}
              placeholderTextColor={C.muted}
              value={text}
              onChangeText={(t) => { setText(t); if (t) sendTyping(chat.id); }}
              multiline
              editable={!recording}
            />
            <Pressable onPress={onPickImage} hitSlop={8} style={{ padding: 6 }}>
              <Ionicons name="attach" size={24} color={C.muted} style={{ transform: [{ rotate: '-45deg' }] }} />
            </Pressable>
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
      )}

      <Modal visible={!!actionMsg} transparent animationType="fade" onRequestClose={() => setActionMsg(null)}>
        <Pressable style={s.modalBg} onPress={() => setActionMsg(null)}>
          <View style={s.actionSheet}>
            <View style={s.reactRow}>
              {REACTIONS.map((e) => (
                <Pressable key={e} onPress={() => act('react', actionMsg, e)} hitSlop={6}>
                  <Text style={{ fontSize: 28 }}>{e}</Text>
                </Pressable>
              ))}
            </View>
            {[
              ['reply', 'arrow-undo-outline', 'Reply'],
              ...(actionMsg?.body ? [['copy', 'copy-outline', 'Copy']] : []),
              ...(actionMsg && (actionMsg.senderId === me.id) && actionMsg.type === 'text' && !actionMsg.deleted
                ? [['edit', 'pencil-outline', 'Edit']] : []),
              ...(actionMsg && (actionMsg.senderId === me.id) && !actionMsg.deleted
                ? [['delete', 'trash-outline', 'Delete']] : []),
            ].map(([kind, icon, label]) => (
              <Pressable key={kind} style={s.actionRow} onPress={() => act(kind, actionMsg)}>
                <Ionicons name={icon} size={22} color={kind === 'delete' ? C.danger : C.text} />
                <Text style={[s.actionText, kind === 'delete' && { color: C.danger }]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ---------- Profile / settings ----------
function ProfileScreen({ api, me, setMe, server, setServer, onBack, onLogout }) {
  const [name, setName] = useState(me?.name || '');
  const [about, setAbout] = useState(me?.about || '');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const data = await api.patch('/api/me', { name: name.trim(), about: about.trim() });
      setMe(data.user || { ...me, name: name.trim(), about: about.trim() });
      Alert.alert('BeraChat', 'Profile saved.');
    } catch (e) { Alert.alert('BeraChat', e.message); } finally { setBusy(false); }
  }
  return (
    <ScrollView style={{ flex: 1 }}>
      <Header title="Profile" onBack={onBack} />
      <View style={{ alignItems: 'center', paddingVertical: 24 }}>
        <Avatar name={me?.name || me?.username} size={96} uri={me?.avatarUrl} />
        <Text style={[s.rowTitle, { marginTop: 12, fontSize: 20 }]}>{me?.name || me?.username}</Text>
        <Text style={s.hint}>@{me?.username}{me?.phone ? ` · ${me.phone}` : ''}</Text>
      </View>
      <View style={{ paddingHorizontal: 16 }}>
        <Text style={s.label}>Name</Text>
        <TextInput style={s.field} value={name} onChangeText={setName} placeholder="Your name" placeholderTextColor={C.muted} />
        <Text style={s.label}>About</Text>
        <TextInput style={s.field} value={about} onChangeText={setAbout} placeholder="Hey there! I am using BeraChat." placeholderTextColor={C.muted} />
        <Pressable style={s.primaryBtn} onPress={save} disabled={busy}>
          {busy ? <ActivityIndicator color="#0B141A" /> : <Text style={s.primaryBtnText}>Save profile</Text>}
        </Pressable>
        <Text style={[s.label, { marginTop: 22 }]}>Server URL</Text>
        <Text style={s.hint}>Where this app connects. Saved on this phone; log out and back in after changing it.</Text>
        <TextInput style={s.field} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} placeholder={DEFAULT_SERVER} placeholderTextColor={C.muted} />
        <Pressable style={[s.primaryBtn, { backgroundColor: C.inc, marginTop: 26 }]} onPress={onLogout}>
          <Text style={[s.primaryBtnText, { color: C.danger }]}>Log out</Text>
        </Pressable>
        <Text style={[s.hint, { textAlign: 'center', marginVertical: 20 }]}>BeraChat v1.0.1</Text>
      </View>
    </ScrollView>
  );
}

// ---------- App root ----------
export default function App() {
  const [booted, setBooted] = useState(false);
  const [server, setServerState] = useState(DEFAULT_SERVER);
  const [token, setToken] = useState(null);
  const [me, setMe] = useState(null);
  const [chats, setChats] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [screen, setScreen] = useState({ name: 'home' });
  const [wsEvent, setWsEvent] = useState(null);
  const [typingUsers, setTypingUsers] = useState({});
  const [presence, setPresence] = useState({});
  const wsRef = useRef(null);
  const typingTimers = useRef({});
  const lastTypingSent = useRef(0);

  const api = useMemo(() => makeApi(server, token), [server, token]);

  const setServer = useCallback((v) => {
    setServerState(v);
    AsyncStorage.setItem('berachat.server', v).catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      const [savedServer, savedToken, savedMe] = await Promise.all([
        AsyncStorage.getItem('berachat.server'),
        AsyncStorage.getItem('berachat.token'),
        AsyncStorage.getItem('berachat.me'),
      ]);
      if (savedServer && !LEGACY_SERVERS.includes(savedServer.trim().replace(/\/+$/, ''))) setServerState(savedServer);
      if (savedToken) setToken(savedToken);
      if (savedMe) { try { setMe(JSON.parse(savedMe)); } catch {} }
      setBooted(true);
    })();
  }, []);

  const refreshChats = useCallback(async () => {
    if (!token) return;
    try { setChats(asArray(await api.get('/api/chats'), ['chats'])); } catch {}
  }, [api, token]);

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const data = await api.get('/api/me');
        const user = data.user || data;
        if (user?.id) { setMe(user); AsyncStorage.setItem('berachat.me', JSON.stringify(user)).catch(() => {}); }
      } catch (e) {
        if (/401|unauthor/i.test(e.message)) logout();
      }
      refreshChats();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // WebSocket: live messages, typing, presence, ticks — with reconnect.
  useEffect(() => {
    if (!token) return;
    let closed = false, retry;
    function connect() {
      const wsUrl = trimSlash(server).replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      ws.onmessage = (e) => {
        let ev; try { ev = JSON.parse(e.data); } catch { return; }
        setWsEvent({ event: ev, at: Date.now() });
        if (ev.type === 'typing' && ev.chatId && ev.userId) {
          setTypingUsers((prev) => ({ ...prev, [ev.chatId]: [...new Set([...(prev[ev.chatId] || []), ev.userId])] }));
          clearTimeout(typingTimers.current[`${ev.chatId}:${ev.userId}`]);
          typingTimers.current[`${ev.chatId}:${ev.userId}`] = setTimeout(() => {
            setTypingUsers((prev) => ({ ...prev, [ev.chatId]: (prev[ev.chatId] || []).filter((id) => id !== ev.userId) }));
          }, 3000);
        } else if (ev.type === 'presence' && ev.userId) {
          setPresence((prev) => ({ ...prev, [ev.userId]: ev.status ?? ev.online }));
        } else if (['message:new', 'message:edit', 'message:delete'].includes(ev.type)) {
          refreshChats();
        }
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 3000); };
      ws.onerror = () => { try { ws.close(); } catch {} };
    }
    connect();
    return () => { closed = true; clearTimeout(retry); try { wsRef.current?.close(); } catch {} };
  }, [token, server, refreshChats]);

  const sendTyping = useCallback((chatId) => {
    const now = Date.now();
    if (now - lastTypingSent.current < 2000) return;
    lastTypingSent.current = now;
    try { wsRef.current?.send(JSON.stringify({ type: 'typing', chatId })); } catch {}
  }, []);

  function onAuthed(newToken, user) {
    setToken(newToken);
    AsyncStorage.setItem('berachat.token', newToken).catch(() => {});
    if (user) { setMe(user); AsyncStorage.setItem('berachat.me', JSON.stringify(user)).catch(() => {}); }
    setScreen({ name: 'home' });
  }
  function logout() {
    setToken(null); setMe(null); setChats([]); setScreen({ name: 'home' });
    AsyncStorage.multiRemove(['berachat.token', 'berachat.me']).catch(() => {});
  }
  const openChat = useCallback((chat) => {
    if (!chat?.id) return;
    setChats((prev) => (prev.some((c) => c.id === chat.id) ? prev : [chat, ...prev]));
    setScreen({ name: 'chat', chat });
    refreshChats();
  }, [refreshChats]);

  const typingChats = useMemo(() => {
    const out = {};
    Object.entries(typingUsers).forEach(([chatId, users]) => {
      if (users.some((id) => id !== me?.id)) out[chatId] = true;
    });
    return out;
  }, [typingUsers, me]);

  if (!booted) {
    return <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}><ActivityIndicator color={C.accent} size="large" /></View>;
  }

  return (
    <View style={s.root}>
      <StatusBar style="light" backgroundColor={C.surface} />
      {!token || !me ? (
        <AuthScreen server={server} setServer={setServer} onAuthed={onAuthed} />
      ) : screen.name === 'chat' ? (
        <ConversationScreen
          key={screen.chat.id}
          api={api} me={me} chat={screen.chat} wsEvent={wsEvent}
          typingUsers={typingUsers} presence={presence} sendTyping={sendTyping}
          onBack={() => { setScreen({ name: 'home' }); refreshChats(); }}
          onChatUpdated={refreshChats}
        />
      ) : screen.name === 'newChat' ? (
        <NewChatScreen api={api} onBack={() => setScreen({ name: 'home' })} onOpenChat={openChat}
          onNavigate={(name) => setScreen({ name })} />
      ) : screen.name === 'newGroup' ? (
        <NewGroupScreen api={api} onBack={() => setScreen({ name: 'home' })} onOpenChat={openChat} />
      ) : screen.name === 'newChannel' ? (
        <NewChannelScreen api={api} onBack={() => setScreen({ name: 'home' })} onOpenChat={openChat} />
      ) : screen.name === 'contacts' ? (
        <ContactsScreen api={api} onBack={() => setScreen({ name: 'home' })} onOpenChat={openChat} />
      ) : screen.name === 'profile' ? (
        <ProfileScreen api={api} me={me} setMe={setMe} server={server} setServer={setServer}
          onBack={() => setScreen({ name: 'home' })} onLogout={logout} />
      ) : (
        <HomeScreen
          api={api} me={me} chats={chats} typingChats={typingChats}
          onOpenChat={openChat} onNavigate={(name) => setScreen({ name })}
          refreshing={refreshing}
          onRefresh={async () => { setRefreshing(true); await refreshChats(); setRefreshing(false); }}
        />
      )}
    </View>
  );
}

// ---------- styles ----------
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingTop: Platform.OS === 'android' ? 28 : 48 },
  header: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.surface, paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  headerTitle: { color: C.text, fontSize: 20, fontWeight: '700' },
  headerSub: { color: C.muted, fontSize: 13 },
  tabs: { flexDirection: 'row', backgroundColor: C.surface },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 12, borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabActive: { borderBottomColor: C.accent },
  tabText: { color: C.muted, fontWeight: '700', fontSize: 14, textTransform: 'uppercase' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.input, margin: 12, borderRadius: 24, paddingHorizontal: 14, paddingVertical: 4 },
  searchInput: { flex: 1, color: C.text, fontSize: 16, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 12 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowTitle: { color: C.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  rowTime: { color: C.muted, fontSize: 12 },
  rowPreview: { color: C.muted, fontSize: 14, flex: 1 },
  badge: { backgroundColor: C.accent, borderRadius: 12, minWidth: 22, height: 22, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  badgeText: { color: '#0B141A', fontSize: 12, fontWeight: '800' },
  fab: { position: 'absolute', right: 18, bottom: 22, width: 58, height: 58, borderRadius: 18, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  roundBtn: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  empty: { alignItems: 'center', padding: 36, gap: 8 },
  emptyTitle: { color: C.text, fontSize: 18, fontWeight: '700' },
  hint: { color: C.muted, fontSize: 14, lineHeight: 20, marginBottom: 10 },
  label: { color: C.accent, fontSize: 13, fontWeight: '700', marginBottom: 4 },
  field: { backgroundColor: C.input, color: C.text, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, marginBottom: 12, width: '100%' },
  primaryBtn: { backgroundColor: C.accent, borderRadius: 26, paddingVertical: 14, alignItems: 'center', marginVertical: 8, width: '100%' },
  primaryBtnText: { color: '#0B141A', fontSize: 16, fontWeight: '800' },
  link: { color: C.accent, fontSize: 15, marginTop: 14, textAlign: 'center' },
  authWrap: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 26 },
  logoBubble: { width: 92, height: 92, borderRadius: 28, backgroundColor: C.header, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  logoB: { color: '#fff', fontSize: 52, fontWeight: '900' },
  appName: { color: C.text, fontSize: 34, fontWeight: '900' },
  authSub: { color: C.muted, fontSize: 16, marginVertical: 18 },
  bubbleWrap: { marginBottom: 8 },
  bubble: { maxWidth: '82%', borderRadius: 10, paddingHorizontal: 10, paddingTop: 7, paddingBottom: 5 },
  senderName: { color: '#F6C453', fontSize: 13, fontWeight: '700', marginBottom: 2 },
  msgText: { color: C.text, fontSize: 16, lineHeight: 21 },
  msgImage: { width: 240, height: 240, borderRadius: 8, marginBottom: 4 },
  metaRow: { flexDirection: 'row', alignSelf: 'flex-end', alignItems: 'center', gap: 4, marginTop: 2 },
  meta: { color: '#A7C4BC', fontSize: 11 },
  tick: { color: '#A7C4BC', fontSize: 12, fontWeight: '700' },
  quote: { backgroundColor: 'rgba(0,0,0,0.25)', borderLeftWidth: 4, borderLeftColor: C.accent, borderRadius: 6, padding: 7, marginBottom: 5 },
  quoteName: { color: C.accent, fontSize: 13, fontWeight: '700' },
  quoteBody: { color: C.muted, fontSize: 13 },
  reactPill: { backgroundColor: C.inc, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2, marginTop: -6, borderWidth: 1, borderColor: C.bg },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 210, paddingVertical: 2 },
  voiceBars: { flexDirection: 'row', alignItems: 'center', gap: 2.5, flex: 1 },
  replyBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.surface, marginHorizontal: 10, borderRadius: 10, padding: 10, gap: 8 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', padding: 8, gap: 8 },
  composerBox: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', backgroundColor: C.input, borderRadius: 26, paddingLeft: 16, paddingRight: 6, paddingVertical: 4 },
  composerInput: { flex: 1, color: C.text, fontSize: 16, maxHeight: 120, paddingVertical: 8 },
  sendBtn: { width: 50, height: 50, borderRadius: 25, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center' },
  channelNote: { backgroundColor: C.surface, margin: 14, borderRadius: 10, padding: 14, alignItems: 'center' },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 28 },
  actionSheet: { backgroundColor: C.inc, borderRadius: 16, padding: 12 },
  reactRow: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider, marginBottom: 6 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 13, paddingHorizontal: 8 },
  actionText: { color: C.text, fontSize: 16 },
});
