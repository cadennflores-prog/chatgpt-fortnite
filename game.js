import * as THREE from 'three';

const canvas=document.querySelector('#game');
const renderer=new THREE.WebGLRenderer({canvas,antialias:false,powerPreference:'high-performance',stencil:false,depth:true});
// The island is 50% wider and longer than the original arena. Keep all world systems tied to these dimensions.
const MAP_SCALE=(window.DZTerrain||{}).MAP_SCALE||6; // set in terrain.js (one setting for game and server). // world size multiplier: 1.5 = 330x330 units, 2 = 440x440, 3 = 660x660, 4 = 880x880, 5 = 1100x1100, 6 = 1320x1320. Change it here (and in server.js) to resize the island.
const AREA_K=(MAP_SCALE/1.5)**2; // how much more ground there is than the 1.5 size, used to keep scenery and loot density the same
const PICKUP_COUNT=Math.round(50*AREA_K); // MUST equal PICKUP_COUNT in server.js (800 at MAP_SCALE 6)
const MAP_SIZE=220*MAP_SCALE;
const MAP_HALF_SIZE=MAP_SIZE/2;
const PLAYABLE_EDGE=106*MAP_SCALE;
const WORLD_BORDER_RADIUS=155*MAP_SCALE;
const SCENERY_LIMIT=99*MAP_SCALE;
const DETAIL_LIMIT=102*MAP_SCALE;
const OBSTACLE_BUCKET_OFFSET=MAP_HALF_SIZE+10;
const BULLET_WORLD_LIMIT=PLAYABLE_EDGE+12;
const ZONE_START_RADIUS=108*MAP_SCALE; // covers the whole island (castle included) when the match starts
const ZONE_DELAY=150; // seconds before the storm starts closing (keep equal to ZONE_DELAY in server.js)
const ZONE_END_RADIUS=17*MAP_SCALE;
const MINIMAP_WORLD_SCALE=138/PLAYABLE_EDGE;
const DZT=window.DZTerrain; // terrain.js (shared with the server): hills, lakes, towns
if(!DZT)throw new Error('terrain.js did not load - it must sit next to game.js');
const terrainH=DZT.H,WATER_Y=DZT.WATER_Y,CASTLE=DZT.CASTLE,PLACES=DZT.TOWNS.concat(CASTLE?[CASTLE]:[]);
// Cap high-DPI rendering at 1.5x while retaining the adaptive pixel budget below.
// This prevents 4K/Retina displays from forcing excessive GPU work.
const MAX_PIXEL_RATIO=1.5;
const coarsePointer=matchMedia('(pointer: coarse)').matches;
let performanceMode=true;
try{const savedPerformance=localStorage.getItem('dropzonePerformanceMode');if(savedPerformance!==null)performanceMode=savedPerformance==='true'}catch(e){}
let MAX_RENDER_PIXELS=performanceMode?(coarsePointer?1650000:2650000):(coarsePointer?2100000:3500000);
let adaptiveQualityScale=1,activePixelRatio=0,lowFpsSamples=0,highFpsSamples=0;
function targetPixelRatio(){
 const viewportPixels=Math.max(1,innerWidth*innerHeight);
 const budgetRatio=Math.sqrt(MAX_RENDER_PIXELS/viewportPixels);
 const base=Math.min(window.devicePixelRatio||1,MAX_PIXEL_RATIO,budgetRatio);
 return Math.max(.48,base*adaptiveQualityScale);
}
function applyRenderResolution(force=false){
 const next=targetPixelRatio();
 if(force||Math.abs(next-activePixelRatio)>.015){
  activePixelRatio=next;
  renderer.setPixelRatio(next);
  renderer.setSize(innerWidth,innerHeight,false);
 }
}
applyRenderResolution(true);
renderer.shadowMap.enabled=true;
// Daylight shadows refresh on a short timer; they are fully disabled at night.
renderer.shadowMap.type=THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true;
let emergencyShadowsOff=false,emergencyLow=0; // last-resort FPS step used by the adaptive quality scaler
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.12;
const scene=new THREE.Scene();scene.background=new THREE.Color(0x9ad8ec);scene.fog=new THREE.Fog(0x9ad8ec,95*MAP_SCALE,195*MAP_SCALE);
const camera=new THREE.PerspectiveCamera(68,innerWidth/innerHeight,.1,240*MAP_SCALE);
const clock=new THREE.Clock();
const hemisphere=new THREE.HemisphereLight(0xdaf3ff,0x49634d,2.15);scene.add(hemisphere);
const sun=new THREE.DirectionalLight(0xffe3bf,2.1);sun.position.set(-45,75,30);sun.castShadow=true;sun.target.position.set(0,0,0);scene.add(sun,sun.target);
// A soft blue moon fill keeps silhouettes readable without washing out the night.
const moon=new THREE.DirectionalLight(0x9bbaff,.0);moon.position.set(-45,65,-35);scene.add(moon,moon.target);
const daylightShadowResolution=(coarsePointer||performanceMode)?512:1024;
sun.shadow.mapSize.set(daylightShadowResolution,daylightShadowResolution);
sun.shadow.camera.left=-88;sun.shadow.camera.right=88;sun.shadow.camera.top=88;sun.shadow.camera.bottom=-88;sun.shadow.camera.near=.5;sun.shadow.camera.far=285;sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias=-.00018;sun.shadow.normalBias=.025;sun.shadow.radius=2;

const mat=(color,roughness=.85,metalness=0)=>new THREE.MeshStandardMaterial({color,roughness,metalness});
const groundMat=mat(0x57945c),trunkMat=mat(0x70472d),leafMat=mat(0x23784a),leaf2Mat=mat(0x348d55),rockMat=mat(0x7d8b8b),rockLight=mat(0xa6b6ae),darkMat=mat(0x203246),skinMat=mat(0xf0bd91),blueMat=mat(0x31b9dd,.55),redMat=mat(0xd95555,.65),gunMat=mat(0x293747,.4,.35),goldMat=mat(0xffd451,.42,.1);
const worldDetails=new THREE.Group();worldDetails.name='Enhanced world details';scene.add(worldDetails);
// World rendering is split into spatial chunks. Players can lower the chunk
// range on weaker devices to hide distant scenery and fighters without
// changing the simulation, collisions, loot, or storm rules.
const WORLD_CHUNK_SIZE=42;
const sceneryChunks=new Map(),detailChunks=new Map();
let chunkDistance=3;
function chunkCoord(value){return Math.floor((value+MAP_HALF_SIZE)/WORLD_CHUNK_SIZE)}
function chunkRoot(x,z,isDetail=false){
 const cx=chunkCoord(x),cz=chunkCoord(z),map=isDetail?detailChunks:sceneryChunks,key=cx+','+cz;
 let root=map.get(key);
 if(!root){root=new THREE.Group();root.name=(isDetail?'Detail chunk ':'World chunk ')+key;root.userData.chunkX=cx;root.userData.chunkZ=cz;map.set(key,root);root.userData.holder=isDetail?worldDetails:scene;root.matrixAutoUpdate=false;root.updateMatrix();root.userData.holder.add(root)}
 return root;
}
// Static scenery is consolidated into one InstancedMesh per geometry/material/chunk.
// This is safer than flattening unlike materials or shadow classes into merged meshes.
function addChunkedInstances(geometry,material,matrices,isDetail=false,noCast=false){
 const buckets=new Map();
 for(const matrix of matrices){const e=matrix.elements,cx=chunkCoord(e[12]),cz=chunkCoord(e[14]),key=cx+','+cz;let bucket=buckets.get(key);if(!bucket){bucket={x:e[12],z:e[14],matrices:[]};buckets.set(key,bucket)}bucket.matrices.push(matrix)}
 for(const bucket of buckets.values()){
  const mesh=new THREE.InstancedMesh(geometry,material,bucket.matrices.length);
  for(let i=0;i<bucket.matrices.length;i++)mesh.setMatrixAt(i,bucket.matrices[i]);
  mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingSphere();mesh.frustumCulled=true;mesh.matrixAutoUpdate=false;mesh.updateMatrix(); // static: never recompute its matrix
  // Large scenery/building batches cast and receive daylight shadows. Small detail
  // batches (grass, bushes, crates, trim) stay shadow-free to protect mobile FPS.
  mesh.castShadow=!isDetail&&!noCast;mesh.receiveShadow=!isDetail;mesh.userData.dayShadowEligible=!isDetail;
  chunkRoot(bucket.x,bucket.z,isDetail).add(mesh);
 }
}
function createGroundTexture(){
 const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d');ctx.fillStyle='#e9e9e9';ctx.fillRect(0,0,512,512);
 for(let i=0;i<9500;i++){const x=Math.random()*512,y=Math.random()*512,r=Math.random()*2.1+.35;ctx.fillStyle=Math.random()>.54?'rgba(0,0,0,.10)':'rgba(255,255,255,.14)';ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()}
 for(let i=0;i<75;i++){const x=Math.random()*512,y=Math.random()*512,r=10+Math.random()*32;const g=ctx.createRadialGradient(x,y,1,x,y,r);g.addColorStop(0,'rgba(0,0,0,.09)');g.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2)}
 const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(18*MAP_SCALE,18*MAP_SCALE);t.anisotropy=Math.min(renderer.capabilities.getMaxAnisotropy(),4);return t;
}
const detailedGroundMat=new THREE.MeshStandardMaterial({color:0xffffff,map:createGroundTexture(),roughness:1,metalness:0,vertexColors:true});
const oldTerrainMat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1,metalness:0,vertexColors:true});
// Procedural weapon finish: dark parkerized metal, fine wear, seams and stamped markings.
function createGunTexture(){
 const c=document.createElement('canvas');c.width=512;c.height=512;const x=c.getContext('2d');
 x.fillStyle='#59636b';x.fillRect(0,0,512,512);
 for(let i=0;i<26;i++){const y=i*20;x.fillStyle=i%2?'rgba(13,20,27,.20)':'rgba(184,195,201,.055)';x.fillRect(0,y,512,2)}
 for(let i=0;i<1150;i++){const px=Math.random()*512,py=Math.random()*512,a=.025+Math.random()*.12;x.fillStyle=Math.random()>.5?`rgba(225,234,239,${a})`:`rgba(5,10,14,${a})`;x.fillRect(px,py,Math.random()*3+.4,Math.random()*1.4+.3)}
 x.strokeStyle='rgba(8,14,19,.5)';x.lineWidth=3;for(let y=42;y<500;y+=86){x.beginPath();x.moveTo(0,y);x.lineTo(512,y);x.stroke()}
 x.fillStyle='rgba(10,17,22,.55)';x.fillRect(35,55,155,64);x.fillRect(325,354,140,78);
 x.fillStyle='rgba(218,226,229,.82)';x.font='bold 19px monospace';x.fillText('DZ-08',48,83);x.font='11px monospace';x.fillText('ROYAL ARMORY',48,101);
 x.fillStyle='rgba(229,172,63,.92)';x.fillRect(348,375,86,5);x.font='bold 10px monospace';x.fillText('CAUTION',348,397);
 for(let i=0;i<22;i++){const px=Math.random()*512,py=Math.random()*512;x.strokeStyle='rgba(220,230,235,.18)';x.lineWidth=.7;x.beginPath();x.moveTo(px,py);x.lineTo(px+rand(2,13),py+rand(-1,1));x.stroke()}
 const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=THREE.RepeatWrapping;t.wrapT=THREE.RepeatWrapping;t.anisotropy=Math.min(renderer.capabilities.getMaxAnisotropy(),4);return t;
}
const gunTexture=createGunTexture();
const weaponSurface=new THREE.MeshStandardMaterial({map:gunTexture,color:0xffffff,roughness:.43,metalness:.62,vertexColors:true});
const weaponPlainSurface=weaponSurface.clone();weaponPlainSurface.vertexColors=false;
const weaponMetal= new THREE.MeshStandardMaterial({color:0x69747d,roughness:.34,metalness:.82});

// ---------- terrain: rolling hills and lakes (the height function lives in terrain.js, shared with the server) ----------
const TILE_SIZE=120,TILE_SEG=24,TILE_COUNT=Math.ceil(MAP_SIZE/TILE_SIZE);
const terrainTiles=[];
const cSnow=new THREE.Color(0xeaf5ff),cGrass=new THREE.Color(0x6fa653),cGrassHi=new THREE.Color(0x93a65b),cRockC=new THREE.Color(0x8d918a),cSand=new THREE.Color(0xdcc891),cMud=new THREE.Color(0x6a6a48);
function terrainColor(h,slope,out,x,z){
 if(h<WATER_Y)out.copy(cSand).lerp(cMud,THREE.MathUtils.clamp((WATER_Y-h)/1.5,0,1));
 else if(h<.7)out.copy(cSand).lerp(cGrass,THREE.MathUtils.clamp((h-WATER_Y)/1.05,0,1));
 else if(h<6.5)out.copy(cGrass).lerp(cGrassHi,THREE.MathUtils.clamp((h-2)/4.5,0,1));
 else out.copy(cGrassHi).lerp(cRockC,THREE.MathUtils.clamp((h-6.5)/3.5,0,1));
 if(slope>.28)out.lerp(cRockC,THREE.MathUtils.clamp((slope-.28)/.25,0,.75));
 if(x!==undefined&&h>=WATER_Y){const k=DZT.ice(x,z);if(k>0)out.lerp(cSnow,k*(slope>.45?.6:1))}
}
const terrainIndex=(()=>{const n=TILE_SEG+1,idx=[];for(let j=0;j<TILE_SEG;j++)for(let i=0;i<TILE_SEG;i++){const a=j*n+i,b=a+1,c=a+n,d=c+1;idx.push(a,c,b,b,c,d)}return new THREE.BufferAttribute(new Uint16Array(idx),1)})();
const tileColorScratch=new THREE.Color();
function buildTerrainTile(tx,tz){
 const n=TILE_SEG+1,step=TILE_SIZE/TILE_SEG,x0=-MAP_HALF_SIZE+tx*TILE_SIZE,z0=-MAP_HALF_SIZE+tz*TILE_SIZE,e=1.5;
 const pos=new Float32Array(n*n*3),nor=new Float32Array(n*n*3),col=new Float32Array(n*n*3),uv=new Float32Array(n*n*2);
 for(let j=0;j<n;j++)for(let i=0;i<n;i++){
  const x=x0+i*step,z=z0+j*step,h=terrainH(x,z),gx=(terrainH(x+e,z)-terrainH(x-e,z))/(2*e),gz=(terrainH(x,z+e)-terrainH(x,z-e))/(2*e),k=j*n+i,il=1/Math.sqrt(gx*gx+1+gz*gz);
  pos[k*3]=x;pos[k*3+1]=h;pos[k*3+2]=z;nor[k*3]=-gx*il;nor[k*3+1]=il;nor[k*3+2]=-gz*il;
  terrainColor(h,Math.hypot(gx,gz),tileColorScratch,x,z);col[k*3]=tileColorScratch.r;col[k*3+1]=tileColorScratch.g;col[k*3+2]=tileColorScratch.b;
  uv[k*2]=(x+MAP_HALF_SIZE)/MAP_SIZE;uv[k*2+1]=(z+MAP_HALF_SIZE)/MAP_SIZE;
 }
 const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('normal',new THREE.BufferAttribute(nor,3));geo.setAttribute('color',new THREE.BufferAttribute(col,3));geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));geo.setIndex(terrainIndex);geo.computeBoundingSphere();
 const mesh=new THREE.Mesh(geo,detailedGroundMat);mesh.castShadow=false;mesh.receiveShadow=true;mesh.matrixAutoUpdate=false;mesh.updateMatrix();mesh.userData.cx=x0+TILE_SIZE/2;mesh.userData.cz=z0+TILE_SIZE/2;scene.add(mesh);terrainTiles.push(mesh);
}
for(let tz=0;tz<TILE_COUNT;tz++)for(let tx=0;tx<TILE_COUNT;tx++)buildTerrainTile(tx,tz);
// Lakes: one translucent disc per lake at water level. The terrain hides it everywhere the ground is higher than the water.
const waterMat=new THREE.MeshStandardMaterial({color:0x2f93c9,roughness:.18,metalness:.12,transparent:true,opacity:.8,depthWrite:false});
for(const l of DZT.LAKES){const w=new THREE.Mesh(new THREE.CircleGeometry(l.r*1.5,40),waterMat);w.rotation.x=-Math.PI/2;w.position.set(l.x,WATER_Y,l.z);w.receiveShadow=false;scene.add(w)}
const worldEdge=new THREE.Mesh(new THREE.CylinderGeometry(WORLD_BORDER_RADIUS,WORLD_BORDER_RADIUS,8,64,1,true),new THREE.MeshBasicMaterial({color:0x507a87,side:THREE.DoubleSide}));worldEdge.position.y=3;scene.add(worldEdge);

// Deterministic world: every client (and the server's pickup indices) must see the same trees, rocks and loot.
const WORLD_SEED=1337;
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const realRandom=Math.random;Math.random=mulberry32(WORLD_SEED);
const obstacles=[];
// Static scenery is batched into InstancedMeshes: hundreds of separate tree/rock
// draw calls become just a handful, while collision shapes stay independent.
const treeInstances={trunk:[],lower:[],upper:[]};
const rockInstances=[[],[]];
const dummy=new THREE.Object3D();
function addTree(x,z,s=1){
 const gy=terrainH(x,z),make=(y)=>{dummy.position.set(x,gy+y*s,z);dummy.rotation.set(0,0,0);dummy.scale.setScalar(s);dummy.updateMatrix();return dummy.matrix.clone()};
 treeInstances.trunk.push(make(1.35));
 treeInstances.lower.push(make(3.25));treeInstances.upper.push(make(4.55));
 obstacles.push({x,z,r:1.5*s});
}
function addRock(x,z,s=1){
 const index=Math.random()<.5?0:1;dummy.position.set(x,terrainH(x,z)+.9*s,z);dummy.rotation.set(rand(-.2,.2),rand(0,6),rand(-.2,.2));dummy.scale.set(1.15*s,.72*s,.9*s);dummy.updateMatrix();rockInstances[index].push(dummy.matrix.clone());obstacles.push({x,z,r:1.7*s});
}
function rand(a,b){return a+Math.random()*(b-a)}
function addInstances(geometry,material,matrices){if(matrices.length)addChunkedInstances(geometry,material,matrices,false)}
function addSceneryInstances(){
 addInstances(new THREE.CylinderGeometry(.28,.42,2.7,6),trunkMat,treeInstances.trunk);
 addInstances(new THREE.ConeGeometry(1.65,3.3,6),leafMat,treeInstances.lower);
 addInstances(new THREE.ConeGeometry(1.25,2.7,6),leaf2Mat,treeInstances.upper);
 const rockGeo=new THREE.DodecahedronGeometry(1.5,0);addInstances(rockGeo,rockMat,rockInstances[0]);addInstances(rockGeo,rockLight,rockInstances[1]);
}
// pointClear is called thousands of times while the island is generated, so obstacles are looked up through a small spatial grid
// (instead of scanning every obstacle) to keep loading fast on big maps. Obstacle radii are all far below the 16-unit cell size.
let castleKeepOut=true; // switched off once the world scenery is placed, so loot can go inside the castle
const clearGrid=new Map();let clearIndexed=0;
function pointClear(x,z,margin=7){
 if(Math.hypot(x,z)<=margin)return false;
 if(terrainH(x,z)<WATER_Y+.25)return false; // lakes
 if(castleKeepOut&&x*x+z*z<46*46)return false; // keep the bunker lift area clear
 if(castleKeepOut&&CASTLE&&Math.hypot(x-CASTLE.x,z-CASTLE.z)<CASTLE.half+30)return false; // no trees or rocks inside the castle grounds
 while(clearIndexed<obstacles.length){const o=obstacles[clearIndexed++],k=Math.floor(o.x/16)*100003+Math.floor(o.z/16);let a=clearGrid.get(k);if(!a)clearGrid.set(k,a=[]);a.push(o)}
 const cx=Math.floor(x/16),cz=Math.floor(z/16);
 for(let ix=-1;ix<=1;ix++)for(let iz=-1;iz<=1;iz++){const a=clearGrid.get((cx+ix)*100003+cz+iz);if(a)for(let i=0;i<a.length;i++){const o=a[i];if(Math.hypot(x-o.x,z-o.z)<o.r+3)return false}}
 return !nearRoad(x,z);
}
const HUT_SITES=DZT.HUT_SITES;
for(const [hx,hz] of HUT_SITES)obstacles.push({x:hx,z:hz,r:5.2}); // reserve hut footprints before trees/rocks are placed
// One watchtower per town: a landmark you can spot from far away.
const towerSpots=DZT.TOWNS.map(t=>{for(let k=0;k<14;k++){const a=k*.45+.7,x=t.x+Math.cos(a)*17,z=t.z+Math.sin(a)*17;if(HUT_SITES.every(q=>Math.hypot(q[0]-x,q[1]-z)>10))return[x,z]}return[t.x+17,t.z]});
for(const [tx,tz] of towerSpots)obstacles.push({x:tx,z:tz,r:2.7});
// ---------- the Ice Castle: outer walls with a gate, four corner towers, a keep with a tall spire. Reached by the icy road from Frostgate ----------
const castleMats={ice:new THREE.MeshStandardMaterial({color:0xa9d8f0,roughness:.22,metalness:.15,emissive:0x1d4f73,emissiveIntensity:.35}),dark:new THREE.MeshStandardMaterial({color:0x7db4d6,roughness:.3,metalness:.12,emissive:0x153f60,emissiveIntensity:.3}),roof:new THREE.MeshStandardMaterial({color:0xe2f6ff,roughness:.2,metalness:.1,emissive:0x3f86b8,emissiveIntensity:.45}),floor:new THREE.MeshStandardMaterial({color:0xc9e6f5,roughness:.3,metalness:.1,emissive:0x14374f,emissiveIntensity:.25}),glow:new THREE.MeshStandardMaterial({color:0x8fe3ff,roughness:.2,emissive:0x49c7ff,emissiveIntensity:1}),door:mat(0x16324a)};
const KEEP_HALF=25,KEEP_H=26; // the keep is hollow: walk in through its door
if(CASTLE){
 const cx=CASTLE.x,cz=CASTLE.z,W=CASTLE.half,gy=terrainH(cx,cz),[gnx,gnz]=CASTLE.gate;
 const unitBox=new THREE.BoxGeometry(1,1,1),unitCyl=new THREE.CylinderGeometry(1,1,1,14),unitCone=new THREE.ConeGeometry(1,1,12);
 const L={boxIce:[],boxDark:[],boxFloor:[],cylIce:[],cylDark:[],cylGlow:[],coneRoof:[]};
 const put=(arr,x,y0,z,sx,sy,sz,ry=0)=>{dummy.position.set(x,y0+sy/2,z);dummy.rotation.set(0,ry,0);dummy.scale.set(sx,sy,sz);dummy.updateMatrix();arr.push(dummy.matrix.clone())};
 const ob=(x,z,r)=>obstacles.push({x,z,r});
 const WALL_H=12,WALL_T=4,GAP=8;
 put(L.boxFloor,cx,gy-.06,cz,2*W,.18,2*W); // paved courtyard
 for(const [nx,nz] of [[0,1],[0,-1],[1,0],[-1,0]]){
  const tx=-nz,tz=nx,isGate=nx===gnx&&nz===gnz,ry=tx!==0?0:Math.PI/2;
  // ---- outer wall (with a gate) + battlements + a tower halfway along each wall ----
  for(const [u0,u1] of (isGate?[[-W,-GAP],[GAP,W]]:[[-W,W]])){
   const mid=(u0+u1)/2;put(L.boxIce,cx+nx*W+tx*mid,gy,cz+nz*W+tz*mid,u1-u0,WALL_H,WALL_T,ry);
   for(let u=u0+3;u<=u1-2;u+=5)put(L.boxDark,cx+nx*W+tx*u,gy+WALL_H,cz+nz*W+tz*u,2.6,2.2,WALL_T+.6,ry);
   for(let u=u0;u<=u1;u+=3.4)ob(cx+nx*W+tx*u,cz+nz*W+tz*u,2.7);
  }
  for(const u of [-W/2,W/2]){const x=cx+nx*W+tx*u,z=cz+nz*W+tz*u;put(L.cylIce,x,gy,z,4.5,20,4.5);put(L.coneRoof,x,gy+20,z,5.6,8,5.6);ob(x,z,5)}
  if(isGate){for(const u of [-GAP-1.8,GAP+1.8]){const x=cx+nx*W+tx*u,z=cz+nz*W+tz*u;put(L.boxIce,x,gy,z,3.6,18,4.8,ry);ob(x,z,2.6)}
   put(L.boxIce,cx+nx*W,gy+13.5,cz+nz*W,2*GAP+7.2,4.5,4.8,ry)}
  // ---- keep wall (hollow: a wide door on the gate side) ----
  const K=KEEP_HALF,kT=3.4;
  for(const [u0,u1] of (isGate?[[-K,-6.5],[6.5,K]]:[[-K,K]])){
   const mid=(u0+u1)/2;put(L.boxIce,cx+nx*K+tx*mid,gy,cz+nz*K+tz*mid,u1-u0,KEEP_H,kT,ry);
   for(let u=u0;u<=u1;u+=3.2)ob(cx+nx*K+tx*u,cz+nz*K+tz*u,2.6);
  }
  if(isGate)put(L.boxIce,cx+nx*K,gy+10.5,cz+nz*K,13,KEEP_H-10.5,kT,ry); // wall above the door
 }
 for(const sx of [-1,1])for(const sz of [-1,1]){
  const x=cx+sx*W,z=cz+sz*W;
  put(L.cylIce,x,gy,z,8,34,8);put(L.cylDark,x,gy+34,z,9.2,2.4,9.2);put(L.coneRoof,x,gy+36.4,z,9.8,14,9.8);ob(x,z,9);
  const kx=cx+sx*KEEP_HALF,kz=cz+sz*KEEP_HALF; // keep corner turrets
  put(L.cylIce,kx,gy,kz,6.5,38,6.5);put(L.coneRoof,kx,gy+38,kz,7.8,13,7.8);ob(kx,kz,6.8);
 }
 // roof + tall central spire
 put(L.boxDark,cx,gy+KEEP_H,cz,2*KEEP_HALF+4,2,2*KEEP_HALF+4);
 put(L.cylIce,cx,gy+KEEP_H+2,cz,9,34,9);put(L.cylDark,cx,gy+KEEP_H+36,cz,10.6,2.4,10.6);put(L.coneRoof,cx,gy+KEEP_H+38.4,cz,11,30,11);
 // interior: floor, glowing pillars and a frozen throne facing the door
 put(L.boxFloor,cx,gy-.04,cz,2*KEEP_HALF-3.4,.2,2*KEEP_HALF-3.4);
 for(const sx of [-1,1])for(const sz of [-1,1]){const x=cx+sx*10,z=cz+sz*10;put(L.cylGlow,x,gy,z,1.7,KEEP_H,1.7);ob(x,z,2.2)}
 {const ry=gnx!==0?Math.PI/2:0,bx=cx-gnx*(KEEP_HALF-6),bz=cz-gnz*(KEEP_HALF-6);
  put(L.boxDark,bx,gy,bz,12,1,6,ry);put(L.boxDark,bx-gnx*.5,gy+1,bz-gnz*.5,8,1.2,4,ry);
  put(L.boxIce,bx-gnx*2,gy+2.2,bz-gnz*2,3.6,1.4,2.6,ry);put(L.boxIce,bx-gnx*3,gy+3.6,bz-gnz*3,3.6,6.5,.9,ry);ob(bx,bz,4.5)}
 const geos={boxIce:[unitBox,castleMats.ice],boxDark:[unitBox,castleMats.dark],boxFloor:[unitBox,castleMats.floor],cylIce:[unitCyl,castleMats.ice],cylDark:[unitCyl,castleMats.dark],cylGlow:[unitCyl,castleMats.glow],coneRoof:[unitCone,castleMats.roof]};
 for(const k in L)if(L[k].length)addChunkedInstances(geos[k][0],geos[k][1],L[k],false);
}

// (The "Central City" was removed: the middle of the island is open ground again.)
// Layout is pure data (lots, roads, car spots, obstacle circles) so trees, loot and the minimap all agree with it. Meshes are built further down.
const roads=[]; // {ax,az,bx,bz,w,kind}: kind 's' = city street (asphalt), 'd' = dirt road out to a hut
function addRoad(ax,az,bx,bz,w,kind){const m=w/2+4;roads.push({ax,az,bx,bz,w,kind,x0:Math.min(ax,bx)-m,x1:Math.max(ax,bx)+m,z0:Math.min(az,bz)-m,z1:Math.max(az,bz)+m})}
function nearRoad(x,z,extra=2){for(let i=0;i<roads.length;i++){const r=roads[i];if(x<r.x0||x>r.x1||z<r.z0||z>r.z1)continue;const dx=r.bx-r.ax,dz=r.bz-r.az,l2=dx*dx+dz*dz;let t=l2?((x-r.ax)*dx+(z-r.az)*dz)/l2:0;t=t<0?0:t>1?1:t;if(Math.hypot(x-(r.ax+dx*t),z-(r.az+dz*t))<r.w/2+extra)return true}return false}
// Dirt roads: every hut links to its two nearest neighbours, and a spanning tree guarantees the whole island is connected. Roads never cross lakes.
function roadWet(ax,az,bx,bz){const n=Math.ceil(Math.hypot(bx-ax,bz-az)/9);for(let i=0;i<=n;i++){const t=i/n;if(terrainH(ax+(bx-ax)*t,az+(bz-az)*t)<WATER_Y+.2)return true}return false}
(function buildRoads(){
 const n=HUT_SITES.length,seen=new Set(),edges=[];
 const link=(i,j,near)=>{const k=i<j?i*1000+j:j*1000+i;if(seen.has(k)){if(near)edges.find(e=>(e.i===i&&e.j===j)||(e.i===j&&e.j===i)).near=true;return}seen.add(k);const a=HUT_SITES[i],b=HUT_SITES[j];edges.push({i,j,near,l:Math.hypot(a[0]-b[0],a[1]-b[1]),dry:!roadWet(a[0],a[1],b[0],b[1])})};
 for(let i=0;i<n;i++){const ds=[];for(let j=0;j<n;j++)if(j!==i)ds.push([Math.hypot(HUT_SITES[i][0]-HUT_SITES[j][0],HUT_SITES[i][1]-HUT_SITES[j][1]),j]);ds.sort((a,b)=>a[0]-b[0]);for(let k=0;k<ds.length&&ds[k][0]<300*MAP_SCALE/6;k++)link(i,ds[k][1],k<2)}
 const par=Array.from({length:n},(_,i)=>i),find=a=>par[a]===a?a:(par[a]=find(par[a])),keep=[];
 for(const e of edges.slice().sort((a,b)=>a.l-b.l)){if(!e.dry)continue;const a=find(e.i),b=find(e.j);if(a!==b){par[a]=b;keep.push(e)}}
 for(const e of edges)if(e.dry&&e.near&&!keep.includes(e)&&Math.random()<.5)keep.push(e); // a few extra loops so it is not just a tree
 for(const e of keep)addRoad(HUT_SITES[e.i][0],HUT_SITES[e.i][1],HUT_SITES[e.j][0],HUT_SITES[e.j][1],5.2,'d');
 if(CASTLE){ // the icy road from Frostgate to the castle gate (gently winding)
  const g=CASTLE.gate,f=CASTLE.from,ex=CASTLE.x+g[0]*(KEEP_HALF+8),ez=CASTLE.z+g[1]*(KEEP_HALF+8),len=Math.hypot(ex-f.x,ez-f.z),nx=-(ez-f.z)/len,nz=(ex-f.x)/len;let px=f.x,pz=f.z;
  for(let i=1;i<=14;i++){const t=i/14,off=Math.sin(t*Math.PI*2)*Math.sin(t*Math.PI)*16,x=f.x+(ex-f.x)*t+nx*off,z=f.z+(ez-f.z)*t+nz*off;addRoad(px,pz,x,z,7,'i');px=x;pz=z}
 }
 // one merged ribbon mesh that follows the hills
 const vs={d:[],i:[]},step=4.5;
 for(const r of roads){const len=Math.hypot(r.bx-r.ax,r.bz-r.az),nn=Math.max(1,Math.ceil(len/step)),nx=-(r.bz-r.az)/len,nz=(r.bx-r.ax)/len,hw=r.w/2;let prev=null;
  for(let k=0;k<=nn;k++){const t=k/nn,cx=r.ax+(r.bx-r.ax)*t,cz=r.az+(r.bz-r.az)*t,lx=cx+nx*hw,lz=cz+nz*hw,rx=cx-nx*hw,rz=cz-nz*hw;
   const cur=[lx,terrainH(lx,lz)+.07,lz,rx,terrainH(rx,rz)+.07,rz];
   if(prev)vs[r.kind].push(prev[0],prev[1],prev[2],prev[3],prev[4],prev[5],cur[0],cur[1],cur[2],prev[3],prev[4],prev[5],cur[3],cur[4],cur[5],cur[0],cur[1],cur[2]);
   prev=cur}}
 for(const kind in vs){const verts=vs[kind];if(!verts.length)continue;const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(verts),3));g.computeVertexNormals();
  const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:kind==='i'?0xd8eefb:0xb7a070,roughness:kind==='i'?.35:1,emissive:kind==='i'?0x1b4a6b:0,emissiveIntensity:.25,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,side:THREE.DoubleSide}));m.receiveShadow=true;m.frustumCulled=false;scene.add(m)}
})();
// ---------- Surface railway: a loop through every town, one station per town ----------
const RAIL=(function(){
 const tw=DZT.TOWNS;if(tw.length<3)return null;
 const STEP=5,sts=tw.map(t=>{const d=Math.hypot(t.x,t.z)||1;return{name:t.name,x:t.x-t.x/d*24,z:t.z-t.z/d*24,ang:Math.atan2(t.z,t.x)}}).sort((a,b)=>a.ang-b.ang);
 const nSt=sts.length,ctrl=[];
 for(let i=0;i<nSt;i++){const a=sts[i],b=sts[(i+1)%nSt];ctrl.push({x:a.x,z:a.z,st:i});const L=Math.hypot(b.x-a.x,b.z-a.z),n=Math.max(1,Math.round(L/45));for(let k=1;k<n;k++){const t=k/n;ctrl.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t})}}
 const keepOut=c=>{ // push a control point out of lakes, the castle grounds and huts
  for(const l of DZT.LAKES){const dx=c.x-l.x,dz=c.z-l.z,d=Math.hypot(dx,dz)||1,lim=l.r*1.75+14;if(d<lim){c.x=l.x+dx/d*lim;c.z=l.z+dz/d*lim}}
  if(CASTLE){const dx=c.x-CASTLE.x,dz=c.z-CASTLE.z,d=Math.hypot(dx,dz)||1,lim=CASTLE.half+85;if(d<lim){c.x=CASTLE.x+dx/d*lim;c.z=CASTLE.z+dz/d*lim}}
  for(const h of HUT_SITES){const dx=c.x-h[0],dz=c.z-h[1],d=Math.hypot(dx,dz)||1;if(d<20){c.x=h[0]+dx/d*20;c.z=h[1]+dz/d*20}}
 };
 for(let it=0;it<8;it++){
  for(const c of ctrl)if(c.st===undefined)keepOut(c);
  const m=ctrl.length;const nx=ctrl.map((c,i)=>{if(c.st!==undefined)return c;const a=ctrl[(i+m-1)%m],b=ctrl[(i+1)%m];return{x:c.x*.5+(a.x+b.x)*.25,z:c.z*.5+(a.z+b.z)*.25}});
  for(let i=0;i<m;i++)if(ctrl[i].st===undefined){ctrl[i].x=nx[i].x;ctrl[i].z=nx[i].z}
 }
 for(const c of ctrl)if(c.st===undefined)keepOut(c);
 // closed Catmull-Rom through the control points, resampled every STEP units
 const m=ctrl.length,dense=[];
 for(let i=0;i<m;i++){const p0=ctrl[(i+m-1)%m],p1=ctrl[i],p2=ctrl[(i+1)%m],p3=ctrl[(i+2)%m];
  for(let k=0;k<10;k++){const t=k/10,t2=t*t,t3=t2*t,f=(a,b,c,d)=>.5*((2*b)+(-a+c)*t+(2*a-5*b+4*c-d)*t2+(-a+3*b-3*c+d)*t3);dense.push([f(p0.x,p1.x,p2.x,p3.x),f(p0.z,p1.z,p2.z,p3.z)])}}
 const cum=[0];for(let i=1;i<=dense.length;i++){const a=dense[i-1],b=dense[i%dense.length];cum.push(cum[i-1]+Math.hypot(b[0]-a[0],b[1]-a[1]))}
 const len=cum[cum.length-1],N=Math.floor(len/STEP),P=[],real=len/N;
 let j=0;for(let i=0;i<N;i++){const d=i*real;while(cum[j+1]<d)j++;const a=dense[j],b=dense[(j+1)%dense.length],t=(d-cum[j])/((cum[j+1]-cum[j])||1);P.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t])}
 // station positions along the loop
 const stations=sts.map((q,i)=>{let bi=0,bd=1e9;for(let k=0;k<N;k++){const d=Math.hypot(P[k][0]-q.x,P[k][1]-q.z);if(d<bd){bd=d;bi=k}}return{name:q.name,idx:bi,s:bi*real,x:P[bi][0],z:P[bi][1]}});
 stations.sort((a,b)=>a.s-b.s);
 // rail height: follows the ground, over lakes it rides on a bridge; smoothed, and level through stations
 let Y=P.map(p=>Math.max(terrainH(p[0],p[1]),WATER_Y+.8)+.3);
 for(let pass=0;pass<4;pass++){const Z=Y.slice();for(let i=0;i<N;i++){let sum=0;for(let k=-6;k<=6;k++)sum+=Y[(i+k+N)%N];Z[i]=sum/13}Y=Z}
 for(const st of stations){st.y=Math.max(terrainH(st.x,st.z),WATER_Y+.8)+.3}
 for(let i=0;i<N;i++){let w=0,sy=0;for(const st of stations){let d=Math.abs(i-st.idx);d=Math.min(d,N-d);const dd=d*real,ww=dd<45?1:dd<100?1-(dd-45)/55:0;if(ww>w){w=ww;sy=st.y}}if(w>0)Y[i]=Y[i]*(1-w)+sy*w}
 for(let i=0;i<N;i++){const g=terrainH(P[i][0],P[i][1]);if(Y[i]<g+.15)Y[i]=g+.15} // never buried
 const out={P,Y,N,STEP:real,len,stations,
  at(sv,o){const f=(((sv%len)+len)%len)/real,i=Math.floor(f)%N,k=(i+1)%N,t=f-Math.floor(f);o.x=P[i][0]+(P[k][0]-P[i][0])*t;o.z=P[i][1]+(P[k][1]-P[i][1])*t;o.y=Y[i]+(Y[k]-Y[i])*t;const dx=P[k][0]-P[i][0],dz=P[k][1]-P[i][1],l=Math.hypot(dx,dz)||1;o.tx=dx/l;o.tz=dz/l;o.slope=(Y[k]-Y[i])/real;return o}};
 for(let k=0;k<N;k+=3){const a=P[k],b=P[(k+3)%N];addRoad(a[0],a[1],b[0],b[1],10,'r')} // keeps trees and rocks off the line
 return out;
})();
for(let i=0;i<Math.round(138*AREA_K);i++){let x,z;do{x=rand(-SCENERY_LIMIT,SCENERY_LIMIT);z=rand(-SCENERY_LIMIT,SCENERY_LIMIT)}while(!pointClear(x,z,19)||Math.hypot(x,z)>PLAYABLE_EDGE-8);if(Math.random()<.72)addTree(x,z,rand(.72,1.3));else addRock(x,z,rand(.7,1.35));}
// Repeated static hut parts are instanced across nearby map chunks. This keeps
// the same geometry/material detail while avoiding dozens of separate Mesh draws.
const hutParts={
 base:{geometry:new THREE.BoxGeometry(8,4.1,7),material:mat(0xb58a58),detail:false,matrices:[]},
 roof:{geometry:new THREE.ConeGeometry(6.2,3,4),material:mat(0x704a38),detail:false,matrices:[]},
 door:{geometry:new THREE.BoxGeometry(1.4,2.4,.12),material:mat(0x402b24),detail:false,matrices:[]},
 beam:{geometry:new THREE.BoxGeometry(.22,4.1,.22),material:mat(0x49352a),detail:true,matrices:[]},
 pane:{geometry:new THREE.BoxGeometry(1.18,1.08,.09),material:new THREE.MeshStandardMaterial({color:0x6fb5c5,emissive:0x173b4b,emissiveIntensity:.35,roughness:.24,metalness:.25}),detail:true,matrices:[]},
 frame:{geometry:new THREE.BoxGeometry(1.38,1.28,.13),material:mat(0x49352a),detail:true,matrices:[]},
 cross:{geometry:new THREE.BoxGeometry(.07,1.1,.08),material:mat(0x49352a),detail:true,matrices:[]},
 lintel:{geometry:new THREE.BoxGeometry(1.65,.18,.2),material:mat(0x49352a),detail:true,matrices:[]},
 chimney:{geometry:new THREE.BoxGeometry(.8,2.25,.8),material:mat(0x70564a),detail:true,matrices:[]},
 chimneyCap:{geometry:new THREE.BoxGeometry(1.05,.18,1.05),material:mat(0x49352a),detail:true,matrices:[]}
};
function pushHutPart(name,x,z,ox,oy,oz,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1){
 dummy.position.set(x+ox,oy+terrainH(x,z),z+oz);dummy.rotation.set(rx,ry,rz);dummy.scale.set(sx,sy,sz);dummy.updateMatrix();hutParts[name].matrices.push(dummy.matrix.clone());
}
function addHut(x,z){
 pushHutPart('base',x,z,0,2,0);
 pushHutPart('roof',x,z,0,5.3,0,0,Math.PI/4);
 pushHutPart('door',x,z,0,1.2,-3.56);
 for(const bx of [-3.78,3.78])pushHutPart('beam',x,z,bx,2,-3.48);
 for(const wx of [-2.25,2.25]){
  pushHutPart('pane',x,z,wx,2.55,-3.57);
  pushHutPart('frame',x,z,wx,2.55,-3.53,0,0,0,1,1,.45);
  pushHutPart('cross',x,z,wx,2.55,-3.72);
 }
 pushHutPart('lintel',x,z,0,2.48,-3.69);
 pushHutPart('chimney',x,z,2.6,6.05,.8);
 pushHutPart('chimneyCap',x,z,2.6,7.18,.8);
}
for(const [hx,hz] of HUT_SITES)addHut(hx,hz);
for(const part of Object.values(hutParts)){
 if(part.matrices.length)addChunkedInstances(part.geometry,part.material,part.matrices,part.detail);
}

{const wood=mat(0x6b4a33),roofC=mat(0xa0402f),legs=[],decks=[],cabins=[],roofs=[];
 for(const [tx,tz] of towerSpots){const gy=terrainH(tx,tz);dummy.rotation.set(0,0,0);dummy.scale.set(1,1,1);
  for(const [lx,lz] of [[-2,-2],[2,-2],[-2,2],[2,2]]){dummy.position.set(tx+lx,gy+6.2,tz+lz);dummy.updateMatrix();legs.push(dummy.matrix.clone())}
  dummy.position.set(tx,gy+12.4,tz);dummy.updateMatrix();decks.push(dummy.matrix.clone());
  dummy.position.set(tx,gy+13.7,tz);dummy.updateMatrix();cabins.push(dummy.matrix.clone());
  dummy.position.set(tx,gy+15.95,tz);dummy.rotation.y=Math.PI/4;dummy.updateMatrix();roofs.push(dummy.matrix.clone());dummy.rotation.set(0,0,0)}
 addChunkedInstances(new THREE.CylinderGeometry(.3,.45,12.4,5),wood,legs,false);addChunkedInstances(new THREE.BoxGeometry(6,.45,6),wood,decks,false);
 addChunkedInstances(new THREE.BoxGeometry(4.4,2.3,4.4),wood,cabins,false);addChunkedInstances(new THREE.ConeGeometry(3.7,2.2,4),roofC,roofs,false)}
if(CASTLE){ // jagged ice crystals around the castle
 const sp=[];
 for(let i=0;i<90;i++){const a=Math.random()*6.283,r=112+Math.random()*100,x=CASTLE.x+Math.cos(a)*r,z=CASTLE.z+Math.sin(a)*r;
  if(nearRoad(x,z,4)||terrainH(x,z)<WATER_Y+.3||Math.hypot(x,z)>PLAYABLE_EDGE-6)continue;
  const h=4+Math.random()*13,rr=1.1+Math.random()*2;dummy.position.set(x,terrainH(x,z)+h/2-.3,z);dummy.rotation.set((Math.random()-.5)*.3,Math.random()*6,(Math.random()-.5)*.3);dummy.scale.set(rr,h,rr);dummy.updateMatrix();sp.push(dummy.matrix.clone());obstacles.push({x,z,r:rr*.9+.4})}
 addChunkedInstances(new THREE.ConeGeometry(1,1,5),castleMats.roof,sp,false);
}
addSceneryInstances();
function addEnhancedGroundDetails(){
 const bladeGeoA=new THREE.ConeGeometry(.075,.42,3),bladeGeoB=new THREE.ConeGeometry(.06,.31,3);
 const grassMatA=new THREE.MeshStandardMaterial({color:0x6da84c,roughness:1}),grassMatB=new THREE.MeshStandardMaterial({color:0x9bbd5a,roughness:1});const obj=new THREE.Object3D();
 const grassMatricesA=[],grassMatricesB=[];
 for(let i=0;i<Math.round(900*AREA_K);i++){let x=0,z=0,tries=0;do{x=rand(-DETAIL_LIMIT,DETAIL_LIMIT);z=rand(-DETAIL_LIMIT,DETAIL_LIMIT);tries++}while(tries<24&&(!pointClear(x,z,6)||Math.hypot(x,z)<8||Math.hypot(x,z)>PLAYABLE_EDGE-4));
  obj.position.set(x,.2+terrainH(x,z),z);obj.rotation.set(rand(-.16,.16),rand(0,Math.PI*2),rand(-.16,.16));obj.scale.setScalar(rand(.65,1.35));obj.updateMatrix();grassMatricesA.push(obj.matrix.clone());
  obj.position.set(x+.13,.15+terrainH(x,z),z+.08);obj.rotation.y+=.8;obj.scale.setScalar(rand(.65,1.2));obj.updateMatrix();grassMatricesB.push(obj.matrix.clone());
 }
 addChunkedInstances(bladeGeoA,grassMatA,grassMatricesA,true);addChunkedInstances(bladeGeoB,grassMatB,grassMatricesB,true);
 // Small shrubs add shape variation without creating hundreds of draw calls.
 const bushGeo=new THREE.DodecahedronGeometry(.68,0),bushMat=new THREE.MeshStandardMaterial({color:0x286d3c,roughness:1}),bushMatrices=[];
 for(let i=0;i<Math.round(96*AREA_K);i++){let x,z,tries=0;do{x=rand(-SCENERY_LIMIT,SCENERY_LIMIT);z=rand(-SCENERY_LIMIT,SCENERY_LIMIT);tries++}while(tries<20&&(!pointClear(x,z,7)||Math.hypot(x,z)<12||Math.hypot(x,z)>PLAYABLE_EDGE-8));obj.position.set(x,.48+terrainH(x,z),z);obj.rotation.set(rand(-.2,.2),rand(0,6.28),rand(-.2,.2));obj.scale.set(rand(.65,1.25),rand(.55,1),rand(.65,1.25));obj.updateMatrix();bushMatrices.push(obj.matrix.clone())}
 addChunkedInstances(bushGeo,bushMat,bushMatrices,true);
 // Crates and barrels near huts are partitioned too, so low chunk ranges
 // remove distant settlement clutter from both PC and mobile rendering.
 const crateGeo=new THREE.BoxGeometry(1.15,1.05,1.15),crateMat=new THREE.MeshStandardMaterial({color:0x93643b,roughness:.92}),crateMatrices=[];
 const barrelGeo=new THREE.CylinderGeometry(.37,.42,1.12,9),barrelMat=new THREE.MeshStandardMaterial({color:0x53636a,roughness:.65,metalness:.35}),barrelMatrices=[];
 for(const [hx,hz] of HUT_SITES){for(let j=0;j<5;j++){const a=j*1.21;obj.position.set(hx+rand(5.6,8.2)*Math.cos(a),.53,hz+rand(5.6,8.2)*Math.sin(a));obj.position.y+=terrainH(hx,hz);obj.rotation.set(0,rand(0,6.28),0);obj.scale.setScalar(rand(.8,1.08));obj.updateMatrix();crateMatrices.push(obj.matrix.clone())}
  for(let j=0;j<4;j++){const a=j*1.55;obj.position.set(hx+rand(6,8)*Math.cos(a),.56,hz+rand(6,8)*Math.sin(a));obj.position.y+=terrainH(hx,hz);obj.rotation.set(0,rand(0,6.28),0);obj.scale.set(1,rand(.85,1.15),1);obj.updateMatrix();barrelMatrices.push(obj.matrix.clone())}
 }
 addChunkedInstances(crateGeo,crateMat,crateMatrices,true);addChunkedInstances(barrelGeo,barrelMat,barrelMatrices,true);
}
addEnhancedGroundDetails();

// Bucket obstacle positions so movement and bullet checks only inspect nearby items.
const OBSTACLE_CELL=16, obstacleBuckets=new Map();
function obstacleKey(cx,cz){return cx*1024+cz}
for(const o of obstacles){const cx=Math.floor((o.x+OBSTACLE_BUCKET_OFFSET)/OBSTACLE_CELL),cz=Math.floor((o.z+OBSTACLE_BUCKET_OFFSET)/OBSTACLE_CELL),key=obstacleKey(cx,cz);if(!obstacleBuckets.has(key))obstacleBuckets.set(key,[]);obstacleBuckets.get(key).push(o)}
const nearbyObstacleScratch=[];
function nearbyObstacles(x,z){const cx=Math.floor((x+OBSTACLE_BUCKET_OFFSET)/OBSTACLE_CELL),cz=Math.floor((z+OBSTACLE_BUCKET_OFFSET)/OBSTACLE_CELL),found=nearbyObstacleScratch;found.length=0;for(let ix=-1;ix<=1;ix++)for(let iz=-1;iz<=1;iz++){const bucket=obstacleBuckets.get(obstacleKey(cx+ix,cz+iz));if(bucket)for(let i=0;i<bucket.length;i++)found.push(bucket[i])}return found}

// Low-poly hero models share base geometry. Each fighter gets a unique palette and
// helmet silhouette; each model is merged into one vertex-coloured mesh to keep FPS high.
const characterGeo={
 body:new THREE.CapsuleGeometry(.46,.72,3,7),head:new THREE.SphereGeometry(.33,10,8),
 helmet:new THREE.SphereGeometry(.39,10,7,0,Math.PI*2,0,Math.PI/2),visor:new THREE.BoxGeometry(.55,.15,.075),
 chest:new THREE.BoxGeometry(.69,.55,.16),chestStripe:new THREE.BoxGeometry(.12,.42,.045),
 belt:new THREE.BoxGeometry(.87,.16,.48),pack:new THREE.BoxGeometry(.68,.78,.34),packDetail:new THREE.BoxGeometry(.43,.13,.08),
 arm:new THREE.CapsuleGeometry(.145,.43,2,6),shoulder:new THREE.SphereGeometry(.235,8,7),
 leg:new THREE.CapsuleGeometry(.18,.44,2,6),knee:new THREE.SphereGeometry(.205,8,6),boot:new THREE.BoxGeometry(.42,.23,.65),
 gun:new THREE.BoxGeometry(.2,.18,.88),gunGrip:new THREE.BoxGeometry(.13,.25,.17),gunSight:new THREE.BoxGeometry(.11,.1,.18),
 ridge:new THREE.BoxGeometry(.13,.28,.15),horn:new THREE.ConeGeometry(.095,.34,5),
 helmetBrim:new THREE.BoxGeometry(.68,.1,.45),helmetMohawk:new THREE.BoxGeometry(.16,.42,.15),
 helmetSide:new THREE.BoxGeometry(.16,.24,.19),helmetBand:new THREE.BoxGeometry(.78,.12,.36),
 shadow:new THREE.CircleGeometry(.82,12),lodGun:new THREE.BoxGeometry(.2,.16,.95)
};
const SKINS=[
 {name:'Tidal Vanguard',suit:0x147b97,pants:0x1b2e49,armor:0x35c8d5,accent:0x9affef,gear:0x16475f,helmet:0x103c53,skin:0xc98e69},
 {name:'Crimson Circuit',suit:0xa52e42,pants:0x29263a,armor:0xe45a57,accent:0xffc05c,gear:0x66283b,helmet:0x7d2036,skin:0xe0ad85},
 {name:'Toxic Ranger',suit:0x54872a,pants:0x263c2b,armor:0x92c93d,accent:0xe2ff69,gear:0x315329,helmet:0x456b26,skin:0x9f694c},
 {name:'Solar Strike',suit:0xb47722,pants:0x34303a,armor:0xe7b94c,accent:0xffed9b,gear:0x68451f,helmet:0x9a641e,skin:0xe8bc91},
 {name:'Violet Phantom',suit:0x65419e,pants:0x25233e,armor:0x9b70d0,accent:0xf3a8ff,gear:0x403060,helmet:0x4d327f,skin:0xb77d65},
 {name:'Arctic Ops',suit:0x8eb8c8,pants:0x354b5c,armor:0xd7edf0,accent:0x69e4ff,gear:0x486777,helmet:0xc4e3e8,skin:0xd6a984},
 {name:'Desert Nomad',suit:0x9b714c,pants:0x514334,armor:0xc8a16a,accent:0xffd18a,gear:0x725339,helmet:0x806044,skin:0x87563e},
 {name:'Pink Pulse',suit:0xb83f83,pants:0x35233d,armor:0xe86eb0,accent:0xffb7e8,gear:0x77305c,helmet:0xa53677,skin:0xf0c3a2},
 {name:'Forest Sentinel',suit:0x285e4b,pants:0x263b32,armor:0x43866a,accent:0xb4e5a1,gear:0x1d4539,helmet:0x244f3e,skin:0xa87353},
 {name:'Cobalt Ace',suit:0x244fa2,pants:0x202b49,armor:0x397ce0,accent:0x8ed7ff,gear:0x1d356b,helmet:0x1e3f86,skin:0xd39b78},
 {name:'Golden Warden',suit:0x9b8427,pants:0x373326,armor:0xd8bd45,accent:0xfff0a0,gear:0x66551c,helmet:0x826b20,skin:0xb87957},
 {name:'Magma Scout',suit:0x9b4828,pants:0x35272a,armor:0xdf7041,accent:0xffbd67,gear:0x633522,helmet:0x743421,skin:0xe6b18b},
 {name:'Glacier Ghost',suit:0x527a9c,pants:0x293b52,armor:0x8cb5d4,accent:0xd1f8ff,gear:0x35536c,helmet:0x416b8d,skin:0x996e5a},
 {name:'Cyber Lime',suit:0x557d22,pants:0x27362b,armor:0xa2d83a,accent:0xeaff54,gear:0x3f5d1e,helmet:0x42651a,skin:0xe8b994},
 {name:'Royal Rogue',suit:0x533b74,pants:0x29273d,armor:0x8063ad,accent:0xd8bdff,gear:0x392c54,helmet:0x463160,skin:0x774d3c},
 {name:'Sandstorm',suit:0x9a875d,pants:0x4a4436,armor:0xc3ae7b,accent:0xf4e1a3,gear:0x706344,helmet:0x827450,skin:0xc88e69},
 {name:'Crimson Wolf',suit:0x7f2332,pants:0x2b2631,armor:0xc3404b,accent:0xff9191,gear:0x4e202d,helmet:0x671e2c,skin:0xdca27c},
 {name:'Aqua Ninja',suit:0x176d72,pants:0x1e343e,armor:0x2ca5a2,accent:0x9affef,gear:0x164b52,helmet:0x12565c,skin:0x9d694e},
 {name:'Copper Viper',suit:0x89512f,pants:0x3a2e2a,armor:0xc37b4b,accent:0xf5c08b,gear:0x563722,helmet:0x704126,skin:0xf0c9a5},
 {name:'Midnight Nova',suit:0x333e69,pants:0x1d263e,armor:0x606fbd,accent:0xb7c7ff,gear:0x252f50,helmet:0x29365e,skin:0x80563f},
 {name:'Whiteout',suit:0xb9c3c7,pants:0x596a76,armor:0xe3e9e8,accent:0x7de7f5,gear:0x7a8d98,helmet:0xe0e8e8,skin:0xc88e69},
 {name:'Inferno Drake',suit:0x7a1f1a,pants:0x2a1a1a,armor:0xff5a1f,accent:0xffd23f,gear:0x4a1a14,helmet:0x5c1712,skin:0xd9a07a},
 {name:'Neon Samurai',suit:0x1b1f3a,pants:0x10122a,armor:0xff2e93,accent:0x39f3ff,gear:0x2a2f5e,helmet:0x151833,skin:0xe0b08c},
 {name:'Shadow Operative',suit:0x1c1f24,pants:0x121418,armor:0x3a414b,accent:0xff3b3b,gear:0x24282f,helmet:0x16181c,skin:0x8a5a44},
 {name:'Jungle Mamba',suit:0x2f6b2f,pants:0x1c3a22,armor:0x6fbf3a,accent:0xc8ff4d,gear:0x214d27,helmet:0x254f26,skin:0xb27a56},
 {name:'Frostbyte',suit:0x2a5f8f,pants:0x1a3350,armor:0x7fd3ff,accent:0xe6fbff,gear:0x1f4a73,helmet:0x9fdcf5,skin:0xeec5a3},
 {name:'Bubblegum Bandit',suit:0xff7ab8,pants:0x6a3c7a,armor:0xffc2e0,accent:0x7af0ff,gear:0xc85a99,helmet:0xff9ccd,skin:0xf3c9a9},
 {name:'Emerald Knight',suit:0x0f6b4a,pants:0x123a30,armor:0x2fd49a,accent:0xfff3b0,gear:0x0c4f38,helmet:0x0d5a3f,skin:0xc58a64},
 {name:'Rust Raider',suit:0x7a4a2a,pants:0x3a2a1f,armor:0xa8643a,accent:0xe8c07a,gear:0x56331c,helmet:0x6a3d22,skin:0xd29a73},
 {name:'Void Walker',suit:0x2b1650,pants:0x150b2b,armor:0x7a3fe0,accent:0xd9a6ff,gear:0x3a2070,helmet:0x1f0f40,skin:0xa97c62},
 {name:'Sunset Striker',suit:0xd9622b,pants:0x4a2340,armor:0xffa24d,accent:0xffe29a,gear:0x8f3c24,helmet:0xb04a28,skin:0xe6b48e},
 {name:'Chrome Phantom',suit:0x9aa3ad,pants:0x4b5560,armor:0xd8dee4,accent:0x4de1ff,gear:0x6b7681,helmet:0xc4ccd3,skin:0xcb9570},
 {name:'Gold Rush',suit:0x8a6a10,pants:0x2f2a12,armor:0xffd700,accent:0xfff7b8,gear:0x5e4a0c,helmet:0xc9a20a,skin:0xe3ae86}
];
function mergeCharacterParts(parts){
 const converted=parts.map(part=>{
  const geo=part.geo.index?part.geo.toNonIndexed():part.geo.clone();
  const matrix=new THREE.Matrix4().compose(new THREE.Vector3(...part.pos),new THREE.Quaternion().setFromEuler(new THREE.Euler(...part.rot)),new THREE.Vector3(1,1,1));
  geo.applyMatrix4(matrix);
  const c=new THREE.Color(part.color),count=geo.attributes.position.count,colors=new Float32Array(count*3);
  for(let i=0;i<count;i++){const j=i*3;colors[j]=c.r;colors[j+1]=c.g;colors[j+2]=c.b;}
  geo.setAttribute('color',new THREE.BufferAttribute(colors,3));return geo;
 });
 const total=converted.reduce((n,g)=>n+g.attributes.position.count,0),positions=new Float32Array(total*3),normals=new Float32Array(total*3),colors=new Float32Array(total*3);
 let offset=0;for(const geo of converted){const count=geo.attributes.position.count,n=count*3;positions.set(geo.attributes.position.array,offset*3);normals.set(geo.attributes.normal.array,offset*3);colors.set(geo.attributes.color.array,offset*3);offset+=count;}
 const merged=new THREE.BufferGeometry();merged.setAttribute('position',new THREE.BufferAttribute(positions,3));merged.setAttribute('normal',new THREE.BufferAttribute(normals,3));merged.setAttribute('color',new THREE.BufferAttribute(colors,3));merged.computeBoundingSphere();return merged;
}
function mergeWeaponParts(parts){
 const chunks=[];let total=0;
 for(const part of parts){
  const geo=part.geo.clone().toNonIndexed();
  const matrix=new THREE.Matrix4().compose(new THREE.Vector3(...part.pos),new THREE.Quaternion().setFromEuler(new THREE.Euler(...(part.rot||[0,0,0]))),new THREE.Vector3(...(part.scale||[1,1,1])));
  geo.applyMatrix4(matrix);const count=geo.attributes.position.count;total+=count;chunks.push({geo,count,color:new THREE.Color(part.color??0xffffff)});
 }
 const position=new Float32Array(total*3),normal=new Float32Array(total*3),uv=new Float32Array(total*2),color=new Float32Array(total*3);let offset=0;
 for(const part of chunks){const {geo,count}=part,n=count*3;position.set(geo.attributes.position.array,offset*3);normal.set(geo.attributes.normal.array,offset*3);uv.set(geo.attributes.uv.array,offset*2);for(let i=0;i<count;i++){const j=(offset+i)*3;color[j]=part.color.r;color[j+1]=part.color.g;color[j+2]=part.color.b;}offset+=count;}
 const merged=new THREE.BufferGeometry();merged.setAttribute('position',new THREE.BufferAttribute(position,3));merged.setAttribute('normal',new THREE.BufferAttribute(normal,3));merged.setAttribute('uv',new THREE.BufferAttribute(uv,2));merged.setAttribute('color',new THREE.BufferAttribute(color,3));merged.computeBoundingSphere();return merged;
}
function createRifle(accentColor){
 const dark=0x9da5aa,mid=0xb5bdc1,black=0x747e85;
 const parts=[
  {geo:new THREE.BoxGeometry(.24,.22,.62),pos:[0,0,-.08],color:mid},             // receiver
  {geo:new THREE.BoxGeometry(.225,.19,.45),pos:[0,.005,-.52],color:dark},      // handguard
  {geo:new THREE.BoxGeometry(.19,.17,.31),pos:[0,.015,.37],color:dark},        // stock
  {geo:new THREE.BoxGeometry(.205,.2,.055),pos:[0,.015,.55],color:black},     // butt pad
  {geo:new THREE.CylinderGeometry(.045,.052,.43,9),pos:[0,.035,-.96],rot:[Math.PI/2,0,0],color:mid},
  {geo:new THREE.CylinderGeometry(.072,.065,.11,9),pos:[0,.035,-1.22],rot:[Math.PI/2,0,0],color:black},
  {geo:new THREE.BoxGeometry(.095,.045,.62),pos:[0,.145,-.39],color:black},   // top rail
  {geo:new THREE.BoxGeometry(.14,.055,.2),pos:[0,.19,-.2],color:dark},
  {geo:new THREE.BoxGeometry(.13,.15,.19),pos:[0,.285,-.2],color:mid},        // optic body
  {geo:new THREE.BoxGeometry(.12,.04,.12),pos:[0,.375,-.2],color:accentColor},
  {geo:new THREE.BoxGeometry(.13,.24,.16),pos:[0,-.21,.18],rot:[.22,0,0],color:black}, // pistol grip
  {geo:new THREE.BoxGeometry(.055,.09,.32),pos:[.139,.015,-.49],color:dark},
  {geo:new THREE.BoxGeometry(.055,.09,.32),pos:[-.139,.015,-.49],color:dark},
  {geo:new THREE.BoxGeometry(.11,.13,.14),pos:[0,-.13,-.53],color:black},    // foregrip
  {geo:new THREE.BoxGeometry(.13,.035,.34),pos:[0,.115,-.52],color:mid}       // upper handguard rib
 ];
 const rifle=new THREE.Group();const body=new THREE.Mesh(mergeWeaponParts(parts),weaponSurface);body.castShadow=false;body.receiveShadow=false;rifle.add(body);
 // Detachable magazine and bolt are animated independently during reload and firing.
 const magazine=new THREE.Mesh(new THREE.BoxGeometry(.155,.32,.19),weaponPlainSurface);magazine.position.set(0,-.235,-.025);magazine.rotation.x=.12;rifle.add(magazine);
 const bolt=new THREE.Mesh(new THREE.BoxGeometry(.105,.045,.2),weaponMetal);bolt.position.set(0,.125,-.04);rifle.add(bolt);
 const muzzleFlash=new THREE.Mesh(new THREE.ConeGeometry(.135,.34,7),new THREE.MeshBasicMaterial({color:0xffd77b,transparent:true,opacity:0,depthWrite:false}));muzzleFlash.rotation.x=-Math.PI/2;muzzleFlash.position.set(0,.035,-1.31);rifle.add(muzzleFlash);
 rifle.userData={magazine,bolt,muzzleFlash};return rifle;
}
const skinMaterialCache=new Map(),lodGeometryCache=new Map(),detailGeometryCache=new Map();
// Extra character detail (comms, goggles, pouches, grenades, straps, gloves, shin guards...). Each group of details is merged into ONE
// vertex-coloured mesh per skin and body part, so the extra look costs only a few draw calls per fighter.
const detailGeo={
 neck:new THREE.CylinderGeometry(.3,.36,.16,8),pad:new THREE.BoxGeometry(.34,.13,.42),rib:new THREE.BoxGeometry(.12,.4,.3),pouch:new THREE.BoxGeometry(.17,.17,.11),buckle:new THREE.BoxGeometry(.15,.1,.04),
 gren:new THREE.CylinderGeometry(.065,.065,.2,6),canister:new THREE.CylinderGeometry(.1,.1,.5,8),antenna:new THREE.CylinderGeometry(.012,.012,.75,4),strap:new THREE.BoxGeometry(.08,.62,.05),
 ear:new THREE.CylinderGeometry(.09,.09,.08,8),mic:new THREE.BoxGeometry(.03,.03,.24),goggle:new THREE.BoxGeometry(.52,.12,.1),lens:new THREE.BoxGeometry(.42,.08,.02),
 chin:new THREE.BoxGeometry(.5,.04,.04),mask:new THREE.BoxGeometry(.34,.14,.1),
 glove:new THREE.SphereGeometry(.14,8,6),wrist:new THREE.BoxGeometry(.2,.07,.2),elbow:new THREE.SphereGeometry(.17,8,6),
 shin:new THREE.BoxGeometry(.26,.34,.07),toe:new THREE.BoxGeometry(.38,.1,.2),thigh:new THREE.BoxGeometry(.1,.2,.2)
};
function characterDetailGeometry(kind,skinKey,side){
 const key=kind+skinKey+':'+side,hit=detailGeometryCache.get(key);if(hit)return hit;
 const p=SKINS[skinKey],d=detailGeo,parts=[];const A=(geo,pos,color,rot=[0,0,0])=>parts.push({geo,pos,rot,color});
 if(kind==='torso'){
  A(d.neck,[0,1.9,0],p.armor);
  for(const sd of [-1,1]){
   A(d.pad,[sd*.56,1.82,0],p.armor,[0,0,sd*.22]);A(d.rib,[sd*.46,1.35,-.12],p.gear);
   A(d.canister,[sd*.38,1.3,.5],p.gear);A(d.strap,[sd*.22,1.5,-.49],0x202b36);
   A(d.ear,[sd*.34,2.28,0],p.gear,[0,0,Math.PI/2]);A(d.gren,[sd*.2,1.12,-.5],p.accent);
   A(d.pouch,[sd*.32,.9,-.28],p.gear);
  }
  A(d.pouch,[0,.9,-.3],p.gear);A(d.buckle,[0,.9,-.27],p.accent);
  A(d.antenna,[.25,1.95,.55],0x202b36);A(d.mic,[.34,2.2,-.12],0x202b36);
 }else if(kind==='arm'){
  A(d.glove,[side*.09,-.93,-.33],0x202b36);A(d.wrist,[side*.085,-.83,-.3],p.accent);A(d.elbow,[side*.08,-.47,-.12],p.accent);
 }else{
  A(d.shin,[0,-.52,-.15],p.armor);A(d.toe,[0,-.65,-.38],0x202b36);A(d.thigh,[side*.22,-.2,.02],p.gear);
 }
 const g=mergeCharacterParts(parts);detailGeometryCache.set(key,g);return g;
}
const lodMaterial=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.72,metalness:.04});
function makeCharacter(isBot=false,skinIndex=0){
 const p=SKINS[skinIndex%SKINS.length],g=new THREE.Group();
 const standard=(color,roughness=.72,metalness=.04)=>new THREE.MeshStandardMaterial({color,roughness,metalness});
 const skinKey=skinIndex%SKINS.length;let M=skinMaterialCache.get(skinKey);
 if(!M){M={suit:standard(p.suit),pants:standard(p.pants),armor:standard(p.armor),accent:standard(p.accent),gear:standard(p.gear),helmet:standard(p.helmet),skin:standard(p.skin),dark:standard(0x202b36),bootMat:standard(0x17212b),gunMatLocal:standard(0x293747,.4,.35),visor:standard(0x102b3b,.35,.25)};skinMaterialCache.set(skinKey,M)}
 const {suit,pants,armor,accent,gear,helmet,skin,dark,bootMat,gunMatLocal,visor}=M;
 const addMesh=(parent,geo,material,pos=[0,0,0],rot=[0,0,0])=>{
  const mesh=new THREE.Mesh(geo,material);mesh.position.set(...pos);mesh.rotation.set(...rot);mesh.castShadow=false;mesh.receiveShadow=true;parent.add(mesh);return mesh;
 };
 const addDetail=(parent,geo)=>{const m=new THREE.Mesh(geo,lodMaterial);m.castShadow=false;m.receiveShadow=true;parent.add(m);return m};
 const torso=new THREE.Group();torso.position.y=0;g.add(torso);
 addMesh(torso,characterGeo.body,suit,[0,1.3,0]);
 addMesh(torso,characterGeo.chest,armor,[0,1.43,-.405]);
 addMesh(torso,characterGeo.chestStripe,accent,[0,1.43,-.502]);
 addMesh(torso,characterGeo.belt,gear,[0,.89,-.005]);
 addMesh(torso,characterGeo.pack,gear,[0,1.35,.48]);
 addMesh(torso,characterGeo.packDetail,accent,[0,1.55,.666]);
 addMesh(torso,characterGeo.head,skin,[0,2.27,-.015]);
 addMesh(torso,characterGeo.helmet,helmet,[0,2.47,.005]);
 addMesh(torso,characterGeo.visor,visor,[0,2.28,-.315]);
 const style=skinIndex%6;
 if(style===0)addMesh(torso,characterGeo.ridge,accent,[0,2.69,-.015]);
 else if(style===1){addMesh(torso,characterGeo.helmetBrim,accent,[0,2.49,-.16]);addMesh(torso,characterGeo.ridge,helmet,[0,2.67,.02],[0,0,Math.PI/2]);}
 else if(style===2)addMesh(torso,characterGeo.helmetMohawk,accent,[0,2.73,.015]);
 else if(style===3){addMesh(torso,characterGeo.horn,accent,[-.25,2.62,.02],[0,0,.42]);addMesh(torso,characterGeo.horn,accent,[.25,2.62,.02],[0,0,-.42]);}
 else if(style===4)addMesh(torso,characterGeo.helmetBand,accent,[0,2.43,-.12]);
 else {addMesh(torso,characterGeo.helmetSide,accent,[-.37,2.34,0]);addMesh(torso,characterGeo.helmetSide,accent,[.37,2.34,0]);}
 addDetail(torso,characterDetailGeometry('torso',skinKey,0));
 const arms=[],legs=[];
 for(const side of [-1,1]){
  const arm=new THREE.Group();arm.position.set(side*.55,1.73,-.03);torso.add(arm);arms.push(arm);
  addMesh(arm,characterGeo.shoulder,accent,[0,0,0]);
  addMesh(arm,characterGeo.arm,suit,[side*.035,-.31,-.035],[0,0,side*-.12]);
  addMesh(arm,characterGeo.arm,armor,[side*.08,-.59,-.22],[.28,0,side*-.18]);
  addMesh(arm,characterGeo.arm,dark,[side*.08,-.78,-.29],[.2,0,side*-.15]);
  addDetail(arm,characterDetailGeometry('arm',skinKey,side));
  const leg=new THREE.Group();leg.position.set(side*.235,.82,.015);g.add(leg);legs.push(leg);
  addMesh(leg,characterGeo.leg,pants,[0,-.29,.015]);
  addMesh(leg,characterGeo.knee,accent,[0,-.33,-.176]);
  addMesh(leg,characterGeo.boot,bootMat,[0,-.68,-.12]);
  addDetail(leg,characterDetailGeometry('leg',skinKey,side));
 }
 // Textured rifle sits across the chest. Both articulated arms are posed around it for a two-handed hold.
 const weapon=createRifle(p.accent);weapon.position.set(.055,1.19,-.46);torso.add(weapon);
 const muzzleFlash=weapon.userData.muzzleFlash;
 const shadow=new THREE.Mesh(characterGeo.shadow,new THREE.MeshBasicMaterial({color:0x10231b,transparent:true,opacity:.22}));shadow.rotation.x=-Math.PI/2;shadow.position.y=.035;g.add(shadow);
 // Bots get a lightweight distant model. At range this replaces dozens of
 // articulated mesh draw calls with a compact silhouette while retaining the rifle.
 let lowLodGroup=null;
 if(isBot){
  lowLodGroup=new THREE.Group();lowLodGroup.visible=false;g.add(lowLodGroup);
  // Distant bots are ONE merged vertex-coloured mesh (shared per skin) instead of 7 separate draws.
  let lodGeo=lodGeometryCache.get(skinKey);
  if(!lodGeo){
   const lp=[
    {geo:characterGeo.body,pos:[0,1.3,0],rot:[0,0,0],color:p.suit},
    {geo:characterGeo.chest,pos:[0,1.43,-.35],rot:[0,0,0],color:p.armor},
    {geo:characterGeo.head,pos:[0,2.27,-.015],rot:[0,0,0],color:p.skin},
    {geo:characterGeo.helmet,pos:[0,2.47,.005],rot:[0,0,0],color:p.helmet},
    {geo:characterGeo.lodGun,pos:[.055,1.19,-.47],rot:[0,0,0],color:0x59636b}
   ];
   for(const side of [-1,1]){
    lp.push({geo:characterGeo.arm,pos:[side*.48,1.48,-.25],rot:[-.82,0,side*-.18],color:p.suit});
    lp.push({geo:characterGeo.leg,pos:[side*.235,.53,.015],rot:[0,0,0],color:p.pants});
   }
   lodGeo=mergeCharacterParts(lp);lodGeometryCache.set(skinKey,lodGeo);
  }
  const lodMesh=new THREE.Mesh(lodGeo,lodMaterial);lodMesh.castShadow=false;lodMesh.receiveShadow=true;lowLodGroup.add(lodMesh);
 }
 g.userData.skinName=p.name;g.userData.skinIndex=skinIndex;
 g.userData.lodParts=lowLodGroup?{torso,legs,group:lowLodGroup}:null;g.userData.lowLod=false;
 g.userData.rig={torso,arms,legs,weapon,magazine:weapon.userData.magazine,bolt:weapon.userData.bolt,muzzleFlash,shadow,phase:Math.random()*Math.PI*2,moveBlend:0,fireKick:0,reloadBlend:0,hitReact:0};
 scene.add(g);return g;
}
function setBotLOD(group,useLowDetail){
 if(!group.userData.lodParts||group.userData.lowLod===useLowDetail)return;
 group.userData.lowLod=useLowDetail;
 const parts=group.userData.lodParts;parts.torso.visible=!useLowDetail;
 for(const leg of parts.legs)leg.visible=!useLowDetail;
 parts.group.visible=useLowDetail;
}

// ---------- Underground bunkers + train ----------
// 5 identical station halls far below the island (20 people each). Everyone starts on a train that pulls into a hall; each hall has 5 teleport pads
// and every pad leads to its own station on the surface (25 stations). The bunker is a safe zone: no weapons, no damage, bots stay passive.
// Only the hall you are in is built (it is moved to your bunker), so the other four cost nothing.
const BUNKER=DZT.BUNKER,BY=BUNKER.floorY,STATIONS=DZT.STATIONS;
const PAD_COLORS=[0x4fe3ff,0x6dff7a,0xffb020,0xff5fd2,0xfff04f];
let myB=2; // index of my bunker (0-4)
const bunkerGroup=new THREE.Group();bunkerGroup.visible=false;scene.add(bunkerGroup);
const bunkerObs=[];
const trainGroup=new THREE.Group();bunkerGroup.add(trainGroup);
const bkMat={
 wall:new THREE.MeshStandardMaterial({color:0x5b6672,emissive:0x1d2630,roughness:.9}),
 floor:new THREE.MeshStandardMaterial({color:0x39414b,emissive:0x12171d,roughness:.95}),
 dark:new THREE.MeshStandardMaterial({color:0x1b1f25,emissive:0x07090b,roughness:1}),
 lamp:new THREE.MeshBasicMaterial({color:0xfff2c8}),
 stripe:new THREE.MeshBasicMaterial({color:0xffb020}),
 cyan:new THREE.MeshBasicMaterial({color:0x4fe3ff}),
 train:new THREE.MeshStandardMaterial({color:0xc9ced6,emissive:0x2a2f36,roughness:.5,metalness:.3}),
 trainRed:new THREE.MeshStandardMaterial({color:0xc0392b,emissive:0x3a0f0b,roughness:.6}),
 glass:new THREE.MeshBasicMaterial({color:0x9fd8ff,transparent:true,opacity:.28}),
 seat:new THREE.MeshStandardMaterial({color:0x2c4f7a,emissive:0x0b1626,roughness:.8})
};
function bkBox(w,h,d,x,y,z,mat,parent=bunkerGroup){const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);m.position.set(x,y,z);m.castShadow=false;m.receiveShadow=false;m.matrixAutoUpdate=false;m.updateMatrix();parent.add(m);return m}
function bkLabel(text,color){const c=document.createElement('canvas');c.width=256;c.height=64;const g=c.getContext('2d');g.fillStyle='rgba(8,12,18,.75)';g.fillRect(0,0,256,64);g.fillStyle=color;g.font='bold 30px system-ui,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(text,128,34);const t=new THREE.CanvasTexture(c);const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:t,depthWrite:false}));sp.scale.set(8,2,1);return sp}
const hexStr=n=>'#'+n.toString(16).padStart(6,'0');
(function buildBunker(){
 const HX=BUNKER.hallX,HZ=BUNKER.hallZ,HH=BUNKER.hallH,T0=BUNKER.tunnelStartX,TW=4.6,TH=8,PZ=BUNKER.padRowZ;
 bkBox(HX*2+4,1,HZ*2+4,0,BY-.5,0,bkMat.floor);bkBox(HX*2+4,1,HZ*2+4,0,BY+HH+.5,0,bkMat.wall);
 bkBox(HX*2+2,HH,1,0,BY+HH/2,HZ+.5,bkMat.wall);bkBox(HX*2+2,HH,1,0,BY+HH/2,-HZ-.5,bkMat.wall);bkBox(1,HH,HZ*2+2,HX+.5,BY+HH/2,0,bkMat.wall);
 bkBox(1,HH,HZ-TW,-HX-.5,BY+HH/2,(HZ+TW)/2,bkMat.wall);bkBox(1,HH,HZ-TW,-HX-.5,BY+HH/2,-(HZ+TW)/2,bkMat.wall);bkBox(1,HH-TH,TW*2,-HX-.5,BY+TH+(HH-TH)/2,0,bkMat.wall);
 bkBox(HX*2,.08,5.2,0,BY+.04,0,bkMat.dark);
 for(const sz of[-1,1])bkBox(HX*2,.1,.35,0,BY+.06,sz*3.3,bkMat.stripe);
 for(const sz of[-.8,.8])bkBox(HX*2,.12,.14,0,BY+.14,sz,bkMat.cyan);
 for(const px of[-75,-45,-15,15,45,75])for(const sz of[-1,1]){bkBox(1.8,HH,1.8,px,BY+HH/2,sz*30,bkMat.wall);bunkerObs.push({x:px,z:sz*30,r:1.4,u:1})}
 for(let x=-80;x<=80;x+=20)for(const z of[-40,-20,0,20,40])bkBox(3,.25,1,x,BY+HH-.12,z,bkMat.lamp);
 for(const sz of[-1,1])for(const bx of[-70,-40,-10,20]){bkBox(4,.5,1,bx,BY+.5,sz*18,bkMat.seat);bunkerObs.push({x:bx,z:sz*18,r:1.5,u:1})}
 bkBox(1.4,2.2,4.4,HX-3,BY+1.3,0,bkMat.trainRed);bkBox(.4,2,40,HX-.3,BY+9,0,bkMat.dark);bkBox(.2,1.2,28,HX-.6,BY+9,0,bkMat.cyan);
 // teleport pads: 5 in a row along the north platform, each a different colour, each labelled with the station it leads to
 for(let j=0;j<5;j++){
  const px=BUNKER.padXs[j],col=PAD_COLORS[j],mat=new THREE.MeshBasicMaterial({color:col});
  const pad=new THREE.Mesh(new THREE.CylinderGeometry(2.6,2.6,.15,24),mat);pad.position.set(px,BY+.1,PZ);bunkerGroup.add(pad);
  for(const[ax,az]of[[-2.9,-2.9],[2.9,-2.9],[-2.9,2.9],[2.9,2.9]]){bkBox(.5,HH-1,.5,px+ax,BY+(HH-1)/2,PZ+az,bkMat.dark);bunkerObs.push({x:px+ax,z:PZ+az,r:.45,u:1})}
  bkBox(7,.5,7,px,BY+HH-1,PZ,bkMat.dark);
  const beam=new THREE.Mesh(new THREE.CylinderGeometry(2.3,2.3,HH-1,20,1,true),new THREE.MeshBasicMaterial({color:col,transparent:true,opacity:.14,side:THREE.DoubleSide,depthWrite:false}));beam.position.set(px,BY+(HH-1)/2,PZ);bunkerGroup.add(beam);
  const lab=bkLabel('TELEPORT '+(j+1),hexStr(col));lab.position.set(px,BY+6.5,PZ);bunkerGroup.add(lab);
 }
 for(let x=BUNKER.trainStopX-46;x<=BUNKER.trainStopX;x+=3)bunkerObs.push({x,z:0,r:2.5,u:1}); // the parked train
 const tl=HX-T0,tc=(T0-HX)/2;
 bkBox(tl,1,TW*2+2,tc,BY-.5,0,bkMat.floor);bkBox(tl,1,TW*2+2,tc,BY+TH+.5,0,bkMat.wall);bkBox(tl,TH,1,tc,BY+TH/2,TW+.5,bkMat.wall);bkBox(tl,TH,1,tc,BY+TH/2,-TW-.5,bkMat.wall);
 bkBox(tl,.1,TW*2,tc,BY+.06,0,bkMat.dark);
 for(let x=T0+10;x<-HX;x+=14){bkBox(1,.5,5,x,BY+TH-.3,0,bkMat.lamp);bkBox(.5,.5,.5,x,BY+3,TW-.4,bkMat.stripe);bkBox(.5,.5,.5,x,BY+3,-TW+.4,bkMat.stripe)}
 for(let x=T0+5;x<-HX;x+=7)bkBox(.3,.1,TW*2-1,x,BY+.1,0,bkMat.dark);
 bkBox(1,TH,TW*2+2,T0-.5,BY+TH/2,0,bkMat.dark);
 for(let i=0;i<3;i++){
  const cx=-7-i*15,L=14,W=4.4,y0=BY+.7;
  bkBox(L,.4,W,cx,y0,0,bkMat.dark,trainGroup);bkBox(L,.3,W,cx,y0+4.2,0,bkMat.train,trainGroup);
  for(const sz of[-1,1]){bkBox(L,1.1,.2,cx,y0+.75,sz*W/2,bkMat.train,trainGroup);bkBox(L,.5,.2,cx,y0+3.85,sz*W/2,bkMat.train,trainGroup);bkBox(L,.3,.21,cx,y0+1.3,sz*W/2,bkMat.trainRed,trainGroup);
   for(let k=-3;k<=3;k++)bkBox(.35,1.7,.22,cx+k*2,y0+2.35,sz*W/2,bkMat.train,trainGroup);
   bkBox(L,1.7,.05,cx,y0+2.35,sz*W/2,bkMat.glass,trainGroup)}
  bkBox(.3,3.8,W,cx-L/2,y0+2.2,0,bkMat.train,trainGroup);bkBox(.3,3.8,W,cx+L/2,y0+2.2,0,bkMat.train,trainGroup);
  for(const sz of[-1,1])for(let k=-2;k<=2;k++)bkBox(1.6,.45,.9,cx+k*2.6,y0+.65,sz*1.6,bkMat.seat,trainGroup);
  bkBox(L-1,.12,.7,cx,y0+4,0,bkMat.lamp,trainGroup);
 }
 bkBox(.6,2.2,3.2,.2,BY+2.2,0,bkMat.trainRed,trainGroup);
 trainGroup.position.set(BUNKER.trainStopX,0,0);
 // the 25 surface stations: a glowing pad + light beam in the colour of the pad that leads there
 const padGeo=new THREE.CylinderGeometry(2.8,2.8,.2,20),ringGeo=new THREE.CylinderGeometry(3.4,3.4,.12,20),beamGeo=new THREE.CylinderGeometry(2.4,2.4,26,14,1,true);
 const padMats=PAD_COLORS.map(c=>new THREE.MeshBasicMaterial({color:c})),beamMats=PAD_COLORS.map(c=>new THREE.MeshBasicMaterial({color:c,transparent:true,opacity:.16,side:THREE.DoubleSide,depthWrite:false}));
 STATIONS.forEach((st,i)=>{const j=Math.floor(i/5),sx=st[0],sz=st[1],sy=terrainH(sx,sz);
  const sp=new THREE.Mesh(padGeo,padMats[j]);sp.position.set(sx,sy+.12,sz);sp.matrixAutoUpdate=false;sp.updateMatrix();scene.add(sp);
  const rg=new THREE.Mesh(ringGeo,bkMat.dark);rg.position.set(sx,sy+.05,sz);rg.matrixAutoUpdate=false;rg.updateMatrix();scene.add(rg);
  const bm=new THREE.Mesh(beamGeo,beamMats[j]);bm.position.set(sx,sy+13,sz);bm.matrixAutoUpdate=false;bm.updateMatrix();scene.add(bm)});
})();
function setMyBunker(k){myB=k;bunkerGroup.position.set(0,0,BUNKER.centers[k])}
function bunkerOfZ(z){let b=0,bd=1e9;for(let k=0;k<5;k++){const d=Math.abs(z-BUNKER.centers[k]);if(d<bd){bd=d;b=k}}return b}
function bunkerCollide(pos,radius){
 const cz=BUNKER.centers[myB],lp={x:pos.x,z:pos.z-cz};
 for(const o of bunkerObs){const dx=lp.x-o.x,dz=lp.z-o.z,d2=dx*dx+dz*dz,min=radius+o.r;if(d2<min*min&&d2>.001){const d=Math.sqrt(d2);lp.x=o.x+dx/d*min;lp.z=o.z+dz/d*min}}
 const lx=BUNKER.hallX-1.5,lz=BUNKER.hallZ-1.5;pos.x=Math.max(-lx,Math.min(lx,lp.x));pos.z=cz+Math.max(-lz,Math.min(lz,lp.z));
}
// ---------- Surface railway: track, stations and the train ----------
const railTrain=new THREE.Group();scene.add(railTrain);
const RT={s:0,v:0,state:'dwell',dwell:14,at:0,next:1,cars:[],o:{}}; // s = position of the middle car along the loop
const RT_CAR_OFF=[15.5,0,-15.5],RT_VMAX=20,RT_ACC=5,RT_DWELL=14;
(function buildRail(){
 if(!RAIL)return;
 const N=RAIL.N,P=RAIL.P,Y=RAIL.Y,nrm=i=>{const a=P[(i+N-1)%N],b=P[(i+1)%N],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz)||1;return[-dz/l,dx/l]};
 const ribbon=(off,hw,dy)=>{const v=[];for(let i=0;i<N;i++){const k=(i+1)%N,a=nrm(i),b=nrm(k),A=P[i],B=P[k];
   const l0=[A[0]+a[0]*(off+hw),Y[i]+dy,A[1]+a[1]*(off+hw)],r0=[A[0]+a[0]*(off-hw),Y[i]+dy,A[1]+a[1]*(off-hw)],l1=[B[0]+b[0]*(off+hw),Y[k]+dy,B[1]+b[1]*(off+hw)],r1=[B[0]+b[0]*(off-hw),Y[k]+dy,B[1]+b[1]*(off-hw)];
   v.push(...l0,...r0,...l1,...r0,...r1,...l1)}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(v),3));g.computeVertexNormals();return g};
 const mk=(g,mat)=>{const m=new THREE.Mesh(g,mat);m.frustumCulled=false;scene.add(m);return m};
 mk(ribbon(0,2.8,-.08),new THREE.MeshStandardMaterial({color:0x6d6a64,roughness:1,side:THREE.DoubleSide}));
 const railMat=new THREE.MeshStandardMaterial({color:0xc4c8d0,roughness:.35,metalness:.6,emissive:0x20242a,side:THREE.DoubleSide});
 mk(ribbon(.95,.13,.16),railMat);mk(ribbon(-.95,.13,.16),railMat);
 // sleepers
 {const cnt=Math.floor(RAIL.len/2.4),im=new THREE.InstancedMesh(new THREE.BoxGeometry(3.2,.14,.45),new THREE.MeshStandardMaterial({color:0x4a3a2c,roughness:1}),cnt),o={};
  for(let i=0;i<cnt;i++){RAIL.at(i*2.4,o);dummy.position.set(o.x,o.y+.06,o.z);dummy.rotation.set(0,Math.atan2(-o.tx,-o.tz),0);dummy.scale.set(1,1,1);dummy.updateMatrix();im.setMatrixAt(i,dummy.matrix)}
  im.frustumCulled=false;scene.add(im)}
 // pillars where the line rides above the ground (bridges and embankments)
 {const ms=[];for(let i=0;i<N;i+=4){const g=terrainH(P[i][0],P[i][1]),top=Y[i]-.15,bot=Math.min(g,WATER_Y)-.5;if(top-g>1.2){const h=top-bot;dummy.position.set(P[i][0],bot+h/2,P[i][1]);dummy.rotation.set(0,0,0);dummy.scale.set(1,h,1);dummy.updateMatrix();ms.push(dummy.matrix.clone())}}
  if(ms.length){const im=new THREE.InstancedMesh(new THREE.CylinderGeometry(.7,.9,1,8),new THREE.MeshStandardMaterial({color:0x7d8388,roughness:.9}),ms.length);ms.forEach((m,i)=>im.setMatrixAt(i,m));im.frustumCulled=false;scene.add(im)}}
 // stations: a platform on the left of the track, a canopy, a name sign and two orange beacons you can spot from far away
 const o={},platMat=new THREE.MeshStandardMaterial({color:0xb9b2a2,roughness:.9}),roofMat=new THREE.MeshStandardMaterial({color:0x2e9d6a,roughness:.6}),postMat=new THREE.MeshStandardMaterial({color:0x40464d,roughness:.8}),beaconMat=new THREE.MeshBasicMaterial({color:0xffa72e});
 for(const st of RAIL.stations){RAIL.at(st.s,o);const g=new THREE.Group();g.position.set(st.x,st.y,st.z);g.rotation.y=Math.atan2(-o.tz,o.tx);
  bkBox(40,.7,5,0,-.1,5.4,platMat,g);bkBox(40,.15,.5,0,.28,3.05,bkMat.stripe,g);
  for(const px of[-15,-5,5,15])for(const pz of[3.8,7]){bkBox(.3,3.8,.3,px,1.9,pz,postMat,g)}
  bkBox(34,.3,6.4,0,3.9,5.4,roofMat,g);
  const lab=bkLabel(st.name.toUpperCase(),'#ffd37a');lab.scale.set(14,3.5,1);lab.position.set(0,7.2,5.4);g.add(lab);
  for(const bx of[-19,19]){bkBox(.5,14,.5,bx,7,8.4,beaconMat,g)}
  scene.add(g);st.group=g}
 // train: 3 cars
 const white=new THREE.MeshStandardMaterial({color:0xe8ecef,roughness:.5,metalness:.2}),green=new THREE.MeshStandardMaterial({color:0x2e9d6a,roughness:.55}),roofC=new THREE.MeshStandardMaterial({color:0x8e979f,roughness:.7});
 for(let c=0;c<3;c++){const car=new THREE.Group(),L=14,W=4.4,y0=.7;car.rotation.order='YZX';
  bkBox(L,.4,W,0,y0,0,bkMat.dark,car);bkBox(L,.3,W,0,y0+4.2,0,roofC,car);
  for(const sz of[-1,1]){bkBox(L,1.1,.2,0,y0+.75,sz*W/2,white,car);bkBox(L,.5,.2,0,y0+3.85,sz*W/2,white,car);bkBox(L,.3,.21,0,y0+1.3,sz*W/2,green,car);
   for(let k=-3;k<=3;k++)bkBox(.35,1.7,.22,k*2,y0+2.35,sz*W/2,white,car);
   bkBox(L,1.7,.05,0,y0+2.35,sz*W/2,bkMat.glass,car)}
  bkBox(.3,3.8,W,-L/2,y0+2.2,0,white,car);bkBox(.3,3.8,W,L/2,y0+2.2,0,white,car);
  for(const sz of[-1,1])for(let k=-2;k<=2;k++)bkBox(1.6,.45,.9,k*2.6,y0+.65,sz*1.6,bkMat.seat,car);
  bkBox(L-1,.12,.7,0,y0+4,0,bkMat.lamp,car);
  for(const bx of[-4.5,4.5])bkBox(3,.6,3.4,bx,.3,0,postMat,car); // bogies
  if(c===0){bkBox(.2,.5,1,L/2+.1,y0+1.6,1.4,bkMat.lamp,car);bkBox(.2,.5,1,L/2+.1,y0+1.6,-1.4,bkMat.lamp,car)}
  car.visible=true;railTrain.add(car);RT.cars.push(car)}
 RT.s=RAIL.stations[0].s;RT.at=0;RT.next=1%RAIL.stations.length;
})();
const player={group:makeCharacter(false),pos:new THREE.Vector3(0,0,0),health:100,shield:50,ammo:30,maxAmmo:30,reload:0,cooldown:0,invuln:0,kills:0,moveAmount:0,aiming:false,fireAnim:0,hitReact:0};
// Only the local player casts a moving character shadow; the 48 bots receive
// scene shadows but do not each add another shadow-caster draw pass.
function setupPlayerShadows(){
 const rig=player.group.userData.rig;
 player.group.traverse(o=>{
  if(!o.isMesh||o===rig.shadow)return;
  let ancestor=o,isWeaponPart=false;
  while(ancestor&&ancestor!==player.group){if(ancestor===rig.weapon){isWeaponPart=true;break;}ancestor=ancestor.parent;}
  if(!isWeaponPart)o.castShadow=true;
 });
 rig.shadow.castShadow=false;rig.shadow.receiveShadow=false;
}
setupPlayerShadows();
// Swap the local player's look (used by the skin shop). Materials are shared per skin, so this is cheap.
function setPlayerSkin(index){
 const old=player.group,g=makeCharacter(false,index);
 g.position.copy(old.position);g.rotation.copy(old.rotation);
 scene.remove(old);player.group=g;setupPlayerShadows();
}
const BOT_COUNT=100; // 100 AI rivals plus the human player: 101 combatants (the island is big enough for it). Change this number to taste.
const bots=[];const pickups=[];
const bulletGeo=new THREE.SphereGeometry(.14,6,6),MAX_ACTIVE_BULLETS=384;
// Fixed-capacity projectile pool: active bullets occupy [0, activeBulletCount).
// Expired bullets are swapped with the final active slot and immediately reused.
const bullets=Array.from({length:MAX_ACTIVE_BULLETS},()=>({position:new THREE.Vector3(),vel:new THREE.Vector3(),owner:'bot',shooter:null,damage:0,life:0,sid:0,bi:0}));
let activeBulletCount=0;
const bulletBatch=new THREE.InstancedMesh(bulletGeo,new THREE.MeshBasicMaterial({color:0xffffff,toneMapped:false}),MAX_ACTIVE_BULLETS);
bulletBatch.count=0;bulletBatch.frustumCulled=false;bulletBatch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
bulletBatch.instanceColor=new THREE.InstancedBufferAttribute(new Float32Array(MAX_ACTIVE_BULLETS*3),3);bulletBatch.instanceColor.setUsage(THREE.DynamicDrawUsage);scene.add(bulletBatch);
const bulletDummy=new THREE.Object3D(),bulletPlayerColor=new THREE.Color(0xffef78),bulletBotColor=new THREE.Color(0xff7777);
const pickupGeo=new THREE.BoxGeometry(.85,.85,.85),pickupBandGeo=new THREE.BoxGeometry(.92,.16,.92);
const pickupMats={health:new THREE.MeshStandardMaterial({color:0x35e884,emissive:0x0d6b35,emissiveIntensity:.35,roughness:.45}),shield:new THREE.MeshStandardMaterial({color:0x45c9ff,emissive:0x064e78,emissiveIntensity:.4,roughness:.4}),ammo:new THREE.MeshStandardMaterial({color:0xffd451,emissive:0x795000,emissiveIntensity:.3,roughness:.45}),band:new THREE.MeshBasicMaterial({color:0xeafaff})};
function makePickup(type,x,z){const group=new THREE.Group(),h=terrainH(x,z);group.position.set(x,.75+h,z);const box=new THREE.Mesh(pickupGeo,pickupMats[type]);group.add(box);const band=new THREE.Mesh(pickupBandGeo,pickupMats.band);band.position.y=.03;group.add(band);scene.add(group);pickups.push({group,type,x,z,h,taken:false});}
castleKeepOut=false;
for(let i=0;i<PICKUP_COUNT;i++){let x,z;do{if(CASTLE&&i<36){const R=i<14?19:CASTLE.half-9;x=CASTLE.x+rand(-R,R);z=CASTLE.z+rand(-R,R)}else{x=rand(-PLAYABLE_EDGE*.83,PLAYABLE_EDGE*.83);z=rand(-PLAYABLE_EDGE*.83,PLAYABLE_EDGE*.83)}}while(!pointClear(x,z,9)||Math.hypot(x,z)>PLAYABLE_EDGE-12);makePickup(['health','shield','ammo'][Math.floor(Math.random()*3)],x,z)}
Math.random=realRandom; // world generation done: back to real randomness for bots and combat
function chunkIsNear(cx,cz,playerChunkX,playerChunkZ){return Math.abs(cx-playerChunkX)<=chunkDistance&&Math.abs(cz-playerChunkZ)<=chunkDistance}
let chunkCullTimer=0;
// Reusable camera-frustum helpers: avoid allocating vectors/spheres every cull pass.
const worldCullFrustum=new THREE.Frustum();
const cullProjectionView=new THREE.Matrix4();
const cullCenter=new THREE.Vector3();
const cullSphere=new THREE.Sphere(new THREE.Vector3(),38);
const botCullSphere=new THREE.Sphere(new THREE.Vector3(),2.35);
function chunkInView(root,playerChunkX,playerChunkZ,viewRadiusSq){
 const cx=root.userData.chunkX,cz=root.userData.chunkZ;
 if(!chunkIsNear(cx,cz,playerChunkX,playerChunkZ))return false;
 cullCenter.set(-MAP_HALF_SIZE+(cx+.5)*WORLD_CHUNK_SIZE,7,-MAP_HALF_SIZE+(cz+.5)*WORLD_CHUNK_SIZE);
 const dx=cullCenter.x-player.pos.x,dz=cullCenter.z-player.pos.z;
 // Include the chunk's bounding radius so large trees/buildings at its edge do not pop out.
 if(dx*dx+dz*dz>viewRadiusSq+38*38)return false;
 cullSphere.center.copy(cullCenter);
 return worldCullFrustum.intersectsSphere(cullSphere);
}
function updateChunkVisibility(force=false){
 const px=chunkCoord(player.pos.x),pz=chunkCoord(player.pos.z);
 // Fade and cull at the selected chunk distance, but keep a little overlap to avoid pop-in.
 const viewRadius=(chunkDistance+1.15)*WORLD_CHUNK_SIZE,viewRadiusSq=viewRadius*viewRadius;
 camera.far=Math.max(100,Math.min(240*MAP_SCALE,viewRadius*1.55));camera.updateProjectionMatrix();
 // The camera has already been updated for this frame; build its world-space frustum once.
 camera.updateMatrixWorld(true);
 cullProjectionView.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
 worldCullFrustum.setFromProjectionMatrix(cullProjectionView);
 const tileLim=(viewRadius+95)*(viewRadius+95);for(const t of terrainTiles){const dx=t.userData.cx-player.pos.x,dz=t.userData.cz-player.pos.z;t.visible=dx*dx+dz*dz<=tileLim}
 // Chunk streaming: chunks outside the load range are taken out of the scene entirely (the renderer never even walks through them);
 // they are put back as you approach. Chunks inside the range are drawn only when they are in view.
 const streamChunk=root=>{const keep=Math.abs(root.userData.chunkX-px)<=chunkDistance+1&&Math.abs(root.userData.chunkZ-pz)<=chunkDistance+1;if(keep){if(!root.parent)root.userData.holder.add(root);root.visible=chunkInView(root,px,pz,viewRadiusSq)}else if(root.parent)root.parent.remove(root)};
 for(const root of sceneryChunks.values())streamChunk(root);
 for(const root of detailChunks.values())streamChunk(root);
 // Bots outside the view distance OR camera frustum are not submitted for rendering.
 // Their lightweight combat/zone simulation continues in updateBots/updateZone.
 for(const b of bots){
  if(!b.group)continue;
  if(b.holdT>0){b.group.visible=false;continue}
  const dx=b.pos.x-player.pos.x,dz=b.pos.z-player.pos.z;
  if(dx*dx+dz*dz>viewRadiusSq){b.group.visible=false;b.group.matrixWorldAutoUpdate=false;continue;} // far bots: skip their per-frame matrix updates too
  b.group.matrixWorldAutoUpdate=true;
  botCullSphere.center.set(b.pos.x,b.pos.y+1.2,b.pos.z);
  b.group.visible=worldCullFrustum.intersectsSphere(botCullSphere);
 }
 for(const p of pickups){
  if(!p.group)continue;
  const dx=p.x-player.pos.x,dz=p.z-player.pos.z;
  p.group.visible=!p.taken&&dx*dx+dz*dz<=viewRadiusSq;
 }
 scene.fog.near=Math.max(18,viewRadius*.48);
 scene.fog.far=Math.max(scene.fog.near+24,Math.min(195*MAP_SCALE,viewRadius*1.3));
 worldEdge.visible=chunkDistance>=6;
 chunkCullTimer=0;
}

// The blue ring is the safe-zone boundary; its radius contracts over the match.
const zone={x:0,z:0,radius:ZONE_START_RADIUS,startRadius:ZONE_START_RADIUS,minRadius:ZONE_END_RADIUS,elapsed:0,duration:720,nextDamage:0};
const zoneRing=new THREE.Mesh(new THREE.RingGeometry(.996,1.004,96),new THREE.MeshBasicMaterial({color:0x70e8ff,side:THREE.DoubleSide,transparent:true,opacity:.95}));zoneRing.rotation.x=-Math.PI/2;zoneRing.position.y=.12;zoneRing.scale.set(zone.radius,zone.radius,1);scene.add(zoneRing);
const zoneGlow=new THREE.Mesh(new THREE.RingGeometry(.987,1.013,96),new THREE.MeshBasicMaterial({color:0x3cbdff,side:THREE.DoubleSide,transparent:true,opacity:.12}));zoneGlow.rotation.x=-Math.PI/2;zoneGlow.position.y=.1;zoneGlow.scale.set(zone.radius,zone.radius,1);scene.add(zoneGlow);
const zoneWall=new THREE.Mesh(new THREE.CylinderGeometry(1,1,70,96,1,true),new THREE.MeshBasicMaterial({color:0x3cbdff,side:THREE.DoubleSide,transparent:true,opacity:.1,depthWrite:false,fog:false}));zoneWall.position.y=22;zoneWall.scale.set(zone.radius,1,zone.radius);scene.add(zoneWall);
let lastZoneRenderRadius=zone.radius;
function setZoneRadius(r){zone.radius=r;if(Math.abs(r-lastZoneRenderRadius)<.08)return;lastZoneRenderRadius=r;zoneRing.scale.set(r,r,1);zoneGlow.scale.set(r,r,1);zoneWall.scale.set(r,1,r)}

let started=false,gameOver=false,paused=false,mouseLocked=false,everMouseLocked=false,camYaw=0,camPitch=.12,fireHeld=false,toastLeft=0,damageFlash=0,mobileMode=false;const keys={};
const touchMove={x:0,y:0};let lookPointer=null,lastLookX=0,lastLookY=0;
const overlay=document.querySelector('#overlay'),startBtn=document.querySelector('#startBtn'),rankedBtn=document.querySelector('#rankedBtn'),subtitle=document.querySelector('#subtitle');
const pcModeBtn=document.querySelector('#pcMode'),mobileModeBtn=document.querySelector('#mobileMode'),controlGuide=document.querySelector('#controlGuide');
const settingsPanel=document.querySelector('#settingsPanel'),oldGraphicsToggle=document.querySelector('#oldGraphicsToggle'),oldGraphicsState=document.querySelector('#oldGraphicsState'),graphicsDescription=document.querySelector('#graphicsDescription');
const performanceToggle=document.querySelector('#performanceToggle'),performanceState=document.querySelector('#performanceState'),performanceDescription=document.querySelector('#performanceDescription');
const mobileFullscreenRow=document.querySelector('#mobileFullscreenRow'),mobileFullscreenButton=document.querySelector('#mobileFullscreenButton'),mobileFullscreenStatus=document.querySelector('#mobileFullscreenStatus');
const chunkSlider=document.querySelector('#chunkDistanceSlider'),chunkValue=document.querySelector('#chunkDistanceValue'),chunkDescription=document.querySelector('#chunkDescription');
let settingsOpen=false,settingsReturnWasStarted=false,settingsReturnWasPaused=false,oldGraphics=false;
try{oldGraphics=localStorage.getItem('dropzoneOldGraphics')==='true';const savedChunks=Number(localStorage.getItem('dropzoneChunkDistance'));if(Number.isFinite(savedChunks)&&savedChunks>=1&&savedChunks<=8)chunkDistance=Math.round(savedChunks)}catch(e){}
function applyGraphicsMode(){worldDetails.visible=!oldGraphics;for(const t of terrainTiles)t.material=oldGraphics?oldTerrainMat:detailedGroundMat;oldGraphicsToggle.classList.toggle('is-on',oldGraphics);oldGraphicsToggle.setAttribute('aria-pressed',String(oldGraphics));oldGraphicsState.textContent=oldGraphics?'ON':'OFF';graphicsDescription.textContent=oldGraphics?'Old graphics are active: simpler ground and no extra foliage or structure trim for a lighter look.':'Enhanced graphics are active: textured ground, extra foliage, shrubs, crates, barrels and detailed structures.';try{localStorage.setItem('dropzoneOldGraphics',String(oldGraphics))}catch(e){}}
function updateMobileFullscreenControl(){
 mobileFullscreenRow.style.display=mobileMode?'flex':'none';
 mobileAimRow.style.display=mobileMode?'flex':'none';
 const isFullscreen=!!(document.fullscreenElement||document.webkitFullscreenElement);
 mobileFullscreenButton.textContent=isFullscreen?'EXIT':'ENTER';
 mobileFullscreenButton.setAttribute('aria-label',isFullscreen?'Exit mobile fullscreen':'Enter mobile fullscreen');
 if(!mobileMode)return;
 const supported=!!(document.documentElement.requestFullscreen||document.documentElement.webkitRequestFullscreen);
 mobileFullscreenStatus.textContent=supported?(isFullscreen?'Fullscreen is active. Tap EXIT to leave fullscreen.':'Expand the game to fill your phone screen.'):'This browser does not offer page fullscreen. Try adding the game to your Home Screen.';
}
function toggleMobileFullscreen(){
 if(!mobileMode)return;
 const isFullscreen=!!(document.fullscreenElement||document.webkitFullscreenElement);
 try{
  if(isFullscreen){
   const exit=document.exitFullscreen||document.webkitExitFullscreen;
   if(!exit){showToast('USE YOUR BROWSER TO EXIT FULLSCREEN');return;}
   const result=exit.call(document);
   if(result&&typeof result.catch==='function')result.catch(()=>showToast('COULD NOT EXIT FULLSCREEN'));
   return;
  }
  const root=document.documentElement;
  const enter=root.requestFullscreen||root.webkitRequestFullscreen;
  if(!enter){mobileFullscreenStatus.textContent='Fullscreen is not supported by this browser. Try adding the game to your Home Screen.';showToast('FULLSCREEN NOT SUPPORTED BY THIS BROWSER');return;}
  const result=enter.call(root,{navigationUI:'hide'});
  if(result&&typeof result.then==='function'){
   result.then(()=>{updateMobileFullscreenControl();showToast('FULLSCREEN ENABLED');}).catch(()=>{updateMobileFullscreenControl();showToast('FULLSCREEN WAS BLOCKED BY THE BROWSER');});
  }else{updateMobileFullscreenControl();}
 }catch(error){updateMobileFullscreenControl();showToast('FULLSCREEN IS NOT AVAILABLE HERE');}
}
function openSettings(){settingsReturnWasStarted=started;settingsReturnWasPaused=paused;settingsOpen=true;if(started&&!gameOver){if(!MP.active){paused=true;document.querySelector('#mobileControls').style.display='none'}fireHeld=false;if(document.pointerLockElement)document.exitPointerLock?.()}updateMobileFullscreenControl();settingsPanel.style.display='grid';}
function closeSettings(){settingsPanel.style.display='none';settingsOpen=false;if(settingsReturnWasStarted&&!gameOver){paused=settingsReturnWasPaused;if(!paused){document.querySelector('#mobileControls').style.display=mobileMode?'block':'none';if(!mobileMode)requestMouseLook()}else{overlay.style.display='grid'}}}
const toastEl=document.querySelector('#toast');const minimap=document.querySelector('#minimap'),mctx=minimap.getContext('2d');
const hud={hp:document.querySelector('#hpNum'),shield:document.querySelector('#shieldNum'),hpBar:document.querySelector('#hpBar'),shieldBar:document.querySelector('#shieldBar'),ammo:document.querySelector('#ammo'),kills:document.querySelector('#kills'),remaining:document.querySelector('#remaining'),zone:document.querySelector('#zoneText'),damage:document.querySelector('#damageflash')};
let uiAccumulator=0;
function showToast(text){toastEl.textContent=text;toastLeft=1.7}
applyGraphicsMode();
applyPerformanceMode();
document.querySelector('#menuSettings').addEventListener('click',openSettings);document.querySelector('#hudSettings').addEventListener('click',openSettings);document.querySelector('#closeSettings').addEventListener('click',closeSettings);document.querySelector('#doneSettings').addEventListener('click',closeSettings);
oldGraphicsToggle.addEventListener('click',()=>{oldGraphics=!oldGraphics;applyGraphicsMode()});
function applyChunkDistance(save=true){
 chunkDistance=THREE.MathUtils.clamp(Math.round(Number(chunkSlider.value)||3),1,8);chunkSlider.value=String(chunkDistance);chunkValue.textContent=String(chunkDistance);
 const labels={1:'Very short view · best for slower phones and PCs',2:'Short view · prioritizes smoother performance',3:'Balanced view · recommended for most devices',4:'Medium-long view · more of the island stays visible',5:'Long view · more scenery and fighters rendered',6:'Very long view · higher graphics workload',7:'Extended view · for stronger devices',8:'Maximum view · renders the widest area'};
 chunkDescription.textContent=labels[chunkDistance];updateChunkVisibility(true);
 if(save){try{localStorage.setItem('dropzoneChunkDistance',String(chunkDistance))}catch(e){}}
}
chunkSlider.addEventListener('input',()=>applyChunkDistance(true));
function applyPerformanceMode(){MAX_RENDER_PIXELS=performanceMode?(coarsePointer?1650000:2650000):(coarsePointer?2100000:3500000);adaptiveQualityScale=1;lowFpsSamples=0;highFpsSamples=0;applyRenderResolution(true);if(!performanceMode&&emergencyShadowsOff){emergencyShadowsOff=false;renderer.shadowMap.enabled=true;sun.castShadow=true}emergencyLow=0;const shadowExtent=(coarsePointer||performanceMode)?56:88;const sc=sun.shadow.camera;sc.left=-shadowExtent;sc.right=shadowExtent;sc.top=shadowExtent;sc.bottom=-shadowExtent;sc.updateProjectionMatrix();sun.shadow.needsUpdate=true;renderer.shadowMap.needsUpdate=true;const wantShadowType=performanceMode?THREE.PCFShadowMap:THREE.PCFSoftShadowMap;if(renderer.shadowMap.type!==wantShadowType){renderer.shadowMap.type=wantShadowType;scene.traverse(o=>{const m=o.material;if(m){if(Array.isArray(m))m.forEach(x=>x.needsUpdate=true);else m.needsUpdate=true}})}const shadowSize=(coarsePointer||performanceMode)?512:1024;if(sun.shadow.mapSize.x!==shadowSize){sun.shadow.mapSize.set(shadowSize,shadowSize);if(sun.shadow.map){sun.shadow.map.dispose();sun.shadow.map=null;}sun.shadow.needsUpdate=true;}performanceToggle.classList.toggle('is-on',performanceMode);performanceToggle.setAttribute('aria-pressed',String(performanceMode));performanceState.textContent=performanceMode?'ON':'OFF';performanceDescription.textContent=performanceMode?'Performance Boost is ON: lower render pixel budget and earlier distant-bot detail reduction for smoother play.':'Performance Boost is OFF: higher render resolution and more nearby bot detail.';try{localStorage.setItem('dropzonePerformanceMode',String(performanceMode))}catch(e){}}
performanceToggle.addEventListener('click',()=>{performanceMode=!performanceMode;applyPerformanceMode()});
mobileFullscreenButton.addEventListener('click',toggleMobileFullscreen);
document.addEventListener('fullscreenchange',updateMobileFullscreenControl);
document.addEventListener('webkitfullscreenchange',updateMobileFullscreenControl);
function requestMouseLook(){
 if(!started||gameOver||paused||mouseLocked)return;
 try{
  const result=canvas.requestPointerLock?.();
  if(result&&typeof result.catch==='function')result.catch(()=>showToast('CLICK THE ARENA TO ENABLE MOUSE LOOK'));
 }catch(err){showToast('CLICK THE ARENA TO ENABLE MOUSE LOOK')}
}
function chooseMode(isMobile){mobileMode=isMobile;pcModeBtn.classList.toggle('selected',!isMobile);mobileModeBtn.classList.toggle('selected',isMobile);startBtn.style.display='inline-block';rankedBtn.style.display='block';mpBtn.style.display='block';rankedMpBtn.style.display='block';mpName.style.display='block';document.getElementById('mpRoom').style.display='block';document.querySelector('#modePicker').style.display='none';controlGuide.innerHTML=isMobile?'<div><b>LEFT STICK</b> — Move</div><div><b>DRAG RIGHT SIDE</b> — Look / aim</div><div><b>FIRE</b> — Shoot</div><div><b>RUN</b> — Sprint</div><div><b>RELOAD</b> — Reload</div>':'<div><b>W A S D</b> — Move</div><div><b>MOUSE</b> — Look around / aim</div><div><b>LEFT CLICK</b> — Fire</div><div><b>SHIFT</b> — Sprint</div><div><b>R</b> — Reload</div>';document.querySelector('#modeFoot').textContent=isMobile?'Touch controls enabled · Rotate your device for the best view':'Keyboard and mouse controls enabled';updateMobileFullscreenControl();}
pcModeBtn.addEventListener('click',()=>chooseMode(false));mobileModeBtn.addEventListener('click',()=>chooseMode(true));
// ---------- RANKED (solo vs much smarter bots): rank points saved in this browser ----------
let ranked=false;
const RANK_TIERS=[['BRONZE',0,'#cd8a54'],['SILVER',100,'#cfd8e0'],['GOLD',250,'#ffd24a'],['PLATINUM',450,'#5eead4'],['DIAMOND',700,'#7fb4ff'],['CHAMPION',1000,'#ff6b9a']];
let rankRP=0;try{rankRP=Math.max(0,parseInt(localStorage.getItem('dropzoneRP')||'0',10)||0)}catch(e){}
function rankTier(rp){let t=RANK_TIERS[0];for(const x of RANK_TIERS)if(rp>=x[1])t=x;return t}
function rankedLabel(){const t=rankTier(rankRP);return 'RANKED VS BOTS · '+t[0]+' · '+rankRP+' RP'}
function rankedRefresh(){rankedBtn.textContent=rankedLabel()}
const RANK_POINTS_PER_MATCH=50; // every ranked match gives a flat 50 ranked points (win or lose)
function rankedAward(won){
 let place=1;if(!won){if(player.place)place=player.place;else for(const b of bots)if(b.alive)place++}
 const d=RANK_POINTS_PER_MATCH,before=rankTier(rankRP)[0];
 rankRP+=d;try{localStorage.setItem('dropzoneRP',String(rankRP))}catch(e){}
 const t=rankTier(rankRP),moved=t[0]!==before?'<br><b style="color:'+t[2]+'">PROMOTED TO '+t[0]+'!</b>':'';
 return '<br><b>Ranked: place #'+place+' · +'+d+' RP</b> · '+t[0]+' '+rankRP+' RP'+moved}
function rankMpText(r){const t=rankTier(r.rp);return '<br><b>Ranked online: place #'+r.place+' of '+r.total+' · '+(r.d>=0?'+':'')+r.d+' RP</b> · '+t[0]+' '+r.rp+' RP'}
function rankedMpRefresh(){const rp=SOC.rp|0,t=rankTier(rp);rankedMpBtn.textContent=SOC.user?'RANKED ONLINE · '+t[0]+' · '+rp+' RP':'RANKED ONLINE'}
function startRanked(){ranked=true;startMatch()}
rankedBtn.addEventListener('click',startRanked);rankedRefresh();
let matchBegun=false; // the train intro only runs for a fresh match, not when you resume from the pause menu
function startMatch(){if(gameOver){location.reload();return;}started=true;rankedBtn.style.display='none';gameOver=false;paused=false;overlay.style.display='none';mpBtn.style.display='none';rankedMpBtn.style.display='none';mpName.style.display='none';document.getElementById('mpRoom').style.display='none';shopBtn.style.display='none';warBtn.style.display='none';document.body.classList.toggle('mobile-playing',mobileMode);document.querySelector('#mobileControls').style.display=mobileMode?'block':'none';if(mobileMode){showToast('GOOD LUCK — SURVIVE THE DROP');}else{showToast('MOVE YOUR MOUSE TO LOOK — CLICK THE ARENA IF NEEDED');requestMouseLook();}if(!matchBegun&&(!MP.active||MP.serverV>=9)){matchBegun=true;beginIntro()}}
startBtn.addEventListener('click',startMatch);
document.addEventListener('pointerlockchange',()=>{
 const locked=document.pointerLockElement===canvas;
 mouseLocked=locked;
 if(locked){everMouseLocked=true;showToast('MOUSE LOOK ENABLED');}
 else if(MP.active&&!gameOver&&!settingsOpen&&!mobileMode){showToast('CLICK THE ARENA TO LOOK AROUND AGAIN')}
 else if(started&&!mobileMode&&!gameOver&&everMouseLocked&&!settingsOpen){
  paused=true;fireHeld=false;overlay.style.display='grid';
  subtitle.textContent='Match paused. Click RESUME to jump back into the arena.';
  startBtn.textContent='RESUME MATCH';
 }
});
document.addEventListener('pointerlockerror',()=>showToast('MOUSE LOOK UNAVAILABLE — CLICK THE GAME AREA'));
canvas.addEventListener('click',()=>{if(started&&!gameOver&&!paused&&!mouseLocked)requestMouseLook()});
document.addEventListener('mousemove',e=>{
 if(mouseLocked&&started&&!paused&&!mobileMode){
  const sensitivity=.0028;
  camYaw+=e.movementX*sensitivity;
  camPitch=THREE.MathUtils.clamp(camPitch-e.movementY*sensitivity,pitchMin,pitchMax);
 }
});
document.addEventListener('keydown',e=>{if(e.target&&e.target.tagName==='INPUT')return;const k=e.key.toLowerCase();if(settingsOpen&&k==='escape'){e.preventDefault();closeSettings();return;}keys[k]=true;if(intro&&intro.t>1&&!e.repeat&&(k===' '||k==='enter')){endIntro();e.preventDefault();return}if(player.dead&&started&&!gameOver){if(k==='a'||k==='arrowleft')specCycle(-1);else if(k==='d'||k==='arrowright')specCycle(1);else if(k==='enter')leaveSpectate()}if([' ','arrowup','arrowdown','arrowleft','arrowright'].includes(k))e.preventDefault();if(k==='r')reloadWeapon();});
document.addEventListener('keyup',e=>keys[e.key.toLowerCase()]=false);
addEventListener('blur',()=>{for(const k in keys)keys[k]=false;fireHeld=false});
const stickBase=document.querySelector('#stickBase'),stickKnob=document.querySelector('#stickKnob');let stickId=null;
stickBase.addEventListener('pointerdown',e=>{if(!mobileMode)return;stickId=e.pointerId;stickBase.setPointerCapture(stickId);moveStick(e);});
stickBase.addEventListener('pointermove',e=>{if(e.pointerId===stickId)moveStick(e);});
function moveStick(e){const r=stickBase.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;let dx=e.clientX-cx,dy=e.clientY-cy;const max=r.width*.31,len=Math.hypot(dx,dy);if(len>max){dx*=max/len;dy*=max/len;}touchMove.x=dx/max;touchMove.y=dy/max;stickKnob.style.transform=`translate(${dx}px,${dy}px)`;}
function resetStick(){stickId=null;touchMove.x=0;touchMove.y=0;stickKnob.style.transform='translate(0,0)';}
stickBase.addEventListener('pointerup',resetStick);stickBase.addEventListener('pointercancel',resetStick);
const lookSurface=document.querySelector('#game');lookSurface.addEventListener('pointerdown',e=>{if(!mobileMode||!started||e.clientX<innerWidth*.38)return;lookPointer=e.pointerId;lastLookX=e.clientX;lastLookY=e.clientY;lookSurface.setPointerCapture(lookPointer);});
lookSurface.addEventListener('pointermove',e=>{if(!mobileMode||e.pointerId!==lookPointer)return;const dx=e.clientX-lastLookX,dy=e.clientY-lastLookY;lastLookX=e.clientX;lastLookY=e.clientY;camYaw+=dx*.006;camPitch=THREE.MathUtils.clamp(camPitch-dy*.005,pitchMin,pitchMax);});
function endLook(e){if(e.pointerId===lookPointer)lookPointer=null;}lookSurface.addEventListener('pointerup',endLook);lookSurface.addEventListener('pointercancel',endLook);
const holdButton=(id,down,up=()=>{})=>{const el=document.querySelector(id);el.addEventListener('pointerdown',e=>{e.preventDefault();el.setPointerCapture(e.pointerId);down();});['pointerup','pointercancel','lostpointercapture'].forEach(ev=>el.addEventListener(ev,up));};
holdButton('#fireTouch',()=>fireHeld=true,()=>fireHeld=false);holdButton('#sprintTouch',()=>keys.shift=true,()=>keys.shift=false);
document.querySelector('#reloadTouch').addEventListener('pointerdown',e=>{e.preventDefault();reloadWeapon();});
document.addEventListener('mousedown',e=>{if(e.button===0&&mouseLocked)fireHeld=true});document.addEventListener('mouseup',e=>{if(e.button===0)fireHeld=false});
function reloadWeapon(){if(player.reload<=0&&player.ammo<player.maxAmmo){player.reload=1.25;showToast('RELOADING…');sfxReloadStart()}}

// Spread the larger rival squad evenly around the outer ring.
const BOT_NAMES=['Viper','Blaze','Nova','Ghost','Rogue','Titan','Pixel','Shade','Comet','Rider','Fang','Echo','Zephyr','Rook','Ember','Frost','Jinx','Onyx','Bolt','Sable','Hawk','Lynx','Mako','Orbit','Pike','Quill','Raven','Slate','Talon','Umbra','Vex','Wraith','Yeti','Zorro','Atlas','Blitz','Cinder','Drift','Flux','Gale','Havoc','Ion','Kilo','Lotus','Maverick','Nitro','Opal','Prowl'];
const botName=i=>BOT_NAMES[i%BOT_NAMES.length]+(i>=BOT_NAMES.length?' '+(1+Math.floor(i/BOT_NAMES.length)):'');
for(let i=0;i<BOT_COUNT;i++){let a=(i/BOT_COUNT)*Math.PI*2+rand(-.11,.11),r=rand(48*MAP_SCALE,86*MAP_SCALE),x=Math.sin(a)*r,z=Math.cos(a)*r;const group=makeCharacter(true,1+(i%(SKINS.length-1))),gy0=terrainH(x,z);group.position.set(x,gy0,z);group.userData.baseY=gy0;bots.push({group,name:botName(i),pos:new THREE.Vector3(x,gy0,z),health:70,shield:rand(0,25),alive:true,fire:rand(.5,2.4),strafe:Math.random()<.5?-1:1,wander:rand(0,6.28),hitFlash:0,hitReact:0,fireAnim:0,target:null,targetHold:0,motionScratch:new THREE.Vector3(),dirScratch:new THREE.Vector3(),nextScratch:new THREE.Vector3(),strafeScratch:new THREE.Vector3()});}
chunkSlider.value=String(chunkDistance);
applyChunkDistance(false);

const cameraForwardScratch=new THREE.Vector3();
function cameraForward(){return cameraForwardScratch.set(Math.sin(camYaw)*Math.cos(camPitch),Math.sin(camPitch),-Math.cos(camYaw)*Math.cos(camPitch)).normalize()}
function addBullet(origin,direction,owner,damage,shooter=null,sid=0,bi=0){if(activeBulletCount>=MAX_ACTIVE_BULLETS)return false;const q=bullets[activeBulletCount++];const fast=owner==='player'||owner==='remote';q.position.copy(origin);q.vel.copy(direction).normalize().multiplyScalar(fast?57:36)/* bot bullets: 36 = BOT_BULLET_SPEED */;q.owner=owner;q.shooter=shooter;q.damage=damage;q.sid=sid;q.bi=bi;q.life=fast?1.45:2.3;bulletBatch.count=activeBulletCount;return true;}
const playerNoise={x:0,z:0,t:-99};
const playerAimDirScratch=new THREE.Vector3(),playerAimPointScratch=new THREE.Vector3(),playerMuzzleScratch=new THREE.Vector3(),playerBulletDirScratch=new THREE.Vector3(),playerAimOffsetScratch=new THREE.Vector3();
function firePlayer(){
 if(player.under){return}
 if(player.cooldown>0||player.reload>0)return;
 if(player.ammo<=0){reloadWeapon();return}
 // Aim through the exact center of the camera view (where the crosshair sits).
 // The camera is offset behind and above the player, so using camYaw/camPitch
 // directly caused shots to follow a slightly different angle and fly high.
 const viewDir=camera.getWorldDirection(playerAimDirScratch);
 const aimPoint=playerAimPointScratch.copy(camera.position).addScaledVector(viewDir,60);
 // Reuse the muzzle and aim vectors; no per-shot Vector3 allocations.
 const origin=playerMuzzleScratch.copy(player.pos).add(playerAimOffsetScratch.set(
  Math.sin(camYaw)*1.1+Math.cos(camYaw)*.45,1.52,-Math.cos(camYaw)*1.1+Math.sin(camYaw)*.45
 ));
 const dir=playerBulletDirScratch.copy(aimPoint).sub(origin).normalize();
 if(!addBullet(origin,dir,'player',27))return;if(MP.active)mpSendShot(origin,dir);
 player.ammo--;player.cooldown=.115;player.fireAnim=1;playerNoise.x=player.pos.x;playerNoise.z=player.pos.z;playerNoise.t=performance.now()/1000;sfxShotLocal();
}
const botShotOriginScratch=new THREE.Vector3(),botShotTargetScratch=new THREE.Vector3(),botShotDirectionScratch=new THREE.Vector3();
function fireBot(bot,target,sigma=.05){
 bot.fireAnim=1;bot.pingT=performance.now();bot.pingX=bot.pos.x;bot.pingZ=bot.pos.z;sfxShotAt(bot.pos.x,bot.pos.z);
 const origin=botShotOriginScratch.copy(bot.pos).add(botShotHeightScratch.set(0,1.45,0));
 const dx0=target.pos.x-bot.pos.x,dz0=target.pos.z-bot.pos.z,dist=Math.hypot(dx0,dz0)||1;
 const vx=target.vx||0,vz=target.vz||0,t=botInterceptTime(dx0,dz0,vx,vz,BOT_BULLET_SPEED),lead=.55+.45*bot.skill; // aim where the target will be
 const tp=botShotTargetScratch.set(target.pos.x+vx*t*lead,target.pos.y+(target===player?1.25:1.35),target.pos.z+vz*t*lead);
 const err=botGauss()*sigma*dist; // sideways aim error grows with distance and shrinks with skill
 tp.x+=-dz0/dist*err;tp.z+=dx0/dist*err;tp.y=THREE.MathUtils.clamp(tp.y+botGauss()*sigma*dist*.5,target.pos.y+.4,target.pos.y+2.3);
 addBullet(origin,botShotDirectionScratch.copy(tp).sub(origin).normalize(),'bot',10,bot);
}
const botShotHeightScratch=new THREE.Vector3(),botShotTargetHeightScratch=new THREE.Vector3(),botShotSpreadScratch=new THREE.Vector3();
function applyDamage(target,amount){if((victoryPending||player.dead)&&target===player)return;let rest=amount;if(target.shield>0){const used=Math.min(target.shield,rest);target.shield-=used;rest-=used}target.health-=rest;if(target===player){sfxHurt();player.hitReact=.7;damageFlash=.35;document.querySelector('#damageflash').style.opacity='.9';} }
function collideWorld(pos,radius){for(const o of nearbyObstacles(pos.x,pos.z)){const dx=pos.x-o.x,dz=pos.z-o.z,d2=dx*dx+dz*dz,min=radius+o.r;if(d2<min*min&&d2>.001){const d=Math.sqrt(d2);pos.x=o.x+dx/d*min;pos.z=o.z+dz/d*min}}const edge=PLAYABLE_EDGE,d=Math.hypot(pos.x,pos.z);if(d>edge){pos.x=pos.x/d*edge;pos.z=pos.z/d*edge}}
function damageBot(bot,amount,byPlayer=false,shooter=null){let rest=amount;if(bot.shield>0){const u=Math.min(bot.shield,rest);bot.shield-=u;rest-=u}bot.health-=rest;bot.hitFlash=.12;bot.hitReact=.6;if(bot.health<=0&&bot.alive){bot.alive=false;scene.remove(bot.group);killFeed(byPlayer?'You':(shooter&&shooter.name)||'',bot.name,byPlayer?'kill':'');if(shooter&&!byPlayer)shooter.kills=(shooter.kills||0)+1;if(byPlayer){player.kills++;showToast('ELIMINATION!');sfxKill()}if(Math.random()<.7)makePickup(Math.random()<.55?'shield':'ammo',bot.pos.x,bot.pos.z);}}
function animateCharacter(group,dt,moveAmount,runFactor=0,fireKick=0,reloadBlend=0,strafe=0,hitReact=0){
 const rig=group.userData.rig;if(!rig)return;
 const moving=THREE.MathUtils.clamp(moveAmount,0,1);
 rig.moveBlend=THREE.MathUtils.damp(rig.moveBlend,moving,11,dt);
 rig.fireKick=Math.max(Math.max(0,rig.fireKick-dt*7.5),fireKick||0);
 rig.reloadBlend=THREE.MathUtils.damp(rig.reloadBlend,reloadBlend,10,dt);
 rig.hitReact=Math.max(Math.max(0,rig.hitReact-dt*3.8),hitReact||0);
 const phase=rig.phase,blend=rig.moveBlend,run=THREE.MathUtils.clamp(runFactor,0,1);
 const stepIdx=Math.floor(phase/Math.PI);if(stepIdx!==rig.stepIdx){if(rig.stepIdx!==undefined&&blend>.55)sfxFootstep(group,run);rig.stepIdx=stepIdx}
 const stride=Math.sin(phase)*blend;
 const lift=Math.max(0,Math.cos(phase*2));
 const bounce=lift*.065*blend*(.7+run*.45);
 const breathing=Math.sin(phase*.52)*.018*(1-blend);
 // Subtle body weight shift, breathing, sprint lean and banking while strafing.
 rig.torso.position.y=bounce+breathing;
 rig.torso.rotation.x=THREE.MathUtils.damp(rig.torso.rotation.x,-.045*blend-.085*run*blend+Math.sin(phase*.5)*.012*(1-blend),9,dt);
 rig.torso.rotation.z=THREE.MathUtils.damp(rig.torso.rotation.z,-THREE.MathUtils.clamp(strafe,-1,1)*.12*blend+Math.sin(phase)*.025*blend,10,dt);
 // Alternating stride, slight knee lift and foot roll make the gait read more clearly.
 rig.legs[0].rotation.x=stride*(.78+run*.18)+lift*.12*blend;
 rig.legs[1].rotation.x=-stride*(.78+run*.18)+(1-lift)*.12*blend;
 rig.legs[0].rotation.z=THREE.MathUtils.damp(rig.legs[0].rotation.z,-.025*blend,9,dt);
 rig.legs[1].rotation.z=THREE.MathUtils.damp(rig.legs[1].rotation.z,.025*blend,9,dt);
 // Both hands stay planted on the rifle: the right hand works the trigger and the left supports the handguard.
 // Small synchronized arm motion keeps the grip attached during the run cycle.
 rig.arms[0].rotation.x=THREE.MathUtils.damp(rig.arms[0].rotation.x,-.62-.045*blend-.035*run+rig.reloadBlend*.12+rig.hitReact*.14,11,dt);
 rig.arms[1].rotation.x=THREE.MathUtils.damp(rig.arms[1].rotation.x,-.58-.04*blend-.035*run-rig.fireKick*.12+rig.reloadBlend*.2+rig.hitReact*.17,11,dt);
 rig.arms[0].rotation.z=THREE.MathUtils.damp(rig.arms[0].rotation.z,.82+stride*.025-rig.reloadBlend*.18,11,dt);
 rig.arms[1].rotation.z=THREE.MathUtils.damp(rig.arms[1].rotation.z,-.70-stride*.02+rig.reloadBlend*.16-rig.hitReact*.12,11,dt);
 // Rifle recoil, subtle idle sway, charging-handle movement and a magazine-change animation.
 rig.weapon.position.y=1.19+Math.sin(phase*.5)*.009*(1-blend)+Math.sin(rig.reloadBlend*Math.PI)*.055;
 rig.weapon.position.z=-.46+rig.fireKick*.035;
 rig.weapon.rotation.x=-rig.fireKick*.095+rig.reloadBlend*.19+Math.sin(phase*.5)*.009;
 rig.weapon.rotation.z=rig.reloadBlend*.12+Math.sin(phase*.7)*.008*(1-blend);
 rig.bolt.position.z=-.04+rig.fireKick*.1;
 rig.magazine.position.y=-.235-Math.sin(rig.reloadBlend*Math.PI)*.2;
 rig.muzzleFlash.visible=rig.fireKick>.08;
 rig.muzzleFlash.material.opacity=rig.muzzleFlash.visible?Math.min(1,rig.fireKick*1.7):0;
 const flashScale=.55+rig.fireKick*.9;rig.muzzleFlash.scale.setScalar(flashScale);
 if(rig.shadow){rig.shadow.scale.set(1+blend*.08,1+blend*.08,1);rig.shadow.material.opacity=.22-blend*.035;}
 group.position.y=(group.userData.baseY||0)+bounce*.35;
}
const playerForwardScratch=new THREE.Vector3(),playerRightScratch=new THREE.Vector3(),playerMoveScratch=new THREE.Vector3(),playerNextScratch=new THREE.Vector3();
function updatePlayer(dt){
 if(player.riding){ridePlayer(dt);return}
 const forward=playerForwardScratch.set(Math.sin(camYaw),0,-Math.cos(camYaw));
 const right=playerRightScratch.set(Math.cos(camYaw),0,Math.sin(camYaw));
 const move=playerMoveScratch.set(0,0,0);
 if(mobileMode){move.addScaledVector(forward,-touchMove.y);move.addScaledVector(right,touchMove.x);}
 else{if(keys.w)move.add(forward);if(keys.s)move.sub(forward);if(keys.d)move.add(right);if(keys.a)move.sub(right);}
 if(move.lengthSq()>1)move.normalize();
 const sprinting=!!keys.shift,speed=(sprinting?17:11.5)*(player.pos.y<WATER_Y+.25?.62:1); // wading through a lake is slower
 const next=playerNextScratch.copy(player.pos).addScaledVector(move,speed*dt);if(player.under)bunkerCollide(next,.8);else collideWorld(next,.8);player.pos.copy(next);
 player.pos.y=player.under?BY:terrainH(player.pos.x,player.pos.z);if(player.under)bunkerLiftCheck(dt);player.group.userData.baseY=player.pos.y;player.group.position.set(player.pos.x,player.pos.y,player.pos.z);
 const moving=move.lengthSq()>.01;player.moving=moving;
 const targetYaw=moving?Math.atan2(-move.x,-move.z):-camYaw;
 const angleDelta=Math.atan2(Math.sin(targetYaw-player.group.rotation.y),Math.cos(targetYaw-player.group.rotation.y));
 player.group.rotation.y+=angleDelta*Math.min(1,dt*13);
 const lateral=THREE.MathUtils.clamp(move.dot(right),-1,1);
 const rig=player.group.userData.rig;rig.phase+=dt*(sprinting?15.5:10.5);
 animateCharacter(player.group,dt,moving?1:0,sprinting?1:0,player.fireAnim||0,player.reload>0?THREE.MathUtils.clamp(1-player.reload/1.25,0,1):0,lateral,player.hitReact||0);
 player.fireAnim=Math.max(0,(player.fireAnim||0)-dt*6);player.hitReact=Math.max(0,(player.hitReact||0)-dt*4);
 if(player.cooldown>0)player.cooldown-=dt;if(player.invuln>0)player.invuln-=dt;
 if(player.reload>0){player.reload-=dt;if(player.reload<=0){player.ammo=player.maxAmmo;showToast('RELOADED');sfxReloadEnd()}}
 if(fireHeld)firePlayer();
}
// ---------- Bot AI (solo mode) ----------
// Every bot has a skill (0.45-1.0) that sets aim accuracy, reaction time, burst size and fire rate. Bots lead moving targets,
// check line of sight before shooting, shoot in bursts, strafe unpredictably, work their way around cover, flee the storm,
// retreat when hurt and heal at health/shield pickups. Bullets they take make them turn on whoever shot them.
const BOT_BULLET_SPEED=36; // must match addBullet
function botGauss(){return(Math.random()+Math.random()+Math.random()-1.5)*2}
function botTrackVel(o,dt){ // smoothed horizontal velocity, used to lead moving targets
 if(o.lpx===undefined){o.lpx=o.pos.x;o.lpz=o.pos.z;o.vx=0;o.vz=0;return}
 if(dt<=0)return;const k=Math.min(1,dt*10),ix=THREE.MathUtils.clamp((o.pos.x-o.lpx)/dt,-25,25),iz=THREE.MathUtils.clamp((o.pos.z-o.lpz)/dt,-25,25);
 o.vx+=(ix-o.vx)*k;o.vz+=(iz-o.vz)*k;o.lpx=o.pos.x;o.lpz=o.pos.z}
function botInterceptTime(dx,dz,vx,vz,s){ // time for a bullet of speed s to meet a target moving at (vx,vz)
 const a=vx*vx+vz*vz-s*s,b=2*(dx*vx+dz*vz),c=dx*dx+dz*dz,fallback=Math.sqrt(c)/s;let t=fallback;
 if(Math.abs(a)>1e-4){const disc=b*b-4*a*c;if(disc>=0){const q=Math.sqrt(disc),t1=(-b-q)/(2*a),t2=(-b+q)/(2*a);t=t1>0&&t2>0?Math.min(t1,t2):Math.max(t1,t2);if(!(t>0))t=fallback}}
 return Math.min(t,2.2)}
function botLOS(ax,az,bx,bz){ // same circle test the bullets use, so "no line of sight" really means the shot would hit scenery
 const dx=bx-ax,dz=bz-az,dist=Math.hypot(dx,dz);if(dist<3)return true;const n=Math.ceil(dist/2.5);
 for(let i=1;i<n;i++){const t=i/n,sx=ax+dx*t,sz=az+dz*t,obs=nearbyObstacles(sx,sz);for(let k=0;k<obs.length;k++){const o=obs[k],ox=sx-o.x,oz=sz-o.z,rr=o.r*.78+.2;if(ox*ox+oz*oz<rr*rr)return false}}
 return true}
function botInit(b){
 b.rk=ranked;b.skill=ranked?.93+Math.random()*.07:.45+Math.random()*.55;b.pref=ranked?rand(13,22):rand(14,30);b.reactT=0;b.burstLeft=0;b.shotT=0;b.shotIdx=0;b.strafeT=rand(.3,1.5);
 b.mx=0;b.mz=0;b.lootT=rand(0,2);b.loot=null;b.wp=null;b.wpT=0;b.stuckT=0;b.chkT=rand(.2,.5);b.cpx=b.pos.x;b.cpz=b.pos.z;b.wantMove=0;
 b.los=true;b.losT=rand(0,.3);b.alertT=0;b.attacker=null;
 b.hunter=ranked||Math.random()<.4;b.hunt=null;b.huntScan=rand(1,3)} // hunters track the player: ranked bots always, ~40% of solo bots
function botPickTarget(b){
 if((b.rk||b.hunter)&&!player.under&&player.health>0&&!player.dead&&b.alertT<=0){const dx=b.pos.x-player.pos.x,dz=b.pos.z-player.pos.z;if(dx*dx+dz*dz<(b.rk?55:75)**2&&botLOS(b.pos.x,b.pos.z,player.pos.x,player.pos.z))return player} // ranked bots hunt you first when they can see you
 if(b.alertT>0&&b.attacker&&(b.attacker===player?player.health>0:b.attacker.alive)&&b.attacker.pos.distanceTo(b.pos)<100)return b.attacker;
 const range=54*MAP_SCALE,r2=range*range;let c1=null,d1=1e9,c2=null,d2=1e9,c3=null,d3=1e9;
 const consider=(o,d)=>{if(d<d1){c3=c2;d3=d2;c2=c1;d2=d1;c1=o;d1=d}else if(d<d2){c3=c2;d3=d2;c2=o;d2=d}else if(d<d3){c3=o;d3=d}};
 if(player.health>0&&!player.under){const dx=b.pos.x-player.pos.x,dz=b.pos.z-player.pos.z,d=dx*dx+dz*dz;if(d<r2)consider(player,d)}
 for(const o of bots){if(o===b||!o.alive||o.holdT>0)continue;const dx=b.pos.x-o.pos.x,dz=b.pos.z-o.pos.z,d=dx*dx+dz*dz;if(d<r2)consider(o,d)}
 for(const [c,d] of [[c1,d1],[c2,d2],[c3,d3]]){if(c&&(d<18*18||botLOS(b.pos.x,b.pos.z,c.pos.x,c.pos.z)))return c} // prefer someone it can actually see
 return c1}
function botFindLoot(b,hurt){
 if(MP.active){b.loot=null;return}
 if(b.loot&&b.loot.taken)b.loot=null;
 const needHp=b.health<(b.rk?85:62),needSh=b.shield<(b.rk?45:28);if(!needHp&&!needSh){b.loot=null;return}
 const maxD=hurt?90:(b.rk?60:38);let best=null,bd=maxD*maxD;
 for(const p of pickups){if(p.taken)continue;if(p.type==='health'?!needHp:p.type==='shield'?!needSh:true)continue;const dx=p.x-b.pos.x,dz=p.z-b.pos.z,d=dx*dx+dz*dz;if(d<bd){bd=d;best=p}}
 b.loot=best}
function botNewWaypoint(b,zx,zz,zr){
 const R=Math.max(12,Math.min(zr*.72,PLAYABLE_EDGE-10));let x=zx,z=zz;
 for(let i=0;i<5;i++){const a=Math.random()*6.2832,r=Math.sqrt(Math.random())*R;x=zx+Math.sin(a)*r;z=zz+Math.cos(a)*r;if(pointClear(x,z,2))break}
 b.wp={x,z};b.wpT=rand(8,16)}
function botSteer(b,tx,tz){const ax=tx-b.pos.x,az=tz-b.pos.z,l=Math.hypot(ax,az)||1;b.mx+=ax/l;b.mz+=az/l}
const MAX_FULL_BOTS=8,lodSortScratch=new Float32Array(128);
function botRelease(b){const st=STATIONS[b.stn],x=st[0]+rand(-2.5,2.5),z=st[1]+4.4+rand(-1.5,1.5);b.pos.set(x,terrainH(x,z),z);b.group.position.copy(b.pos);b.group.userData.baseY=b.pos.y;b.group.visible=true;b.group.matrixWorldAutoUpdate=true;b.cpx=x;b.cpz=z;b.lpx=x;b.lpz=z;b.wp=null;b.hunt=null;b.target=null;b.holdT=0;b.hall=null}
function botHoldStep(b,dt){ // waiting in a bunker hall: passive (no AI, no shooting). Hall bots walk to their teleport pad and vanish; the rest just appear at their station.
 if(!b.hall){b.holdT-=dt;if(b.holdT<=0)botRelease(b);else b.group.visible=false;return}
 b.startT-=dt;
 if(!player.under&&b.startT<=0){botRelease(b);return} // nobody is watching the hall: skip the walk
 b.group.visible=!!player.under;if(!player.under)return;
 const cz=BUNKER.centers[myB],j=Math.floor(b.stn/5),tx=BUNKER.padXs[j],tz=cz+BUNKER.padRowZ;
 b.pos.y=BY;b.group.matrixWorldAutoUpdate=true;if(b.group.userData.lowLod)setBotLOD(b.group,false);
 let moving=0;
 if(b.startT<=0){
  if(!b.path){ // bots on the far side of the track walk round the tail of the train (it stops x>=14) instead of through it
   b.path=[];const lz=b.hall[1]-cz;if(lz<0&&b.hall[0]>4){b.path.push([0,cz-7]);b.path.push([0,cz+7])}b.path.push([tx,tz])}
  const wp=b.path[0],last=b.path.length===1,dx=wp[0]-b.hall[0],dz=wp[1]-b.hall[1],d=Math.hypot(dx,dz);
  b.walkT=(b.walkT||0)+dt;
  if(d<(last?1.2:1.5)){if(last){botRelease(b);return}b.path.shift();return}
  if(b.walkT>60){botRelease(b);return} // stuck for too long: teleport
  const sp=5.2,nx=b.hall[0]+dx/d*sp*dt,nz=b.hall[1]+dz/d*sp*dt,tmp=botHoldTmp.set(nx,BY,nz);bunkerCollide(tmp,.6);
  b.hall[0]=tmp.x;b.hall[1]=tmp.z;moving=1;
  const ty=Math.atan2(-dx,-dz),dy=Math.atan2(Math.sin(ty-b.group.rotation.y),Math.cos(ty-b.group.rotation.y));b.group.rotation.y+=dy*Math.min(1,dt*10);
  b.group.userData.rig.phase+=dt*9;
 }
 b.pos.set(b.hall[0],BY,b.hall[1]);b.group.position.copy(b.pos);b.group.userData.baseY=BY;
 animateCharacter(b.group,dt,moving,0,0,0,0,0);
}
const botHoldTmp=new THREE.Vector3();
function updateBots(dt){
 botTrackVel(player,dt);for(const o of bots)if(o.alive)botTrackVel(o,dt);
 const zx=zone.x||0,zz=zone.z||0,zr=zone.radius;
 // Crowd cap: only the MAX_FULL_BOTS nearest bots may use the full 30-mesh model.
 lodSortScratch.fill(Infinity);let lodN=0;for(const o of bots)if(o.alive&&lodN<lodSortScratch.length)lodSortScratch[lodN++]=o.pos.distanceToSquared(player.pos);
 lodSortScratch.sort();const fullCut=lodSortScratch[MAX_FULL_BOTS-1];
 for(const b of bots){
  if(!b.alive)continue;
  if(b.skill===undefined)botInit(b);
  if(b.holdT>0){botHoldStep(b,dt);continue}
  const playerDistanceSq=b.pos.distanceToSquared(player.pos);
  // Hysteresis prevents detail switching from flickering at the cutoff.
  const lodFar=performanceMode?42:58,lodNear=performanceMode?34:48;
  const isLow=b.group.userData.lowLod,overCap=playerDistanceSq>(isLow?fullCut:fullCut*1.35); // slack stops two bots at similar range from swapping every frame
  if(!isLow&&(playerDistanceSq>lodFar*lodFar||overCap))setBotLOD(b.group,true);
  else if(isLow&&playerDistanceSq<lodNear*lodNear&&!overCap)setBotLOD(b.group,false);
  // Target: the closest opponent it can see (player or another bot), or whoever just shot it.
  b.targetHold-=dt;b.alertT-=dt;
  if(!b.target||b.targetHold<=0||(b.target===player?player.health<=0:!b.target.alive)){
   const nt=botPickTarget(b);
   if(nt!==b.target){b.reactT=rand(.25,.65)*(1.45-b.skill)*(b.rk?.35:1);b.burstLeft=0;b.losT=0}
   b.target=nt;b.targetHold=rand(.9,1.7);
  }
  // ----- hunting: gunfire is heard, hunters also pick up your footsteps and close in as the storm shrinks -----
  if(b.hunt){b.hunt.t-=dt;if(b.hunt.t<=0)b.hunt=null}
  if(!player.dead&&!player.under&&player.health>0&&!victoryPending){
   const nowS=performance.now()/1000,ndx=playerNoise.x-b.pos.x,ndz=playerNoise.z-b.pos.z;
   if(nowS-playerNoise.t<.4&&ndx*ndx+ndz*ndz<(b.hunter?150:95)**2){const e=b.hunter?9:22;b.hunt={x:playerNoise.x+rand(-e,e),z:playerNoise.z+rand(-e,e),t:b.hunter?12:7}}
   b.huntScan-=dt;
   if(b.huntScan<=0){b.huntScan=rand(2.5,4.5);
    if(b.hunter&&!b.target){const dd=Math.sqrt(playerDistanceSq),heard=dd<(keys.shift?170:110)||zr<ZONE_START_RADIUS*.55;if(heard){const e=Math.max(6,dd*.1);b.hunt={x:player.pos.x+rand(-e,e),z:player.pos.z+rand(-e,e),t:10}}}}
  }
  const target=b.target,hurt=b.health+b.shield<38;
  const dir=b.dirScratch.set(0,0,0),motion=b.motionScratch.set(0,0,0);let distance=999;
  if(target){
   dir.set(target.pos.x-b.pos.x,0,target.pos.z-b.pos.z);distance=dir.length();if(distance>.001)dir.divideScalar(distance);
   b.losT-=dt;if(b.losT<=0){b.losT=rand(.22,.4);b.los=distance<16||botLOS(b.pos.x,b.pos.z,target.pos.x,target.pos.z)}
  }
  // loot search (health / shield pickups) when hurt or low
  b.lootT-=dt;if(b.lootT<=0){b.lootT=rand(1.2,2.4);botFindLoot(b,hurt)}
  // ----- decide where to move -----
  b.mx=0;b.mz=0;let speed=6.2,sprint=false;
  const zdx=zx-b.pos.x,zdz=zz-b.pos.z,zd=Math.hypot(zdx,zdz);
  if(zd>zr-8){botSteer(b,zx,zz);speed=9.5;sprint=true} // storm: run for the safe zone first
  else if(target){
   if(hurt){
    if(b.loot){botSteer(b,b.loot.x,b.loot.z);speed=8.5;sprint=true}
    else{b.mx-=dir.x;b.mz-=dir.z;b.mx+=-dir.z*b.strafe*.6;b.mz+=dir.x*b.strafe*.6;speed=8}
   }else{
    if(distance>b.pref+7){b.mx+=dir.x;b.mz+=dir.z;if(distance>45){speed=9;sprint=true}else speed=7}
    else if(distance<b.pref-6){b.mx-=dir.x;b.mz-=dir.z;speed=6.5}
    const sw=b.los?.85:.35;b.mx+=-dir.z*b.strafe*sw;b.mz+=dir.x*b.strafe*sw;
    if(!b.los&&distance>8){b.mx+=dir.x*.9;b.mz+=dir.z*.9} // no clear shot: close in and flank around the cover
   }
   b.strafeT-=dt;if(b.strafeT<=0){b.strafe=-b.strafe;b.strafeT=b.rk?rand(.35,1.3):rand(.7,2.2)}
  }else if(b.loot){botSteer(b,b.loot.x,b.loot.z);speed=7.2}
  else if(b.hunt){
   const hx=b.hunt.x-b.pos.x,hz=b.hunt.z-b.pos.z,hd=Math.hypot(hx,hz);
   if(hd<10){b.hunt.x+=rand(-25,25);b.hunt.z+=rand(-25,25);b.hunt.t-=1.5} // got there: sweep the area
   botSteer(b,b.hunt.x,b.hunt.z);b.mx+=-hz/(hd||1)*b.strafe*.25;b.mz+=hx/(hd||1)*b.strafe*.25;speed=hd>45?9:7;sprint=hd>45;
  }
  else{
   b.wpT-=dt;if(!b.wp||b.wpT<=0||Math.hypot(b.wp.x-b.pos.x,b.wp.z-b.pos.z)<4)botNewWaypoint(b,zx,zz,zr);
   botSteer(b,b.wp.x,b.wp.z);speed=5.6;
  }
  // stuck behind a tree or building? sidestep the other way for a moment
  if(b.stuckT>0){b.stuckT-=dt;const t=b.mx;b.mx=-b.mz*b.strafe;b.mz=t*b.strafe}
  b.chkT-=dt;if(b.chkT<=0){const moved=Math.hypot(b.pos.x-b.cpx,b.pos.z-b.cpz);if(b.wantMove>.3&&moved<.8&&b.stuckT<=0){b.stuckT=.8;b.strafe=-b.strafe;b.wp=null}b.cpx=b.pos.x;b.cpz=b.pos.z;b.wantMove=0;b.chkT=.45}
  b.sprintNow=sprint;
  if(b.rk)speed*=1.1; // ranked bots move a little faster
  if(b.pos.y<WATER_Y+.25)speed*=.62; // wading
  const ml=Math.hypot(b.mx,b.mz);
  if(ml>.01){const k=speed*dt/ml;motion.set(b.mx*k,0,b.mz*k);const next=b.nextScratch.copy(b.pos).add(motion);collideWorld(next,.75);b.pos.copy(next);b.pos.y=terrainH(next.x,next.z);b.group.userData.baseY=b.pos.y;b.group.position.copy(b.pos);b.wantMove+=dt}
  // pick up the loot it walked onto
  if(b.loot&&!MP.active){const p=b.loot;if(p.taken)b.loot=null;else if(Math.hypot(p.x-b.pos.x,p.z-b.pos.z)<1.8){p.taken=true;scene.remove(p.group);if(p.type==='health')b.health=Math.min(b.rk?100:70,b.health+28);else b.shield=Math.min(50,b.shield+28);b.loot=null}}
  // face the target, or where it is walking
  const faceYaw=target?Math.atan2(-dir.x,-dir.z):(ml>.01?Math.atan2(-b.mx,-b.mz):b.group.rotation.y),turn=Math.atan2(Math.sin(faceYaw-b.group.rotation.y),Math.cos(faceYaw-b.group.rotation.y));
  b.group.rotation.y+=turn*Math.min(1,dt*(target?10:6));
  const botRig=b.group.userData.rig;botRig.phase+=dt*(motion.lengthSq()>0?10.2*Math.min(1.8,speed/5.1):1.4);const botRun=sprint?.9:speed>6.6?.45:0;
  // Keep combat and movement active for every bot, but skip off-screen rig animation.
  if(b.group.visible){
   if(!b.group.userData.lowLod){b.animAcc=(b.animAcc||0)+dt;b.animTick=(b.animTick||0)+1;if(playerDistanceSq<22*22||(b.animTick&1)===0){animateCharacter(b.group,b.animAcc,motion.lengthSq()>0?1:0,botRun,b.fireAnim||0,0,b.strafe*.42,b.hitReact||0);b.animAcc=0}}
   else b.group.userData.lodParts.group.position.y=motion.lengthSq()>0?Math.abs(Math.sin(botRig.phase))*0.035:0;
  }
  b.fireAnim=Math.max(0,(b.fireAnim||0)-dt*6);b.hitReact=Math.max(0,(b.hitReact||0)-dt*4);
  // ----- shooting: short bursts, only with a clear line of sight, aimed at where the target is going -----
  if(b.reactT>0)b.reactT-=dt;
  if(target&&b.los&&distance<62){
   if(b.burstLeft>0){
    b.shotT-=dt;
    if(b.shotT<=0){
     const tv=Math.hypot(target.vx||0,target.vz||0);
     const sigma=(.075-.055*b.skill)*(b.rk?.4:1)*(1+Math.min(1,tv/12)*.35)*(motion.lengthSq()>0?(b.rk?1.05:1.15):1)*(1+b.shotIdx*(b.rk?.08:.18));
     fireBot(b,target,sigma);b.shotIdx++;b.burstLeft--;b.shotT=rand(.1,.15);
     if(b.burstLeft<=0)b.fire=rand(1.1,2)*(1.25-.5*b.skill)*(b.rk?.55:1);
    }
   }else{
    b.fire-=dt;
    if(b.fire<=0&&b.reactT<=0){b.burstLeft=b.rk?3+(Math.random()<.5?1:0)+(Math.random()<.25?1:0):2+(b.skill>.7?1:0)+(Math.random()<.3?1:0);b.shotIdx=0;b.shotT=0}
   }
  }else if(b.burstLeft>0&&!(target&&distance<62))b.burstLeft=0;
  if(b.hitFlash>0)b.hitFlash-=dt;
 }
}
const BOT_GRID_CELL=12,botBuckets=new Map();
function botBucketKey(x,z){return x+','+z}
function rebuildBotGrid(){for(const bucket of botBuckets.values())bucket.length=0;for(const b of bots){if(!b.alive||b.holdT>0)continue;const gx=Math.floor(b.pos.x/BOT_GRID_CELL),gz=Math.floor(b.pos.z/BOT_GRID_CELL),key=botBucketKey(gx,gz);let bucket=botBuckets.get(key);if(!bucket){bucket=[];botBuckets.set(key,bucket)}bucket.push(b)}}
function bulletHitsBot(q,p,playerShot){const cx=Math.floor(p.x/BOT_GRID_CELL),cz=Math.floor(p.z/BOT_GRID_CELL);for(let ix=-1;ix<=1;ix++)for(let iz=-1;iz<=1;iz++){const bucket=botBuckets.get(botBucketKey(cx+ix,cz+iz));if(!bucket)continue;for(const b of bucket){if(!b.alive||b===q.shooter)continue;const dx=p.x-b.pos.x,dy=p.y-(b.pos.y+1.35),dz=p.z-b.pos.z;if(dx*dx+dy*dy+dz*dz<1.32){damageBot(b,q.damage,playerShot,q.shooter);b.attacker=playerShot?player:q.shooter;b.alertT=5;b.strafeT=Math.min(b.strafeT||1,.12);return true}}}return false}
function updateBullets(dt){for(let i=activeBulletCount-1;i>=0;i--){const q=bullets[i];q.position.addScaledVector(q.vel,dt);q.life-=dt;const p=q.position,gh=terrainH(p.x,p.z);let remove=q.life<=0||Math.abs(p.x)>BULLET_WORLD_LIMIT||Math.abs(p.z)>BULLET_WORLD_LIMIT||p.y<gh-.05;
 if(!remove&&p.y-gh<5.5){for(const o of nearbyObstacles(p.x,p.z)){const dx=p.x-o.x,dz=p.z-o.z,rr=o.r*.78;if(dx*dx+dz*dz<rr*rr){remove=true;break}}}
 if(!remove&&bulletHitsBot(q,p,q.owner==='player'))remove=true;
 if(!remove&&!player.dead&&(q.owner==='bot'||q.owner==='remote')){const dx=p.x-player.pos.x,dy=p.y-(player.pos.y+1.3),dz=p.z-player.pos.z;if(dx*dx+dy*dy+dz*dz<1.1025){if(q.owner==='remote')mpReportHit(q);else if(player.invuln<=0){player.lastHitBy=q.shooter&&q.shooter.name||'';applyDamage(player,q.damage);player.invuln=.12}remove=true}}
 if(remove){const last=--activeBulletCount;if(i!==last){const swap=bullets[last];bullets[last]=q;bullets[i]=swap;}}}
 for(let i=0;i<activeBulletCount;i++){const q=bullets[i];bulletDummy.position.copy(q.position);bulletDummy.scale.setScalar(1);bulletDummy.updateMatrix();bulletBatch.setMatrixAt(i,bulletDummy.matrix);bulletBatch.setColorAt(i,q.owner==='player'?bulletPlayerColor:bulletBotColor)}
 bulletBatch.count=activeBulletCount;bulletBatch.instanceMatrix.needsUpdate=true;if(bulletBatch.instanceColor)bulletBatch.instanceColor.needsUpdate=true;
}
function updatePickups(dt){const now=performance.now()*.002;for(const p of pickups){if(p.taken)continue;p.group.rotation.y+=dt*1.2;p.group.position.y=p.h+.72+Math.sin(now+p.x)*.12;if(!player.dead&&!player.under&&Math.hypot(p.x-player.pos.x,p.z-player.pos.z)<1.7){if((p.type==='health'&&player.health>=100)||(p.type==='shield'&&player.shield>=100)||(p.type==='ammo'&&player.ammo>=player.maxAmmo))continue;if(MP.active){if(!p.pending){p.pending=true;mpSend({t:'pk',i:pickups.indexOf(p),k:p.type})}continue}p.taken=true;scene.remove(p.group);sfxPickup();if(p.type==='health'){player.health=Math.min(100,player.health+28);showToast('HEALTH +28')}else if(p.type==='shield'){player.shield=Math.min(100,player.shield+28);showToast('SHIELD +28')}else{player.ammo=Math.min(player.maxAmmo,player.ammo+12);showToast('AMMO +12')}}}}
function updateZone(dt){if(MP.active){setZoneRadius(MP.zr);return}zone.elapsed+=dt;const progress=THREE.MathUtils.clamp((zone.elapsed-ZONE_DELAY)/zone.duration,0,1);const r=zone.startRadius-(zone.startRadius-zone.minRadius)*progress;setZoneRadius(r);if(!player.dead&&!player.under&&Math.hypot(player.pos.x-zone.x,player.pos.z-zone.z)>zone.radius){zone.nextDamage-=dt;if(zone.nextDamage<=0){player.lastHitBy='the storm';applyDamage(player,6);zone.nextDamage=1}}else zone.nextDamage=0;for(const b of bots){if(b.alive&&Math.hypot(b.pos.x,b.pos.z)>zone.radius&&Math.random()<dt*.65){b.health-=4;if(b.health<=0){b.alive=false;scene.remove(b.group);killFeed('',b.name,'')}}}}
const cameraForwardFlatScratch=new THREE.Vector3(),cameraDesiredScratch=new THREE.Vector3(),cameraTargetScratch=new THREE.Vector3();
function updateCamera(dt){if(player.under&&!player.dead){player.group.visible=!firstPerson;if(firstPerson){firstPersonUpdate(dt);return}const f=cameraForwardFlatScratch.set(Math.sin(camYaw),0,-Math.cos(camYaw));const d=cameraDesiredScratch.copy(player.pos).addScaledVector(f,-5.5);d.y+=3.2;d.x=Math.max(-BUNKER.hallX+1.5,Math.min(BUNKER.hallX-1.5,d.x));{const cz=BUNKER.centers[myB];d.z=cz+Math.max(-BUNKER.hallZ+1.5,Math.min(BUNKER.hallZ-1.5,d.z-cz))}camera.position.lerp(d,1-Math.exp(-dt*9));camera.lookAt(cameraTargetScratch.copy(player.pos).setY(player.pos.y+1.6).addScaledVector(cameraForward(),8));return}
 if(!player.dead&&firstPersonUpdate(dt))return;const forward=cameraForwardFlatScratch.set(Math.sin(camYaw),0,-Math.cos(camYaw));const desired=cameraDesiredScratch.copy(player.pos).addScaledVector(forward,-8.5);desired.y+=3.9;const camGround=terrainH(desired.x,desired.z)+1.5;if(desired.y<camGround)desired.y=camGround;camera.position.lerp(desired,1-Math.exp(-dt*7));{const g2=terrainH(camera.position.x,camera.position.z)+1;if(camera.position.y<g2)camera.position.y=g2}const target=cameraTargetScratch.copy(player.pos);target.y+=1.55;target.addScaledVector(cameraForward(),12);camera.lookAt(target);}
function updateHUD(){hud.hp.textContent=Math.max(0,Math.ceil(player.health));hud.shield.textContent=Math.max(0,Math.ceil(player.shield));hud.hpBar.style.width=THREE.MathUtils.clamp(player.health,0,100)+'%';hud.shieldBar.style.width=THREE.MathUtils.clamp(player.shield,0,100)+'%';hud.ammo.textContent=player.ammo;hud.kills.textContent=player.kills;let alive=player.dead?0:1;for(const b of bots)if(b.alive)alive++;const left=MP.active?MP.aliveCount:alive;if(String(left)!==hud.remaining.textContent){hud.remaining.textContent=left;hud.remaining.classList.remove('pulse');void hud.remaining.offsetWidth;hud.remaining.classList.add('pulse')}remainSubEl.textContent='OF '+(MP.active?(MP.total||MP.aliveCount):bots.length+1)+' STARTED';updateTownBanner();hud.zone.textContent=(Math.hypot(player.pos.x-zone.x,player.pos.z-zone.z)>zone.radius?'⚠ OUTSIDE STORM':'SAFE ZONE')+(curTown?' · '+curTown.name.toUpperCase():'');}
// ---------- map: pre-rendered terrain, local radar minimap and full-screen map ----------
const MAP_RES=768,MAP_SPAN=PLAYABLE_EDGE*2+60,MAP_K=MAP_RES/MAP_SPAN;
const mapTerrain=document.createElement('canvas');mapTerrain.width=mapTerrain.height=MAP_RES;
let mapReady=false,mapOpen=false,curTown=null;
const mapRamp=(()=>{const lut=new Uint8Array(256*3),c=new THREE.Color();for(let i=0;i<256;i++){terrainColor(-2.6+i*(15.2/255),0,c);const hex=c.getHex();lut[i*3]=hex>>16&255;lut[i*3+1]=hex>>8&255;lut[i*3+2]=hex&255}return lut})();
function buildMapTexture(){ // painted in small time slices so loading never stalls
 const ctx=mapTerrain.getContext('2d'),W=MAP_RES,S=W+2,hts=new Float32Array(S*S),img=ctx.createImageData(W,W),d=img.data,half=MAP_SPAN/2,step=MAP_SPAN/W,lim2=PLAYABLE_EDGE*PLAYABLE_EDGE;
 const hrow=j=>{const z=-half+(j+.5)*step;for(let i=-1;i<=W;i++)hts[(j+1)*S+i+1]=terrainH(-half+(i+.5)*step,z)};
 hrow(-1);hrow(0);let j=0;
 function slice(){
  const t0=performance.now();
  while(j<W&&performance.now()-t0<8){
   hrow(j+1);const z=-half+(j+.5)*step;
   for(let i=0;i<W;i++){
    const o=(j+1)*S+i+1,h=hts[o];let r,g,b;
    if(h<WATER_Y){const dep=Math.min(1,(WATER_Y-h)/2.2);r=70-dep*45;g=150-dep*60;b=205-dep*45}
    else{const k=Math.max(0,Math.min(255,((h+2.6)/15.2*255)|0))*3,sh=1+((hts[o-1]-hts[o+1])+(hts[o-S]-hts[o+S]))*.09,f=sh<.7?.7:sh>1.35?1.35:sh;r=mapRamp[k]*f;g=mapRamp[k+1]*f;b=mapRamp[k+2]*f}
    const x=-half+(i+.5)*step;if(h>=WATER_Y){const ik=DZT.ice(x,z);if(ik>0){r+=(238-r)*ik;g+=(246-g)*ik;b+=(255-b)*ik}}
    if(x*x+z*z>lim2){r*=.42;g*=.45;b*=.55}
    const q=(j*W+i)*4;d[q]=r;d[q+1]=g;d[q+2]=b;d[q+3]=255;
   }
   j++;
  }
  if(j<W){setTimeout(slice,0);return}
  ctx.putImageData(img,0,0);
  ctx.strokeStyle='rgba(226,204,152,.95)';ctx.lineWidth=2.4;ctx.lineCap='round';ctx.beginPath();
  for(const r of roads)if(r.kind!=='i'&&r.kind!=='r'){ctx.moveTo((r.ax+half)*MAP_K,(r.az+half)*MAP_K);ctx.lineTo((r.bx+half)*MAP_K,(r.bz+half)*MAP_K)}ctx.stroke();
  ctx.strokeStyle='rgba(120,200,255,.95)';ctx.beginPath();for(const r of roads)if(r.kind==='i'){ctx.moveTo((r.ax+half)*MAP_K,(r.az+half)*MAP_K);ctx.lineTo((r.bx+half)*MAP_K,(r.bz+half)*MAP_K)}ctx.stroke();
  if(RAIL){ctx.strokeStyle='rgba(240,240,245,.95)';ctx.lineWidth=2;ctx.setLineDash([6,4]);ctx.beginPath();for(let i=0;i<=RAIL.N;i+=3){const p=RAIL.P[i%RAIL.N],x=(p[0]+half)*MAP_K,y=(p[1]+half)*MAP_K;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)}ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#ff9d2e';for(const st of RAIL.stations)ctx.fillRect((st.x+half)*MAP_K-3,(st.z+half)*MAP_K-3,6,6)}
  ctx.fillStyle='#7a4c2e';for(const [hx,hz] of HUT_SITES)ctx.fillRect((hx+half)*MAP_K-1.5,(hz+half)*MAP_K-1.5,3,3);
  mapReady=true;
 }
 slice();
}
setTimeout(buildMapTexture,50);
const MM_HALF=150,RADAR_WALK=70,RADAR_RUN=105,PING_MS=3200,remainSubEl=document.querySelector('#remainSub');
// Enemies only show on the radar when they are close, running nearby, or have just fired a shot.
function drawEnemyMarks(c,ax,cx,cz,ox,oy,now,dotR){
 const px=player.pos.x,pz=player.pos.z;
 const one=(x,z,run,pt,pX,pZ)=>{
  const d=Math.hypot(x-px,z-pz);
  if(d<RADAR_WALK||(run&&d<RADAR_RUN)){c.fillStyle=d>=RADAR_WALK?'#ffb066':'#ff5d5d';c.beginPath();c.arc(ax*(x-cx)+ox,ax*(z-cz)+oy,dotR,0,6.2832);c.fill()}
  if(pt&&now-pt<PING_MS){const age=(now-pt)/PING_MS;c.strokeStyle='rgba(255,107,107,'+(1-age).toFixed(2)+')';c.lineWidth=2;c.beginPath();c.arc(ax*(pX-cx)+ox,ax*(pZ-cz)+oy,dotR+3+age*12,0,6.2832);c.stroke()}
 };
 if(MP.active){for(const r of MP.players.values())one(r.x,r.z,(r.flags&2)>0,r.pingT,r.pingX,r.pingZ)}
 else for(const b of bots)if(b.alive&&!(b.holdT>0))one(b.pos.x,b.pos.z,!!b.sprintNow,b.pingT,b.pingX,b.pingZ);
}
function drawYouMarker(c,x,y,s){
 c.save();c.translate(x,y);
 if(player.dead){c.fillStyle='#fff';c.beginPath();c.arc(0,0,4*s,0,6.2832);c.fill()}
 else{c.rotate(camYaw);c.beginPath();c.moveTo(0,-8*s);c.lineTo(5.5*s,6*s);c.lineTo(0,3*s);c.lineTo(-5.5*s,6*s);c.closePath();c.fillStyle='#fff';c.fill();c.lineWidth=1.5;c.strokeStyle='#04121c';c.stroke()}
 c.restore();
}
function shadeOutsideZone(c,zx,zy,zr,W){c.save();c.beginPath();c.rect(0,0,W,W);c.arc(zx,zy,zr,0,6.2832);c.fillStyle='rgba(40,90,230,.30)';c.fill('evenodd');c.restore();c.strokeStyle='#70e8ff';c.lineWidth=2.5;c.beginPath();c.arc(zx,zy,zr,0,6.2832);c.stroke()}
function drawMinimap(){
 const c=mctx,W=304,half=W/2,now=performance.now(),sc=W/(2*MM_HALF),px=player.pos.x,pz=player.pos.z;
 c.fillStyle='#0b1e2b';c.fillRect(0,0,W,W);
 if(mapReady){const sw=2*MM_HALF*MAP_K;c.imageSmoothingEnabled=true;c.drawImage(mapTerrain,(px+MAP_SPAN/2)*MAP_K-sw/2,(pz+MAP_SPAN/2)*MAP_K-sw/2,sw,sw,0,0,W,W)}
 else{c.fillStyle='#9fb6c9';c.font='bold 13px sans-serif';c.textAlign='center';c.fillText('Drawing map…',half,half)}
 shadeOutsideZone(c,(zone.x-px)*sc+half,(zone.z-pz)*sc+half,zone.radius*sc,W);
 c.textAlign='center';c.font='bold 12px sans-serif';
 for(const t of PLACES){const x=(t.x-px)*sc+half,y=(t.z-pz)*sc+half;if(x<-30||x>W+30||y<-12||y>W+12)continue;c.fillStyle=t===CASTLE?'#9fe0ff':'#ffd37a';c.beginPath();c.arc(x,y,4,0,6.2832);c.fill();c.lineWidth=3;c.strokeStyle='#000b';c.strokeText(t.name,x,y-8);c.fillStyle='#fff';c.fillText(t.name,x,y-8)}
 if(RAIL&&!MP.active&&RT.cars[1]){const tx=(RT.cars[1].position.x-px)*sc+half,ty=(RT.cars[1].position.z-pz)*sc+half;if(tx>0&&tx<W&&ty>0&&ty<W){c.fillStyle='#ff9d2e';c.fillRect(tx-4,ty-4,8,8);c.strokeStyle='#fff';c.lineWidth=1.5;c.strokeRect(tx-4,ty-4,8,8)}}
 drawEnemyMarks(c,sc,px,pz,half,half,now,4.5);
 drawYouMarker(c,half,half,1.25);
 c.fillStyle='#fff';c.font='bold 13px sans-serif';c.fillText('N',half,16);
 if(mapOpen)drawBigMap();
}
const mapOverlayEl=document.querySelector('#mapOverlay'),bigCtx=document.querySelector('#bigMap').getContext('2d');
function drawBigMap(){
 const c=bigCtx,W=760,k=W/MAP_SPAN,h=W/2,now=performance.now();
 c.fillStyle='#071523';c.fillRect(0,0,W,W);if(mapReady)c.drawImage(mapTerrain,0,0,W,W);
 shadeOutsideZone(c,zone.x*k+h,zone.z*k+h,zone.radius*k,W);
 c.textAlign='center';c.font='italic bold 12px sans-serif';
 for(const l of DZT.LAKES){const x=l.x*k+h,y=l.z*k+h;c.lineWidth=3;c.strokeStyle='#0008';c.strokeText(l.name,x,y+4);c.fillStyle='#d4efff';c.fillText(l.name,x,y+4)}
 c.font='bold 15px sans-serif';
 for(const t of PLACES){const x=t.x*k+h,y=t.z*k+h;c.fillStyle=t===CASTLE?'#9fe0ff':'#ffd37a';c.beginPath();c.arc(x,y,5,0,6.2832);c.fill();c.lineWidth=4;c.strokeStyle='#000c';c.strokeText(t.name,x,y-10);c.fillStyle='#fff';c.fillText(t.name,x,y-10)}
 if(RAIL&&!MP.active&&RT.cars[1]){const tx=RT.cars[1].position.x*k+h,ty=RT.cars[1].position.z*k+h;c.fillStyle='#ff9d2e';c.fillRect(tx-6,ty-6,12,12);c.strokeStyle='#fff';c.lineWidth=2;c.strokeRect(tx-6,ty-6,12,12);c.font='bold 11px sans-serif';c.fillStyle='#fff';c.fillText('TRAIN',tx,ty-10)}
 drawEnemyMarks(c,k,0,0,h,h,now,4);
 drawYouMarker(c,player.pos.x*k+h,player.pos.z*k+h,1.4);
}
function toggleMap(force){mapOpen=force===undefined?!mapOpen:force;mapOverlayEl.classList.toggle('show',mapOpen);if(mapOpen)drawBigMap()}
minimap.addEventListener('click',()=>{if(started&&!gameOver)toggleMap()});mapOverlayEl.addEventListener('click',()=>toggleMap(false));
document.addEventListener('keydown',e=>{if(e.target&&e.target.tagName==='INPUT')return;const k=e.key.toLowerCase();if(k==='m'&&started&&!gameOver&&!settingsOpen)toggleMap();else if(k==='escape'&&mapOpen)toggleMap(false)});
function updateTownBanner(){let t=null;for(const q of PLACES){if(Math.hypot(player.pos.x-q.x,player.pos.z-q.z)<q.r){t=q;break}}if(t!==curTown){curTown=t;if(t&&!player.dead)showToast((t===CASTLE?'❄ ':'📍 ')+t.name.toUpperCase())}}
// ---------- kill feed + spectating ----------
const killfeedEl=document.querySelector('#killfeed'),specNameEl=document.querySelector('#specName');
function killFeed(killer,victim,kind){
 const row=document.createElement('div');row.className='kfRow'+(kind==='kill'?' kfMine':kind==='death'?' kfDeath':'');
 row.innerHTML=(killer?'<b>'+mpEsc(killer)+'</b><i>⌖</i>':'<i>🌀</i>')+'<span>'+mpEsc(victim)+'</span>';
 killfeedEl.appendChild(row);while(killfeedEl.children.length>5)killfeedEl.firstChild.remove();
 setTimeout(()=>row.classList.add('kfOut'),5200);setTimeout(()=>row.remove(),5800);
}
const spec={cur:null};
function specList(){const out=[];if(MP.active){for(const r of MP.players.values())out.push(r)}else for(const b of bots)if(b.alive)out.push(b);return out}
function specValid(o){return !!o&&(MP.active?MP.players.get(o.id)===o:o.alive)}
function specCycle(d){const list=specList();if(!list.length){spec.cur=null;specNameEl.textContent='—';return}let i=list.indexOf(spec.cur);i=i<0?0:(i+d+list.length)%list.length;spec.cur=list[i];specNameEl.textContent=spec.cur.name||'Player'}
function enterSpectate(){
 player.dead=true;player.health=0;player.shield=0;player.group.visible=false;if(fpWeapon)fpWeapon.visible=false;fireHeld=false;
 document.body.classList.add('spectating');
 let best=null,bd=1e9;for(const o of specList()){const q=o.pos||o,dd=Math.hypot(q.x-player.pos.x,q.z-player.pos.z);if(dd<bd){bd=dd;best=o}}
 spec.cur=best;specNameEl.textContent=best?best.name||'Player':'—';
}
function specUpdate(dt){ // the (hidden) player body glides to whoever is being watched, so culling, shadows, audio and the minimap all follow them
 if(!specValid(spec.cur))specCycle(1);
 const o=spec.cur;if(!o)return;const q=o.pos||o,k=Math.min(1,dt*9);
 player.pos.x+=(q.x-player.pos.x)*k;player.pos.z+=(q.z-player.pos.z)*k;player.pos.y=terrainH(player.pos.x,player.pos.z);
}
function playerDiedSolo(){
 let left=0,last=null;for(const b of bots)if(b.alive){left++;last=b}
 player.place=left+1;const by=player.lastHitBy||'';
 player.deathMsg='You finished <b>#'+player.place+'</b> of '+(bots.length+1)+'.'+(by?'<br>Eliminated by '+mpEsc(by)+'.':'');
 killFeed(by&&by!=='the storm'?by:'','You','death');
 if(left<=1){endMatch(false,player.deathMsg+(last?'<br><b>'+last.name+'</b> won the match.':''));return}
 showToast('YOU WERE ELIMINATED — #'+player.place);enterSpectate();
}
function leaveSpectate(){const msg=MP.active?MP.deathMsg:player.deathMsg;endMatch(false,msg);if(MP.active&&MP.ws){try{MP.ws.close()}catch(e){}}}
document.querySelector('#specPrev').addEventListener('click',()=>specCycle(-1));document.querySelector('#specNext').addEventListener('click',()=>specCycle(1));document.querySelector('#specLeave').addEventListener('click',leaveSpectate);
function endMatch(won,msg){if(mapOpen)toggleMap(false);document.body.classList.remove('spectating');const earned=shopAward(won),wx=warAward(won),rk=ranked&&!MP.active?rankedAward(won):(MP.ranked&&MP.rankRes?rankMpText(MP.rankRes):'');gameOver=true;started=false;document.body.classList.remove('mobile-playing');document.querySelector('#mobileControls').style.display='none';document.exitPointerLock?.();overlay.style.display='grid';document.querySelector('.eyebrow').textContent=won?'CHAMPION':'MATCH OVER';document.querySelector('h1').innerHTML=won?'VICTORY<br><span>ROYALE</span>':'GAME<br><span>OVER</span>';subtitle.innerHTML=(msg||(won?'You survived the drop and cleared the arena.':'The arena got the better of you this time.'))+'<br><b>Eliminations: '+player.kills+'</b><br><b>+'+earned+' coins</b> · total '+shop.coins+rk+wx;startBtn.textContent='PLAY AGAIN';startBtn.style.display='inline-block';rankedBtn.style.display='none';mpBtn.style.display='none';rankedMpBtn.style.display='none';mpName.style.display='none';document.getElementById('mpRoom').style.display='none';mpLobby.style.display='none';shopBtn.style.display='none';warBtn.style.display='none';}

// ======================= SKIN SHOP =======================
// Coins are earned by playing and saved in this browser (localStorage). Skins are cosmetic only.
// There is no real-money payment here; coins and unlocks are stored client-side, so they are NOT cheat-proof.
const SKIN_PRICES=[0,150,150,200,250,300,200,350,300,400,450,500,450,500,600,550,650,600,700,800,900,700,600,450,250,350,200,550,300,800,400,650,1000]; // index = SKINS index
const rarityOf=p=>p===0?['DEFAULT','#9fb6c9']:p<=250?['COMMON','#9fb6c9']:p<=450?['RARE','#4fc3ff']:p<=650?['EPIC','#c27bff']:['LEGENDARY','#ffc247'];
const shop={coins:250,owned:new Set([0]),equipped:0}; // new players start with 250 coins
try{
 const c=localStorage.getItem('dropzoneCoins');if(c!==null&&Number.isFinite(Number(c)))shop.coins=Math.max(0,Math.floor(Number(c)));
 const o=JSON.parse(localStorage.getItem('dropzoneOwned')||'[]');if(Array.isArray(o))for(const i of o)if(Number.isInteger(i)&&i>=0&&i<SKINS.length)shop.owned.add(i);
 const e=Number(localStorage.getItem('dropzoneSkin'));if(Number.isInteger(e)&&shop.owned.has(e))shop.equipped=e;
}catch(err){}
function shopSave(){try{localStorage.setItem('dropzoneCoins',String(shop.coins));localStorage.setItem('dropzoneOwned',JSON.stringify([...shop.owned]));localStorage.setItem('dropzoneSkin',String(shop.equipped))}catch(e){}}
shopSave();
const warBtn=document.querySelector('#warBtn'),shopBtn=document.querySelector('#shopBtn'),shopBadge=document.querySelector('#shopBadge'),shopPanel=document.querySelector('#shopPanel'),shopCoins=document.querySelector('#shopCoins'),skinGrid=document.querySelector('#skinGrid'),shopMsg=document.querySelector('#shopMsg');
const MAX_COINS_PER_MATCH=100;
function shopAward(won){const earned=Math.min(MAX_COINS_PER_MATCH,20+player.kills*10+(won?100:0));shop.coins+=earned;shopSave();shopBadge.textContent=shop.coins;return earned}
const hexCss=n=>'#'+n.toString(16).padStart(6,'0');
function drawSkinPreview(cv,p){
 const x=cv.getContext('2d'),W=cv.width,H=cv.height;
 const g=x.createRadialGradient(W/2,H*.45,4,W/2,H*.45,H*.65);g.addColorStop(0,hexCss(p.accent)+'55');g.addColorStop(1,'#0000');x.fillStyle=g;x.fillRect(0,0,W,H);
 x.fillStyle='#0006';x.beginPath();x.ellipse(W/2,H-12,26,6,0,0,Math.PI*2);x.fill();
 x.fillStyle=hexCss(p.pants);x.fillRect(33,84,13,28);x.fillRect(50,84,13,28);
 x.fillStyle='#17212b';x.fillRect(31,109,17,8);x.fillRect(48,109,17,8);
 x.fillStyle=hexCss(p.suit);x.fillRect(19,50,10,32);x.fillRect(67,50,10,32);x.beginPath();x.roundRect(27,46,42,42,8);x.fill();
 x.fillStyle=hexCss(p.gear);x.fillRect(27,80,42,8);
 x.fillStyle=hexCss(p.armor);x.beginPath();x.roundRect(34,52,28,20,4);x.fill();
 x.fillStyle=hexCss(p.accent);x.fillRect(46,54,4,16);x.beginPath();x.arc(24,50,6,0,Math.PI*2);x.arc(72,50,6,0,Math.PI*2);x.fill();
 x.fillStyle='#29374799';x.fillRect(24,62,48,6);
 x.fillStyle=hexCss(p.skin);x.beginPath();x.arc(W/2,32,12,0,Math.PI*2);x.fill();
 x.fillStyle=hexCss(p.helmet);x.beginPath();x.arc(W/2,31,14,Math.PI,0);x.fill();
 x.fillStyle='#102b3b';x.fillRect(W/2-10,31,20,5);
 x.fillStyle=hexCss(p.accent);x.fillRect(W/2-2,14,4,8);
}
function shopMessage(t,ok=true){shopMsg.textContent=t;shopMsg.style.color=ok?'#8defff':'#ff9b9b'}
function renderShop(){
 shopCoins.textContent=shop.coins;shopBadge.textContent=shop.coins;skinGrid.textContent='';
 SKINS.forEach((p,i)=>{
  const price=SKIN_PRICES[i]??500,[rar,col]=rarityOf(price),owned=shop.owned.has(i),eq=shop.equipped===i;
  const card=document.createElement('div');card.className='skinCard'+(eq?' equipped':'');
  const cv=document.createElement('canvas');cv.width=96;cv.height=128;drawSkinPreview(cv,p);
  const name=document.createElement('div');name.className='skinName';name.textContent=p.name;
  const tag=document.createElement('div');tag.className='skinRarity';tag.textContent=rar;tag.style.color=col;
  const btn=document.createElement('button');btn.type='button';btn.className='skinBtn';
  if(eq){btn.textContent='EQUIPPED';btn.classList.add('equipped');btn.disabled=true}
  else if(owned){btn.textContent='EQUIP';btn.classList.add('owned');btn.addEventListener('click',()=>shopEquip(i))}
  else{btn.textContent='🪙 '+price;btn.classList.add('buy');if(shop.coins<price)btn.classList.add('locked');btn.addEventListener('click',()=>shopBuy(i))}
  card.append(cv,name,tag,btn);skinGrid.appendChild(card);
 });
}
function shopEquip(i){if(!shop.owned.has(i))return;shop.equipped=i;setPlayerSkin(i);shopSave();shopMessage('Equipped '+SKINS[i].name+'.');renderShop()}
function shopBuy(i){
 const price=SKIN_PRICES[i]??500;
 if(shop.owned.has(i))return shopEquip(i);
 if(shop.coins<price){shopMessage('Not enough coins: you need '+(price-shop.coins)+' more. Play a match to earn some.',false);return}
 shop.coins-=price;shop.owned.add(i);shop.equipped=i;setPlayerSkin(i);shopSave();shopMessage('Unlocked and equipped '+SKINS[i].name+'!');renderShop();
}
function closeShop(){shopPanel.style.display='none'}

// ======================= WARPASS (battle pass) =======================
// Buy it once you have reached 1000 ranked points (solo or online ladder; the points are NOT spent). Then every match earns War XP
// (ranked matches earn 1.5x). Each of the 20 tiers needs 100 XP and has a reward you claim yourself: coins and two exclusive-feel skins.
const WAR_COST_RP=1000,WAR_TIERS=20,WAR_XP_PER_TIER=100;
const WAR_REWARDS=Array.from({length:WAR_TIERS},(_,i)=>{const t=i+1;if(t===10)return{skin:10};if(t===20)return{skin:19};return{coins:t%5===0?200:60+Math.floor(t/5)*10}});
const war={owned:false,xp:0,claimed:new Set()};
try{war.owned=localStorage.getItem('dropzoneWarpass')==='1';war.xp=Math.max(0,parseInt(localStorage.getItem('dropzoneWarXp')||'0',10)||0);const c=JSON.parse(localStorage.getItem('dropzoneWarClaimed')||'[]');if(Array.isArray(c))for(const t of c)if(Number.isInteger(t)&&t>=1&&t<=WAR_TIERS)war.claimed.add(t)}catch(e){}
function warSave(){try{localStorage.setItem('dropzoneWarpass',war.owned?'1':'0');localStorage.setItem('dropzoneWarXp',String(war.xp));localStorage.setItem('dropzoneWarClaimed',JSON.stringify([...war.claimed]))}catch(e){}}
const warPanel=document.querySelector('#warPanel'),warBody=document.querySelector('#warBody'),warMsg=document.querySelector('#warMsg');
const warRP=()=>Math.max(SOC.rp|0,rankRP|0),warTier=()=>Math.min(WAR_TIERS,Math.floor(war.xp/WAR_XP_PER_TIER));
function warRefreshBtn(){warBtn.textContent=war.owned?'⚔ WARPASS · TIER '+warTier():'⚔ WARPASS · 🔒'}
function warAward(won){ // War XP after a match (only for owners): 30 + 10 per elimination + 100 for a win, x1.5 in ranked
 if(!war.owned)return '';
 const rankedMatch=MP.active?!!MP.ranked:!!ranked,xp=Math.round((30+player.kills*10+(won?100:0))*(rankedMatch?1.5:1)),before=warTier();
 war.xp=Math.min(WAR_TIERS*WAR_XP_PER_TIER,war.xp+xp);warSave();warRefreshBtn();
 const after=warTier();return '<br><b>WarPass: +'+xp+' XP</b>'+(after>before?' · reached tier '+after+'! Claim it in WARPASS':'')}
function warMessage(t,ok=true){warMsg.textContent=t;warMsg.style.color=ok?'#7dffb0':'#ffb36b'}
function warClaim(t){
 if(!war.owned||war.claimed.has(t)||t>warTier())return false;
 const r=WAR_REWARDS[t-1];war.claimed.add(t);
 if(r.skin!==undefined&&!shop.owned.has(r.skin)){shop.owned.add(r.skin)}else if(r.skin!==undefined)shop.coins+=300;else shop.coins+=r.coins;
 shopSave();warSave();shopBadge.textContent=shop.coins;return true}
function warRender(){
 warRefreshBtn();
 if(!war.owned){
  const rp=warRP(),ok=rp>=WAR_COST_RP,pct=Math.min(100,Math.round(rp/WAR_COST_RP*100));
  warBody.innerHTML='<p class="shopHint">The WarPass is a battle pass with <b>'+WAR_TIERS+' reward tiers</b> (coins and two skins). Earn War XP from every match, <b>1.5x in ranked</b>.</p>'
   +'<div class="warLock"><div class="warLockTop"><b>'+(ok?'UNLOCKED: READY TO BUY':'LOCKED')+'</b><span>'+rp+' / '+WAR_COST_RP+' RANKED POINTS</span></div><div class="bar"><div class="fill blue" style="width:'+pct+'%"></div></div>'
   +'<p class="shopHint">Your points count from RANKED ONLINE or RANKED VS BOTS (whichever is higher). Buying does not spend them.</p>'
   +'<button class="doneSettings" id="warBuy"'+(ok?'':' disabled')+'>'+(ok?'BUY WARPASS':'NEED '+(WAR_COST_RP-rp)+' MORE RANKED POINTS')+'</button></div>'
   +'<div class="warGrid warPreview">'+WAR_REWARDS.map((r,i)=>warCell(i+1,false)).join('')+'</div>';
  const b=document.querySelector('#warBuy');if(b)b.addEventListener('click',()=>{if(warRP()<WAR_COST_RP)return;war.owned=true;warSave();warMessage('WarPass unlocked! Play matches to earn War XP.');warRender()});
  return}
 const t=warTier(),into=t>=WAR_TIERS?WAR_XP_PER_TIER:war.xp%WAR_XP_PER_TIER,can=[];for(let i=1;i<=t;i++)if(!war.claimed.has(i))can.push(i);
 warBody.innerHTML='<div class="warTop"><div><b class="warTier">TIER '+t+'</b><span> / '+WAR_TIERS+'</span></div><span>'+(t>=WAR_TIERS?'MAX TIER':into+' / '+WAR_XP_PER_TIER+' XP to next')+'</span></div>'
  +'<div class="bar"><div class="fill blue" style="width:'+Math.round(into/WAR_XP_PER_TIER*100)+'%"></div></div>'
  +'<button class="doneSettings" id="warClaimAll"'+(can.length?'':' disabled')+'>'+(can.length?'CLAIM ALL ('+can.length+')':'NOTHING TO CLAIM')+'</button>'
  +'<div class="warGrid">'+WAR_REWARDS.map((r,i)=>warCell(i+1,true)).join('')+'</div>';
 document.querySelector('#warClaimAll').addEventListener('click',()=>{let n=0;for(const x of can)if(warClaim(x))n++;warMessage(n?'Claimed '+n+' reward'+(n>1?'s':'')+'.':'');warRender()});
 for(const b of warBody.querySelectorAll('[data-claim]'))b.addEventListener('click',()=>{if(warClaim(Number(b.dataset.claim)))warMessage('Reward claimed!');warRender()})}
function warCell(t,owned){
 const r=WAR_REWARDS[t-1],reached=owned&&t<=warTier(),done=owned&&war.claimed.has(t);
 const label=r.skin!==undefined?'🎖 '+SKINS[r.skin].name:'🪙 '+r.coins;
 return '<div class="warCell'+(reached?' reached':'')+(done?' done':'')+'"><small>TIER '+t+'</small><b>'+label+'</b>'+(owned?(done?'<em>CLAIMED</em>':reached?'<button data-claim="'+t+'">CLAIM</button>':'<em>🔒</em>'):'')+'</div>'}
function closeWar(){warPanel.style.display='none'}
warBtn.addEventListener('click',()=>{warMessage('');warRender();warPanel.style.display='grid'});
document.querySelector('#closeWar').addEventListener('click',closeWar);document.querySelector('#doneWar').addEventListener('click',closeWar);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&warPanel.style.display==='grid')closeWar()});
warRefreshBtn();

shopBtn.addEventListener('click',()=>{shopMessage('');renderShop();shopPanel.style.display='grid'});
document.querySelector('#closeShop').addEventListener('click',closeShop);document.querySelector('#doneShop').addEventListener('click',closeShop);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&shopPanel.style.display==='grid')closeShop()});
shopBadge.textContent=shop.coins;
if(shop.equipped!==0)setPlayerSkin(shop.equipped);

// ======================= MULTIPLAYER =======================
// Online mode talks to server.js over a WebSocket at /ws on the same host that served this page.
// The server owns health, damage, kills, the storm and pickups; this client sends its movement and
// shots, draws the other players, and reports when a remote bullet hits the local player.
// If the page is hosted somewhere that cannot run server.js (Vercel, Netlify, GitHub Pages...), put the address of
// your separately hosted game server here, e.g. 'wss://dropzone-royale.onrender.com/ws'. Leave '' when server.js serves the page.
const MP_SERVER_URL='wss://chatgpt-fortnite.onrender.com/ws';
function mpServerUrl(){
 let url=MP_SERVER_URL;
 try{const q=new URLSearchParams(location.search).get('server');if(q)url=q}catch(e){}
 if(url){if(!/^wss?:\/\//.test(url))url=(location.protocol==='https:'?'wss://':'ws://')+url;if(!/\/ws$/.test(url))url=url.replace(/\/$/,'')+'/ws';return url}
 return (location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws';
}
const MP={ws:null,serverV:1,active:false,me:0,players:new Map(),sid:0,sendTimer:0,zr:ZONE_START_RADIUS,aliveCount:1};
const rankedMpBtn=document.querySelector('#rankedMpBtn'),mpBtn=document.querySelector('#mpBtn'),mpName=document.querySelector('#mpName'),mpLobby=document.querySelector('#mpLobby'),mpStatus=document.querySelector('#mpStatus'),mpLeave=document.querySelector('#mpLeave');
const voteYes=document.querySelector('#voteYes'),voteNo=document.querySelector('#voteNo'),voteTally=document.querySelector('#voteTally');
try{mpName.value=localStorage.getItem('dropzoneName')||''}catch(e){}
const mpTmpOrigin=new THREE.Vector3(),mpTmpDir=new THREE.Vector3();
const mpR=v=>Math.round(v*100)/100;
const mpEsc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
function mpSend(obj){if(MP.ws&&MP.ws.readyState===1)MP.ws.send(JSON.stringify(obj))}
function mpSendShot(o,d){mpSend({t:'shoot',sid:++MP.sid,o:[mpR(o.x),mpR(o.y),mpR(o.z)],d:[Math.round(d.x*1000)/1000,Math.round(d.y*1000)/1000,Math.round(d.z*1000)/1000]})}
function mpReportHit(q){mpSend({t:'hit',s:q.sid,i:q.bi})}
function mpVoteUi(){voteYes.classList.toggle('is-on',MP.vote===true);voteNo.classList.toggle('is-on',MP.vote===false)}
function mpCastVote(v){MP.vote=MP.vote===v?null:v;mpSend({t:'vote',v:MP.vote});mpVoteUi()}
function mpVoteTally(m){voteTally.textContent='YES '+(m.yb|0)+' · NO '+(m.nb|0)+(m.bots?' · BOTS ON':'')}
voteYes.addEventListener('click',()=>mpCastVote(true));voteNo.addEventListener('click',()=>mpCastVote(false));
function mpShowMenu(){lobbyOthersClear();try{socRender()}catch(e){}mpLobby.style.display='none';mpLeave.textContent='LEAVE LOBBY';startBtn.style.display='inline-block';rankedBtn.style.display='block';mpBtn.style.display='block';rankedMpBtn.style.display='block';mpName.style.display='block';document.getElementById('mpRoom').style.display='block';shopBtn.style.display='block';warBtn.style.display='block'}
function mpFail(text){MP.ws=null;lobbyOthersClear();try{socRender()}catch(e){}mpStatus.textContent=text;mpLeave.textContent='BACK'}
function mpJoin(rk){
 if(MP.ws||started)return;
 rk=rk===true;MP.ranked=rk;MP.rankedPending=rk;MP.rankRes=null;
 if(rk&&!SOC.user){fpPanel.classList.add('open');socMsg('Ranked needs a username: claim one here first.',false);return}
 try{localStorage.setItem('dropzoneName',mpName.value)}catch(e){}
 startBtn.style.display='none';rankedBtn.style.display='none';mpBtn.style.display='none';rankedMpBtn.style.display='none';mpName.style.display='none';document.getElementById('mpRoom').style.display='none';shopBtn.style.display='none';warBtn.style.display='none';mpLobby.style.display='block';
 mpStatus.textContent=window.RoomNet?'Joining the room and finding a host…':'Connecting to server…';MP.vote=null;mpVoteUi();mpVoteTally({});
 const help=window.RoomNet?RoomNet.help||'Could not join the online room. Open the game from its claude.ai link while signed in to Claude (people need to be invited to the page to play together).':'Could not reach the multiplayer server. Locally: run "node server.js" and open http://localhost:8080. Online: the game server must run on a Node host (not Vercel) and MP_SERVER_URL in game.js must point to it.';
 const roomCode=(document.getElementById('mpRoom')||{}).value||'';
 if(!window.RoomNet&&!MP_SERVER_URL&&(location.protocol==='file:'||!location.host)){mpFail(help);return}
 let ws;
 try{ws=window.RoomNet?RoomNet.connect(roomCode):new WebSocket(mpServerUrl())}catch(e){mpFail(help);return}
 MP.roomCode=roomCode;if(window.RoomNet){RoomNet.lastError='';const tick=setInterval(()=>{if(MP.ws!==ws||ws.readyState!==0){clearInterval(tick);return}const st=RoomNet.state(roomCode);if(st&&st!=='failed')mpStatus.textContent=st},500)}
 MP.ws=ws;try{socRender()}catch(e){}let opened=false;
 ws.onopen=()=>{opened=true;mpStatus.textContent='Connected. Joining lobby…';if(rk)return; // ranked waits for the server hello so an old server is detected first
  if(SOC.user)mpSend({t:'auth',name:SOC.user,token:socToken()});mpSend({t:'queue',name:mpName.value,skin:shop.equipped})};
 ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch(err){return}mpHandle(m)};
 ws.onerror=()=>{};
 ws.onclose=()=>{
  if(MP.ws!==ws)return; // we closed it ourselves (leave / match end)
  MP.ws=null;
  if(MP.active&&!gameOver)endMatch(false,'Lost connection to the server.');
  else if(!MP.active){mpFail(opened?'Disconnected from the server.':help);if(window.RoomNet&&RoomNet.lastError)mpStatus.textContent+=' (Reason: '+RoomNet.lastError+')'}
 };
}
mpBtn.addEventListener('click',()=>mpJoin(false));
rankedMpBtn.addEventListener('click',()=>mpJoin(true));
mpLeave.addEventListener('click',()=>{const ws=MP.ws;if(ws){MP.ws=null;try{ws.send(JSON.stringify({t:'leave'}))}catch(e){}try{ws.close()}catch(e){}}mpShowMenu()});
function mpMakeTag(name){
 const c=document.createElement('canvas');c.width=256;c.height=64;const x=c.getContext('2d');
 x.font='bold 30px system-ui,Arial,sans-serif';x.textAlign='center';x.textBaseline='middle';x.lineWidth=6;x.strokeStyle='rgba(0,0,0,.75)';x.strokeText(name,128,32);x.fillStyle='#fff';x.fillText(name,128,32);
 const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;
 const s=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthTest:false,depthWrite:false}));s.scale.set(3.6,.9,1);s.renderOrder=20;return s;
}
function mpRemoveRemote(r){scene.remove(r.group);r.group.traverse(o=>{if(o.isSprite){o.material.map?.dispose();o.material.dispose()}})}
function mpStart(m){
 lobbyOthersClear();matchBegun=false;
 MP.me=m.me;MP.active=true;MP.sid=0;MP.sendTimer=0;MP.zr=ZONE_START_RADIUS;MP.aliveCount=m.players.length;MP.total=m.players.length;MP.deathMsg='';player.dead=false;player.place=0;
 for(const b of bots){b.alive=false;scene.remove(b.group)} // no AI bots online
 for(const r of MP.players.values())mpRemoveRemote(r);MP.players.clear();
 activeBulletCount=0;bulletBatch.count=0;
 for(const p of m.players){
  if(p.id===m.me){player.pos.set(p.x,0,p.z);if(MP.serverV>=9)mpSpawn=[p.x,p.z];if(p.skin!==player.group.userData.skinIndex)setPlayerSkin(p.skin);continue} // look exactly how the server (and everyone else) sees you
  const group=makeCharacter(true,p.skin);group.position.set(p.x,0,p.z);
  const tag=mpMakeTag(p.name);tag.position.y=3.35;group.add(tag);
  MP.players.set(p.id,{id:p.id,name:p.name,group,x:p.x,z:p.z,tx:p.x,tz:p.z,tyaw:0,flags:0,fire:0});
 }
 player.health=100;player.shield=50;player.ammo=player.maxAmmo;player.reload=0;player.kills=0;
 camYaw=Math.atan2(-player.pos.x,player.pos.z);camPitch=.12; // face the island centre
 player.group.position.set(player.pos.x,0,player.pos.z);camera.position.set(player.pos.x,3.9,player.pos.z);
 setZoneRadius(ZONE_START_RADIUS);
 mpLobby.style.display='none';
 startMatch();
 showToast('DROP IN — LAST ONE STANDING WINS');
}
function mpHandle(m){
 switch(m.t){
  case 'hello':MP.me=m.id;MP.serverV=m.v||1;
   if(MP.rankedPending){MP.rankedPending=false;
    if(MP.serverV<7){const w=MP.ws;MP.ws=null;try{w.close()}catch(e){}mpFail('Ranked online needs the newest server.js. Redeploy it, then try again.');break}
    mpSend({t:'auth',name:SOC.user,token:socToken()});mpSend({t:'queue',name:mpName.value,skin:shop.equipped,ranked:1})}
   break;
  case 'lobby_err':{const w=MP.ws;MP.ws=null;try{w.close()}catch(e){}mpFail(m.m||'Could not join the ranked lobby.');break}
  case 'rank':{MP.rankRes=m;SOC.rp=m.rp|0;rankedMpRefresh();if(gameOver)subtitle.innerHTML+=rankMpText(m);break}
  case 'lobby':{
   const when=(m.in>=0?'Match starts in <b>'+m.in+'s</b>':(m.rk?'Waiting for players (need '+m.min+' to start)':'Waiting for players (need '+m.min+' to start, or vote for bots)'))+(m.bots?'<br>Bots will fill the empty slots (up to '+m.fill+' total)':'');mpVoteTally(m);
   document.querySelector('#botVote').style.display=m.rk?'none':'';document.querySelector('.lobbyTitle').textContent=m.rk?'RANKED LOBBY':'ONLINE LOBBY';
   lobbyOthersSet(m.p);const fl=(m.p||[]).filter(p=>p.f).map(p=>mpEsc(p.n));
   mpStatus.innerHTML='<b>'+m.n+'</b> / '+m.max+' players in lobby<br>'+when+(fl.length?'<br><span style="color:#7dffb0">\u2605 Friends here: '+fl.join(', ')+'</span>':'')+(window.RoomNet?'<br><small style="color:#9fd8ff">'+RoomNet.hostLabel(MP.roomCode)+'</small>':'')+(MP.serverV<5?'<br><small style="color:#ffb36b">Redeploy server.js to see the other players in your lobby.</small>':'')+(MP.serverV<2?'<br><small style="color:#ffb36b">The game server is outdated: other players will not see your skin until server.js is redeployed.</small>':'');break}
  case 'start':mpStart(m);break;
  case 'snap':
   MP.zr=m.zr;MP.aliveCount=m.a;
   for(const e of m.p){const r=MP.players.get(e[0]);if(!r)continue;r.tx=e[1];r.tz=e[2];r.tyaw=e[3];r.flags=e[4]}
   break;
  case 'shot':{
   mpTmpOrigin.set(m.o[0],m.o[1],m.o[2]);mpTmpDir.set(m.d[0],m.d[1],m.d[2]);
   addBullet(mpTmpOrigin,mpTmpDir,'remote',0,null,m.s,m.i);sfxShotAt(m.o[0],m.o[2]);
   const r=MP.players.get(m.s);if(r){r.fire=1;r.pingT=performance.now();r.pingX=r.x;r.pingZ=r.z}break}
  case 'hp':
   if(m.hp<player.health||m.sh<player.shield){sfxHurt();player.hitReact=.7;damageFlash=.35;hud.damage.style.opacity='.9'}
   player.health=m.hp;player.shield=m.sh;break;
  case 'fix':player.pos.x=m.x;player.pos.z=m.z;break;
  case 'picked':{
   const p=pickups[m.i];
   if(p&&!p.taken){p.taken=true;scene.remove(p.group);
    if(p.pending){sfxPickup();if(p.type==='ammo'){player.ammo=Math.min(player.maxAmmo,player.ammo+12);showToast('AMMO +12')}else showToast(p.type==='health'?'HEALTH +28':'SHIELD +28')}}
   break}
  case 'kill':{
   MP.aliveCount=m.a;
   const r=MP.players.get(m.v);if(r){mpRemoveRemote(r);MP.players.delete(m.v)}
   killFeed(m.kn||'',m.vn,m.k===MP.me?'kill':m.v===MP.me?'death':'');
   if(m.v===MP.me){
    MP.deathMsg='You finished <b>#'+m.place+'</b> of '+m.total+'.'+(m.kn?'<br>Eliminated by '+mpEsc(m.kn)+'.':'');player.place=m.place;
    if(m.a>=2&&MP.serverV>=8&&!victoryPending){showToast('YOU WERE ELIMINATED — #'+m.place);enterSpectate()}else endMatch(false,MP.deathMsg);
   }
   else if(m.k===MP.me){player.kills++;sfxKill();showToast('ELIMINATED '+m.vn)}
   break}
  case 'end':{
   if(!gameOver){if(m.w===MP.me)startVictory('Victory Royale! You were the last one standing.');else endMatch(false,(MP.deathMsg?MP.deathMsg+'<br>':'')+(m.wn?'<b>'+mpEsc(m.wn)+'</b> won the match.':'The match has ended.'))}
   const ws=MP.ws;MP.ws=null;if(ws)try{ws.close()}catch(e){}
   break}
 }
}
function updateMultiplayer(dt){
 MP.sendTimer+=dt;
 if(MP.sendTimer>=1/15){
  MP.sendTimer=0;
  const yaw=Math.atan2(Math.sin(player.group.rotation.y),Math.cos(player.group.rotation.y)); // wrapped: the server clamps to +-50
  if(!player.dead)mpSend({t:'st',x:mpR(player.pos.x),z:mpR(player.pos.z),yaw:mpR(yaw),f:(player.moving?1:0)|(player.moving&&keys.shift?2:0)|(player.under?4:0)});
 }
 const k=1-Math.exp(-dt*14),lodFar=performanceMode?42:58,lodNear=performanceMode?34:48;
 for(const r of MP.players.values()){
  const g=r.group;
  r.x+=(r.tx-r.x)*k;r.z+=(r.tz-r.z)*k;{const ru=(r.flags&4)?1:0,ry=ru?BY:terrainH(r.x,r.z);g.userData.baseY=ry;g.position.set(r.x,ry,r.z);g.visible=!intro&&ru===(player.under?1:0)&&(!ru||bunkerOfZ(r.z)===myB)}
  g.rotation.y+=Math.atan2(Math.sin(r.tyaw-g.rotation.y),Math.cos(r.tyaw-g.rotation.y))*Math.min(1,dt*12);
  const dx=r.x-player.pos.x,dz=r.z-player.pos.z,d2=dx*dx+dz*dz;
  if(!g.userData.lowLod&&d2>lodFar*lodFar)setBotLOD(g,true);else if(g.userData.lowLod&&d2<lodNear*lodNear)setBotLOD(g,false);
  const moving=(r.flags&1)?1:0,sprint=(r.flags&2)?1:0,rig=g.userData.rig;
  rig.phase+=dt*(moving?(sprint?15.5:10.5):1.4);
  if(g.userData.lowLod)g.userData.lodParts.group.position.y=moving?Math.abs(Math.sin(rig.phase))*.035:0;
  else animateCharacter(g,dt,moving,sprint,r.fire,0,0,0);
  r.fire=Math.max(0,r.fire-dt*6);
 }
}

const fpsValueEl=document.querySelector('#fpsValue');
const worldTimeValue=document.querySelector('#worldTimeValue');
// A full in-game day/night cycle lasts six minutes. The match begins in daylight.
const DAY_CYCLE_SECONDS=360;
let dayCycleElapsed=0,shadowRefreshTimer=0,shadowsActive=true,worldLabelTimer=0;
const daySky=new THREE.Color(0x9ad8ec),nightSky=new THREE.Color(0x101a30);
const dayFog=new THREE.Color(0x9ad8ec),nightFog=new THREE.Color(0x17243a);
const dayHemisphere=new THREE.Color(0xdaf3ff),nightHemisphere=new THREE.Color(0x53678f);
const dayGroundLight=new THREE.Color(0x49634d),nightGroundLight=new THREE.Color(0x171e32);
const smooth01=v=>{v=THREE.MathUtils.clamp(v,0,1);return v*v*(3-2*v)};
function updateDayNight(dt){
 dayCycleElapsed+=dt;
 const phase=(.34+dayCycleElapsed/DAY_CYCLE_SECONDS)%1;
 const daylight=smooth01((phase-.16)/.14)*(1-smooth01((phase-.70)/.14));
 // Smoothly blend sky, fog, and ambient lighting so sunrise/sunset do not pop.
 scene.background.lerpColors(nightSky,daySky,daylight);
  scene.fog.color.lerpColors(nightFog,dayFog,daylight);
 hemisphere.color.lerpColors(nightHemisphere,dayHemisphere,daylight);
 hemisphere.groundColor.lerpColors(nightGroundLight,dayGroundLight,daylight);
 hemisphere.intensity=THREE.MathUtils.lerp(.52,2.15,daylight);
 sun.intensity=2.1*daylight;
 moon.intensity=.43*(1-daylight);
 // Move the sun from one horizon to the other; its target follows the player
 // so the local shadow area stays useful on the expanded island.
 const angle=phase*Math.PI*2-Math.PI/2;
 const sunHeight=Math.sin(angle);
 sun.target.position.set(player.pos.x,0,player.pos.z);
 sun.position.set(player.pos.x-Math.cos(angle)*122,player.pos.y+Math.max(18,sunHeight*112),player.pos.z+42);
 // Shadows stay "enabled" all the time so no shaders recompile at dusk/dawn. At night the
 // sun's intensity is 0 and the shadow map simply stops refreshing, so the shadow pass costs nothing.
 const wantShadows=daylight>.28;
 if(wantShadows!==shadowsActive){shadowsActive=wantShadows;if(wantShadows)shadowRefreshTimer=99;}
 // Shadow maps update about 7 times per second in daylight. This keeps moving
 // player shadows reasonably current without paying for a full shadow pass per frame.
 shadowRefreshTimer+=dt;
 if(wantShadows&&shadowRefreshTimer>=(performanceMode?.22:.14)){renderer.shadowMap.needsUpdate=true;sun.shadow.needsUpdate=true;shadowRefreshTimer=0;}
 worldLabelTimer+=dt;
 if(worldTimeValue&&worldLabelTimer>=.35){worldTimeValue.textContent=daylight>.22?'DAY':'NIGHT';worldTimeValue.dataset.period=daylight>.22?'day':'night';worldLabelTimer=0;}
}
let fpsFrameCount=0,fpsLastSample=performance.now();
// ---------- FRIENDS: accounts + friend list (needs server.js v4) ----------
const fpBtn=document.querySelector('#friendsBtn'),fpBadge=document.querySelector('#friendsBadge'),fpPanel=document.querySelector('#friendsPanel'),fpClaim=document.querySelector('#fpClaim'),fpUserInput=document.querySelector('#fpUserInput'),fpClaimBtn=document.querySelector('#fpClaimBtn'),fpMe=document.querySelector('#fpMe'),fpAdd=document.querySelector('#fpAdd'),fpAddInput=document.querySelector('#fpAddInput'),fpAddBtn=document.querySelector('#fpAddBtn'),fpMsg=document.querySelector('#fpMsg'),fpList=document.querySelector('#fpList');
const renameInput=document.querySelector('#renameInput'),renameBtn=document.querySelector('#renameBtn'),renameInfo=document.querySelector('#renameInfo'),renameMsg=document.querySelector('#renameMsg');
const USER_RE=/^[A-Za-z0-9_.-]{3,16}$/;
// last = time of the newest message from the server. The server re-sends the friend list every ~10 s, so silence for
// 30 s means the connection died without the browser noticing (sleep, Wi-Fi change, proxy timeout): we reconnect.
const SOC={rp:0,v:0,ws:null,ok:false,user:'',tag:'',store:'',data:null,pick:null,raw:'',last:0,retry:0,timer:0,old:false};
const SOC_STALE_MS=30000;
try{SOC.user=localStorage.getItem('dropzoneUser')||''}catch(e){}
function socToken(){let t='';try{t=localStorage.getItem('dropzoneToken')||''}catch(e){}if(!/^[0-9a-f]{32,64}$/.test(t)){const a=new Uint8Array(24);crypto.getRandomValues(a);t=[...a].map(b=>b.toString(16).padStart(2,'0')).join('');try{localStorage.setItem('dropzoneToken',t)}catch(e){}}return t}
function socMsg(text,ok){fpMsg.textContent=text||'';fpMsg.style.color=ok?'#7dffb0':'#ffb36b'}
function socConnect(){if(window.RoomNet)return; // online play runs in the room: no account server
 if(!SOC.user||SOC.ws)return;let ws;try{ws=new WebSocket(mpServerUrl())}catch(e){return}
 SOC.ws=ws;SOC.last=Date.now();SOC.raw='';
 ws.onopen=()=>{SOC.last=Date.now();ws.send(JSON.stringify({t:'auth',name:SOC.user,token:socToken(),soc:1}))};
 ws.onmessage=e=>{SOC.last=Date.now();let m;try{m=JSON.parse(e.data)}catch(err){return}if(m.t==='friends'){if(e.data===SOC.raw)return;SOC.raw=e.data} // identical refresh: nothing to redraw
  socHandle(m)};
 ws.onerror=()=>{};
 ws.onclose=()=>{if(SOC.ws!==ws)return;SOC.ws=null;SOC.ok=false;SOC.data=null;SOC.raw='';socRender();clearTimeout(SOC.timer);if(SOC.user&&!SOC.old)SOC.timer=setTimeout(socConnect,Math.min(30000,3000*(++SOC.retry)))};
}
function socDrop(){const w=SOC.ws;SOC.ws=null;SOC.ok=false;SOC.raw='';if(w){w.onopen=w.onmessage=w.onclose=w.onerror=null;try{w.close()}catch(e){}}}
function socRevive(){ // reconnect right away if the link is dead or silent (does nothing while it is healthy)
 if(!SOC.user||SOC.old)return;
 if(SOC.ws&&Date.now()-SOC.last<=SOC_STALE_MS)return;
 socDrop();clearTimeout(SOC.timer);SOC.data=null;socRender();socConnect();
}
setInterval(()=>{if(SOC.ws&&SOC.ok&&Date.now()-SOC.last>SOC_STALE_MS)socRevive()},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)socRevive()});
addEventListener('online',socRevive);
function socHandle(m){switch(m.t){
 case 'hello':SOC.v=m.v|0;if((m.v|0)<4){SOC.old=true;socDrop();socMsg('This game server is outdated: redeploy server.js to use friends.',false);socRender()}break;
 case 'auth_ok':{SOC.ok=true;SOC.retry=0;SOC.user=m.name||SOC.user;SOC.tag=m.tag||'';SOC.store=m.store||'';let seen=false;try{seen=localStorage.getItem('dropzoneSeen')==='1';localStorage.setItem('dropzoneSeen','1');localStorage.setItem('dropzoneUser',SOC.user);localStorage.setItem('dropzoneName',SOC.user)}catch(e){}mpName.value=SOC.user;mpName.readOnly=true;lobbyPlateUpdate();
  // a brand-new account for a browser that was signed in before: the server forgot the old one (or this browser lost its login token)
  if(m.fresh&&seen)socMsg('NEW ACCOUNT #'+SOC.tag+': the server no longer had your old account, so your friends were reset. Either the server lost its saved data (see the storage line above) or this browser lost its saved login.',false);else socMsg('',true);
  socRender();break}
 case 'auth_fail':{socMsg(m.r==='full'?'Too many new accounts right now. Try again later.':'Invalid username.',false);socDrop();SOC.user='';SOC.tag='';SOC.data=null;SOC.pick=null;try{localStorage.removeItem('dropzoneUser')}catch(e){}mpName.readOnly=false;socRender();break}
 case 'friends':SOC.data=m;SOC.rp=m.rp|0;socRender();break;
 case 'fpick':SOC.pick=m;socMsg('',true);socRender();break;
 case 'rename_res':renameMsg.textContent=m.m||'';renameMsg.style.color=m.ok?'#7dffb0':'#ffb36b';if(m.ok){SOC.user=m.name;try{localStorage.setItem('dropzoneUser',m.name);localStorage.setItem('dropzoneName',m.name)}catch(e){}mpName.value=m.name;lobbyPlateUpdate();renameInput.value='';socRender()}break;
 case 'invite':inviteShow(m);break;
 case 'invite_end':if(m.id===inviteFrom)inviteHide();break;
 case 'fmsg':socMsg(m.m,m.ok);break}}
// invite pop-up: a friend in the lobby asked you to join
let inviteFrom='',inviteRanked=false,inviteTimer=0;const inviteBox=document.querySelector('#inviteBox'),inviteText=document.querySelector('#inviteText');
function inviteHide(){inviteFrom='';clearTimeout(inviteTimer);inviteBox.classList.remove('show')}
function inviteShow(m){if(MP.ws||started)return;inviteFrom=m.id;inviteRanked=!!m.r;inviteText.innerHTML='<b>'+mpEsc(m.n)+'</b><i class="fpTag">#'+mpEsc(m.g)+'</i> invited you to their '+(m.r?'ranked ':'')+'lobby';inviteBox.classList.add('show');clearTimeout(inviteTimer);inviteTimer=setTimeout(inviteHide,60000)}
document.querySelector('#inviteJoin').addEventListener('click',()=>{inviteHide();fpPanel.classList.remove('open');friendJoinLobby(inviteRanked)});
document.querySelector('#inviteNo').addEventListener('click',inviteHide);
function socStoreLine(){ // where the server keeps friend lists: tells the player right away if saving is only temporary
 const t={remote:['#7dffb0','Saving: friends are stored in the online database.'],file:['#ffcf7a','Saving: friends are stored on the server disk only. On free hosts that disk is wiped when the server restarts or sleeps, which resets friends.'],'remote-down':['#ffb36b','Saving: the online database is unreachable, so friends are only stored temporarily. The server keeps retrying.']}[SOC.store];
 return t?'<div class="fpHint" style="color:'+t[0]+'">'+t[1]+'</div>':'';
}
function socRender(){
 const d=SOC.data,ok=SOC.ok;rankedMpRefresh();
 fpClaim.style.display=SOC.user?'none':'flex';
 fpMe.style.display=SOC.user?'block':'none';
 fpMe.innerHTML=SOC.user?(ok?'SIGNED IN AS <b>'+mpEsc(SOC.user)+'</b>'+(SOC.tag?'<i class="fpTag">#'+mpEsc(SOC.tag)+'</i>':'')+'<div class="fpHint">Other players may use the same name. Your #TAG tells you apart: friends can add you as '+mpEsc(SOC.user)+'#'+mpEsc(SOC.tag)+'.</div>'+socStoreLine():'CONNECTING AS <b>'+mpEsc(SOC.user)+'</b>…'):'';
 fpAdd.style.opacity=ok?1:.5;fpAddBtn.disabled=!ok;fpAddInput.disabled=!ok;
 const sl={match:'IN MATCH',rlobby:'IN RANKED LOBBY',lobby:'IN LOBBY',online:'ONLINE',offline:'OFFLINE'};
 const who=p=>mpEsc(p.n)+'<i class="fpTag">#'+mpEsc(p.g)+'</i>',btn=(a,id,t,x)=>'<button data-a="'+a+'" data-id="'+mpEsc(id)+'" title="'+t+'">'+x+'</button>';
 let h='';
 if(ok&&SOC.pick){ // several players use the name that was typed: show them all and let the player choose
  const pk=SOC.pick;
  h+='<div class="fpSec">SEVERAL PLAYERS USE “'+mpEsc(pk.q)+'”. CHOOSE ONE</div>'+pk.c.map(p=>'<div class="fpRow"><span class="fpDot s-'+p.s+'"></span><span class="fpName">'+who(p)+'</span><span class="fpStat">'+(p.rel==='friend'?'FRIEND':p.rel==='sent'?'REQUEST SENT':sl[p.s])+'</span><span class="fpAct">'+(p.rel?'':btn('fpick',p.id,'Send a friend request to this player','ADD'))+'</span></div>').join('')+'<div class="fpRow"><span class="fpName"></span><span class="fpAct"><button data-a="fpickcancel" data-id="">CANCEL</button></span></div>';
 }
 if(d&&ok){
  if(d.inc.length)h+='<div class="fpSec">REQUESTS</div>'+d.inc.map(p=>'<div class="fpRow"><span class="fpName">'+who(p)+'</span><span class="fpAct">'+btn('faccept',p.id,'Accept','✓')+btn('fdecline',p.id,'Decline','✕')+'</span></div>').join('');
  h+='<div class="fpSec">FRIENDS · '+d.list.filter(f=>f.s!=='offline').length+' ONLINE</div>';
  h+=d.list.length?d.list.map(f=>'<div class="fpRow"><span class="fpDot s-'+f.s+'"></span><span class="fpName">'+who(f)+'</span><span class="fpStat">'+sl[f.s]+'</span><span class="fpAct">'+((f.s==='lobby'||f.s==='rlobby')&&!MP.ws&&!started&&!gameOver?btn(f.s==='rlobby'?'fjoinr':'fjoin',f.id,'Join this lobby','JOIN'):'')+(f.s==='online'&&MP.ws&&!started&&SOC.v>=6&&!(MP.ranked&&SOC.v<7)?btn('finvite',f.id,'Invite to your lobby','INVITE'):'')+btn('fremove',f.id,'Remove','✕')+'</span></div>').join(''):'<div class="fpEmpty">No friends yet. Add someone by username above (online or offline). If several players share that name you can choose which one.</div>';
  if(d.out.length)h+='<div class="fpSec">SENT</div>'+d.out.map(p=>'<div class="fpRow"><span class="fpName">'+who(p)+'</span><span class="fpStat">PENDING</span><span class="fpAct">'+btn('fremove',p.id,'Cancel','✕')+'</span></div>').join('');
 }else if(!SOC.user)h+='<div class="fpEmpty">Pick a username so friends can find you. It is also your name in online matches. Other players can use the same name; your #TAG tells you apart.</div>';
 fpList.innerHTML=h;
 const online=d&&ok?d.list.filter(f=>f.s!=='offline').length:0,req=d&&ok?d.inc.length:0;
 fpBadge.textContent=req?String(req):online?String(online):'';fpBadge.className=req?'req':online?'on':'';
 const left=d&&ok?d.left:0,wait=ms=>{const h=Math.ceil(ms/3600000);return h>=24?Math.floor(h/24)+'d '+(h%24)+'h':h+'h'};
 renameInput.disabled=renameBtn.disabled=!ok||left<=0;
 renameInfo.textContent=!SOC.user?'Claim a username in the Friends panel first.':!ok||!d?'Connecting to the server…':left>0?'Name changes left this week: '+left+' of 3. Friends see your new name right away.':'No name changes left. The next one unlocks in '+wait(d.nextIn)+'.';
}
function socClaimUser(){const n=fpUserInput.value.trim();if(!USER_RE.test(n)){socMsg('Use 3–16 letters, numbers, _ . or -',false);return}socMsg('',true);clearTimeout(SOC.timer);socDrop();SOC.user=n;SOC.tag='';SOC.old=false;SOC.data=null;SOC.pick=null;socRender();socConnect()}
function socAdd(){const n=fpAddInput.value.trim();if(!n||!SOC.ok||!SOC.ws)return;SOC.pick=null;SOC.ws.send(JSON.stringify({t:'fadd',n}));fpAddInput.value='';socRender()}
fpBtn.addEventListener('click',()=>fpPanel.classList.toggle('open'));
document.querySelector('#closeFriends').addEventListener('click',()=>fpPanel.classList.remove('open'));
fpPanel.addEventListener('keydown',e=>e.stopPropagation());
fpClaimBtn.addEventListener('click',socClaimUser);fpUserInput.addEventListener('keydown',e=>{if(e.key==='Enter')socClaimUser()});
fpAddBtn.addEventListener('click',socAdd);fpAddInput.addEventListener('keydown',e=>{if(e.key==='Enter')socAdd()});
fpList.addEventListener('click',e=>{const b=e.target.closest('button[data-a]');if(!b)return;const a=b.dataset.a;
 if(a==='fpickcancel'){SOC.pick=null;socRender();return}
 if(a==='fjoin'||a==='fjoinr'){fpPanel.classList.remove('open');friendJoinLobby(a==='fjoinr');return}
 if(!SOC.ok||!SOC.ws)return;
 if(a==='fpick'){SOC.pick=null;socRender();SOC.ws.send(JSON.stringify({t:'fadd',id:b.dataset.id}));return}
 if(['faccept','fdecline','fremove','finvite'].includes(a))SOC.ws.send(JSON.stringify({t:a,id:b.dataset.id}))});
let renameArm=0;
function socRename(){const n=renameInput.value.trim();if(!SOC.ok||!SOC.ws)return;
 if(!USER_RE.test(n)){renameMsg.textContent='Use 3–16 letters, numbers, _ . or -';renameMsg.style.color='#ffb36b';return}
 if(!renameArm){renameArm=setTimeout(()=>{renameArm=0;renameBtn.textContent='CHANGE'},5000);renameBtn.textContent='CONFIRM';renameMsg.textContent='This uses 1 of your 3 weekly name changes. Press CONFIRM to continue.';renameMsg.style.color='#ffcf7a';return}
 clearTimeout(renameArm);renameArm=0;renameBtn.textContent='CHANGE';SOC.ws.send(JSON.stringify({t:'rename',name:n}))}
renameBtn.addEventListener('click',socRename);renameInput.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter')socRename()});
socRender();if(SOC.user)socConnect();

// ---------- 3D LOBBY: your fighter (with the equipped skin) on a stage behind the menu ----------
const lobbyScene=new THREE.Scene(),lobbyCam=new THREE.PerspectiveCamera(32,innerWidth/innerHeight,.1,80);
{const c=document.createElement('canvas');c.width=4;c.height=256;const x=c.getContext('2d'),g=x.createLinearGradient(0,0,0,256);g.addColorStop(0,'#0a2a42');g.addColorStop(.55,'#0b3b57');g.addColorStop(1,'#04101c');x.fillStyle=g;x.fillRect(0,0,4,256);const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;lobbyScene.background=t}
lobbyScene.add(new THREE.HemisphereLight(0xbfe9ff,0x0a1624,1.25));
const lobbyKeyLight=new THREE.DirectionalLight(0xffffff,2.3);lobbyKeyLight.position.set(3.5,5,5);lobbyScene.add(lobbyKeyLight);
const lobbyRimLight=new THREE.PointLight(0x54e6ff,70,16);lobbyRimLight.position.set(-3,2.8,-2.5);lobbyScene.add(lobbyRimLight);
{const stage=new THREE.Mesh(new THREE.CylinderGeometry(2.3,2.5,.28,48),new THREE.MeshStandardMaterial({color:0x10243a,roughness:.55,metalness:.4}));stage.position.y=-.14;lobbyScene.add(stage);
 const floor=new THREE.Mesh(new THREE.CircleGeometry(40,48),new THREE.MeshStandardMaterial({color:0x06121f,roughness:.9}));floor.rotation.x=-Math.PI/2;floor.position.y=-.3;lobbyScene.add(floor);
 const ring=new THREE.Mesh(new THREE.TorusGeometry(2.3,.045,12,72),new THREE.MeshBasicMaterial({color:0x54e6ff}));ring.rotation.x=Math.PI/2;ring.position.y=.01;lobbyScene.add(ring)}
const lobbyRing2=new THREE.Mesh(new THREE.TorusGeometry(3.3,.03,8,72),new THREE.MeshBasicMaterial({color:0x54e6ff,transparent:true,opacity:.35}));lobbyRing2.rotation.x=Math.PI/2;lobbyRing2.position.y=.01;lobbyScene.add(lobbyRing2);
const LOBBY_PARTS=90,lobbyPartPos=new Float32Array(LOBBY_PARTS*3),lobbyPartSpeed=new Float32Array(LOBBY_PARTS);
for(let i=0;i<LOBBY_PARTS;i++){const a=Math.random()*Math.PI*2,r=1+Math.random()*4.5;lobbyPartPos[i*3]=Math.sin(a)*r;lobbyPartPos[i*3+1]=Math.random()*5;lobbyPartPos[i*3+2]=Math.cos(a)*r;lobbyPartSpeed[i]=.15+Math.random()*.35}
const lobbyPartGeo=new THREE.BufferGeometry();lobbyPartGeo.setAttribute('position',new THREE.BufferAttribute(lobbyPartPos,3));
lobbyScene.add(new THREE.Points(lobbyPartGeo,new THREE.PointsMaterial({color:0x8defff,size:.06,transparent:true,opacity:.8,depthWrite:false})));
const lobbyNameEl=document.querySelector('#lobbyName'),lobbySkinNameEl=document.querySelector('#lobbySkinName');
let lobbyChar=null,lobbySkin=-1,lobbyOn=false,lobbyTime=0,lobbyDrag=0,lobbyDragging=false,lobbyLastX=0,lobbyLayoutKey='';

// ---------- First-person view ----------
// Settings toggle. ON: the camera sits at the character's eyes, the body is hidden and a rifle view model is drawn in front of
// the camera (it recoils, bobs and reloads with you). OFF: the original third-person camera behind the character.
const FP_EYE_HEIGHT=1.9; // camera height in first person (was 1.62); raise or lower to taste
let firstPerson=false,pitchMin=-.3,pitchMax=.78,fpWeapon=null,fpWeaponOwner=null;
try{firstPerson=localStorage.getItem('dropzoneFirstPerson')==='1'}catch(e){}
const fpToggle=document.querySelector('#firstPersonToggle'),fpStateEl=document.querySelector('#firstPersonState'),fpDescription=document.querySelector('#firstPersonDescription');
function applyFirstPerson(save=true){
 fpToggle.classList.toggle('is-on',firstPerson);fpToggle.setAttribute('aria-pressed',String(firstPerson));fpStateEl.textContent=firstPerson?'ON':'OFF';
 fpDescription.textContent=firstPerson?'First person is ON: you see through your character\u2019s eyes.':'First person is OFF: third-person camera behind your character.';
 pitchMin=firstPerson?-1.2:-.3;pitchMax=firstPerson?1.2:.78;camPitch=THREE.MathUtils.clamp(camPitch,pitchMin,pitchMax);
 camera.fov=firstPerson?78:68;camera.updateProjectionMatrix();
 if(!firstPerson){player.group.visible=true;if(fpWeapon)fpWeapon.visible=false}
 if(save){try{localStorage.setItem('dropzoneFirstPerson',firstPerson?'1':'0')}catch(e){}}
}
fpToggle.addEventListener('click',()=>{firstPerson=!firstPerson;applyFirstPerson()});
scene.add(camera); // lets the rifle view model be a child of the camera
function fpBuildWeapon(){
 if(fpWeapon)camera.remove(fpWeapon);
 const idx=player.group.userData.skinIndex||0;
 fpWeapon=createRifle(SKINS[idx].accent);fpWeapon.scale.setScalar(.55);
 fpWeapon.traverse(o=>{o.frustumCulled=false;o.castShadow=false;o.receiveShadow=false});
 camera.add(fpWeapon);fpWeaponOwner=player.group;
}
// Returns true when it positioned the camera itself (first person); false lets the normal third-person code run.
function firstPersonUpdate(dt){
 if(fpWeaponOwner!==player.group)fpBuildWeapon();
 fpWeapon.visible=firstPerson;
 if(!firstPerson)return false;
 player.group.visible=false;
 const rig=player.group.userData.rig,mv=rig.moveBlend;
 const bob=Math.abs(Math.sin(rig.phase))*.045*mv;
 camera.position.set(player.pos.x+Math.sin(camYaw)*.14,player.pos.y+FP_EYE_HEIGHT+bob,player.pos.z-Math.cos(camYaw)*.14);
 camera.lookAt(cameraTargetScratch.copy(camera.position).add(cameraForward()));
 // view model: recoil on firing, dip and tilt while reloading, gentle sway while moving
 const f=player.fireAnim||0,rl=player.reload>0?THREE.MathUtils.clamp(1-player.reload/1.25,0,1):0;
 fpWeapon.position.set(.22+Math.sin(rig.phase*.5)*.01*mv,-.23-bob*.8-Math.sin(rl*Math.PI)*.2,-.44+f*.075);
 fpWeapon.rotation.set(f*.08+rl*.35+Math.sin(rig.phase)*.006*mv,-.035,rl*.22);
 const ud=fpWeapon.userData;
 ud.bolt.position.z=rig.bolt.position.z;ud.magazine.position.y=rig.magazine.position.y;
 ud.muzzleFlash.visible=rig.muzzleFlash.visible;ud.muzzleFlash.material.opacity=rig.muzzleFlash.material.opacity;ud.muzzleFlash.scale.copy(rig.muzzleFlash.scale);
 return true;
}
applyFirstPerson(false);

// ---------- Sound effects ----------
// Everything is synthesized with the Web Audio API (noise bursts + short tones), so no audio files are needed.
// Browsers only allow audio after a click / key press / tap, so the audio engine starts on the first one.
let sfxCtx=null,sfxMaster=null,sfxNoise=null,sfxVolume=.7;
const sfxShotTimes=[];
try{const sv=localStorage.getItem('dropzoneSfxVolume');if(sv!==null&&sv!==''&&Number.isFinite(Number(sv)))sfxVolume=Math.min(1,Math.max(0,Number(sv)))}catch(e){}
function sfxInit(){
 if(sfxCtx){if(sfxCtx.state==='suspended')sfxCtx.resume().catch(()=>{});return sfxCtx}
 const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return null;
 try{sfxCtx=new AC()}catch(e){return null}
 sfxMaster=sfxCtx.createGain();sfxMaster.gain.value=sfxVolume;
 const comp=sfxCtx.createDynamicsCompressor();comp.threshold.value=-16;comp.knee.value=12;comp.ratio.value=6; // keeps a firefight from clipping
 sfxMaster.connect(comp);comp.connect(sfxCtx.destination);
 const len=sfxCtx.sampleRate,buf=sfxCtx.createBuffer(1,len,sfxCtx.sampleRate),d=buf.getChannelData(0);
 for(let i=0;i<len;i++)d[i]=Math.random()*2-1;sfxNoise=buf; // one second of white noise shared by every effect
 return sfxCtx;
}
['pointerdown','mousedown','keydown','touchstart','touchend','click'].forEach(ev=>addEventListener(ev,sfxInit,{passive:true,capture:true}));
function sfxReady(){return !!sfxCtx&&sfxCtx.state==='running'&&sfxVolume>0}
// Output chain for one sound: gain (+ optional lowpass for distance) -> stereo pan -> master.
function sfxOut(vol,pan=0,dull=0){
 const g=sfxCtx.createGain();g.gain.value=vol;let last=g;
 if(dull>0.02){const f=sfxCtx.createBiquadFilter();f.type='lowpass';f.frequency.value=14000*(1-dull)+700*dull;last.connect(f);last=f}
 if(pan&&sfxCtx.createStereoPanner){const p=sfxCtx.createStereoPanner();p.pan.value=Math.max(-1,Math.min(1,pan));last.connect(p);last=p}
 last.connect(sfxMaster);return g;
}
function sfxBurst(out,t,dur,type,f0,f1,q,vol){ // filtered noise burst with a fast decay
 const s=sfxCtx.createBufferSource();s.buffer=sfxNoise;
 const f=sfxCtx.createBiquadFilter();f.type=type;f.Q.value=q;f.frequency.setValueAtTime(f0,t);if(f1)f.frequency.exponentialRampToValueAtTime(f1,t+dur);
 const g=sfxCtx.createGain();g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(.001,t+dur);
 s.connect(f);f.connect(g);g.connect(out);s.start(t,Math.random()*.5,dur+.03);
}
function sfxTone(out,t,type,f0,f1,dur,vol){ // oscillator with a pitch glide and fast decay
 const o=sfxCtx.createOscillator();o.type=type;o.frequency.setValueAtTime(f0,t);o.frequency.exponentialRampToValueAtTime(Math.max(1,f1),t+dur);
 const g=sfxCtx.createGain();g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(.001,t+dur);
 o.connect(g);g.connect(out);o.start(t);o.stop(t+dur+.03);
}
const sfxVar=()=>.9+Math.random()*.2; // small random pitch change so repeats do not sound identical
function sfxShot(vol,pan,dull){
 const t=sfxCtx.currentTime,o=sfxOut(vol,pan,dull),v=sfxVar();
 sfxBurst(o,t,.05,'highpass',2200*v,0,.7,.9);          // sharp crack
 sfxBurst(o,t,.18,'bandpass',1100*v,260,.9,.75);       // body of the blast
 sfxTone(o,t,'sine',170*v,42,.16,.95);                 // low thump
 sfxBurst(o,t+.03,.32,'lowpass',900,180,.6,.22);       // short tail
}
function sfxFootstepSound(vol,pan,dull){
 const t=sfxCtx.currentTime,o=sfxOut(vol,pan,dull),v=sfxVar();
 sfxBurst(o,t,.08,'lowpass',520*v,160,.8,.9);          // soft ground crunch
 sfxTone(o,t,'sine',95*v,48,.07,.55);                  // weight of the step
 sfxBurst(o,t+.01,.035,'highpass',3000,0,.5,.16);      // tiny grit
}
function sfxReloadStart(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.55);
 sfxBurst(o,t,.04,'bandpass',2600,1800,6,.7);sfxTone(o,t,'square',900,420,.035,.12); // magazine release
 sfxBurst(o,t+.16,.05,'bandpass',1500,900,4,.6);sfxTone(o,t+.16,'sine',260,140,.06,.35); // mag slides out
}
function sfxReloadEnd(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.6);
 sfxTone(o,t,'sine',240,110,.09,.7);sfxBurst(o,t,.05,'bandpass',1200,700,3,.6);      // magazine seats
 sfxBurst(o,t+.15,.04,'highpass',2400,0,.8,.6);sfxTone(o,t+.15,'square',700,300,.04,.14); // bolt forward
}
function sfxHurt(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.8);
 sfxBurst(o,t,.2,'lowpass',900,200,.7,.9);sfxTone(o,t,'sine',130,55,.22,.85);
}
function sfxPickup(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.5);
 sfxTone(o,t,'sine',660,660,.1,.5);sfxTone(o,t+.08,'sine',990,990,.16,.5);
}
function sfxKill(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.55);
 sfxTone(o,t,'triangle',784,784,.14,.55);sfxTone(o,t+.09,'triangle',1175,1175,.22,.55);
}
function sfxShotLocal(){if(sfxReady())sfxShot(.8,0,0)}
// Sounds made by other characters: quieter, duller and panned by where they are relative to the camera.
function sfxSpatial(x,z,range,play,base){
 const dx=x-player.pos.x,dz=z-player.pos.z,d=Math.hypot(dx,dz);if(d>range)return;
 const near=1-d/range,vol=base*near*near*(d<4?1:.92);
 const pan=d>2?((dx*Math.cos(camYaw)+dz*Math.sin(camYaw))/d)*.85:0;
 play(vol,pan,Math.min(1,d/range));
}
function sfxShotAt(x,z){
 if(!sfxReady())return;
 const now=performance.now();while(sfxShotTimes.length&&now-sfxShotTimes[0]>150)sfxShotTimes.shift();
 if(sfxShotTimes.length>=10)return;sfxShotTimes.push(now); // in a big fight, skip the extras instead of making noise
 sfxSpatial(x,z,150,sfxShot,.95);
}
function sfxFootstep(group,run){
 if(!sfxReady())return;
 if(group===player.group){sfxFootstepSound(.42+run*.2,0,0);return}
 sfxSpatial(group.position.x,group.position.z,34,sfxFootstepSound,.6+run*.2);
}
const sfxSlider=document.querySelector('#sfxVolumeSlider'),sfxValueEl=document.querySelector('#sfxVolumeValue');
function applySfxVolume(save=true){
 sfxVolume=Math.min(1,Math.max(0,sfxVolume));const pct=Math.round(sfxVolume*100);
 sfxSlider.value=String(pct);sfxValueEl.textContent=pct===0?'MUTED':pct+'%';
 if(sfxMaster)sfxMaster.gain.value=sfxVolume;
 if(save){try{localStorage.setItem('dropzoneSfxVolume',String(sfxVolume))}catch(e){}}
}
sfxSlider.addEventListener('input',()=>{sfxVolume=Number(sfxSlider.value)/100;applySfxVolume(true)});
sfxSlider.addEventListener('change',()=>{sfxInit();if(sfxReady())sfxShot(.7,0,0)}); // preview when you let go of the slider
applySfxVolume(false);

// ---------- Victory banner ----------
// When you win, a "VICTORY" bar drops in at the top and the match keeps running for 10 seconds
// (you stay in the game and are untouchable), then you return to the lobby / results screen.
const VICTORY_SECONDS=10;
let victoryPending=false,victoryTimer=0;
function sfxVictory(){
 if(!sfxReady())return;const t=sfxCtx.currentTime,o=sfxOut(.6);
 [523,659,784,1047].forEach((f,i)=>{sfxTone(o,t+i*.14,'triangle',f,f,i===3?.7:.22,.5);sfxTone(o,t+i*.14,'sine',f/2,f/2,i===3?.7:.22,.25)});
}
function startVictory(msg){
 if(victoryPending||gameOver)return;
 victoryPending=true;
 const bar=document.querySelector('#victoryBar'),count=document.querySelector('#victoryCount');
 let left=VICTORY_SECONDS;
 const label=()=>{count.textContent='Returning to the lobby in '+left+'s'};
 label();bar.classList.add('show');sfxVictory();
 clearInterval(victoryTimer);
 victoryTimer=setInterval(()=>{
  left--;
  if(left>0){label();return}
  clearInterval(victoryTimer);bar.classList.remove('show');victoryPending=false;
  if(!gameOver)endMatch(true,msg);
 },1000);
}

// ---------- Lobby music ----------
// Plays only on the lobby / title / game-over screen and stops (with a short fade) when a match starts.
// Browsers block audio until the person interacts, so if autoplay is refused it starts on the first tap / key press.
const MUSIC_FILE='Beneath_the_Frosted_Pines.mp3';
const MUSIC_URLS=['assets/'+MUSIC_FILE,MUSIC_FILE]; // looks in the assets folder first, then next to index.html
const musicSlider=document.querySelector('#musicVolumeSlider'),musicValueEl=document.querySelector('#musicVolumeValue'),musicDescription=document.querySelector('#musicDescription');
const lobbyMusic=new Audio();lobbyMusic.loop=true;lobbyMusic.preload='auto';
let musicVolume=.5,musicWanted=false,musicFadeTimer=0,musicSrcIndex=0,musicFailed=false,musicBlocked=false;
function musicSetSource(i){musicSrcIndex=i;lobbyMusic.src=MUSIC_URLS[i];lobbyMusic.load()}
lobbyMusic.addEventListener('error',()=>{
 if(musicSrcIndex<MUSIC_URLS.length-1){musicSetSource(musicSrcIndex+1);if(musicWanted)musicTryPlay();return}
 musicFailed=true;applyMusicVolume(false);console.warn('Lobby music: could not load '+MUSIC_FILE+'. Put it in an "assets" folder next to index.html (or next to it) and redeploy.');
});
lobbyMusic.addEventListener('playing',()=>{musicBlocked=false;musicFailed=false;applyMusicVolume(false)});
musicSetSource(0);
try{const sv=localStorage.getItem('dropzoneMusicVolume');if(sv!==null&&sv!==''&&Number.isFinite(Number(sv)))musicVolume=Math.min(1,Math.max(0,Number(sv)))}catch(e){}
function applyMusicVolume(save=true){
 musicVolume=Math.min(1,Math.max(0,musicVolume));const pct=Math.round(musicVolume*100);
 musicSlider.value=String(pct);musicValueEl.textContent=pct===0?'MUTED':pct+'%';
 musicDescription.textContent=musicFailed?'Could not load the song. Put '+MUSIC_FILE+' in an "assets" folder next to index.html, then redeploy.':pct===0?'Lobby music is muted.':musicBlocked?'Click or tap anywhere on the page to start the music.':'Music plays in the lobby and stops when a match starts.';
 if(!musicFadeTimer)lobbyMusic.volume=musicVolume;
 if(save){try{localStorage.setItem('dropzoneMusicVolume',String(musicVolume))}catch(e){}}
}
function musicTryPlay(){
 if(!musicWanted)return;
 const p=lobbyMusic.play();
 if(p&&p.catch)p.catch(err=>{if(err&&err.name==='NotAllowedError'){musicBlocked=true;applyMusicVolume(false)}}); // blocked until a gesture; musicUnlock() retries
}
function musicUnlock(){ if(musicWanted&&lobbyMusic.paused&&!musicFailed)musicTryPlay() }
// Browsers only accept some events as permission to play audio (click / key / touch end), so listen to all of them.
['pointerdown','pointerup','mousedown','mouseup','click','keydown','touchstart','touchend'].forEach(ev=>addEventListener(ev,musicUnlock,{passive:true,capture:true}));
function musicStart(){
 if(musicWanted)return;musicWanted=true;
 clearInterval(musicFadeTimer);musicFadeTimer=0;
 try{lobbyMusic.currentTime=0}catch(e){}lobbyMusic.volume=musicVolume;musicTryPlay();
}
function musicStop(){
 if(!musicWanted)return;musicWanted=false;
 clearInterval(musicFadeTimer);
 if(lobbyMusic.paused){musicFadeTimer=0;return}
 const start=lobbyMusic.volume,steps=10;let n=0;
 musicFadeTimer=setInterval(()=>{n++;lobbyMusic.volume=Math.max(0,start*(1-n/steps));if(n>=steps){clearInterval(musicFadeTimer);musicFadeTimer=0;lobbyMusic.pause();try{lobbyMusic.currentTime=0}catch(e){}lobbyMusic.volume=musicVolume}},40);
}
musicSlider.addEventListener('input',()=>{musicVolume=Number(musicSlider.value)/100;applyMusicVolume(true);if(musicWanted&&lobbyMusic.paused)musicTryPlay()});
applyMusicVolume(false);
function lobbyPlateUpdate(){lobbyNameEl.textContent=(mpName.value||'').trim()||'YOU';lobbySkinNameEl.textContent=SKINS[shop.equipped].name}
function lobbyRefresh(){if(lobbyChar)lobbyScene.remove(lobbyChar);lobbyChar=makeCharacter(false,shop.equipped);lobbyScene.add(lobbyChar);lobbySkin=shop.equipped;lobbyPlateUpdate()}
function lobbyLayout(){ // landscape: fighter on the right of the menu; portrait: fighter above the menu
 const W=innerWidth,H=innerHeight,portrait=W<=650&&H>W;
 lobbyCam.aspect=W/H;lobbyCam.fov=portrait?40:32;lobbyCam.position.set(0,1.75,portrait?10.2:8.4);lobbyCam.lookAt(0,1.55,0);
 lobbyCam.clearViewOffset();if(portrait)lobbyCam.setViewOffset(W,H,0,H*.26,W,H);else lobbyCam.setViewOffset(W,H,W*.15,0,W,H);
 lobbyCam.updateProjectionMatrix();lobbyLayoutKey=W+'x'+H}
mpName.addEventListener('input',lobbyPlateUpdate);
overlay.addEventListener('pointerdown',e=>{if(e.target!==overlay||!lobbyOn)return;lobbyDragging=true;lobbyLastX=e.clientX;try{overlay.setPointerCapture(e.pointerId)}catch(_){}});
overlay.addEventListener('pointermove',e=>{if(!lobbyDragging)return;lobbyDrag+=(e.clientX-lobbyLastX)*.012;lobbyLastX=e.clientX});
const lobbyDragEnd=()=>{lobbyDragging=false};overlay.addEventListener('pointerup',lobbyDragEnd);overlay.addEventListener('pointercancel',lobbyDragEnd);
function lobbyRender(dt){
 if(!lobbyOn){lobbyOn=true;document.body.classList.add('lobbyMode');musicStart()}
 if(lobbyLayoutKey!==innerWidth+'x'+innerHeight)lobbyLayout();
 if(lobbySkin!==shop.equipped||!lobbyChar)lobbyRefresh();
 lobbyTime+=dt;if(!lobbyDragging)lobbyDrag*=Math.exp(-dt*.6);
 lobbyChar.rotation.y=Math.PI-.4+lobbyDrag+Math.sin(lobbyTime*.45)*.22;
 animateCharacter(lobbyChar,dt,0,0,0,0,0,0);lobbyOthersAnimate(dt);
 lobbyRing2.material.opacity=.25+Math.sin(lobbyTime*2)*.12;
 for(let i=0;i<LOBBY_PARTS;i++){let y=lobbyPartPos[i*3+1]+lobbyPartSpeed[i]*dt;if(y>5)y=0;lobbyPartPos[i*3+1]=y}
 lobbyPartGeo.attributes.position.needsUpdate=true;
 renderer.render(lobbyScene,lobbyCam);
}
function lobbyLeave(){if(lobbyOn){lobbyOn=false;document.body.classList.remove('lobbyMode');musicStop();lobbyOthersClear()}}
// ---------- Other players standing in the lobby (friends first), each wearing their own skin ----------
const LOBBY_SLOTS=[[-2.3,-1.3,.28],[2.3,-1.3,-.28],[-1.2,-3,.2],[1.2,-3,-.2]]; // x, z, turn toward the camera
const lobbyOthers=new Map(); // slot index -> {sig,group,ch,rot,idx}
function lobbyOtherDispose(o){lobbyScene.remove(o.group);o.group.traverse(n=>{if(n.isSprite){n.material.map?.dispose();n.material.dispose()}else if(n.geometry)n.geometry.dispose()})}
function lobbyOthersClear(){for(const o of lobbyOthers.values())lobbyOtherDispose(o);lobbyOthers.clear()}
function lobbyOtherBuild(p,idx){
 const [x,z,rot]=LOBBY_SLOTS[idx],skin=Math.min(SKINS.length-1,Math.max(0,p.s|0)),group=new THREE.Group();
 const ch=makeCharacter(false,skin);ch.rotation.y=Math.PI+rot;group.add(ch);
 const ped=new THREE.Mesh(new THREE.CylinderGeometry(.85,.95,.28,32),new THREE.MeshStandardMaterial({color:0x10243a,roughness:.55,metalness:.4}));ped.position.y=-.14;group.add(ped);
 const ring=new THREE.Mesh(new THREE.TorusGeometry(.85,.035,10,48),new THREE.MeshBasicMaterial({color:p.f?0x7dffb0:0x54e6ff}));ring.rotation.x=Math.PI/2;ring.position.y=.01;group.add(ring);
 const tag=mpMakeTag((p.f?'\u2605 ':'')+p.n);tag.scale.set(2.5,.62,1);tag.position.y=2.55;group.add(tag);
 group.position.set(x,0,z);lobbyScene.add(group);
 return {sig:p.i+':'+p.s+':'+p.f+':'+p.n,group,ch,rot,idx};
}
function lobbyOthersSet(list){ // list = the server's lobby roster; friends are shown first, everyone else after them
 const others=(Array.isArray(list)?list:[]).filter(p=>!p.me).sort((a,b)=>(b.f|0)-(a.f|0)).slice(0,LOBBY_SLOTS.length);
 for(let i=0;i<LOBBY_SLOTS.length;i++){
  const p=others[i],cur=lobbyOthers.get(i);
  if(!p){if(cur){lobbyOtherDispose(cur);lobbyOthers.delete(i)}continue}
  const sig=p.i+':'+p.s+':'+p.f+':'+p.n;
  if(cur&&cur.sig===sig)continue;
  if(cur)lobbyOtherDispose(cur);
  lobbyOthers.set(i,lobbyOtherBuild(p,i));
 }
}
function lobbyOthersAnimate(dt){for(const o of lobbyOthers.values()){animateCharacter(o.ch,dt,0,0,0,0,0,0);o.ch.rotation.y=Math.PI+o.rot+Math.sin(lobbyTime*.6+o.idx*1.7)*.08}}
function friendJoinLobby(ranked){ // JOIN button in the friends list: enter the online lobby (friends who are in the lobby are in this same lobby)
 if(MP.ws||started||gameOver)return;
 if(document.querySelector('#modePicker').style.display!=='none')chooseMode(coarsePointer);
 if(!mpName.value.trim()&&SOC.user)mpName.value=SOC.user;
 mpJoin(!!ranked);
}

// ---------- MOBILE AIM ASSIST (touch only, solo/ranked vs bots): a gentle pull toward a nearby enemy while FIRE is held ----------
let aimAssist=true;try{aimAssist=localStorage.getItem('dropzoneAimAssist')!=='0'}catch(e){}
const mobileAimRow=document.querySelector('#mobileAimRow'),aimToggle=document.querySelector('#aimAssistToggle'),aimStateEl=document.querySelector('#aimAssistState');
function applyAimAssist(save=true){aimToggle.classList.toggle('is-on',aimAssist);aimToggle.setAttribute('aria-pressed',String(aimAssist));aimStateEl.textContent=aimAssist?'ON':'OFF';if(save){try{localStorage.setItem('dropzoneAimAssist',aimAssist?'1':'0')}catch(e){}}}
aimToggle.addEventListener('click',()=>{aimAssist=!aimAssist;applyAimAssist()});applyAimAssist(false);
mobileAimRow.style.display=mobileMode?'flex':'none';
const AIM_CONE=.11,AIM_RANGE=55,AIM_PULL=2.2,aimDirScratch=new THREE.Vector3(); // ~6 degree cone, 55 units, weak pull: helps, never snaps
function aimAssistUpdate(dt){
 if(!mobileMode||!aimAssist||!fireHeld||MP.active)return;
 const d=camera.getWorldDirection(aimDirScratch),curYaw=Math.atan2(d.x,-d.z),curPitch=Math.asin(THREE.MathUtils.clamp(d.y,-1,1));
 let bestErr=AIM_CONE,bYaw=0,bPitch=0,found=false;
 for(const b of bots){
  if(!b.alive)continue;
  const dx=b.pos.x-camera.position.x,dz=b.pos.z-camera.position.z,dy=1.3-camera.position.y,hd=Math.hypot(dx,dz);
  if(hd<2||Math.hypot(b.pos.x-player.pos.x,b.pos.z-player.pos.z)>AIM_RANGE)continue;
  const ey=Math.atan2(Math.sin(Math.atan2(dx,-dz)-curYaw),Math.cos(Math.atan2(dx,-dz)-curYaw)),ep=Math.atan2(dy,hd)-curPitch,e=Math.hypot(ey,ep);
  if(e<bestErr&&botLOS(player.pos.x,player.pos.z,b.pos.x,b.pos.z)){bestErr=e;bYaw=ey;bPitch=ep;found=true}
 }
 if(!found)return;
 const k=Math.min(1,AIM_PULL*dt);camYaw+=bYaw*k;camPitch=THREE.MathUtils.clamp(camPitch+bPitch*k*.7,pitchMin,pitchMax);
}

// Frame-rate cap for MOBILE mode. A browser can never run faster than the screen's refresh rate (60/90/120 Hz on phones),
// so 150 means "no extra limit on any current phone"; lower it (for example to 60) if you want to save battery.
const MOBILE_FPS_CAP=150;let lastFrameStamp=0;

// ---------- Train intro + lift ----------
const fadeEl=document.createElement('div');fadeEl.style.cssText='position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .5s;z-index:30';document.body.appendChild(fadeEl);
const introHint=document.createElement('div');introHint.style.cssText='position:fixed;left:50%;bottom:7%;transform:translateX(-50%);color:#dff6ff;font:700 15px system-ui,sans-serif;letter-spacing:.12em;text-shadow:0 2px 8px #000;z-index:31;display:none;text-align:center';introHint.innerHTML='🚆 RIDING TO THE BUNKER<br><span style="font-size:12px;opacity:.8">LOOK AROUND · SPACE TO SKIP</span>';document.body.appendChild(introHint);
let intro=null,liftT=0,mpSpawn=null;
const INTRO_SECONDS=17;
function setUnder(on){player.under=on;bunkerGroup.visible=on;if(!on)player.group.visible=true}
function beginIntro(){
 let sp;
 if(mpSpawn){setMyBunker(bunkerOfZ(mpSpawn[1]));sp=[mpSpawn[0],mpSpawn[1]];mpSpawn=null}
 else{
  setMyBunker(Math.floor(Math.random()*5));const l=DZT.bunkerSpawn(Math.random);sp=[l[0],BUNKER.centers[myB]+l[1]];
  if(!MP.active){ // 100 bots: 20 per bunker, each waits in its hall for a few seconds, then teleports to its own station
   let hallN=0;bots.forEach((b,i)=>{b.bk=i%5;b.stn=Math.floor(Math.random()*5)*5+b.bk;b.holdT=rand(4,32);b.hall=null;b.walkT=0;
    if(b.bk===myB){const q=DZT.bunkerSpawn(Math.random);b.hall=[q[0],BUNKER.centers[myB]+q[1]];b.startT=rand(.5,9);b.holdT=1e9;const n=hallN++;
     if(n<12){const car=n%3,q=Math.floor(n/3),side=q%2?-1:1,k=q<2?-1:1; // seated pairs facing each other across the aisle, chatting
      b.seat=[-7-car*15+k*2.6,side*1.6,side>0?0:Math.PI,1,Math.random()*6.28]}
     else{const m=n-12,car=(m%2)*2;b.seat=[-7-car*15+(Math.floor(m/2)-2)*1.5,(m%2?.55:-.55),Math.random()*6.28,0,0]}}});
  }
 }
 player.riding=false;player.pos.set(sp[0],BY,sp[1]);player.group.position.copy(player.pos);player.group.userData.baseY=BY;setUnder(true);
 intro={t:0,sp};camYaw=Math.PI/2;camPitch=0;player.group.visible=false;introHint.style.display='block';
 trainGroup.position.x=BUNKER.tunnelStartX+46;
 camera.position.set(trainGroup.position.x-22,BY+2.4,BUNKER.centers[myB]+.8);
 fadeEl.style.transition='none';fadeEl.style.opacity='1';requestAnimationFrame(()=>{fadeEl.style.transition='opacity 1.4s';fadeEl.style.opacity='0'});
}
function endIntro(){
 if(!intro)return;const sp=intro.sp;intro=null;introHint.style.display='none';
 trainGroup.position.x=BUNKER.trainStopX;player.pos.set(sp[0],BY,sp[1]);player.group.visible=true;
 for(const b of bots)if(b.seat&&b.group.userData.rig){b.group.userData.rig.torso.rotation.y=0;if(b.sat){b.sat=false;sitPose(b,false)}} // everybody stands up
 liftT=0;camYaw=Math.PI;camPitch=.1; // the teleport pads are along the +z side of the hall
 fadeEl.style.transition='none';fadeEl.style.opacity='1';requestAnimationFrame(()=>{fadeEl.style.transition='opacity .8s';fadeEl.style.opacity='0'});
 showToast('PICK A TELEPORT PAD — EACH ONE SENDS YOU TO A DIFFERENT STATION');
}
function sitPose(b,on){ // real knee bend: thigh forward, boot dropped below the knee (rotated back flat), plus a shin box
 const rg=b.group.userData.rig;if(!rg)return;
 if(on){
  if(!b.shins){b.shins=[];for(let i=0;i<2;i++){const sh=new THREE.Mesh(new THREE.BoxGeometry(.2,.6,.2),rg.legs[i].children[0]?.material||bkMat.dark);sh.position.set(i?.235:-.235,.52,-.56);b.group.add(sh);b.shins.push(sh)}}
  for(let i=0;i<2;i++){const lg=rg.legs[i],boot=lg.children[2],knee=lg.children[1];if(boot){boot.position.set(0,-.572,.5);boot.rotation.x=-1.5}if(knee)knee.visible=false;b.shins[i].visible=true}
  // the rifle is not in their hands: it hangs on the train wall beside them
  rg.weapon.visible=false;
  if(!b.wallGun){const g=rg.weapon.clone(true);g.visible=true;g.position.set(b.seat[0]+1.0,BY+1.75,(b.seat[1]>0?1:-1)*2.0);g.rotation.set(0,b.seat[1]>0?Math.PI/2:-Math.PI/2,Math.PI/2*0+0);g.scale.setScalar(1);trainGroup.add(g);b.wallGun=g}
 }else if(b.shins){
  for(let i=0;i<2;i++){const lg=rg.legs[i],boot=lg.children[2],knee=lg.children[1];if(boot){boot.position.set(0,-.68,-.12);boot.rotation.x=0}if(knee)knee.visible=true;b.shins[i].visible=false}
  rg.weapon.visible=true;if(b.wallGun){trainGroup.remove(b.wallGun);b.wallGun=null}
 }
}
function updateIntro(dt){
 intro.t+=dt;const p=Math.min(1,intro.t/INTRO_SECONDS),e=p*p*p*(p*(p*6-15)+10);
 const from=BUNKER.tunnelStartX+46,to=BUNKER.trainStopX;trainGroup.position.x=from+(to-from)*e;
 const shake=Math.sin(intro.t*23)*.012*(1-p*.8)*Math.sin(Math.PI*Math.min(1,p*1.2));
 camera.position.set(trainGroup.position.x-22,BY+2.4+shake,BUNKER.centers[myB]+.8);
 camera.lookAt(cameraTargetScratch.copy(camera.position).add(cameraForward()));
 for(const b of bots){if(!b.seat||!(b.holdT>0))continue; // the bots from this bunker ride the train with you
  if(b.group.userData.lowLod)setBotLOD(b.group,false);
  b.group.visible=true;b.group.matrixWorldAutoUpdate=true;const sit=b.seat[3]===1;if(sit&&!b.sat){b.sat=true;sitPose(b,true)}b.group.position.set(trainGroup.position.x+b.seat[0],BY+(sit?.8:.9),BUNKER.centers[myB]+b.seat[1]);b.group.rotation.y=b.seat[2];b.group.userData.baseY=BY+(sit?.8:.9);animateCharacter(b.group,dt,0,0,0,0,0,0);
  if(sit){const rg=b.group.userData.rig,ph=b.seat[4],tt=intro.t;rg.legs[0].rotation.x=rg.legs[1].rotation.x=1.5; // sitting: thighs forward, shins hang down
   const talking=Math.sin(tt*.65+ph)>0; // they take turns talking: the speaker gestures, the other one nods
   rg.arms[0].rotation.x=-.75;rg.arms[0].rotation.z=.18;rg.arms[1].rotation.x=-.75;rg.arms[1].rotation.z=-.18; // hands rest on the lap
   rg.torso.rotation.y=Math.sin(tt*.8+ph)*.3;rg.torso.rotation.x=talking?-.03:.08+Math.sin(tt*2.2+ph)*.04;
   if(talking){rg.arms[1].rotation.x=-1.05+Math.sin(tt*5.5+ph)*.4;rg.arms[1].rotation.z=-.4+Math.sin(tt*4.1+ph)*.25}}}
 if(p>=1)endIntro()
}
function bunkerLiftCheck(dt){
 const cz=BUNKER.centers[myB];let on=-1;
 for(let j=0;j<5;j++)if(Math.hypot(player.pos.x-BUNKER.padXs[j],player.pos.z-(cz+BUNKER.padRowZ))<2.4){on=j;break}
 if(on<0){liftT=0;return}
 liftT+=dt;if(liftT>.9||keys.e){liftT=0;surfaceFromBunker(on*5+myB)}
}
function surfaceFromBunker(stn){
 const st=STATIONS[stn];
 fadeEl.style.transition='opacity .25s';fadeEl.style.opacity='1';
 setUnder(false);player.pos.set(st[0],terrainH(st[0],st[1]+4.4),st[1]+4.4);player.invuln=Math.max(player.invuln,3);
 camYaw=Math.PI;updateChunkVisibility(true);
 setTimeout(()=>{fadeEl.style.transition='opacity .6s';fadeEl.style.opacity='0'},250);
 showToast('TELEPORTED TO STATION '+(stn+1)+' — LOOT UP, STAY OUT OF THE STORM');
}
// ---------- Train driving, boarding ----------
const railHint=document.createElement('div');railHint.style.cssText='position:fixed;left:50%;bottom:16%;transform:translateX(-50%);color:#fff;font:700 15px system-ui,sans-serif;letter-spacing:.1em;text-shadow:0 2px 8px #000;z-index:31;display:none;text-align:center;background:rgba(8,16,24,.55);padding:8px 16px;border-radius:10px';document.body.appendChild(railHint);
let railELatch=false,railUiT=0;const railTmp=new THREE.Vector3();
function railNear(){let best=1e9;for(const c of RT.cars){const d=Math.hypot(c.position.x-player.pos.x,c.position.z-player.pos.z);if(d<best&&Math.abs(c.position.y-player.pos.y)<5)best=d}return best}
function boardTrain(){player.riding=true;player.rideLX=rand(-3,3);player.rideLZ=rand(-.7,.7);fireHeld=false;showToast('ALL ABOARD — E TO GET OFF WHEN THE TRAIN STOPS AT A STATION')}
function leaveTrain(){const st=RAIL.stations[RT.at],o=RT.o;RAIL.at(st.s,o);const x=o.x-o.tz*7.8+o.tx*rand(-8,8),z=o.z+o.tx*7.8+o.tz*rand(-8,8);
 player.riding=false;player.pos.set(x,terrainH(x,z),z);player.invuln=Math.max(player.invuln,1);showToast('STATION: '+st.name.toUpperCase())}
function updateTrain(dt){
 if(!RAIL)return;
 if(MP.active){railTrain.visible=false;return} // the train only runs in solo matches (it is not synced online)
 if(player.dead)player.riding=false;
 const n=RAIL.stations.length,len=RAIL.len;
 if(RT.state==='dwell'){RT.dwell-=dt;RT.v=0;if(RT.dwell<=0){RT.state='go';RT.next=(RT.at+1)%n}}
 else{
  const tgt=RAIL.stations[RT.next].s;let dN=((tgt-RT.s)%len+len)%len;
  const vT=Math.min(RT_VMAX,Math.sqrt(2*RT_ACC*.8*Math.max(dN-.4,0)));
  RT.v+=Math.max(-RT_ACC*1.6*dt,Math.min(RT_ACC*dt,vT-RT.v));
  RT.s+=RT.v*dt;
  const d2=((tgt-RT.s)%len+len)%len;
  if(d2<.35||d2>len-40||(RT.v<.4&&d2<3)){RT.s=tgt;RT.v=0;RT.state='dwell';RT.dwell=RT_DWELL;RT.at=RT.next}
 }
 const o=RT.o;
 for(let i=0;i<3;i++){const car=RT.cars[i];RAIL.at(RT.s+RT_CAR_OFF[i],o);car.position.set(o.x,o.y,o.z);car.rotation.set(0,Math.atan2(-o.tz,o.tx),Math.atan(o.slope))}
 const near=railNear();
 railTrain.visible=player.riding||Math.hypot(RT.cars[1].position.x-player.pos.x,RT.cars[1].position.z-player.pos.z)<900;
 if(keys.e&&!railELatch){railELatch=true;
  if(!player.dead&&!player.under&&!intro){
   if(player.riding){if(RT.state==='dwell'&&RT.dwell>.8)leaveTrain();else showToast('WAIT UNTIL THE TRAIN STOPS AT A STATION')}
   else if(near<9&&RT.state==='dwell'&&RT.dwell>1.5)boardTrain();
   else if(near<9&&RT.state==='go')showToast('THE TRAIN IS MOVING')}
 }
 if(!keys.e)railELatch=false;
 railUiT-=dt;if(railUiT<=0){railUiT=.15;let txt='';
  if(!player.dead&&!player.under&&!intro){
   if(player.riding){txt=RT.state==='dwell'?'🚆 '+RAIL.stations[RT.at].name.toUpperCase()+' · E TO GET OFF · DEPARTS IN '+Math.max(0,Math.ceil(RT.dwell))+'s':'🚆 RIDING · NEXT STOP: '+RAIL.stations[RT.next].name.toUpperCase()+' · '+Math.round(((RAIL.stations[RT.next].s-RT.s)%len+len)%len)+'m'}
   else if(near<9&&RT.state==='dwell'&&RT.dwell>1.5)txt='E — BOARD THE TRAIN ('+RAIL.stations[RT.at].name.toUpperCase()+') · DEPARTS IN '+Math.ceil(RT.dwell)+'s'}
  railHint.textContent=txt;railHint.style.display=txt?'block':'none'}
}
function ridePlayer(dt){ // you stand inside the middle car and move with it
 const car=RT.cars[1];car.updateMatrixWorld(true);railTmp.set(player.rideLX,.95,player.rideLZ);car.localToWorld(railTmp);
 player.pos.copy(railTmp);player.group.position.copy(railTmp);player.group.userData.baseY=railTmp.y;player.moving=false;
 player.group.rotation.y+=Math.atan2(Math.sin(-camYaw-player.group.rotation.y),Math.cos(-camYaw-player.group.rotation.y))*Math.min(1,dt*10);
 const rig=player.group.userData.rig;rig.phase+=dt*1.4;
 animateCharacter(player.group,dt,0,0,player.fireAnim||0,player.reload>0?THREE.MathUtils.clamp(1-player.reload/1.25,0,1):0,0,player.hitReact||0);
 player.fireAnim=Math.max(0,(player.fireAnim||0)-dt*6);player.hitReact=Math.max(0,(player.hitReact||0)-dt*4);
 if(player.cooldown>0)player.cooldown-=dt;if(player.invuln>0)player.invuln-=dt;
 if(player.reload>0){player.reload-=dt;if(player.reload<=0){player.ammo=player.maxAmmo;showToast('RELOADED');sfxReloadEnd()}}
 if(fireHeld)firePlayer();
}
function animate(now=performance.now()){
 requestAnimationFrame(animate);
 if(mobileMode){if(now-lastFrameStamp<1000/MOBILE_FPS_CAP-1)return;lastFrameStamp=now} // skip this tick: too soon after the last drawn frame
 const dt=Math.min(clock.getDelta(),.04);
 if(started&&!paused&&!gameOver){
  updateDayNight(dt);if(intro){if(MP.active)updateMultiplayer(dt);updateIntro(dt)}else{
  if(player.dead)specUpdate(dt);else{updatePlayer(dt);if(!player.under)aimAssistUpdate(dt)}updateBots(dt);rebuildBotGrid();updateBullets(dt);updatePickups(dt);if(MP.active)updateMultiplayer(dt);updateZone(dt);updateTrain(dt);updateCamera(dt);
  chunkCullTimer+=dt;if(chunkCullTimer>=.24&&!player.under)updateChunkVisibility();}
  uiAccumulator+=dt;if(uiAccumulator>=.18){updateHUD();drawMinimap();uiAccumulator=0;}
  if(toastLeft>0){toastLeft-=dt;if(toastLeft<=0)toastEl.textContent=''}
  if(damageFlash>0){damageFlash-=dt;if(damageFlash<=0)document.querySelector('#damageflash').style.opacity='0'}
  if(!MP.active&&!victoryPending){if(player.dead){let n=0,last=null;for(const b of bots)if(b.alive){n++;last=b}if(n<=1)endMatch(false,player.deathMsg+(last?'<br><b>'+last.name+'</b> won the match.':''))}else if(player.health<=0)playerDiedSolo();else if(bots.every(b=>!b.alive))startVictory();}
 }
 if(started){lobbyLeave();renderer.render(scene,camera)}else lobbyRender(dt);
 fpsFrameCount++;
 const fpsNow=performance.now(),fpsElapsed=fpsNow-fpsLastSample;
 if(fpsElapsed>=1000){
  const measuredFps=Math.round(fpsFrameCount*1000/fpsElapsed);
  fpsValueEl.textContent=measuredFps;
  // Adaptive render scale: step down after sustained low FPS, then recover slowly
  // after several healthy samples. Gameplay simulation remains full-rate.
  if(started&&!paused&&!gameOver){
   if(measuredFps<50){lowFpsSamples++;highFpsSamples=0;if(lowFpsSamples>=2){adaptiveQualityScale=Math.max(.62,adaptiveQualityScale-.08);lowFpsSamples=0;applyRenderResolution();}}
   else if(measuredFps>56){highFpsSamples++;lowFpsSamples=0;if(highFpsSamples>=3){adaptiveQualityScale=Math.min(1,adaptiveQualityScale+.035);highFpsSamples=0;applyRenderResolution();}}
   else{lowFpsSamples=0;highFpsSamples=0;}
   if(measuredFps<42&&adaptiveQualityScale<=.621)emergencyLow++;else emergencyLow=0;
   if(emergencyLow>=3&&performanceMode&&!emergencyShadowsOff){emergencyShadowsOff=true;emergencyLow=0;renderer.shadowMap.enabled=false;sun.castShadow=false;showToast('SHADOWS OFF TO KEEP FPS SMOOTH')}
  }
  fpsFrameCount=0;fpsLastSample=fpsNow;
 }
}
animate();
// Pre-compile every shader a short while after load (while you're on the menu) so the first time a bot, skin or effect appears it doesn't cause a hitch.
setTimeout(()=>{try{if(renderer.compileAsync)renderer.compileAsync(scene,camera).catch(()=>{});else renderer.compile(scene,camera)}catch(e){}},1500);
function handleViewportResize(){camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();applyRenderResolution(true);}
addEventListener('resize',handleViewportResize);
document.addEventListener('fullscreenchange',handleViewportResize);