DROPZONE ROYALE 3D — Project files

Files:
- index.html: the game page and HUD markup
- style.css: all visual styling
- game.js: Three.js scene, player, bot AI, controls, combat, zone and game loop

Run the game:
1. Keep all three files in the same folder.
2. Open a terminal/command prompt in this folder.
3. Run: python -m http.server 8000
4. Open: http://localhost:8000

An internet connection is required to load Three.js from jsDelivr.
Use a desktop browser with WebGL enabled for the best experience.

FPS counter: A live frames-per-second display appears at the top center of the HUD and refreshes twice per second.


Character animation update:
- Articulated arms and legs with smooth idle/run blending.
- Sprint lean and running bounce.
- Weapon follows the right arm with muzzle flashes, recoil, and a timed reload motion.
- Idle breathing, smooth turning, side-to-side lean, foot lift, sprint gait, and damage flinch.
- Bots use the same procedural locomotion, aiming, firing, and hit-reaction animations.

Controls:
- PC: WASD move, mouse look, left click fire, Shift sprint, R reload. Jumping has been removed.
- Mobile: left joystick move, drag right side to look, FIRE, RUN, and RELOAD touch buttons.


Weapon update:
- Every fighter now carries a detailed, procedurally textured rifle with a receiver, barrel, muzzle, stock, handguard, optic, rails and magazine.
- Both arms hold the weapon in a two-handed ready stance.
- Rifle recoil, muzzle flash, moving bolt and magazine-change motion play while firing/reloading.
- The same weapon model and animation are used by player and bots.


PC / fullscreen performance update:
- The renderer caps its internal pixel count on large and high-DPI displays, while the canvas still fills the full browser window.
- Adaptive render resolution steps down if FPS remains low and recovers gradually after performance stabilizes. Gameplay simulation is not slowed down.
- Distant bots use a lightweight character LOD model; nearby bots and the player retain the full animated character and textured rifle.
- The camera far plane was reduced to avoid rendering unnecessary distant scene content.
- Real-time shadows remain disabled and static scenery remains instanced for lower draw-call overhead.


Larger battle royale update:
- Match size increased from 20 to 48 AI rival bots (49 total combatants including the player).
- Bots spawn evenly around the outer ring to spread out the opening engagements.
- Existing distant-character LOD and adaptive render resolution remain enabled to help maintain performance.


LATEST UPDATE
- Added an in-game SETTINGS panel (available from the title/pause screen and HUD).
- OLD GRAPHICS ON restores the simpler original look; OFF enables enhanced ground texture, foliage, shrubs, settlement trim, crates and barrels.
- Graphics preference is saved in this browser.
- Preserves the 48-bot match, PC/mobile selection, mobile joystick/actions, no-jump controls, weapon model and fullscreen adaptive resolution.


LATEST PERFORMANCE UPDATE
- Added a persistent PERFORMANCE BOOST switch in Settings (ON by default).
- Performance Boost uses a lower internal render-pixel budget, earlier distant-bot LOD, and adaptive resolution when FPS remains low.
- Converted live bullets into one InstancedMesh draw call instead of one draw call per projectile.
- Added a spatial bot grid so projectile collision checks only inspect nearby bots instead of scanning the full squad for every bullet.
- Reused movement, camera, and obstacle-query vectors/arrays to reduce garbage creation during gameplay.
- Reduced projectile geometry complexity and slightly lowered minimap/HUD refresh work.
- Keeps the 48-bot match, enhanced/old graphics selector, detailed weapons, animations, PC/mobile controls and fullscreen behavior.


MOBILE FULLSCREEN SETTINGS UPDATE
- Added a MOBILE FULLSCREEN control inside Settings that is shown only after MOBILE mode is selected.
- Tap ENTER to request browser fullscreen; the button changes to EXIT while fullscreen is active.
- The control updates when the browser enters or exits fullscreen and requests the browser to hide its navigation UI where supported.
- Some mobile browsers restrict page fullscreen; in those browsers the Settings row explains the limitation.
- PC mode does not display this control.


LARGER ISLAND UPDATE
- Expanded the playable island by 50% in both width and length (220 to 330 world units per side).
- Expanded the ground plane, perimeter, playable movement boundary, fog/camera range, storm safe zone and minimap scale to match.
- Spread bot spawns and pickups across the larger island; increased pickups to 50.
- Added two more settlements for six total huts and additional instanced foliage.
- Adjusted bot detection and engagement distances to suit the expanded arena.
- The storm takes slightly longer to close across the larger island.
- Existing 48 bots, weapons, animations, graphics settings, performance options and mobile fullscreen controls are preserved.

WORLD CHUNKS SETTING (PC + MOBILE)
- Settings now includes a WORLD CHUNKS range from 1 to 8.
- Lower values draw fewer nearby scenery chunks and distant bots, with closer fog to hide the cutoff for smoother rendering.
- Higher values draw more of the island and provide a longer view distance.
- The default is 3 chunks; the selected value is saved in the browser.
- World chunk visibility updates as the player moves. Bot AI, collisions, loot and storm simulation continue to run outside the visible render range so gameplay rules remain consistent.
- The same setting is available in PC and Mobile modes.


LARGER MATCH UPDATE
- Increased the AI rival count from 32 to 48 (49 total combatants including the player).
- Spawn positions are distributed around the expanded island's outer ring to spread the larger squad across the map.
- Existing character LOD, world chunks, adaptive render resolution, spatial bot hit-detection grid, and Performance Boost remain enabled to help handle the larger match.
- Updated the title-screen match description and Players Left starting count.

STATIC PROP INSTANCING UPDATE
- Repeated tree trunks, tree canopy layers, rocks, grass, bushes, crates and barrels use chunked THREE.InstancedMesh batches.
- Repeated hut parts (walls, roofs, doors, window glass/frames/crossbars, beams, lintels and chimneys) now share geometry/material batches per world chunk instead of creating dozens of individual Mesh objects.
- Static collisions remain in the existing obstacle system and are not tied to render instances.
- Instanced batches are split by world chunk so the WORLD CHUNKS setting continues to cull distant scenery.
- The current game does not include player-built walls/ramps or fence props; those can use the same instancing approach if those systems are added later.


DAY / NIGHT CYCLE UPDATE
- Added a continuous six-minute in-game day/night cycle with smooth dawn and dusk transitions.
- Daylight uses a moving warm sun, brighter blue sky and ambient fill.
- Night uses a deep blue-black sky and fog with softened blue moonlight; the scene stays dark but silhouettes and the ground remain visible.
- Real-time shadows turn on during daylight and fully switch off at night.
- Daylight shadow maps are refreshed on a short interval rather than every rendered frame.
- Only major scenery/building batches cast shadows; small details, grass, bushes, crates, barrels and bullets remain shadow-free. The ground and nearby characters can receive shadows. Only the local player casts a dynamic character shadow; bots receive shadows but do not each add a separate shadow pass.
- Added a DAY/NIGHT indicator to the HUD. The cycle advances during active gameplay and pauses while the match is paused or in menus.

Performance refactor (projectile pooling):
- Projectiles now use a fixed 192-object pool with swap-removal instead of allocating and splicing projectile objects during combat.
- Reusable THREE.Vector3 scratch instances are used for player and bot firing calculations.
- Static repeated scenery remains consolidated as InstancedMesh batches grouped by geometry, material, and world chunk. This preserves material, shadow, and culling behavior rather than merging incompatible meshes.
- Projectile speeds, damage, lifetimes, collision checks, and the active projectile limit are unchanged.


MULTIPLAYER UPDATE
- New MULTIPLAYER button on the title screen (shown after you pick PC or Mobile), plus a name field. SOLO · VS BOTS is the original game.
- Online matches have no AI bots: up to 16 real players, the storm, damage, pickups and the winner are decided by server.js.
- Players are matched in a lobby; the match starts after a short countdown once the minimum player count is reached.
- Online matches cannot be paused (Esc only releases the mouse; click the arena to look around again).
- The island is now generated from a fixed seed so every player sees identical trees, rocks and pickups.

RUNNING MULTIPLAYER
1. Install Node.js 18 or newer.
2. In this folder run:   node server.js
3. Open http://localhost:8080 (NOT the python http.server page) in two browser tabs/windows and click MULTIPLAYER in each.
   The default minimum is 2 players. To test alone with one tab:
     Windows PowerShell:  $env:MIN_PLAYERS=1; node server.js
     Windows cmd:         set MIN_PLAYERS=1 && node server.js
     Mac / Linux:         MIN_PLAYERS=1 node server.js
4. Friends on the same Wi-Fi can join at http://YOUR-COMPUTER-IP:8080. For internet play, host the folder on any Node host
   (Render, Railway, Fly.io, a VPS). Set TRUST_PROXY=1 when behind a proxy. The page and the WebSocket must come from the same server.
Server options (environment variables): PORT, MIN_PLAYERS, MAX_PLAYERS, LOBBY_COUNTDOWN (seconds), SPAWN_PROTECT_MS.


SKIN SHOP UPDATE
- New SKIN SHOP button on the title screen (hidden once a match or lobby starts). Browse all 21 skins, buy with coins, and equip them.
- Coins are earned by playing: 20 per match, 10 per elimination, 100 for a win. New players start with 250 coins.
- Coins, owned skins and the equipped skin are saved in this browser (localStorage). They are cosmetic only and are not cheat-proof; there is no real-money payment.
- In multiplayer your equipped skin is sent to the server so other players see it (server.js now honours the chosen skin; redeploy it).


MULTIPLAYER BOT-FILL VOTE
- In the online lobby, players vote YES or NO on "Fill empty slots with bots?" (click the same button again to clear your vote).
- Bots are used when YES votes outnumber NO votes. The match can then start even with fewer than MIN_PLAYERS (a lone player can start a bot match).
- Bots fill the match up to BOT_FILL_TO players (default = MAX_PLAYERS, 16). The vote tally updates live and the countdown adjusts when votes change.
- Bots are simulated by server.js (wander, chase, strafe, shoot, flee the storm). Bots do not collide with trees/huts, because the server has no scenery data.
- The match ends when all real players are eliminated, or when one fighter remains. Redeploy server.js AND game.js/index.html/style.css together.


3D LOBBY UPDATE
- The title / matchmaking / game-over screen is now a lobby: your fighter, wearing the equipped skin, stands on a lit stage next to the menu.
- Equip or buy a skin in the SKIN SHOP and the lobby fighter changes immediately. Drag on the stage area to rotate the fighter.
- A name plate shows your multiplayer name (from the name field) and the equipped skin. In portrait phone layouts the fighter appears above the menu.
- The island scene is not rendered while you are in the lobby, which saves GPU time. During a match nothing changes.


LOBBY LAYOUT + FRIENDS UPDATE
- The lobby menu is now a compact card in the bottom-right; the fighter stands left of centre. (Portrait phones: fighter on top, menu at the bottom.)
- FRIENDS button (top-right of the lobby): claim a unique username (3-16 letters/numbers/_ . -), add friends by username, accept/decline requests, and see who is online / in a lobby / in a match.
- Your username becomes your name in online matches. It is tied to a secret token kept in this browser's localStorage: clearing browser data loses the username (there is no password recovery).
- server.js (v3) stores usernames (token hashes only) and friend lists in users.json (change with DATA_FILE). On hosts with a temporary disk (Render free tier) this file is wiped on redeploy: mount a persistent disk and point DATA_FILE at it.
- Guests may still play online with any name that is not a registered username. Friends need the multiplayer server, so the panel does nothing in solo-only hosting.


CHANGE USERNAME UPDATE
- SETTINGS now has a USERNAME section (type a new name, press CHANGE, then CONFIRM). You can change your username 3 times per rolling 7 days; the limit is enforced by server.js and the count is saved in users.json.
- Renaming re-links all friends and pending requests to the new name, and friends see it immediately. Your old username becomes available to other players.
- Redeploy server.js together with the client files.


FRIENDS FIX UPDATE (server.js v4 - redeploy server.js AND game.js/index.html/style.css together)
- Usernames no longer have to be unique. Every account has a hidden id and a short #TAG (shown in the Friends panel as "SIGNED IN AS Name #TAG").
  Typing a name that several players use opens a picker listing each one (tag + online/offline); press ADD on the right one.
  You can also type NAME#TAG to add one specific player directly. Registered names can no longer be "taken", and renaming never conflicts.
- You can add players who are OFFLINE. Requests wait for them and appear when they next log in.
  Offline accounts only exist while the server remembers them. On hosts with a temporary disk (Render free tier) users.json is wiped
  whenever the server restarts or sleeps, so offline players "disappear" until they log in again. To fix that permanently, create a free
  Upstash Redis database and set these two environment variables on the server (no code changes, no npm packages):
    UPSTASH_REDIS_REST_URL    (the "REST URL" from the Upstash console)
    UPSTASH_REDIS_REST_TOKEN  (the "REST Token")
  The server then keeps accounts and friend lists in Redis too, and restores them on start. A persistent disk + DATA_FILE also works.
- Online/offline status is now always current: the server tells friends the moment someone disconnects, re-sends every friend list every
  10 seconds, and the page reconnects by itself if it hears nothing for 30 seconds or when you return to the tab / the network comes back.
- Old users.json files (keyed by username) are converted automatically on first start.
- Fixed a console error right after signing in (settings text read the friend list before it arrived).


SAVING FIX UPDATE (redeploy server.js AND game.js together)
- If the online database (Upstash) is unreachable when the server starts (common right after a free host wakes up), the server now keeps
  retrying in the background (every 20 s, REMOTE_RETRY_MS). When it connects, accounts made in the meantime are MERGED with the stored ones
  and saved; nothing is overwritten. Before, remote saving stayed off until the next restart, so friends looked saved but were lost later.
- UPSTASH_REDIS_REST_URL must be the https:// "REST URL" (not the redis:// one); a wrong value is reported in the server log.
- Open  https://YOUR-SERVER/health  to see "storage": "remote" (saved in the database), "file" (server disk only: lost on free-host restarts)
  or "remote-down" (database configured but unreachable), plus the number of accounts.
- The Friends panel shows the same storage status under your name, and warns "NEW ACCOUNT" if the server no longer knew your account
  (server lost its data, or this browser lost its saved login: clearing site data, private window, or opening the game from a different address).
  Your #TAG should be the same every time you open the game; if it changes you are on a different account.


LOBBY MUSIC UPDATE
- "Beneath the Frosted Pines" (assets/Beneath_the_Frosted_Pines.mp3) loops on the lobby / title / game-over screen and fades out when a match starts (solo or online). It restarts when you return to the lobby.
- SETTINGS now has a LOBBY MUSIC VOLUME slider (0 = muted, saved in this browser, default 50%).
- Browsers block audio until you click/tap/press a key once, so the music starts on your first interaction with the page.
- server.js now serves the mp3 (with HTTP Range support). Redeploy server.js, game.js, index.html AND the assets folder together.


FRIEND LOBBY UPDATE (redeploy server.js AND game.js together)
- Friends panel: a friend whose status is IN LOBBY now has a JOIN button. It closes the panel and takes you into the online lobby (it picks PC/Mobile for you if you hadn't chosen yet).
- There is one shared online lobby, so joining a friend puts you in the same lobby they are in. If the match has already started, the friend shows IN MATCH and there is no JOIN button.
- The 3D lobby now shows the other players standing next to you on their own pedestals, each wearing the skin they equipped. Friends come first (green ring and a star by their name); up to 4 others are shown.
- The lobby status text lists "Friends here".
- server.js (hello v5) now sends the lobby roster (name, skin, friend flag) with every lobby update. If the server is older, the lobby tells you to redeploy it.


KEEPING FRIENDS AFTER THE HOST RESETS (external database)
- Accounts and friend lists are saved in users.json next to server.js. Free hosts (Render free tier) wipe that disk on every restart/redeploy, so friends disappear.
- To keep them, give the server a free Upstash Redis database. No code changes, no packages:
  1. Create a free database at upstash.com (Redis, pick a region close to your server).
  2. On the database page, open the REST API section and copy the REST URL (starts with https://) and the REST TOKEN.
  3. On your host (Render: service > Environment) add two variables and save:
       UPSTASH_REDIS_REST_URL    = the REST URL
       UPSTASH_REDIS_REST_TOKEN  = the REST token
     (KV_REST_API_URL / KV_REST_API_TOKEN also work.)
  4. Open https://YOUR-SERVER/health : it must say "storage": "remote". The Friends panel shows the same status under your name.
- Tested: with the database connected, the local file was deleted, the server restarted, and the accounts, friend list and #TAGs came back unchanged.
- Accounts that were already lost before the database was connected cannot be recovered; add friends again once.


SOUND EFFECTS UPDATE
- Footsteps (walk and sprint) for you, bots and other players; gunshots; reload sounds; getting hurt; pickups; elimination chime.
- All sounds are synthesized with the Web Audio API, so no audio files are needed.
- Other characters' sounds are panned left/right and get quieter and duller with distance (shots carry much farther than footsteps).
- New SOUND EFFECTS VOLUME slider in Settings (saved in the browser). Audio starts on the first click / key press / tap, as browsers require.


SMARTER BOTS UPDATE (redeploy server.js AND game.js together; index.html and style.css are unchanged)
- Every bot now has a hidden SKILL (0.45 - 1.0). Skill sets its aim accuracy, reaction time, burst size and fire rate, so some bots are sloppy and some are sharp.
- Better shooting: bots lead moving targets (they aim where you will be, not where you are), fire short 2-4 shot bursts instead of single shots, and their aim error shrinks with skill and grows with distance and with the target's speed.
- Smarter movement: bots keep their own preferred fighting distance, change strafe direction unpredictably (and juke right after being hit), sprint to close distance, and retreat when hurt.
- Whoever shoots a bot becomes its target for a few seconds, even if someone else is closer.
- Solo mode only: bots check line of sight (no more shooting into trees; they flank around cover instead), get unstuck from trees and buildings, flee the storm toward the safe zone instead of dying in it, walk to waypoints inside the safe zone, and pick up health/shield pickups when hurt (so pickups can disappear before you get there).
- Online bot matches (server.js): same aiming, bursts, skill, retreat and storm behaviour. The server has no scenery data, so those bots still walk through trees and shoot through them.
- Bot bullets are slightly faster in solo mode (36 instead of 31 units/s, 2.3 s life) so leading works.
- Tuning: in game.js see botInit() / updateBots() (skill range, preferred distance, burst size, fire delay); in server.js see botThink(). A lower skill range (for example 0.35 + rand * 0.35) makes bots easier.
- Measured on the server with a scripted player: bots hit a standing player 73% of their aimed shots (was 47%) and a player zig-zagging at 8 units/s 46% (was 24%).


LOBBY INVITE UPDATE (redeploy server.js, game.js, index.html AND style.css together)
- Once you are in the online lobby (MULTIPLAYER), every friend who is ONLINE (not in a lobby or match) gets an INVITE button in the Friends panel.
- The invited friend sees a banner at the top of the lobby screen: "<name>#TAG invited you to their lobby" with JOIN and dismiss buttons. JOIN takes them into the lobby.
- Friends already in the lobby keep the JOIN button. Invites disappear automatically if you leave the lobby or the match starts; they also expire after 60 s.
- Limits: you can only invite friends, one invite per friend every 5 s. server.js now says hello v6; an older server shows the "outdated" notice.
- game.js still works with an older server.js (friends keep working); the INVITE button only appears once the server says hello v6 or newer.


RANKED UPDATE (game.js, index.html and style.css only; server.js is unchanged)
- New RANKED button under SOLO · VS BOTS (shown after you pick PC or Mobile). It is a normal solo match against the 48 bots, but the bots are MUCH smarter:
  skill 0.93-1.0 (normal bots are 0.45-1.0), about 3x faster reactions, aim error ~60% smaller, longer bursts (3-5 shots) with shorter pauses,
  quicker unpredictable strafing, 10% faster movement, they heal sooner and from farther away (and up to 100 health), and they go for YOU first when they see you within 55 units.
- Rank points (RP) are saved in this browser (localStorage). Placement decides the result: win +35, top 5 +15, top 15 +5, top 30 +0, worse -10, plus +2 per elimination. RP never drops below 0.
- Tiers: Bronze 0, Silver 100, Gold 250, Platinum 450, Diamond 700, Champion 1000. The button shows your tier and RP; the game-over screen shows your placement, RP change and promotions.
- Normal SOLO and online matches are unchanged. Ranks are stored only in the browser, so they are not cheat-proof.
- To tune: botInit() sets ranked skill; search for "b.rk" in game.js for every ranked tweak.


MOBILE AIM ASSIST UPDATE (game.js and index.html only)
- SETTINGS has a new AIM ASSIST switch, shown only in MOBILE mode (ON by default, saved in this browser).
- While you hold FIRE, your aim is gently pulled toward an enemy that is already close to your crosshair (about 6 degrees), within 55 units and with a clear line of sight. It is deliberately weak: it will not snap to targets or aim for you.
- It works in SOLO and RANKED matches against bots. It is off in online multiplayer so mobile players have no edge over other humans.
- To tune: AIM_CONE (size of the assist cone), AIM_RANGE and AIM_PULL (pull strength) just above aimAssistUpdate() in game.js.


RANKED ONLINE UPDATE (redeploy server.js, game.js, index.html AND style.css together; server.js says hello v7)
- New RANKED ONLINE button under MULTIPLAYER. It needs a username (claim one in the Friends panel). The old solo button is now called RANKED VS BOTS (its points stay in the browser).
- Ranked online is a separate lobby from normal MULTIPLAYER: real players only (no bot fill, no bot vote), same minimum player count and countdown. Normal and ranked players never end up in the same match.
- Rank points (RP) are stored on your ACCOUNT on the server (users.json / the Upstash database), so they cannot be edited in the browser. Placement decides it:
  win +35, top 25% +15, top 50% +5, otherwise -10, plus +2 per elimination. RP never drops below 0. Leaving a match counts as being eliminated.
- Tiers (same as solo ranked): Bronze 0, Silver 100, Gold 250, Platinum 450, Diamond 700, Champion 1000. The button shows your tier and RP; the game-over screen shows your place and RP change.
- Friends: a friend in a ranked lobby shows "IN RANKED LOBBY" (purple dot) and JOIN puts you in the ranked lobby. Invites sent from a ranked lobby invite the friend to the ranked lobby.
- If game.js talks to an older server, RANKED ONLINE says the server needs to be redeployed instead of putting you in the normal lobby.
- Known limit: two accounts played by the same person can trade wins to farm RP in a 2-player match. Raise MIN_PLAYERS for ranked if that matters.


WARPASS UPDATE (game.js, index.html and style.css only; server.js is unchanged)
- New WARPASS button under the SKIN SHOP button. It is a battle pass with 20 reward tiers.
- To BUY it you need 1000 ranked points: your RANKED ONLINE points or your RANKED VS BOTS points, whichever is higher. Buying does NOT spend the points; once bought it stays unlocked.
  The panel shows your progress (for example 640 / 1000) until you reach it.
- After buying, every match earns War XP: 30 + 10 per elimination + 100 for a win, x1.5 in ranked matches (solo ranked or online ranked). The game-over screen shows the XP. XP is only earned once the pass is owned.
- Each tier needs 100 XP (max tier 20 = 2000 XP). Rewards are claimed with CLAIM / CLAIM ALL: coins on most tiers (tiers 5, 15 pay 200; the others 60-90; see WAR_REWARDS), the skin "Golden Warden" on tier 10 and "Midnight Nova" on tier 20 (300 coins instead if you already own the skin).
- Ownership, XP and claimed tiers are saved in this browser (localStorage) like coins and skins, so they are not cheat-proof. Edit WAR_COST_RP, WAR_XP_PER_TIER and WAR_REWARDS in game.js to change the pass.


RANKED POINTS CHANGE (redeploy server.js AND game.js together)
- Every ranked match now gives a flat +50 ranked points, win or lose, in both RANKED ONLINE (saved on the server) and RANKED VS BOTS (saved in the browser). The old placement-based +/- points no longer apply; points can no longer go down.
- Change it in one place each: RANK_POINTS_PER_MATCH in server.js (online) and in game.js (vs bots).
- With 50 points per match, the 1000 points needed for the WARPASS take 20 ranked matches.
- Because quitting still gives the points, in a 2-player online ranked match two accounts could farm points by joining and leaving. If that matters, raise MIN_PLAYERS or only award points to players who stayed a while.


CENTRAL CITY UPDATE (game.js only; server.js, index.html and style.css are unchanged)
- New city POI in the middle of the island: 20 buildings (9 to 32 units tall, three colours, lit windows at night) on a street grid with sidewalks,
  a plaza with a pool at the centre, rooftop units and 16 parked cars. Buildings and cars block movement and bullets like trees and huts do.
- It is CONNECTED to the existing huts: a dirt road runs from the nearest city street to each of the 6 houses. Trees, rocks, grass and bushes keep off the roads.
- 12 of the 50 pickups now spawn in the city streets, so it is a loot POI (the pickup count stays 50, so the server needs no change).
- The minimap shows the city blocks and the roads. The final storm circles close on the city, so the endgame happens there.
- Online matches use the same seeded world, so every player sees the same city. Everyone must have the new game.js.
- To change it, see the "CITY POI" block near HUT_SITES in game.js: CITY_PITCH (block spacing), the CITY_LOTS loop (heights/colours), CITY_STREETS and the cars loop.

MAP + TRACKING UPDATE (redeploy ALL files: server.js, terrain.js (NEW), game.js, index.html, style.css)
- terrain.js is new and must sit next to game.js and server.js. It holds the hills, lakes and town list, and both the browser and the server use it.
- Rolling hills, 8 lakes (wading is slower), sand shores, 65 dirt roads linking the huts, 8 named towns with a watchtower each ("PORT HAVEN" etc. shows when you enter).
- Minimap now follows you (north-up) and shows terrain, towns, roads and the storm. Enemies appear when within 70 units (105 if sprinting) or for ~3 s after they fire. Press M or click the minimap for the full island map.
- Kill feed (top right) and a PLAYERS LEFT counter that pulses on every elimination.
- After you die you spectate: A/D or the arrows switch player, ENTER (or the button) leaves. Online needs server.js v8.
- Tuning: terrain.js baseH() (hill height), LAKES generation, MM_HALF / RADAR_WALK / RADAR_RUN in game.js.

ICE CASTLE UPDATE (redeploy terrain.js, game.js, server.js together)
- A walled Ice Castle (gate, 4 corner towers, keep with a tall spire, 18 loot pickups inside) sits on a snowy plateau a short walk from Frostgate, linked by a winding icy road. Placement is computed in terrain.js (CASTLE).

TRAIN + UNDERGROUND BUNKER UPDATE
- Every match now starts on a train. You ride (about 17 seconds, look around with the mouse, SPACE skips) through a long tunnel into an
  underground station hall far below the middle of the map.
- The bunker is a safe zone: no weapons, no damage, no storm. Stand on the glowing lift pad (or press E on it) to go up to the island.
  The lift is one-way and surfaces you at the map centre, with 3 seconds of protection.
- Online: needs the new server.js (hello v9) and terrain.js. Players spawn in the hall; bots stay on the surface ring. Old servers skip the train.
- terrain.js now exports BUNKER and bunkerSpawn, and flattens the ground around the lift.

5 BUNKERS UPDATE
- There are now 5 bunkers, 20 people each (your bunker has 20 bots plus you). Each hall is 180 x 120 and much bigger than before.
- Every hall has 5 coloured teleport pads. Each pad sends you to a different station on the island (25 stations in total, marked with a coloured beam).
- Bots wait in their hall (passive, no shooting) for 4-32 seconds, then teleport to their own station. Nobody can be hurt in a bunker.
- Online: redeploy server.js + terrain.js + game.js together. Humans spawn in a random bunker; only players in the same hall see each other.

TRAIN LINE UPDATE (solo matches)
- A railway loops around the whole island through all 8 towns, with a station (platform, canopy, name sign, orange beacons) at each one.
- A 3-car train runs the loop (about 6 minutes a lap) and waits about 14 seconds at every station.
- Walk up to the train while it is stopped and press E to board. Press E again at a station to get off. You can look around and shoot while riding.
- The route is drawn on the map (dashed line, orange squares) and the train shows up as an orange square.
- Online matches do not have the moving train yet (it is not synced between players).
