import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { unlock, toggleMute, isMuted, beat, sfx, windLevel } from './sound.js';
import { openSettings } from './menu.js';
import { getCedis, addCedis, openShop, outfitTexture, wingColours } from './shop.js';

/* =====================================================================
   TUNING – the values you are most likely to tweak
   ===================================================================== */
// Person model: glTF models normally face +Z, the camera looks down -Z, so we
// turn the runner around. If he runs towards the camera, set this to 0.
const PERSON_FACING_Y = Math.PI / 2;

// How houses / poles are turned towards the road. Flip the sign if they face away.
const SIDE_FACE_LEFT = Math.PI / 2;
const SIDE_FACE_RIGHT = -Math.PI / 2;

// Speed climbs continuously with distance run until MAX_SPEED ("too fast").
// 1 world unit = 1 metre, so km/h = units/s * 3.6
const BASE_SPEED = 12; // start speed (units/s) = ~43 km/h
const MAX_SPEED = 38; // top speed (units/s) = ~137 km/h (boost adds more on top)
const SPEED_RAMP = 0.0087; // units/s gained per unit of distance (reaches MAX at ~3000)
const KMH_PER_UNIT = 3.6;
const SPEED_EASE = 1.4; // lower = smoother acceleration

// Labels shown with the speed (by distance run)
const SPEED_TIERS = [
  { name: 'NORMAL', badge: 'NORMAL', minDist: 0 },
  { name: 'FAST', badge: '⚡ FAST', minDist: 700 },
  { name: 'FASTEST', badge: '🚀 FASTEST', minDist: 1800 }
];

// Where buildings / side props start (distance from road centre to their near face)
const HOUSE_NEAR = 8.2;
const PROP_NEAR = 6.6;

// Houses are stretched to exactly fill their slot along the road, so there are
// no gaps between them. (Two slots per 14-unit road chunk.)
const HOUSE_SLOT_LENGTH = 7.0;
const HOUSE_OVERLAP = 0.08; // tiny overlap so no hairline gap can show between neighbours

// Obstacle sizing
const JUMP_OBSTACLE_HEIGHT = 1.0; // obstacle.glb. Jump peak is ~1.3 m, so this is cleared
const SLIDE_CLEARANCE = 1.0; // height of the free space under slide obstacles (sliding body is ~0.8 tall)
const SLIDE_OBSTACLE_HEIGHT = 2.4; // total height of slide obstacles

// Power-ups: distance (road units) that must be run between pickups
const POWERUP_GAP_MIN = 450; // roughly 20-35 s between pickups (the timer pauses while one is active)
const POWERUP_GAP_MAX = 750;
const FIRST_POWERUP_AT = 350; // first one shows up about 25 s into the run
const BOOST_EXTRA_SPEED = 10.0;
const POWERUP_DURATION = 10.0;

// Player body sizes
const STAND_HEIGHT = 1.75;
const SLIDE_HEIGHT = 0.8;
const FLIGHT_HEIGHT = 4.6;

// Jump: ~0.83 s in the air, peak ~2.75 units
const GRAVITY = -24;
const JUMP_FORCE = 7.9; // peak = JUMP_FORCE² / (2·|GRAVITY|) ≈ 1.3 m; 0.66 s in the air

const BASE_FOV = 60;
const BASE_CAM_Y = 4.3;
const BASE_LOOK_Y = 1.15;

const LANES = [-2.3, 0, 2.3];

// Key bindings. 1 player: everything works. 2 players: P1 = WASD, P2 = arrows.
const KEYS_WASD = { a: 'left', A: 'left', d: 'right', D: 'right', w: 'jump', W: 'jump', s: 'slide', S: 'slide', e: 'throw', E: 'throw' };
const KEYS_ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'jump', ArrowDown: 'slide', Enter: 'throw' };
const KEYS_BOTH = { ...KEYS_WASD, ...KEYS_ARROWS, ' ': 'jump' };

/* =====================================================================
   1. Renderer + shared helpers (used by every game instance)
   ===================================================================== */
const clock = new THREE.Clock();

// phones have dense screens but weak GPUs: 1.5 looks nearly as sharp as 2 for about half the pixels
const MAX_DPR = matchMedia('(pointer: coarse)').matches ? 1.5 : 2;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_DPR));
renderer.setScissorTest(true);
renderer.domElement.style.display = 'block';
document.body.appendChild(renderer.domElement);
document.body.style.touchAction = 'none';
let renderScale = 1;
function setRenderPixelRatio() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_DPR) * renderScale);
}

let bestScore = 0;
try {
  bestScore = parseInt(localStorage.getItem('zongo_best') || '0', 10) || 0;
} catch (e) {
  bestScore = 0;
}

// a repeatable random sequence: the 2-player race builds both players' streets from one seed, so they match
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RACE_SEED = 502;   // the 2-player course: the same street every race
function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/* ---------- Sky assets (textures are shared, meshes are made per scene) ---------- */
const skyAssets = (function () {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#1f68c8');
  grad.addColorStop(0.25, '#4f9fe6');
  grad.addColorStop(0.42, '#a6d2f3');
  grad.addColorStop(0.5, '#d6ecf9');
  grad.addColorStop(1.0, '#d6ecf9');
  g.fillStyle = grad;
  g.fillRect(0, 0, 8, 512);
  const skyTex = new THREE.CanvasTexture(c);
  skyTex.colorSpace = THREE.SRGBColorSpace;

  const sc = document.createElement('canvas');
  sc.width = sc.height = 128;
  const sg = sc.getContext('2d');
  const sr = sg.createRadialGradient(64, 64, 0, 64, 64, 64);
  sr.addColorStop(0, 'rgba(255,255,240,1)');
  sr.addColorStop(0.18, 'rgba(255,247,210,0.95)');
  sr.addColorStop(0.45, 'rgba(255,238,170,0.28)');
  sr.addColorStop(1, 'rgba(255,238,170,0)');
  sg.fillStyle = sr;
  sg.fillRect(0, 0, 128, 128);
  const sunTex = new THREE.CanvasTexture(sc);
  sunTex.colorSpace = THREE.SRGBColorSpace;

  function makeCloudTexture() {
    const cv = document.createElement('canvas');
    cv.width = 256;
    cv.height = 128;
    const x = cv.getContext('2d');
    const puffs = 16;
    for (let i = 0; i < puffs; i++) {
      const px = 50 + Math.random() * 156;
      const py = 62 + (Math.random() - 0.5) * 34 - Math.sin((px / 256) * Math.PI) * 10;
      const r = 20 + Math.random() * 26;
      const rg = x.createRadialGradient(px, py, 0, px, py, r);
      rg.addColorStop(0, 'rgba(240,245,251,0.82)');
      rg.addColorStop(0.55, 'rgba(226,235,246,0.5)');
      rg.addColorStop(1, 'rgba(218,229,243,0)');
      x.fillStyle = rg;
      x.beginPath();
      x.arc(px, py, r, 0, Math.PI * 2);
      x.fill();
    }
    x.globalCompositeOperation = 'source-atop';
    const sh = x.createLinearGradient(0, 40, 0, 110);
    sh.addColorStop(0, 'rgba(165,186,215,0)');
    sh.addColorStop(1, 'rgba(128,152,190,0.75)');
    x.fillStyle = sh;
    x.fillRect(0, 0, 256, 128);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  return { skyTex, sunTex, cloudTextures: [makeCloudTexture(), makeCloudTexture(), makeCloudTexture()] };
})();

function buildSky(scene) {
  const clouds = [];
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(125, 32, 16),
    new THREE.MeshBasicMaterial({ map: skyAssets.skyTex, side: THREE.BackSide, fog: false, depthWrite: false })
  );
  dome.renderOrder = -10;
  scene.add(dome);

  const sun = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: skyAssets.sunTex, transparent: true, depthWrite: false, fog: false })
  );
  sun.position.set(48, 24, -112);
  sun.scale.set(46, 46, 1);
  scene.add(sun);

  for (let i = 0; i < 18; i++) {
    const mat = new THREE.SpriteMaterial({
      map: skyAssets.cloudTextures[i % skyAssets.cloudTextures.length],
      transparent: true,
      depthWrite: false,
      fog: false,
      color: 0xdde6f1,
      opacity: 0.78
    });
    const cloud = new THREE.Sprite(mat);
    const w = 38 + Math.random() * 40;
    cloud.scale.set(w, w * 0.5, 1);
    cloud.position.set(-120 + Math.random() * 240, 7 + Math.random() * 24, -112 + Math.random() * 26);
    cloud.userData.drift = 0.5 + Math.random() * 0.8;
    scene.add(cloud);
    clouds.push(cloud);
  }
  return clouds;
}

/* ---------- Model loading ---------- */
function prepareModel(rawScene, targetHeight, boost = 1.0, maxWidth = Infinity, rotY = 0, extraUserData = {}) {
  const wrapper = new THREE.Group();
  Object.assign(wrapper.userData, extraUserData);

  rawScene.rotation.y += rotY;
  rawScene.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(rawScene);
  const size = new THREE.Vector3();
  box.getSize(size);

  let scaleFactor = size.y > 0 ? (targetHeight / size.y) * boost : boost;
  if (size.x * scaleFactor > maxWidth) {
    scaleFactor = maxWidth / size.x;
  }

  rawScene.scale.setScalar(scaleFactor);
  rawScene.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(rawScene);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);

  rawScene.position.x -= scaledCenter.x;
  rawScene.position.z -= scaledCenter.z;
  rawScene.position.y -= scaledBox.min.y;

  wrapper.add(rawScene);
  return wrapper;
}

// a thin loading bar across the top while models download (counts files, not bytes)
const loadBar = document.createElement('div');
loadBar.style.cssText = 'position:fixed;top:0;left:0;height:4px;width:0;z-index:50;background:#ffd166;transition:width .2s;pointer-events:none;';
document.body.appendChild(loadBar);
const loadingStatus = document.getElementById('loading-status');
const loadingFill = document.getElementById('loading-fill');
const loadingTrack = document.getElementById('loading-track');
let loadingPercent = 0;
THREE.DefaultLoadingManager.onProgress = (url, done, total) => {
  loadBar.style.display = 'block';
  loadBar.style.width = (100 * done / total).toFixed(1) + '%';
  loadingPercent = Math.max(loadingPercent, Math.min(92, 92 * done / total));
  loadingFill.style.width = `${loadingPercent}%`;
  loadingTrack.setAttribute('aria-valuenow', String(Math.round(loadingPercent)));
  if (loadingStatus) loadingStatus.textContent = `Loading street assets · ${done} of ${total} files`;
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
const loader = new GLTFLoader();
const modelLoadTasks = [];
const sceneSetupTasks = [];
// the models in models/ are Draco-compressed (geometry) with WebP textures, to keep the download small
const draco = new DRACOLoader();
draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
loader.setDRACOLoader(draco);

function loadGlb(path, height, boost, maxWidth = Infinity, rotY = 0, extraUserData = {}) {
  return new Promise((resolve) => {
    try {
      loader.load(
        path,
        (gltf) => {
          try {
            resolve({
              model: prepareModel(gltf.scene, height, boost, maxWidth, rotY, extraUserData),
              gltf
            });
          } catch (err) {
            console.warn('Error preparing model:', path, err);
            resolve(null);
          }
        },
        undefined,
        () => {
          console.warn('Could not load model:', path);
          resolve(null);
        }
      );
    } catch (err) {
      console.warn('Loader exception for:', path, err);
      resolve(null);
    }
  });
}

// Static scenery / obstacle templates are only ever cloned, never added to a scene
// themselves, so both players can share one loaded copy.
const modelCache = new Map();
// The scenery is ~350 MB; fetched alongside the runner it starves him for bandwidth and you see a box for
// a long while. So scenery waits until the runner has loaded (or 8 s, so a failed runner can't block it).
let runnerLoaded;
const runnerGate = Promise.race([new Promise((r) => (runnerLoaded = r)), new Promise((r) => setTimeout(r, 8000))]);
// then the obstacles (~1.6 MB), which you collide with, before the ~10 MB of houses and props, which are only looked at
let obstaclesLoaded;
const sceneryGate = runnerGate.then(() => Promise.race([new Promise((r) => (obstaclesLoaded = r)), new Promise((r) => setTimeout(r, 6000))]));
function loadGlbCached(path, height, boost, maxWidth = Infinity, rotY = 0, extraUserData = {}, gate = sceneryGate) {
  const key = [path, height, boost, maxWidth, rotY, JSON.stringify(extraUserData)].join('|');
  if (!modelCache.has(key)) {
    const task = gate.then(() => loadGlb(path, height, boost, maxWidth, rotY, extraUserData));
    modelCache.set(key, task);
    modelLoadTasks.push(task);
  }
  return modelCache.get(key);
}

/* ---------- Road textures ---------- */
function traceJaggedPolygon(ctx, cx, cy, rx, ry, vertices = 14, jitter = 0.24, seedOffset = 0) {
  ctx.beginPath();
  for (let i = 0; i <= vertices; i++) {
    const t = i / vertices;
    const angle = t * Math.PI * 2;
    const wave = Math.sin(angle * 3 + seedOffset) * 0.5 + Math.cos(angle * 5 - seedOffset * 1.7) * 0.5;
    const scale = 1 + wave * jitter;
    const px = cx + Math.cos(angle) * rx * scale;
    const py = cy + Math.sin(angle) * ry * scale;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawCrispPothole(ctx, cx, cy, rx, ry, seed = 1) {
  traceJaggedPolygon(ctx, cx, cy, rx + 5, ry + 4, 15, 0.26, seed);
  ctx.fillStyle = '#c49b6c';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(42, 31, 22, 0.65)';
  ctx.stroke();

  traceJaggedPolygon(ctx, cx, cy + 1, rx, ry, 15, 0.24, seed);
  ctx.fillStyle = '#33261d';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#1b130e';
  ctx.stroke();

  traceJaggedPolygon(ctx, cx + 2, cy + 3, rx * 0.68, ry * 0.66, 13, 0.22, seed + 2.1);
  ctx.fillStyle = '#19120d';
  ctx.fill();

  ctx.fillStyle = '#5c4b3c';
  for (let p = 0; p < 7; p++) {
    const a = (p / 7) * Math.PI * 2 + seed;
    ctx.fillRect(cx + Math.cos(a) * rx * 0.78, cy + Math.sin(a) * ry * 0.75, 3, 2.5);
  }
}

function paintSharedBaseRoad(ctx) {
  ctx.fillStyle = '#9c8369';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 4500; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(235, 205, 165, 0.09)' : 'rgba(60, 48, 38, 0.11)';
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }

  ctx.fillStyle = 'rgba(84, 74, 65, 0.44)';
  ctx.fillRect(72, 0, 368, 512);

  ctx.fillStyle = 'rgba(54, 46, 40, 0.22)';
  [116, 256, 396].forEach((cx) => {
    ctx.fillRect(cx - 26, 0, 16, 512);
    ctx.fillRect(cx + 10, 0, 16, 512);
  });
}

function finishTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createGoodZongoRoadTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  paintSharedBaseRoad(canvas.getContext('2d'));
  return finishTexture(canvas);
}

function createRoughZongoRoadTexture(variant = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  paintSharedBaseRoad(ctx);

  const slabs =
    variant === 0
      ? [
          { x: 135, y: 135, rx: 85, ry: 72, color: '#595048', seed: 1.1 },
          { x: 355, y: 230, rx: 92, ry: 78, color: '#c29868', seed: 2.4 },
          { x: 245, y: 375, rx: 115, ry: 68, color: '#524942', seed: 3.7 }
        ]
      : [
          { x: 255, y: 140, rx: 118, ry: 70, color: '#c29868', seed: 4.2 },
          { x: 145, y: 335, rx: 88, ry: 76, color: '#595048', seed: 5.5 },
          { x: 365, y: 370, rx: 84, ry: 68, color: '#c29868', seed: 6.8 }
        ];

  slabs.forEach((s) => {
    traceJaggedPolygon(ctx, s.x, s.y, s.rx, s.ry, 14, 0.22, s.seed);
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(35, 27, 20, 0.45)';
    ctx.stroke();
  });

  ctx.strokeStyle = 'rgba(32, 24, 18, 0.65)';
  ctx.lineWidth = 2;
  for (let c = 0; c < 4; c++) {
    let cx = 95 + Math.random() * 322;
    let cy = 65 + Math.random() * 382;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let seg = 0; seg < 4; seg++) {
      cx += (Math.random() - 0.5) * 30;
      cy += (Math.random() - 0.5) * 30;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  const potholes =
    variant === 0
      ? [
          { x: 135, y: 155, rx: 28, ry: 19, seed: 1.4 },
          { x: 256, y: 275, rx: 34, ry: 22, seed: 2.8 },
          { x: 375, y: 385, rx: 27, ry: 18, seed: 4.1 }
        ]
      : [
          { x: 140, y: 305, rx: 31, ry: 20, seed: 5.2 },
          { x: 265, y: 175, rx: 25, ry: 17, seed: 6.4 },
          { x: 370, y: 375, rx: 29, ry: 20, seed: 7.9 }
        ];
  potholes.forEach((ph) => drawCrispPothole(ctx, ph.x, ph.y, ph.rx, ph.ry, ph.seed));

  const topFade = ctx.createLinearGradient(0, 0, 0, 44);
  topFade.addColorStop(0, 'rgba(156, 131, 105, 0.92)');
  topFade.addColorStop(1, 'rgba(156, 131, 105, 0)');
  ctx.fillStyle = topFade;
  ctx.fillRect(0, 0, 512, 44);

  const bottomFade = ctx.createLinearGradient(0, 468, 0, 512);
  bottomFade.addColorStop(0, 'rgba(156, 131, 105, 0)');
  bottomFade.addColorStop(1, 'rgba(156, 131, 105, 0.92)');
  ctx.fillStyle = bottomFade;
  ctx.fillRect(0, 468, 512, 44);

  return finishTexture(canvas);
}

function createCrispPotholeDecalTexture(seed = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);

  traceJaggedPolygon(ctx, 64, 64, 52, 46, 14, 0.24, seed);
  ctx.fillStyle = '#c49b6c';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(30, 22, 16, 0.7)';
  ctx.stroke();

  traceJaggedPolygon(ctx, 64, 65, 45, 39, 14, 0.22, seed);
  ctx.fillStyle = '#2e2219';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#17100b';
  ctx.stroke();

  traceJaggedPolygon(ctx, 66, 67, 30, 25, 12, 0.2, seed + 1.5);
  ctx.fillStyle = '#16100b';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const goodRoadMat = new THREE.MeshStandardMaterial({ map: createGoodZongoRoadTexture(), roughness: 0.92, metalness: 0.04 });
const roughRoadMatA = new THREE.MeshStandardMaterial({ map: createRoughZongoRoadTexture(0), roughness: 0.95, metalness: 0.03 });
const roughRoadMatB = new THREE.MeshStandardMaterial({ map: createRoughZongoRoadTexture(1), roughness: 0.95, metalness: 0.03 });

const potholeGeo = new THREE.PlaneGeometry(1.45, 1.05);
potholeGeo.rotateX(-Math.PI / 2);
const potholeMatA = new THREE.MeshStandardMaterial({
  map: createCrispPotholeDecalTexture(1.3),
  transparent: true,
  depthWrite: false,
  roughness: 1.0,
  polygonOffset: true,
  polygonOffsetFactor: -1
});
const potholeMatB = new THREE.MeshStandardMaterial({
  map: createCrispPotholeDecalTexture(3.7),
  transparent: true,
  depthWrite: false,
  roughness: 1.0,
  polygonOffset: true,
  polygonOffsetFactor: -1
});

const stoneGeo = new THREE.DodecahedronGeometry(0.14, 0);
const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8a8279, roughness: 0.9 });
const grassBladeGeo = new THREE.ConeGeometry(0.07, 0.36, 4);
const grassBladeMat = new THREE.MeshStandardMaterial({ color: 0x5f9e38, roughness: 0.85 });

function createGrassTuft() {
  const tuft = new THREE.Group();
  [
    [0.25, 0, 0.15],
    [-0.25, 1.1, -0.15],
    [0.1, 2.2, -0.25]
  ].forEach(([rx, ry, rz]) => {
    const blade = new THREE.Mesh(grassBladeGeo, grassBladeMat);
    blade.position.y = 0.16;
    blade.rotation.set(rx, ry, rz);
    tuft.add(blade);
  });
  return tuft;
}

/* ---------- Road chunk pieces ---------- */
const roadLoopPattern = ['good', 'good', 'rough', 'rough', 'good', 'rough'];

const CHUNK_LENGTH = 14;
const CHUNK_COUNT = 7; // 98 units of road, fully hidden by fog at the far end

const roadGeo = new THREE.BoxGeometry(8.4, 0.2, CHUNK_LENGTH);
const curbBlockGeo = new THREE.BoxGeometry(0.34, 0.32, 2.15);
const curbMat = new THREE.MeshStandardMaterial({ color: 0xb5aa9b, roughness: 0.88 });
const innerWallGeo = new THREE.BoxGeometry(0.45, 0.48, CHUNK_LENGTH);
const innerWallMat = new THREE.MeshStandardMaterial({ color: 0x8f6743, roughness: 0.95 });
const trenchFloorGeo = new THREE.BoxGeometry(1.15, 0.12, CHUNK_LENGTH);
const trenchFloorMat = new THREE.MeshStandardMaterial({ color: 0x4a3b2e, roughness: 1.0 });
const drainTrickleGeo = new THREE.BoxGeometry(0.32, 0.04, CHUNK_LENGTH);
const drainTrickleMat = new THREE.MeshStandardMaterial({ color: 0x241d17, roughness: 0.4 });
const outerWallGeo = new THREE.BoxGeometry(0.42, 0.44, CHUNK_LENGTH);
const outerWallMat = new THREE.MeshStandardMaterial({ color: 0xa89d8e, roughness: 0.9 });
const plankGeo = new THREE.BoxGeometry(1.75, 0.11, 0.52);
const plankMat = new THREE.MeshStandardMaterial({ color: 0x9c663b, roughness: 0.85 });
const vergeGeo = new THREE.BoxGeometry(24, 0.34, CHUNK_LENGTH); // wide ground so buildings can sit close to the road
const vergeMat = new THREE.MeshStandardMaterial({ color: 0xb89368, roughness: 0.95 });

function buildGutterSide(sideSign) {
  const g = new THREE.Group();

  for (let z = -5.2; z <= 5.5; z += 2.33) {
    const block = new THREE.Mesh(curbBlockGeo, curbMat);
    block.position.set(sideSign * 4.35, -0.02, z);
    g.add(block);
  }

  const innerWall = new THREE.Mesh(innerWallGeo, innerWallMat);
  innerWall.position.set(sideSign * 4.72, -0.22, 0);
  innerWall.rotation.z = sideSign * -0.35;
  g.add(innerWall);

  const floor = new THREE.Mesh(trenchFloorGeo, trenchFloorMat);
  floor.position.set(sideSign * 5.25, -0.44, 0);
  g.add(floor);

  const trickle = new THREE.Mesh(drainTrickleGeo, drainTrickleMat);
  trickle.position.set(sideSign * 5.25, -0.38, 0);
  g.add(trickle);

  const outerWall = new THREE.Mesh(outerWallGeo, outerWallMat);
  outerWall.position.set(sideSign * 5.85, -0.22, 0);
  g.add(outerWall);

  const verge = new THREE.Mesh(vergeGeo, vergeMat);
  verge.position.set(sideSign * 18.05, -0.05, 0);
  g.add(verge);

  return g;
}

function addWoodenBridge(parent, sideSign, zCenter) {
  const bridge = new THREE.Group();
  bridge.position.set(sideSign * 5.15, -0.02, zCenter);
  for (let p = -1; p <= 1; p++) {
    const plank = new THREE.Mesh(plankGeo, plankMat);
    plank.position.set(0, 0, p * 0.62);
    plank.rotation.y = (p % 2) * 0.02;
    bridge.add(plank);
  }
  parent.add(bridge);
}

function applyRoadStyleToChunk(chunk, seqIndex) {
  const mode = roadLoopPattern[seqIndex % roadLoopPattern.length];
  if (mode === 'good') {
    chunk.userData.roadMesh.material = goodRoadMat;
    chunk.userData.potholesGroup.visible = false;
  } else {
    chunk.userData.roadMesh.material = seqIndex % 2 === 0 ? roughRoadMatA : roughRoadMatB;
    chunk.userData.potholesGroup.visible = true;
  }
}

function makeAnchor(parent, x, z, list, extra = {}) {
  const a = new THREE.Group();
  a.position.set(x, 0.12, z);
  Object.assign(a.userData, extra);
  parent.add(a);
  list.push(a);
  return a;
}

function faceRoad(obj, side) {
  obj.rotation.y = side > 0 ? SIDE_FACE_RIGHT : SIDE_FACE_LEFT;
}

// Slide a model outwards so its NEAR face (not its centre) sits on the anchor.
// This keeps every building / prop the same distance from the road whatever its depth.
function placeOutward(obj, side) {
  obj.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(obj);
  const centerX = (b.min.x + b.max.x) / 2;
  obj.position.x += -centerX + side * ((b.max.x - b.min.x) / 2);
}

/* ---------- Scenery model lists ---------- */
// Each house is stretched along the road to fill its slot completely.
const houseConfigs = [
  { path: './models/house.glb', height: 9.5, boost: 1.0, maxWidth: 12 },
  { path: './models/wooden_house.glb', height: 10.5, boost: 1.0, maxWidth: 12 },
  { path: './models/building.glb', height: 22.0, boost: 1.0, maxWidth: 12 },
  // extra houses (a model that is missing is simply skipped)
  { path: './models/house1.glb', height: 8.5, boost: 1.0, maxWidth: 12 },
  { path: './models/house2.glb', height: 10.0, boost: 1.0, maxWidth: 12 },
  { path: './models/house3.glb', height: 7.5, boost: 1.0, maxWidth: 12 },
  { path: './models/house4.glb', height: 11.0, boost: 1.0, maxWidth: 12 },
  { path: './models/house5.glb', height: 9.0, boost: 1.0, maxWidth: 12 },
  { path: './models/house6.glb', height: 12.0, boost: 1.0, maxWidth: 12 },
  { path: './models/house7.glb', height: 8.0, boost: 1.0, maxWidth: 12 },
  { path: './models/house8.glb', height: 10.5, boost: 1.0, maxWidth: 12 }
];

const sidePropConfigs = [
  { path: './models/car.glb', height: 2.2, boost: 1.0, maxWidth: 4.4, align: 'along' },
  { path: './models/old_caravan.glb', height: 3.4, boost: 1.0, maxWidth: 4.2, align: 'face' },
  { path: './models/signboard.glb', height: 3.0, boost: 1.0, maxWidth: 3.0, align: 'face' },
  { path: './models/grass.glb', height: 1.2, boost: 1.15, maxWidth: 2.6, align: 'face' },
  { path: './models/cement_bags.glb', height: 1.5, boost: 1.0, maxWidth: 2.8, align: 'face' },
  { path: './models/garbage_bags.glb', height: 2.0, boost: 1.0, maxWidth: 3.4, align: 'face' },
  // in front of the houses
  { path: './models/waterwell.glb', height: 2.4, boost: 1.0, maxWidth: 2.4, align: 'face' },
  { path: './models/ac.glb', height: 1.4, boost: 1.0, maxWidth: 1.8, align: 'face' }
];

// Obstacles.
//  - jumpable: true   -> low enough to jump over
//  - slideUnder: true -> overhead, slide under it
//  - neither          -> solid, switch lanes
const trapConfigs = [
  { path: './models/car3.glb', height: 1.8, boost: 1.05, maxWidth: 2.1, rotY: 0, jumpable: false },
  { path: './models/rusty_old_car.glb', height: 2.4, boost: 1.1, maxWidth: 2.05, rotY: 0, jumpable: false },
  // truck: big, can NOT be jumped over. The file name was written a few different ways,
  // so all spellings are tried (a missing file is simply skipped).
  { path: './models/truck.glb', height: 4.0, boost: 1.2, maxWidth: 2.6, rotY: 0, jumpable: false },
  { path: './models/trunk.glb', height: 4.0, boost: 1.2, maxWidth: 2.6, rotY: 0, jumpable: false },
  { path: './models/truc.glb', height: 4.2, boost: 1.2, maxWidth: 2.6, rotY: 0, jumpable: false },
  { path: './models/roadbarrier.glb', height: 1.0, boost: 1.08, maxWidth: 2.0, rotY: 0, jumpable: true },
  { path: './models/bin.glb', height: 1.1, boost: 1.1, maxWidth: 1.9, rotY: 0, jumpable: true },
  // jump over this one
  { path: './models/obstacle.glb', height: JUMP_OBSTACLE_HEIGHT, boost: 1.0, maxWidth: 2.2, rotY: 0, jumpable: true },
  // slide under these two
  { path: './models/slide.glb', height: SLIDE_OBSTACLE_HEIGHT, boost: 1.0, maxWidth: 2.1, rotY: 0, jumpable: false, slideUnder: true },
  { path: './models/slide1.glb', height: SLIDE_OBSTACLE_HEIGHT, boost: 1.0, maxWidth: 2.1, rotY: 0, jumpable: false, slideUnder: true }
];

// jumpable: can be hopped over.  clearY > 0: "slide under" obstacle, only the part
// above clearY is solid, so a sliding runner passes underneath it.
function finalizeObstacle(obj, jumpable, groundY, clearY = 0) {
  obj.userData.isJumpable = jumpable;
  obj.userData.groundY = groundY;
  obj.position.set(0, 0, 0);
  obj.updateMatrixWorld(true);
  const lb = new THREE.Box3().setFromObject(obj);
  if (clearY > 0) {
    lb.min.y = Math.min(clearY, lb.max.y - 0.5); // never let the free gap go above the model's own top
    obj.userData.isSlideUnder = true;
  }
  obj.userData.localBox = lb;
}

/* ---------- Coins, pickups, crash effect assets ---------- */
const coinGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.15, 16);
coinGeo.rotateX(Math.PI / 2);
const coinMat = new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0x332200 });

/* ---------- Traffic: trotros and okadas, low-poly, built in code ---------- */
// Both face +Z (towards the camera) when rotation.y is 0.
const TROTRO_LIVERY = [0xf4f1e8, 0xf2c230, 0x2f6fb5, 0xd9d9d9, 0x3a8f5c];
const TROTRO_SLOGANS = ['God Is King', 'Sea Never Dry', 'Psalm 23', 'No Time To Check Time', 'Still Standing', 'Fear Woman', 'Nyame Bekyere', 'Who Knows Tomorrow'];
const sloganTextures = TROTRO_SLOGANS.map((text) => {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 112;
  const x = c.getContext('2d');
  x.fillStyle = '#f7f3e6'; x.fillRect(0, 0, 512, 112);
  x.strokeStyle = '#b3261e'; x.lineWidth = 10; x.strokeRect(5, 5, 502, 102);
  x.fillStyle = '#b3261e'; x.font = 'bold 54px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, 256, 58, 480);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
});
const vMat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05, ...extra });
const darkGlass = vMat(0x1d2329, { roughness: 0.3 });
const tyreMat = vMat(0x151515, { roughness: 0.95 });
const headlightMat = vMat(0xfff3b0, { emissive: 0xffe08a, emissiveIntensity: 0.9 });
const tailMat = vMat(0xb3261e, { emissive: 0x7a0f0a, emissiveIntensity: 0.6 });
const ROOF_Y = 2.1;                      // top of a trotro's roof rack: you can run along it
const RAMP_LEN = 2.6;                    // a plank ramp up the back of a parked trotro
const vBox = (w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); return m; };
function wheel(r, w, x, y, z) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 14), tyreMat);
  m.rotation.z = Math.PI / 2; m.position.set(x, y, z);
  return m;
}
function buildTrotro() {
  const g = new THREE.Group(), body = vMat(pickRandom(TROTRO_LIVERY));
  g.add(vBox(1.9, 1.55, 4.8, body, 0, 1.2, 0));                           // body
  g.add(vBox(1.94, 0.55, 3.7, darkGlass, 0, 1.6, -0.35));                  // side windows
  g.add(vBox(1.7, 0.6, 0.06, darkGlass, 0, 1.55, 2.41));                   // windscreen
  g.add(vBox(1.92, 0.12, 4.82, vMat(0x2b2b2b), 0, 0.5, 0));                // bumper line
  g.add(vBox(1.92, 0.14, 4.82, vMat(0xb3261e), 0, 1.0, 0));                // stripe
  g.add(vBox(1.6, 0.12, 3.4, vMat(0x4a4a4a), 0, 2.04, -0.3));              // roof rack
  g.add(vBox(0.3, 0.16, 0.05, headlightMat, -0.62, 0.78, 2.42), vBox(0.3, 0.16, 0.05, headlightMat, 0.62, 0.78, 2.42));
  g.add(vBox(0.22, 0.2, 0.05, tailMat, -0.75, 0.85, -2.42), vBox(0.22, 0.2, 0.05, tailMat, 0.75, 0.85, -2.42));
  const sign = (z, ry) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 0.37), new THREE.MeshBasicMaterial({ map: pickRandom(sloganTextures) }));
    m.position.set(0, 1.96, z); m.rotation.y = ry; return m;
  };
  g.add(sign(2.43, 0), sign(-2.43, Math.PI));                              // slogan front and back
  for (const [x, z] of [[-0.86, 1.6], [0.86, 1.6], [-0.86, -1.6], [0.86, -1.6]]) g.add(wheel(0.38, 0.28, x, 0.38, z));
  return g;
}
function buildRamp() {                   // sits behind the bus's back (local -Z), rising to the roof
  const g = new THREE.Group(), wood = vMat(0x9c663b, { roughness: 0.9 }), len = Math.hypot(RAMP_LEN, ROOF_Y);
  for (const x of [-0.5, 0, 0.5]) {
    const plank = vBox(0.42, 0.08, len, wood, x, 0, 0);
    g.add(plank);
  }
  g.position.set(0, ROOF_Y / 2, -2.4 - RAMP_LEN / 2);
  g.rotation.x = -Math.atan2(ROOF_Y, RAMP_LEN);
  return g;
}
function buildOkada() {
  const g = new THREE.Group(), paint = vMat(pickRandom([0xc0392b, 0x1f5fa8, 0x222222, 0x2e8b57]));
  const shirt = vMat(pickRandom([0xe8e8e8, 0xf1c232, 0x2a7ab0, 0xd35400])), skin = vMat(0x3e2618), helmet = vMat(pickRandom([0x111111, 0xd62828, 0xf5f5f5]));
  g.add(wheel(0.33, 0.12, 0, 0.33, 0.72), wheel(0.33, 0.12, 0, 0.33, -0.72));
  g.add(vBox(0.32, 0.32, 1.2, paint, 0, 0.62, 0));                         // tank and frame
  g.add(vBox(0.36, 0.14, 0.7, vMat(0x1a1a1a), 0, 0.84, -0.3));             // seat
  g.add(vBox(0.7, 0.05, 0.05, vMat(0x888888), 0, 1.08, 0.58));             // handlebars
  g.add(vBox(0.14, 0.1, 0.05, headlightMat, 0, 0.92, 0.72));               // headlight
  // rider, leaning on the bars
  g.add(vBox(0.2, 0.18, 0.6, vMat(0x2a3550), -0.14, 0.98, -0.1), vBox(0.2, 0.18, 0.6, vMat(0x2a3550), 0.14, 0.98, -0.1));   // thighs
  const torso = vBox(0.46, 0.6, 0.28, shirt, 0, 1.3, -0.18); torso.rotation.x = 0.3; g.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), helmet); head.position.set(0, 1.72, 0.0); g.add(head);
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), skin); face.position.set(0, 1.66, 0.07); g.add(face);
  for (const sx of [-1, 1]) { const arm = vBox(0.1, 0.1, 0.52, shirt, sx * 0.28, 1.25, 0.25); arm.rotation.x = 0.45; g.add(arm); }
  return g;
}

const fallbackObsGeo = new THREE.BoxGeometry(1.6, 1.6, 2.6);
const fallbackObsMat = new THREE.MeshStandardMaterial({ color: 0xd62828 });

const speedLineGeo = new THREE.BoxGeometry(0.04, 0.04, 3.8);
const speedLineMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 });

function createMagnetPickupMesh() {
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(new THREE.OctahedronGeometry(0.68, 0), new THREE.MeshBasicMaterial({ color: 0xff4d6d, wireframe: true }))
  );
  const magMat = new THREE.MeshStandardMaterial({ color: 0xe63946, roughness: 0.35, metalness: 0.4 });
  const tipMat = new THREE.MeshStandardMaterial({ color: 0xf1faee, roughness: 0.3, metalness: 0.7 });

  const parts = [
    [new THREE.BoxGeometry(0.2, 0.52, 0.22), magMat, -0.24, 0.05],
    [new THREE.BoxGeometry(0.2, 0.52, 0.22), magMat, 0.24, 0.05],
    [new THREE.BoxGeometry(0.68, 0.2, 0.22), magMat, 0, -0.18],
    [new THREE.BoxGeometry(0.2, 0.14, 0.22), tipMat, -0.24, 0.34],
    [new THREE.BoxGeometry(0.2, 0.14, 0.22), tipMat, 0.24, 0.34]
  ];
  parts.forEach(([geo, mat, x, y]) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, 0);
    group.add(m);
  });
  group.userData.type = 'magnet';
  return group;
}

function createBoostPickupMesh() {
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(
      new THREE.TorusGeometry(0.58, 0.07, 10, 24),
      new THREE.MeshStandardMaterial({ color: 0x00e5ff, emissive: 0x005f73, roughness: 0.25, metalness: 0.5 })
    )
  );
  const core = new THREE.Mesh(
    new THREE.ConeGeometry(0.36, 0.85, 6),
    new THREE.MeshStandardMaterial({ color: 0xff9f1c, emissive: 0x5c2b00, roughness: 0.3, metalness: 0.4 })
  );
  core.rotation.x = -Math.PI / 2;
  group.add(core);
  group.userData.type = 'boost';
  return group;
}

function createFlightPickupMesh() {
  const group = new THREE.Group();
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.62, 0.06, 10, 24),
    new THREE.MeshStandardMaterial({ color: 0xb5ff5e, emissive: 0x2b5900, roughness: 0.3, metalness: 0.4 })
  );
  halo.rotation.x = Math.PI / 2;
  group.add(halo);

  const podMat = new THREE.MeshStandardMaterial({ color: 0x8338ec, emissive: 0x240046, roughness: 0.3, metalness: 0.4 });
  [-0.28, 0.28].forEach((x) => {
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.7, 10), podMat);
    pod.position.set(x, 0, 0);
    group.add(pod);
  });
  group.userData.type = 'flight';
  return group;
}

const crashAssets = (function () {
  const mk = (inner, outer) => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {
    smokeTex: mk('rgba(110,105,100,0.9)', 'rgba(110,105,100,0)'),
    flashTex: mk('rgba(255,245,200,1)', 'rgba(255,140,40,0)'),
    cubeGeo: new THREE.BoxGeometry(0.17, 0.17, 0.17)
  };
})();

/* =====================================================================
   2. HUD (one per player)
   ===================================================================== */
function createHud(idx) {
  const hud = { root: null };
  const sfx = idx === 0 ? '' : `-p${idx + 1}`;

  // Player 1 re-uses #score / #coins / #speed-tier / #powerups if the page already has them
  let scoreEl = idx === 0 ? document.getElementById('score') : null;
  if (!scoreEl) {
    hud.root = document.createElement('div');
    hud.root.style.cssText =
      'position:fixed;top:14px;left:16px;z-index:10;color:#fff;font-family:system-ui,sans-serif;font-weight:800;font-size:28px;text-shadow:0 2px 4px rgba(0,0,0,.5);pointer-events:none;';
    scoreEl = document.createElement('div');
    scoreEl.id = `score${sfx}`;
    scoreEl.textContent = '0';
    hud.root.appendChild(scoreEl);
    document.body.appendChild(hud.root);
  }

  let coinEl = idx === 0 ? document.getElementById('coins') : null;
  let speedTierEl = idx === 0 ? document.getElementById('speed-tier') : null;
  let powerUpHudEl = idx === 0 ? document.getElementById('powerups') : null;

  if (!coinEl && scoreEl.parentElement) {
    coinEl = document.createElement('div');
    coinEl.id = `coins${sfx}`;
    coinEl.style.cssText = 'margin-top:6px;font-size:0.82em;font-weight:700;color:#ffd166;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
    scoreEl.insertAdjacentElement('afterend', coinEl);
  }
  if (!speedTierEl && coinEl) {
    speedTierEl = document.createElement('div');
    speedTierEl.id = `speed-tier${sfx}`;
    speedTierEl.style.cssText =
      'margin-top:6px;font-size:13px;font-weight:800;letter-spacing:.5px;color:#fff;background:rgba(20,28,38,.78);padding:4px 10px;border-radius:6px;display:inline-block;transition:opacity .2s ease,transform .2s ease;';
    coinEl.insertAdjacentElement('afterend', speedTierEl);
  }
  if (!powerUpHudEl && speedTierEl) {
    powerUpHudEl = document.createElement('div');
    powerUpHudEl.id = `powerups${sfx}`;
    powerUpHudEl.style.cssText = 'margin-top:8px;display:flex;flex-direction:column;gap:6px;min-width:185px;';
    speedTierEl.insertAdjacentElement('afterend', powerUpHudEl);
  }

  // Player tag (2-player mode only)
  const tagEl = document.createElement('div');
  tagEl.style.cssText =
    'position:fixed;left:50%;transform:translateX(-50%);z-index:12;display:none;font-family:system-ui,sans-serif;font-size:13px;font-weight:800;letter-spacing:.5px;color:#fff;background:rgba(20,28,38,.78);padding:4px 12px;border-radius:999px;pointer-events:none;white-space:nowrap;';
  tagEl.textContent = idx === 0 ? 'PLAYER 1 · W A S D' : 'PLAYER 2 · ← ↑ ↓ →';
  document.body.appendChild(tagEl);

  // "Crashed" banner shown over one half while the other player is still running
  const bannerEl = document.createElement('div');
  bannerEl.style.cssText =
    'position:fixed;left:0;width:100%;z-index:40;display:none;flex-direction:column;align-items:center;justify-content:center;gap:6px;background:rgba(10,16,24,.5);color:#fff;font-family:system-ui,sans-serif;font-size:clamp(22px,5vw,38px);font-weight:900;text-align:center;text-shadow:0 3px 0 rgba(0,0,0,.35);pointer-events:none;';
  document.body.appendChild(bannerEl);

  hud.scoreEl = scoreEl;
  hud.coinEl = coinEl;
  if (scoreEl.parentElement) {
    hud.heatEl = document.createElement('div');
    hud.heatEl.textContent = "They're on you!";
    hud.heatEl.style.cssText = 'display:none;margin-top:6px;font-size:0.82em;font-weight:800;color:#ff3b30;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
    (speedTierEl || coinEl || scoreEl).insertAdjacentElement('afterend', hud.heatEl);
    hud.waterEl = document.createElement('div');
    hud.waterEl.style.cssText = 'display:none;margin-top:6px;font-size:0.82em;font-weight:800;color:#bfe9ff;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
    hud.heatEl.insertAdjacentElement('afterend', hud.waterEl);
    hud.msgEl = document.createElement('div');
    hud.msgEl.style.cssText = 'display:none;margin-top:6px;font-size:0.82em;font-weight:800;color:#ffd166;text-shadow:0 2px 4px rgba(0,0,0,0.5);';
    hud.waterEl.insertAdjacentElement('afterend', hud.msgEl);
  }
  hud.speedTierEl = speedTierEl;
  hud.powerUpHudEl = powerUpHudEl;
  hud.tagEl = tagEl;
  hud.bannerEl = bannerEl;

  // top / height are in CSS pixels
  hud.layout = (top, height, twoPlayer) => {
    if (hud.root) hud.root.style.top = `${top + 14}px`;
    tagEl.style.top = `${top + 12}px`;
    tagEl.style.display = twoPlayer ? 'block' : 'none';
    bannerEl.style.top = `${top}px`;
    bannerEl.style.height = `${height}px`;
  };
  hud.setVisible = (v) => {
    if (hud.root) hud.root.style.display = v ? '' : 'none';
    if (!v) {
      tagEl.style.display = 'none';
      bannerEl.style.display = 'none';
    }
  };
  return hud;
}

/* =====================================================================
   3. One complete game (scene, runner, road, obstacles, HUD).
      1 player = one of these, 2 players = two of these in a split screen.
   ===================================================================== */
function createGame(idx) {
  /* ---------- Scene, camera, lights ---------- */
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xd6ecf9);
  scene.fog = new THREE.Fog(0xd6ecf9, 30, 90); // matches the sky horizon so distance fades into haze

  const camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.1, 140);
  camera.position.set(0, BASE_CAM_Y, 8.0);
  const camLookTarget = new THREE.Vector3(0, BASE_LOOK_Y, -5);
  camera.lookAt(camLookTarget);

  const ambient = new THREE.AmbientLight(0xfff6e5, 0.9);
  scene.add(ambient);
  const sunLight = new THREE.DirectionalLight(0xfff1d6, 1.25);
  sunLight.position.set(7, 13, 8);
  scene.add(sunLight);

  const skyClouds = buildSky(scene);
  const skyDome = scene.children.find((o) => o.isMesh && o.material.side === THREE.BackSide);
  const skySun = scene.children.find((o) => o.isSprite && o.scale.x === 46);
  const hud = createHud(idx);

  /* ---------- State ---------- */
  let playing = false;
  let over = false;
  let result = { score: 0, coins: 0 };

  let score = 0;
  let distance = 0;
  let coinCount = 0;
  let currentTierIndex = 0;
  let runSpeed = BASE_SPEED;
  let tierToastTimer = 0;

  let magnetTimer = 0;
  let boostTimer = 0;
  let flightTimer = 0;
  let graceTimer = 0; // short safety window after boost / flight ends

  let powerUpCooldown = FIRST_POWERUP_AT;
  let airCoinSpawnTimer = 0;
  let distToNextWave = 30;
  // 2-player race: the street comes from one seed and each wave from the distance it's due at, never from how
  // either player is doing, so both players run the same course. rand is only for what builds that course.
  let race = false, rand = Math.random, waveD = 0, rival = null, rivalFig = null, blockT = 0;
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const courseSpeed = () => (race ? Math.min(MAX_SPEED, BASE_SPEED + waveD * SPEED_RAMP) : runSpeed);

  /* ---------- Player ---------- */
  const playerRoot = new THREE.Group();
  scene.add(playerRoot);
  const playerVisual = new THREE.Group();
  playerRoot.add(playerVisual);

  // Placeholder until ./models/person.glb arrives
  const fallbackPlayerMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, STAND_HEIGHT, 0.8),
    new THREE.MeshStandardMaterial({ color: idx === 0 ? 0xffb703 : 0x4cc9f0 })
  );
  fallbackPlayerMesh.position.set(0, STAND_HEIGHT / 2, 0);
  playerVisual.add(fallbackPlayerMesh);

  let currentLane = 1;
  let stumbleTimer = 0;   // the Stumble clip is playing
  let heatTimer = 0;      // the boys are on your heels: stumble again before it runs out and they have you
  let lastMoveAt = -9;    // when jump or slide was last pressed (a mistimed move is a stumble, not a crash)
  let runTime = 0;
  let caught = false;
  const stumbledOn = new Set();
  let velocityY = 0;
  let isJumping = false;
  let isSliding = false;
  let slideTimer = 0;

  // swiping into the side of something beside you: you bounce off it and stumble
  function floorUnder(x, z = 0, y = playerRoot.position.y) {
    let floor = 0;
    for (const o of obstacles) {
      if (!o.visible || o.userData.vehicle !== 'trotro' || Math.abs(o.position.x - x) > 0.95) continue;
      const u = z - o.position.z;                  // where you are along it: the bus spans |u| <= 2.4, its ramp 2.4..2.4+RAMP_LEN
      const reach = y > ROOF_Y - 0.1 ? SHORT_GAP / 2 + 0.05 : 0;   // up top, short gaps carry you across
      // a roof only holds you if you're up there: run off one into a gap and you drop past the next one's back
      if (Math.abs(u) <= 2.4 + reach && y > ROOF_Y - 0.25) floor = Math.max(floor, ROOF_Y);
      else if (o.userData.ramp.visible && u > 2.4 && u <= 2.4 + RAMP_LEN) floor = Math.max(floor, (ROOF_Y * (2.4 + RAMP_LEN - u)) / RAMP_LEN);
    }
    if (piece && piece.kind === 'flood' && Math.abs(x) < 4.4) floor = Math.max(floor, slideY(pieceGroup.position.z - z));
    if (piece && piece.kind === 'roofs' && Math.abs(x - LANES[piece.lane]) < 1.3) {
      const zs = pieceGroup.position.z, d = zs - z;             // how far into the set piece
      if (d >= 0 && d <= RAMP_B) floor = Math.max(floor, (ROOF_B * d) / RAMP_B);
      // a roof only holds you if you're up there: from the ground its wall is in the way
      if (y > ROOF_B - 0.4) for (const b of piece.blocks) if (z <= zs + b.z0 + 0.05 && z >= zs + b.z1 - 0.05) floor = Math.max(floor, ROOF_B);
    }
    if (piece && piece.kind === 'balcony') {
      const d = pieceGroup.position.z - z, ex = LANES[piece.lane], bx = piece.bx;
      const between = Math.min(ex, bx) - 0.4 <= x && x <= Math.max(ex, bx) + 0.4;
      if (Math.abs(x - ex) < 0.95 && d >= 0 && d <= BAL_RAMP) floor = Math.max(floor, (BAL_H * d) / BAL_RAMP);   // the plank ramp
      if (between && d > BAL_RAMP - 0.2 && d <= BAL_RAMP + 3 && y > BAL_H - 0.5) floor = Math.max(floor, BAL_H);   // its top carries you out
      if (onBalcony && d >= BAL_RAMP && d <= piece.deckEnd && !piece.cracks.some((c) => c.snapped && Math.abs(d - c.d) < 0.9)) floor = Math.max(floor, BAL_H);
      for (const b of piece.bridges) {                // the plank across from a trotro roof
        if (Math.abs(d - b.d) < 2.4 && between && y > 1.5) floor = Math.max(floor, ROOF_Y + ((BAL_H - ROOF_Y) * Math.min(1, Math.abs(x - ex) / Math.abs(bx - ex))));
      }
    }
    return floor;
  }
  function laneBlocked(lane) {
    if (playerRoot.position.y > 1.2 || flightTimer > 0) return false;
    return obstacles.some((o) => {
      if (!o.visible || Math.abs(o.position.x - LANES[lane]) > 0.9) return false;
      const lb = o.userData.localBox;
      return o.position.z + lb.min.z < 0.5 && o.position.z + lb.max.z > -0.5 && !(o.userData.isJumpable && playerRoot.position.y > lb.max.y - 0.15);
    });
  }
  function shift(lane) {
    if (!playing || zipping) return;
    if (piece && piece.kind === 'balcony') {
      const outward = Math.sign(lane - currentLane) === piece.side;
      if (onBalcony && !outward) { onBalcony = false; return; }          // step off the edge: down to the street (or a trotro roof)
      // up on a trotro roof beside a plank: swiping out walks the plank onto the balcony
      const d = pieceGroup.position.z;
      if (!onBalcony && outward && currentLane === piece.lane && playerRoot.position.y > 1.8 && piece.bridges.some((b) => Math.abs(d - b.d) < 2.6)) {
        onBalcony = true;
        return;
      }
    }
    // in a race, stepping into the lane your rival is in beside you: you shove them across, or bounce off if they can't go
    const rv = race && rival && rival.isPlaying() && lane >= 0 && lane <= 2 ? rival.pose() : null;
    if (rv && rv.lane === lane && Math.abs(rv.dist - distance) < 1.2 && Math.abs(rv.y - playerRoot.position.y) < 1.2 && !rival.shove(lane - currentLane)) {
      bumpT = 0.15; bumpDir = lane - currentLane;
      return;
    }
    if (lane < 0 || lane > 2) {                       // already in the edge lane: you run into the side of the street
      if (flightTimer > 0 || boostTimer > 0) return;
      bumpT = 0.15; bumpDir = lane < 0 ? -1 : 1;
      if (inForest) forestHurt(); else stumble();
      return;
    }
    const beside = hawkers.find((h) => (h.state === 'stand' || h.state === 'walk') && Math.abs(h.g.position.z) < 0.9 && Math.abs(h.x - LANES[lane]) < 0.75);
    if (beside && playerRoot.position.y < 2.0) { hitHawker(beside); return; }
    if (laneBlocked(lane)) stumble();
    else currentLane = lane;
  }
  let bumpT = 0, bumpDir = 1;
  function moveLeft() { if (turn) return; if (!tryTurn(1)) shift(currentLane - 1); }
  function moveRight() { if (turn) return; if (!tryTurn(-1)) shift(currentLane + 1); }
  function stumble() {
    if (boostTimer > 0 || flightTimer > 0 || graceTimer > 0 || stumbleTimer > 0) return;
    if (heatTimer > 0) { caught = true; endGame(); return; }
    sfx.stumble();
    heatTimer = 7;
    stumbleTimer = 0.8;
    runSpeed *= 0.7;
    if (actions.stumble) actions.stumble.timeScale = 1.6;
  }
  let jumpFromY = 0;
  function jump() {
    if (zipping) return;
    if (playing) lastMoveAt = runTime;
    if (playing && !isJumping && flightTimer <= 0) {
      jumpFromY = playerRoot.position.y;
      isJumping = true;
      isSliding = false;
      slideTimer = 0;
      velocityY = JUMP_FORCE;
      sfx.jump();
    }
  }
  function slide() {
    if (!playing || flightTimer > 0 || zipping) return;
    lastMoveAt = runTime;
    if (isJumping) {
      // Subway style: swipe down in the air drops you back to the ground fast
      velocityY = Math.min(velocityY, -24);
      return;
    }
    if (!isSliding) {
      isSliding = true;
      slideTimer = 0.65;
    }
  }
  function act(action) {
    if (action === 'left') moveLeft();
    else if (action === 'right') moveRight();
    else if (action === 'jump') jump();
    else if (action === 'slide') slide();
    else if (action === 'throw') { if (inForest) shootStone(); else throwWater(); }
  }

  /* ---------- Body animation: clips if the model has them, bones if not ---------- */
  let personModel = null;
  let mixer = null;
  const actions = {}; // run, jump, slide, idle
  let activeAction = null;
  let clipDriven = false;
  let useSquashForSlide = true;

  const rig = { lThigh: null, rThigh: null, lKnee: null, rKnee: null, lArm: null, rArm: null, lElbow: null, rElbow: null };
  let rigFound = false;
  const pose = { lThigh: 0, rThigh: 0, lKnee: 0, rKnee: 0, lArm: 0, rArm: 0, lElbow: 0, rElbow: 0 };
  let runPhase = 0;
  let leanX = 0;

  function detectSide(raw) {
    const n = raw.toLowerCase();
    if (n.includes('left')) return 'l';
    if (n.includes('right')) return 'r';
    if (/(^|[._\-:\s])l([._\-:\s\d]|$)/.test(n)) return 'l';
    if (/(^|[._\-:\s])r([._\-:\s\d]|$)/.test(n)) return 'r';
    return null;
  }

  function classifyBone(raw) {
    const n = raw.toLowerCase();
    if (n.includes('armature')) return null;
    if (/(finger|thumb|index|middle|ring|pinky|toe|foot|hand|twist|roll|end|_ik|ik_|helper|pole|corrective)/.test(n)) return null;
    if (/(forearm|lowerarm|lowarm|elbow)/.test(n)) return 'elbow';
    if (/(upperarm|uparm|upper_arm)/.test(n)) return 'arm';
    if (/arm/.test(n)) return 'arm';
    if (/(lowerleg|calf|shin|lowleg|knee)/.test(n)) return 'knee';
    if (/(upleg|upperleg|thigh|upper_leg)/.test(n)) return 'thigh';
    if (/leg/.test(n)) return 'legPlain';
    return null;
  }

  function makeRigEntry(bone) {
    if (!bone) return null;
    const parentQ = new THREE.Quaternion();
    if (bone.parent) bone.parent.getWorldQuaternion(parentQ);
    return {
      bone,
      restQ: bone.quaternion.clone(),
      parentQ,
      parentQInv: parentQ.clone().invert()
    };
  }

  function buildRig(root) {
    let hasBones = false;
    root.traverse((o) => {
      if (o.isBone) hasBones = true;
    });

    const found = { l: {}, r: {} };
    root.traverse((o) => {
      if (hasBones && !o.isBone) return;
      const raw = o.name || '';
      if (!raw) return;
      const side = detectSide(raw);
      if (!side) return;
      const part = classifyBone(raw);
      if (!part) return;
      if (!found[side][part]) found[side][part] = o;
    });

    ['l', 'r'].forEach((s) => {
      const f = found[s];
      // Mixamo style: "LeftUpLeg" = thigh, "LeftLeg" = shin. Simple rigs: "Leg.L" = whole leg.
      if (!f.thigh && f.legPlain) f.thigh = f.legPlain;
      else if (f.thigh && f.legPlain && !f.knee) f.knee = f.legPlain;
    });

    root.updateWorldMatrix(true, true);
    rig.lThigh = makeRigEntry(found.l.thigh);
    rig.rThigh = makeRigEntry(found.r.thigh);
    rig.lKnee = makeRigEntry(found.l.knee);
    rig.rKnee = makeRigEntry(found.r.knee);
    rig.lArm = makeRigEntry(found.l.arm);
    rig.rArm = makeRigEntry(found.r.arm);
    rig.lElbow = makeRigEntry(found.l.elbow);
    rig.rElbow = makeRigEntry(found.r.elbow);
    rigFound = !!(rig.lThigh || rig.rThigh || rig.lArm || rig.rArm);
    console.log(`Player ${idx + 1} rig found:`, rigFound, Object.fromEntries(Object.entries(rig).map(([k, v]) => [k, v ? v.bone.name : null])));
  }

  const AXIS_X = new THREE.Vector3(1, 0, 0);
  const tmpQ = new THREE.Quaternion();

  // Rotate a bone around the character's side-to-side axis, independent of how
  // the bone happens to be oriented in the file.
  function poseBone(entry, angle) {
    if (!entry) return;
    tmpQ.setFromAxisAngle(AXIS_X, angle);
    entry.bone.quaternion
      .copy(entry.parentQInv)
      .multiply(tmpQ)
      .multiply(entry.parentQ)
      .multiply(entry.restQ);
  }

  function updateProceduralPose(delta, mode) {
    const T = { lThigh: 0, rThigh: 0, lKnee: 0, rKnee: 0, lArm: 0, rArm: 0, lElbow: 0.15, rElbow: 0.15 };
    let targetLean = 0;
    let bob = 0;

    if (mode === 'run') {
      runPhase += delta * runSpeed * 0.62;
      const s = Math.sin(runPhase);
      const c = Math.cos(runPhase);
      T.lThigh = s * 0.95;
      T.rThigh = -s * 0.95;
      T.lKnee = -0.1 - Math.max(0, c) * 1.3;
      T.rKnee = -0.1 - Math.max(0, -c) * 1.3;
      T.lArm = -s * 0.85;
      T.rArm = s * 0.85;
      T.lElbow = T.rElbow = 1.1;
      targetLean = -0.09;
      bob = Math.abs(Math.sin(runPhase)) * 0.07;
    } else if (mode === 'jump') {
      T.lThigh = 1.0;
      T.rThigh = -0.3;
      T.lKnee = -1.1;
      T.rKnee = -0.4;
      T.lArm = T.rArm = 2.2;
      T.lElbow = T.rElbow = 0.2;
      targetLean = -0.05;
    } else if (mode === 'slide') {
      T.lThigh = T.rThigh = 1.3;
      T.lKnee = T.rKnee = -0.3;
      T.lArm = T.rArm = 0.9;
      T.lElbow = T.rElbow = 0.6;
      targetLean = 0.45;
    } else if (mode === 'fly') {
      T.lThigh = T.rThigh = -0.35;
      T.lKnee = T.rKnee = -0.3;
      T.lArm = T.rArm = 2.9;
      T.lElbow = T.rElbow = 0;
      targetLean = -0.8;
    } else {
      // idle: gentle breathing sway
      const t = clock.elapsedTime;
      T.lArm = Math.sin(t * 1.6) * 0.04;
      T.rArm = -Math.sin(t * 1.6) * 0.04;
    }

    const k = Math.min(1, 16 * delta);
    for (const key of Object.keys(pose)) {
      pose[key] += (T[key] - pose[key]) * k;
    }
    leanX += (targetLean - leanX) * Math.min(1, 12 * delta);

    if (rigFound) {
      poseBone(rig.lThigh, pose.lThigh);
      poseBone(rig.rThigh, pose.rThigh);
      poseBone(rig.lKnee, pose.lKnee);
      poseBone(rig.rKnee, pose.rKnee);
      poseBone(rig.lArm, pose.lArm);
      poseBone(rig.rArm, pose.rArm);
      poseBone(rig.lElbow, pose.lElbow);
      poseBone(rig.rElbow, pose.rElbow);
      playerVisual.position.y = bob;
    } else if (personModel) {
      // Model has no usable skeleton: fake the run with a bounce and sway
      personModel.position.y = bob * 1.6;
      personModel.rotation.z = mode === 'run' ? Math.sin(runPhase) * 0.07 : 0;
    }
  }

  function findClip(clips, words) {
    return clips.find((c) => words.some((w) => c.name.toLowerCase().includes(w)));
  }

  const chasers = [];
  const trail = [];       // {t, x, y, mode}: where you were, so the boys run the same line you did
  const CHASE_FAR = 11, CHASE_NEAR = [2.3, 3.4], CHASE_GRAB = [0.75, 1.5];
  function makeFigure(res, look, idleNames) {
    const clips = res.gltf.animations || [];
    const clip = (...w) => clips.find((c) => w.includes(c.name)) || findClip(clips, w.map((x) => x.toLowerCase()));
    const g = SkeletonUtils.clone(res.model);
    g.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material.name;   // plain skin: never the face photo
      o.material = new THREE.MeshLambertMaterial({ color: look[name] ?? 0x3e2618, name });
      o.frustumCulled = false;
    });
    g.visible = false;
    scene.add(g);
    const m = new THREE.AnimationMixer(g), act = {};
    for (const [k, w] of [['run', ['Sprint', 'run']], ['jump', ['RunJump', 'jump']], ['slide', ['Slide', 'slide']], ['idle', idleNames]]) {
      const c = clip(...w);
      if (c) act[k] = m.clipAction(c);
    }
    for (const k of ['jump', 'slide']) if (act[k]) { act[k].setLoop(THREE.LoopOnce, 1); act[k].clampWhenFinished = true; }
    if (act.jump && actions.jump) act.jump.timeScale = actions.jump.timeScale;
    if (act.slide && actions.slide) act.slide.timeScale = actions.slide.timeScale;
    if (act.run) act.run.play();
    return { g, m, act, cur: act.run };
  }
  const HAWKER_CALLS = ['Pure water! Pure water!', 'Hot bofrot!', 'Kelewele! Kelewele!', 'Sweet oranges!', 'Agoo! Buy bread!', 'Groundnuts!'];
  const HAWKER_ANGRY = ['Ei! My pan!', 'Foolish boy!', 'You will pay for it!', 'Look where you go!'];
  const GOODS = [[0xf28c28, 'ball'], [0xf5f5f5, 'sachet'], [0xc8893b, 'loaf'], [0xd9b25f, 'ball']];
  function bubbleTexture(text, angry) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = angry ? '#ffe1dc' : '#fffaf0'; x.strokeStyle = angry ? '#c0392b' : '#333';
    x.lineWidth = 8;
    x.beginPath(); x.roundRect(8, 8, 496, 96, 40); x.fill(); x.stroke();
    x.beginPath(); x.moveTo(236, 102); x.lineTo(256, 126); x.lineTo(276, 102); x.fill();
    x.fillStyle = angry ? '#c0392b' : '#222'; x.font = 'bold 46px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(text, 256, 58, 470);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const hawkers = [];
  function makeHawkers(res) {
    const clips = res.gltf.animations || [];
    for (let i = 0; i < 3; i++) {
      const wrap = pickRandom([0xe63946, 0x2a9d8f, 0xf4a261, 0x7b2cbf, 0x1d70b8]);
      const h = makeFigure(res, { M_hair: 0x111111, M_shirt: wrap, M_pants: pickRandom([0xf1c232, 0x1d3557, 0xe76f51]), M_shoes: 0x6b4226 }, ['Idle', 'idle']);
      const walk = clips.find((c) => c.name === 'Walk') || findClip(clips, ['walk']);
      if (walk) h.act.walk = h.m.clipAction(walk);
      const hit = clips.find((c) => c.name === 'Stumble');
      if (hit) { h.act.hit = h.m.clipAction(hit); h.act.hit.setLoop(THREE.LoopOnce, 1); h.act.hit.clampWhenFinished = true; }
      // a pan of goods on her head
      let head = null;
      h.g.traverse((o) => { if (!head && o.isBone && /head/i.test(o.name)) head = o; });
      const pan = new THREE.Group();
      pan.add(new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.24, 0.12, 16), vMat(0xb8bcc2, { metalness: 0.5, roughness: 0.4 })));
      const [col, kind] = GOODS[i % GOODS.length];
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * Math.PI * 2, r = k === 6 ? 0 : 0.17;
        const item = kind === 'ball' ? new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), vMat(col))
          : kind === 'sachet' ? new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 0.1), vMat(col, { roughness: 0.3 }))
          : new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.14, 3, 6), vMat(col));
        item.position.set(Math.cos(a) * r, 0.1 + (k === 6 ? 0.06 : 0), Math.sin(a) * r);
        item.rotation.y = a;
        pan.add(item);
      }
      h.g.add(pan);
      if (head) {
        h.g.updateMatrixWorld(true);
        const hp = new THREE.Vector3(); head.getWorldPosition(hp);
        pan.position.copy(hp).add(new THREE.Vector3(0, 0.34, 0));   // sits on top of the head
        head.attach(pan);
      } else pan.position.set(0, STAND_HEIGHT + 0.1, 0);
      const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture(pickRandom(HAWKER_CALLS)), depthTest: false }));
      bubble.scale.set(3.2, 0.8, 1); bubble.position.set(0, STAND_HEIGHT + 1.15, 0); bubble.renderOrder = 10;
      h.g.add(bubble);
      Object.assign(h, { bubble, state: 'off', lane: 1, x: 0, side: 1 });
      hawkers.push(h);
    }
  }
  // a hawker waits on the verge in a gap between obstacle rows, then steps into your lane as you come
  function spawnHawker(zPos) {
    const h = hawkers.find((k) => k.state === 'off');
    if (!h) return;
    h.side = Math.random() < 0.5 ? -1 : 1;
    h.x = h.side * 4.3; h.state = 'wait'; h.hitDone = false;
    h.g.position.set(h.x, 0, zPos); h.g.rotation.y = Math.PI; h.g.visible = true;
    h.call = pickRandom(HAWKER_CALLS);
    h.bubble.material.map = bubbleTexture(h.call); h.bubble.visible = false;
    chaserPlay(h, 'idle');
  }
  function updateHawkers(delta, step) {
    for (const h of hawkers) {
      if (h.state === 'off') continue;
      const z = (h.g.position.z += step);
      if (z > 12) { h.state = 'off'; h.g.visible = false; continue; }
      if (h.state === 'wait' && z > -26) {                // step out into the lane you're in now
        h.lane = currentLane; h.state = 'walk';
        h.g.rotation.y = h.side < 0 ? -Math.PI / 2 : Math.PI / 2;
        h.bubble.visible = true;
        chaserPlay(h, 'walk');
      }
      if (h.state === 'walk') {
        const tx = LANES[h.lane], dx = tx - h.x, stepX = Math.sign(dx) * Math.min(Math.abs(dx), 5.5 * delta);
        h.x += stepX;
        if (Math.abs(tx - h.x) < 0.02) { h.state = 'stand'; h.g.rotation.y = Math.PI; chaserPlay(h, 'idle'); }
      }
      h.g.position.x = h.x;
      // running into her: a stumble, her goods go flying (you can jump over the pan)
      if (playing && h.state !== 'hit' && h.state !== 'wait' && z - step < 0.55 && z > -0.55 && Math.abs(playerRoot.position.x - h.x) < 0.75 && playerRoot.position.y < 2.0 && flightTimer <= 0) {
        hitHawker(h);
      }
      h.m.update(delta);
    }
  }
  function hitHawker(h) {
    h.state = 'hit';
    h.bubble.material.map = bubbleTexture(pickRandom(HAWKER_ANGRY), true); h.bubble.visible = true;
    chaserPlay(h, 'hit');
    stumble();
  }
  function makeChasers(res) {
    makeHawkers(res);
    makeSpecials(res);
    [[0x2f7d4a, -0.35], [0xd63a2f, 0.35]].forEach(([shirt, side], i) => {
      const c = makeFigure(res, { M_hair: 0x111111, M_shirt: shirt, M_pants: 0x333333, M_shoes: 0xdddddd }, ['Taunt', 'Idle', 'idle']);
      if (c.act.run) c.act.run.time = i * 0.21;
      const fly = (res.gltf.animations || []).find((a) => a.name === 'Fly');
      if (fly) c.act.fly = c.m.clipAction(fly);
      c.handle = makeHandle();
      c.handle.visible = false;
      scene.add(c.handle);
      chasers.push(Object.assign(c, { side }));
    });
    // in a race, the other player's runner: plain colours (blue for player 2, yellow for player 1) and a name tag
    rivalFig = makeFigure(res, { M_hair: 0x111111, M_shirt: idx === 0 ? 0x3a86ff : 0xffd166, M_pants: 0x1d3557, M_shoes: 0xdddddd }, ['Idle', 'idle']);
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture(`Player ${idx === 0 ? 2 : 1}`), depthTest: false }));
    tag.scale.set(2.6, 0.65, 1); tag.position.set(0, STAND_HEIGHT + 0.9, 0); tag.renderOrder = 10;
    rivalFig.g.add(tag);
  }
  function updateRival(delta) {
    if (blockT > 0) blockT -= delta;
    if (!rivalFig) return;
    const r = race && rival && rival.isPlaying() ? rival.pose() : null;
    const dz = r ? distance - r.dist : 0;                 // ahead of you is further up the road (negative z)
    rivalFig.g.visible = !!r && dz > -90 && dz < 12;
    if (!rivalFig.g.visible) return;
    rivalFig.g.position.set(r.x, r.y, dz);
    chaserPlay(rivalFig, r.jumping ? 'jump' : r.sliding ? 'slide' : 'run');
    rivalFig.m.update(delta);
  }
  // pushed across by your rival: into the next lane if it's clear, otherwise you hit the wall or what's there and stumble
  function shove(dir) {
    if (!playing) return true;
    const to = currentLane + dir;
    if (to >= 0 && to <= 2 && !laneBlocked(to)) { currentLane = to; toast('Shoved!'); return true; }
    bumpT = 0.15; bumpDir = dir;
    toast('Shoved into the side!');
    stumble();
    return false;
  }
  // ran into the back of your rival: you lose speed, they keep theirs
  function block() {
    if (!playing || blockT > 0) return;
    blockT = 0.8;
    runSpeed *= 0.6;
    sfx.stumble();
    toast('Blocked!');
  }


  /* ---------- Junction specials: cross traffic, a traffic warden, a kayayo, a funeral procession ---------- */
  const SP = { people: false, warden: null, kayayo: null, mourners: [], bearers: [], coffin: null, trotro: buildTrotro(), okada: buildOkada() };
  [SP.trotro, SP.okada].forEach((v) => { v.visible = false; scene.add(v); });
  function onHead(f, obj, lift) {                      // sit obj on the figure's head bone
    let head = null;
    f.g.traverse((o) => { if (!head && o.isBone && /head/i.test(o.name)) head = o; });
    f.g.add(obj);
    if (!head) { obj.position.set(0, STAND_HEIGHT + lift, 0); return; }
    f.g.updateMatrixWorld(true);
    head.getWorldPosition(obj.position).y += lift;
    head.attach(obj);
  }
  function specialFigure(res, look) {
    const f = makeFigure(res, look, ['Idle', 'idle']);
    const clips = res.gltf.animations || [];
    const walk = clips.find((c) => c.name === 'Walk') || findClip(clips, ['walk']);
    if (walk) f.act.walk = f.m.clipAction(walk);
    const hit = clips.find((c) => c.name === 'Stumble');
    if (hit) { f.act.hit = f.m.clipAction(hit); f.act.hit.setLoop(THREE.LoopOnce, 1); f.act.hit.clampWhenFinished = true; }
    return f;
  }
  function makeSpecials(res) {
    // the warden: white shirt, black trousers, a cap, and a round sign on a stick showing the way to go
    SP.warden = specialFigure(res, { M_hair: 0x111111, M_shirt: 0xf4f4f4, M_pants: 0x1b1b1b, M_shoes: 0x111111 });
    const cap = new THREE.Group();
    cap.add(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.12, 12), vMat(0x1b1b1b)));
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.175, 0.04, 12), vMat(0xf4f4f4)); band.position.y = -0.02; cap.add(band);
    const peak = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.02, 0.14), vMat(0x111111)); peak.position.set(0, -0.05, 0.16); cap.add(peak);
    onHead(SP.warden, cap, 0.12);
    SP.paddle = new THREE.Mesh(new THREE.CircleGeometry(0.65, 24), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    SP.paddle.position.set(-0.7, 2.6, 0.1);
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.4, 6), vMat(0x9aa0a6)); stick.position.set(-0.7, 1.6, 0.1);
    SP.warden.g.add(SP.paddle, stick);
    SP.podium = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.6, 0.4, 14), vMat(0xf2c230));
    SP.podium.visible = false; scene.add(SP.podium);
    // the kayayo: a head porter with a big basin of goods
    // the balcony's people: an auntie with a bucket at her door, and a child at a window
    SP.auntie = specialFigure(res, { M_hair: 0x111111, M_shirt: 0x7b2cbf, M_pants: 0x7b2cbf, M_shoes: 0x6b4226 });
    const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.15, 0.3, 10), vMat(0x1d70b8));
    bucket.position.set(0.35, 1.0, 0.2); SP.auntie.g.add(bucket);
    SP.auntie.bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture('Ei! Water!', true), depthTest: false }));
    SP.auntie.bubble.scale.set(3.2, 0.8, 1); SP.auntie.bubble.position.set(0, STAND_HEIGHT + 1.2, 0); SP.auntie.bubble.renderOrder = 10;
    SP.auntie.g.add(SP.auntie.bubble);
    SP.child = specialFigure(res, { M_hair: 0x111111, M_shirt: 0xf2c230, M_pants: 0x1d3557, M_shoes: 0xdddddd });
    SP.child.g.scale.setScalar(0.62);
    SP.kayayo = specialFigure(res, { M_hair: 0x111111, M_shirt: 0x2a9d8f, M_pants: 0xe9c46a, M_shoes: 0x6b4226 });
    const basin = new THREE.Group();
    basin.add(new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.38, 0.28, 16), vMat(0xb8bcc2, { metalness: 0.5, roughness: 0.4 })));
    for (let k = 0; k < 9; k++) {
      const [col] = GOODS[k % GOODS.length], a = (k / 9) * Math.PI * 2, r = k === 8 ? 0 : 0.3;
      const item = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.18), vMat(col));
      item.position.set(Math.cos(a) * r, 0.2 + (k === 8 ? 0.1 : 0), Math.sin(a) * r); item.rotation.y = a;
      basin.add(item);
    }
    onHead(SP.kayayo, basin, 0.3);
    SP.kayayoCall = bubbleTexture('Agoo! Make way!'); SP.kayayoAngry = bubbleTexture('Ei! My load!', true);
    SP.kayayo.bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: SP.kayayoCall, depthTest: false }));
    SP.kayayo.bubble.scale.set(3.2, 0.8, 1); SP.kayayo.bubble.position.set(0, STAND_HEIGHT + 1.4, 0); SP.kayayo.bubble.renderOrder = 10;
    SP.kayayo.g.add(SP.kayayo.bubble);
    // the funeral: mourners in red and black, and pallbearers who dance with the coffin
    for (let i = 0; i < 6; i++) SP.mourners.push(specialFigure(res, { M_hair: 0x111111, M_shirt: i % 2 ? 0xb3261e : 0x1a1a1a, M_pants: i % 3 ? 0x1a1a1a : 0xb3261e, M_shoes: 0x111111 }));
    for (let i = 0; i < 4; i++) SP.bearers.push(specialFigure(res, { M_hair: 0x111111, M_shirt: 0x1a1a1a, M_pants: 0x1a1a1a, M_shoes: 0xf4f4f4 }));
    SP.coffin = new THREE.Group();
    SP.coffin.add(new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.5, 0.62), vMat(0x4a2c1a, { roughness: 0.5 })));
    const trim = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.06, 0.66), vMat(0xd4a52c, { metalness: 0.7, roughness: 0.3 })); trim.position.y = 0.12; SP.coffin.add(trim);
    SP.coffin.visible = false; scene.add(SP.coffin);
    SP.people = true;
  }
  function paddleTexture(dir) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.beginPath(); x.arc(64, 64, 62, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#1f8a3a'; x.beginPath(); x.arc(64, 64, 52, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#ffffff'; x.font = 'bold 80px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(dir > 0 ? '←' : dir < 0 ? '→' : '↑', 64, 68);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const SPECIALS_X = ['trotro', 'okada', 'warden', 'funeral'];
  let nextSpecial;
  function startSpecial(type) {
    let kind = nextSpecial !== undefined ? nextSpecial : type === 'X' ? (Math.random() < 0.8 ? pickRandom(SPECIALS_X) : null) : Math.random() < 0.45 ? 'kayayo' : null;
    nextSpecial = undefined;
    if (kind && kind !== 'trotro' && kind !== 'okada' && !SP.people) kind = null;
    if (!kind) return null;
    const side = Math.random() < 0.5 ? -1 : 1, sp = { kind, side, t: 0, started: false, done: false, x: 0 };
    if (kind === 'warden') {
      sp.dir = pickRandom([1, -1, 0]);
      SP.paddle.material.map = paddleTexture(sp.dir); SP.paddle.material.needsUpdate = true;
      SP.warden.g.visible = SP.podium.visible = true;
      SP.warden.g.rotation.y = 0;
      chaserPlay(SP.warden, 'idle');
    } else if (kind === 'kayayo') {
      sp.x = side * 5.6;
      SP.kayayo.g.visible = true; SP.kayayo.bubble.visible = false; SP.kayayo.bubble.material.map = SP.kayayoCall;
      SP.kayayo.g.rotation.y = side * Math.PI / 2;
      chaserPlay(SP.kayayo, 'idle');
    } else if (kind === 'funeral') {
      const T0 = -junction.J.position.z / Math.max(runSpeed, 1);
      sp.lead = -side * (4 + Math.random() * 1.5) + side * 1.5 * T0;     // timed so the line is across the road as you get there
      [...SP.mourners, ...SP.bearers].forEach((f) => { f.g.visible = true; f.g.rotation.y = side * Math.PI / 2; chaserPlay(f, 'walk'); });
      SP.coffin.visible = true;
    }
    return sp;
  }
  function endSpecial() {
    const sp = junction && junction.special;
    if (!sp) return;
    [SP.trotro, SP.okada, SP.coffin, SP.podium].forEach((o) => o && (o.visible = false));
    if (SP.people) [SP.warden, SP.kayayo, ...SP.mourners, ...SP.bearers].forEach((f) => (f.g.visible = false));
    junction.special = null;
  }
  // the warden's verdict on the way you took: sgn +1 left, -1 right, 0 straight on
  function judgeWarden(sgn) {
    const sp = junction && junction.special;
    if (!sp || sp.kind !== 'warden' || sp.done) return;
    sp.done = true;
    if (sgn === sp.dir) { score += 100; toast('The warden waves you through! +100'); }
    else { heatTimer = 7; sfx.whistle(); toast('*Whistle!* Wrong way: the boys are on you'); }
  }
  function updateSpecial(delta) {
    const sp = junction.special;
    if (!sp) return;
    sp.t += delta;
    const zc = junction.J.position.z, px = playerRoot.position.x, py = playerRoot.position.y;
    const near = (x, z, hx, hz) => playing && flightTimer <= 0 && Math.abs(x - px) < hx && Math.abs(z) < hz;
    if (sp.kind === 'trotro' || sp.kind === 'okada') {
      const v = SP[sp.kind], speed = sp.kind === 'trotro' ? 10 : 12;
      if (!sp.started) {                                   // set off so it reaches your lane as you reach the crossing
        const T = -zc / Math.max(runSpeed, 1);
        if (T <= Math.abs(sp.side * 22 - px) / speed) {
          sp.started = true; sp.x = sp.side * 22;
          v.visible = true; v.rotation.y = -sp.side * Math.PI / 2;
          toast(sp.kind === 'trotro' ? 'Trotro coming across! Take a turn!' : 'Okada crossing! Change lanes!');
          sfx.honk();   // a trotro is too long to dodge by a lane
        }
      } else {
        sp.x -= sp.side * speed * delta;
        v.position.set(sp.x, 0, zc);
        if (!sp.done && near(sp.x, zc, sp.kind === 'trotro' ? 2.8 : 1.3, sp.kind === 'trotro' ? 1.3 : 0.6)) {
          sp.done = true;
          if (sp.kind === 'trotro') { caught = false; endGame(); } else stumble();
        }
      }
    } else if (sp.kind === 'warden') {
      const w = SP.warden;
      SP.podium.position.set(5.4, 0.2, zc + 6);
      w.g.position.set(5.4, 0.4, zc + 6);
      w.g.rotation.y = Math.sin(sp.t * 2) * 0.15;                       // turns to wave the cars on
      SP.paddle.rotation.z = Math.sin(sp.t * 5) * 0.12;
      w.m.update(delta);
      if (!sp.toasted && zc > -45) { sp.toasted = true; toast('Traffic warden: follow his sign for a bonus'); }
    } else if (sp.kind === 'kayayo') {
      const k = SP.kayayo, z = zc + 30;
      if (!sp.walking && z > -40) {                       // she steps out so she's in your lane as you get to her
        sp.walking = true; k.bubble.visible = true; chaserPlay(k, 'walk');
        sp.x = THREE.MathUtils.clamp(LANES[currentLane] + sp.side * 1.4 * (-z / Math.max(runSpeed, 1)), -6, 6);
      }
      if (sp.walking && !sp.hit) sp.x -= sp.side * 1.4 * delta;
      if (Math.abs(sp.x) > 6.5 && sp.walking) { k.g.visible = false; }
      k.g.position.set(sp.x, 0, z);
      if (!sp.hit && k.g.visible && near(sp.x, z, 0.75, 0.55) && py < 2.0) {
        sp.hit = true; chaserPlay(k, 'hit');
        k.bubble.material.map = SP.kayayoAngry;
        stumble();
      }
      k.m.update(delta);
    } else if (sp.kind === 'funeral') {
      sp.lead -= sp.side * 1.5 * delta;
      if (!sp.toasted && zc > -45) { sp.toasted = true; toast('Funeral procession crossing: find a gap!'); }
      const along = (o) => sp.lead + sp.side * o;
      [0, 1.5, 3, 12, 13.5, 15].forEach((o, i) => {
        const f = SP.mourners[i], x = along(o);
        f.g.position.set(x, 0, zc);
        if (!sp.hit && near(x, zc, 0.6, 0.6)) { sp.hit = true; stumble(); }
        f.m.update(delta);
      });
      const cx = along(7.5), bob = Math.abs(Math.sin(sp.t * 4)) * 0.12;   // the bearers dance the coffin along
      SP.bearers.forEach((f, i) => { f.g.position.set(cx + (i < 2 ? -0.7 : 0.7), bob, zc + (i % 2 ? 0.45 : -0.45)); f.m.update(delta); });
      SP.coffin.position.set(cx, 1.85 + bob, zc);
      SP.coffin.rotation.x = Math.sin(sp.t * 2) * 0.15;
      if (!sp.hit && near(cx, zc, 1.4, 0.9)) { sp.hit = true; stumble(); }
    }
  }

  function chaserPlay(c, k) {
    const a = c.act[k] || c.act.run;
    if (!a || c.cur === a) return;
    a.reset().fadeIn(0.1).play();
    if (c.cur) c.cur.fadeOut(0.1);
    c.cur = a;
  }
  function updateChasers(delta, ending) {
    const want = ending ? CHASE_GRAB : heatTimer > 0 ? CHASE_NEAR : [CHASE_FAR, CHASE_FAR + 1.5];
    chasers.forEach((c, i) => {
      c.z = c.z ?? CHASE_FAR;
      const target = want[i];
      c.z += (target - c.z) * Math.min(1, delta * (target < c.z ? 2.2 : 0.8));
      c.g.visible = c.z < CHASE_FAR - 0.5;
      if (ending) {
        c.g.position.set(playerRoot.position.x + c.side * 1.6, 0, c.z);
        if (c.z - target < 0.15) chaserPlay(c, 'idle'); else chaserPlay(c, 'run');
      } else {
        // where you were c.z metres ago
        const back = runTime - c.z / Math.max(runSpeed, 1);
        let p = trail[0] || { x: 0, y: 0, mode: 'run' };
        for (let k = trail.length - 1; k >= 0; k--) if (trail[k].t <= back) { p = trail[k]; break; }
        c.g.position.set(p.zip ? p.x : p.x + c.side * 0.5, p.y, c.z);   // on the rope they hang right under it, like you did
        chaserPlay(c, p.zip ? 'fly' : p.mode === 'jump' ? 'jump' : p.mode === 'slide' ? 'slide' : 'run');
        if (forestHold) {                       // they won't follow you in: they stop at the edge of the forest and stare
          const ez = Math.max(pieceGroup.position.z + 1.2 + i * 0.7, 1 + i * 0.7);
          c.g.position.set(c.side * 1.4, 0, ez);
          c.g.visible = ez < 45;
          chaserPlay(c, 'idle');
        }
      }
      const onRope = !ending && !forestHold && c.g.visible && c.cur === c.act.fly && !!c.act.fly;
      c.handle.visible = onRope;
      if (onRope) c.handle.position.set(c.g.position.x, c.g.position.y + 2.35, c.g.position.z);
      if (c.act.run) c.act.run.timeScale = actions.run ? actions.run.timeScale : 1;
      c.m.update(delta);
    });
  }

  // the paraglider for the flight power-up: a kente-striped wing on lines down to the hands
  const gliderHands = [];
  const glider = new THREE.Group(), GL_R = 3.2, GL_SPAN = 1.95, GL_ENDS = 3.0;
  function wingTexture(bands) {                       // the wing's colour bands, from the shop
    const c = document.createElement('canvas'); c.width = 256; c.height = 16;
    const x = c.getContext('2d');
    bands.forEach((b, i) => { x.fillStyle = b; x.fillRect(i * 32, 0, 32, 16); x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(i * 32 + 13, 0, 6, 16); });
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.repeat.x = 2;
    return tex;
  }
  {
    const tex = wingTexture(wingColours());
    const geo = new THREE.CylinderGeometry(GL_R, GL_R, 1.9, 20, 1, true, Math.PI - GL_SPAN / 2, GL_SPAN);
    geo.rotateX(Math.PI / 2).translate(0, GL_ENDS - GL_R * Math.cos(GL_SPAN / 2), 0);
    glider.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.8 })));
  }
  const riserTops = [];                                // where the lines meet the wing, in the glider's frame
  for (let i = 0; i <= 6; i++) {
    const th = Math.PI - GL_SPAN / 2 + (GL_SPAN * i) / 6;
    for (const z of [-0.6, 0.6]) riserTops.push(new THREE.Vector3(GL_R * Math.sin(th), GL_ENDS - GL_R * Math.cos(GL_SPAN / 2) - GL_R * Math.cos(th), z));
  }
  const riserLines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(riserTops.length * 6), 3)), new THREE.LineBasicMaterial({ color: 0x333333 }));
  riserLines.frustumCulled = false;
  glider.visible = riserLines.visible = false;
  playerVisual.add(glider, riserLines);
  let gliderK = 0;
  const _h = new THREE.Vector3(), _hl = new THREE.Vector3(), _hr = new THREE.Vector3();
  function updateGlider(delta, gliding) {
    gliderK = THREE.MathUtils.clamp(gliderK + (gliding ? 2.5 : -3) * delta, 0, 1);
    glider.visible = riserLines.visible = gliderK > 0.02;
    if (!glider.visible) return;
    const e = gliderK * gliderK * (3 - 2 * gliderK);
    glider.scale.set(0.3 + 0.7 * e, e, 0.5 + 0.5 * e);          // opens up out of the bag, folds back into it
    glider.rotation.z = Math.sin(runTime * 1.3) * 0.05;
    glider.updateMatrixWorld(true);
    // each side's lines run to that side's hand (or the shoulders if there are no hand bones)
    _hl.set(-0.25, 1.6, 0); _hr.set(0.25, 1.6, 0);
    for (const b of gliderHands) { playerVisual.worldToLocal(b.getWorldPosition(_h)); (_h.x < 0 ? _hl : _hr).copy(_h); }
    const pos = riserLines.geometry.attributes.position;
    riserTops.forEach((p, i) => {
      _h.copy(p).applyMatrix4(glider.matrix);
      pos.setXYZ(i * 2, _h.x, _h.y, _h.z);
      const hand = p.x < 0 ? _hl : _hr;
      pos.setXYZ(i * 2 + 1, hand.x, hand.y, hand.z);
    });
    pos.needsUpdate = true;
  }

  // a throw or a catapult shot: the arm clip plays over the run and the projectile leaves at the release frame
  const THROW_RATE = 1.6, RELEASE_AT = 0.49;
  let throwT = 0, throwKind = null, releaseT = 0, release = null;
  function startThrow(kind, fire) {
    const a = actions[kind];
    if (!a || !clipDriven) { fire(); return; }
    throwKind = kind;
    throwT = a.getClip().duration / THROW_RATE;
    releaseT = throwT * RELEASE_AT;
    release = fire;
    if (activeAction === a) a.reset();
  }
  function updateThrow(delta) {
    if (throwT > 0) throwT -= delta;
    if (release && (releaseT -= delta) <= 0) { const f = release; release = null; f(); }
  }
  const catapult = new THREE.Group();                 // a forked stick and a rubber band
  {
    const wood = vMat(0x6b4226);
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.14, 6), wood);
    catapult.add(stick);
    [-1, 1].forEach((sd) => {
      const prong = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 0.1, 6), wood);
      prong.position.set(sd * 0.03, 0.11, 0); prong.rotation.z = -sd * 0.45; catapult.add(prong);
    });
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.008, 0.008), vMat(0x222222));
    band.position.y = 0.155; catapult.add(band);
    catapult.visible = false;
  }

  function playAction(name) {
    if (!mixer) return;
    const next = actions[name] || actions.run;
    if (!next || activeAction === next) return;
    next.reset().fadeIn(0.12).play();
    if (activeAction) activeAction.fadeOut(0.12);
    activeAction = next;
  }

  // The runner is skinned, so each player loads their own copy (not shared).
  // me/ holds Dankwa's character and face images; without it, person.glb.
  let runnerFace = null, mine = false, runnerShirt = null, shirtColour = null;
  // what you bought in the shop: the shirt's pattern and the paraglider's colours
  function applyLook() {
    if (runnerShirt) {
      const t = outfitTexture();
      runnerShirt.map = t;
      runnerShirt.color.copy(t ? new THREE.Color(0xffffff) : shirtColour);
      runnerShirt.needsUpdate = true;
    }
    const wing = glider.children[0].material;
    if (wing.map) wing.map.dispose();
    wing.map = wingTexture(wingColours());
    wing.needsUpdate = true;
  }
  async function loadRunner() {
    const res = await loadGlb('./me/character.glb', STAND_HEIGHT, 1.0, 1.6, Math.PI);
    if (!res) return loadGlb('./models/person.glb', STAND_HEIGHT, 1.0, 1.6, PERSON_FACING_Y);
    mine = true;
    try {
      const { setWear } = await import('./me/wear.js');
      const { setupSmileFace, FACE_LAYERS } = await import('./me/smile_face.js');
      setWear(res.gltf.scene, { shirt: true, pants: true, shoes: true });
      res.gltf.scene.traverse((o) => { if (o.isMesh && o.material && o.material.name === 'M_shirt') { runnerShirt = o.material; shirtColour = o.material.color.clone(); } });
      applyLook();
      const layers = Object.fromEntries(Object.entries(FACE_LAYERS).map(([k, f]) => [k, './me/' + f]));
      runnerFace = setupSmileFace(res.gltf.scene, ['./me/face_1.webp', './me/face_2.webp', './me/face_3.webp'], layers);
      await runnerFace.ready;
    } catch (err) { console.warn('Face setup skipped:', err); }
    return res;
  }
  const runnerSetupTask = loadRunner()
    .finally(() => runnerLoaded())
    .then((res) => {
      if (!res) return;
      makeChasers(res);

      playerVisual.remove(fallbackPlayerMesh);
      playerVisual.add(res.model);
      personModel = res.model;

      res.model.traverse((o) => {
        if (o.isSkinnedMesh) o.frustumCulled = false;
      });

      playerRoot.updateMatrixWorld(true);
      const clips = res.gltf.animations || [];

      if (clips.length > 0) {
        mixer = new THREE.AnimationMixer(res.gltf.scene);
        const exact = (n) => (mine ? clips.find((c) => c.name === n) : null);   // our GLB has StartRun, RunJump...: no guessing
        let runClip = exact('Sprint') || findClip(clips, ['run', 'jog', 'sprint']) || findClip(clips, ['walk']);
        if (!runClip && clips.length === 1) runClip = clips[0];
        const jumpClip = exact('RunJump') || findClip(clips, ['jump', 'hop', 'leap']);
        const slideClip = exact('Slide') || findClip(clips, ['slide', 'roll', 'duck', 'crouch', 'dive']);
        const idleClip = exact('MenuIdle') || findClip(clips, ['idle', 'stand', 'breath']);
        const flyClip = exact('Fly');                       // the flight power-up's own loop
        if (flyClip) actions.fly = mixer.clipAction(flyClip);
        for (const n of ['Throw', 'Shoot']) {             // arm moves over the run cycle; the stone or sachet leaves the hand halfway
          const c = exact(n);
          if (c) { const a = (actions[n.toLowerCase()] = mixer.clipAction(c)); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; a.timeScale = THROW_RATE; }
        }
        const glideClip = exact('Glide');                   // flight under a paraglider
        if (glideClip) actions.glide = mixer.clipAction(glideClip);
        res.gltf.scene.traverse((o) => { if (o.isBone && (o.name === 'hand_l' || o.name === 'hand_r')) gliderHands.push(o); });
        if (mine) {                                       // the catapult rides in the left hand, shown in the forest
          let hand = null;
          res.gltf.scene.traverse((o) => { if (!hand && o.isBone && o.name === 'hand_l') hand = o; });
          if (hand) {
            res.gltf.scene.updateMatrixWorld(true);
            hand.getWorldPosition(catapult.position);
            catapult.position.y -= 0.05;
            hand.attach(catapult);
          }
        }
        for (const [k, n] of [['dodgeL', 'DodgeLeft'], ['dodgeR', 'DodgeRight']]) {   // leaning into a junction turn
          const c = exact(n);
          if (c) { actions[k] = mixer.clipAction(c); actions[k].setLoop(THREE.LoopOnce, 1); actions[k].clampWhenFinished = true; }
        }
        for (const [k, n] of [['stumble', 'Stumble'], ['crash', 'Crash']]) {
          const c = exact(n);
          if (c) { actions[k] = mixer.clipAction(c); actions[k].setLoop(THREE.LoopOnce, 1); actions[k].clampWhenFinished = true; }
        }

        if (runClip) {
          actions.run = mixer.clipAction(runClip);
          if (jumpClip) {
            actions.jump = mixer.clipAction(jumpClip);
            actions.jump.setLoop(THREE.LoopOnce, 1);
            actions.jump.clampWhenFinished = true;
            actions.jump.timeScale = jumpClip.duration / ((2 * JUMP_FORCE) / -GRAVITY);   // the clip's lift-off to landing fits the jump's airtime
          }
          if (slideClip) {
            actions.slide = mixer.clipAction(slideClip);
            actions.slide.setLoop(THREE.LoopOnce, 1);
            actions.slide.clampWhenFinished = true;
            if (mine) actions.slide.timeScale = 2.2;
            useSquashForSlide = false;
          }
          if (idleClip) actions.idle = mixer.clipAction(idleClip);
          clipDriven = true;
          playAction(actions.idle ? 'idle' : 'run');
          mixer.update(0);
        } else {
          mixer = null;
        }
      }

      if (!clipDriven) buildRig(res.model);
    })
    .catch((err) => console.warn('Person load caught:', err));
  sceneSetupTasks.push(runnerSetupTask);

  /* ---------- Speed lines ---------- */
  const speedLines = [];
  for (let i = 0; i < 24; i++) {
    const line = new THREE.Mesh(speedLineGeo, speedLineMat);
    const angle = (i / 24) * Math.PI * 2;
    const radius = 5.5 + (i % 4) * 1.4;
    line.position.set(Math.cos(angle) * radius, 2.4 + Math.sin(angle) * (radius * 0.65), -10 - (i % 6) * 8);
    line.visible = false;
    scene.add(line);
    speedLines.push(line);
  }

  /* ---------- Looping road chunks (+ slots for houses, poles, side props) ---------- */
  let nextChunkSequenceIndex = 0;
  const roadPool = [];
  const buildingSlots = [];
  const poleLineSlots = [];
  const sidePropSlots = [];

  for (let i = 0; i < CHUNK_COUNT; i++) {
    const chunkGroup = new THREE.Group();
    chunkGroup.position.set(0, 0, 6 - i * CHUNK_LENGTH);

    const road = new THREE.Mesh(roadGeo, goodRoadMat);
    road.position.set(0, -0.1, 0);
    chunkGroup.add(road);

    const potholesGroup = new THREE.Group();
    const p1 = new THREE.Mesh(potholeGeo, i % 2 === 0 ? potholeMatA : potholeMatB);
    p1.position.set(LANES[i % 3], 0.004, -3.5);
    potholesGroup.add(p1);
    const p2 = new THREE.Mesh(potholeGeo, i % 2 === 0 ? potholeMatB : potholeMatA);
    p2.scale.set(0.85, 1, 0.85);
    p2.position.set(LANES[(i + 1) % 3], 0.004, 3.2);
    potholesGroup.add(p2);
    chunkGroup.add(potholesGroup);

    chunkGroup.userData.roadMesh = road;
    chunkGroup.userData.potholesGroup = potholesGroup;

    chunkGroup.add(buildGutterSide(-1));
    chunkGroup.add(buildGutterSide(1));

    if (i % 2 === 0) {
      addWoodenBridge(chunkGroup, -1, 1.2);
      const grassL = createGrassTuft();
      grassL.position.set(-4.55, 0.12, -2.5);
      chunkGroup.add(grassL);
    } else {
      addWoodenBridge(chunkGroup, 1, -1.4);
      const grassR = createGrassTuft();
      grassR.position.set(4.55, 0.12, 2.6);
      chunkGroup.add(grassR);
    }

    const stone1 = new THREE.Mesh(stoneGeo, stoneMat);
    stone1.position.set(LANES[i % 3] + 0.6, 0.06, -1.8);
    stone1.rotation.set(0.3, i, 0.2);
    chunkGroup.add(stone1);

    const stone2 = new THREE.Mesh(stoneGeo, stoneMat);
    stone2.scale.setScalar(0.8);
    stone2.position.set(LANES[(i + 2) % 3] - 0.5, 0.05, 4.1);
    chunkGroup.add(stone2);

    // Two buildings per side per chunk. Each fills exactly half a chunk, so the row is continuous.
    [-1, 1].forEach((side) => {
      makeAnchor(chunkGroup, side * HOUSE_NEAR, -3.5, buildingSlots, { side });
      makeAnchor(chunkGroup, side * HOUSE_NEAR, 3.5, buildingSlots, { side });
      // Poles stand on the side line, one per chunk per side, evenly spaced
      makeAnchor(chunkGroup, side * 6.3, 0, poleLineSlots, { side, poleKind: (i + (side > 0 ? 1 : 0)) % 2 });
      // Props sit on the verge between the poles and the houses
      makeAnchor(chunkGroup, side * PROP_NEAR, 4.2, sidePropSlots, { side });
      makeAnchor(chunkGroup, side * PROP_NEAR, -4.2, sidePropSlots, { side });
    });

    applyRoadStyleToChunk(chunkGroup, nextChunkSequenceIndex++);
    scene.add(chunkGroup);
    roadPool.push(chunkGroup);
  }

  /* ---------- Junctions: the street ends in a T and you swipe left or right to turn ----------
     The far chunk J becomes the junction square. Each chunk that loops round beyond it is drawn twice more,
     as the left and right arms of the cross street (clones, so the same houses). At the turn the camera
     swings round the corner, then everything snaps back to the straight treadmill with the chunks moved to
     where the arm showed them: the new street is the one you were looking down. */
  const TURN_TIME = 0.42, TURN_EARLY = 6, WALL_AT = 6.5, ARM_OFFSET = CHUNK_LENGTH / 2;
  let junction = null, turn = null, distToJunction = 160, nextJType = null;
  // T: left or right; L: one way only (read the sign); X: crossroads, straight on is fine too
  function junctionSign(type, open) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 160;
    const x = c.getContext('2d');
    x.fillStyle = '#1f5fa8'; x.fillRect(0, 0, 256, 160);
    x.strokeStyle = '#ffffff'; x.lineWidth = 8; x.strokeRect(8, 8, 240, 144);
    x.fillStyle = '#ffffff'; x.font = 'bold 96px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(type === 'T' ? '\u2190 \u2192' : type === 'X' ? '\u2190\u2191\u2192' : open > 0 ? '\u2190' : '\u2192', 128, 84);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const g = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.06), new THREE.MeshBasicMaterial({ map: t }));
    board.position.y = 2.6; g.add(board);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.1, 6), vMat(0x9aa0a6, { metalness: 0.6 }));
    post.position.y = 1.05; g.add(post);
    return g;
  }
  const _v = new THREE.Vector3();
  function cloneChunk(chunk) {
    const ud = chunk.userData;
    chunk.userData = {};                        // its userData holds meshes, which clone() would serialise
    const c = chunk.clone();
    chunk.userData = ud;
    c.traverse((o) => (o.visible = true));
    return c;
  }
  function armSlot(chunk) {                     // (re)draw a chunk beyond the junction into both arms
    const local = chunk.position.z - junction.J.position.z + ARM_OFFSET;
    const old = junction.clones.get(chunk);
    if (old) junction.arms.forEach((arm, a) => arm.remove(old[a]));
    const pair = junction.arms.map((arm) => {
      const c = cloneChunk(chunk);
      c.position.set(0, -0.012, local);
      if (local > -CHUNK_LENGTH) {              // the first stretch meets the main street: open its near side
        const near = arm.userData.near;
        c.children.forEach((o) => {
          if ((o.userData.side === near || (junction.type === 'X' && o.userData.side === -near)) && o.position.z > 2.5) o.visible = false;   // houses and stalls across the street (both sides at a crossroads)
        });
        const gutter = c.children[near < 0 ? 2 : 3];   // the near curb and verge stop at the main street's edge
        gutter.scale.z = 0.7; gutter.position.z = -2.1;
      }
      arm.add(c);
      return c;
    });
    junction.clones.set(chunk, pair);
  }
  function spawnJunction() {
    const J = roadPool.reduce((a, b) => (b.position.z < a.position.z ? b : a));
    const type = nextJType || (Math.random() < 0.4 ? 'T' : Math.random() < 0.5 ? 'L' : 'X');
    nextJType = null;
    const open = Math.random() < 0.5 ? 1 : -1;           // an L's open way: +1 left, -1 right (an arm of sign s runs off to x < 0 when s > 0)
    const sideOf = (o) => o.userData.side ?? Math.sign(Math.round(o.position.x));
    // an L keeps its houses on the closed side: that's the corner
    const hidden = J.children.filter((o) => o !== J.userData.roadMesh && o !== J.userData.potholesGroup && o.visible && !(type === 'L' && sideOf(o) === open));
    hidden.forEach((o) => (o.visible = false));
    const sign = junctionSign(type, open);
    sign.position.set(4.9, 0, 26);                      // on the right kerb, 26 m before the corner
    J.add(sign);
    // near side of each arm: the side facing back down the main street
    const arms = [1, -1].map((sgn) => {
      const arm = new THREE.Group();
      arm.rotation.y = sgn * Math.PI / 2;
      arm.userData = { sgn, near: -sgn };
      scene.add(arm);
      return arm;
    });
    junction = { J, hidden, arms, clones: new Map(), type, open, sign };
    junction.special = startSpecial(type);
  }
  function clearJunction() {
    if (!junction) return;
    endSpecial();
    junction.hidden.forEach((o) => (o.visible = true));
    junction.J.remove(junction.sign);
    junction.arms.forEach((a) => scene.remove(a));
    roadPool.forEach((c) => { c.visible = true; c.position.x = 0; });
    junction = null;
  }
  function placeArms(shiftX = 0) {
    junction.arms.forEach((a) => { a.position.set(shiftX, 0, junction.J.position.z); a.updateMatrixWorld(true); });
  }
  function startTurn(sgn) {
    judgeWarden(sgn);
    endSpecial();
    // quicker at speed, so a fast corner doesn't feel like it's dragging
    turn = { sgn, t: 0, shift: 0, dur: THREE.MathUtils.clamp((TURN_TIME * 16) / runSpeed, 0.28, TURN_TIME), arm: junction.arms.find((a) => a.userData.sgn === sgn) };
    const lean = actions[sgn > 0 ? 'dodgeL' : 'dodgeR'];
    if (lean) lean.timeScale = lean.getClip().duration / turn.dur;
    // lateral place in the new street: how far the junction's centre was from you, held to the lanes
    turn.xTarget = THREE.MathUtils.clamp(sgn * junction.J.position.z, LANES[0], LANES[2]);
    turn.zTarget = junction.J.position.z - sgn * turn.xTarget;      // where to stand (world z) to be at xTarget
    lastMoveAt = runTime;
  }
  function tryTurn(sgn) {
    if (!junction || turn || !playing) return false;
    if (junction.type === 'L' && sgn !== junction.open) return false; // that way is the corner's wall: a lane change (or the side)
    const zj = junction.J.position.z;
    if (zj < -TURN_EARLY) {
      // a little early (under half a second away): keep it as the turn and take it at the corner; earlier still, a lane change
      if (zj < -TURN_EARLY - runSpeed * 0.45) return false;
      junction.pending = sgn;
      return true;
    }
    startTurn(sgn);
    return true;
  }
  // per frame while a junction is on the road (not turning)
  function updateJunction(delta) {
    const zj = junction.J.position.z;
    placeArms();
    const X = junction.type === 'X';
    updateSpecial(delta);
    roadPool.forEach((c) => (c.visible = X || c === junction.J || c.position.z > zj));
    // nothing beyond the corner: it would be inside the houses (at a crossroads, just keep the crossing clear)
    const inside = (z) => z < zj + 5 && (!X || z > zj - 12);
    for (const o of obstacles) if (o.visible && inside(o.position.z + o.userData.localBox.min.z)) o.visible = false;
    for (const c of coins) if (c.visible && !c.userData.isAirCoin && inside(c.position.z)) c.visible = false;
    for (const p of powerUps) if (p.visible && inside(p.position.z)) p.visible = false;
    for (const h of hawkers) if (h.state !== 'off' && inside(h.g.position.z)) { h.state = 'off'; h.g.visible = false; }
    if (junction.pending && zj >= -TURN_EARLY) { startTurn(junction.pending); return; }
    if (X && zj > WALL_AT) {                                         // straight over the crossroads
      judgeWarden(0);
      clearJunction();
      distToJunction = 220 + Math.random() * 200;
    } else if (zj > 0.5 && !X && (flightTimer > 0 || boostTimer > 0)) startTurn(junction.type === 'L' ? junction.open : Math.random() < 0.5 ? 1 : -1);   // powered up: it turns for you
    else if (zj > WALL_AT) { caught = false; endGame(); }           // ran straight into the houses
  }
  // per frame while swinging round the corner: the world is held, only the run carries on, along the new street
  function updateTurn(delta, step) {
    turn.t += delta;
    const u = Math.min(1, turn.t / turn.dur), e = u * u * (3 - 2 * u), phi = turn.sgn * e * Math.PI / 2;
    // the camera trails your body round the corner (smootherstep lags, then catches up) and swings out wide, banking in
    const ec = u * u * u * (u * (6 * u - 15) + 10), cphi = turn.sgn * ec * Math.PI / 2, arc = Math.sin(Math.PI * u);
    turn.shift += turn.sgn * step;
    roadPool.forEach((c) => (c.position.x = turn.shift));
    placeArms(turn.shift);
    playerRoot.position.z += (turn.zTarget - playerRoot.position.z) * Math.min(1, 10 * delta);
    playerRoot.rotation.y = phi;
    // camera: from behind you on the old street to behind you on the new one, swinging round you
    const pl = turn.arm.worldToLocal(_v.copy(playerRoot.position)).clone();
    const pivot = turn.arm.localToWorld(new THREE.Vector3(0, 0, pl.z)).multiplyScalar(e);
    pivot.y = 0;
    const flightLift = playerRoot.position.y * 0.65;
    camera.position.set(-turn.sgn * 1.4 * arc, BASE_CAM_Y + flightLift, 8).applyAxisAngle(THREE.Object3D.DEFAULT_UP, cphi).add(pivot);
    camLookTarget.set(0, BASE_LOOK_Y + flightLift * 0.85, -5).applyAxisAngle(THREE.Object3D.DEFAULT_UP, phi).add(pivot);
    camera.lookAt(camLookTarget);
    camera.rotateZ(turn.sgn * 0.1 * arc);
    chasers.forEach((c) => {                    // the boys come round the corner behind you
      _v.subVectors(c.g.position, playerRoot.position).setY(0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, phi);
      c.g.position.set(playerRoot.position.x + _v.x, c.g.position.y, playerRoot.position.z + _v.z);
      c.g.rotation.y = phi;
    });
    if (u >= 1) finishTurn(pl);
  }
  function finishTurn(pl) {
    const zj = junction.J.position.z;
    // every chunk goes where the arm drew it, measured from you: the street ahead is now straight on
    roadPool.forEach((c) => c.position.set(0, 0, c.position.z - zj + ARM_OFFSET - pl.z));
    clearJunction();
    turn = null;
    playerRoot.position.set(pl.x, playerRoot.position.y, 0);
    playerRoot.rotation.y = 0;
    currentLane = LANES.reduce((best, x, i) => (Math.abs(x - pl.x) < Math.abs(LANES[best] - pl.x) ? i : best), 0);
    chasers.forEach((c) => (c.g.rotation.y = 0));
    trail.length = 0;
    camera.position.set(0, camera.position.y, 8);
    camLookTarget.set(0, camLookTarget.y, -5);
    camera.lookAt(camLookTarget);
    // a fresh street: clear what was left of the old one and line up the next waves
    obstacles.forEach((o) => { o.visible = false; stumbledOn.delete(o); });
    coins.forEach((c) => { if (!c.userData.isAirCoin) c.visible = false; });
    powerUps.forEach((p) => (p.visible = false));
    hawkers.forEach((h) => { h.state = 'off'; h.g.visible = false; });
    spawnWave(-40);
    distToNextWave = 21 + runSpeed * 0.55;
    distToJunction = 220 + Math.random() * 200;
  }

  // Houses: stretched along the road to fill each slot, never the same house twice in a row
  const housesSetupTask = Promise.all(houseConfigs.map((cfg) => loadGlbCached(cfg.path, cfg.height, cfg.boost, cfg.maxWidth)))
    .then((loaded) => {
      const templates = loaded
        .filter(Boolean)
        .map((r) => {
          const size = new THREE.Box3().setFromObject(r.model).getSize(new THREE.Vector3());
          return { model: r.model, width: Math.max(size.x, 0.01) };
        });
      if (templates.length === 0) return;

      const lastBySide = { '-1': -1, '1': -1 };
      const rnd = seededRandom(11);   // the same houses in the same places in both halves of a 2-player race
      buildingSlots.forEach((anchor) => {
        const side = anchor.userData.side;
        let i = Math.floor(rnd() * templates.length);
        if (templates.length > 1 && i === lastBySide[side]) i = (i + 1) % templates.length;
        lastBySide[side] = i;

        const t = templates[i];
        const obj = t.model.clone(true);
        faceRoad(obj, side);

        // x (the frontage, which ends up along the road) is stretched to fill the slot exactly;
        // height/depth get a mild uniform scale so proportions stay believable.
        const frontage = HOUSE_SLOT_LENGTH + HOUSE_OVERLAP;
        const uniform = THREE.MathUtils.clamp(frontage / t.width, 0.85, 1.25);
        obj.scale.set(frontage / t.width, uniform, uniform);

        placeOutward(obj, side);
        anchor.add(obj);
      });
    })
    .catch((err) => console.warn('House load caught:', err));
  sceneSetupTasks.push(housesSetupTask);

  // Poles: alternate electric / street light
  const polesSetupTask = Promise.all([
    loadGlbCached('./models/electric_pole.glb', 6.4, 1.0, 2.4),
    loadGlbCached('./models/light_pole.glb', 5.6, 1.0, 2.2)
  ])
    .then(([elec, light]) => {
      const templates = [elec && elec.model, light && light.model].filter(Boolean);
      if (templates.length === 0) return;

      poleLineSlots.forEach((anchor) => {
        const template = templates[anchor.userData.poleKind % templates.length];
        const obj = template.clone(true);
        faceRoad(obj, anchor.userData.side);
        anchor.add(obj);
      });
    })
    .catch((err) => console.warn('Pole load caught:', err));
  sceneSetupTasks.push(polesSetupTask);

  // Side props
  const sidePropsSetupTask = Promise.all(sidePropConfigs.map((cfg) => loadGlbCached(cfg.path, cfg.height, cfg.boost, cfg.maxWidth)))
    .then((loaded) => {
      const templates = [];
      loaded.forEach((r, i) => {
        if (r && r.model) templates.push({ model: r.model, align: sidePropConfigs[i].align });
      });
      if (templates.length === 0) return;

      let lastIdx = -1;
      const rnd = seededRandom(12);   // the same side props in both halves of a 2-player race
      sidePropSlots.forEach((anchor) => {
        let i = Math.floor(rnd() * templates.length);
        if (templates.length > 1 && i === lastIdx) i = (i + 1) % templates.length;
        lastIdx = i;
        const t = templates[i];
        const obj = t.model.clone(true);
        if (t.align === 'face') faceRoad(obj, anchor.userData.side);
        placeOutward(obj, anchor.userData.side);
        anchor.add(obj);
      });
    })
    .catch((err) => console.warn('Side prop load caught:', err));
  sceneSetupTasks.push(sidePropsSetupTask);

  /* ---------- Obstacles, coins, power-ups ---------- */
  const obstacles = [];
  const coins = [];
  const powerUps = [];
  const OBSTACLE_POOL = 14;

  for (let i = 0; i < OBSTACLE_POOL; i++) {
    const obs = new THREE.Mesh(fallbackObsGeo, fallbackObsMat);
    finalizeObstacle(obs, true, 0.8);
    obs.visible = false;
    scene.add(obs);
    obstacles.push(obs);
  }

  const obstaclesSetupTask = Promise.all(
    trapConfigs.map((cfg) =>
      loadGlbCached(cfg.path, cfg.height, cfg.boost, cfg.maxWidth, cfg.rotY, {
        isJumpable: cfg.jumpable,
        slideUnder: !!cfg.slideUnder
      }, runnerGate)
    )
  )
    .then((loaded) => {
      obstaclesLoaded();
      const templates = loaded.map((r) => r && r.model).filter(Boolean);
      if (templates.length === 0) return;

      if (idx === 0) {
        // Final size of each obstacle model, handy when tuning heights / widths
        loaded.forEach((r, i) => {
          if (!r) return;
          const s = new THREE.Box3().setFromObject(r.model).getSize(new THREE.Vector3());
          console.log(`Obstacle ${trapConfigs[i].path}: w=${s.x.toFixed(2)} h=${s.y.toFixed(2)} len=${s.z.toFixed(2)}`);
        });
      }

      for (let i = 0; i < OBSTACLE_POOL; i++) {
        const old = obstacles[i];
        const wasVisible = old.visible;
        const oldPos = old.position.clone();
        scene.remove(old);

        const template = templates[i % templates.length];
        const clone = template.clone(true);
        finalizeObstacle(
          clone,
          !!template.userData.isJumpable,
          0,
          template.userData.slideUnder ? SLIDE_CLEARANCE : 0
        );
        clone.position.set(oldPos.x, 0, oldPos.z);
        clone.visible = wasVisible;
        scene.add(clone);
        obstacles[i] = clone;
      }
    })
    .catch((err) => console.warn('Trap load caught:', err));
  sceneSetupTasks.push(obstaclesSetupTask);

  // traffic lives in the same list, so collisions, stumbles and swipe checks all treat it alike
  const vehicles = [];
  for (let i = 0; i < 12; i++) vehicles.push(Object.assign(buildTrotro(), { name: 'trotro' }));
  for (let i = 0; i < 4; i++) vehicles.push(Object.assign(buildOkada(), { name: 'okada' }));
  for (const v of vehicles) {
    finalizeObstacle(v, false, 0);                 // an okada with its rider is 1.9 m: too tall for a 1.3 m jump, so dodge it
    v.userData.vehicle = v.name;
    if (v.name === 'trotro') { v.userData.ramp = buildRamp(); v.add(v.userData.ramp); }
    v.visible = false;
    scene.add(v);
    obstacles.push(v);
  }

  for (let i = 0; i < 40; i++) {
    const coin = new THREE.Mesh(coinGeo, coinMat);
    coin.visible = false;
    coin.userData.isAirCoin = false;
    scene.add(coin);
    coins.push(coin);
  }

  powerUps.push(createMagnetPickupMesh(), createBoostPickupMesh(), createFlightPickupMesh());
  powerUps.forEach((p) => {
    p.visible = false;
    p.position.y = 1.25;
    scene.add(p);
  });

  function randomPowerUpGap() {
    return POWERUP_GAP_MIN + rand() * (POWERUP_GAP_MAX - POWERUP_GAP_MIN);
  }

  function spawnAirCoinRow() {
    const zStart = -58;
    const airLane = Math.floor(Math.random() * 3);
    for (let i = 0; i < 4; i++) {
      const coin = coins.find((c) => !c.visible);
      if (!coin) break;
      coin.userData.isAirCoin = true;
      coin.position.set(LANES[airLane], FLIGHT_HEIGHT + 0.2, zStart - i * 4.5);
      coin.visible = true;
    }
  }

  function spawnObstacle(lane, zPos) {
    // now and then a parked trotro instead of a barrier or bin
    const r = rand();
    if (r < 0.14 && spawnConvoy(lane, zPos - 1.5)) return;
    if (r < 0.24 && spawnVehicle('trotro', lane, zPos - 1.5, 0)) return;
    const free = obstacles.filter((o) => !o.visible && !o.userData.vehicle);
    if (free.length === 0) return;
    const obs = pick(free);
    obs.position.set(LANES[lane], obs.userData.groundY || 0, zPos);
    obs.visible = true;
  }
  // a row of 2-4 parked trotros nose to tail, a ramp up the first: short gaps you run across, wide ones you jump
  const SHORT_GAP = 0.8, WIDE_GAP = 3.0;
  function spawnConvoy(lane, zPos) {
    const n = 2 + Math.floor(rand() * 3);
    if (vehicles.filter((o) => !o.visible && o.userData.vehicle === 'trotro').length < n) return false;
    let z = zPos, gapBefore = 0, bigBefore = false;
    for (let k = 0; k < n; k++) {
      spawnVehicle('trotro', lane, z, 0, k === 0);
      const bus = vehicles.find((o) => o.visible && o.userData.vehicle === 'trotro' && o.position.z === z && o.position.x === LANES[lane]);
      if (bus) { bus.userData.gapBefore = gapBefore; bus.userData.bigGap = bigBefore; }
      if (k === 0) { const first = vehicles.find((o) => o.visible && o.userData.vehicle === 'trotro' && o.position.z === z && o.position.x === LANES[lane]); if (first && rand() < 0.85) first.userData.ramp.visible = true; }
      if (k === n - 1) break;
      // the faster you run, the more of the gaps are real jumps, and the wider they get
      const fast = THREE.MathUtils.clamp((courseSpeed() - BASE_SPEED) / (MAX_SPEED - BASE_SPEED), 0, 1);
      // a wide gap is at least a quarter second of running, so walking off drops you ~0.7 m: below the next roof.
      // half of them are big (40-80% wider): miss a big one and it's a crash, a smaller one a stumble
      const wide = rand() < 0.35 + 0.45 * fast, big = rand() < 0.5;
      const gap = wide ? Math.max(WIDE_GAP, courseSpeed() * 0.24) * (big ? 1.4 + 0.4 * rand() : 1 + 0.15 * rand()) : SHORT_GAP;
      if (wide) {                                     // cedis arc over a gap you have to jump
        for (const [f, dy] of [[0.2, 1.3], [0.5, 1.7], [0.8, 1.3]]) {
          const dz = -f * gap;
          const coin = coins.find((c) => !c.visible);
          if (!coin) break;
          coin.userData.isAirCoin = false;
          coin.position.set(LANES[lane], ROOF_Y + dy, z - 2.4 + dz);   // z - 2.4 is the back of this bus
          coin.visible = true;
        }
      }
      z -= 4.8 + gap;
      gapBefore = wide ? gap : 0; bigBefore = wide && big;
    }
    return true;
  }
  function spawnVehicle(kind, lane, zPos, speed, rampOk = true) {
    const v = vehicles.find((o) => !o.visible && o.userData.vehicle === kind);
    if (!v) return false;
    v.position.set(LANES[lane], 0, zPos);
    v.rotation.y = speed > 0 ? 0 : Math.PI;         // oncoming face you; parked ones show you their back
    v.userData.speed = speed;
    v.userData.gapBefore = 0; v.userData.bigGap = false;
    v.visible = true;
    if (v.userData.ramp) {
      v.userData.ramp.visible = speed === 0 && rampOk && rand() < 0.6;
      // cedis along the roof (and up the ramp) of parked trotros
      if (speed === 0) {
        const spots = [-1.6, 0, 1.6].map((dz) => [zPos + dz, ROOF_Y + 0.9]);
        if (v.userData.ramp.visible) spots.push([zPos + 3.2, ROOF_Y * 0.55 + 0.9], [zPos + 4.3, ROOF_Y * 0.15 + 0.9]);
        for (const [z, y] of spots) {
          const coin = coins.find((c) => !c.visible);
          if (!coin) break;
          coin.userData.isAirCoin = false;
          coin.position.set(LANES[lane], y, z);
          coin.visible = true;
        }
      }
    }
    return true;
  }
  // oncoming traffic closes faster than the road, so it passes everything between it and you. Fair only if
  // its lane is empty all the way to you and every row ahead leaves another lane open.
  let trafficLane = -1;   // while set, waves keep this lane clear and block only one other, until traffic comes down it
  function trySpawnOncoming() {
    if (obstacles.some((o) => o.visible && o.userData.speed > 0)) return;      // one at a time
    const rows = new Map();
    for (const o of obstacles) {
      if (!o.visible || o.position.z > 2) continue;
      const k = Math.round(o.position.z / 4);
      if (!rows.has(k)) rows.set(k, new Set());
      rows.get(k).add(LANES.indexOf(LANES.reduce((a, b) => (Math.abs(b - o.position.x) < Math.abs(a - o.position.x) ? b : a))));
    }
    if ([...rows.values()].some((r) => r.size > 1)) return;
    const blocked = new Set([...rows.values()].flatMap((r) => [...r]));
    const open = [0, 1, 2].filter((l) => !blocked.has(l));
    if (open.length === 0) return;
    const kind = Math.random() < 0.5 ? 'okada' : 'trotro';
    if (spawnVehicle(kind, open.includes(trafficLane) ? trafficLane : pickRandom(open), -88, kind === 'okada' ? 9 : 6)) trafficLane = -1;
  }

  // One wave = 1 (sometimes 2) blocked lanes + a coin row in a free lane.
  function spawnWave(zPos) {
    if (piece && piece.lane !== undefined && zPos > pieceGroup.position.z - piece.len - 6) {   // beside the rooftops or balcony: one street lane blocked
      spawnObstacle(pickRandom([0, 1, 2].filter((l) => l !== piece.lane)), zPos);
      return;
    }
    const order = [0, 1, 2].sort(() => rand() - 0.5);
    if (!race && trafficLane < 0 && playing && Math.random() < 0.22 + currentTierIndex * 0.06) trafficLane = Math.floor(Math.random() * 3);
    if (trafficLane >= 0) order.push(order.splice(order.indexOf(trafficLane), 1)[0]);   // never block the traffic lane
    const chanceTwo = currentTierIndex === 0 ? 0.3 : currentTierIndex === 1 ? 0.5 : 0.65;
    const twoBlocked = trafficLane < 0 && rand() < chanceTwo;
    const blockCount = twoBlocked ? 2 : 1;
    for (let b = 0; b < blockCount; b++) spawnObstacle(order[b], zPos);
    const safeLane = order[blockCount];
    if (trafficLane >= 0) trySpawnOncoming();
    else if (!race && playing && Math.random() < 0.3 + currentTierIndex * 0.05 + (district && district.kind === 'market' ? 0.35 : 0)) spawnHawker(zPos + 11 + runSpeed * 0.27);

    if (flightTimer <= 0) {
      for (let c = 0; c < 5; c++) {
        const coin = coins.find((item) => !item.visible);
        if (!coin) break;
        coin.userData.isAirCoin = false;
        coin.userData.piece = false;
        coin.position.set(LANES[safeLane], 1.1, zPos + 12 - c * 2.2);
        coin.visible = true;
      }
    }

    if (rand() < 0.22) {
      const pw = pureWaters.find((p) => !p.visible);
      if (pw) { pw.position.set(LANES[safeLane], 1.0, zPos + 3); pw.visible = true; }
    }

    const anyPickupVisible = powerUps.some((p) => p.visible);
    const anyPowerActive = magnetTimer > 0 || boostTimer > 0 || flightTimer > 0;
    // in a race the power-ups come at set distances, the same for both players, whatever either is carrying
    if (race ? waveD >= powerUpCooldown : powerUpCooldown <= 0 && !anyPickupVisible && !anyPowerActive) {
      const candidate = pick(powerUps);
      candidate.position.set(LANES[safeLane], 1.25, zPos + 17);
      candidate.visible = true;
      powerUpCooldown = (race ? waveD : 0) + randomPowerUpGap();
    }
  }

  /* ---------- HUD updates ---------- */
  function updateCoinUI() {
    if (hud.coinEl) hud.coinEl.textContent = `🪙 ${coinCount}`;
  }

  function updateSpeedTierUI(tier, toastActive) {
    if (!hud.speedTierEl) return;
    const kmh = Math.round(runSpeed * KMH_PER_UNIT);
    hud.speedTierEl.textContent = toastActive ? `${tier.badge}! ${kmh} km/h` : `SPEED: ${kmh} km/h`;
    hud.speedTierEl.style.transform = toastActive ? 'scale(1.1)' : 'scale(1)';
  }

  function renderPowerUpBar(id, label, timer, accentColor) {
    let row = document.getElementById(id);
    if (timer <= 0) {
      if (row) row.remove();
      return;
    }
    if (!hud.powerUpHudEl) return;

    if (!row) {
      row = document.createElement('div');
      row.id = id;
      row.style.cssText = `background:rgba(15,20,28,.78);border:1px solid ${accentColor};border-radius:8px;padding:5px 8px;font-size:12px;font-weight:700;color:#fff;`;

      const topText = document.createElement('div');
      topText.className = 'pu-label';
      topText.style.cssText = 'display:flex;justify-content:space-between;margin-bottom:4px;';

      const track = document.createElement('div');
      track.style.cssText = 'width:100%;height:6px;border-radius:4px;background:rgba(255,255,255,.18);overflow:hidden;';
      const fill = document.createElement('div');
      fill.className = 'pu-fill';
      fill.style.cssText = `height:100%;width:100%;background:${accentColor};transition:width .05s linear;`;

      track.appendChild(fill);
      row.appendChild(topText);
      row.appendChild(track);
      hud.powerUpHudEl.appendChild(row);
    }

    const pct = Math.max(0, Math.min(100, (timer / POWERUP_DURATION) * 100));
    const topText = row.querySelector('.pu-label');
    const fill = row.querySelector('.pu-fill');
    if (topText) topText.innerHTML = `<span>${label}</span><span>${timer.toFixed(1)}s</span>`;
    if (fill) fill.style.width = `${pct}%`;
  }

  function updatePowerUpUI() {
    renderPowerUpBar(`pu-${idx}-magnet`, '🧲 Magnet', magnetTimer, '#ff4d6d');
    renderPowerUpBar(`pu-${idx}-boost`, '⚡ Turbo Boost', boostTimer, '#00e5ff');
    renderPowerUpBar(`pu-${idx}-flight`, '🕊️ Sky Flight', flightTimer, '#b5ff5e');
  }

  /* ---------- Crash effect: debris burst + smoke + flash + camera shake ---------- */
  const crashParts = [];
  const crashSmoke = [];
  let crashFlash = null;
  let crashShake = 0;
  const crashCamBase = new THREE.Vector3();

  (function buildCrashFx() {
    const colors = [0xffb703, 0xff6b35, 0xffe08a, 0xffffff, 0x3a3a3a];
    for (let i = 0; i < 44; i++) {
      const m = new THREE.Mesh(
        crashAssets.cubeGeo,
        new THREE.MeshBasicMaterial({ color: colors[i % colors.length], transparent: true })
      );
      m.visible = false;
      m.userData.vel = new THREE.Vector3();
      m.userData.life = 0;
      m.userData.max = 1;
      scene.add(m);
      crashParts.push(m);
    }

    for (let i = 0; i < 10; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: crashAssets.smokeTex, transparent: true, depthWrite: false, fog: false })
      );
      s.visible = false;
      s.userData.life = 0;
      s.userData.max = 1;
      scene.add(s);
      crashSmoke.push(s);
    }

    crashFlash = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: crashAssets.flashTex, transparent: true, depthWrite: false, fog: false })
    );
    crashFlash.visible = false;
    crashFlash.userData.life = 0;
    scene.add(crashFlash);
  })();

  const playerCenter = new THREE.Vector3();
  const playerBox = new THREE.Box3();
  const playerSize = new THREE.Vector3(0.6, 1, 0.6);
  const itemBox = new THREE.Box3();

  function spawnCrashEffect() {
    const p = playerCenter.clone();
    p.y = Math.max(p.y, 0.9);

    crashParts.forEach((m) => {
      const u = m.userData;
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 7;
      m.position.set(p.x + (Math.random() - 0.5) * 0.4, p.y + (Math.random() - 0.5) * 0.6, p.z);
      u.vel.set(Math.cos(a) * sp, 4 + Math.random() * 8, Math.sin(a) * sp);
      u.life = u.max = 0.9 + Math.random() * 0.8;
      m.material.opacity = 1;
      m.scale.setScalar(0.7 + Math.random() * 1.2);
      m.visible = true;
    });

    crashSmoke.forEach((s) => {
      s.position.set(p.x + (Math.random() - 0.5) * 1.2, p.y - 0.3 + Math.random() * 0.8, p.z + (Math.random() - 0.5) * 1.2);
      s.userData.life = s.userData.max = 0.9 + Math.random() * 0.7;
      s.userData.base = 1.4 + Math.random() * 1.2;
      s.scale.setScalar(s.userData.base);
      s.visible = true;
    });

    crashFlash.position.copy(p);
    crashFlash.userData.life = 0.35;
    crashFlash.visible = true;

    crashCamBase.copy(camera.position);
    crashShake = 0.5;
  }

  function updateCrashFx(delta) {
    if (over && caught) {
      updateChasers(delta, true);
      if (mixer) mixer.update(delta);
      if (runnerFace) runnerFace.update();
    }
    for (const m of crashParts) {
      if (!m.visible) continue;
      const u = m.userData;
      u.life -= delta;
      if (u.life <= 0) {
        m.visible = false;
        continue;
      }
      u.vel.y -= 22 * delta;
      m.position.addScaledVector(u.vel, delta);
      if (m.position.y < 0.1) {
        m.position.y = 0.1;
        u.vel.y *= -0.35;
        u.vel.x *= 0.8;
        u.vel.z *= 0.8;
      }
      m.rotation.x += 9 * delta;
      m.rotation.y += 7 * delta;
      m.material.opacity = Math.min(1, u.life / (u.max * 0.5));
    }

    for (const s of crashSmoke) {
      if (!s.visible) continue;
      const u = s.userData;
      u.life -= delta;
      if (u.life <= 0) {
        s.visible = false;
        continue;
      }
      const t = 1 - u.life / u.max;
      s.scale.setScalar(u.base * (1 + t * 2.4));
      s.position.y += 1.3 * delta;
      s.material.opacity = 0.6 * (1 - t);
    }

    if (crashFlash && crashFlash.visible) {
      crashFlash.userData.life -= delta;
      if (crashFlash.userData.life <= 0) {
        crashFlash.visible = false;
      } else {
        const t = 1 - crashFlash.userData.life / 0.35;
        crashFlash.scale.setScalar(3 + t * 7);
        crashFlash.material.opacity = 1 - t;
      }
    }

    if (crashShake > 0) {
      crashShake -= delta;
      if (crashShake <= 0) {
        camera.position.copy(crashCamBase);
      } else {
        const amp = crashShake * 0.7;
        camera.position.set(
          crashCamBase.x + (Math.random() - 0.5) * amp,
          crashCamBase.y + (Math.random() - 0.5) * amp,
          crashCamBase.z
        );
      }
    }
  }

  function hideCrashFx() {
    crashParts.forEach((m) => (m.visible = false));
    crashSmoke.forEach((s) => (s.visible = false));
    if (crashFlash) crashFlash.visible = false;
    crashShake = 0;
  }

  /* ---------- Reset / start / end ---------- */
  function reset() {
    playing = false;
    over = false;
    score = 0;
    distance = 0;
    coinCount = 0;
    currentTierIndex = 0;
    runSpeed = BASE_SPEED;
    magnetTimer = 0;
    boostTimer = 0;
    flightTimer = 0;
    graceTimer = 0;
    tierToastTimer = 0;
    powerUpCooldown = FIRST_POWERUP_AT;
    airCoinSpawnTimer = 0;

    currentLane = 1;
    stumbleTimer = 0;
    heatTimer = 0;
    lastMoveAt = -9;
    runTime = 0;
    caught = false;
    stumbledOn.clear();
    trail.length = 0;
    chasers.forEach((c) => { c.z = CHASE_FAR; c.g.visible = false; chaserPlay(c, 'run'); });
    trafficLane = -1;
    isJumping = false;
    isSliding = false;
    slideTimer = 0;
    velocityY = 0;
    leanX = 0;
    playerVisual.visible = true;
    hideCrashFx();
    playerVisual.scale.y = 1;
    playerVisual.rotation.set(0, 0, 0);
    playerVisual.position.y = 0;
    if (personModel) {
      personModel.position.y = 0;
      personModel.rotation.z = 0;
    }
    playerRoot.position.set(0, 0, 0);

    speedLines.forEach((l) => (l.visible = false));

    camera.fov = BASE_FOV;
    camera.position.set(0, BASE_CAM_Y, 8.0);
    camLookTarget.set(0, BASE_LOOK_Y, -5);
    camera.updateProjectionMatrix();

    hud.scoreEl.textContent = '0';
    updateCoinUI();
    updateSpeedTierUI(SPEED_TIERS[0], false);
    updatePowerUpUI();
    hud.bannerEl.style.display = 'none';

    clearJunction();
    turn = null;
    distToJunction = 160;
    clearPiece();
    endForest();
    endDistrict();
    distToDistrict = 600;
    forestDark = 0;
    applyForestLight();
    distToPiece = 300;
    pureWater = 0;
    showWater();
    pureWaters.forEach((p) => (p.visible = false));
    thrown.visible = false;
    toastT = 0;
    if (hud.msgEl) hud.msgEl.style.display = 'none';
    playerRoot.rotation.y = 0;
    nextChunkSequenceIndex = 0;
    roadPool.forEach((chunk, i) => {
      chunk.position.set(0, 0, 6 - i * CHUNK_LENGTH);
      applyRoadStyleToChunk(chunk, nextChunkSequenceIndex++);
    });

    obstacles.forEach((o) => (o.visible = false));
    hawkers.forEach((h) => { h.state = 'off'; h.g.visible = false; });
    coins.forEach((c) => {
      c.visible = false;
      c.userData.isAirCoin = false;
    });
    powerUps.forEach((p) => (p.visible = false));

    // First wave comes in at a fair distance, then the spawner takes over
    waveD = 0;
    if (rivalFig) rivalFig.g.visible = false;
    blockT = 0;
    spawnWave(-45);
    distToNextWave = 30;
  }

  function start(isRace = false) {
    race = isRace;
    rand = race ? seededRandom(RACE_SEED) : Math.random;
    reset();
    if (race) distToJunction = distToPiece = distToDistrict = Infinity;   // the race course: one long street, no turns, set pieces or districts
    if (race) { currentLane = idx === 0 ? 0 : 2; playerRoot.position.x = LANES[currentLane]; }   // side by side at the start, not on top of each other
    playing = true;
    if (clipDriven) playAction('run');
  }

  function endGame() {
    sfx.crash();
    windLevel(0);
    playing = false;
    over = true;
    speedLines.forEach((l) => (l.visible = false));

    if (caught) {
      // the boys catch up and grab you: you stay on screen, going down
      if (actions.crash) { activeAction && activeAction.fadeOut(0.1); actions.crash.reset().fadeIn(0.1).play(); activeAction = actions.crash; }
    } else {
      // the runner vanishes in a burst of debris, smoke and a flash
      playerVisual.visible = false;
      spawnCrashEffect();
    }

    result = { score: Math.floor(score), coins: coinCount, caught };
    if (api.onOver) api.onOver(api);
  }

  /* ---------- Set pieces: a flooded street, a zipline over a gutter, rooftops ---------- */
  const ROOF_B = 3.0, RAMP_B = 6;
  const BAL_H = 2.4, BAL_RAMP = 7, BAL_LEN = 150;    // the balcony: deck height, the plank ramp up to it, its length
  let onBalcony = false;
  const PIECES = ['flood', 'zipline', 'roofs', 'forest', 'balcony'];
  const pieceGroup = new THREE.Group();          // the piece's own props, moving with the road; local z 0 is where it starts
  scene.add(pieceGroup);
  let piece = null, distToPiece = 300, lastKind = null, nextKind = null, inFlood = false, zipping = false;
  const floodMat = new THREE.MeshStandardMaterial({ color: 0x6f8f8c, roughness: 0.12, metalness: 0.35, transparent: true, opacity: 0.88 });
  const gutterMat = new THREE.MeshStandardMaterial({ color: 0x3d4a2e, roughness: 0.2, metalness: 0.3 });
  const concreteMat = vMat(0x9a958c), ropeMat = vMat(0x2b2b2b), woodMat = vMat(0x8a5a32), roofMat = vMat(0x7d7a74);
  const windowMat = vMat(0x2b3a42, { roughness: 0.3 }), tankMat = vMat(0x161616, { roughness: 0.5 });
  const WALLS = [0xe9c46a, 0xf4a261, 0x8ecae6, 0xe5e5e5, 0xb5e48c, 0xd4a5a5].map((c) => vMat(c));
  const wake = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 3.2), new THREE.MeshBasicMaterial({ map: (() => {
    // a V of foam that fades out behind you
    const c = document.createElement('canvas');
    c.width = 64; c.height = 128;
    const x = c.getContext('2d');
    for (let i = 0; i < 260; i++) {
      const v = Math.random(), side = Math.random() < 0.5 ? -1 : 1, spread = 6 + v * 26;
      x.fillStyle = `rgba(255,255,255,${(1 - v) * 0.8})`;
      x.beginPath(); x.arc(32 + side * spread * Math.random(), v * 128, 1.5 + (1 - v) * 3, 0, Math.PI * 2); x.fill();
    }
    return new THREE.CanvasTexture(c);
  })(), transparent: true, depthWrite: false }));
  wake.rotation.x = -Math.PI / 2;
  wake.visible = false;
  scene.add(wake);
  function pbox(w, h, d, mat, x, y, z) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    pieceGroup.add(m);
    return m;
  }
  function pieceCoin(x, y, localZ) {
    const c = coins.find((k) => !k.visible);
    if (!c) return;
    c.userData.isAirCoin = false;
    c.userData.piece = true;
    c.userData.baseX = x; c.userData.baseY = y;
    c.position.set(x, y, pieceGroup.position.z + localZ);
    c.visible = true;
  }
  function toast(t) {
    if (!hud.msgEl) return;
    hud.msgEl.textContent = t;
    hud.msgEl.style.display = 'block';
    toastT = 2.6;
  }
  let toastT = 0;

  // the waterslide: run up a hill, then surf a storm drain down the other side. It bends left and right;
  // the lanes stay put under you, so the channel ahead is bent relative to where you are each frame.
  const SL_UP = 30, SL_H = 8, SL_LEN = 72;
  const slideY = (s) => s <= 0 ? 0 : s < SL_UP ? SL_H * s / SL_UP : s < SL_UP + SL_LEN ? SL_H * (1 - (s - SL_UP) / SL_LEN) : 0;
  const slideC = (s) => { const u = THREE.MathUtils.clamp((s - SL_UP) / SL_LEN, 0, 1); return 6 * Math.sin(3 * Math.PI * u) * Math.sin(Math.PI * u); };
  const slideD = (s) => slideC(s + 0.5) - slideC(s - 0.5);           // its slope dx/ds
  let slideSP = 0, slideBank = 0, camRoll = 0;
  const slideWater = new THREE.MeshStandardMaterial({ color: 0x7fa9a6, roughness: 0.15, metalness: 0.3, map: (() => {   // streaks that run downhill
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const x = c.getContext('2d');
    x.fillStyle = '#5f8784'; x.fillRect(0, 0, 64, 256);
    for (let i = 0; i < 26; i++) { x.fillStyle = `rgba(230,245,245,${0.25 + Math.random() * 0.4})`; x.fillRect(Math.random() * 64, Math.random() * 256, 1.5 + Math.random() * 2, 18 + Math.random() * 40); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 0.5); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })() });                                                     // where you are along it
  const slideBend = (s) => slideC(s) - slideC(slideSP) - slideD(slideSP) * (s - slideSP);
  function buildFlood() {
    piece.len = SL_UP + SL_LEN + 4;
    piece.segs = [];
    // the hill: an earth wedge you run up
    const hill = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(SL_UP + 0.5, 0), new THREE.Vector2(SL_UP + 0.5, SL_H), new THREE.Vector2(SL_UP, SL_H)]);
    const hg = new THREE.ExtrudeGeometry(hill, { depth: 9.2, bevelEnabled: false });
    hg.rotateY(Math.PI / 2).translate(-4.6, 0, 0);
    pieceGroup.add(new THREE.Mesh(hg, vMat(0x8a5a35, { flatShading: true })));
    // the channel, in 2 m segments that each sit on their own bit of hill
    const pitch = Math.atan(SL_H / SL_LEN);
    const earth = vMat(0x8a5a35), moundMats = [earth, earth, vMat(0x2c4a47), earth, earth, earth];   // dark top, so the joins in the bends don't show
    for (let s = SL_UP; s < SL_UP + SL_LEN + 4; s += 2) {
      const g = new THREE.Group(), h = slideY(s + 1);
      g.rotation.order = 'YXZ';
      g.rotation.x = s < SL_UP + SL_LEN ? -pitch : 0;
      const water = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 2.5), slideWater);
      water.rotation.x = -Math.PI / 2; water.position.y = 0.05;
      g.add(water);
      [-1, 1].forEach((sd) => { const w = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.9, 2.4), concreteMat); w.position.set(sd * 4.45, 0.3, 0); g.add(w); });
      if (h > 0.05) { const m = new THREE.Mesh(new THREE.BoxGeometry(8.9, h, 2.0), moundMats); m.position.y = -h / 2 - 0.25; g.add(m); }
      pieceGroup.add(g);
      piece.segs.push({ g, s: s + 1 });
    }
    // floating crates: one or two lanes of each row, never all three; coins show the free lane
    for (let r = 0; r < 4; r++) {
      const s = SL_UP + 14 + r * 13, free = Math.floor(Math.random() * 3);
      [0, 1, 2].filter((l) => l !== free && (Math.random() < 0.6 || l === (free + 1) % 3)).forEach((l) => {
        const m = pbox(1.0, 0.55, 1.0, woodMat, LANES[l], 0.2, -s);
        m.rotation.y = Math.random();
        const band = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.1, 1.02), vMat(0x5c3a1e));   // a darker plank round the middle
        band.position.y = 0.05;
        m.add(band);
        piece.hazards.push({ m, x: LANES[l], z: -s, s });
      });
      for (let c = 0; c < 3; c++) pieceCoin(LANES[free], 0.7, -(s - 4 + c * 2.5));
    }
  }
  function buildZipline() {
    const gap = Math.max(18, runSpeed * 1.1 + 6);
    piece.len = gap + 2;
    piece.gap = gap;
    const water = new THREE.Mesh(new THREE.PlaneGeometry(30, gap), gutterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0.06, -1 - gap / 2);
    pieceGroup.add(water);
    pbox(30, 0.2, 0.45, concreteMat, 0, 0.1, -1);
    pbox(30, 0.2, 0.45, concreteMat, 0, 0.1, -1 - gap);
    const A = new THREE.Vector3(0, 4.85, 1), B = new THREE.Vector3(0, 3.85, -gap - 2.5);
    [[A.z, A.y + 0.15], [B.z, B.y + 0.15]].forEach(([z, h]) => {      // a gantry over the road at each end
      [-4.9, 4.9].forEach((x) => pbox(0.25, h, 0.25, woodMat, x, h / 2, z));
      pbox(10.1, 0.25, 0.25, woodMat, 0, h, z);
    });
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, A.distanceTo(B), 6), ropeMat);
    rope.position.copy(A).add(B).multiplyScalar(0.5);
    rope.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    pieceGroup.add(rope);
    const handle = makeHandle();
    pieceGroup.add(handle);
    Object.assign(piece, { A, B, handle });
    handle.position.set(0, A.y, A.z - 0.6);
    for (let c = 0; c < 6; c++) {                         // coins to catch on the way across, at body height under the rope
      const lz = -3 - c * (gap / 6);
      pieceCoin(0, ropeY(lz) - 1.4, lz);
    }
  }
  function makeHandle() {                            // a zipline handle: a red bar on a short strap
    const handle = new THREE.Group();
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.07, 0.07), vMat(0xc0392b));
    bar.position.y = -0.35;
    handle.add(bar, new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.35, 0.03), ropeMat));
    handle.children[1].position.y = -0.17;
    return handle;
  }
  function ropeY(localZ) {
    return piece.A.y + ((piece.B.y - piece.A.y) * (piece.A.z - localZ)) / (piece.A.z - piece.B.z);
  }
  // the rooftop shortcut: a row of houses along one side lane, with a ramp up in that lane; the other lanes stay street
  function buildRoofs() {
    const side = Math.random() < 0.5 ? -1 : 1, rx = LANES[side < 0 ? 0 : 2];
    const hx = side * 3.825, hw = 5.35;                 // the houses run from the road (x = ±1.15) out past the kerb
    Object.assign(piece, { side, lane: side < 0 ? 0 : 2 });
    const slope = Math.hypot(RAMP_B, ROOF_B);
    const ramp = pbox(2.6, 0.2, slope, woodMat, rx, ROOF_B / 2, -RAMP_B / 2);
    ramp.rotation.x = Math.atan2(ROOF_B, RAMP_B);
    let z = -RAMP_B, gap = 0;
    const n = 4 + (Math.random() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const len = 10 + Math.random() * 8;
      pbox(hw, ROOF_B, len, WALLS[(i + Math.floor(Math.random() * 6)) % 6], hx, ROOF_B / 2, z - len / 2);
      pbox(hw + 0.2, 0.14, len + 0.2, roofMat, hx, ROOF_B + 0.02, z - len / 2);
      pbox(0.2, 0.4, len, roofMat, side * 6.4, ROOF_B + 0.2, z - len / 2);                // low wall along the far edge
      for (let wz = z - 2; wz > z - len + 1.5; wz -= 3.2) {                              // windows facing the street
        pbox(0.06, 0.9, 1.1, windowMat, side * 1.13, ROOF_B * 0.55, wz);
      }
      if (Math.random() < 0.7) {                                                        // a black polytank off your lane
        const t = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 14), tankMat);
        t.position.set(side * 5.3, ROOF_B + 0.62, z - 2 - Math.random() * (len - 4));
        pieceGroup.add(t);
      }
      piece.blocks.push({ z0: z, z1: z - len });
      for (let c = 0; c < 4; c++) pieceCoin(rx, ROOF_B + 0.9, z - 2.5 - c * 2.2);      // the shortcut pays better than the street
      gap = 2.4 + Math.random() * 1.2;
      if (i < n - 1) pieceCoin(rx, ROOF_B + 1.7, z - len - gap / 2);   // a coin over each gap, for the brave
      z -= len + gap;
    }
    piece.len = -(z + gap);
    const pw = pureWaters.find((p) => !p.visible);
    if (pw) { pw.position.set(rx, ROOF_B + 0.9, pieceGroup.position.z + piece.blocks[1].z0 - 4); pw.visible = true; }
  }
  // the street's own houses, poles and props on one side make way for a set piece built there
  function hideSide(side, near, far) {
    for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) {
      const wz = a.parent.position.z + a.position.z;
      a.visible = !(a.userData.side === side && wz < near && wz > far);
    }
  }

  /* ---------- The balcony: a plank up to a wooden walkway along the house fronts ---------- */
  function buildBalcony() {
    const s = Math.random() < 0.5 ? -1 : 1, ex = LANES[s < 0 ? 0 : 2], bx = s * 4.6, end = BAL_LEN - 4;
    Object.assign(piece, { side: s, lane: s < 0 ? 0 : 2, bx, deckEnd: end, len: BAL_LEN, cracks: [], bridges: [], hz: [] });
    // the plank ramp, up from the edge lane, and the landing at its top that reaches out to the deck
    const slope = Math.hypot(BAL_RAMP, BAL_H);
    const ramp = pbox(1.3, 0.12, slope, woodMat, ex, BAL_H / 2, -BAL_RAMP / 2);
    ramp.rotation.x = Math.atan2(BAL_H, BAL_RAMP);
    pbox(Math.abs(bx - ex) + 1.4, 0.14, 3, woodMat, (ex + bx) / 2, BAL_H - 0.07, -BAL_RAMP - 1.5);
    // the house fronts behind, two storeys, windows on both floors and a door onto the balcony
    for (let z = 2, i = 0; z > -BAL_LEN; i++) {
      const len = 10 + Math.random() * 6;
      pbox(3, 6.2, len, WALLS[(i * 5 + 2) % 6], s * 7.45, 3.1, z - len / 2);
      pbox(3.3, 0.2, len + 0.1, roofMat, s * 7.45, 6.3, z - len / 2);
      for (let wz = z - 2; wz > z - len + 1.5; wz -= 3.4) {
        pbox(0.06, 0.9, 1.1, windowMat, s * 5.94, 1.3, wz);
        pbox(0.06, wz % 2 ? 1.8 : 0.9, 1, windowMat, s * 5.94, BAL_H + (wz % 2 ? 0.9 : 1.2), wz);
      }
      z -= len;
    }
    // the deck, with old cracked planks between some of the houses
    const crackAt = [24, 66, 88, 128];   // hazards about 12 m apart, so a jump at the starting speed lands clear
    let from = BAL_RAMP;
    for (const d of [...crackAt, end + 0.9]) {
      pbox(2.3, 0.14, d - 0.9 - from, woodMat, s * 4.75, BAL_H - 0.07, -(from + d - 0.9) / 2);
      if (d < end) {
        const m = pbox(2.3, 0.1, 1.8, vMat(0x4a3423), s * 4.75, BAL_H - 0.06, -d);   // darker, split down the middle
        const split = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.02, 0.06), vMat(0x111111));
        split.position.y = 0.06; m.add(split);
        piece.cracks.push({ d, m, snapped: false, creaked: false, fall: 0 });
      }
      from = d + 0.9;
    }
    for (let d = BAL_RAMP + 1; d < end; d += 3) {                    // posts under the deck, and the rail on the house side
      pbox(0.16, BAL_H, 0.16, woodMat, s * 3.75, BAL_H / 2, -d);
      pbox(0.16, BAL_H, 0.16, woodMat, s * 5.75, BAL_H / 2, -d);
    }
    pbox(0.08, 0.08, end - BAL_RAMP, woodMat, s * 5.85, BAL_H + 0.9, -(end + BAL_RAMP) / 2);
    // two parked trotros in the edge lane, each with a plank across from its roof
    for (const d of [45, 100]) {
      const wz = pieceGroup.position.z - d;
      if (!spawnVehicle('trotro', piece.lane, wz, 0)) continue;
      const v = vehicles.find((o) => o.visible && o.userData.vehicle === 'trotro' && o.position.z === wz && o.position.x === ex);
      if (!v) continue;
      v.userData.ramp.visible = true;
      v.userData.pieceOwned = true;
      for (const dz of [-1.6, -0.55, 0.55, 1.6]) {
        const pl = pbox(Math.abs(bx - ex) + 0.6, 0.08, 0.9, woodMat, (ex + bx) / 2, (ROOF_Y + BAL_H) / 2 + 0.02, -d + dz);
        pl.rotation.z = s * Math.atan2(BAL_H - ROOF_Y, Math.abs(bx - ex));
      }
      piece.bridges.push({ d });
    }
    // things on the deck
    const add = (type, d, m) => piece.hz.push({ type, d, m, hit: false });
    for (const d of [36, 108]) {                                       // a washing line: slide under the cloths
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.03, 0.03), ropeMat));
      g.children[0].position.y = 2.2;
      [0xe63946, 0xf1faee, 0x1d70b8, 0xf2c230].forEach((c, k) => {
        const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.05, 0.05), vMat(c));
        cloth.position.set(-0.85 + k * 0.57, 1.65, 0); g.add(cloth);
      });
      g.position.set(s * 4.75, BAL_H, -d); pieceGroup.add(g); add('laundry', d, g);
    }
    for (const d of [56]) {                                       // a coal pot and flower pots: jump them
      const g = new THREE.Group();
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.22, 0.45, 10), vMat(0x2b2b2b));
      pot.position.set(0, 0.22, 0); g.add(pot);
      const coals = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.05, 10), new THREE.MeshBasicMaterial({ color: 0xff5a1f }));
      coals.position.y = 0.46; g.add(coals);
      for (const ox of [-0.65, 0.65]) {
        const fp = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.15, 0.35, 8), vMat(0xb5532b));
        fp.position.set(ox, 0.17, 0.1); g.add(fp);
        const leaves = new THREE.Mesh(new THREE.IcosahedronGeometry(0.25, 0), vMat(0x2f7d32, { flatShading: true }));
        leaves.position.set(ox, 0.5, 0.1); g.add(leaves);
      }
      g.position.set(bx, BAL_H, -d); pieceGroup.add(g); add('pot', d, g);
    }
    {                                                                 // a dog asleep across the planks: jump it
      const g = new THREE.Group(), fur = vMat(0xc49a6c);
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.32, 0.36), fur); body.position.y = 0.16; g.add(body);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.26, 0.3), fur); head.position.set(0.55, 0.18, 0.05); g.add(head);
      const ear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.1), vMat(0x7a5a3a)); ear.position.set(0.55, 0.34, 0.12); g.add(ear);
      g.position.set(bx, BAL_H, -78); pieceGroup.add(g); add('dog', 78, g);
    }
    {                                                                 // an auntie at her door with a bucket of water: slide under it
      const sheet = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.9, 0.5), new THREE.MeshBasicMaterial({ color: 0x9ad7ff, transparent: true, opacity: 0.6 }));
      sheet.position.set(s * 4.6, BAL_H + 1.45, -118); sheet.visible = false; pieceGroup.add(sheet); add('auntie', 118, sheet);
    }
    add('child', 136, null);                                          // a child holding a hand out: a high five
    {                                                                 // a stash of cedis near the end, and a power-up
      const sack = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), vMat(0xa47c48));
      sack.scale.set(1, 0.8, 1); sack.position.set(bx, BAL_H + 0.34, -141); pieceGroup.add(sack); add('stash', 141, sack);
      const p = pickRandom(powerUps.filter((q) => !q.visible));
      if (p) { p.position.set(bx, BAL_H + 1.25, pieceGroup.position.z - 137); p.visible = true; p.userData.pieceOwned = true; }
    }
    for (let d = 12; d < end - 10; d += 9) if (!crackAt.some((c) => Math.abs(c - d) < 3)) for (let k = 0; k < 3; k++) pieceCoin(bx, BAL_H + 0.9, -d - k * 1.6);
  }
  function updateBalcony(delta, zs, x, y) {
    const on = onBalcony && Math.abs(x - piece.bx) < 0.8;
    // up the plank ramp: its top carries you out onto the deck
    if (!onBalcony && !piece.boarded && currentLane === piece.lane && y > BAL_H - 0.3 && zs >= BAL_RAMP - 0.2 && zs <= BAL_RAMP + 3) { onBalcony = true; piece.boarded = true; }
    if (onBalcony && zs > piece.deckEnd) { onBalcony = false; }                        // the end of the deck: back down to the street
    for (const c of piece.cracks) {
      const dz = zs - c.d;
      if (c.snapped) { if (c.fall < 1.2) { c.fall += delta; c.m.position.y -= 6 * c.fall * delta; c.m.rotation.x += 3 * delta; } continue; }
      if (dz > -6 && dz < 0) c.m.position.y = BAL_H - 0.06 - 0.12 * (1 + dz / 6);   // it sags as you come
      if (on && !c.creaked && dz > -6) { c.creaked = true; sfx.creak(); }
      if (on && Math.abs(dz) < 0.9 && y <= BAL_H + 0.05 && !isJumping && playing) {   // stood on it: it gives way
        c.snapped = true; sfx.snap(); onBalcony = false; toast('The plank broke!'); stumble();
      }
    }
    const A = SP.auntie, C = SP.child;
    for (const h of piece.hz) {
      const dz = zs - h.d, here = on && Math.abs(dz) < 0.7 && playing;
      if (h.type === 'laundry' && here && !h.hit && !isSliding) { h.hit = true; toast('Tangled in the washing!'); stumble(); }
      if ((h.type === 'pot' || h.type === 'dog') && here && !h.hit && y < BAL_H + 0.55) {
        h.hit = true; stumble();
        if (h.type === 'dog') { h.m.rotation.z = -0.5; h.m.position.y += 0.2; toast('Woof! The dog is up'); } else toast('Mind the coal pot!');
      }
      if (h.type === 'auntie' && A) {
        A.g.visible = dz > -60 && dz < 8;
        A.g.position.set(piece.side * 5.45, BAL_H, -h.d + zs);
        A.bubble.visible = dz > -32 && dz < -4;
        if (!h.thrown && dz > -9) { h.thrown = true; h.m.visible = true; sfx.splash(); }
        if (h.m.visible) h.m.scale.y = Math.min(1, h.m.scale.y + delta * 6);
        if (here && h.thrown && !h.hit && !isSliding) { h.hit = true; toast('Splash! Auntie got you'); stumble(); }
      }
      if (h.type === 'child' && C) {
        C.g.visible = dz > -60 && dz < 8;
        C.g.position.set(piece.side * 5.4, BAL_H, -h.d + zs);
        if (here && !h.hit) { h.hit = true; coinCount += 10; updateCoinUI(); sfx.coin(); toast('High five! +10 cedis'); }
      }
      if (h.type === 'stash' && here && !h.hit) { h.hit = true; h.m.visible = false; coinCount += 50; score += 500; updateCoinUI(); sfx.power(); toast('A hidden stash! +50 cedis'); }
    }
    for (const f of [A, C]) if (f && f.g.visible) { f.g.rotation.y = piece.side * 0.75 * Math.PI; chaserPlay(f, 'idle'); f.m.update(delta); }
    hideSide(piece.side, zs + 4, zs - piece.len - 4);
  }
  function startPiece(kind) {
    kind = kind || pickRandom(PIECES.filter((k) => k !== lastKind && (k !== 'forest' || distance > 500)));
    lastKind = kind;
    pieceGroup.position.set(0, 0, -85);
    piece = { kind, len: 0, hazards: [], blocks: [] };
    if (kind === 'flood') buildFlood();
    else if (kind === 'zipline') buildZipline();
    else if (kind === 'roofs') buildRoofs();
    else if (kind === 'balcony') buildBalcony();
    else buildForest();
    toast(kind === 'flood' ? 'Up the hill, then surf the drain down!' : kind === 'zipline' ? 'Open gutter ahead: jump for the rope!' : kind === 'roofs' ? `Rooftop shortcut on the ${piece.side < 0 ? 'left' : 'right'}: take the ramp!` : kind === 'balcony' ? `Wooden balcony on the ${piece.side < 0 ? 'left' : 'right'}: up the plank!` : 'The dark forest... nobody goes in there');
  }
  function clearPiece() {
    if (piece && piece.kind === 'forest') endForest();
    if (piece && piece.side) for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) a.visible = true;
    onBalcony = false;
    obstacles.forEach((o) => delete o.userData.pieceOwned);
    powerUps.forEach((p) => delete p.userData.pieceOwned);
    if (SP.auntie) SP.auntie.g.visible = SP.child.g.visible = false;
    pieceGroup.traverse((o) => o.geometry && o.geometry.dispose());
    pieceGroup.clear();
    piece = null;
    inFlood = false;
    slideBank = 0;
    zipping = false;
    wake.visible = false;
  }
  function updatePiece(delta, step) {
    updateForestLight(delta);
    if (toastT > 0 && (toastT -= delta) <= 0 && hud.msgEl) hud.msgEl.style.display = 'none';
    if (!piece) return;
    const zs = (pieceGroup.position.z += step), x = playerRoot.position.x, y = playerRoot.position.y;
    // nothing else on the road inside the piece
    const near = zs + 3, far = zs - piece.len - 3, inside = (z) => z < near && z > far;
    // (a set piece along one side, the rooftops or the balcony, leaves the other lanes to the street)
    const sideLane = piece.lane !== undefined ? LANES[piece.lane] : null;
    for (const o of obstacles) if (o.visible && !o.userData.pieceOwned && inside(o.position.z) && (sideLane === null || Math.abs(o.position.x - sideLane) < 1)) o.visible = false;
    for (const c of coins) if (c.visible && !c.userData.piece && !c.userData.isAirCoin && inside(c.position.z)) c.visible = false;
    for (const p of powerUps) if (p.visible && !p.userData.pieceOwned && inside(p.position.z)) p.visible = false;
    for (const h of hawkers) if (h.state !== 'off' && inside(h.g.position.z)) { h.state = 'off'; h.g.visible = false; }

    if (piece.kind === 'flood') {
      slideSP = zs;
      inFlood = zs >= SL_UP && zs < SL_UP + SL_LEN + 2 && flightTimer <= 0;
      const ground = slideY(zs);
      if (inFlood && !isJumping) { isSliding = true; slideTimer = Math.max(slideTimer, 0.25); }
      wake.visible = inFlood && y < ground + 0.3;
      if (wake.visible) { wake.position.set(x, ground + 0.08, 1.3); wake.scale.set(1 + Math.sin(runTime * 30) * 0.12, 1, 1); }
      const yaw0 = Math.atan(slideD(zs));
      slideWater.map.offset.y += delta * runSpeed / 5;
      for (const sg of piece.segs) {
        sg.g.position.set(slideBend(sg.s), slideY(sg.s), -sg.s);
        sg.g.rotation.y = -(Math.atan(slideD(sg.s)) - yaw0);
      }
      for (const hz of piece.hazards) {
        hz.m.position.set(hz.x + slideBend(hz.s), slideY(hz.s) + 0.2 + Math.sin(runTime * 3 + hz.z) * 0.06, hz.z);
        if (!hz.hit && Math.abs(zs + hz.z) < 0.7 && Math.abs(x - hz.x) < 0.95 && y < ground + 0.6) { hz.hit = true; stumble(); }
      }
      for (const c of coins) {
        if (!c.visible || !c.userData.piece) continue;
        const cs = zs - c.position.z;
        c.position.x = c.userData.baseX + slideBend(cs);
        c.position.y = c.userData.baseY + slideY(cs);
      }
      // lean into the bends
      slideBank = inFlood ? THREE.MathUtils.clamp((slideD(zs + 1) - slideD(zs - 1)) * 2.2, -0.4, 0.4) : 0;
    } else if (piece.kind === 'zipline') {
      const edge = zs - 1;                                   // world z of the gutter's near lip
      if (!zipping && !piece.used && edge > -6 && edge < 1.5 && (isJumping || boostTimer > 0) && flightTimer <= 0) {
        zipping = true;
        piece.used = true;
        toast('Hold on!');
      }
      if (zipping) {
        const lz = -zs;                                       // your place along the rope, in the piece's frame
        currentLane = 1;
        playerRoot.position.y = ropeY(lz) - 2.35;
        piece.handle.position.set(0, ropeY(lz), lz);
        if (lz < piece.B.z + 1.2) { zipping = false; velocityY = 0; }   // let go over the far side
      } else if (edge > 0 && edge - piece.gap < 0 && y < 0.15 && flightTimer <= 0 && playing) {
        caught = false;                                       // straight into the gutter
        endGame();
      }
    } else if (piece.kind === 'forest') {
      updateForest(delta, step, zs);
    } else if (piece.kind === 'balcony') {
      updateBalcony(delta, zs, x, y);
    } else {
      const atWall = piece.blocks.some((b) => zs + b.z0 > -0.3 && zs + b.z1 < 0.3);
      if (currentLane === piece.lane && atWall && y < ROOF_B - 0.3 && flightTimer <= 0 && playing) {
        currentLane = 1;                                      // missed a gap, or stepped into the wall: bounced onto the street
        toast('Off the roof!');
        stumble();
      }
      const last = piece.blocks[piece.blocks.length - 1];
      if (!piece.done && zs + last.z1 > 0) {
        piece.done = true;
        if (currentLane === piece.lane && y > ROOF_B - 0.5 && playing) { score += 250; heatTimer = 0; sfx.power(); toast('Shortcut! +250, you lost them'); }
      }
      hideSide(piece.side, zs + 4, zs - piece.len - 4);   // the houses on the street's side make way for the rooftop row
    }
    if (zs - piece.len > 14) {
      clearPiece();
      distToPiece = 260 + Math.random() * 200;
    }
  }

  /* ---------- Pure water: pick it up, throw it back at the boys ---------- */
  let pureWater = 0;
  const pureWaters = [];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.3), new THREE.MeshStandardMaterial({ color: 0xf4f9ff, roughness: 0.2, transparent: true, opacity: 0.92 })));
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.15, 0.08), vMat(0x1e88e5));
    g.add(band);
    g.scale.setScalar(1.6);
    g.visible = false;
    scene.add(g);
    pureWaters.push(g);
  }
  const thrown = pureWaters[0].clone();
  thrown.visible = false;
  thrown.scale.setScalar(1.2);
  scene.add(thrown);
  const thrownV = new THREE.Vector3();
  const splash = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshBasicMaterial({ color: 0xd8f1ff, transparent: true, opacity: 0.7 }));
  splash.visible = false;
  scene.add(splash);
  function showWater() {
    if (!hud.waterEl) return;
    hud.waterEl.style.display = pureWater > 0 ? 'block' : 'none';
    hud.waterEl.textContent = `💧 Pure water ×${pureWater}  (E / Enter / tap to throw)`;
  }
  function throwWater() {
    if (!playing || pureWater <= 0 || thrown.visible || release) return;
    pureWater--;
    showWater();
    startThrow('throw', () => {
      thrown.position.set(playerRoot.position.x, playerRoot.position.y + 1.6, 0.3);
      thrownV.set(0, 3.5, 11);
      thrown.visible = true;
    });
  }
  function updatePureWater(delta, step) {
    for (const p of pureWaters) {
      if (!p.visible) continue;
      p.position.z += step;
      p.rotation.y += 3 * delta;
      if (p.position.distanceTo(playerCenter) < 1.1) {
        p.visible = false;
        pureWater = Math.min(3, pureWater + 1);
        showWater();
        toast('Pure water! Throw it at them');
      } else if (p.position.z > 10) p.visible = false;
    }
    if (thrown.visible) {
      thrown.position.addScaledVector(thrownV, delta);
      thrownV.y -= 14 * delta;
      thrown.rotation.x += 12 * delta;
      const target = chasers.find((c) => c.g.visible && thrown.position.z >= c.z - 0.3);
      if (target || thrown.position.y < 0) {
        thrown.visible = false;
        splash.position.copy(thrown.position).setY(Math.max(0.4, thrown.position.y));
        splash.scale.setScalar(0.3);
        splash.visible = true;
        if (target) {                                         // soaked: they slip and fall back, and the heat is off
          heatTimer = 0;
          chasers.forEach((c) => (c.z = CHASE_FAR + 3));
          score += 50;
          toast('Splash! +50');
          sfx.splash();
        }
      }
    }
    if (splash.visible) {
      splash.scale.multiplyScalar(1 + 6 * delta);
      splash.material.opacity -= 1.6 * delta;
      if (splash.material.opacity <= 0) { splash.visible = false; splash.material.opacity = 0.7; }
    }
  }

  /* ---------- The dark forest: the boys stop at its edge, mmoatia come at you, and the Sasabonsam waits ----------
     Mmoatia and the Sasabonsam are from Akan folklore: the mmoatia small forest folk with backward feet,
     the Sasabonsam a long-legged thing that hangs from the trees and hooks people with its feet. */
  const FOREST_BOSS_AT = 200, BOSS_HP = 12, RELOAD = 0.55;
  let reloadT = 0;
  let inForest = false, forestHold = false, forestDark = 0, hurtTimer = 0, mmTimer = 0;
  const DAY = new THREE.Color(0xd6ecf9), NIGHT = new THREE.Color(0x0b1a12), WHITE = new THREE.Color(0xffffff), DOME_NIGHT = new THREE.Color(0x1d2b22);
  const AMB_DAY = new THREE.Color(0xfff6e5), AMB_NIGHT = new THREE.Color(0x7fa58a);
  // lighting: daylight, blended toward the district's look, then toward the forest's dark on top
  function pal(fog, near, far, amb, ambCol, sun, sunCol, dome, sunOp, cloud) {
    return { fog: new THREE.Color(fog), near, far, amb, ambCol: new THREE.Color(ambCol), sun, sunCol: new THREE.Color(sunCol), dome: new THREE.Color(dome), sunOp, cloud };
  }
  const PAL_DAY = pal(0xd6ecf9, 30, 90, 0.9, 0xfff6e5, 1.25, 0xfff1d6, 0xffffff, 1, 0.78);
  const PAL_FOREST = pal(0x0b1a12, 8, 48, 0.4, 0x7fa58a, 0.25, 0xfff1d6, 0x1d2b22, 0, 0.08);
  const _pal = pal(0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  function mixPal(out, a, b, k) {
    for (const c of ['fog', 'ambCol', 'sunCol', 'dome']) out[c].copy(a[c]).lerp(b[c], k);
    for (const n of ['near', 'far', 'amb', 'sun', 'sunOp', 'cloud']) out[n] = a[n] + (b[n] - a[n]) * k;
    return out;
  }
  function updateForestLight(delta) {
    const target = inForest ? 1 : 0;
    if (forestDark !== target) forestDark = THREE.MathUtils.clamp(forestDark + Math.sign(target - forestDark) * delta * 0.8, 0, 1);
    applyForestLight();
  }
  function applyForestLight() {
    const p = mixPal(_pal, PAL_DAY, district ? district.pal : PAL_DAY, districtK);
    mixPal(p, p, PAL_FOREST, forestDark);
    scene.fog.color.copy(p.fog);
    scene.background.copy(p.fog);
    scene.fog.near = p.near;
    scene.fog.far = p.far;
    ambient.intensity = p.amb;
    ambient.color.copy(p.ambCol);
    sunLight.intensity = p.sun;
    sunLight.color.copy(p.sunCol);
    if (skyDome) skyDome.material.color.copy(p.dome);
    if (skySun) skySun.material.opacity = p.sunOp;
    skyClouds.forEach((c) => (c.material.opacity = p.cloud));
    lampGlows.forEach((g) => (g.visible = district && district.kind === 'evening' && districtK > 0.05, g.material.opacity = districtK));
  }

  // trees: instanced, so a whole forest is three draw calls; they ride the treadmill and wrap like the road
  const TREE_N = 90;
  const trunkMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.34, 3.6, 7), vMat(0x2e1f14), TREE_N);
  const crownA = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), vMat(0x1c3a1f, { flatShading: true }), TREE_N);
  const crownB = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), vMat(0x26502a, { flatShading: true }), TREE_N);
  [trunkMesh, crownA, crownB].forEach((m) => { m.frustumCulled = false; m.visible = false; scene.add(m); });
  const trees = Array.from({ length: TREE_N }, () => ({ on: false, x: 0, z: 0, s: 1, r: 0 }));
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  let nextTreeZ = 0;
  function writeTrees() {
    trees.forEach((t, i) => {
      const k = t.on ? t.s : 0;
      _q.setFromAxisAngle(_up, t.r);
      trunkMesh.setMatrixAt(i, _m.compose(_p.set(t.x, 1.8 * k, t.z), _q, _s.set(k, k, k)));
      crownA.setMatrixAt(i, _m.compose(_p.set(t.x, 4.3 * k, t.z), _q, _s.set(2.3 * k, 1.9 * k, 2.3 * k)));
      crownB.setMatrixAt(i, _m.compose(_p.set(t.x + 0.7 * k, 5.6 * k, t.z - 0.4), _q, _s.set(1.6 * k, 1.4 * k, 1.6 * k)));
    });
    [trunkMesh, crownA, crownB].forEach((m) => (m.instanceMatrix.needsUpdate = true));
  }
  function plantTree(x, z) {
    const t = trees.find((k) => !k.on);
    if (!t) return;
    Object.assign(t, { on: true, x, z, s: 0.9 + Math.random() * 0.7, r: Math.random() * 6 });
  }

  // mmoatia: knee-high, big head, glowing eyes, feet on backwards
  const mmoatia = [];
  const mmSkin = vMat(0x5a3a22), mmEye = new THREE.MeshBasicMaterial({ color: 0xffe14d });
  for (let i = 0; i < 6; i++) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), mmSkin);
    body.scale.set(1, 1.3, 0.9); body.position.y = 0.55; g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 10, 8), mmSkin);
    head.position.y = 0.98; g.add(head);
    [-1, 1].forEach((sd) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), mmEye);
      eye.position.set(sd * 0.1, 1.02, 0.22); g.add(eye);
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.3, 5), mmSkin);
      ear.position.set(sd * 0.28, 1.12, 0); ear.rotation.z = -sd * 1.1; g.add(ear);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.5, 5), mmSkin);
      arm.position.set(sd * 0.28, 0.5, 0); arm.rotation.z = sd * 0.5; g.add(arm);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.35, 5), mmSkin);
      leg.position.set(sd * 0.11, 0.18, 0); g.add(leg);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.22), mmSkin);
      foot.position.set(sd * 0.11, 0.03, -0.08); g.add(foot);     // toes point back, away from where it runs
    });
    g.visible = false;
    scene.add(g);
    mmoatia.push({ g, on: false, lane: 1, t: 0 });
  }
  // stones from the catapult, and a puff when something is hit
  const stones = Array.from({ length: 5 }, () => {
    const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.13, 0), vMat(0x8d8d8d));
    m.visible = false;
    scene.add(m);
    return { m, v: new THREE.Vector3() };
  });
  const puff = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshBasicMaterial({ color: 0x6b4a7a, transparent: true, opacity: 0.7 }));
  puff.visible = false;
  scene.add(puff);
  function poof(at) {
    sfx.poof();
    puff.position.copy(at);
    puff.scale.setScalar(0.4);
    puff.material.opacity = 0.7;
    puff.visible = true;
  }

  // the Sasabonsam: hangs from the canopy ahead of you, its legs long enough to reach the road
  const boss = { g: new THREE.Group(), hp: 0, state: 'off', t: 0, legs: [], atk: null, flash: 0 };
  {
    const skin = vMat(0x3b4a3a, { roughness: 0.9 }), dark = vMat(0x1b1f1b), iron = vMat(0x9aa0a6, { metalness: 0.8, roughness: 0.3 });
    boss.skin = skin;
    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.7, 12, 10), skin);
    torso.scale.set(1, 1.5, 0.8); boss.g.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), skin);
    head.position.y = 1.35; boss.g.add(head);
    [-1, 1].forEach((sd) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1a }));
      eye.position.set(sd * 0.18, 1.45, 0.42); boss.g.add(eye);
      const wing = new THREE.Mesh(new THREE.ConeGeometry(1.3, 2.6, 3), dark);    // ragged bat wings
      wing.position.set(sd * 1.5, 0.6, -0.2); wing.rotation.set(0, 0, sd * 1.9); wing.scale.z = 0.15; boss.g.add(wing);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 6, 6), skin);   // arms up into the trees
      arm.position.set(sd * 0.75, 3.4, 0); arm.rotation.z = -sd * 0.18; boss.g.add(arm);
      const hip = new THREE.Group();
      hip.position.set(sd * 0.4, -0.9, 0);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 1, 6), skin);
      leg.position.y = -0.5; hip.add(leg);
      const hook = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.05, 6, 10, Math.PI * 1.3), iron);
      hook.position.y = -1; hook.rotation.y = Math.PI / 2; hip.add(hook);
      boss.g.add(hip);
      boss.legs.push({ hip, leg, hook });
    });
    for (let i = 0; i < 6; i++) {                                   // iron teeth
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.14, 4), iron);
      tooth.position.set(-0.15 + i * 0.06, 1.18, 0.43); tooth.rotation.x = Math.PI; boss.g.add(tooth);
    }
    boss.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.85, 24), new THREE.MeshBasicMaterial({ color: 0xff2a1a, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
    boss.ring.rotation.x = -Math.PI / 2;
    boss.ring.visible = false;
    scene.add(boss.ring);
    boss.g.visible = false;
    scene.add(boss.g);
  }
  const _a = new THREE.Vector3(), _b = new THREE.Vector3();
  function aimLeg(L, target, len) {                    // stretch a leg from its hip to a world point (or let it hang)
    L.hip.getWorldPosition(_a);
    const d = _b.copy(target).sub(_a), n = len || d.length();
    L.hip.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), d.normalize());
    L.leg.scale.y = n; L.leg.position.y = -n / 2; L.hook.position.y = -n;
  }

  function buildForest() {
    piece.len = 99999;                                  // set for real once the Sasabonsam is driven off
    const arch = new THREE.Mesh(new THREE.TorusGeometry(5.4, 0.4, 6, 18, Math.PI), vMat(0x2e1f14));
    arch.position.set(0, 0, 0.5);
    pieceGroup.add(arch);
    for (let i = 0; i < 7; i++) {                       // vines hanging off it
      const x = -4.2 + i * 1.4, len = 0.6 + Math.random() * 0.9;
      const v = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, len, 4), vMat(0x26502a));
      v.position.set(x, Math.sqrt(5.4 * 5.4 - x * x) - len / 2, 0.5);
      pieceGroup.add(v);
    }
    nextTreeZ = pieceGroup.position.z + 4;
    mmTimer = 1.5;
    boss.state = 'off';
  }
  function updateForest(delta, step, zs) {
    const exitZ = zs - piece.len;
    inForest = zs > 0 && exitZ < 0;
    catapult.visible = inForest;
    if (zs > 0 && !forestHold && exitZ < 0) {           // the camera faces ahead, so their shout goes on the HUD
      forestHold = true;
      heatTimer = 0;
      toast('Behind you: "Ei! He has entered the forest!" "We no dey go there oo!"');
      setTimeout(() => inForest && toast('You found a catapult! E / Enter / tap to shoot'), 2800);
    }
    if (forestHold && exitZ > 0) {                      // out the other side: the boys pick up the chase again, from far back
      forestHold = false;
      chasers.forEach((c) => (c.z = CHASE_FAR + 4));
      toast('You made it out of the forest!');
    }
    // the houses give way to trees
    for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) {
      const wz = a.parent.position.z + a.position.z;
      a.visible = !(wz < zs + 6 && wz > exitZ - 6);
    }
    trees.forEach((t) => { if (t.on && (t.z += step) > 16) t.on = false; });
    nextTreeZ += step;
    while (nextTreeZ > -95 && nextTreeZ > exitZ) {
      [-1, 1].forEach((sd) => { plantTree(sd * (6.6 + Math.random() * 2.5), nextTreeZ - Math.random() * 2); if (Math.random() < 0.8) plantTree(sd * (11 + Math.random() * 7), nextTreeZ - Math.random() * 3); });
      nextTreeZ -= 4 + Math.random() * 1.5;
    }
    trunkMesh.visible = crownA.visible = crownB.visible = true;
    writeTrees();
    if (hurtTimer > 0) hurtTimer -= delta;

    // mmoatia come at you through the first stretch
    if (zs > 15 && zs < FOREST_BOSS_AT - 10 && (mmTimer -= delta) <= 0) {
      const m = mmoatia.find((k) => !k.on);
      if (m) { m.on = true; m.lane = Math.floor(Math.random() * 3); m.t = 0; m.g.position.set(LANES[m.lane], 0, -55); m.g.visible = true; }
      mmTimer = 0.9 + Math.random() * 1.1 - Math.min(0.4, currentTierIndex * 0.1);
    }
    for (const m of mmoatia) {
      if (!m.on) continue;
      m.t += delta;
      m.g.position.z += step + 5 * delta;               // running at you
      m.g.position.y = Math.abs(Math.sin(m.t * 11)) * 0.22;
      m.g.rotation.z = Math.sin(m.t * 11) * 0.15;
      if (Math.abs(m.g.position.z) < 0.6 && Math.abs(playerRoot.position.x - m.g.position.x) < 0.8 && playerRoot.position.y < 0.9) { m.on = false; m.g.visible = false; poof(m.g.position); forestHurt(); }
      else if (m.g.position.z > 10) { m.on = false; m.g.visible = false; }
    }

    // the Sasabonsam
    if (boss.state === 'off' && zs > FOREST_BOSS_AT) {
      boss.state = 'descend'; boss.t = 0; boss.hp = BOSS_HP; boss.g.visible = true; boss.atk = null;
      toast('Sasabonsam! Shoot it, and keep out from under its feet!');
      sfx.growl();
    }
    if (boss.state !== 'off') updateBoss(delta);
  }
  function updateBoss(delta) {
    boss.t += delta;
    const sway = Math.sin(boss.t * 0.9) * 1.6;
    if (boss.state === 'descend') {
      boss.g.position.set(sway, 16 - 10 * Math.min(1, boss.t / 1.6), -15);
      if (boss.t > 1.6) { boss.state = 'fight'; boss.next = 1.2; }
    } else if (boss.state === 'fight') {
      boss.g.position.set(sway, 6 + Math.sin(boss.t * 2.3) * 0.25, -15);
      if (!boss.atk && (boss.next -= delta) <= 0) {
        boss.atk = { lane: currentLane, t: 0, leg: boss.legs[Math.random() < 0.5 ? 0 : 1], hit: false };
      }
    } else if (boss.state === 'flee') {
      boss.g.position.y += 9 * delta;
      boss.g.position.z -= 6 * delta;
      if (boss.g.position.y > 24) { boss.state = 'done'; boss.g.visible = false; }
    }
    boss.g.updateMatrixWorld(true);
    const a = boss.atk;
    boss.legs.forEach((L) => { if (!a || L !== a.leg) aimLeg(L, _p.set(L.hip.getWorldPosition(_p).x + Math.sin(boss.t * 2 + L.hip.position.x) * 0.3, 0.9, -14.5), 0); });
    if (a) {
      a.t += delta;
      const tx = LANES[a.lane], ground = new THREE.Vector3(tx, 0.25, -0.4);
      boss.ring.visible = a.t < 1.25;
      boss.ring.position.set(tx, 0.05, -0.4);
      boss.ring.material.opacity = 0.4 + 0.4 * Math.abs(Math.sin(a.t * 14));
      if (a.t < 0.9) aimLeg(a.leg, new THREE.Vector3(tx, 4.5, -7));                       // raised, about to strike
      else if (a.t < 1.25) aimLeg(a.leg, new THREE.Vector3(tx, 4.5, -7).lerp(ground, (a.t - 0.9) / 0.35));
      else if (a.t < 1.6) {
        aimLeg(a.leg, ground);                                                           // hooked into the road
        if (!a.hit && Math.abs(playerRoot.position.x - tx) < 1.0 && playerRoot.position.y < 1.6) { a.hit = true; forestHurt(); }
      } else { boss.atk = null; boss.next = 1.1 + Math.random() * 0.8 - Math.min(0.5, currentTierIndex * 0.12); }
    } else boss.ring.visible = false;
    if (boss.flash > 0) { boss.flash -= delta; boss.skin.emissive.setHex(boss.flash > 0 ? 0x661111 : 0x000000); }
  }
  function forestHurt() {
    if (boostTimer > 0 || flightTimer > 0 || graceTimer > 0 || !playing) return;
    if (hurtTimer > 0) { caught = false; endGame(); return; }   // twice in a row: the forest has you
    hurtTimer = 6;
    stumbleTimer = 0.8;
    runSpeed *= 0.7;
    toast('Ouch! Once more and you are done');
  }
  function shootStone() {
    if (!playing || reloadT > 0 || release) return;    // the band needs pulling back between shots
    reloadT = RELOAD;
    startThrow('shoot', () => {
      const st = stones.find((k) => !k.m.visible);
      if (!st || !playing) return;
      st.m.position.set(playerRoot.position.x, playerRoot.position.y + 1.4, -0.4);
      if (boss.state === 'fight') st.v.copy(boss.g.position).sub(st.m.position).normalize().multiplyScalar(40);   // the catapult goes for the big one
      else st.v.set(0, 0.6, -40);
      st.m.visible = true;
      sfx.snap();
    });
  }
  function updateStones(delta) {
    if (reloadT > 0) reloadT -= delta;
    for (const st of stones) {
      if (!st.m.visible) continue;
      st.m.position.addScaledVector(st.v, delta);
      st.m.rotation.x += 15 * delta;
      const p = st.m.position;
      const m = mmoatia.find((k) => k.on && Math.abs(k.g.position.x - p.x) < 0.7 && Math.abs(k.g.position.z - p.z) < 1.3);
      if (m) {
        m.on = false; m.g.visible = false; poof(m.g.position.clone().setY(0.8)); st.m.visible = false;
        score += 25;
        continue;
      }
      if (boss.state === 'fight' && p.distanceTo(boss.g.position) < 1.3) {
        st.m.visible = false; boss.flash = 0.15; score += 25;
        if (--boss.hp <= 0) {
          boss.state = 'flee'; boss.atk = null; boss.ring.visible = false;
          score += 500;
          toast('The Sasabonsam flees! +500');
          piece.len = pieceGroup.position.z + 45;          // the way out is just ahead
        } else toast(`Hit! ${boss.hp} more`);
        continue;
      }
      if (p.z < -70 || p.y > 30) st.m.visible = false;
    }
    if (puff.visible) {
      puff.scale.multiplyScalar(1 + 5 * delta);
      if ((puff.material.opacity -= 1.8 * delta) <= 0) puff.visible = false;
    }
  }
  function endForest() {
    catapult.visible = false; throwT = 0; release = null;
    inForest = false; forestHold = false; hurtTimer = 0;
    for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) a.visible = true;
    trees.forEach((t) => (t.on = false));
    trunkMesh.visible = crownA.visible = crownB.visible = false;
    mmoatia.forEach((m) => { m.on = false; m.g.visible = false; });
    stones.forEach((st) => (st.m.visible = false));
    boss.state = 'off'; boss.g.visible = false; boss.ring.visible = false; boss.atk = null;
  }

  /* ---------- Districts: every so often the street changes for a while ----------
     Market street (stalls under umbrellas, more hawkers), beach road (sand, sea and coconut palms on the left),
     harmattan haze, and evening (lamps lit). They never overlap a set piece or a junction. */
  const DISTRICTS = {
    market: { name: 'Market street: mind the hawkers', pal: PAL_DAY },
    beach: { name: 'Beach road', pal: pal(0xcde9f4, 40, 120, 1.0, 0xfffaf0, 1.4, 0xfff6e0, 0xffffff, 1, 0.6) },
    harmattan: { name: 'Harmattan haze', pal: pal(0xd9bb8e, 9, 58, 0.85, 0xffe0b0, 0.75, 0xffd9a0, 0xe6c99c, 0.35, 0.3) },
    evening: { name: 'Evening: the lamps come on', pal: pal(0x3b3553, 18, 80, 0.5, 0xffc590, 0.35, 0xff9a5a, 0x5d4f7e, 0.15, 0.22) }
  };
  const DISTRICT_LEN = 230;
  let district = null, districtK = 0, distToDistrict = 600, nextDistrict = null, lastDistrict = null;
  const districtGroup = new THREE.Group();            // local z 0 = where it starts; rides the treadmill
  scene.add(districtGroup);
  // market stalls: a table, a pole and a coloured umbrella, every 3.2 m on both kerbs
  const STALLS = 2 * Math.ceil(DISTRICT_LEN / 3.2);
  const stallTop = new THREE.InstancedMesh(new THREE.BoxGeometry(2.0, 0.12, 1.1), vMat(0x8b5a2b), STALLS);
  const stallLegs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.9, 0.8, 1.0), vMat(0x5c3a1e), STALLS);
  const stallGoods = new THREE.InstancedMesh(new THREE.BoxGeometry(1.7, 0.22, 0.8), vMat(0xffffff), STALLS);
  const stallPole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.03, 1.4, 5), vMat(0x9aa0a6), STALLS);
  const stallUmb = new THREE.InstancedMesh(new THREE.ConeGeometry(1.35, 0.55, 8), vMat(0xffffff), STALLS);
  // beach: sand and sea on the left, and coconut palms
  const sand = new THREE.Mesh(new THREE.PlaneGeometry(40, DISTRICT_LEN + 40), vMat(0xe8cf9a));
  sand.rotation.x = -Math.PI / 2; sand.position.set(-24.5, 0.02, -DISTRICT_LEN / 2);
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(200, DISTRICT_LEN + 120), new THREE.MeshStandardMaterial({ color: 0x2f8fb3, roughness: 0.2, metalness: 0.2 }));
  sea.rotation.x = -Math.PI / 2; sea.position.set(-124, 0.0, -DISTRICT_LEN / 2);
  const PALMS = Math.ceil(DISTRICT_LEN / 5);
  const palmTrunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.14, 0.22, 6, 6).translate(0, 3, 0), vMat(0x8a6a45), PALMS);
  const palmCrown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), vMat(0x2f7d32, { flatShading: true }), PALMS);
  const districtMeshes = { market: [stallTop, stallLegs, stallGoods, stallPole, stallUmb], beach: [sand, sea, palmTrunk, palmCrown] };
  Object.values(districtMeshes).flat().forEach((m) => { m.visible = false; m.frustumCulled = false; districtGroup.add(m); });
  {
    const UMB = [0xe63946, 0xf4a261, 0x2a9d8f, 0xf2c230, 0x1d70b8, 0x7b2cbf], GOODS_C = [0xf28c28, 0x8bc34a, 0xd9b25f, 0xc0392b, 0xf5f5f5];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
    for (let i = 0; i < STALLS; i++) {
      const sd = i % 2 ? 1 : -1, z = -Math.floor(i / 2) * 3.2 - 1.6 * (sd > 0), x = sd * 5.4;
      stallTop.setMatrixAt(i, m.makeTranslation(x, 0.86, z));
      stallLegs.setMatrixAt(i, m.makeTranslation(x, 0.4, z));
      stallGoods.setMatrixAt(i, m.makeTranslation(x, 1.03, z)); stallGoods.setColorAt(i, c.setHex(GOODS_C[i % GOODS_C.length]));
      stallPole.setMatrixAt(i, m.makeTranslation(x + sd * 0.7, 1.6, z));
      stallUmb.setMatrixAt(i, m.makeTranslation(x + sd * 0.3, 2.45, z)); stallUmb.setColorAt(i, c.setHex(UMB[(i * 7) % UMB.length]));
    }
    for (let i = 0; i < PALMS; i++) {
      const x = -6.5 - (i % 3) * 3.5 - Math.random(), z = -i * 5 - Math.random() * 2, lean = 0.12 + Math.random() * 0.15;
      q.setFromEuler(new THREE.Euler(0, 0, lean));
      palmTrunk.setMatrixAt(i, m.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(1, 1, 1)));
      palmCrown.setMatrixAt(i, m.compose(new THREE.Vector3(x - Math.sin(lean) * 6, 6.1, z), new THREE.Quaternion(), new THREE.Vector3(1.9, 0.45, 1.9)));
    }
  }
  // lamp glows on the light poles, for the evening
  const lampGlows = [];
  const glowTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 2, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,240,200,1)'); gr.addColorStop(0.3, 'rgba(255,200,120,0.6)'); gr.addColorStop(1, 'rgba(255,180,90,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  for (const a of poleLineSlots) {
    if (a.userData.poleKind !== 1) continue;
    const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffd08a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    g.scale.set(2.2, 2.2, 1); g.position.set(0, 5.3, 0); g.visible = false;
    a.add(g); lampGlows.push(g);
  }

  function startDistrict(kind) {
    kind = kind || pickRandom(Object.keys(DISTRICTS).filter((k) => k !== lastDistrict));
    lastDistrict = kind;
    district = { kind, ...DISTRICTS[kind], toasted: false };
    districtGroup.position.set(0, 0, -90);
    (districtMeshes[kind] || []).forEach((m) => { m.visible = true; if (m.isInstancedMesh) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; } });
  }
  function endDistrict() {
    if (!district) return;
    Object.values(districtMeshes).flat().forEach((m) => (m.visible = false));
    for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) a.visible = true;
    district = null; districtK = 0;
    applyForestLight();
    distToDistrict = 700 + Math.random() * 300;
    distToJunction = Math.max(distToJunction, 40);
    distToPiece = Math.max(distToPiece, 80);
  }
  function updateDistrict(step) {
    if (!district) {
      if ((distToDistrict -= step) <= 0 && !piece && !junction && !turn) { startDistrict(nextDistrict); nextDistrict = null; }
      return;
    }
    const zs = (districtGroup.position.z += step);
    districtK = THREE.MathUtils.clamp(Math.min(zs / 40, (DISTRICT_LEN - zs) / 40), 0, 1);
    if (!district.toasted && zs > 0) { district.toasted = true; toast(district.name); }
    // the market's stalls take the place of the street's side props; the beach has no houses on its left
    if (district.kind === 'market' || district.kind === 'beach') {
      for (const list of [buildingSlots, poleLineSlots, sidePropSlots]) for (const a of list) {
        const wz = a.parent.position.z + a.position.z, inside = wz < zs + 4 && wz > zs - DISTRICT_LEN - 4;
        a.visible = !(inside && (district.kind === 'market' ? list === sidePropSlots : a.userData.side < 0));
      }
    }
    if (zs > DISTRICT_LEN + 10) endDistrict();
  }

  /* ---------- Per-frame update ---------- */
  function updateGame(delta) {
    // --- speed tier by distance run ---
    let nextTierIndex = 0;
    for (let t = 0; t < SPEED_TIERS.length; t++) {
      if (distance >= SPEED_TIERS[t].minDist) nextTierIndex = t;
    }
    if (nextTierIndex > currentTierIndex) {
      currentTierIndex = nextTierIndex;
      tierToastTimer = 1.8;
    }
    if (tierToastTimer > 0) tierToastTimer = Math.max(0, tierToastTimer - delta);
    updateSpeedTierUI(SPEED_TIERS[currentTierIndex], tierToastTimer > 0);

    // --- power-up timers ---
    const wasFlying = flightTimer > 0;
    const wasInvulnerable = boostTimer > 0 || flightTimer > 0;
    if (magnetTimer > 0) magnetTimer = Math.max(0, magnetTimer - delta);
    if (boostTimer > 0) boostTimer = Math.max(0, boostTimer - delta);
    if (flightTimer > 0) flightTimer = Math.max(0, flightTimer - delta);
    if (graceTimer > 0) graceTimer = Math.max(0, graceTimer - delta);
    if (wasInvulnerable && boostTimer <= 0 && flightTimer <= 0) graceTimer = 1.4;
    updatePowerUpUI();
    if (playing) { beat(runSpeed); windLevel(gliderK); }

    if (wasFlying && flightTimer <= 0) {
      coins.forEach((c) => {
        if (c.userData.isAirCoin) {
          c.visible = false;
          c.userData.isAirCoin = false;
        }
      });
    }
    if (flightTimer > 0) {
      airCoinSpawnTimer -= delta;
      if (airCoinSpawnTimer <= 0) {
        spawnAirCoinRow();
        airCoinSpawnTimer = 0.65;
      }
    }

    // --- speed (eases smoothly towards the tier speed) ---
    const rampSpeed = Math.min(MAX_SPEED, BASE_SPEED + distance * SPEED_RAMP);
    const targetSpeed = rampSpeed + (boostTimer > 0 ? BOOST_EXTRA_SPEED : 0) + (inFlood ? 7 : 0);   // surfing down the slide is fast
    runSpeed += (targetSpeed - runSpeed) * Math.min(1, SPEED_EASE * delta);

    const step = runSpeed * delta;
    runTime += delta;
    if (stumbleTimer > 0) stumbleTimer = Math.max(0, stumbleTimer - delta);
    if (heatTimer > 0) heatTimer = Math.max(0, heatTimer - delta);
    distance += step;
    score += step; // 1 point per unit of road
    hud.scoreEl.textContent = Math.floor(score);

    // power-up cooldown only runs while nothing is active or waiting on the road
    const pickupOnRoad = powerUps.some((p) => p.visible);
    if (!race && !pickupOnRoad && magnetTimer <= 0 && boostTimer <= 0 && flightTimer <= 0) {
      powerUpCooldown -= step;
    }

    // --- wave spawner: spacing grows with speed so it stays fair ---
    distToJunction -= step;
    if (distToJunction <= 0 && !junction && !piece && !district) spawnJunction();
    distToPiece -= step;
    if (distToPiece <= 0 && !piece && !junction && !turn && !district) { startPiece(nextKind); nextKind = null; }
    updateDistrict(step);
    distToNextWave -= step;
    if (distToNextWave <= 0 && !(piece && piece.lane === undefined && pieceGroup.position.z - piece.len < -50)) {   // no waves inside a set piece, but the street beside the rooftops or balcony keeps its
      waveD = distance + distToNextWave;                    // the distance this wave was due at
      spawnWave(race ? -75 - distToNextWave - step : -75);   // in a race, placed as if it came exactly on time (it moves on by step below)
      distToNextWave = (race ? distToNextWave : 0) + 21 + courseSpeed() * 0.55;
    }

    // --- speed lines + FOV ---
    const activeLines =
      boostTimer > 0
        ? speedLines.length
        : Math.round(THREE.MathUtils.clamp((runSpeed - 17) / 20, 0, 1) * speedLines.length);
    for (let i = 0; i < speedLines.length; i++) {
      const line = speedLines[i];
      line.visible = i < activeLines;
      if (line.visible) {
        line.position.z += runSpeed * 1.8 * delta;
        if (line.position.z > 9) line.position.z = -55 - Math.random() * 20;
      }
    }
    const targetFov = BASE_FOV + THREE.MathUtils.clamp((runSpeed - BASE_SPEED) * 0.33, 0, 14);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * 4 * delta;
      camera.updateProjectionMatrix();
    }

    // --- lane change / lean ---
    const targetX = onBalcony && piece && piece.kind === 'balcony' ? piece.bx : LANES[currentLane];
    const prevX = playerRoot.position.x;
    if (!turn) playerRoot.position.x += (targetX - playerRoot.position.x) * 16 * delta;
    if (bumpT > 0) { bumpT -= delta; playerRoot.position.x = targetX + bumpDir * 0.35 * Math.sin(Math.PI * Math.max(0, bumpT) / 0.15); }
    const vx = (playerRoot.position.x - prevX) / Math.max(delta, 0.001);
    playerVisual.rotation.z = THREE.MathUtils.clamp(-vx * 0.035, -0.25, 0.25) + slideBank;

    // --- vertical movement + animation mode ---
    let mode = 'run';
    if (flightTimer > 0) {
      isJumping = false;
      isSliding = false;
      slideTimer = 0;
      velocityY = 0;
      playerVisual.scale.y = 1;
      playerRoot.position.y += (FLIGHT_HEIGHT - playerRoot.position.y) * 8 * delta;
      mode = actions.glide ? 'glide' : 'fly';
    } else if (zipping) {
      isJumping = false;                                 // hanging from the handle: the Fly clip's fists overhead, body upright
      isSliding = false;
      velocityY = 0;
      mode = 'fly';
    } else {
      if (isSliding) {
        slideTimer -= delta;
        mode = 'slide';
        if (slideTimer <= 0) isSliding = false;
      }

      // up ramps, along roofs, off the end: gravity down to whatever is underfoot
      const floor = floorUnder(playerRoot.position.x);
      if (isJumping || playerRoot.position.y > floor + 0.02) {
        playerRoot.position.y += velocityY * delta;
        velocityY += GRAVITY * delta;
        if (isJumping) mode = 'jump';
        if (playerRoot.position.y <= floor && velocityY <= 0) {
          playerRoot.position.y = floor;
          isJumping = false;
          velocityY = 0;
        }
      } else {
        playerRoot.position.y = floor;
        velocityY = 0;
      }

      const squash = mode === 'slide' && useSquashForSlide ? SLIDE_HEIGHT / STAND_HEIGHT : 1;
      playerVisual.scale.y += (squash - playerVisual.scale.y) * Math.min(1, 20 * delta);
    }

    if (stumbleTimer > 0 && mode === 'run' && actions.stumble) mode = 'stumble';
    updateThrow(delta);
    if (throwT > 0 && mode === 'run') mode = throwKind;
    trail.push({ t: runTime, x: playerRoot.position.x, y: playerRoot.position.y, mode, zip: zipping });
    while (trail.length && trail[0].t < runTime - 3) trail.shift();
    if (clipDriven) {
      playAction(turn && mode === 'run' ? (turn.sgn > 0 ? 'dodgeL' : 'dodgeR') : mode === 'fly' ? (actions.fly ? 'fly' : 'jump') : mode);
      if (actions.run) actions.run.timeScale = THREE.MathUtils.clamp(runSpeed / 12, 0.8, 3.0);
      // flying with the Fly clip: tip the whole body forward so the overhead fists lead, superhero style
      updateGlider(delta, mode === 'glide');
      const targetLean = zipping ? 0 : mode === 'fly' ? (actions.fly ? -1.25 : -0.3) : mode === 'slide' && useSquashForSlide ? 0.35 : 0;
      leanX += (targetLean - leanX) * Math.min(1, 12 * delta);
      mixer.update(delta);
      if (inFlood && mode === 'slide' && actions.slide && actions.slide.time > 0.62) actions.slide.time = 0.62;   // hold the surf
      if (runnerFace) runnerFace.update();
    } else {
      updateProceduralPose(delta, mode === 'slide' && !useSquashForSlide ? 'slide' : mode);
    }
    updateChasers(delta, false);
    updateRival(delta);
    updateHawkers(delta, step);
    if (hud.heatEl) hud.heatEl.style.display = heatTimer > 0 ? 'block' : 'none';
    playerVisual.rotation.x = leanX;
    if (turn) { updateTurn(delta, step); return; }
    updatePiece(delta, step);
    if (!playing) return;
    updatePureWater(delta, step);
    updateStones(delta);

    // --- camera follows height a little (all the way on the hill: the slope behind you is higher than you) ---
    const flightLift = playerRoot.position.y * (piece && piece.kind === 'flood' && pieceGroup.position.z > 0 ? 1 : 0.65);
    camera.position.y += (BASE_CAM_Y + flightLift - camera.position.y) * 6 * delta;
    camLookTarget.y += (BASE_LOOK_Y + flightLift * 0.85 - camLookTarget.y) * 6 * delta;
    const camSide = onBalcony && piece && piece.kind === 'balcony' ? piece.bx : 0;   // up on the balcony the camera leans out over the street toward you
    camera.position.x += (camSide * 0.55 - camera.position.x) * 3 * delta;
    camLookTarget.x += (camSide * 0.7 - camLookTarget.x) * 3 * delta;
    camera.lookAt(camLookTarget);
    camRoll += (slideBank * 0.35 - camRoll) * 4 * delta;              // the camera tips a little with you on the waterslide
    camera.rotateZ(camRoll);

    // --- road chunks loop ---
    for (const chunk of roadPool) {
      chunk.position.z += step;
      if (chunk.position.z - CHUNK_LENGTH / 2 > 12) {
        chunk.position.z -= CHUNK_COUNT * CHUNK_LENGTH;
        applyRoadStyleToChunk(chunk, nextChunkSequenceIndex++);
        if (junction && chunk.position.z < junction.J.position.z) armSlot(chunk);
      }
    }
    if (junction) { updateJunction(delta); if (!playing) return; }

    // --- player hit box ---
    const currentHeight = STAND_HEIGHT * (mode === 'slide' ? SLIDE_HEIGHT / STAND_HEIGHT : 1);
    playerCenter.set(playerRoot.position.x, playerRoot.position.y + currentHeight / 2, playerRoot.position.z);
    playerSize.set(0.6, currentHeight * 0.9, 0.6);
    playerBox.setFromCenterAndSize(playerCenter, playerSize);

    const isInvulnerable = boostTimer > 0 || flightTimer > 0 || graceTimer > 0;

    // --- obstacles ---
    for (const obs of obstacles) {
      if (!obs.visible) continue;
      obs.position.z += step + (obs.userData.speed || 0) * delta;

      if (!isInvulnerable) {
        // localBox.min.y is already raised for slide-under obstacles, so only the
        // overhead part is solid and a sliding runner passes underneath.
        const lb = obs.userData.localBox;
        itemBox.min.set(obs.position.x + lb.min.x + 0.1, obs.position.y + lb.min.y + 0.1, obs.position.z + lb.min.z + 0.1);
        itemBox.max.set(obs.position.x + lb.max.x - 0.1, obs.position.y + lb.max.y - 0.1, obs.position.z + lb.max.z - 0.1);
        itemBox.min.z -= step + (obs.userData.speed || 0) * delta;   // the stretch it covered this frame: at top speed a thin one could skip right past you

        // on top of a trotro (or on its way up the ramp, which leads onto the roof) its body can't hit you
        const clearedByJump = obs.userData.vehicle === 'trotro'
          ? (playerRoot.position.y > ROOF_Y - 0.25 && (!isJumping || jumpFromY > 1)) || (obs.userData.ramp.visible && playerRoot.position.y > 0.5)
          : obs.userData.isJumpable && playerRoot.position.y > itemBox.max.y - 0.15;
        // missed a smaller gap in a row of trotros: you slam into the next one and scramble up onto its roof (a big gap is a crash)
        if (!clearedByJump && obs.userData.gapBefore > 0 && !obs.userData.bigGap && !stumbledOn.has(obs) && playerBox.intersectsBox(itemBox)) {
          stumbledOn.add(obs);
          stumble();
          if (!playing) return;                          // a second stumble: they have you
          playerRoot.position.y = ROOF_Y; velocityY = 0; isJumping = false;
          toast('Ouch! Mind the gap');
          continue;
        }
        if (!clearedByJump && !stumbledOn.has(obs) && playerBox.intersectsBox(itemBox)) {
          // right move at the wrong moment (jump or slide pressed, but too early or late): stumble through it.
          // no move at all, or something you can't jump or slide (a car, a truck): that's the run over.
          const u = obs.userData, tried = runTime - lastMoveAt < 2.5 || isJumping || isSliding;
          if (tried && (u.isJumpable || u.isSlideUnder) && heatTimer <= 0 && stumbleTimer <= 0) {
            stumbledOn.add(obs);
            stumble();
          } else {
            if (tried && (u.isJumpable || u.isSlideUnder)) caught = true;   // a second stumble: they have you
            endGame();
            return;
          }
        }
      }
      if (obs.position.z > 14) { obs.visible = false; stumbledOn.delete(obs); }
    }

    // --- power-up pickups ---
    for (const pickup of powerUps) {
      if (!pickup.visible) continue;
      pickup.position.z += step;
      pickup.rotation.y += 3.2 * delta;
      pickup.position.y = (pickup.userData.pieceOwned ? BAL_H : 0) + 1.25 + Math.sin(clock.elapsedTime * 5 + pickup.position.z) * 0.14;   // the balcony's one floats over the deck

      itemBox.min.set(pickup.position.x - 0.55, pickup.position.y - 0.55, pickup.position.z - 0.55);
      itemBox.max.set(pickup.position.x + 0.55, pickup.position.y + 0.55, pickup.position.z + 0.55);
      itemBox.expandByScalar(0.25);

      if (playerBox.intersectsBox(itemBox)) {
        pickup.visible = false;
        const type = pickup.userData.type;
        sfx.power();
        if (type === 'magnet') magnetTimer = POWERUP_DURATION;
        else if (type === 'boost') boostTimer = POWERUP_DURATION;
        else if (type === 'flight') {
          flightTimer = POWERUP_DURATION;
          isJumping = false;
          isSliding = false;
          slideTimer = 0;
          airCoinSpawnTimer = 0;
        }
        updatePowerUpUI();
      } else if (pickup.position.z > 10) {
        pickup.visible = false;
      }
    }

    // --- coins ---
    for (const coin of coins) {
      if (!coin.visible) continue;
      coin.position.z += step;
      coin.rotation.y += 4 * delta;

      if (magnetTimer > 0 && coin.position.distanceTo(playerCenter) < 15) {
        coin.position.lerp(playerCenter, Math.min(1, 13 * delta));
      }

      itemBox.min.set(coin.position.x - 0.42, coin.position.y - 0.42, coin.position.z - 0.42);
      itemBox.max.set(coin.position.x + 0.42, coin.position.y + 0.42, coin.position.z + 0.42);
      if (magnetTimer > 0) itemBox.expandByScalar(0.35);

      if (playerBox.intersectsBox(itemBox)) {
        coin.visible = false;
        coin.userData.isAirCoin = false;
        coinCount += 1;
        score += 10;
        sfx.coin();
        updateCoinUI();
      } else if (coin.position.z > 10) {
        coin.visible = false;
        coin.userData.isAirCoin = false;
      }
    }
  }

  // runner stands still on the start screen
  function menuUpdate(delta) {
    if (clipDriven) {
      if (actions.idle) mixer.update(delta);
    } else {
      updateProceduralPose(delta, 'idle');
      playerVisual.rotation.x = leanX;
    }
  }

  function skyUpdate(delta) {
    // clouds drift slowly, even on the start / pause screens
    for (const cloud of skyClouds) {
      cloud.position.x += cloud.userData.drift * delta;
      if (cloud.position.x > 135) cloud.position.x = -135;
    }
  }

  const api = {
    idx,
    pose: () => ({ dist: distance, x: playerRoot.position.x, y: playerRoot.position.y, lane: currentLane, jumping: isJumping, sliding: isSliding }),
    setRival: (r) => (rival = r),
    shove,
    block,
    toast: (t) => toast(t),
    scene,
    camera,
    hud,
    rect: { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight },
    keymap: KEYS_BOTH,
    onOver: null,
    act,
    reset,
    start,
    update: updateGame,
    menuUpdate,
    fxUpdate: updateCrashFx,
    skyUpdate,
    isPlaying: () => playing,
    isOver: () => over,
    getResult: () => result,
    applyLook,
    debug: () => ({ obstacles, powerUps, hawkers, junction, turn, roadPool, piece, pieceZ: pieceGroup.position.z, zipping, inFlood, pureWater, pureWaters, boss, mmoatia, inForest, throwT, catapult, glider, gliderK: () => gliderK, flyFor: (t) => (flightTimer = t), forestHold, hurt: hurtTimer, trees, setPieceZ: (z) => (pieceGroup.position.z = z), district: () => district, districtK: () => districtK, setDistrictIn: (d, k) => { distToDistrict = d; nextDistrict = k; }, setPieceIn: (d, k) => { distToPiece = d; nextKind = k; }, giveWater: (n) => { pureWater = n; showWater(); }, setDistance: (v) => (distance = v), turnT: () => turn && turn.dur, onBalcony: () => onBalcony, setJunctionIn: (d, type, special) => { distToJunction = d; nextJType = type || null; if (special !== undefined) nextSpecial = special; }, SP, lane: currentLane, heat: heatTimer, stumble: stumbleTimer, caught, chasers: chasers.map((c) => [+(c.z ?? 0).toFixed(2), c.g.visible, c.cur && c.cur.getClip().name]), clip: activeAction && activeAction.getClip().name, LANES, y: playerRoot.position.y, floor: floorUnder(playerRoot.position.x), score }),
    showBanner(html) {
      hud.bannerEl.innerHTML = html;
      hud.bannerEl.style.display = 'flex';
    },
    hideBanner() {
      hud.bannerEl.style.display = 'none';
    }
  };

  // First scene (obstacles ahead) behind the start screen
  reset();
  return api;
}

/* =====================================================================
   4. Overlays: start (1 / 2 players), pause, game over
   ===================================================================== */
function makeOverlay(html) {
  const d = document.createElement('div');
  d.style.cssText =
    'position:fixed;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(10,16,24,.58);color:#fff;font-family:system-ui,sans-serif;text-align:center;z-index:50;user-select:none;padding:20px;';
  d.innerHTML = html;
  document.body.appendChild(d);
  return d;
}

const BTN_STYLE =
  'font-size:22px;font-weight:800;letter-spacing:1px;color:#1b1b1b;background:#ffd166;border:none;border-radius:14px;padding:14px 38px;cursor:pointer;box-shadow:0 6px 0 #c9971f,0 10px 18px rgba(0,0,0,.35);';
const BTN_P2_STYLE =
  'font-size:20px;font-weight:800;letter-spacing:1px;color:#fff;background:#3a86ff;border:none;border-radius:14px;padding:12px 32px;cursor:pointer;box-shadow:0 6px 0 #1f56b8,0 10px 18px rgba(0,0,0,.35);';
const BTN2_STYLE =
  'font-size:16px;font-weight:700;color:#fff;background:rgba(255,255,255,.16);border:2px solid rgba(255,255,255,.5);border-radius:12px;padding:10px 26px;cursor:pointer;';
const TITLE_STYLE = 'font-size:clamp(34px,8vw,64px);font-weight:900;letter-spacing:2px;text-shadow:0 4px 0 rgba(0,0,0,.35);';
const HINT_STYLE = 'font-size:14px;opacity:.9;line-height:1.7;max-width:460px;';

const startOverlay = document.getElementById('start-overlay');   // written in index.html, so it shows before this script has loaded

const pauseOverlay = makeOverlay(`
  <div style="${TITLE_STYLE}">PAUSED</div>
  <button id="btn-resume" style="${BTN_STYLE}">▶ RESUME</button>
  <button id="btn-pause-restart" style="${BTN2_STYLE}">↻ Restart</button>
  <button id="btn-pause-settings" style="${BTN2_STYLE}">⚙ Settings</button>
  <button id="btn-pause-menu" style="${BTN2_STYLE}">⌂ Menu</button>
`);

const overOverlay = makeOverlay(`
  <div id="over-title" style="${TITLE_STYLE}">YOU CRASHED!</div>
  <div id="over-stats" style="font-size:22px;font-weight:700;line-height:1.6;"></div>
  <button id="btn-restart" style="${BTN_STYLE}">↻ RESTART</button>
  <button id="btn-over-menu" style="${BTN2_STYLE}">⌂ Menu</button>
  <div style="${HINT_STYLE}">or press R / Enter &nbsp;•&nbsp; M for menu</div>
`);

const pauseBtn = document.createElement('button');
pauseBtn.textContent = '⏸';
pauseBtn.setAttribute('aria-label', 'Pause');
pauseBtn.style.cssText =
  'position:fixed;top:12px;right:14px;z-index:20;display:none;width:46px;height:46px;font-size:22px;color:#fff;background:rgba(20,28,38,.75);border:2px solid rgba(255,255,255,.5);border-radius:12px;cursor:pointer;';
document.body.appendChild(pauseBtn);
// sound on/off (also the N key); remembered between visits
const muteBtn = document.createElement('button');
const showMute = () => { muteBtn.textContent = isMuted() ? '🔇' : '🔊'; muteBtn.setAttribute('aria-label', isMuted() ? 'Sound off' : 'Sound on'); };
muteBtn.style.cssText = pauseBtn.style.cssText.replace('right:14px', 'right:68px').replace('display:none', 'display:block');
showMute();
muteBtn.addEventListener('click', (e) => { e.stopPropagation(); unlock(); toggleMute(); showMute(); });
muteBtn.addEventListener('touchend', (e) => e.stopPropagation());
document.body.appendChild(muteBtn);

// line between the two halves in 2-player mode
const divider = document.createElement('div');
divider.style.cssText =
  'position:fixed;left:0;width:100%;height:4px;z-index:15;display:none;background:#fff;box-shadow:0 0 8px rgba(0,0,0,.45);pointer-events:none;';
document.body.appendChild(divider);

/* =====================================================================
   5. App flow: menu / playing / paused / over, layout, input
   ===================================================================== */
let appState = 'menu'; // 'menu' | 'playing' | 'paused' | 'over'
let mode = 1; // 1 or 2 players
let assetsReady = false;
let canRestartAt = 0;
let lastRunWasBest = false;

const games = [createGame(0)];
window.__games = games;   // debug handle for testing in the console
games[0].onOver = onGameOver;

function activeGames() {
  return games.slice(0, mode);
}

function setRect(g, x, y, w, h, cssTop) {
  g.rect = { x, y, w, h };
  g.camera.aspect = w / h;
  g.camera.updateProjectionMatrix();
  g.hud.layout(cssTop, h, mode === 2);
}

// Splits the window: 1 player = full screen, 2 players = P1 on top, P2 below
function layout() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  setRenderPixelRatio();
  renderer.setSize(W, H);

  if (mode === 2) {
    const topH = Math.ceil(H / 2);
    const botH = H - topH;
    // WebGL viewports measure y from the BOTTOM of the screen
    setRect(games[0], 0, botH, W, topH, 0);
    setRect(games[1], 0, 0, W, botH, topH);
    divider.style.display = 'block';
    divider.style.top = `${topH - 2}px`;
  } else {
    setRect(games[0], 0, 0, W, H, 0);
    divider.style.display = 'none';
  }
  games.forEach((g, i) => g.hud.setVisible(i < mode));
}

function startGame(players = mode) {
  if (!assetsReady) return;
  unlock();
  mode = players;
  if (mode === 2 && !games[1]) {
    games[1] = createGame(1);
    games[1].onOver = onGameOver;
  }
  games[0].keymap = mode === 2 ? KEYS_WASD : KEYS_BOTH;
  if (games[1]) games[1].keymap = KEYS_ARROWS;

  layout();
  activeGames().forEach((g) => g.start(mode === 2));
  games[0].setRival(mode === 2 ? games[1] : null);
  if (games[1]) games[1].setRival(mode === 2 ? games[0] : null);
  raceWinner = null;

  appState = 'playing';
  document.body.classList.remove('menu');   // the score box shows during a run, not behind the start menu
  startOverlay.style.display = 'none';
  pauseOverlay.style.display = 'none';
  overOverlay.style.display = 'none';
  pauseBtn.style.display = 'block';
  clock.getDelta();
}

function goToMenu() {
  mode = 1;
  appState = 'menu';
  document.body.classList.add('menu');
  games[0].keymap = KEYS_BOTH;
  layout();
  games.forEach((g) => g.reset());
  startOverlay.style.display = 'flex';
  pauseOverlay.style.display = 'none';
  overOverlay.style.display = 'none';
  pauseBtn.style.display = 'none';
}

function pauseGame() {
  if (appState !== 'playing') return;
  appState = 'paused';
  windLevel(0);
  pauseOverlay.style.display = 'flex';
  pauseBtn.style.display = 'none';
}

function resumeGame() {
  if (appState !== 'paused') return;
  appState = 'playing';
  pauseOverlay.style.display = 'none';
  pauseBtn.style.display = 'block';
  clock.getDelta(); // throw away the time spent paused
}

function showOverOverlay() {
  const title = document.getElementById('over-title');
  const stats = document.getElementById('over-stats');
  if (mode === 1) {
    const r = games[0].getResult();
    title.textContent = r.caught ? 'THEY CAUGHT YOU!' : 'YOU CRASHED!';
    stats.innerHTML =
      `Score: ${r.score}<br>🪙 ${r.coins}<br>` +
      (lastRunWasBest ? '<span style="color:#ffd166">🏆 New best!</span>' : `Best: ${bestScore}`);
  } else {
    const a = games[0].getResult();
    const b = games[1].getResult();
    title.textContent = 'RACE OVER';
    const winner = raceWinner ? `🏆 Player ${raceWinner.idx + 1} wins!` : '🤝 It\'s a draw!';   // both crashed at once
    stats.innerHTML =
      `Player 1: ${a.score} &nbsp;🪙 ${a.coins}<br>` +
      `Player 2: ${b.score} &nbsp;🪙 ${b.coins}<br>` +
      `<span style="color:#ffd166">${winner}</span>`;
  }
  overOverlay.style.display = 'flex';
}

let raceWinner = null;   // in a race: the last one still running
// in a race, running into the back of your rival blocks you
function bumpRacers() {
  const [a, b] = games;
  if (!a.isPlaying() || !b.isPlaying()) return;
  const p = a.pose(), q = b.pose();
  if (Math.abs(p.dist - q.dist) < 0.8 && Math.abs(p.x - q.x) < 0.8 && Math.abs(p.y - q.y) < 1) (p.dist < q.dist ? a : b).block();
}
function onGameOver(g) {
  const r = g.getResult();
  addCedis(r.coins);                                   // the cedis you picked up go in your wallet for the shop
  showCedis();

  if (mode === 1) {
    lastRunWasBest = r.score > bestScore;
    if (lastRunWasBest) {
      bestScore = r.score;
      try {
        localStorage.setItem('zongo_best', String(bestScore));
      } catch (e) {
        /* ignore */
      }
    }
  } else {
    // this player is out; the other has won, and keeps running until they crash too
    const other = games[1 - g.idx];
    if (other.isPlaying() && !raceWinner) { raceWinner = other; other.toast(`🏆 Player ${other.idx + 1} wins! Keep running`); }
    g.showBanner(
      `💥 PLAYER ${g.idx + 1} CRASHED<span style="font-size:20px;font-weight:700">Score ${r.score} · 🪙 ${r.coins}</span>`
    );
  }

  if (activeGames().every((x) => x.isOver())) {
    appState = 'over';
    canRestartAt = performance.now() + 1300; // lets the crash play out, stops accidental instant restart
    pauseBtn.style.display = 'none';
    // show the game over screen after the crash effect has had a moment to play
    setTimeout(() => {
      if (appState === 'over') {
        games.forEach((x) => x.hideBanner());
        showOverOverlay();
      }
    }, 900);
  }
}

/* ---------- Buttons ---------- */
document.getElementById('btn-start').addEventListener('click', (e) => {
  e.stopPropagation();
  if (appState === 'menu') startGame(1);
});
startOverlay.addEventListener('click', (e) => {
  if (!assetsReady || appState !== 'menu' || e.target.closest('button')) return;
  startGame(1);
});
const showCedis = () => (document.getElementById('shop-cedis').textContent = getCedis());
showCedis();
document.getElementById('btn-shop').addEventListener('click', (e) => {
  e.stopPropagation();
  openShop(() => { games.forEach((g) => g.applyLook()); showCedis(); });
});
document.getElementById('btn-pause-settings').addEventListener('click', (e) => { e.stopPropagation(); openSettings(); });
document.getElementById('btn-2p').addEventListener('click', (e) => {
  e.stopPropagation();
  if (appState === 'menu') startGame(2);
});
document.getElementById('btn-resume').addEventListener('click', () => resumeGame());
document.getElementById('btn-pause-restart').addEventListener('click', () => startGame(mode));
document.getElementById('btn-pause-menu').addEventListener('click', () => goToMenu());
document.getElementById('btn-restart').addEventListener('click', () => {
  if (performance.now() > canRestartAt) startGame(mode);
});
document.getElementById('btn-over-menu').addEventListener('click', () => goToMenu());
pauseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (appState === 'playing') pauseGame();
});
pauseBtn.addEventListener('touchend', (e) => e.stopPropagation());

/* ---------- Keyboard ---------- */
window.addEventListener('keydown', (e) => {
  const k = e.key;
  if (document.getElementById('shop-panel') || document.getElementById('settings-panel')) return;     // a panel is open: Enter and Space are for its buttons
  if (k === 'n' || k === 'N') { toggleMute(); showMute(); return; }

  if (appState === 'menu') {
    if (!assetsReady) return;
    if (k === ' ' || k === 'Enter' || k === '1') startGame(1);
    else if (k === '2') startGame(2);
    return;
  }
  if (appState === 'over') {
    if ((k === 'r' || k === 'R' || k === 'Enter' || k === ' ') && performance.now() > canRestartAt) {
      startGame(mode);
    } else if (k === 'm' || k === 'M') {
      goToMenu();
    }
    return;
  }
  if (appState === 'paused') {
    if (k === 'Escape' || k === 'p' || k === 'P' || k === 'Enter') resumeGame();
    return;
  }

  // playing
  if (k === 'Escape' || k === 'p' || k === 'P') {
    pauseGame();
    return;
  }
  for (const g of activeGames()) {
    const action = g.keymap[k];
    if (action) g.act(action);
  }
  if (k.startsWith('Arrow') || k === ' ') e.preventDefault();
});

/* ---------- Touch: swipe. In 2-player mode the top half steers P1, the bottom half P2 ---------- */
let touchStartX = 0;
let touchStartY = 0;
let touchGameIdx = 0;
window.addEventListener('touchstart', (e) => {
  const t = e.changedTouches[0];
  touchStartX = t.screenX;
  touchStartY = t.screenY;
  touchGameIdx = mode === 2 && t.clientY >= window.innerHeight / 2 ? 1 : 0;
});
window.addEventListener('touchend', (e) => {
  if (appState !== 'playing') return;
  const g = games[touchGameIdx];
  if (!g) return;
  const dx = e.changedTouches[0].screenX - touchStartX;
  const dy = e.changedTouches[0].screenY - touchStartY;
  if (Math.abs(dx) > Math.abs(dy)) {
    if (dx > 30) g.act('right');
    else if (dx < -30) g.act('left');
  } else {
    if (dy < -30) g.act('jump');
    else if (dy > 30) g.act('slide');
  }
  if (Math.abs(dx) < 12 && Math.abs(dy) < 12) g.act('throw');   // a tap throws pure water
});

window.addEventListener('blur', () => {
  if (appState === 'playing') pauseGame();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && appState === 'playing') pauseGame();
});

window.addEventListener('resize', layout);

/* =====================================================================
   6. Main loop
   ===================================================================== */
let frameWindowStart = performance.now();
let frameCount = 0;
function animate() {
  requestAnimationFrame(animate);
  const delta = Math.min(clock.getDelta(), 0.05);
  const active = activeGames();

  frameCount++;
  const frameWindowElapsed = performance.now() - frameWindowStart;
  if (frameWindowElapsed >= 2000) {
    const fps = frameCount * 1000 / frameWindowElapsed;
    const previousScale = renderScale;
    const scaleCeiling = mode === 2 ? 0.85 : 1;
    if (fps < 48) renderScale = Math.max(0.65, renderScale - 0.1);
    else if (fps > 58) renderScale = Math.min(scaleCeiling, renderScale + 0.05);
    if (renderScale !== previousScale) setRenderPixelRatio();
    frameWindowStart = performance.now();
    frameCount = 0;
  }

  if (appState === 'playing') {
    for (const g of active) {
      if (g.isPlaying()) g.update(delta);
    }
    if (mode === 2) bumpRacers();
  } else if (appState === 'menu') {
    games[0].menuUpdate(delta);
  }
  // 'paused' and 'over': gameplay is frozen, we only keep drawing

  for (const g of active) {
    g.fxUpdate(delta);
    g.skyUpdate(delta);
  }

  for (const g of active) {
    renderer.setViewport(g.rect.x, g.rect.y, g.rect.w, g.rect.h);
    renderer.setScissor(g.rect.x, g.rect.y, g.rect.w, g.rect.h);
    renderer.render(g.scene, g.camera);
  }
}

startOverlay.style.display = 'flex';
const loadingCard = document.getElementById('loading-card');
const loadingFeature = document.getElementById('loading-feature');
const menuActions = document.getElementById('menu-actions');
const loadingFeatures = [
  { title: 'Market Street', description: 'Pick your way between busy stalls and roadside hawkers.', tip: 'TIP · Trotros are too tall to jump. Change lanes to dodge them.' },
  { title: 'Beach Road', description: 'Run past the sand, sea and coconut palms.', tip: 'TIP · Swipe early at a junction to choose an open road.' },
  { title: 'Harmattan', description: 'Dusty air rolls in and makes the street hazy.', tip: 'TIP · A jump clears barriers, bins and tyres—not vehicles.' },
  { title: 'Evening Streets', description: 'The light fades and the street lamps come on.', tip: 'TIP · Slide under overhead obstacles; jump over low ones.' },
  { title: 'The Dark Forest', description: 'Leave the chasers behind and watch for mmoatia.', tip: 'TIP · Save pure water for when the boys get close.' },
  { title: 'Waterslide', description: 'Ride the storm drain and follow the coins through the bends.', tip: 'TIP · Keep your eyes on the free lane ahead.' },
  { title: 'Rooftop Shortcut', description: 'Take the ramp for a risky route above the street.', tip: 'TIP · Jump the gaps between rooftops.' },
  { title: 'The Balcony', description: 'Balance along the house fronts and watch for loose planks.', tip: 'TIP · Swipe inward to drop safely back to the street.' }
];
let loadingFeatureIndex = 0;
let loadingSwapTimeout = 0;
const renderLoadingFeature = () => {
  const feature = loadingFeatures[loadingFeatureIndex];
  loadingFeature.style.opacity = '0';
  clearTimeout(loadingSwapTimeout);
  loadingSwapTimeout = setTimeout(() => {
    document.getElementById('loading-title').textContent = feature.title;
    document.getElementById('loading-description').textContent = feature.description;
    document.getElementById('loading-tip').textContent = feature.tip;
    loadingFeature.style.opacity = '1';
  }, 180);
};
renderLoadingFeature();
const loadingFeatureTimer = setInterval(() => {
  loadingFeatureIndex = (loadingFeatureIndex + 1) % loadingFeatures.length;
  renderLoadingFeature();
}, 5000);
layout();

try {
  animate();
} catch (err) {
  console.error('Fatal game loop error:', err);
  games[0].hud.scoreEl.textContent = `Error: ${err.message}`;
}

const nextPaint = () => new Promise((resolve) => requestAnimationFrame(resolve));
Promise.all([...new Set([...modelLoadTasks, ...sceneSetupTasks])])
  .then(async () => {
    await nextPaint();
    await nextPaint();
    assetsReady = true;
    clearInterval(loadingFeatureTimer);
    clearTimeout(loadingSwapTimeout);
    loadingFeature.style.opacity = '1';
    loadingPercent = 100;
    loadingFill.style.width = '100%';
    loadingFill.classList.add('is-complete');
    loadingTrack.setAttribute('aria-valuenow', '100');
    loadBar.style.display = 'none';
    loadingStatus.textContent = 'Street ready — get set to run!';
    setTimeout(() => {
      loadingCard.hidden = true;
      menuActions.hidden = false;
      for (const id of ['btn-start', 'btn-2p', 'btn-shop']) document.getElementById(id).disabled = false;
    }, 350);
  })
  .catch((err) => {
    console.error('Could not finish loading game assets:', err);
    loadingStatus.textContent = 'Could not finish loading. Check your connection and reload.';
  });