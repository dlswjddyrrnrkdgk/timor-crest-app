import { T, L, EN } from './i18n.js';      // first: swaps the page texts before anything else runs
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import './tour.css';
import { hdrProbe, createPost, createPlanar, createProbeBlend, createWater } from './look.js';
import { ZFIX } from './zfix.js';

/* ---------- where the 3D assets live (Cloudflare R2 in production) ---------- */
const TYPE = (location.pathname.match(/\/tour\/([\w-]+)/) || [null, 'e-type'])[1];
const ASSET_ROOT = (import.meta.env.VITE_TOUR_ASSET_BASE || '/tour-assets').replace(/\/$/, '');
// Assets are cached as immutable, so every asset update must ship under a new version folder.
const ASSET_VERSION = { 'g-type': 'v13', 'e-type': 'v8', 'm-type': 'v12', 'pa-type': 'v7', 'pb-type': 'v8', community: 'v7' };
const BASE = `${ASSET_ROOT}/${TYPE}/${ASSET_VERSION[TYPE] || 'v2'}/`;
// tours that are not an apartment type (shared amenities) carry their own names
const SPECIAL = { community: { label: T('community'), start: T('communityStart') } };
const TYPE_LABEL = SPECIAL[TYPE]?.label || TYPE.replace(/-type$/i, '').toUpperCase() + '-Type';
document.title = `TIMOR CREST · ${TYPE_LABEL} ${T('tourWord')}`;
for (const [id, text] of [['brandType', `${TYPE_LABEL} · ${T('tourWord')}`], ['startTitle', SPECIAL[TYPE]?.start || `${TYPE_LABEL} ${T('unitTour')}`]]) {
  const el = document.getElementById(id); if (el) el.textContent = text;
}
const url = (p) => (/^https?:/.test(p) ? p : BASE + p);

const isTouch = matchMedia('(pointer:coarse)').matches;
// phones / small screens: lower GPU + wasm memory peaks (big lightmaps capped to 2048, one KTX2 transcode at a time,
// paintings at 512 px). Android Chrome could stall on "loading" when several 4096 atlases were transcoded at once.
const LOW_MEM = isTouch || Math.min(screen.width, screen.height) < 820;
if (isTouch) {
  document.body.classList.add('touch');
  document.getElementById('keys').innerHTML = T('touchKeys');
}

/* ---------- renderer / scene ---------- */
const canvas = document.getElementById('view');
// Desktop renders through the "model-house" post pass (MSAA target + bloom + photographic grade, see look.js);
// phones keep the direct path for frame rate. ?look=0 / ?look=1 forces it off / on for comparison.
const LOOK_Q = new URLSearchParams(location.search).get('look');
const POST = LOOK_Q ? LOOK_Q === '1' : !(isTouch || Math.min(screen.width, screen.height) < 820);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !POST, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, isTouch ? 1.5 : 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb4c4);
// Fixed viewing settings (not adjustable by visitors).
const FOV = 90;
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 2000); // near 0.1: better depth precision on phones (walk radius is 0.17)
camera.rotation.order = 'YXZ';

const post = POST ? createPost(renderer) : null;
const planar = POST ? createPlanar(renderer, { height: 0.004 }) : null;
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  if (post) { const pr = renderer.getPixelRatio(); post.setSize(Math.round(w * pr), Math.round(h * pr)); planar.setSize(Math.round(w * pr), Math.round(h * pr)); }
  camera.aspect = w / h;
  camera.fov = FOV;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  const p = document.getElementById('pct'); if (p) p.textContent = T('lowMemory');
}, false);

/* ---------- loading ---------- */
const manager = new THREE.LoadingManager();
const bar = document.querySelector('#bar i'), pct = document.getElementById('pct'), go = document.getElementById('go');
manager.onProgress = (_, done, total) => {
  const p = Math.round(done / total * 100);
  bar.style.width = p + '%'; pct.textContent = T('loading') + p + '%';
};
const ktx2 = new KTX2Loader(manager)
  .setTranscoderPath(`https://cdn.jsdelivr.net/npm/three@0.${THREE.REVISION}.0/examples/jsm/libs/basis/`)
  .setWorkerLimit(LOW_MEM ? 1 : 4)
  .detectSupport(renderer);
const gltf = new GLTFLoader(manager).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
const texLoader = new THREE.TextureLoader(manager);
const lazyLoader = texLoader;

function finishTex(t) {
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  if (t.isCompressedTexture) {
    if (LOW_MEM && t.mipmaps && t.mipmaps.length > 1 && t.mipmaps[0].width > 2048) {
      while (t.mipmaps.length > 1 && t.mipmaps[0].width > 2048) t.mipmaps.shift();   // keep the 2048 level down
      t.image = { width: t.mipmaps[0].width, height: t.mipmaps[0].height, depth: 1 };
    }
    t.minFilter = t.mipmaps && t.mipmaps.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  } else {
    t.flipY = false; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  }
  return t;
}
function loadTex(u) {
  const full = url(u);
  const loader = full.endsWith('.ktx2') ? ktx2 : texLoader;
  return new Promise((res, rej) => loader.load(full, t => res(finishTex(t)), undefined, rej));
}
const loadGLB = (u) => new Promise((res, rej) => gltf.load(url(u), res, undefined, rej));

const data = await (await fetch(url('scene.json'))).json();
const groupMats = {};       // group -> [materials] (for variant swap)
const variantCache = {};    // url -> texture

/* ---------- realistic reflections: material classes + box-projected room probes ---------- */
const IS_MOBILE = isTouch || Math.min(screen.width, screen.height) < 820;
const CLS = {
  polished: { r: 0.12, env: 1.0 }, stone: { r: 0.26, env: 0.9 }, lacquer: { r: 0.30, env: 0.8 },
  wood: { r: 0.42, env: 0.6 }, satin: { r: 0.55, env: 0.45 }, blackglass: { r: 0.03, env: 1.0 },
  // apartment glazing seen from outside: dark tint, the sky only half as strong (a full mirror reads as empty rooms)
  towerglass: { r: 0.05, env: 0.16 },
  steel: { metal: 1, color: 0x9d9a95, r: 0.32, env: 0.85, emis: 0.30 }, bronze: { metal: 1, color: 0x6b5442, r: 0.36, env: 1.0, emis: 0.55 },
  brass: { metal: 1, color: 0xd9ad6b, r: 0.24, env: 1.0, emis: 0.35 }, darkmetal: { metal: 1, color: 0x5a4c40, r: 0.32, env: 1.0, emis: 0.55 },
  // mirrors: pure reflection of the room probe (a baked mirror is only a flat stand-in colour and reads as a hole)
  mirror: { metal: 1, color: 0xf2f4f4, r: 0.02, env: 1.0, emis: 0 },
  // softer gold for thin frames/hardware: a very glossy thin metal edge sparkles while the camera moves
  brass_soft: { metal: 1, color: 0xd5ab6c, r: 0.42, env: 0.75, emis: 0.45 },
  // the same for thin dark-metal chair legs (dense dining chairs): sharp highlights shimmer while turning
  darkmetal_soft: { metal: 1, color: 0x5a4c40, r: 0.46, env: 0.8, emis: 0.55 }
};
const MATCLS = {};
const put = (c, names) => names.forEach(n => MATCLS[n] = c);
put('polished', ['MAT_RI_MARBLE_FLOOR', 'MAT_RI_ENTRY_STONE', 'MAT_RI_CERAMIC_BASIN', 'porcelain', 'MAT_RI_CERAMIC_IVORY', 'MAT_RI_CERAMIC_TAUPE', 'ceramic_vase_01', 'ceramic_vase_04']);
put('stone', ['MAT_RI_STONE_SLAB', 'MAT_RI_STONE_SLAB_WALL', 'MAT_RI_STONE_TILE_WALL']);
put('lacquer', ['MAT_RI_CABINET_TAUPE', 'MAT_WEB_BUILTIN_IVORY', 'MAT_RI_APPLIANCE_WHITE']);
put('wood', ['MAT_RI_OAK_X', 'MAT_RI_OAK_Z', 'MAT_RI_WALNUT_ARCH_Z', 'MAT_RI_WALNUT_Z', 'MAT_RI_WALNUT_Y', 'fine_grained_wood.001', 'fine_grained_wood_0.001', 'side_table_01']);
put('satin', ['MAT_RI_CARCASS_DARK', 'MAT_RI_TRIM_WHITE', 'MAT_DOOR_LIGHT_GREY', 'MAT_WINDOW_FRAME_DARK_GREY', 'plastic_plastic', 'MI_Leather01', 'White_leather.001', 'leather_red_02.001', 'Material.009']);
put('blackglass', ['MAT_RI_APPLIANCE_GLASS', 'MAT_RI_TV_BLACK', 'BlackGlass']);
put('steel', ['MAT_RI_STEEL_BRUSHED']); put('bronze', ['MAT_RI_BRONZE_DARK']); put('brass', ['MAT_RI_BRASS']);
put('darkmetal', ['MI_MetalChromeScratched01', 'M_amalfi_darck_menal']);
// per-unit material classes shipped with the scene (e.g. G-type MAT_G_* names)
for (const [c, names] of Object.entries(data.matcls || {})) put(c, names);

const probe = { min: { value: new THREE.Vector3(-1e4, -1e4, -1e4) }, max: { value: new THREE.Vector3(1e4, 1e4, 1e4) }, pos: { value: new THREE.Vector3() } };
const BOX_CHUNK = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
  'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );',
  'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );\n\t\t\treflectVec = tcBoxProject( reflectVec );');
function boxProject(mat) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.uBoxMin = probe.min; sh.uniforms.uBoxMax = probe.max; sh.uniforms.uProbePos = probe.pos;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTcWP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvTcWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
uniform vec3 uBoxMin; uniform vec3 uBoxMax; uniform vec3 uProbePos; varying vec3 vTcWP;
vec3 tcBoxProject(vec3 r) {
  vec3 a = (uBoxMax - vTcWP) / r; vec3 b = (uBoxMin - vTcWP) / r; vec3 f = max(a, b);
  float d = min(min(f.x, f.y), f.z);
  return normalize(vTcWP + r * d - uProbePos);
}`).replace('#include <envmap_physical_pars_fragment>', BOX_CHUNK)
      // specular anti-aliasing: three widens the highlight by the screen-space normal change (geometryRoughness);
      // doubling it calms the sparkle on dense, curved furniture while the camera moves
      .replace('material.roughness += geometryRoughness;', 'material.roughness += 2.0 * geometryRoughness;');
  };
  mat.customProgramCacheKey = () => 'tcbox';
}
const reflective = [];   // materials that receive the current room probe
// Depth order for surfaces that share a plane. Without it two coincident surfaces fight pixel by pixel on the GPU,
// which reads as dotted, striped or black flickering patches that move while walking.
//  - ZFIX (generated per unit and asset version): parts that sit exactly on another (baseboards on walls, cladding
//    on paint, cabinets on plinth gaps...) get the step the scan found; the hidden side was baked dark.
//  - DECAL (scene.json): things mounted on a surface on purpose (TV glass, pictures, mirrors, downlight lenses,
//    flush hardware) stay above every ZFIX step; level 2 sits above level 1 (a picture on its frame).
// One step is a quarter of the depth slope plus one depth-buffer unit, so it scales with the device's precision.
// ?zf=0 turns the generated order off, for comparison
const ZF = (new URLSearchParams(location.search).get('zf') !== '0' && ZFIX[`${TYPE}@${ASSET_VERSION[TYPE]}`]) || { levels: {}, front: {} };
const zfLevel = k => ZF.levels[k] || 0;
const ZF_TOP = Math.max(2, ...Object.values(ZF.levels), ...Object.keys(ZF.front).map(k => zfLevel(k) + 1));
function depthStep(m, steps) {
  m.polygonOffset = steps > 0; m.polygonOffsetFactor = -0.25 * steps; m.polygonOffsetUnits = -steps;
  return m;
}
const DECAL = data.decal || {};
function decal(m, key) {
  const lv = DECAL[key];
  if (lv) { depthStep(m, ZF_TOP + 2 * lv); m.userData.decal = true; }
  return m;
}
// floors that get a planar reflection on desktop: [strength, f0, blur (mip levels)]
const GLOSS_FLOORS = {
  MAT_RI_MARBLE_FLOOR: [0.55, 0.06, 1.4], MAT_RI_ENTRY_STONE: [0.5, 0.06, 1.6], MAT_G_MARBLE_FLOOR: [0.55, 0.06, 1.4],
  MAT_G_MARBLE_FLOOR_WHITE: [0.55, 0.06, 1.4], MAT_G_TILE_GREY_FLOOR_1200x600: [0.32, 0.05, 2.4],
  MAT_M_TILE_DARK_GREY: [0.35, 0.05, 2.2], MAT_M_TERRACE_TILE: [0.28, 0.05, 2.6], ...(data.floors || {})
};
// framed paintings: full-resolution image (second UV set) lit by the baked lightmap of a plain canvas
// (the canvas is baked as a flat 0.8 grey, hence the 1.25 gain)
const ART = data.art || {};
function makeArt(file, baked) {
  const t = new THREE.TextureLoader(manager).load(url(file), tex => {
    const im = tex.image, s = LOW_MEM ? 512 / Math.max(im.width, im.height) : 1;
    if (s < 1) {   // phones: downscale before the first upload
      const c = document.createElement('canvas'); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); tex.image = c; tex.needsUpdate = true;
    }
  });
  t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.channel = 1;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const m = new THREE.MeshBasicMaterial({ map: t, lightMap: baked, lightMapIntensity: data.artGain ?? 1.25 });
  // canvases often sit flush with a frame's backing board: always win that depth fight (like decal level 2)
  depthStep(m, ZF_TOP + 4);
  m.userData.art = true; return m;
}
// animated pool caustics on the baked tile materials below the water line (scene.caustics)
const CAUSTIC = new Set(data.caustics?.mats || []);
const causticT = { value: 0 };
function applyCaustics(m) {
  const cs = data.caustics, prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uCT = causticT;
    sh.vertexShader = 'varying vec3 vCWP;\n' + sh.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n  vCWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = `varying vec3 vCWP;
uniform float uCT;
float causticAt(vec2 q, float t) {          // tileable water caustic (iterated sine warp)
  vec2 p = mod(q * 6.2832, 6.2832) - 250.0, i = p; float c = 1.0;
  for (int n = 0; n < 4; n++) {
    float tt = t * (1.0 - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / 0.005), p.y / (cos(i.y + tt) / 0.005)));
  }
  c /= 4.0; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.0);
}
` + sh.fragmentShader.replace('#include <opaque_fragment>', `
  float cDepth = clamp((${cs.surface.toFixed(3)} - vCWP.y - 0.02) * 4.0, 0.0, 1.0);
  float cFade = smoothstep(18.0, 6.0, length(vCWP - cameraPosition));   // unresolved far away: shimmer only
  vec2 cq = vCWP.xz * ${cs.scale.toFixed(3)};
  float cs = 0.6 * causticAt(cq, uCT) + 0.4 * causticAt(cq * 1.37 + 0.31, uCT * 1.13 + 2.0);
  outgoingLight *= mix(vec3(1.0), vec3(0.60, 0.76, 0.84), cDepth);     // light lost on the way down through the water
  outgoingLight += outgoingLight * vec3(0.85, 1.0, 1.0) * cs * ${cs.strength.toFixed(3)} * cDepth * mix(0.35, 1.0, cFade);
#include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'caustic';
  return m;
}
// full-resolution surface detail (scene.detail): a seamless tile map laid over baked materials in world space,
// as a ratio to its mean colour, so the lightmap keeps the lighting and the stone keeps its grain and veins.
// Two samples at different scale / rotation are blended to hide the tile repeat on large floors.
const DETAIL = new Map(), detailTexCache = {};
for (const dt of [...(data.detail ? [data.detail] : []), ...(data.details || [])]) for (const k of dt.mats || []) DETAIL.set(k, dt);
// world-space detail layers at full resolution over the baked light: porcelain (data.detail) plus any number of
// texture layers (data.details: brick, oak, marble, walnut, ...). Where a layer owns the material's pattern the
// baked albedo is flat (the texture's mean), so the viewer multiplies the baked light by texture / mean.
// blend: mix a rotated, scaled second sample (hides the repeat of noise-like maps; off for bricks / planks).
function applyDetail(m, key, dt) {
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  const src = LOW_MEM && dt.tex1k ? dt.tex1k : dt.tex;
  let tx = detailTexCache[src];
  if (!tx) {
    tx = detailTexCache[src] = new THREE.TextureLoader().load(url(src));
    tx.colorSpace = THREE.SRGBColorSpace; tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
    tx.anisotropy = renderer.capabilities.getMaxAnisotropy();
  }
  const f3 = a => a.map(v => (+v).toFixed(4)).join(', ');
  const mean = f3(dt.mean), tint = f3((dt.tint || {})[key] || [1, 1, 1]);
  const blend = dt.blend !== false, gain = (dt.gain ?? (blend ? 1.35 : 1.0)).toFixed(3), str = (dt.strength ?? 1).toFixed(3);
  const floorUV = dt.swap ? 'vDWP.zx' : 'vDWP.xz';
  // desat: share of the baked colour cast to drop (keep its brightness, take the hue from the texture) -- for
  // enclosed rooms where strongly coloured walls bled into their own bake (gym brick / cedar)
  const desat = (dt.desat ?? 0).toFixed(3);
  m.onBeforeCompile = (sh, r) => {
    sh.uniforms.tDetail = { value: tx };
    sh.vertexShader = 'varying vec3 vDWP;\n' + sh.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n  vDWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = 'varying vec3 vDWP;\nuniform sampler2D tDetail;\n' + sh.fragmentShader.replace(
      '#include <opaque_fragment>', `{
    vec3 dn = normalize(cross(dFdx(vDWP), dFdy(vDWP)));
    vec2 duv = abs(dn.y) > 0.6 ? ${floorUV} : (abs(dn.x) > abs(dn.z) ? vDWP.zy : vDWP.xy);
    duv /= ${(+dt.size).toFixed(3)};
    vec3 mean = vec3(${mean});
    ${dt.desat ? `{ const vec3 lw = vec3(0.2126, 0.7152, 0.0722);
      outgoingLight = mix(outgoingLight, mean * (dot(outgoingLight, lw) / dot(mean, lw)), ${desat}); }` : ''}
    vec3 d = texture2D(tDetail, duv).rgb / mean;
    ${blend ? `vec3 d2 = texture2D(tDetail, mat2(0.8, -0.6, 0.6, 0.8) * duv * 0.37 + vec2(0.31, 0.67)).rgb / mean;
    float wq = texture2D(tDetail, duv * 0.071 + 0.5, 6.0).g / mean.g;            // slow mask from the map's own clouds
    d = mix(d, d2, 0.35 + 0.3 * smoothstep(0.985, 1.015, wq));` : ''}
    outgoingLight *= mix(vec3(1.0), 1.0 + (d - 1.0) * ${gain}, ${str}) * vec3(${tint});
  }
#include <opaque_fragment>`);
    if (prev) prev(sh, r);
  };
  m.customProgramCacheKey = () => 'detail' + src + tint + desat + (prevKey ? prevKey() : '');
  return m;
}
function makeMat(name, baked) {
  let m = makeMat0(name, baked);
  const key = name.replace(/\.\d{3}$/, '');
  if (DETAIL.has(key)) m = applyDetail(m, key, DETAIL.get(key));
  return CAUSTIC.has(key) ? applyCaustics(m) : m;
}
function makeMat0(name, baked) {
  if (ART[name]) return makeArt(ART[name], baked);
  const key = MATCLS[name] || DECAL[name] || GLOSS_FLOORS[name] ? name : name.replace(/\.\d{3}$/, '');
  if (planar && GLOSS_FLOORS[key]) { const m = decal(new THREE.MeshBasicMaterial({ map: baked }), key); planar.apply(m, ...GLOSS_FLOORS[key]); m.userData.planar = true; return m; }
  const c = CLS[MATCLS[key]];
  if (!c) return decal(new THREE.MeshBasicMaterial({ map: baked }), key);
  const m = decal(new THREE.MeshStandardMaterial({
    color: c.metal ? c.color : 0x000000, metalness: c.metal ? 1 : 0, roughness: IS_MOBILE ? Math.max(c.r, 0.08) : c.r,
    emissive: 0xffffff, emissiveMap: baked, emissiveIntensity: c.emis ?? 1, envMapIntensity: c.env
  }), key);
  m.userData.cls = MATCLS[key]; boxProject(m); reflective.push(m); return m;
}

// part geometry split in two, sharing the vertex data: [the rest, the listed triangles]
const splitCache = new WeakMap();
function splitTris(geo, tris) {
  if (splitCache.has(geo)) return splitCache.get(geo);
  const idx = geo.index ? geo.index.array : Uint32Array.from({ length: geo.attributes.position.count }, (_, i) => i);
  const sel = new Set(tris), n = idx.length / 3, back = [], front = [];
  for (let t = 0; t < n; t++) (sel.has(t) ? front : back).push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
  const part = list => { const g2 = new THREE.BufferGeometry(); for (const k in geo.attributes) g2.setAttribute(k, geo.attributes[k]); g2.setIndex(list); g2.boundingSphere = geo.boundingSphere; return g2; };
  const r = [part(back), part(front)]; splitCache.set(geo, r); return r;
}
// geometry split by triangle centroid (shares the vertex data): [rest, triangles where pred(centroid)]
function splitBy(geo, pred) {
  const pos = geo.attributes.position, idx = geo.index ? geo.index.array : Uint32Array.from({ length: pos.count }, (_, i) => i);
  const a = [], b = [], c = new THREE.Vector3(), v = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    c.set(0, 0, 0);
    for (let k = 0; k < 3; k++) c.add(v.fromBufferAttribute(pos, idx[t + k]));
    (pred(c.multiplyScalar(1 / 3)) ? b : a).push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const part = list => { const g2 = new THREE.BufferGeometry(); for (const k in geo.attributes) g2.setAttribute(k, geo.attributes[k]); g2.setIndex(list); g2.computeBoundingSphere(); return g2; };
  return [part(a), part(b)];
}
const planarMeshes = [];
// Repeated library meshes (shrubs, palms) come out of glTF as one Mesh per copy, i.e. one draw call each; copies
// sharing geometry and material are folded into a single InstancedMesh.
function instanceRepeats(root) {
  root.updateMatrixWorld(true);
  const groups = new Map();
  root.traverse(o => { if (o.isMesh && !o.isInstancedMesh) { const k = o.geometry.uuid + '|' + o.material.uuid; (groups.get(k) || groups.set(k, []).get(k)).push(o); } });
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const im = new THREE.InstancedMesh(list[0].geometry, list[0].material, list.length);
    list.forEach((o, i) => { im.setMatrixAt(i, o.matrixWorld); o.parent.remove(o); });
    im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); im.matrixAutoUpdate = false;
    root.add(im);
  }
}
const water = data.groups.some(g => g.kind === 'water') ? createWater({ sun: data.sun }) : null;   // pool surface
const groupRoots = {};   // group name -> glTF scene root (for per-room visibility)
const jobs = data.groups.map(async g => {
  const [glb, tex] = await Promise.all([loadGLB(g.glb), g.tex ? loadTex(g.tex) : null]);
  const mats = groupMats[g.name] = [];
  if (g.tex) variantCache[g.tex] = tex;
  let glassMat = null, glassRefl = null;
  if (g.kind === 'glass') {
    glassMat = new THREE.MeshBasicMaterial({ color: 0xdfe8ec, transparent: true, opacity: 0.10, depthWrite: false, side: THREE.DoubleSide });
    glassRefl = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.04, metalness: 0, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, envMapIntensity: 1.0, side: THREE.DoubleSide });
    boxProject(glassRefl); reflective.push(glassRefl);
    const ops = (data.openings || []).map(o => `(vWP.x>${o.min[0].toFixed(3)}&&vWP.x<${o.max[0].toFixed(3)}&&vWP.y>${o.min[1].toFixed(3)}&&vWP.y<${o.max[1].toFixed(3)}&&vWP.z>${o.min[2].toFixed(3)}&&vWP.z<${o.max[2].toFixed(3)})`);
    if (ops.length) {
      const cut = 'if (' + ops.join('||') + ') discard;';
      glassMat.onBeforeCompile = sh => {
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('void main() {', 'void main() {\n ' + cut);
      };
      const prev = glassRefl.onBeforeCompile;
      glassRefl.onBeforeCompile = sh => { prev(sh); sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'void main() {\n vec3 vWP = vTcWP; ' + cut); };
      glassRefl.customProgramCacheKey = () => 'tcbox-glass';
    }
  }
  const extra = [];
  glb.scene.traverse(o => {
    if (!o.isMesh) return;
    if (g.kind === 'baked') {
      if (g.opacity) {
        const m = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: g.opacity, depthWrite: false, side: THREE.DoubleSide });
        o.material = m; mats.push(m);
      } else {
        const name = o.material?.name || '';
        const m = makeMat(name, tex); o.material = m; mats.push(m);
        if (m.userData.planar) planarMeshes.push(o);   // not drawn into their own reflection (feedback loop)
        if (m.isMeshStandardMaterial) o.geometry.computeVertexNormals();
        const a = glb.parser.associations.get(o), zk = a && `${g.name}/${a.meshes}#${a.primitives}`;
        if (zk && !m.userData.decal && !m.userData.art) {
          if (zfLevel(zk)) depthStep(m, zfLevel(zk));
          const fr = ZF.front[zk];
          if (fr) {   // lit copies of doubled faces: own mesh, one step in front of the rest of the part
            const [back, front] = splitTris(o.geometry, fr);
            o.geometry = back;
            const mf = depthStep(makeMat(name, tex), zfLevel(zk) + 1); mats.push(mf);
            const f = new THREE.Mesh(front, mf); f.matrixAutoUpdate = false; extra.push([o, f]);
            if (mf.userData.planar) planarMeshes.push(f);
          }
        }
      }
    } else if (g.kind === 'glass') {
      const gm = (data.glassMats || {})[o.material?.name || ''];   // per-material tint (e.g. black glass of closed rooms)
      o.material = glassMat; o.renderOrder = 2;
      o.geometry.computeVertexNormals();
      const r = new THREE.Mesh(o.geometry, glassRefl); r.renderOrder = 3; r.matrixAutoUpdate = false; extra.push([o, r]);
      if (gm) {
        if (!gm.mats) {
          const tm = new THREE.MeshBasicMaterial({ color: gm.color, transparent: true, opacity: gm.opacity, depthWrite: false, side: THREE.DoubleSide });
          const tr = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.04, metalness: 0, transparent: true, depthWrite: false,
            blending: THREE.AdditiveBlending, envMapIntensity: gm.env, side: THREE.DoubleSide });
          boxProject(tr); reflective.push(tr); gm.mats = [tm, tr];
        }
        o.material = gm.mats[0]; r.material = gm.mats[1];
      }
      // tinted tier (e.g. balcony glass of the towers above the lobby): from below, clear glass turns into a sky mirror
      // and the facade reads as empty; triangles above minY get a dark tint and a weaker reflection
      const tt = data.glassTint;
      if (tt) {
        const [low, high] = splitBy(o.geometry, c => c.y > tt.minY);
        if (high.index.count) {
          o.geometry = low; r.geometry = low;
          const tm = new THREE.MeshBasicMaterial({ color: tt.color, transparent: true, opacity: tt.opacity, depthWrite: false, side: THREE.DoubleSide });
          const tr = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.05, metalness: 0, transparent: true, depthWrite: false,
            blending: THREE.AdditiveBlending, envMapIntensity: tt.env, side: THREE.DoubleSide });
          boxProject(tr); reflective.push(tr);
          for (const [m, ro] of [[tm, 2], [tr, 3]]) { const t = new THREE.Mesh(high, m); t.renderOrder = ro; t.matrixAutoUpdate = false; extra.push([o, t]); }
        }
      }
    } else if (g.kind === 'water') {
      o.material = water.material; o.renderOrder = 1;
    } else if (g.kind === 'pbr') {
      const m = o.material;
      if (m.map) { m.alphaTest = 0.4; m.transparent = false; }
      m.side = THREE.DoubleSide; m.envMapIntensity = 1.0; reflective.push(m);
    }
    o.matrixAutoUpdate = false; o.updateMatrix();
  });
  for (const [o, r] of extra) { r.matrix.copy(o.matrix); o.parent.add(r); }
  if (g.kind === 'pbr') instanceRepeats(glb.scene);
  groupRoots[g.name] = glb.scene;
  scene.add(glb.scene);
});

/* probes: equirect Cycles renders per room, prefiltered on demand */
const pmrem = new THREE.PMREMGenerator(renderer);
const probeLoader = new THREE.TextureLoader();
const probeCache = {};
let currentProbe = null;
const ENV_ROT = new THREE.Euler(0, data.panoYaw || 0, 0);
function probeFor(roomId) { return (data.probes || []).find(p => p.rooms.includes(roomId)); }
// Room changes no longer swap the probe in one frame (that read as a flash on every glossy surface):
//  - fade: the reflections cross-fade to the new room over PROBE_FADE_S (box projection follows);
//  - hysteresis: the probe room only changes once the player is PROBE_HYST m past the old room's edge, so
//    hovering on a doorway line no longer flips it back and forth.
// Both can be turned off for comparison: ?fade=0, ?hyst=0 (or ?smooth=0 for both).
const SMOOTH_Q = new URLSearchParams(location.search);
const SMOOTH_OFF = SMOOTH_Q.get('smooth') === '0';
const PROBE_FADE_S = SMOOTH_OFF || SMOOTH_Q.get('fade') === '0' ? 0 : 0.45;
const PROBE_HYST = SMOOTH_OFF || SMOOTH_Q.get('hyst') === '0' ? 0 : 0.4;
const probeBlend = PROBE_FADE_S ? createProbeBlend(renderer) : null;
let probeFade = null;   // { a, b, t, min0, max0, pos0, min1, max1, pos1 } while a cross-fade runs
function setProbe(p, done) {   // done: optional callback once the probe is applied (or failed to load)
  if (!p || currentProbe === p.id) { done?.(); return; }
  currentProbe = p.id;
  const apply = env => {
    if (currentProbe !== p.id) return done?.();
    let tex = env;
    if (probeBlend && probeBlend.fits(env)) {
      if (!probeBlend.texture) {                   // first probe: show it straight away
        probeBlend.set(env); probeFade = null;
        probe.min.value.fromArray(p.min); probe.max.value.fromArray(p.max); probe.pos.value.fromArray(p.p);
      } else {
        probeFade = { a: probeBlend.freeze(), b: env, t: 0,
          min0: probe.min.value.clone(), max0: probe.max.value.clone(), pos0: probe.pos.value.clone(),
          min1: new THREE.Vector3().fromArray(p.min), max1: new THREE.Vector3().fromArray(p.max), pos1: new THREE.Vector3().fromArray(p.p) };
      }
      tex = probeBlend.texture;
    } else {
      probeFade = null;
      probe.min.value.fromArray(p.min); probe.max.value.fromArray(p.max); probe.pos.value.fromArray(p.p);
    }
    for (const m of reflective) if (m.envMap !== tex) { m.envMap = tex; m.envMapRotation.copy(ENV_ROT); m.needsUpdate = !m.userData.hadEnv; m.userData.hadEnv = true; }
    done?.();
  };
  if (probeCache[p.id]) return apply(probeCache[p.id]);
  probeLoader.load(url(p.url), t => {
    const env = hdrProbe(renderer, pmrem, t, data.probeGain ?? 5.0); t.dispose();
    probeCache[p.id] = env; apply(env);
  }, undefined, () => done?.());
}
function stepProbeFade(dt) {
  const f = probeFade; if (!f) return;
  f.t = Math.min(1, f.t + dt / PROBE_FADE_S);
  const k = f.t * f.t * (3 - 2 * f.t);
  probeBlend.mix(f.a, f.b, k);
  probe.min.value.lerpVectors(f.min0, f.min1, k); probe.max.value.lerpVectors(f.max0, f.max1, k); probe.pos.value.lerpVectors(f.pos0, f.pos1, k);
  if (f.t >= 1) probeFade = null;
}
// the room whose probe is shown: sticks to the current one until the player is PROBE_HYST m outside it
let probeRid = null;
function probeRoom(rid) {
  if (PROBE_HYST && probeRid && rid !== probeRid) {
    const h = PROBE_HYST;
    for (const r of data.rooms) if (r.id === probeRid && player.x >= r.r[0] - h && player.x <= r.r[2] + h && player.z >= r.r[1] - h && player.z <= r.r[3] + h) return probeRid;
  }
  if (rid) probeRid = rid;
  return probeRid;
}

// the pool reflects an equirect render taken just above the water (towers and palms in it), not the far panorama
if (data.water?.env) new THREE.TextureLoader().load(url(data.water.env), t => {
  t.colorSpace = THREE.SRGBColorSpace; if (water) water.setEnv(t, data.panoYaw || 0);
});
if (data.pano) loadTex(data.pano).then(t => {
  if (!t.isCompressedTexture) t.flipY = true;   // KTX2 pano is stored pre-flipped
  t.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = t; scene.backgroundRotation.set(0, data.panoYaw || 0, 0);
});

// one failing group must not leave the tour stuck on the loading screen
(await Promise.allSettled(jobs)).forEach((r, i) => { if (r.status === 'rejected') console.error('[tour] group failed:', data.groups[i].name, r.reason); });
if (planar) planar.hide(planarMeshes);
// (the start button is enabled after the warm-up at the end of this file)

/* ---------- collision ---------- */
const BLOCK = data.boxes.filter(b => b.k === 'block');
const FLOORS = data.boxes.filter(b => b.k === 'floor');
const R = 0.17, STEP = 0.32;
const EYE = 1.4; // fixed eye height (m)
// Every tour starts at the entrance (the '현관' viewpoint); scene.json spawn is only a fallback.
const START = data.views.find(v => v.label === '현관') || data.spawn;
const player = new THREE.Vector3(...START.p);
let yaw = START.yaw, pitch = 0, feet = player.y - EYE;

function floorAt(x, z, cur) {
  let best = null;
  for (const b of FLOORS) {
    if (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2]) continue;
    const top = b.max[1];
    if (top <= cur + STEP && (best === null || top > best)) best = top;
  }
  return best;
}
function hits(x, z, f) {
  for (const b of BLOCK) {
    if (b.max[1] < f + STEP + 0.02 || b.min[1] > f + 1.75) continue;
    const cx = Math.max(b.min[0], Math.min(x, b.max[0]));
    const cz = Math.max(b.min[2], Math.min(z, b.max[2]));
    const dx = x - cx, dz = z - cz;
    if (dx * dx + dz * dz < R * R) return true;
  }
  return false;
}
function tryMove(dx, dz) {
  const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / 0.05) || 1;
  for (let i = 0; i < n; i++) {
    const sx = dx / n, sz = dz / n;
    let nx = player.x + sx, nz = player.z;
    let f = floorAt(nx, nz, feet);
    if (f !== null && !hits(nx, nz, f)) { player.x = nx; feet = f; }
    nx = player.x; nz = player.z + sz;
    f = floorAt(nx, nz, feet);
    if (f !== null && !hits(nx, nz, f)) { player.z = nz; feet = f; }
  }
}

/* ---------- input ---------- */
const keys = {};
addEventListener('keydown', e => { keys[e.code] = true; });
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

const startEl = document.getElementById('start'), cross = document.getElementById('cross');
let started = false;
function begin() {
  startEl.style.display = 'none'; started = true;
  if (!isTouch) canvas.requestPointerLock?.();
}
go.addEventListener('click', begin);
canvas.addEventListener('click', () => { if (started && !isTouch && document.pointerLockElement !== canvas) canvas.requestPointerLock?.(); });
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  cross.style.display = locked ? 'block' : 'none';
  document.getElementById('hint').innerHTML = locked
    ? T('hintWalk')
    : T('hintPaused');
});
addEventListener('mousemove', e => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022; pitch -= e.movementY * 0.0022;
  pitch = Math.max(-1.35, Math.min(1.35, pitch));
});

// touch: floating joystick on the left half, drag-to-look on the right half (Touch Events, multi-touch safe)
const joy = document.getElementById('joy'), knob = joy.querySelector('i');
let joyV = { x: 0, y: 0 };
if (isTouch) {
  const RAD = 58;
  let moveT = null, lookT = null, origin = null, last = null;
  const onUI = el => el && el.closest && el.closest('.panel, button, #opts, #mapwrap, #optToggle, #start, a, input, label');
  const setKnob = (x, y) => { knob.style.transform = `translate(${x * 40}px,${y * 40}px)`; };
  const resetJoy = () => { moveT = null; joyV = { x: 0, y: 0 }; setKnob(0, 0); joy.classList.remove('active'); joy.style.left = ''; joy.style.top = ''; };
  addEventListener('touchstart', e => {
    if (!started) return;
    let used = false;
    for (const t of e.changedTouches) {
      if (onUI(t.target)) continue;
      if (moveT === null && t.clientX < innerWidth * 0.5) {
        moveT = t.identifier; origin = { x: t.clientX, y: t.clientY }; used = true;
        joy.classList.add('active'); joy.style.left = (t.clientX - 66) + 'px'; joy.style.top = (t.clientY - 66) + 'px'; setKnob(0, 0);
      } else if (lookT === null) { lookT = t.identifier; last = { x: t.clientX, y: t.clientY }; used = true; }
    }
    if (used) e.preventDefault();
  }, { passive: false });
  addEventListener('touchmove', e => {
    let used = false;
    for (const t of e.changedTouches) {
      if (t.identifier === moveT) {
        let x = (t.clientX - origin.x) / RAD, y = (t.clientY - origin.y) / RAD;
        const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
        joyV = { x, y }; setKnob(x, y); used = true;
      } else if (t.identifier === lookT) {
        // the view turns the way the finger moves (drag right → look right, drag up → look up), like the mouse
        yaw -= (t.clientX - last.x) * 0.0055; pitch -= (t.clientY - last.y) * 0.0055;
        pitch = Math.max(-1.35, Math.min(1.35, pitch)); last = { x: t.clientX, y: t.clientY }; used = true;
      }
    }
    if (used) e.preventDefault();
  }, { passive: false });
  const end = e => {
    for (const t of e.changedTouches) {
      if (t.identifier === moveT) resetJoy();
      if (t.identifier === lookT) lookT = null;
    }
  };
  addEventListener('touchend', end); addEventListener('touchcancel', end);
}

/* ---------- viewpoints ---------- */
const viewsEl = document.getElementById('views');
let flyTo = null;
data.views.forEach((v, i) => {
  const b = document.createElement('button'); b.textContent = L(v.label);
  b.onclick = () => teleport(v.p[0], v.p[2], v.yaw);
  viewsEl.appendChild(b);
});
function teleport(x, z, toYaw) {
  const f = floorAt(x, z, 99);
  if (f === null) return;
  flyTo = { from: player.clone(), to: new THREE.Vector3(x, f + EYE, z), y0: yaw, y1: toYaw ?? yaw, t: 0, f };
  if (flyTo.y1 - flyTo.y0 > Math.PI) flyTo.y1 -= Math.PI * 2;
  if (flyTo.y0 - flyTo.y1 > Math.PI) flyTo.y1 += Math.PI * 2;
}

window.__tc = { // small hook for automated QA screenshots
  go(i, p = 0) { const v = data.views[i]; const f = floorAt(v.p[0], v.p[2], 99); player.set(v.p[0], f + EYE, v.p[2]); feet = f; yaw = v.yaw; pitch = p; flyTo = null; },
  look(y, p) { yaw = y; pitch = p; }, at(x, z, y) { const f = floorAt(x, z, 99); player.set(x, f + EYE, z); feet = f; yaw = y; flyTo = null; }, get pos() { return [player.x, player.y, player.z, yaw, pitch]; },
  cls(c, k) { Object.assign(CLS[c], k); for (const m of reflective) if (m.userData.cls === c) { if (k.r !== undefined) m.roughness = k.r; if (k.env !== undefined) m.envMapIntensity = k.env; } },
  post: () => post && post.uniforms
};

/* ---------- options ---------- */
const optList = document.getElementById('optList'), totalEl = document.getElementById('total');
const sel = {};
const won = n => (n > 0 ? '+' : '') + '₩' + n.toLocaleString(EN ? 'en-US' : 'ko-KR');
if (!data.options.length) for (const id of ['optToggle', 'opts']) document.getElementById(id).style.display = 'none';
data.options.forEach(op => {
  sel[op.id] = 0;
  const g = document.createElement('div'); g.className = 'grp';
  g.innerHTML = `<div class="t"><span>${L(op.label)}</span><span>${L(op.area) || ''}</span></div>`;
  op.choices.forEach((c, i) => {
    const b = document.createElement('button'); b.className = 'ch' + (i === 0 ? ' on' : '');
    b.innerHTML = `<span class="sw" style="background:${c.swatch}"></span><span class="nm">${L(c.label)}</span><span class="pr">${c.price ? won(c.price) : T('basePrice')}</span>`;
    b.onclick = async () => {
      g.querySelectorAll('.ch').forEach(x => x.classList.remove('on')); b.classList.add('on');
      sel[op.id] = i; updateTotal();
      for (const [group, url] of Object.entries(c.tex)) {
        const ms = groupMats[group]; if (!ms) continue;
        const t = variantCache[url] || (variantCache[url] = await loadTex(url));
        for (const m of ms) {
          if (m.userData.art) m.lightMap = t; else if (m.isMeshStandardMaterial) m.emissiveMap = t; else m.map = t;
          if (c.rough !== undefined && m.isMeshStandardMaterial) m.roughness = c.rough;
          m.needsUpdate = true;
        }
      }
    };
    g.appendChild(b);
    // prefetch variants in background
    if (i > 0) setTimeout(() => Object.values(c.tex).forEach(u => { if (!variantCache[u]) loadTex(u).then(t => variantCache[u] = t); }), 1500);
  });
  optList.appendChild(g);
});
function updateTotal() {
  let s = 0; data.options.forEach(op => s += op.choices[sel[op.id]].price || 0);
  totalEl.textContent = '₩' + s.toLocaleString('ko-KR');
}
/* ---------- panel toggles (options / floor plan) ---------- */
function bindToggle(btnId, hideClass, on) {
  const btn = document.getElementById(btnId);
  const set = (v) => {
    on = v;
    document.body.classList.toggle(hideClass, !on);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  btn.onclick = () => set(!on);
  set(on);
}
const smallScreen = matchMedia('(max-width:900px)').matches;
bindToggle('optToggle', 'hide-opts', !smallScreen);
bindToggle('mapToggle', 'hide-map', true);

/* ---------- minimap ---------- */
const map = document.getElementById('map'), mc = map.getContext('2d');
const W = data.plan.walls, bnd = data.plan.bounds; // [minX,minZ,maxX,maxZ]
const pad = 18, S = (map.width - pad * 2) / Math.max(bnd[2] - bnd[0], bnd[3] - bnd[1]);
const ox = pad + ((map.width - pad * 2) - (bnd[2] - bnd[0]) * S) / 2, oz = pad + ((map.height - pad * 2) - (bnd[3] - bnd[1]) * S) / 2;
const mx = x => ox + (x - bnd[0]) * S, mz = z => oz + (z - bnd[1]) * S;
const planImg = document.createElement('canvas'); planImg.width = map.width; planImg.height = map.height;
{
  const c = planImg.getContext('2d');
  c.fillStyle = 'rgba(244,239,232,.08)';
  FLOORS.forEach(b => c.fillRect(mx(b.min[0]), mz(b.min[2]), (b.max[0] - b.min[0]) * S, (b.max[2] - b.min[2]) * S));
  c.fillStyle = 'rgba(244,239,232,.85)';
  W.forEach(b => c.fillRect(mx(b[0]), mz(b[1]), Math.max(1.5, (b[2] - b[0]) * S), Math.max(1.5, (b[3] - b[1]) * S)));
  c.font = '500 17px "Noto Sans KR", sans-serif'; c.fillStyle = 'rgba(244,239,232,.55)'; c.textAlign = 'center'; c.textBaseline = 'middle';
  // r.hide: extra rect of a room already labelled; r.lp: explicit label point (x, z) for L-shaped / wrap-around rooms;
  // r.fs: smaller label (px) for narrow rooms (baths, powder, laundry) so the name stays inside its walls
  data.rooms.forEach(r => {
    if (r.hide) return;
    const p = r.lp || [(r.r[0] + r.r[2]) / 2, (r.r[1] + r.r[3]) / 2];
    // English names run longer than the Korean ones: shrink to the room's width, then wrap onto two lines
    const text = L(r.label), room = (r.r[2] - r.r[0]) * S * 0.92;
    let fs = r.fs || 17; c.font = `500 ${fs}px "Noto Sans KR", sans-serif`;
    const w = c.measureText(text).width;
    if (w > room) { fs = Math.max(11, Math.floor(fs * room / w)); c.font = `500 ${fs}px "Noto Sans KR", sans-serif`; }
    if (c.measureText(text).width > room && text.includes(' ')) {
      let parts = text.split(' · ');            // "Kitchen · Dining" -> two lines; else the space nearest the middle
      if (parts.length !== 2) {
        const sp = [...text].map((ch, i) => (ch === ' ' ? i : -1)).filter(i => i > 0)
          .sort((x, y) => Math.abs(x - text.length / 2) - Math.abs(y - text.length / 2))[0];
        parts = [text.slice(0, sp), text.slice(sp + 1)];
      }
      c.fillText(parts[0], mx(p[0]), mz(p[1]) - fs * 0.6);
      c.fillText(parts[1], mx(p[0]), mz(p[1]) + fs * 0.6);
    } else c.fillText(text, mx(p[0]), mz(p[1]));
  });
}
function drawMap() {
  mc.clearRect(0, 0, map.width, map.height); mc.drawImage(planImg, 0, 0);
  const px = mx(player.x), pz = mz(player.z);
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const a = Math.atan2(fz, fx);
  mc.fillStyle = 'rgba(184,135,90,.28)'; mc.beginPath(); mc.moveTo(px, pz); mc.arc(px, pz, 46, a - 0.55, a + 0.55); mc.closePath(); mc.fill();
  mc.fillStyle = '#b8875a'; mc.beginPath(); mc.arc(px, pz, 7, 0, Math.PI * 2); mc.fill();
  mc.strokeStyle = '#f4efe8'; mc.lineWidth = 2.5; mc.stroke();
}
map.addEventListener('click', e => {
  const r = map.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width * map.width - ox) / S + bnd[0];
  const z = ((e.clientY - r.top) / r.height * map.height - oz) / S + bnd[1];
  if (floorAt(x, z, 99) !== null && !hits(x, z, floorAt(x, z, 99))) teleport(x, z);
});

/* ---------- room label ---------- */
const roomEl = document.getElementById('room');
let lastRoom = '';
function roomId() {
  for (const r of data.rooms) if (player.x >= r.r[0] && player.x <= r.r[2] && player.z >= r.r[1] && player.z <= r.r[3]) return r.id;
  return null;
}
/* ---------- per-room visibility ---------- */
// scene.json "vis": room id -> the web groups that can be seen from anywhere inside that room (ray-cast offline
// from a grid of eye positions, looking through glass and mirrors). The rest is skipped, so a bedroom no longer
// draws the whole apartment behind its walls. Groups missing from "visGroups" (glass, curtains, plants) are always
// drawn; outside every room (doorways) and while flying between views, everything is drawn.
const VIS = data.vis || null, VIS_GROUPS = new Set(data.visGroups || []);
let visKey;
// the floor reflection only needs what is close: the groups that fill a real share of the view from this room
const VIS_NEAR = data.visNear || null;
function planarUpdate(rid) {
  const near = VIS_NEAR && rid && !flyTo && VIS_NEAR[rid];
  const off = [];
  if (near) for (const [name, root] of Object.entries(groupRoots)) if (VIS_GROUPS.has(name) && root.visible && !near.includes(name)) { root.visible = false; off.push(root); }
  planar.update(scene, camera);
  for (const r of off) r.visible = true;
}
function applyVis(rid) {
  if (!VIS) return;
  const list = rid && !flyTo ? VIS[rid] : null;
  const key = list ? rid : '*';
  if (key === visKey) return;
  visKey = key;
  const on = list ? new Set(list) : null;
  for (const [name, root] of Object.entries(groupRoots)) if (VIS_GROUPS.has(name)) root.visible = !on || on.has(name);
}
function roomName() {
  for (const r of data.rooms) if (player.x >= r.r[0] && player.x <= r.r[2] && player.z >= r.r[1] && player.z <= r.r[3]) return r.label;
  return '';
}

/* ---------- loop ---------- */
const clock = new THREE.Clock();
const fwd = new THREE.Vector3(), right = new THREE.Vector3();
let bob = 0;
renderer.setAnimationLoop(() => {
  const raw = clock.getDelta(), dt = Math.min(raw, 0.1);
  if (started) adaptRes(raw);
  if (water) water.update(dt);
  causticT.value += dt * 0.55;
  if (flyTo) {
    flyTo.t = Math.min(1, flyTo.t + dt / 0.9);
    const k = flyTo.t < .5 ? 2 * flyTo.t * flyTo.t : 1 - Math.pow(-2 * flyTo.t + 2, 2) / 2;
    player.lerpVectors(flyTo.from, flyTo.to, k); yaw = flyTo.y0 + (flyTo.y1 - flyTo.y0) * k; pitch *= 1 - k * 0.2;
    if (flyTo.t >= 1) { feet = flyTo.f; flyTo = null; }
  } else if (started) {
    let mxv = 0, mzv = 0;
    if (keys.KeyW || keys.ArrowUp) mzv += 1;
    if (keys.KeyS || keys.ArrowDown) mzv -= 1;
    if (keys.KeyD || keys.ArrowRight) mxv += 1;
    if (keys.KeyA || keys.ArrowLeft) mxv -= 1;
    mxv += joyV.x; mzv -= joyV.y;
    const len = Math.hypot(mxv, mzv);
    if (len > 0.05) {
      const sp = (keys.ShiftLeft || keys.ShiftRight ? 2.6 : 1.45) * dt / Math.max(1, len);
      fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw)); right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      tryMove((fwd.x * mzv + right.x * mxv) * sp, (fwd.z * mzv + right.z * mxv) * sp);
      bob += dt * 7 * Math.min(1, len);
    }
    player.y += (feet + EYE - player.y) * Math.min(1, dt * 12);
  }
  camera.position.set(player.x, player.y + Math.sin(bob) * 0.012, player.z);
  camera.rotation.set(pitch, yaw, 0);
  const rn = roomName(); if (rn !== lastRoom) { lastRoom = rn; roomEl.textContent = L(rn) || TYPE_LABEL; }
  const rid = roomId(), prid = probeRoom(rid); if (prid) setProbe(probeFor(prid));
  stepProbeFade(dt);
  applyVis(rid);
  drawMap();
  if (planar) planarUpdate(rid);
  if (post) post.render(scene, camera); else renderer.render(scene, camera);
});


/* ---------- adaptive resolution ---------- */
// Keeps turning smooth on slower GPUs: while frames run long, render at a lower pixel ratio (the post pass and
// its MSAA target follow it); after a few seconds of clear headroom, step back up. At most one step per second.
const PR_MAX = renderer.getPixelRatio(), PR_MIN = Math.min(PR_MAX, isTouch ? 0.75 : 1);
let prFrames = 0, prSlow = 0, prFast = 0, prCalm = 0;
function adaptRes(raw) {
  if (raw > 0.25) return;                      // tab switch or a one-off stall, not steady load
  prFrames++;
  if (raw > 1 / 40) prSlow++; else if (raw < 1 / 55) prFast++;
  if (prFrames < 60) return;
  const pr = renderer.getPixelRatio(); let next = pr;
  prCalm = prFast > 56 ? prCalm + 1 : 0;
  if (prSlow > 30) next = Math.max(PR_MIN, pr - 0.25);
  else if (prCalm >= 3) next = Math.min(PR_MAX, pr + 0.25);
  if (next !== pr) { renderer.setPixelRatio(next); resize(); prCalm = 0; }
  prFrames = prSlow = prFast = 0;
}

/* ---------- warm-up ---------- */
// three.js uploads a mesh or texture and compiles its shader the first time it comes into view, so the first look
// in a new direction used to stall. Do all of it now, behind the loading screen, with the entrance probe already
// applied (a reflective material's shader changes once it gets an environment map).
await new Promise(res => { setTimeout(res, 8000); setProbe(probeFor(roomId()), res); });
{
  const culled = [];
  scene.traverse(o => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
  camera.position.copy(player); camera.rotation.set(pitch, yaw, 0); camera.updateMatrixWorld();
  if (planar) planar.update(scene, camera);
  if (post) post.render(scene, camera); else renderer.render(scene, camera);
  for (const o of culled) o.frustumCulled = true;
}
pct.textContent = T('ready'); bar.style.width = '100%'; go.classList.add('ready');
