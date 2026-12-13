// Dropzone Royale terrain: ONE height function shared by the browser (game.js) and the multiplayer server (server.js),
// so players, bots, bullets and server-side hit checks all agree about where the ground is.
// Loaded as a classic <script> in the browser (window.DZTerrain) and with require() in Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DZTerrain = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MAP_SCALE = 8;           // THE island size setting: game.js and server.js read it from here (6 = 1320x1320, 8 = 1760x1760)
  const K = MAP_SCALE / 6;        // spreads lakes and towns out as the island grows
  const SEED = 90210;
  const WATER_Y = -0.35;         // lakes: any ground lower than this is under water

  const BASE_SITES = [[-38,-35],[43,31],[-57,48],[61,-49],[-8,-78],[72,67],[-82,-12],[84,8],[20,86],[-62,-62],[-86,30],[46,-78],[84,-38],[-40,72],[-72,-48],[32,-30],[-12,24],[-48,6],[-6,60],[0,-42],[54,-6],[24,6],[24,54],[72,36],[18,-66],[-36,-78],[-21,-9],[-15,87],[45,72],[-30,45],[15,30],[-57,-18],[-21,-57],[78,-15],[-63,24],[9,-21],[54,51],[39,-54],[63,15],[12,-87],[-36,24],[60,-27],[-78,9],[-42,-57],[-18,-30],[0,42],[42,12],[3,78],[21,-45],[-78,-30],[36,-12],[-75,45],[-60,66],[-39,-15],[-24,9],[-24,63],[-3,-60],[-57,-36]];
  const HUT_SITES = BASE_SITES.map(([x, z]) => [x * MAP_SCALE, z * MAP_SCALE]);

  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function hash(ix, iz) { let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(SEED, 1442695041) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; }
  function vnoise(x, z) {
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  }
  // rolling hills: broad swells + medium bumps + small ripples. Low noise values stay flat so there is plenty of open ground.
  function baseH(x, z) {
    const n = vnoise(x / 190, z / 190) * 0.6 + vnoise(x / 85 + 7, z / 85 + 3) * 0.28 + vnoise(x / 38 + 11, z / 38 + 5) * 0.12;
    const d = n - 0.42;
    return (d > 0 ? 30 * d * d / (d + 0.05) : 0) + vnoise(x / 16 + 3, z / 16) * 0.8;
  }

  // ---- towns: spread-out clusters picked from the hut sites ----
  const TOWN_NAMES = ['Port Haven', 'Pine Hollow', 'Ember Ridge', 'Frostgate', 'Sunfield', 'Stonebridge', 'Mistral Bay', 'Raven Hold'];
  const TOWNS = [];
  {
    const order = HUT_SITES.map((s, i) => i).sort((a, b) => Math.hypot(HUT_SITES[b][0], HUT_SITES[b][1]) - Math.hypot(HUT_SITES[a][0], HUT_SITES[a][1]));
    // start with the centre-most hut for "downtown", then take far-apart sites
    const first = order[order.length - 1];
    const picks = [first];
    for (const i of order) {
      if (picks.length >= TOWN_NAMES.length) break;
      const s = HUT_SITES[i];
      if (picks.every(j => Math.hypot(HUT_SITES[j][0] - s[0], HUT_SITES[j][1] - s[1]) > 240 * K)) picks.push(i);
    }
    picks.forEach((i, k) => TOWNS.push({ name: TOWN_NAMES[k], x: HUT_SITES[i][0], z: HUT_SITES[i][1], r: 70 }));
  }

  // ---- lakes: seeded, never on top of a hut ----
  const LAKE_NAMES = ['Mirror Lake', 'Glass Pond', 'Lake Serene', 'Blue Hollow', 'Tern Water', 'Willow Mere', 'Cold Basin', 'Echo Lake', 'Pearl Bay', 'Still Water'];
  const LAKES = [];
  {
    const rng = mulberry32(SEED + 17);
    for (let tries = 0; tries < 3000 && LAKES.length < LAKE_NAMES.length; tries++) {
      const r = (34 + rng() * 30) * K, a = rng() * Math.PI * 2, d = (80 + Math.sqrt(rng()) * 400) * K, x = Math.sin(a) * d, z = Math.cos(a) * d;
      if (HUT_SITES.some(s => Math.hypot(s[0] - x, s[1] - z) < r + 30)) continue;
      if (LAKES.some(l => Math.hypot(l.x - x, l.z - z) < (l.r + r) * 1.2 + 30)) continue;
      LAKES.push({ name: LAKE_NAMES[LAKES.length], x, z, r });
    }
  }

  // ---- the Ice Castle: a walled fortress in a snowy area a short walk from Frostgate, reached by an icy road ----
  const CASTLE_HALF = 70; // half the side of the outer wall square
  const CASTLE = (() => {
    const fg = TOWNS.find(t => t.name === 'Frostgate') || TOWNS[0];
    const lim = 106 * MAP_SCALE - 115, a0 = Math.atan2(fg.z, fg.x);
    const dryLine = (x, z) => { for (let t = 0; t <= 1.001; t += 0.05) { const px = fg.x + (x - fg.x) * t, pz = fg.z + (z - fg.z) * t; if (LAKES.some(l => Math.hypot(l.x - px, l.z - pz) < l.r * 1.1 + 20)) return false; } return true; };
    // try strict spacing first, then relax it a little until a spot is found
    for (const [hutD, lakeX, townD] of [[0, 130, 230], [0, 100, 200], [0, 75, 170], [0, 55, 150]])
      for (const dist of [280, 310, 340, 380, 420]) for (let da = 0; da <= Math.PI; da += 0.06) for (const sg of [1, -1]) {
        const a = a0 + sg * da, x = fg.x + Math.cos(a) * dist, z = fg.z + Math.sin(a) * dist;
        if (Math.hypot(x, z) > lim) continue;
        if (HUT_SITES.some(s => Math.hypot(s[0] - x, s[1] - z) < hutD)) continue;
        if (TOWNS.some(t => t !== fg && Math.hypot(t.x - x, t.z - z) < townD)) continue;
        if (LAKES.some(l => Math.hypot(l.x - x, l.z - z) < l.r * 1.5 + lakeX)) continue;
        if (!dryLine(x, z)) continue;
        const dx = fg.x - x, dz = fg.z - z, gate = Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
        return { name: 'Ice Castle', x, z, r: 150, half: CASTLE_HALF, gate, from: { x: fg.x, z: fg.z } };
      }
    return null;
  })();
  if (CASTLE) for (let i = HUT_SITES.length - 1; i >= 0; i--) if (Math.hypot(HUT_SITES[i][0] - CASTLE.x, HUT_SITES[i][1] - CASTLE.z) < 135) HUT_SITES.splice(i, 1); // huts that would stand inside the castle grounds are dropped
  // 0..1: how snowy the ground is (around the castle, and lightly around Frostgate)
  function ice(x, z) {
    let k = 0;
    if (CASTLE) { const d = Math.hypot(x - CASTLE.x, z - CASTLE.z); if (d < 270) { const u = Math.min(1, Math.max(0, (270 - d) / 110)); k = u * u * (3 - 2 * u); } }
    const f = TOWNS.find(t => t.name === 'Frostgate');
    if (f) { const d = Math.hypot(x - f.x, z - f.z); if (d < 110) { const u = (110 - d) / 55, w = Math.min(1, u); k = Math.max(k, w * w * (3 - 2 * w) * 0.55); } }
    return k;
  }

  // ---- the underground bunker below the middle of the map: a station hall with a train tunnel, reached by a lift ----
  // All of its rooms sit far below the terrain (y = floorY) and are only used by players whose "under" flag is set.
  // 5 identical bunkers, 20 people each. Every bunker has 5 teleport pads and each pad leads to its own station on the island (25 stations).
  const BUNKER = { floorY: -60, hallX: 90, hallZ: 60, hallH: 18, tunnelStartX: -430, trainStopX: 60, count: 5, padRowZ: 46, padXs: [-60, -30, 0, 30, 60], centers: [-320, -160, 0, 160, 320] }; // centers = world z of each hall (x = 0)
  // where a player stands (local to the hall) when they step off the train (next to the parked train)
  function bunkerSpawn(rnd) { const side = rnd() < 0.5 ? -1 : 1; return [16 + rnd() * 42, side * (4.5 + rnd() * 4)]; } // beside the train doors

  // ---- flat building pads (huts, towns) blended into the hills ----
  const PAD_CELL = 64, padGrid = new Map();
  function addPad(x, z, r, b, lift = 0) {
    const p = { x, z, r, b, h: Math.max(0.15, baseH(x, z)) + lift };
    const R = r + b;
    for (let ix = Math.floor((x - R) / PAD_CELL); ix <= Math.floor((x + R) / PAD_CELL); ix++)
      for (let iz = Math.floor((z - R) / PAD_CELL); iz <= Math.floor((z + R) / PAD_CELL); iz++) {
        const k = ix * 100003 + iz; let a = padGrid.get(k); if (!a) padGrid.set(k, a = []); a.push(p);
      }
  }
  for (const t of TOWNS) addPad(t.x, t.z, 24, 28);
  if (CASTLE) addPad(CASTLE.x, CASTLE.z, 112, 50, 3.5); // raised plateau under the castle
  for (const s of HUT_SITES) addPad(s[0], s[1], 12, 15);

  // ---- 25 teleport stations on the island (flat, dry, away from towns/huts/the castle and each other) ----
  const STATIONS = (() => {
    const rnd = mulberry32(777), out = [], lim = 106 * MAP_SCALE - 90;
    for (let gap = 150; out.length < 25 && gap > 40; gap -= 15) {
      for (let tries = 0; tries < 6000 && out.length < 25; tries++) {
        const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * lim * 0.8, x = Math.sin(a) * r, z = Math.cos(a) * r, h = baseH(x, z);
        if (h < 0.4 || h > 5) continue;
        if (LAKES.some(l => Math.hypot(x - l.x, z - l.z) < l.r * 1.7 + 12)) continue;
        if (TOWNS.some(t => Math.hypot(x - t.x, z - t.z) < 75)) continue;
        if (HUT_SITES.some(q => Math.hypot(q[0] - x, q[1] - z) < 40)) continue;
        if (CASTLE && Math.hypot(x - CASTLE.x, z - CASTLE.z) < CASTLE_HALF + 60) continue;
        if (out.some(o => Math.hypot(o[0] - x, o[1] - z) < gap)) continue;
        out.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
      }
    }
    out.sort((p, q) => Math.atan2(p[0], p[1]) - Math.atan2(q[0], q[1]));
    return out; // station s belongs to bunker (s % 5), pad (floor(s / 5)); sorted by angle so each bunker's 5 stations are spread around the island
  })();
  for (const p of STATIONS) addPad(p[0], p[1], 9, 12);

  function H(x, z) {
    let h = baseH(x, z);
    for (let i = 0; i < LAKES.length; i++) {
      const l = LAKES[i], dx = x - l.x, dz = z - l.z, lim = l.r * 1.5;
      if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
      const t = Math.sqrt(dx * dx + dz * dz) / l.r;
      if (t >= 1.5) continue;
      let k = (1.5 - t) / 0.9; k = k > 1 ? 1 : k; k = k * k * (3 - 2 * k);
      const tt = t > 1 ? 1 : t, bed = -2.4 + 1.9 * tt * tt;
      h += (bed - h) * k;
    }
    const pads = padGrid.get(Math.floor(x / PAD_CELL) * 100003 + Math.floor(z / PAD_CELL));
    if (pads) for (let i = 0; i < pads.length; i++) {
      const p = pads[i], d = Math.hypot(x - p.x, z - p.z);
      if (d >= p.r + p.b) continue;
      let w = (d - p.r) / p.b; w = w < 0 ? 0 : w; w = w * w * (3 - 2 * w);
      h = p.h + (h - p.h) * w;
    }
    return h;
  }
  const isWater = (x, z) => H(x, z) < WATER_Y;
  return { MAP_SCALE, WATER_Y, HUT_SITES, TOWNS, LAKES, CASTLE, BUNKER, STATIONS, bunkerSpawn, ice, H, isWater, mulberry32 };
});
