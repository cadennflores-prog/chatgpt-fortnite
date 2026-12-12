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
- Weapon follows the right arm and reacts to shots.
- Bots use the same procedural locomotion animation.

