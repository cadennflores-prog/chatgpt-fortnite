'use strict';
/*
 * Dropzone Royale 3D - online matchmaking server.
 *
 * Zero dependencies: just run   node server.js   (Node 18+), then open http://localhost:8080
 * The same process serves the game files AND the WebSocket endpoint (/ws), so hosting it
 * anywhere that runs Node (Render, Railway, Fly.io, a VPS...) is a single service.
 *
 * Trust model (read before hosting publicly):
 *  - The SERVER owns health/shield, damage, kills, the storm, pickups and who has won.
 *  - Clients own their own movement and collision (the server only sanity-checks speed and bounds)
 *    and report when a bullet hit them; the server verifies that bullet really was fired
 *    and passed near them. This stops casual cheating but is NOT a full anti-cheat.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- configuration (override with environment variables) ----------
const PORT = Number(process.env.PORT) || 8080;
const MIN_PLAYERS = Number(process.env.MIN_PLAYERS) || 2;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 16;
const LOBBY_COUNTDOWN_MS = (Number(process.env.LOBBY_COUNTDOWN) || 20) * 1000;
const SPAWN_PROTECT_MS = process.env.SPAWN_PROTECT_MS !== undefined ? Number(process.env.SPAWN_PROTECT_MS) : 3000;
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS) || 400;
const MAX_PER_IP = Number(process.env.MAX_PER_IP) || 6;
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // set to 1 when behind a reverse proxy / host load balancer
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

// ---------- game constants (must match game.js) ----------
const PLAYABLE_EDGE = 159;          // 106 * MAP_SCALE
const ZONE_START = 141;             // 94 * MAP_SCALE
const ZONE_END = 25.5;              // 17 * MAP_SCALE
const ZONE_DELAY = 12;              // seconds before the storm starts closing
const ZONE_DURATION = 220;          // seconds to close fully
const STORM_DAMAGE = 6;             // per second outside the zone
const PLAYER_DAMAGE = 27;
const BULLET_SPEED = 57, BULLET_LIFE = 1.45;
const MAX_SPEED = 17;               // sprint speed in units/second
const PICKUP_COUNT = 50;
const TICK_HZ = 15;
const MAX_MSG = 2048;               // bytes; real messages are far smaller
const BOT_FILL_TO = Math.min(MAX_PLAYERS, Number(process.env.BOT_FILL_TO) || MAX_PLAYERS); // match size when the lobby votes for bots
const BOT_DAMAGE = 14, BOT_WALK = 6.5, BOT_SPRINT = 11, BOT_ID_BASE = 2000000000;
const BOT_NAMES = ['Blaze', 'Viper', 'Nova', 'Rogue', 'Echo', 'Ghost', 'Titan', 'Raven', 'Comet', 'Pixel', 'Storm', 'Ember', 'Jolt', 'Onyx', 'Zephyr', 'Lynx'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r2 = v => Math.round(v * 100) / 100;

// ---------- static file serving (only the three game files) ----------
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/game.js': 'game.js' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

const connections = new Map(); // id -> connection
const lobby = new Set();
const matches = new Set();
const ipCounts = new Map();
let lobbyStartAt = 0, nextId = 1, nextMatchId = 1;

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, connected: connections.size, lobby: lobby.size, matches: matches.size }));
    return;
  }
  const file = STATIC[url];
  if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
  fs.readFile(path.join(__dirname, file), (err, data) => {
    if (err) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Missing file: ' + file); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

// ---------- minimal WebSocket (RFC 6455) ----------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}

server.on('upgrade', (req, socket) => {
  const url = (req.url || '').split('?')[0];
  const key = req.headers['sec-websocket-key'];
  if (url !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return; }
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(req.headers.origin)) { socket.destroy(); return; }
  let ip = socket.remoteAddress || 'unknown';
  if (TRUST_PROXY && req.headers['x-forwarded-for']) ip = String(req.headers['x-forwarded-for']).split(',')[0].trim();
  if (connections.size >= MAX_CONNECTIONS || (ipCounts.get(ip) || 0) >= MAX_PER_IP) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); socket.destroy(); return;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  onConnect(socket, ip);
});

function onConnect(socket, ip) {
  socket.setNoDelay(true);
  const c = {
    id: nextId++, socket, ip, buf: Buffer.alloc(0), frag: null, fragLen: 0, closing: false, gone: false,
    lastSeen: Date.now(), msgWindow: Date.now(), msgCount: 0,
    state: 'idle', name: '', match: null, alive: false, hp: 100, sh: 50, kills: 0,
    x: 0, z: 0, yaw: 0, flags: 0, lastSt: 0, lastShot: 0, lastFix: 0, violations: 0, skin: 1, vote: null, user: '', soc: false
  };
  connections.set(c.id, c);
  ipCounts.set(ip, (ipCounts.get(ip) || 0) + 1);
  socket.on('data', chunk => {
    c.buf = Buffer.concat([c.buf, chunk]);
    if (c.buf.length > MAX_MSG * 4) { closeConn(c, 1009); return; }
    parseFrames(c);
  });
  socket.on('error', () => {});
  socket.on('close', () => onDisconnect(c));
  send(c, { t: 'hello', id: c.id, v: 3 }); // v2 = honours the chosen skin, v3 = accounts + friends
}

function parseFrames(c) {
  while (c.buf.length >= 2 && !c.closing) {
    const b0 = c.buf[0], b1 = c.buf[1];
    const fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
    let len = b1 & 0x7f, off = 2;
    if (!masked) { closeConn(c, 1002); return; } // clients must mask
    if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
    else if (len === 127) {
      if (c.buf.length < 10) return;
      const big = c.buf.readBigUInt64BE(2);
      if (big > BigInt(MAX_MSG)) { closeConn(c, 1009); return; }
      len = Number(big); off = 10;
    }
    if (len > MAX_MSG) { closeConn(c, 1009); return; }
    if (c.buf.length < off + 4 + len) return;
    const mask = c.buf.subarray(off, off + 4);
    const payload = Buffer.from(c.buf.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
    c.buf = c.buf.subarray(off + 4 + len);
    handleFrame(c, fin, op, payload);
  }
}

function handleFrame(c, fin, op, payload) {
  c.lastSeen = Date.now();
  if (op === 0x8) { closeConn(c, 1000); return; }
  if (op === 0x9) { try { c.socket.write(encodeFrame(0xA, payload)); } catch (e) {} return; }
  if (op === 0xA) return;
  if (op === 0x1 || op === 0x0) {
    if (op === 0x1) { c.frag = []; c.fragLen = 0; }
    if (!c.frag) { closeConn(c, 1002); return; }
    c.frag.push(payload); c.fragLen += payload.length;
    if (c.fragLen > MAX_MSG) { closeConn(c, 1009); return; }
    if (fin) { const text = Buffer.concat(c.frag).toString('utf8'); c.frag = null; onText(c, text); }
    return;
  }
  closeConn(c, 1003); // binary / unknown opcodes are not used
}

function closeConn(c, code = 1000) {
  if (c.closing) return;
  c.closing = true;
  try { const b = Buffer.alloc(2); b.writeUInt16BE(code, 0); c.socket.write(encodeFrame(0x8, b)); } catch (e) {}
  try { c.socket.end(); } catch (e) {}
  setTimeout(() => { try { c.socket.destroy(); } catch (e) {} }, 500).unref();
}

function sendRaw(c, text) {
  if (c.closing || c.gone) return;
  try {
    if (c.socket.writableLength > 2e6) { closeConn(c, 1013); return; } // client can't keep up
    c.socket.write(encodeFrame(0x1, Buffer.from(text)));
  } catch (e) {}
}
const send = (c, obj) => sendRaw(c, JSON.stringify(obj));

// ---------- accounts & friends ----------
// A username is claimed by the first client that asks for it; the client keeps a secret token in localStorage
// and the server stores only its hash. Friends are stored in DATA_FILE (default users.json next to server.js).
// NOTE: on hosts with an ephemeral disk (e.g. Render free tier) the file resets on redeploy: point DATA_FILE at a persistent disk.
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'users.json');
const MAX_USERS = 50000, MAX_FRIENDS = 50, USER_RE = /^[A-Za-z0-9_.-]{3,16}$/;
const users = new Map();   // lowercase username -> { name, th, friends:Set, inc:Set, out:Set }
const byUser = new Map();  // lowercase username -> Set of live connections
try {
  const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  for (const [k, u] of Object.entries(d.users || {})) users.set(k, { name: u.name, th: u.th, friends: new Set(u.friends || []), inc: new Set(u.inc || []), out: new Set(u.out || []), changes: Array.isArray(u.changes) ? u.changes.filter(Number.isFinite) : [] });
  console.log(`Loaded ${users.size} accounts from ${DATA_FILE}`);
} catch (e) { /* first run */ }
let saveTimer = null;
function saveUsers() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const o = {};
    for (const [k, u] of users) o[k] = { name: u.name, th: u.th, friends: [...u.friends], inc: [...u.inc], out: [...u.out], changes: u.changes || [] };
    fs.writeFile(DATA_FILE + '.tmp', JSON.stringify({ users: o }), err => { if (!err) fs.rename(DATA_FILE + '.tmp', DATA_FILE, () => {}); });
  }, 1500);
}
const hashToken = t => crypto.createHash('sha256').update('dz:' + t).digest('hex');
const regCounts = new Map();
function regLimited(ip) { // max 6 new accounts per IP per hour
  const now = Date.now(); let r = regCounts.get(ip);
  if (!r || now - r.t > 3600000) { r = { t: now, n: 0 }; regCounts.set(ip, r); }
  return ++r.n > 6;
}
const nameOf = k => { const u = users.get(k); return u ? u.name : k; };
function presence(key) {
  const set = byUser.get(key);
  if (!set || !set.size) return 'offline';
  let s = 'online';
  for (const c of set) { if (c.state === 'playing') return 'match'; if (c.state === 'queued') s = 'lobby'; }
  return s;
}
function friendsMsg(key) {
  const u = users.get(key), rank = { match: 0, lobby: 1, online: 2, offline: 3 };
  const list = [...u.friends].map(k => ({ n: nameOf(k), s: presence(k) })).sort((a, b) => rank[a.s] - rank[b.s] || a.n.localeCompare(b.n));
  const ch = recentChanges(u);
  return JSON.stringify({ t: 'friends', me: u.name, list, inc: [...u.inc].map(nameOf), out: [...u.out].map(nameOf), left: Math.max(0, MAX_RENAMES - ch.length), nextIn: ch.length >= MAX_RENAMES ? Math.max(0, ch[0] + WEEK_MS - Date.now()) : 0 });
}
function pushFriends(key) {
  const set = byUser.get(key); if (!set) return;
  let msg = null;
  for (const c of set) if (c.soc) { msg = msg || friendsMsg(key); sendRaw(c, msg); }
}
function notifyPresence(key) { const u = users.get(key); if (u) for (const fk of u.friends) pushFriends(fk); }
const pres = c => { if (c.user) notifyPresence(c.user); };

function onAuth(c, m) {
  if (c.user) return;
  const name = String(m.name || '').trim(), tok = String(m.token || '');
  if (!USER_RE.test(name) || !/^[0-9a-f]{32,64}$/.test(tok)) { send(c, { t: 'auth_fail', r: 'invalid' }); return; }
  const key = name.toLowerCase(), th = hashToken(tok);
  let u = users.get(key);
  if (!u) {
    if (users.size >= MAX_USERS || regLimited(c.ip)) { send(c, { t: 'auth_fail', r: 'full' }); return; }
    u = { name, th, friends: new Set(), inc: new Set(), out: new Set(), changes: [] };
    users.set(key, u); saveUsers();
  } else if (u.th !== th) { send(c, { t: 'auth_fail', r: 'taken' }); return; }
  c.user = key; c.soc = !!m.soc;
  if (!byUser.has(key)) byUser.set(key, new Set());
  byUser.get(key).add(c);
  send(c, { t: 'auth_ok', name: u.name });
  if (c.soc) pushFriends(key);
  notifyPresence(key);
}

function befriend(me, mk, other, ok) {
  me.inc.delete(ok); me.out.delete(ok); other.inc.delete(mk); other.out.delete(mk);
  me.friends.add(ok); other.friends.add(mk);
}
function onFriend(c, m) {
  if (!c.user) return;
  const me = users.get(c.user), key = String(m.n || '').trim().toLowerCase(), other = users.get(key);
  const fb = (ok, text) => send(c, { t: 'fmsg', ok, m: text });
  if (m.t === 'fadd') {
    if (!USER_RE.test(key) || !other) return fb(false, 'No player with that username.');
    if (key === c.user) return fb(false, "That's your own username.");
    if (me.friends.has(key)) return fb(false, other.name + ' is already your friend.');
    if (me.out.has(key)) return fb(false, 'You already sent ' + other.name + ' a request.');
    if (me.inc.has(key)) { befriend(me, c.user, other, key); fb(true, 'You and ' + other.name + ' are now friends!'); }
    else {
      if (me.friends.size >= MAX_FRIENDS || me.out.size >= MAX_FRIENDS || other.inc.size >= MAX_FRIENDS) return fb(false, 'Friend list is full.');
      me.out.add(key); other.inc.add(c.user); fb(true, 'Friend request sent to ' + other.name + '.');
    }
  } else if (m.t === 'faccept') {
    if (!other || !me.inc.has(key)) return;
    befriend(me, c.user, other, key); fb(true, 'You are now friends with ' + other.name + '.');
  } else if (m.t === 'fdecline') {
    me.inc.delete(key); if (other) other.out.delete(c.user);
  } else if (m.t === 'fremove') { // removes a friend or cancels a sent request
    me.friends.delete(key); me.out.delete(key);
    if (other) { other.friends.delete(c.user); other.inc.delete(c.user); }
  }
  saveUsers(); pushFriends(c.user); if (other) pushFriends(key);
}

// Username changes: 3 per rolling 7 days. Friends are re-linked to the new name and see it immediately.
const WEEK_MS = 7 * 24 * 3600 * 1000, MAX_RENAMES = 3;
function recentChanges(u) { const now = Date.now(); u.changes = (u.changes || []).filter(t => now - t < WEEK_MS); return u.changes; }
function onRename(c, m) {
  if (!c.user) return;
  const old = c.user, u = users.get(old), name = String(m.name || '').trim(), key = name.toLowerCase();
  const fb = (ok, text) => send(c, { t: 'rename_res', ok, m: text, name: u.name });
  if (!USER_RE.test(name)) return fb(false, 'Use 3–16 letters, numbers, _ . or -');
  if (name === u.name) return fb(false, 'That is already your username.');
  if (key !== old && users.has(key)) return fb(false, 'That username is already taken.');
  const ch = recentChanges(u);
  if (ch.length >= MAX_RENAMES) {
    const h = Math.ceil((ch[0] + WEEK_MS - Date.now()) / 3600000);
    return fb(false, 'You can change your username 3 times a week. Try again in ' + (h >= 24 ? Math.floor(h / 24) + 'd ' + (h % 24) + 'h' : h + 'h') + '.');
  }
  ch.push(Date.now());
  if (key !== old) { // re-key the account and every friend link that points at it
    users.delete(old); users.set(key, u);
    const swap = (set, o, n) => { if (set && set.delete(o)) set.add(n); };
    for (const k of u.friends) { const o = users.get(k); if (o) swap(o.friends, old, key); }
    for (const k of u.inc) { const o = users.get(k); if (o) swap(o.out, old, key); }
    for (const k of u.out) { const o = users.get(k); if (o) swap(o.inc, old, key); }
    const conns = byUser.get(old); byUser.delete(old);
    if (conns) { byUser.set(key, conns); for (const x of conns) x.user = key; }
  }
  u.name = name;
  const conns = byUser.get(key);
  if (conns) for (const x of conns) if (x.state !== 'playing') x.name = name;
  saveUsers();
  fb(true, 'Username changed to ' + name + '. Your friends can see the new name.');
  pushFriends(key);
  for (const k of [...u.friends, ...u.inc, ...u.out]) pushFriends(k);
}

// ---------- message handling ----------
function onText(c, text) {
  const now = Date.now();
  if (now - c.msgWindow >= 1000) { c.msgWindow = now; c.msgCount = 0; }
  if (++c.msgCount > 90) { closeConn(c, 1008); return; } // flooding
  let m;
  try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  try { dispatch(c, m, now); } catch (e) { console.error('handler error', e); }
}

function dispatch(c, m, now) {
  switch (m.t) {
    case 'queue': {
      if (c.state !== 'idle') return;
      let name = String(m.name || '').replace(/[^\w \-.]/g, '').trim().slice(0, 16);
      if (c.user) name = users.get(c.user).name;
      else if (users.has(name.toLowerCase())) name = 'Guest' + c.id; // registered usernames cannot be impersonated
      if (!name) name = 'Player' + c.id;
      const sk = Number(m.skin); // cosmetic only: any valid skin index is allowed
      c.pref = Number.isInteger(sk) && sk >= 0 && sk <= 20 ? sk : -1;
      c.name = name; c.state = 'queued'; c.vote = null;
      lobby.add(c);
      pres(c);
      updateLobby();
      break;
    }
    case 'leave':
      if (c.state === 'queued') { lobby.delete(c); c.state = 'idle'; send(c, { t: 'left' }); pres(c); updateLobby(); }
      break;
    case 'vote': // lobby vote: fill empty slots with bots? true = yes, false = no, null = clear
      if (c.state === 'queued') { c.vote = m.v === true ? true : m.v === false ? false : null; updateLobby(); }
      break;
    case 'auth': onAuth(c, m); break;
    case 'rename': onRename(c, m); break;
    case 'fadd': case 'faccept': case 'fdecline': case 'fremove': onFriend(c, m); break;
    case 'st': onState(c, m, now); break;
    case 'shoot': onShoot(c, m, now); break;
    case 'hit': onHit(c, m, now); break;
    case 'pk': onPickup(c, m); break;
  }
}

// ---------- lobby / matchmaking ----------
function votes() { let y = 0, n = 0; for (const c of lobby) { if (c.vote === true) y++; else if (c.vote === false) n++; } return { y, n }; }
// Bots fill the empty slots when more lobby players voted YES than NO.
function botsPass() { const v = votes(); return v.y > 0 && v.y > v.n; }
function canStart() { return lobby.size >= MIN_PLAYERS || (lobby.size >= 1 && lobby.size < BOT_FILL_TO && botsPass()); }
function lobbyInfo() {
  const v = votes();
  return { t: 'lobby', n: lobby.size, max: MAX_PLAYERS, min: MIN_PLAYERS, in: lobbyStartAt ? Math.max(0, Math.ceil((lobbyStartAt - Date.now()) / 1000)) : -1, yb: v.y, nb: v.n, bots: botsPass() ? 1 : 0, fill: BOT_FILL_TO };
}
function broadcastLobby() { const msg = JSON.stringify(lobbyInfo()); for (const c of lobby) sendRaw(c, msg); }
function updateLobby() {
  if (lobby.size >= MAX_PLAYERS) { launchMatch(); return; }
  if (canStart()) { if (!lobbyStartAt) lobbyStartAt = Date.now() + LOBBY_COUNTDOWN_MS; }
  else lobbyStartAt = 0;
  broadcastLobby();
}

function launchMatch() {
  const withBots = botsPass();
  const list = [...lobby].slice(0, MAX_PLAYERS);
  lobby.clear(); lobbyStartAt = 0;
  if (!list.length) return;
  const nb = withBots ? Math.max(0, BOT_FILL_TO - list.length) : 0, total = list.length + nb, t = Date.now();
  const m = { id: nextMatchId++, players: new Map(), bots: new Map(), t0: t, alive: total, humansAlive: list.length, total, claimed: new Set(), shots: new Map(), ended: false, lastStorm: t, lastTick: t };
  const base = Math.random() * Math.PI * 2, slots = Array.from({ length: total }, (_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
  const spawn = k => { const a = base + (slots[k] / total) * Math.PI * 2 + (Math.random() - 0.5) * 0.25, r = 70 + Math.random() * 40; return [Math.sin(a) * r, Math.cos(a) * r]; };
  list.forEach((c, i) => {
    const [x, z] = spawn(i);
    Object.assign(c, { match: m, state: 'playing', alive: true, hp: 100, sh: 50, kills: 0, x, z, yaw: 0, flags: 0, lastSt: m.t0, lastShot: 0, violations: 0, skin: c.pref >= 0 ? c.pref : 1 + (i % 20) });
    m.players.set(c.id, c);
  });
  for (let k = 0; k < nb; k++) {
    const [x, z] = spawn(list.length + k);
    const nm = BOT_NAMES[k % BOT_NAMES.length] + (k >= BOT_NAMES.length ? ' ' + (Math.floor(k / BOT_NAMES.length) + 1) : '');
    m.bots.set(BOT_ID_BASE + k, { id: BOT_ID_BASE + k, isBot: true, name: 'BOT ' + nm, match: m, alive: true, hp: 100, sh: 50, kills: 0, x, z, yaw: 0, flags: 0, skin: 1 + (k % 20), seq: 0, nextShot: t + 1500 + Math.random() * 2000, wx: 0, wz: 0, wt: 0, strafe: 1, strafeT: 0 });
  }
  matches.add(m);
  for (const c of list) pres(c);
  const roster = [...list, ...m.bots.values()].map(c => ({ id: c.id, name: c.name, skin: c.skin, x: r2(c.x), z: r2(c.z), bot: c.isBot ? 1 : 0 }));
  for (const c of list) send(c, { t: 'start', me: c.id, players: roster });
  console.log(`[match ${m.id}] started with ${list.length} players + ${nb} bots`);
}

// ---------- in-match logic ----------
function zoneRadius(m) {
  const el = (Date.now() - m.t0) / 1000;
  const p = clamp((el - ZONE_DELAY) / ZONE_DURATION, 0, 1);
  return ZONE_START - (ZONE_START - ZONE_END) * p;
}

function broadcast(m, obj, except) {
  const msg = JSON.stringify(obj);
  for (const c of m.players.values()) if (c !== except) sendRaw(c, msg);
}

function onState(c, m, now) {
  if (c.state !== 'playing' || !c.alive) return;
  const x = +m.x, z = +m.z, yaw = +m.yaw;
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw)) return;
  const dt = clamp((now - c.lastSt) / 1000, 0.02, 1.5);
  c.lastSt = now;
  const dx = x - c.x, dz = z - c.z, dist = Math.hypot(dx, dz), maxD = MAX_SPEED * 1.2 * dt + 1.5;
  let nx = x, nz = z;
  if (dist > maxD) { // moving faster than possible: clamp and tell the client where it really is
    const k = maxD / dist; nx = c.x + dx * k; nz = c.z + dz * k;
    if (++c.violations > 400) { closeConn(c, 1008); return; }
    if (now - c.lastFix > 250) { c.lastFix = now; send(c, { t: 'fix', x: r2(nx), z: r2(nz) }); }
  }
  const d = Math.hypot(nx, nz);
  if (d > PLAYABLE_EDGE) { nx *= PLAYABLE_EDGE / d; nz *= PLAYABLE_EDGE / d; }
  c.x = nx; c.z = nz;
  c.yaw = clamp(yaw, -50, 50);
  c.flags = (m.f | 0) & 3;
}

const isVec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function onShoot(c, m, now) {
  if (c.state !== 'playing' || !c.alive) return;
  if (now - c.lastShot < 80) return; // fire-rate limit (real cooldown is 115ms)
  if (!isVec3(m.o) || !isVec3(m.d)) return;
  if (Math.hypot(m.o[0] - c.x, m.o[2] - c.z) > 8 || m.o[1] < 0 || m.o[1] > 6) return; // must start near the shooter
  const len = Math.hypot(m.d[0], m.d[1], m.d[2]);
  if (len < 0.001) return;
  c.lastShot = now;
  const sid = m.sid | 0, d = [m.d[0] / len, m.d[1] / len, m.d[2] / len];
  c.match.shots.set(c.id + ':' + sid, { t: now, o: m.o, d, used: false, by: c.id });
  broadcast(c.match, { t: 'shot', s: c.id, i: sid, o: m.o.map(r2), d: d.map(v => Math.round(v * 1000) / 1000) }, c);
}

function pointSegDist(px, py, pz, o, d, L) {
  const t = clamp((px - o[0]) * d[0] + (py - o[1]) * d[1] + (pz - o[2]) * d[2], 0, L);
  return Math.hypot(px - (o[0] + d[0] * t), py - (o[1] + d[1] * t), pz - (o[2] + d[2] * t));
}

function onHit(c, m, now) { // sent by the VICTIM's client: "bullet (s,i) hit me"
  if (c.state !== 'playing' || !c.alive) return;
  const match = c.match, sid = m.s | 0, rec = match.shots.get(sid + ':' + (m.i | 0));
  if (!rec || rec.used || sid === c.id) return;
  if (now - rec.t > 2200 || now - match.t0 < SPAWN_PROTECT_MS) return;
  if (pointSegDist(c.x, 1.3, c.z, rec.o, rec.d, BULLET_SPEED * BULLET_LIFE) > 4.5) return; // bullet never went near you
  rec.used = true;
  damage(match, c, rec.dmg || PLAYER_DAMAGE, match.players.get(sid) || match.bots.get(sid) || null);
}

function onPickup(c, m) {
  if (c.state !== 'playing' || !c.alive) return;
  const i = m.i | 0, kind = m.k, match = c.match;
  if (i < 0 || i >= PICKUP_COUNT || match.claimed.has(i) || !['health', 'shield', 'ammo'].includes(kind)) return;
  match.claimed.add(i);
  if (kind === 'health') c.hp = Math.min(100, c.hp + 28);
  else if (kind === 'shield') c.sh = Math.min(100, c.sh + 28);
  broadcast(match, { t: 'picked', i });
  send(c, { t: 'hp', hp: Math.ceil(c.hp), sh: Math.ceil(c.sh) });
}

function damage(m, v, amount, killer) {
  if (!v.alive) return;
  let rest = amount;
  if (v.sh > 0) { const used = Math.min(v.sh, rest); v.sh -= used; rest -= used; }
  v.hp -= rest;
  if (v.hp <= 0) { v.hp = 0; kill(m, v, killer); }
  else if (!v.isBot) send(v, { t: 'hp', hp: Math.ceil(v.hp), sh: Math.ceil(v.sh) });
}

function kill(m, v, killer) {
  if (!v.alive) return;
  v.alive = false; m.alive--; if (!v.isBot) m.humansAlive--;
  if (killer && killer !== v) killer.kills++;
  broadcast(m, { t: 'kill', v: v.id, vn: v.name, k: killer && killer !== v ? killer.id : 0, kn: killer && killer !== v ? killer.name : '', a: m.alive, place: m.alive + 1, total: m.total });
  if (m.alive <= 1 || m.humansAlive <= 0) endMatch(m);
}

function endMatch(m) {
  if (m.ended) return;
  m.ended = true;
  const winner = [...m.players.values(), ...m.bots.values()].find(c => c.alive);
  broadcast(m, { t: 'end', w: winner ? winner.id : 0, wn: winner ? winner.name : '' });
  for (const c of m.players.values()) { c.state = 'idle'; c.match = null; c.alive = false; pres(c); }
  matches.delete(m);
  console.log(`[match ${m.id}] ended, winner: ${winner ? winner.name : 'none'}`);
}

function segPointDist(px, py, pz, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2], L2 = vx * vx + vy * vy + vz * vz;
  const t = L2 > 0 ? clamp(((px - a[0]) * vx + (py - a[1]) * vy + (pz - a[2]) * vz) / L2, 0, 1) : 0;
  return Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t), pz - (a[2] + vz * t));
}

// ---------- server-side bots (only exist when the lobby voted to fill with bots) ----------
// Bots do not know about trees/huts (the server has no scenery); they simply walk the island and fight.
function botThink(m, b, now, dt, zr) {
  let tgt = null, best = 1e9;
  const consider = o => { if (o === b || !o.alive) return; const d = Math.hypot(o.x - b.x, o.z - b.z); if (d < best) { best = d; tgt = o; } };
  for (const c of m.players.values()) consider(c);
  for (const o of m.bots.values()) consider(o);
  if (best > 60) tgt = null;
  let dx = 0, dz = 0, moving = false, sprint = false;
  if (Math.hypot(b.x, b.z) > zr - 6) { dx = -b.x; dz = -b.z; moving = sprint = true; } // run back into the safe zone
  else if (tgt) {
    const fx = (tgt.x - b.x) / best, fz = (tgt.z - b.z) / best;
    b.strafeT -= dt; if (b.strafeT <= 0) { b.strafe = Math.random() < 0.5 ? -1 : 1; b.strafeT = 1 + Math.random() * 2; }
    moving = true;
    if (best > 26) { dx = fx; dz = fz; sprint = best > 40; }
    else if (best < 10) { dx = -fx; dz = -fz; }
    else { dx = -fz * b.strafe; dz = fx * b.strafe; }
  } else {
    b.wt -= dt;
    if (b.wt <= 0 || Math.hypot(b.wx - b.x, b.wz - b.z) < 3) { const a = Math.random() * Math.PI * 2, rr = Math.random() * Math.max(10, zr - 12); b.wx = Math.sin(a) * rr; b.wz = Math.cos(a) * rr; b.wt = 8 + Math.random() * 8; }
    dx = b.wx - b.x; dz = b.wz - b.z; moving = true;
  }
  if (moving) {
    const l = Math.hypot(dx, dz) || 1, sp = sprint ? BOT_SPRINT : BOT_WALK;
    b.x += dx / l * sp * dt; b.z += dz / l * sp * dt;
    const d = Math.hypot(b.x, b.z); if (d > PLAYABLE_EDGE) { b.x *= PLAYABLE_EDGE / d; b.z *= PLAYABLE_EDGE / d; }
  }
  b.flags = (moving ? 1 : 0) | (moving && sprint ? 2 : 0);
  if (tgt) b.yaw = Math.atan2(-(tgt.x - b.x), -(tgt.z - b.z));
  else if (moving) b.yaw = Math.atan2(-dx, -dz);
  if (!tgt || best > 48 || now < b.nextShot || now - m.t0 < SPAWN_PROTECT_MS) return;
  b.nextShot = now + 450 + Math.random() * 550;
  const oy = 1.4;
  let sx = tgt.x - b.x, sy = 1.3 - oy, sz = tgt.z - b.z; const l = Math.hypot(sx, sy, sz) || 1, spread = 0.05 + best / 800;
  sx = sx / l + (Math.random() - 0.5) * spread * 2; sy = sy / l + (Math.random() - 0.5) * spread; sz = sz / l + (Math.random() - 0.5) * spread * 2;
  const l2 = Math.hypot(sx, sy, sz) || 1, d = [sx / l2, sy / l2, sz / l2], sid = ++b.seq;
  const o = [r2(b.x + d[0] * 1.2), oy, r2(b.z + d[2] * 1.2)];
  if (tgt.isBot) { if (Math.random() < 0.25) damage(m, tgt, BOT_DAMAGE, b); } // bot vs bot: resolved instantly
  else m.shots.set(b.id + ':' + sid, { t: now, o, d, used: false, dmg: BOT_DAMAGE, by: b.id, bot: true }); // human victim's client reports the hit
  broadcast(m, { t: 'shot', s: b.id, i: sid, o, d: d.map(v => Math.round(v * 1000) / 1000) });
}

function botsUpdate(m, now, dt, zr) {
  for (const b of [...m.bots.values()]) { if (m.ended) return; if (b.alive) botThink(m, b, now, dt, zr); }
  // player bullets vs bots (bots are server-side only, so the server checks the bullet path)
  const lifeMs = BULLET_LIFE * 1000;
  for (const s of m.shots.values()) {
    if (s.bot || s.used) continue;
    const a0 = Math.min(s.last || s.t, s.t + lifeMs), a1 = Math.min(now, s.t + lifeMs);
    s.last = now;
    if (a1 <= a0) continue;
    const p0 = [s.o[0] + s.d[0] * BULLET_SPEED * (a0 - s.t) / 1000, s.o[1] + s.d[1] * BULLET_SPEED * (a0 - s.t) / 1000, s.o[2] + s.d[2] * BULLET_SPEED * (a0 - s.t) / 1000];
    const p1 = [s.o[0] + s.d[0] * BULLET_SPEED * (a1 - s.t) / 1000, s.o[1] + s.d[1] * BULLET_SPEED * (a1 - s.t) / 1000, s.o[2] + s.d[2] * BULLET_SPEED * (a1 - s.t) / 1000];
    for (const b of m.bots.values()) {
      if (!b.alive || segPointDist(b.x, 1.3, b.z, p0, p1) > 1.4) continue;
      s.used = true;
      damage(m, b, PLAYER_DAMAGE, m.players.get(s.by) || null);
      break;
    }
    if (m.ended) return;
  }
}

function matchTick(m) {
  if (m.ended) return;
  const now = Date.now(), zr = zoneRadius(m), dt = clamp((now - m.lastTick) / 1000, 0.01, 0.2);
  m.lastTick = now;
  if (now - m.lastStorm >= 1000) {
    m.lastStorm = now;
    for (const c of [...m.players.values(), ...m.bots.values()]) if (c.alive && Math.hypot(c.x, c.z) > zr) damage(m, c, STORM_DAMAGE, null);
    if (m.ended) return;
  }
  if (m.bots.size) { botsUpdate(m, now, dt, zr); if (m.ended) return; }
  for (const [k, s] of m.shots) if (now - s.t > 3000) m.shots.delete(k);
  const arr = [];
  for (const c of m.players.values()) if (c.alive) arr.push([c.id, r2(c.x), r2(c.z), r2(c.yaw), c.flags]);
  for (const c of m.bots.values()) if (c.alive) arr.push([c.id, r2(c.x), r2(c.z), r2(c.yaw), c.flags]);
  const msg = JSON.stringify({ t: 'snap', p: arr, zr: r2(zr), a: m.alive });
  for (const c of m.players.values()) if (c.alive) sendRaw(c, msg);
}

// ---------- disconnects, timers ----------
function onDisconnect(c) {
  if (c.gone) return;
  c.gone = true;
  connections.delete(c.id);
  if (c.user) { const set = byUser.get(c.user); if (set) { set.delete(c); if (!set.size) byUser.delete(c.user); } notifyPresence(c.user); }
  const n = (ipCounts.get(c.ip) || 1) - 1;
  if (n <= 0) ipCounts.delete(c.ip); else ipCounts.set(c.ip, n);
  if (lobby.delete(c)) updateLobby();
  if (c.match && !c.match.ended && c.alive) kill(c.match, c, null); // leaving = eliminated
}

setInterval(() => { for (const m of [...matches]) matchTick(m); }, 1000 / TICK_HZ);
setInterval(() => { // 1 Hz: lobby countdown
  if (lobbyStartAt && Date.now() >= lobbyStartAt && canStart()) launchMatch();
  else if (lobby.size) broadcastLobby();
}, 1000);
setInterval(() => { // keep-alive: drop silent connections
  const now = Date.now();
  for (const c of connections.values()) {
    if (now - c.lastSeen > 45000) { closeConn(c, 1001); continue; }
    try { c.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch (e) {}
  }
}, 15000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`Dropzone Royale server on http://localhost:${PORT}  (min ${MIN_PLAYERS}, max ${MAX_PLAYERS} players, lobby ${LOBBY_COUNTDOWN_MS / 1000}s)`));
}
module.exports = { server };
