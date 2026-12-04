/* "Model-house" look for the baked tours, with no extra assets:
 *  - hdrProbe(): the room probes are LDR JPEGs, so window and downlight reflections clip at 1.0 and glossy floors
 *    look matte. An inverse tone curve lifts only the near-white part of the probe into HDR before it is
 *    prefiltered, so polished stone, lacquer and glass get bright, photographic highlights.
 *  - Post: the scene renders into an MSAA half-float target. A final pass adds a soft bloom on the brightest
 *    pixels (LED coves, lamps, sky, specular hits) and a gentle photographic grade (highlight roll-off,
 *    contrast, saturation, vignette).
 * Self-contained (no three/examples postprocessing), so it runs from the same vendored three build. */
import * as THREE from 'three';

const FS_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const quadGeo = new THREE.PlaneGeometry(2, 2);
function pass(frag, uniforms) {
  const m = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
  const mesh = new THREE.Mesh(quadGeo, m); mesh.frustumCulled = false;
  const sc = new THREE.Scene(); sc.add(mesh);
  return { m, sc };
}
const CAM = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/* ---------- LDR probe -> HDR environment ---------- */
const EXPAND = pass(`
uniform sampler2D tMap; uniform float uGain; varying vec2 vUv;
vec3 s2l(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec3 s = texture2D(tMap, vUv).rgb;
  vec3 c = s2l(s);
  float l = max(max(s.r, s.g), s.b);                   // sRGB peak: windows, sky and lamps sit at the top
  float k = smoothstep(0.80, 1.0, l);
  gl_FragColor = vec4(c * (1.0 + uGain * k * k), 1.0);
}`, { tMap: { value: null }, uGain: { value: 5.0 } });

export function hdrProbe(renderer, pmrem, ldr, gain = 5.0) {
  const w = ldr.image.width, h = ldr.image.height;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
  ldr.colorSpace = THREE.NoColorSpace;          // decoded by hand in the shader
  EXPAND.m.uniforms.tMap.value = ldr; EXPAND.m.uniforms.uGain.value = gain;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt); renderer.render(EXPAND.sc, CAM); renderer.setRenderTarget(prev);
  rt.texture.mapping = THREE.EquirectangularReflectionMapping;
  const env = pmrem.fromEquirectangular(rt.texture).texture;
  rt.dispose();
  return env;
}

/* ---------- probe cross-fade ---------- */
// Switching the room probe in one frame makes every glossy surface (table, chairs, chandelier, floor) jump at a
// room boundary. The reflective materials instead read one fixed PMREM-layout target, and on a room change it is
// blended texel by texel from what was on screen to the new probe. All probes share the same layout (same source
// size), so a straight mix of the two textures is a valid prefiltered environment at every step.
const MIX = pass(`
uniform sampler2D tA; uniform sampler2D tB; uniform float uT; varying vec2 vUv;
void main() { gl_FragColor = mix(texture2D(tA, vUv), texture2D(tB, vUv), uT); }`,
{ tA: { value: null }, tB: { value: null }, uT: { value: 1 } });
export function createProbeBlend(renderer) {
  let show = null, snap = null;
  const target = (w, h) => {
    const rt = new THREE.WebGLRenderTarget(w, h, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter,
      generateMipmaps: false, type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: false });
    rt.texture.mapping = THREE.CubeUVReflectionMapping; rt.texture.name = 'probe.blend';
    return rt;
  };
  function draw(dst, a, b, t) {
    MIX.m.uniforms.tA.value = a; MIX.m.uniforms.tB.value = b; MIX.m.uniforms.uT.value = t;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(dst); renderer.render(MIX.sc, CAM); renderer.setRenderTarget(prev);
  }
  return {
    get texture() { return show ? show.texture : null; },
    fits(env) { return !show || (env.image.width === show.width && env.image.height === show.height); },
    set(env) {                                   // show env as is (first probe, or no fade)
      if (!show) { show = target(env.image.width, env.image.height); snap = target(env.image.width, env.image.height); }
      draw(show, env, env, 1);
    },
    freeze() { draw(snap, show.texture, show.texture, 1); return snap.texture; },   // copy of what is on screen now
    mix(a, b, t) { draw(show, a, b, t); }
  };
}

/* ---------- post: bloom + grade ---------- */
const BRIGHT = pass(`
uniform sampler2D tMap; uniform float uThr; varying vec2 vUv;
void main() {
  vec3 c = texture2D(tMap, vUv).rgb;
  float l = max(max(c.r, c.g), c.b);
  gl_FragColor = vec4(c * smoothstep(uThr, uThr + 0.35, l), 1.0);
}`, { tMap: { value: null }, uThr: { value: 0.9 } });
// dual-filter (Kawase) down / up sampling: cheap, wide, stable bloom
const DOWN = pass(`
uniform sampler2D tMap; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec3 s = texture2D(tMap, vUv).rgb * 4.0;
  s += texture2D(tMap, vUv - uTexel).rgb; s += texture2D(tMap, vUv + uTexel).rgb;
  s += texture2D(tMap, vUv + vec2(uTexel.x, -uTexel.y)).rgb; s += texture2D(tMap, vUv - vec2(uTexel.x, -uTexel.y)).rgb;
  gl_FragColor = vec4(s / 8.0, 1.0);
}`, { tMap: { value: null }, uTexel: { value: new THREE.Vector2() } });
const UP = pass(`
uniform sampler2D tMap; uniform sampler2D tBase; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec3 s = texture2D(tMap, vUv + vec2(-uTexel.x * 2.0, 0.0)).rgb;
  s += texture2D(tMap, vUv + vec2(-uTexel.x, uTexel.y)).rgb * 2.0;
  s += texture2D(tMap, vUv + vec2(0.0, uTexel.y * 2.0)).rgb;
  s += texture2D(tMap, vUv + vec2(uTexel.x, uTexel.y)).rgb * 2.0;
  s += texture2D(tMap, vUv + vec2(uTexel.x * 2.0, 0.0)).rgb;
  s += texture2D(tMap, vUv + vec2(uTexel.x, -uTexel.y)).rgb * 2.0;
  s += texture2D(tMap, vUv + vec2(0.0, -uTexel.y * 2.0)).rgb;
  s += texture2D(tMap, vUv + vec2(-uTexel.x, -uTexel.y)).rgb * 2.0;
  gl_FragColor = vec4(s / 12.0 + texture2D(tBase, vUv).rgb, 1.0);
}`, { tMap: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() } });
const FINAL = pass(`
#define LEVELS 5
uniform sampler2D tMap; uniform sampler2D tBloom; uniform float uBloom; uniform float uExposure;
uniform float uContrast; uniform float uSat; uniform float uVignette; uniform vec2 uAspect; varying vec2 vUv;
vec3 l2s(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec3 c = texture2D(tMap, vUv).rgb * uExposure + texture2D(tBloom, vUv).rgb * (uBloom / float(LEVELS));
  // highlight roll-off: identity up to 0.8, then a soft shoulder (HDR specular stays bright, never clips hard)
  vec3 hi = max(c - 0.8, 0.0);
  c = min(c, 0.8) + hi / (1.0 + hi * 5.0);
  vec3 s = l2s(clamp(c, 0.0, 1.0));
  // contrast around mid-grey in display space + saturation
  s = clamp((s - 0.5) * uContrast + 0.5, 0.0, 1.0);
  s = smoothstep(0.0, 1.0, s) * 0.18 + s * 0.82;          // gentle filmic S-curve
  float g = dot(s, vec3(0.2126, 0.7152, 0.0722));
  s = mix(vec3(g), s, uSat);
  vec2 d = (vUv - 0.5) * uAspect;
  s *= 1.0 - uVignette * smoothstep(0.35, 1.0, dot(d, d) * 2.2);
  gl_FragColor = vec4(clamp(s, 0.0, 1.0), 1.0);
}`, { tMap: { value: null }, tBloom: { value: null }, uBloom: { value: 0.16 }, uExposure: { value: 1.0 },
  uContrast: { value: 1.05 }, uSat: { value: 1.06 }, uVignette: { value: 0.14 }, uAspect: { value: new THREE.Vector2(1, 1) } });

export function createPost(renderer, opts = {}) {
  const levels = opts.levels ?? 5;
  const HF = { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false };
  const main = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace, samples: opts.samples ?? 4 });
  const chain = Array.from({ length: levels }, () => new THREE.WebGLRenderTarget(1, 1, HF));
  const ups = Array.from({ length: levels - 1 }, () => new THREE.WebGLRenderTarget(1, 1, HF));
  const bright = new THREE.WebGLRenderTarget(1, 1, HF);
  if (opts.bloom !== undefined) FINAL.m.uniforms.uBloom.value = opts.bloom;
  function setSize(w, h) {
    main.setSize(w, h);
    let bw = Math.max(1, w >> 1), bh = Math.max(1, h >> 1);
    bright.setSize(bw, bh);
    chain.forEach((rt, i) => { bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1); rt.setSize(bw, bh); if (ups[i]) ups[i].setSize(bw, bh); });
    FINAL.m.uniforms.uAspect.value.set(w / Math.max(w, h), h / Math.max(w, h));
  }
  function run(p, src, dst) {
    p.m.uniforms.tMap.value = src.texture;
    if (p.m.uniforms.uTexel) p.m.uniforms.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
    renderer.setRenderTarget(dst); renderer.render(p.sc, CAM);
  }
  function render(scene, camera) {
    renderer.setRenderTarget(main); renderer.render(scene, camera);
    run(BRIGHT, main, bright);
    run(DOWN, bright, chain[0]);
    for (let i = 1; i < levels; i++) run(DOWN, chain[i - 1], chain[i]);
    let cur = chain[levels - 1];
    for (let i = levels - 2; i >= 0; i--) { UP.m.uniforms.tBase.value = chain[i].texture; run(UP, cur, ups[i]); cur = ups[i]; }
    FINAL.m.uniforms.tMap.value = main.texture; FINAL.m.uniforms.tBloom.value = cur.texture;
    renderer.setRenderTarget(null); renderer.render(FINAL.sc, CAM);
  }
  return { setSize, render, uniforms: FINAL.m.uniforms };
}

/* ---------- planar floor reflections ----------
 * Polished porcelain / marble floors are the strongest "model house" cue: windows, cove light, furniture legs and
 * the far wall mirrored in the floor. A box-projected probe cannot place those correctly, so the floor plane gets a
 * real planar reflection (scene rendered from the mirrored camera at half resolution, blurred through its mips by
 * roughness). The baked floor colour is darkened by the same Fresnel amount, so dark furniture reads as a
 * reflection instead of a flat brightening. */
export function createPlanar(renderer, opts = {}) {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace,
    generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
  const cam = new THREE.PerspectiveCamera();
  const h = opts.height ?? 0.0;
  const N = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(0, h, 0);
  const clip = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(h + 0.006));
  const uniforms = { tRefl: { value: rt.texture }, uTexMat: { value: new THREE.Matrix4() } };
  const v = new THREE.Vector3(), t = new THREE.Vector3(), look = new THREE.Vector3(), rot = new THREE.Matrix4();
  const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  let hidden = [];
  function setSize(w, hh) { rt.setSize(Math.max(1, w >> 1), Math.max(1, hh >> 1)); }
  function update(scene, camera) {
    camera.updateMatrixWorld();
    v.setFromMatrixPosition(camera.matrixWorld);
    rot.extractRotation(camera.matrixWorld);
    look.set(0, 0, -1).applyMatrix4(rot).add(v);
    // mirror the camera position and its target through the floor plane (as three's Reflector does)
    const view = P.clone().sub(v).reflect(N).negate().add(P);
    t.copy(P).sub(look).reflect(N).negate().add(P);
    cam.position.copy(view);
    cam.up.set(0, 1, 0).applyMatrix4(rot).reflect(N);
    cam.lookAt(t);
    cam.near = camera.near; cam.far = camera.far; cam.fov = camera.fov; cam.aspect = camera.aspect;
    cam.updateMatrixWorld(); cam.projectionMatrix.copy(camera.projectionMatrix);
    uniforms.uTexMat.value.copy(bias).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    const prevClip = renderer.clippingPlanes, prevRT = renderer.getRenderTarget();
    for (const o of hidden) o.visible = false;
    renderer.clippingPlanes = [clip];
    renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam);
    renderer.clippingPlanes = prevClip; renderer.setRenderTarget(prevRT);
    for (const o of hidden) o.visible = true;
  }
  // inject into a MeshBasicMaterial whose map is the baked floor (k: reflection strength, f0: base reflectance,
  // lod: blur in mip levels of the half-res reflection)
  function apply(mat, k = 0.55, f0 = 0.06, lod = 1.6) {
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, uniforms, { uK: { value: k }, uF0: { value: f0 }, uLod: { value: lod }, uH: { value: h } });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlWP;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvPlWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
uniform sampler2D tRefl; uniform mat4 uTexMat; uniform float uK; uniform float uF0; uniform float uLod; uniform float uH; varying vec3 vPlWP;`)
        .replace('#include <opaque_fragment>', `{
  vec4 pc = uTexMat * vec4(vPlWP, 1.0);
  vec2 ruv = clamp(pc.xy / pc.w, 0.001, 0.999);
  vec3 r = textureLod(tRefl, ruv, uLod).rgb;
  float pk = max(max(r.r, r.g), r.b);
  r *= 1.0 + 3.0 * smoothstep(0.82, 1.0, pk);              // windows / coves / lamps reflect as highlights
  vec3 V = normalize(cameraPosition - vPlWP);
  float F = uF0 + (1.0 - uF0) * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);
  // only the floor plane itself (same material can also clad walls / skirtings)
  vec3 fn = normalize(cross(dFdx(vPlWP), dFdy(vPlWP)));
  float onFloor = step(0.95, abs(fn.y)) * (1.0 - smoothstep(0.03, 0.06, abs(vPlWP.y - uH)));
  float w = clamp(F * uK * 2.2, 0.0, 0.85) * onFloor;
  outgoingLight = outgoingLight * (1.0 - w * 0.6) + r * w;
}
#include <opaque_fragment>`);
    };
    mat.customProgramCacheKey = () => 'tcplanar' + k + '_' + lod;
  }
  return { setSize, update, apply, hide(objs) { hidden = objs; }, texture: rt.texture };
}
