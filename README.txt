DROPZONE ROYALE 3D - VERCEL VERSION (no game server needed)

UPLOAD TO VERCEL
1. Put this whole folder in a GitHub repo (or drag it into vercel.com/new -> "Deploy" with no framework).
2. Framework preset: Other. Build command: leave empty. Output directory: leave empty (the folder root).
3. Deploy. That's it - there is no server.js, no Render, nothing to keep running.

HOW ONLINE PLAY WORKS
- Press MULTIPLAYER. Type a ROOM CODE to play privately with friends (everyone types the same code),
  or leave it empty for the public room.
- The first player in a room automatically runs the game server inside their own browser tab
  (hostserver.js). Everyone else connects straight to them (WebRTC through PeerJS).
- The free PeerJS service (0.peerjs.com) is only used so players can find each other.
- If two players' routers block a direct connection, the game automatically switches to a free public
  relay (HiveMQ / EMQX MQTT brokers) for that player. It adds a little delay but always connects.
  Note: relayed messages pass through those public services, so don't put anything private in names.
- If the host leaves while everyone is still in the lobby, another player takes over automatically.
  If the host closes the game DURING a match, that match ends.
- Some school / work networks block peer-to-peer connections; home Wi-Fi and phones are usually fine.

FILES
index.html, style.css, game.js, terrain.js  - the game
hostserver.js  - the game server logic (from your server.js), runs in the host player's browser
peernet.js     - connects players to each other; change PREFIX at the top if you make a different game
assets/        - lobby music

Ranked Online and Friends are hidden in this version because they need accounts stored on a real server.
