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
const T = require('./terrain.js'); // shared height function: hills and lakes (same file the browser loads)
const MAP_SCALE = T.MAP_SCALE;      // from terrain.js, same as the browser
const PLAYABLE_EDGE = 106 * MAP_SCALE;
const ZONE_START = 108 * MAP_SCALE; // whole island, castle included
const ZONE_END = 17 * MAP_SCALE;
const ZONE_DELAY = 150;             // seconds before the storm starts closing
const ZONE_DURATION = 720;          // seconds to close fully (longer because the island is bigger)
const STORM_DAMAGE = 6;             // per second outside the zone
const PLAYER_DAMAGE = 27;
const BULLET_SPEED = 57, BULLET_LIFE = 1.45;
const MAX_SPEED = 17;               // sprint speed in units/second
const PICKUP_COUNT = Math.round(50 * (MAP_SCALE / 1.5) ** 2); // same formula as game.js
const TICK_HZ = 15;
const MAX_MSG = 2048;               // bytes; real messages are far smaller
const BOT_FILL_TO = Math.min(MAX_PLAYERS, Number(process.env.BOT_FILL_TO) || MAX_PLAYERS); // match size when the lobby votes for bots
const BOT_DAMAGE = 14, BOT_WALK = 6.5, BOT_SPRINT = 11, BOT_ID_BASE = 2000000000;
const BOT_NAMES = ['Blaze', 'Viper', 'Nova', 'Rogue', 'Echo', 'Ghost', 'Titan', 'Raven', 'Comet', 'Pixel', 'Storm', 'Ember', 'Jolt', 'Onyx', 'Zephyr', 'Lynx'];

const SKIN_COUNT = 33; // number of skins in game.js (SKINS.length); index 0 is the default skin
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r2 = v => Math.round(v * 100) / 100;

// ---------- static file serving (only the three game files) ----------
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/game.js': 'game.js', '/terrain.js': 'terrain.js', '/assets/Beneath_the_Frosted_Pines.mp3': 'assets/Beneath_the_Frosted_Pines.mp3', '/Beneath_the_Frosted_Pines.mp3': 'Beneath_the_Frosted_Pines.mp3' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mp3': 'audio/mpeg' };

const connections = new Map(); // id -> connection
const lobby = new Set();    // normal online lobby
const lobbyR = new Set();   // RANKED online lobby: signed-in players only, humans only (no bot fill), separate queue
lobby.at = 0; lobbyR.at = 0; lobbyR.ranked = true; // .at = countdown deadline of that lobby
const matches = new Set();
const ipCounts = new Map();
let nextId = 1, nextMatchId = 1;


// Audio needs HTTP Range support (Safari/iOS refuse to play without it, and looping seeks back to the start).
function serveAudio(req, res, filePath) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    const size = st.size, base = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=86400' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0, end = size - 1, status = 200;
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); }
      else { start = Number(m[1]); if (m[2] !== '') end = Math.min(size - 1, Number(m[2])); }
      if (start > end || start >= size) { res.writeHead(416, { 'content-range': 'bytes */' + size }); res.end(); return; }
      status = 206; base['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
    }
    base['content-length'] = end - start + 1;
    res.writeHead(status, base);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, connected: connections.size, lobby: lobby.size, ranked: lobbyR.size, matches: matches.size, accounts: users.size, storage: storageMode() }));
    return;
  }
  const file = STATIC[url];
  if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
  if (path.extname(file) === '.mp3') { serveAudio(req, res, path.join(__dirname, file)); return; }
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
  send(c, { t: 'hello', id: c.id, v: 9 }); // v9 = underground bunker start (humans spawn in the station hall, flag bit 4 = underground), v8 = terrain heights + spectating after death (snapshots keep flowing to eliminated players), v7 = ranked online lobby + server-side rank points, v6 = lobby invites, v5 = lobby roster (names + skins + friend flags), v2 = honours the chosen skin, v3 = accounts + friends, v4 = account ids, shared names, friend picker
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
// An account has a random public id. The client keeps a secret token in localStorage and the server stores only its
// hash, so the token (not the name) proves who you are. Display names are NOT unique: several accounts may share a
// name and are told apart by a short #TAG (the first 4 characters of the id). Typing a name that more than one
// account uses makes the server send back a list so the player can choose who to add; "Name#TAG" picks one directly.
//
// Persistence: accounts and friend lists are saved to DATA_FILE (default users.json next to server.js). Hosts with an
// ephemeral disk (Render free tier, etc.) wipe that file whenever the server restarts or sleeps, which makes every
// OFFLINE player's account disappear until they log in again. To keep accounts permanently on such hosts, also set
// UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (a free Upstash Redis database): the server then keeps a copy there.
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'users.json');
// External database for accounts + friend lists (so they survive a restart/redeploy of the host). Upstash Redis, REST API.
// Accepted names: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (Upstash console) or KV_REST_API_URL / KV_REST_API_TOKEN (Vercel/Upstash integrations).
const envFirst = (...k) => { for (const n of k) { const v = (process.env[n] || '').trim(); if (v) return v; } return ''; };
const REMOTE_URL = envFirst('UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL'), REMOTE_TOKEN = envFirst('UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN');
const REMOTE_KEY = 'dropzone:accounts';
const MAX_USERS = 50000, MAX_FRIENDS = 50, MAX_PICK = 20, USER_RE = /^[A-Za-z0-9_.-]{3,16}$/;
const WEEK_MS = 7 * 24 * 3600 * 1000, MAX_RENAMES = 3;
const PRESENCE_REFRESH_MS = 10000; // friend lists are re-sent this often so a missed update can never stay wrong
const users = new Map();   // account id -> { id, name, th, friends:Set, inc:Set, out:Set, changes:[] }
const byToken = new Map(); // token hash -> account id
const byName = new Map();  // lowercase name -> Set of account ids that use it
const byUser = new Map();  // account id -> Set of live connections
const usedIds = new Set();
let remoteReady = false;   // true once the remote copy was read successfully (never write to it before that)

const tagOf = id => id.slice(0, 4).toUpperCase();
function newId() { let id; do id = crypto.randomBytes(4).toString('hex'); while (usedIds.has(id)); usedIds.add(id); return id; }
function indexName(u) { const k = u.name.toLowerCase(); let s = byName.get(k); if (!s) byName.set(k, s = new Set()); s.add(u.id); }
function unindexName(u) { const k = u.name.toLowerCase(), s = byName.get(k); if (s) { s.delete(u.id); if (!s.size) byName.delete(k); } }

// Loads saved data. Version 2 files are keyed by account id. Older files (no "v") were keyed by lowercase username and
// are converted automatically: every account gets an id and every friend link is re-pointed at it.
function loadData(d) {
  users.clear(); byToken.clear(); byName.clear(); usedIds.clear();
  const raw = (d && d.users) || {}, v2 = !!d && d.v === 2, idOf = new Map();
  if (v2) for (const k of Object.keys(raw)) usedIds.add(k);
  else for (const k of Object.keys(raw)) idOf.set(k, newId());
  const ref = k => (v2 ? k : idOf.get(k));
  const refs = list => new Set((Array.isArray(list) ? list : []).map(ref).filter(Boolean));
  for (const [k, u] of Object.entries(raw)) {
    if (!u || typeof u.name !== 'string' || typeof u.th !== 'string') continue;
    const id = ref(k);
    const acc = { id, name: u.name, th: u.th, rp: Number.isFinite(u.rp) ? Math.max(0, Math.floor(u.rp)) : 0, friends: refs(u.friends), inc: refs(u.inc), out: refs(u.out), changes: Array.isArray(u.changes) ? u.changes.filter(Number.isFinite) : [] };
    users.set(id, acc); byToken.set(acc.th, id); indexName(acc);
  }
  for (const u of users.values()) for (const s of [u.friends, u.inc, u.out]) for (const x of [...s]) if (!users.has(x)) s.delete(x);
}
function snapshot() {
  const o = {};
  for (const [id, u] of users) o[id] = { name: u.name, th: u.th, rp: u.rp || 0, friends: [...u.friends], inc: [...u.inc], out: [...u.out], changes: u.changes || [] };
  return JSON.stringify({ v: 2, users: o });
}
try { loadData(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); console.log(`Loaded ${users.size} accounts from ${DATA_FILE}`); } catch (e) { /* first run */ }

async function remoteCmd(args) { // Upstash Redis REST API: POST the command as a JSON array
  const r = await fetch(REMOTE_URL, { method: 'POST', headers: { authorization: 'Bearer ' + REMOTE_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const REMOTE_RETRY_MS = Number(process.env.REMOTE_RETRY_MS) || 20000;
// Adds accounts that exist only in the remote copy and restores their friend links. Used when the remote database
// comes back after an outage: nothing created in the meantime is lost and nothing remote is overwritten blindly.
function mergeData(d) {
  if (!d || d.v !== 2 || !d.users) return 0;
  let added = 0;
  for (const [id, u] of Object.entries(d.users)) {
    if (!u || typeof u.name !== 'string' || typeof u.th !== 'string' || byToken.has(u.th) || usedIds.has(id)) continue;
    const acc = { id, name: u.name, th: u.th, rp: Number.isFinite(u.rp) ? Math.max(0, Math.floor(u.rp)) : 0, friends: new Set(), inc: new Set(), out: new Set(), changes: Array.isArray(u.changes) ? u.changes.filter(Number.isFinite) : [] };
    usedIds.add(id); users.set(id, acc); byToken.set(acc.th, id); indexName(acc); added++;
  }
  for (const [id, u] of Object.entries(d.users)) {
    const acc = users.get(id);
    if (!acc || !u || acc.th !== u.th) continue;
    for (const [key, set] of [['friends', acc.friends], ['inc', acc.inc], ['out', acc.out]]) for (const x of Array.isArray(u[key]) ? u[key] : []) if (users.has(x)) set.add(x);
  }
  return added;
}
async function syncRemote(initial) {
  const res = await remoteCmd(['GET', REMOTE_KEY]);
  let write = false;
  if (res) {
    const d = JSON.parse(res); // a corrupt value throws here: we never overwrite what we cannot read
    if (initial) { loadData(d); console.log(`Loaded ${users.size} accounts from the remote database`); }
    else { console.log(`Remote database reachable again: merged ${mergeData(d)} accounts from it`); write = true; }
  } else write = users.size > 0; // empty remote database: seed it with what we have
  if (write) await remoteCmd(['SET', REMOTE_KEY, snapshot()]);
  remoteReady = true;
}
async function loadRemote() {
  if (!REMOTE_URL && !REMOTE_TOKEN) return;
  if (!/^https?:\/\//i.test(REMOTE_URL) || !REMOTE_TOKEN) {
    console.error('Remote storage is OFF: set BOTH UPSTASH_REDIS_REST_URL (must start with https:// - the "REST URL", not the redis:// one) and UPSTASH_REDIS_REST_TOKEN.');
    return;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { await syncRemote(true); return; }
    catch (e) { console.error(`Remote database read failed (attempt ${attempt}/3): ${e.message}`); await new Promise(r => setTimeout(r, 1500)); }
  }
  console.error(`WARNING: remote database unreachable. Saving to the local file only; retrying every ${REMOTE_RETRY_MS / 1000}s in the background.`);
  const retry = () => syncRemote(false).then(() => console.log('Remote database connected: accounts are now saved remotely.'))
    .catch(e => { console.error('Remote database still unavailable: ' + e.message); setTimeout(retry, REMOTE_RETRY_MS).unref(); });
  setTimeout(retry, REMOTE_RETRY_MS).unref();
}
// 'remote' = saved to the database, 'remote-down' = database configured but unreachable, 'file' = local disk only
const storageMode = () => (REMOTE_URL || REMOTE_TOKEN ? (remoteReady ? 'remote' : 'remote-down') : 'file');

let saveTimer = null;
function saveUsers() { if (!saveTimer) saveTimer = setTimeout(flushUsers, 1500); }
function flushUsers() {
  saveTimer = null;
  const json = snapshot();
  fs.writeFile(DATA_FILE + '.tmp', json, err => { if (!err) fs.rename(DATA_FILE + '.tmp', DATA_FILE, () => {}); });
  if (remoteReady) remoteCmd(['SET', REMOTE_KEY, json]).catch(e => { console.error('Remote save failed, will retry:', e.message); setTimeout(saveUsers, 10000); });
}
async function shutdownSave() { // SIGTERM on redeploy: don't lose the last second of changes
  if (saveTimer) clearTimeout(saveTimer);
  if (users.size) {
    const json = snapshot();
    try { fs.writeFileSync(DATA_FILE, json); } catch (e) {}
    if (remoteReady) { try { await Promise.race([remoteCmd(['SET', REMOTE_KEY, json]), new Promise(r => setTimeout(r, 3000))]); } catch (e) {} }
  }
  process.exit(0);
}

const hashToken = t => crypto.createHash('sha256').update('dz:' + t).digest('hex');
const regCounts = new Map();
function regLimited(ip) { // max 6 new accounts per IP per hour
  const now = Date.now(); let r = regCounts.get(ip);
  if (!r || now - r.t > 3600000) { r = { t: now, n: 0 }; regCounts.set(ip, r); }
  return ++r.n > 6;
}
const brief = id => { const u = users.get(id); return { id, n: u.name, g: tagOf(id) }; };
function presence(id) { // connections that are closing or already gone never count as online
  const set = byUser.get(id);
  if (!set) return 'offline';
  let s = 'offline';
  for (const c of set) {
    if (c.closing || c.gone) continue;
    if (c.state === 'playing') return 'match';
    if (c.state === 'queued') s = c.lobby === lobbyR ? 'rlobby' : 'lobby'; else if (s === 'offline') s = 'online';
  }
  return s;
}
function friendsMsg(id) {
  const u = users.get(id), rank = { match: 0, rlobby: 1, lobby: 1, online: 2, offline: 3 }, has = k => users.has(k);
  const list = [...u.friends].filter(has).map(k => ({ ...brief(k), s: presence(k) })).sort((a, b) => rank[a.s] - rank[b.s] || a.n.localeCompare(b.n));
  const ch = recentChanges(u);
  return JSON.stringify({ t: 'friends', me: u.name, tag: tagOf(id), rp: u.rp || 0, list, inc: [...u.inc].filter(has).map(brief), out: [...u.out].filter(has).map(brief), left: Math.max(0, MAX_RENAMES - ch.length), nextIn: ch.length >= MAX_RENAMES ? Math.max(0, ch[0] + WEEK_MS - Date.now()) : 0 });
}
function pushFriends(id) {
  const set = byUser.get(id); if (!set || !users.has(id)) return;
  let msg = null;
  for (const c of set) if (c.soc) { msg = msg || friendsMsg(id); sendRaw(c, msg); }
}
function notifyPresence(id) {
  const u = users.get(id); if (!u) return;
  if (invites.has(id) && !['lobby', 'rlobby'].includes(presence(id))) revokeInvites(id); // inviter left the lobby (or started a match / went offline): the invites expire
  for (const fk of u.friends) pushFriends(fk);
}

// Lobby invites. There is one shared online lobby, so "invite" = ask an ONLINE friend to join the lobby you are in.
// The inviter must be in the lobby; the friend must be online and not already in a lobby/match. Invites vanish when the inviter leaves.
const INVITE_COOLDOWN_MS = 5000;
const invites = new Map();    // inviter id -> Set of invited account ids
const inviteSent = new Map(); // 'from:to' -> time of the last invite (anti-spam)
function sendToUser(id, obj) { const set = byUser.get(id); if (!set) return; const msg = JSON.stringify(obj); for (const c of set) if (c.soc) sendRaw(c, msg); }
function revokeInvites(id) {
  const to = invites.get(id); invites.delete(id);
  if (to) for (const t of to) sendToUser(t, { t: 'invite_end', id });
}
function onInvite(c, m) {
  if (!c.user) return;
  const me = users.get(c.user), other = users.get(String(m.id || '')), fb = (ok, text) => send(c, { t: 'fmsg', ok, m: text });
  if (!other || !me.friends.has(other.id)) return fb(false, 'You can only invite friends.');
  const myPs = presence(me.id);
  if (myPs !== 'lobby' && myPs !== 'rlobby') return fb(false, 'Join the online lobby first (press MULTIPLAYER), then invite your friends.');
  const ps = presence(other.id);
  if (ps === 'offline') return fb(false, other.name + ' is offline.');
  if (ps === 'lobby' || ps === 'rlobby') return fb(false, other.name + ' is already in the lobby.');
  if (ps === 'match') return fb(false, other.name + ' is in a match.');
  const key = me.id + ':' + other.id, now = Date.now();
  if (now - (inviteSent.get(key) || 0) < INVITE_COOLDOWN_MS) return fb(false, 'You just invited ' + other.name + '. Wait a few seconds.');
  inviteSent.set(key, now);
  if (!invites.has(me.id)) invites.set(me.id, new Set());
  invites.get(me.id).add(other.id);
  sendToUser(other.id, { t: 'invite', id: me.id, n: me.name, g: tagOf(me.id), r: myPs === 'rlobby' ? 1 : 0 });
  fb(true, 'Invite sent to ' + other.name + '.');
}
const pres = c => { if (c.user) notifyPresence(c.user); };

function onAuth(c, m) {
  if (c.user) return;
  const name = String(m.name || '').trim(), tok = String(m.token || '');
  if (!/^[0-9a-f]{32,64}$/.test(tok)) { send(c, { t: 'auth_fail', r: 'invalid' }); return; }
  const th = hashToken(tok);
  let id = byToken.get(th), u = id ? users.get(id) : null, created = false;
  if (!u) { // first time this token is seen (or the server lost its data): create an account with the chosen name
    if (!USER_RE.test(name)) { send(c, { t: 'auth_fail', r: 'invalid' }); return; }
    if (users.size >= MAX_USERS || regLimited(c.ip)) { send(c, { t: 'auth_fail', r: 'full' }); return; }
    id = newId(); u = { id, name, th, rp: 0, friends: new Set(), inc: new Set(), out: new Set(), changes: [] };
    users.set(id, u); byToken.set(th, id); indexName(u); saveUsers(); created = true;
  }
  c.user = id; c.soc = !!m.soc;
  if (!byUser.has(id)) byUser.set(id, new Set());
  byUser.get(id).add(c);
  send(c, { t: 'auth_ok', name: u.name, id, tag: tagOf(id), store: storageMode(), fresh: created ? 1 : 0, rp: u.rp || 0 });
  if (c.soc) pushFriends(id);
  notifyPresence(id);
}

function befriend(me, other) {
  me.inc.delete(other.id); me.out.delete(other.id); other.inc.delete(me.id); other.out.delete(me.id);
  me.friends.add(other.id); other.friends.add(me.id);
}
// Accounts matching what the player typed: "Name" (every account with that name) or "Name#TAG" (one account).
function findByName(raw) {
  let q = String(raw || '').trim(), tag = '';
  const h = q.lastIndexOf('#');
  if (h > 0) { tag = q.slice(h + 1).toLowerCase(); q = q.slice(0, h).trim(); }
  const set = byName.get(q.toLowerCase());
  if (!set) return [];
  const ids = [...set];
  return tag ? ids.filter(id => id.startsWith(tag)) : ids;
}
function onFriend(c, m) {
  if (!c.user) return;
  const me = users.get(c.user), fb = (ok, text) => send(c, { t: 'fmsg', ok, m: text });
  let other = null;
  if (m.t === 'fadd' && !(typeof m.id === 'string' && m.id)) { // added by typed name
    const found = findByName(m.n), cands = found.filter(id => id !== c.user);
    if (!cands.length) return fb(false, found.length ? "That's your own account." : 'No player with that username.');
    if (cands.length > 1) { // several players share this name: let the player choose
      const rel = id => (me.friends.has(id) ? 'friend' : me.out.has(id) ? 'sent' : '');
      return send(c, { t: 'fpick', q: users.get(cands[0]).name, c: cands.slice(0, MAX_PICK).map(id => ({ ...brief(id), s: presence(id), rel: rel(id) })) });
    }
    other = users.get(cands[0]);
  } else other = users.get(String(m.id || '')) || null;
  if (m.t === 'fadd') {
    if (!other) return fb(false, 'No player with that username.');
    if (other.id === me.id) return fb(false, "That's your own account.");
    if (me.friends.has(other.id)) return fb(false, other.name + ' is already your friend.');
    if (me.out.has(other.id)) return fb(false, 'You already sent ' + other.name + ' a request.');
    if (me.inc.has(other.id)) { befriend(me, other); fb(true, 'You and ' + other.name + ' are now friends!'); }
    else {
      if (me.friends.size >= MAX_FRIENDS || me.out.size >= MAX_FRIENDS || other.inc.size >= MAX_FRIENDS) return fb(false, 'Friend list is full.');
      me.out.add(other.id); other.inc.add(me.id); fb(true, 'Friend request sent to ' + other.name + '#' + tagOf(other.id) + '.');
    }
  } else if (m.t === 'faccept') {
    if (!other || !me.inc.has(other.id)) return;
    befriend(me, other); fb(true, 'You are now friends with ' + other.name + '.');
  } else if (m.t === 'fdecline') {
    if (!other) return;
    me.inc.delete(other.id); other.out.delete(me.id);
  } else if (m.t === 'fremove') { // removes a friend or cancels a sent request
    if (!other) return;
    me.friends.delete(other.id); me.out.delete(other.id);
    other.friends.delete(me.id); other.inc.delete(me.id);
  }
  saveUsers(); pushFriends(me.id); if (other) pushFriends(other.id);
}

// Username changes: 3 per rolling 7 days. Names may be shared, so there is no "already taken" check.
function recentChanges(u) { const now = Date.now(); u.changes = (u.changes || []).filter(t => now - t < WEEK_MS); return u.changes; }
function onRename(c, m) {
  if (!c.user) return;
  const id = c.user, u = users.get(id), name = String(m.name || '').trim();
  const fb = (ok, text) => send(c, { t: 'rename_res', ok, m: text, name: u.name });
  if (!USER_RE.test(name)) return fb(false, 'Use 3–16 letters, numbers, _ . or -');
  if (name === u.name) return fb(false, 'That is already your username.');
  const ch = recentChanges(u);
  if (ch.length >= MAX_RENAMES) {
    const h = Math.ceil((ch[0] + WEEK_MS - Date.now()) / 3600000);
    return fb(false, 'You can change your username 3 times a week. Try again in ' + (h >= 24 ? Math.floor(h / 24) + 'd ' + (h % 24) + 'h' : h + 'h') + '.');
  }
  ch.push(Date.now());
  unindexName(u); u.name = name; indexName(u);
  const conns = byUser.get(id);
  if (conns) for (const x of conns) if (x.state !== 'playing') x.name = name;
  saveUsers();
  fb(true, 'Username changed to ' + name + '. Your friends can see the new name.');
  pushFriends(id);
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
      else if (byName.has(name.toLowerCase())) name = 'Guest' + c.id; // guests cannot copy a registered name
      if (!name) name = 'Player' + c.id;
      const sk = Number(m.skin); // cosmetic only: any valid skin index is allowed
      c.pref = Number.isInteger(sk) && sk >= 0 && sk < SKIN_COUNT ? sk : -1;
      const S = m.ranked ? lobbyR : lobby;
      if (S.ranked && !c.user) { send(c, { t: 'lobby_err', m: 'Ranked needs a username: claim one in the Friends panel first.' }); return; }
      c.name = name; c.state = 'queued'; c.vote = null; c.lobby = S;
      S.add(c);
      pres(c);
      updateLobby(S);
      break;
    }
    case 'leave':
      if (c.state === 'queued') { const S = c.lobby || lobby; S.delete(c); c.state = 'idle'; send(c, { t: 'left' }); pres(c); updateLobby(S); }
      break;
    case 'vote': // lobby vote: fill empty slots with bots? true = yes, false = no, null = clear
      if (c.state === 'queued' && c.lobby !== lobbyR) { c.vote = m.v === true ? true : m.v === false ? false : null; updateLobby(c.lobby); }
      break;
    case 'auth': onAuth(c, m); break;
    case 'rename': onRename(c, m); break;
    case 'finvite': onInvite(c, m); break;
    case 'fadd': case 'faccept': case 'fdecline': case 'fremove': onFriend(c, m); break;
    case 'st': onState(c, m, now); break;
    case 'shoot': onShoot(c, m, now); break;
    case 'hit': onHit(c, m, now); break;
    case 'pk': onPickup(c, m); break;
  }
}

// ---------- lobby / matchmaking ----------
function votes(S) { let y = 0, n = 0; for (const c of S) { if (c.vote === true) y++; else if (c.vote === false) n++; } return { y, n }; }
// Bots fill the empty slots when more lobby players voted YES than NO. The ranked lobby never uses bots.
function botsPass(S) { if (S.ranked) return false; const v = votes(S); return v.y > 0 && v.y > v.n; }
function canStart(S) { return S.size >= MIN_PLAYERS || (!S.ranked && S.size >= 1 && S.size < BOT_FILL_TO && botsPass(S)); }
function lobbyInfo(to, S) {
  const v = votes(S);
  // roster for the 3D lobby: name, skin and whether that player is one of the recipient's friends
  const fr = to && to.user && users.get(to.user) ? users.get(to.user).friends : null;
  const p = [...S].slice(0, MAX_PLAYERS).map(c => ({ i: c.id, n: c.name, s: c.pref >= 0 ? c.pref : 0, f: fr && c.user && fr.has(c.user) ? 1 : 0, me: c === to ? 1 : 0 }));
  return { t: 'lobby', n: S.size, max: MAX_PLAYERS, min: MIN_PLAYERS, in: S.at ? Math.max(0, Math.ceil((S.at - Date.now()) / 1000)) : -1, yb: v.y, nb: v.n, bots: botsPass(S) ? 1 : 0, fill: BOT_FILL_TO, rk: S.ranked ? 1 : 0, p };
}
function broadcastLobby(S) { for (const c of S) sendRaw(c, JSON.stringify(lobbyInfo(c, S))); }
function updateLobby(S) {
  if (S.size >= MAX_PLAYERS) { launchMatch(S); return; }
  if (canStart(S)) { if (!S.at) S.at = Date.now() + LOBBY_COUNTDOWN_MS; }
  else S.at = 0;
  broadcastLobby(S);
}

// Ranked online: rank points (RP) live on the ACCOUNT on the server, so they cannot be edited in the browser.
// Every ranked match gives a flat RANK_POINTS_PER_MATCH points to each player, win or lose.
const RANK_POINTS_PER_MATCH = 50;
function awardRank(m, c, place) {
  if (!m.ranked || !c.user || c.ranked) return;
  const u = users.get(c.user); if (!u) return;
  c.ranked = true; // only once per match
  const before = u.rp || 0; u.rp = before + RANK_POINTS_PER_MATCH; saveUsers();
  send(c, { t: 'rank', rp: u.rp, d: RANK_POINTS_PER_MATCH, place, total: m.total, k: c.kills });
  pushFriends(u.id);
}

function launchMatch(S) {
  const withBots = botsPass(S);
  const list = [...S].slice(0, MAX_PLAYERS);
  S.clear(); S.at = 0;
  if (!list.length) return;
  const nb = withBots ? Math.max(0, BOT_FILL_TO - list.length) : 0, total = list.length + nb, t = Date.now();
  const m = { ranked: !!S.ranked, id: nextMatchId++, players: new Map(), bots: new Map(), t0: t, alive: total, humansAlive: list.length, total, claimed: new Set(), shots: new Map(), ended: false, lastStorm: t, lastTick: t };
  const base = Math.random() * Math.PI * 2, slots = Array.from({ length: total }, (_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
  const spawn = k => { const a = base + (slots[k] / total) * Math.PI * 2 + (Math.random() - 0.5) * 0.25, r = 47 * MAP_SCALE + Math.random() * 27 * MAP_SCALE; return [Math.sin(a) * r, Math.cos(a) * r]; };
  list.forEach((c, i) => {
    spawn(i); const bk = Math.floor(Math.random() * T.BUNKER.count), [lx, lz] = T.bunkerSpawn(Math.random), x = lx, z = T.BUNKER.centers[bk] + lz; // humans start in the underground station hall; bots stay on the surface ring
    Object.assign(c, { under: 1, protectUntil: 0, ranked: false, place: 0, match: m, state: 'playing', alive: true, hp: 100, sh: 50, kills: 0, x, z, yaw: 0, flags: 4, lastSt: m.t0, lastShot: 0, violations: 0, skin: c.pref >= 0 ? c.pref : 1 + (i % (SKIN_COUNT - 1)) });
    m.players.set(c.id, c);
  });
  for (let k = 0; k < nb; k++) {
    const [x, z] = spawn(list.length + k);
    const nm = BOT_NAMES[k % BOT_NAMES.length] + (k >= BOT_NAMES.length ? ' ' + (Math.floor(k / BOT_NAMES.length) + 1) : '');
    m.bots.set(BOT_ID_BASE + k, { id: BOT_ID_BASE + k, isBot: true, name: 'BOT ' + nm, match: m, alive: true, hp: 100, sh: 50, kills: 0, x, z, yaw: 0, flags: 0, skin: 1 + (k % (SKIN_COUNT - 1)), seq: 0, nextShot: t + 1500 + Math.random() * 2000, wx: 0, wz: 0, wt: 0, strafe: 1, strafeT: 0 });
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
  const goingUp = c.under && !(((m.f | 0) & 4)) && T.STATIONS.some(p => Math.hypot(p[0] - x, p[1] - z) < 9); // teleport pad -> station: the only allowed big jump
  if (goingUp) { c.x = x; c.z = z; c.vx = 0; c.vz = 0; }
  const dx = x - c.x, dz = z - c.z, dist = Math.hypot(dx, dz), maxD = MAX_SPEED * 1.2 * dt + 1.5;
  let nx = x, nz = z;
  if (dist > maxD) { // moving faster than possible: clamp and tell the client where it really is
    const k = maxD / dist; nx = c.x + dx * k; nz = c.z + dz * k;
    if (++c.violations > 400) { closeConn(c, 1008); return; }
    if (now - c.lastFix > 250) { c.lastFix = now; send(c, { t: 'fix', x: r2(nx), z: r2(nz) }); }
  }
  const d = Math.hypot(nx, nz);
  if (d > PLAYABLE_EDGE) { nx *= PLAYABLE_EDGE / d; nz *= PLAYABLE_EDGE / d; }
  c.vx = clamp((c.vx || 0) + ((nx - c.x) / dt - (c.vx || 0)) * 0.5, -25, 25); c.vz = clamp((c.vz || 0) + ((nz - c.z) / dt - (c.vz || 0)) * 0.5, -25, 25); // velocity, so bots can lead their shots
  c.x = nx; c.z = nz;
  c.yaw = clamp(yaw, -50, 50);
  const wasUnder = c.under; c.under = ((m.f | 0) & 4) ? 1 : 0; if (wasUnder && !c.under) c.protectUntil = now + 3000; // surfacing gives a short grace period
  c.flags = ((m.f | 0) & 3) | (c.under ? 4 : 0);
}

const isVec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function onShoot(c, m, now) {
  if (c.state !== 'playing' || !c.alive) return;
  if (now - c.lastShot < 80) return; // fire-rate limit (real cooldown is 115ms)
  if (c.under) return; // the bunker is a no-weapons safe zone
  if (!isVec3(m.o) || !isVec3(m.d)) return;
  const gy = T.H(c.x, c.z);
  if (Math.hypot(m.o[0] - c.x, m.o[2] - c.z) > 8 || m.o[1] < gy - 1.5 || m.o[1] > gy + 6) return; // must start near the shooter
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
  if (c.under || now < (c.protectUntil || 0)) return;
  if (now - rec.t > 2200 || now - match.t0 < SPAWN_PROTECT_MS) return;
  if (pointSegDist(c.x, T.H(c.x, c.z) + 1.3, c.z, rec.o, rec.d, BULLET_SPEED * BULLET_LIFE) > 4.5) return; // bullet never went near you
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
  if (v.isBot && killer && killer !== v) { v.attacker = killer; v.alertT = 5; v.strafeT = Math.min(v.strafeT || 1, 0.12); } // bots turn on whoever shot them
  let rest = amount;
  if (v.sh > 0) { const used = Math.min(v.sh, rest); v.sh -= used; rest -= used; }
  v.hp -= rest;
  if (v.hp <= 0) { v.hp = 0; kill(m, v, killer); }
  else if (!v.isBot) send(v, { t: 'hp', hp: Math.ceil(v.hp), sh: Math.ceil(v.sh) });
}

function humansPresent(m) { for (const c of m.players.values()) if (!c.gone && !c.closing) return true; return false; }

function kill(m, v, killer) {
  if (!v.alive) return;
  v.alive = false; m.alive--; if (!v.isBot) m.humansAlive--;
  v.place = m.alive + 1;
  if (killer && killer !== v) killer.kills++;
  broadcast(m, { t: 'kill', v: v.id, vn: v.name, k: killer && killer !== v ? killer.id : 0, kn: killer && killer !== v ? killer.name : '', a: m.alive, place: m.alive + 1, total: m.total });
  if (!v.isBot) awardRank(m, v, v.place);
  if (m.alive <= 1 || !humansPresent(m)) endMatch(m);
}

function endMatch(m) {
  if (m.ended) return;
  m.ended = true;
  const winner = [...m.players.values(), ...m.bots.values()].find(c => c.alive);
  if (winner && !winner.isBot) awardRank(m, winner, 1);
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
function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) * 2; }
function interceptTime(dx, dz, vx, vz, s) { // time for a bullet of speed s to meet a target moving at (vx, vz)
  const a = vx * vx + vz * vz - s * s, b = 2 * (dx * vx + dz * vz), c = dx * dx + dz * dz, fallback = Math.sqrt(c) / s;
  let t = fallback;
  if (Math.abs(a) > 1e-4) {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) { const q = Math.sqrt(disc), t1 = (-b - q) / (2 * a), t2 = (-b + q) / (2 * a); t = t1 > 0 && t2 > 0 ? Math.min(t1, t2) : Math.max(t1, t2); if (!(t > 0)) t = fallback; }
  }
  return Math.min(t, 2.2);
}
// Each bot has a skill (0.45-1.0): aim accuracy, reaction time, burst size and fire rate. Bots lead moving targets, shoot in bursts,
// strafe unpredictably, retreat when hurt, flee the storm and turn on whoever shot them.
function botThink(m, b, now, dt, zr) {
  if (b.skill === undefined) Object.assign(b, { skill: 0.45 + Math.random() * 0.55, pref: 14 + Math.random() * 16, burstLeft: 0, shotT: 0, shotIdx: 0, reactT: 0, vx: 0, vz: 0, tgt: null, tgtHold: 0, alertT: 0, attacker: null, hunter: Math.random() < 0.45 });
  b.tgtHold -= dt; b.alertT -= dt;
  if (!b.tgt || !b.tgt.alive || b.tgtHold <= 0) {
    let t = null, bd = 60;
    if (b.alertT > 0 && b.attacker && b.attacker.alive && Math.hypot(b.attacker.x - b.x, b.attacker.z - b.z) < 100) t = b.attacker;
    else {
      const consider = o => { if (o === b || !o.alive || o.under) return; const d = Math.hypot(o.x - b.x, o.z - b.z); if (d < bd) { bd = d; t = o; } };
      for (const c of m.players.values()) consider(c);
      for (const o of m.bots.values()) consider(o);
    }
    if (t !== b.tgt) { b.reactT = (0.25 + Math.random() * 0.4) * (1.45 - b.skill); b.burstLeft = 0; }
    b.tgt = t; b.tgtHold = 0.9 + Math.random() * 0.8;
  }
  const tgt = b.tgt, best = tgt ? Math.hypot(tgt.x - b.x, tgt.z - b.z) : 1e9, hurt = b.hp + b.sh < 38;
  let dx = 0, dz = 0, sprint = false;
  if (Math.hypot(b.x, b.z) > zr - 6) { dx = -b.x; dz = -b.z; sprint = true; } // run back into the safe zone first
  else if (tgt) {
    const fx = (tgt.x - b.x) / (best || 1), fz = (tgt.z - b.z) / (best || 1);
    b.strafeT -= dt; if (b.strafeT <= 0) { b.strafe = -b.strafe || 1; b.strafeT = 0.7 + Math.random() * 1.5; }
    if (hurt) { dx = -fx - fz * b.strafe * 0.6; dz = -fz + fx * b.strafe * 0.6; sprint = true; } // retreat while hurt
    else {
      if (best > b.pref + 7) { dx += fx; dz += fz; sprint = best > 40; } else if (best < b.pref - 6) { dx -= fx; dz -= fz; }
      dx += -fz * b.strafe * 0.85; dz += fx * b.strafe * 0.85;
    }
  } else {
    b.wt -= dt;
    if (b.wt <= 0 || Math.hypot(b.wx - b.x, b.wz - b.z) < 3) { const a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * Math.max(10, zr * 0.72); b.wx = Math.sin(a) * rr; b.wz = Math.cos(a) * rr; b.wt = 8 + Math.random() * 8;
      if (b.hunter) { // hunters head for the closest human instead of wandering
        let hp = null, hd = 1e9; for (const c of m.players.values()) { if (!c.alive || c.under) continue; const d = Math.hypot(c.x - b.x, c.z - b.z); if (d < hd) { hd = d; hp = c; } }
        if (hp && hd < 260) { b.wx = hp.x + (Math.random() - 0.5) * 40; b.wz = hp.z + (Math.random() - 0.5) * 40; b.wt = 5 + Math.random() * 3; }
      } }
    dx = b.wx - b.x; dz = b.wz - b.z;
  }
  const l = Math.hypot(dx, dz), moving = l > 0.01, sp = sprint ? BOT_SPRINT : BOT_WALK;
  if (moving) {
    b.x += dx / l * sp * dt; b.z += dz / l * sp * dt;
    const d = Math.hypot(b.x, b.z); if (d > PLAYABLE_EDGE) { b.x *= PLAYABLE_EDGE / d; b.z *= PLAYABLE_EDGE / d; }
    b.vx = dx / l * sp; b.vz = dz / l * sp;
  } else { b.vx = 0; b.vz = 0; }
  b.flags = (moving ? 1 : 0) | (moving && sprint ? 2 : 0);
  if (tgt) b.yaw = Math.atan2(-(tgt.x - b.x), -(tgt.z - b.z));
  else if (moving) b.yaw = Math.atan2(-dx, -dz);
  if (b.reactT > 0) b.reactT -= dt;
  if (!tgt || best > 52 || now - m.t0 < SPAWN_PROTECT_MS) { b.burstLeft = 0; return; }
  if (b.burstLeft > 0) { b.shotT -= dt; if (b.shotT > 0) return; }
  else {
    if (b.reactT > 0 || now < b.nextShot) return;
    b.burstLeft = 2 + (b.skill > 0.7 ? 1 : 0) + (Math.random() < 0.3 ? 1 : 0); b.shotIdx = 0;
  }
  b.burstLeft--; b.shotT = 0.11 + Math.random() * 0.04;
  if (b.burstLeft <= 0) b.nextShot = now + (1100 + Math.random() * 900) * (1.25 - 0.5 * b.skill);
  // aim where the target is going, with an error that grows with distance and shrinks with skill
  const gyB = T.H(b.x, b.z), oy = gyB + 1.4, tvx = tgt.vx || 0, tvz = tgt.vz || 0, tv = Math.hypot(tvx, tvz);
  const t = interceptTime(tgt.x - b.x, tgt.z - b.z, tvx, tvz, BULLET_SPEED), lead = 0.55 + 0.45 * b.skill;
  const sigma = (0.075 - 0.055 * b.skill) * (1 + Math.min(1, tv / 12) * 0.35) * (moving ? 1.15 : 1) * (1 + b.shotIdx * 0.18);
  b.shotIdx++;
  let ax = tgt.x + tvx * t * lead, az = tgt.z + tvz * t * lead, ay = T.H(tgt.x, tgt.z) + 1.25;
  const hx = ax - b.x, hz = az - b.z, hl = Math.hypot(hx, hz) || 1, err = gauss() * sigma * hl;
  ax += -hz / hl * err; az += hx / hl * err; ay += gauss() * sigma * hl * 0.5;
  let sx = ax - b.x, sy = ay - oy, sz = az - b.z; const sl = Math.hypot(sx, sy, sz) || 1;
  const d = [sx / sl, sy / sl, sz / sl], sid = ++b.seq;
  const o = [r2(b.x + d[0] * 1.2), oy, r2(b.z + d[2] * 1.2)];
  if (tgt.isBot) { if (Math.random() < clamp(0.5 * b.skill - best / 170 + 0.1, 0.05, 0.5)) damage(m, tgt, BOT_DAMAGE, b); } // bot vs bot: resolved instantly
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
      if (!b.alive || segPointDist(b.x, T.H(b.x, b.z) + 1.3, b.z, p0, p1) > 1.4) continue;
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
    for (const c of [...m.players.values(), ...m.bots.values()]) if (c.alive && !c.under && Math.hypot(c.x, c.z) > zr) damage(m, c, STORM_DAMAGE, null);
    if (m.ended) return;
  }
  if (m.bots.size) { botsUpdate(m, now, dt, zr); if (m.ended) return; }
  for (const [k, s] of m.shots) if (now - s.t > 3000) m.shots.delete(k);
  const arr = [];
  for (const c of m.players.values()) if (c.alive) arr.push([c.id, r2(c.x), r2(c.z), r2(c.yaw), c.flags]);
  for (const c of m.bots.values()) if (c.alive) arr.push([c.id, r2(c.x), r2(c.z), r2(c.yaw), c.flags]);
  const msg = JSON.stringify({ t: 'snap', p: arr, zr: r2(zr), a: m.alive });
  for (const c of m.players.values()) sendRaw(c, msg); // eliminated players keep receiving snapshots so they can spectate
}

// ---------- disconnects, timers ----------
function onDisconnect(c) {
  if (c.gone) return;
  c.gone = true;
  connections.delete(c.id);
  if (c.user) { const set = byUser.get(c.user); if (set) { set.delete(c); if (!set.size) byUser.delete(c.user); } notifyPresence(c.user); }
  const n = (ipCounts.get(c.ip) || 1) - 1;
  if (n <= 0) ipCounts.delete(c.ip); else ipCounts.set(c.ip, n);
  for (const S of [lobby, lobbyR]) if (S.delete(c)) updateLobby(S);
  if (c.match && !c.match.ended && c.alive) kill(c.match, c, null); // leaving = eliminated
  else if (c.match && !c.match.ended && !humansPresent(c.match)) endMatch(c.match); // the last spectator left
}

setInterval(() => { for (const m of [...matches]) matchTick(m); }, 1000 / TICK_HZ);
setInterval(() => { // 1 Hz: lobby countdown
  for (const S of [lobby, lobbyR]) {
    if (S.at && Date.now() >= S.at && canStart(S)) launchMatch(S);
    else if (S.size) broadcastLobby(S);
  }
}, 1000);
setInterval(() => { // re-send every friend list so presence can never stay stale (e.g. after a missed update)
  for (const id of [...byUser.keys()]) pushFriends(id);
  const now = Date.now(); for (const [k, t] of inviteSent) if (now - t > 60000) inviteSent.delete(k);
}, PRESENCE_REFRESH_MS).unref();
setInterval(() => { // keep-alive: drop silent connections
  const now = Date.now();
  for (const c of connections.values()) {
    if (now - c.lastSeen > 45000) { closeConn(c, 1001); continue; }
    try { c.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch (e) {}
  }
}, 15000).unref();

if (require.main === module) {
  process.on('SIGTERM', shutdownSave); process.on('SIGINT', shutdownSave);
  loadRemote().then(() => server.listen(PORT, () => {
    console.log(`Dropzone Royale server on http://localhost:${PORT}  (min ${MIN_PLAYERS}, max ${MAX_PLAYERS} players, lobby ${LOBBY_COUNTDOWN_MS / 1000}s)${remoteReady ? ', remote account storage ON' : ''}`);
    try { // show the addresses other devices on the same network can use
      const nets = require('os').networkInterfaces(), ips = [];
      for (const n of Object.values(nets)) for (const i of n || []) if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
      if (ips.length) console.log('Friends on the same Wi-Fi/network can join at: ' + ips.map(ip => `http://${ip}:${PORT}`).join('   '));
      console.log('Accounts are saved to ' + DATA_FILE);
    } catch (e) {}
  }));
}
module.exports = { server };
