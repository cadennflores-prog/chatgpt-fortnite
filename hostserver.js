// Dropzone Royale - the multiplayer SERVER, running inside one player's browser tab.
// This is server.js's game logic (lobby, bot vote, matches, storm, damage, server bots) with the Node
// networking, accounts and friends removed. roomnet.js picks one player in the room to run it; everyone
// (including that player) talks to it exactly like they talked to server.js.
(function () {
'use strict';
const process = { env: {} };
const MIN_PLAYERS = Number(process.env.MIN_PLAYERS) || 2;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 16;
const LOBBY_COUNTDOWN_MS = (Number(process.env.LOBBY_COUNTDOWN) || 20) * 1000;
const SPAWN_PROTECT_MS = process.env.SPAWN_PROTECT_MS !== undefined ? Number(process.env.SPAWN_PROTECT_MS) : 3000;

// ---------- game constants (must match game.js) ----------
const T = self.DZTerrain; // shared height function: hills and lakes (same file the browser loads)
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
const lobby = new Set(), lobbyR = new Set();
lobby.at = 0; lobbyR.at = 0; lobbyR.ranked = true;
const matches = new Set();
let nextId = 1, nextMatchId = 1;
const users = new Map(), byName = new Map(), byUser = new Map(), connections = new Map(), ipCounts = new Map();
const pres = () => {};
const pushFriends = () => {};
const saveUsers = () => {};
let sendHook = null;
function sendRaw(c, text) { if (c.closing || c.gone) return; sendHook(c, text); }
const send = (c, obj) => sendRaw(c, JSON.stringify(obj));
function closeConn(c) { if (c.closing) return; c.closing = true; sendHook(c, null); onDisconnect(c); }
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
let timers = [];
self.DZHostServer = {
  start(hook) {
    sendHook = hook;
    timers.push(setInterval(() => { for (const m of [...matches]) matchTick(m); }, 1000 / TICK_HZ));
    timers.push(setInterval(() => { for (const S of [lobby, lobbyR]) { if (S.at && Date.now() >= S.at && canStart(S)) launchMatch(S); else if (S.size) broadcastLobby(S); } }, 1000));
  },
  stop() { timers.forEach(clearInterval); timers = []; },
  connect(peer) {
    const c = { id: nextId++, peer, closing: false, gone: false, msgWindow: Date.now(), msgCount: 0,
      state: 'idle', name: '', match: null, alive: false, hp: 100, sh: 50, kills: 0,
      x: 0, z: 0, yaw: 0, flags: 0, lastSt: 0, lastShot: 0, lastFix: 0, violations: 0, skin: 1, vote: null, user: '', soc: false };
    send(c, { t: 'hello', id: c.id, v: 9 });
    return c;
  },
  message(c, text) { if (!c.gone) onText(c, text); },
  disconnect(c) { onDisconnect(c); },
  busy() { return matches.size > 0; },
  conns: null
};
})();
