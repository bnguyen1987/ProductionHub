// Plant Floor: the Ontario floor layout in 3D. Every machine can be clicked to see its specs.
// Positions are measured from the Plant Floor Layout drawing (pixels), then scaled into the world:
// 10 px on the drawing = 1 unit (about 0.7 m). The drawing's x runs west→east, y runs north→south.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { RoomEnvironment } from '../vendor/RoomEnvironment.js';
import { EffectComposer } from '../vendor/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from '../vendor/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from '../vendor/jsm/postprocessing/OutputPass.js';
import { $, $$, esc, api } from './common.js';
import { LIST, rowsOf, printSpecs } from './specs.js';

// ---------- drawing → world ----------
const SC = 0.1, OX = 556, OY = 388;
const X = (px) => (px - OX) * SC;
const Z = (py) => (py - OY) * SC;
const V = (px, py, y = 0) => new THREE.Vector3(X(px), y, Z(py));

// ---------- palette (from the drawing) ----------
const C = {
  bg: 0xe8edf4, slab: 0xd9d6cf, grid: 0xe3e7ee, wall: 0xe8e5de, line: 0x2e333d,
  blue: 0x2f5597, blueSoft: 0x7d93c0, navy: 0x1d2a4f,
  body: 0xe6e8eb, body2: 0xc9ced6, frame: 0x3a404b, roller: 0x6a717e,
  red: 0xc8302e, amber: 0xf0a020, yellow: 0xf2b70f, green: 0x2fae6a,
  kraft: 0xbb8f5c, kraft2: 0xa67b49, plate: 0x8f9bb3, wood: 0xa98257,
}; // real-world paint: industrial blue, safety yellow, kraft board

// ---------- shared geometry ----------
const gcache = new Map();
function rbox(w, h, d, r = 0.14, soft = false) {
  if (!soft) r = Math.min(r, 0.045); // machined parts have crisp edges
  const key = `${w.toFixed(2)}|${h.toFixed(2)}|${d.toFixed(2)}|${r}`;
  if (gcache.has(key)) return gcache.get(key);
  const b = Math.max(0.01, Math.min(r, w / 2 - 0.02, h / 2 - 0.02, d / 2 - 0.02));
  const iw = w - 2 * b, id = d - 2 * b;
  const rr = Math.max(0, Math.min(b * 0.8, iw / 2 - 0.005, id / 2 - 0.005));
  const s = new THREE.Shape();
  const x0 = -iw / 2, y0 = -id / 2;
  if (rr > 0.01) {
    s.moveTo(x0 + rr, y0); s.lineTo(x0 + iw - rr, y0); s.quadraticCurveTo(x0 + iw, y0, x0 + iw, y0 + rr);
    s.lineTo(x0 + iw, y0 + id - rr); s.quadraticCurveTo(x0 + iw, y0 + id, x0 + iw - rr, y0 + id);
    s.lineTo(x0 + rr, y0 + id); s.quadraticCurveTo(x0, y0 + id, x0, y0 + id - rr);
    s.lineTo(x0, y0 + rr); s.quadraticCurveTo(x0, y0, x0 + rr, y0);
  } else { s.moveTo(x0, y0); s.lineTo(x0 + iw, y0); s.lineTo(x0 + iw, y0 + id); s.lineTo(x0, y0 + id); s.lineTo(x0, y0); }
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, h - 2 * b), bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2, curveSegments: 2 });
  g.rotateX(-Math.PI / 2);
  g.center();
  gcache.set(key, g);
  return g;
}
function cylG(r, h, seg = 14) {
  seg = Math.max(seg, Math.min(32, Math.round(seg * 1.6)));
  const key = `c${r}|${h}|${seg}`;
  if (!gcache.has(key)) gcache.set(key, new THREE.CylinderGeometry(r, r, h, seg));
  return gcache.get(key);
}
function boxG(w, h, d) { // plain box (cheap: for small parts)
  const key = `b${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
  if (!gcache.has(key)) gcache.set(key, new THREE.BoxGeometry(w, h, d));
  return gcache.get(key);
}
const mcache = new Map();
// cache key for material options: textures by id (JSON.stringify of a texture would encode its whole image)
const matKey = (o) => Object.keys(o).map((k) => { const v = o[k]; return k + ':' + (v && v.isTexture ? 'tex:' + v.uuid : v && typeof v === 'object' ? JSON.stringify(v) : String(v)); }).join('|');
function smat(color, extra = {}) { // shared (scenery) material
  const key = color + matKey(extra);
  if (!mcache.has(key)) mcache.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.78, metalness: 0.04, ...(KRAFT.has(color) && !extra.map ? { map: boardTex(), roughness: 0.9 } : {}), ...extra }));
  return mcache.get(key);
}
function mesh(geo, material, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true;
  return m;
}

// conveyor top: dark rollers stripe, scrolled to look like it is running
let stripeTex = null, beltTex = null;
function stripes() {
  if (stripeTex) return stripeTex;
  const c = document.createElement('canvas'); c.width = 64; c.height = 8;
  const x = c.getContext('2d');
  x.fillStyle = '#9aa0ab'; x.fillRect(0, 0, 64, 8);
  x.fillStyle = '#4a505b'; for (let i = 0; i < 64; i += 16) x.fillRect(i, 0, 7, 8);
  stripeTex = new THREE.CanvasTexture(c); stripeTex.wrapS = stripeTex.wrapT = THREE.RepeatWrapping; stripeTex.colorSpace = THREE.SRGBColorSpace;
  return stripeTex;
}
function belt() {
  if (beltTex) return beltTex;
  const c = document.createElement('canvas'); c.width = 64; c.height = 8;
  const x = c.getContext('2d');
  x.fillStyle = '#3d434e'; x.fillRect(0, 0, 64, 8);
  x.fillStyle = '#5c6370'; for (let i = 0; i < 64; i += 8) x.fillRect(i, 0, 2, 8);
  beltTex = new THREE.CanvasTexture(c); beltTex.wrapS = beltTex.wrapT = THREE.RepeatWrapping; beltTex.colorSpace = THREE.SRGBColorSpace;
  return beltTex;
}
// ---------- photo textures, drawn in code (no downloads) ----------
const texCache = new Map();
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function canvasTex(key, size, draw, srgb = true) {
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size, rng([...key].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7)));
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t); return t;
}
// per-pixel grain around a base color
function grain(x, S, r, [R, G, B], amp, mono = true) {
  const im = x.getImageData(0, 0, S, S), d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * 2 * amp, n2 = mono ? n : (r() - 0.5) * 2 * amp;
    d[i] = Math.max(0, Math.min(255, R + n)); d[i + 1] = Math.max(0, Math.min(255, G + n2)); d[i + 2] = Math.max(0, Math.min(255, B + (mono ? n : n * 0.5))); d[i + 3] = 255;
  }
  x.putImageData(im, 0, 0);
}
function blotches(x, S, r, n, rgb, aMax, rMin, rMax) {
  for (let i = 0; i < n; i++) {
    const cx = r() * S, cy = r() * S, rad = rMin + r() * (rMax - rMin), a = r() * aMax;
    for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) { // wrap so the tile repeats without seams
      const gr = x.createRadialGradient(cx + ox, cy + oy, 0, cx + ox, cy + oy, rad);
      gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
      x.fillStyle = gr; x.fillRect(cx + ox - rad, cy + oy - rad, rad * 2, rad * 2);
    }
  }
}
// sealed concrete floor: grain, stains, tire marks, saw-cut joints on the tile edges (one tile = 8 units)
const concreteTex = () => canvasTex('concrete', 1024, (x, S, r) => {
  grain(x, S, r, [192, 191, 186], 9);
  blotches(x, S, r, 70, '120,118,112', 0.14, 30, 180);
  blotches(x, S, r, 40, '235,234,230', 0.18, 20, 120);
  blotches(x, S, r, 18, '90,80,60', 0.08, 10, 40); // oil / glue spots
  x.lineCap = 'round';
  for (let i = 0; i < 14; i++) { // forklift tire marks
    x.strokeStyle = `rgba(55,55,58,${0.012 + r() * 0.025})`; x.lineWidth = 8 + r() * 10;
    const a = r() * S, b = r() * S; x.beginPath(); x.moveTo(a, b); x.bezierCurveTo(a + (r() - 0.5) * 600, b + (r() - 0.5) * 600, a + (r() - 0.5) * 600, b + (r() - 0.5) * 600, a + (r() - 0.5) * 900, b + (r() - 0.5) * 900); x.stroke();
  }
  for (let i = 0; i < 5; i++) { // hairline cracks
    x.strokeStyle = 'rgba(80,78,74,0.35)'; x.lineWidth = 1; x.beginPath(); let px = r() * S, py = r() * S; x.moveTo(px, py);
    for (let k = 0; k < 12; k++) { px += (r() - 0.5) * 40; py += (r() - 0.3) * 30; x.lineTo(px, py); } x.stroke();
  }
  x.fillStyle = 'rgba(95,94,90,0.75)'; x.fillRect(0, 0, S, 3); x.fillRect(0, 0, 3, S); // joints
});
const asphaltTex = () => canvasTex('asphalt', 512, (x, S, r) => {
  grain(x, S, r, [92, 95, 100], 22);
  for (let i = 0; i < 2600; i++) { x.fillStyle = `rgba(${r() < 0.5 ? '170,170,165' : '40,42,46'},${0.3 + r() * 0.4})`; x.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2); }
  blotches(x, S, r, 30, '50,52,56', 0.18, 20, 110);
  blotches(x, S, r, 14, '140,140,138', 0.1, 30, 90);
});
const grassTex = () => canvasTex('grass', 512, (x, S, r) => {
  grain(x, S, r, [96, 146, 64], 18, false);
  blotches(x, S, r, 40, '70,110,40', 0.25, 20, 90);
  blotches(x, S, r, 30, '150,170,80', 0.18, 20, 70);
  for (let i = 0; i < 5000; i++) { const px = r() * S, py = r() * S; x.strokeStyle = `rgba(${r() < 0.5 ? '60,105,40' : '140,190,90'},0.55)`; x.lineWidth = 1; x.beginPath(); x.moveTo(px, py); x.lineTo(px + (r() - 0.5) * 3, py - 3 - r() * 5); x.stroke(); }
});
// corrugated board: kraft fibers, faint flute lines; multiplies the kraft color
const boardTex = () => canvasTex('board', 256, (x, S, r) => {
  grain(x, S, r, [236, 226, 212], 10, false);
  for (let i = 0; i < S; i += 6) { x.fillStyle = `rgba(150,120,80,${0.05 + r() * 0.04})`; x.fillRect(0, i, S, 2); }
  for (let i = 0; i < 400; i++) { x.strokeStyle = `rgba(120,90,55,${0.08 + r() * 0.12})`; x.lineWidth = 0.7; x.beginPath(); const a = r() * S, b = r() * S; x.moveTo(a, b); x.lineTo(a + (r() - 0.5) * 14, b + (r() - 0.5) * 3); x.stroke(); }
  blotches(x, S, r, 10, '140,105,60', 0.12, 10, 50);
  x.fillStyle = 'rgba(215,190,140,0.55)'; x.fillRect(S * 0.44, 0, S * 0.12, S); // packing tape
});
const leafTex = () => canvasTex('leaf', 256, (x, S, r) => {
  grain(x, S, r, [225, 232, 215], 22, false);
  for (let i = 0; i < 700; i++) { x.fillStyle = `rgba(${r() < 0.5 ? '60,80,40' : '255,255,230'},${0.15 + r() * 0.25})`; const a = r() * S, b = r() * S; x.beginPath(); x.ellipse(a, b, 2 + r() * 3, 1 + r() * 2, r() * 3, 0, Math.PI * 2); x.fill(); }
});
// plywood cutting die: wood grain, steel rule (a box layout), rubber strips along the rules
const dieTex = (k) => canvasTex('die' + k, 256, (x, S, r) => {
  grain(x, S, r, [214, 186, 140], 10, false);
  for (let i = 0; i < 40; i++) { x.strokeStyle = `rgba(150,110,60,${0.1 + r() * 0.15})`; x.lineWidth = 1 + r() * 2; x.beginPath(); const y0 = r() * S; x.moveTo(0, y0); x.bezierCurveTo(S / 3, y0 + (r() - 0.5) * 20, S * 2 / 3, y0 + (r() - 0.5) * 20, S, y0 + (r() - 0.5) * 10); x.stroke(); }
  x.strokeStyle = '#6d737c'; x.lineWidth = 2.5;
  const cols = 3 + k, w = (S - 30) / cols;
  for (let c = 0; c <= cols; c++) { x.beginPath(); x.moveTo(15 + c * w, 50); x.lineTo(15 + c * w, S - 50); x.stroke(); }
  x.strokeRect(15, 50, S - 30, S - 100); x.beginPath(); x.moveTo(15, 90); x.lineTo(S - 15, 90); x.moveTo(15, S - 90); x.lineTo(S - 15, S - 90); x.stroke();
  for (let i = 0; i < 60; i++) { x.fillStyle = r() < 0.5 ? '#d9452b' : '#f08a24'; x.fillRect(20 + r() * (S - 40), 55 + r() * (S - 110), 8, 4); }
  x.fillStyle = '#ffffff'; x.fillRect(S - 70, 10, 60, 24); x.fillStyle = '#1d2a4f'; x.font = 'bold 16px Arial'; x.fillText('D-' + (2210 + k * 37), S - 66, 28);
});
// flexo plate: translucent polymer with raised artwork (text + a logo) on a clear carrier
const plateTex = (k) => canvasTex('plate' + k, 256, (x, S, r) => {
  x.fillStyle = '#e8eef2'; x.fillRect(0, 0, S, S);
  const col = ['#c9884a', '#5e8f86', '#8a6aa8', '#c99a3c'][k];
  x.fillStyle = col; x.globalAlpha = 0.85; x.fillRect(18, 18, S - 36, S - 36); x.globalAlpha = 1;
  x.fillStyle = 'rgba(40,30,20,0.55)'; x.font = 'bold 34px Arial'; x.textAlign = 'center';
  x.save(); x.scale(-1, 1); x.fillText(['FRAGILE', 'THIS SIDE UP', 'ORGANIC', 'KEEP DRY'][k], -S / 2, S * 0.4); x.restore(); // plates are mirror-image
  x.beginPath(); x.arc(S / 2, S * 0.66, 36, 0, Math.PI * 2); x.fill();
  x.fillStyle = 'rgba(255,255,255,0.35)'; x.fillRect(30, S - 40, S - 60, 8);
});
const rackLabelTex = (k) => canvasTex('rl' + k, 128, (x, S, r) => {
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, S, S); x.fillStyle = '#111'; x.font = 'bold 40px Arial'; x.textAlign = 'center';
  x.fillText(String.fromCharCode(65 + Math.floor(k / 8)) + '-' + String((k % 8) + 1).padStart(2, '0'), S / 2, 46);
  for (let i = 8; i < S - 8; i += 3) if (r() > 0.4) x.fillRect(i, 64, 2 + (r() > 0.6 ? 1 : 0), 52);
});
const KRAFT = new Set([0xbb8f5c, 0xa67b49]);
// worn paint: near-white with fine grain and faint smudges; multiplies every painted color
const grimeTex = () => canvasTex('grime', 512, (x, S, r) => {
  grain(x, S, r, [246, 246, 244], 8);
  blotches(x, S, r, 50, '150,148,140', 0.12, 10, 70);
  for (let i = 0; i < 90; i++) { x.strokeStyle = `rgba(110,110,105,${0.05 + r() * 0.1})`; x.lineWidth = 0.6 + r(); x.beginPath(); const a = r() * S, b = r() * S; x.moveTo(a, b); x.lineTo(a + (r() - 0.5) * 60, b + (r() - 0.5) * 8); x.stroke(); } // scuffs
});
// a plane's UVs in world units (so a texture tiles at the same size on every plane)
function worldUV(geo, size) { const p = geo.attributes.position, uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / size, p.getY(i) / size); uv.needsUpdate = true; return geo; }

// operator screen (HMI): dark blue with a few bars and numbers
let hmiTex = null;
function hmi() {
  if (hmiTex) return hmiTex;
  const c = document.createElement('canvas'); c.width = 128; c.height = 80;
  const x = c.getContext('2d');
  x.fillStyle = '#10204a'; x.fillRect(0, 0, 128, 80);
  x.fillStyle = '#2b45d6'; x.fillRect(0, 0, 128, 12);
  x.fillStyle = '#e8eefc'; x.font = 'bold 9px sans-serif'; x.fillText('RUN  12,480 / hr', 6, 9);
  [['#2fc28a', 70], ['#f4a522', 46], ['#6f82ea', 88]].forEach(([col, w], i) => { x.fillStyle = '#22325f'; x.fillRect(8, 22 + i * 16, 112, 9); x.fillStyle = col; x.fillRect(8, 22 + i * 16, w, 9); });
  x.fillStyle = '#e0383a'; x.fillRect(100, 66, 20, 9); x.fillStyle = '#2fc28a'; x.fillRect(74, 66, 20, 9);
  hmiTex = new THREE.CanvasTexture(c); hmiTex.colorSpace = THREE.SRGBColorSpace;
  return hmiTex;
}
// hazard stripes (yellow / black) for the floor at feed ends and on guards
let hazTex = null;
function hazard() {
  if (hazTex) return hazTex;
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const x = c.getContext('2d'); x.fillStyle = '#ffc93c'; x.fillRect(0, 0, 32, 32); x.fillStyle = '#2e333d';
  for (let i = -32; i < 64; i += 16) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + 8, 0); x.lineTo(i + 8 - 32, 32); x.lineTo(i - 32, 32); x.fill(); }
  hazTex = new THREE.CanvasTexture(c); hazTex.wrapS = hazTex.wrapT = THREE.RepeatWrapping; hazTex.colorSpace = THREE.SRGBColorSpace;
  return hazTex;
}
const D = (o) => { o.userData.dyn = true; return o; }; // marks a part that moves (never merged)
// Bake every still mesh under `root` into as few meshes as possible (one draw call per material group).
// Plain-colored parts share one vertex-colored mesh; textured / glowing / see-through parts merge by material.
function bake(root, extraMats) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const dynUp = (o) => { for (let p = o; p && p !== root; p = p.parent) if (p.userData.dyn) return true; return false; };
  const dynDown = (o) => { let d = false; o.traverse((c) => { if (c.userData.dyn) d = true; }); return d; };
  const buckets = new Map(), victims = [];
  root.traverse((o) => {
    if (!o.isMesh || o === root || dynUp(o) || o.children.some(dynDown)) return;
    const add = (m, range) => {
      const plain = (o.userData.merged && m.vertexColors) || (!m.map && !m.transparent && !m.userData.keep && !(m.emissiveIntensity > 0 && m.emissive && m.emissive.getHex())); // an already-merged part merges again
      const key = plain ? 'plain' : m.uuid;
      if (!buckets.has(key)) buckets.set(key, { mat: m, plain, parts: [] });
      buckets.get(key).parts.push({ o, m, range });
    };
    if (Array.isArray(o.material)) { // multi-material box (sheet stacks: side + top): merge each face group with its material
      if (!o.geometry.groups.length) return;
      o.geometry.groups.forEach((gr) => add(o.material[gr.materialIndex], gr));
      o.userData.multi = true;
    } else add(o.material, null);
    victims.push(o);
  });
  const rel = new THREE.Matrix4();
  for (const { mat, plain, parts } of buckets.values()) {
    if (parts.length < 2 && !plain && !parts[0].o.userData.multi) { continue; }
    const pos = [], nor = [], uvs = [], col = [];
    for (const { o, m, range } of parts) {
      let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      rel.multiplyMatrices(inv, o.matrixWorld); g.applyMatrix4(rel);
      const s0 = range ? range.start : 0, n = range ? Math.min(range.count, g.attributes.position.count - s0) : g.attributes.position.count;
      const sl = (attr, k) => attr ? attr.array.slice(s0 * k, (s0 + n) * k) : new Float32Array(n * k);
      pos.push(sl(g.attributes.position, 3)); nor.push(sl(g.attributes.normal, 3)); uvs.push(sl(g.attributes.uv, 2));
      if (plain) {
        if (g.attributes.color && g.attributes.color.itemSize === 3) col.push(sl(g.attributes.color, 3)); // already baked (e.g. a person)
        else { const c = m.color, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } col.push(a); }
      }
      g.dispose();
    }
    const cat = (arrs) => { const out = new Float32Array(arrs.reduce((a, b) => a + b.length, 0)); let k = 0; for (const a of arrs) { out.set(a, k); k += a.length; } return out; };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(cat(pos), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(cat(nor), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(cat(uvs), 2));
    let material = mat;
    if (plain) { geo.setAttribute('color', new THREE.BufferAttribute(cat(col), 3)); material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.08, map: grimeTex(), roughnessMap: grimeTex() }); if (extraMats) extraMats.push(material); }
    const merged = new THREE.Mesh(geo, material);
    merged.castShadow = parts.some((p) => p.o.castShadow); merged.receiveShadow = true; merged.userData.merged = true;
    root.add(merged);
    parts.forEach((p) => { p.o.userData.gone = (p.o.userData.gone || 0) + 1; });
  }
  victims.forEach((o) => { if (o.userData.gone && (!o.userData.multi || o.userData.gone >= o.geometry.groups.length) && o.parent) o.parent.remove(o); });
}

const stripMats = new Map();
function stripPlane(len, w, tex, period = 0.5) {
  const g = new THREE.PlaneGeometry(len, w);
  g.rotateX(-Math.PI / 2);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (len / period), uv.getY(i));
  if (!stripMats.has(tex)) stripMats.set(tex, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }));
  return new THREE.Mesh(g, stripMats.get(tex));
}

// rounded open/closed path through drawing points (corners rounded with radius r in world units)
function roundedPath(ptsPx, r = 1.2, closed = false) {
  const p = ptsPx.map(([a, b]) => V(a, b));
  const path = new THREE.CurvePath();
  const n = p.length;
  const corner = (i) => {
    const prev = p[(i - 1 + n) % n], cur = p[i], next = p[(i + 1) % n];
    const a = cur.clone().sub(prev), b = next.clone().sub(cur);
    const rr = Math.min(r, a.length() / 2, b.length() / 2);
    return { inP: cur.clone().sub(a.normalize().multiplyScalar(rr)), outP: cur.clone().add(b.normalize().multiplyScalar(rr)), cur };
  };
  if (closed) {
    const cs = p.map((_, i) => corner(i));
    for (let i = 0; i < n; i++) {
      const c0 = cs[i], c1 = cs[(i + 1) % n];
      path.add(new THREE.QuadraticBezierCurve3(c0.inP, c0.cur, c0.outP));
      path.add(new THREE.LineCurve3(c0.outP, c1.inP));
    }
  } else {
    let start = p[0];
    for (let i = 1; i < n - 1; i++) {
      const c = corner(i);
      path.add(new THREE.LineCurve3(start, c.inP));
      path.add(new THREE.QuadraticBezierCurve3(c.inP, c.cur, c.outP));
      start = c.outP;
    }
    path.add(new THREE.LineCurve3(start, p[n - 1]));
  }
  return path;
}

// ---------- labels ----------
function label(text, sub = '', scale = 1) {
  const c = document.createElement('canvas');
  const x = c.getContext('2d');
  const f1 = 'bold 44px Inter, system-ui, sans-serif', f2 = '600 28px Inter, system-ui, sans-serif';
  x.font = f1; const w1 = x.measureText(text).width;
  x.font = f2; const w2 = sub ? x.measureText(sub).width : 0;
  const W = Math.ceil(Math.max(w1, w2) + 48), H = sub ? 104 : 72;
  c.width = W; c.height = H;
  x.fillStyle = 'rgba(255,255,255,0.92)';
  const r = 18; x.beginPath(); x.moveTo(r, 0); x.arcTo(W, 0, W, H, r); x.arcTo(W, H, 0, H, r); x.arcTo(0, H, 0, 0, r); x.arcTo(0, 0, W, 0, r); x.fill();
  x.strokeStyle = 'rgba(43,69,214,0.35)'; x.lineWidth = 3; x.stroke();
  x.fillStyle = '#2b45d6'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = f1; x.fillText(text, W / 2, sub ? 38 : H / 2 + 2);
  if (sub) { x.font = f2; x.fillStyle = '#5a6478'; x.fillText(sub, W / 2, 78); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  const h = (sub ? 2.0 : 1.4) * scale;
  sp.scale.set(h * W / H, h, 1);
  sp.renderOrder = 10;
  return sp;
}

// ---------- state ----------
let three = null;

export function render(view, sub) {
  view.innerHTML = `
    <div class="page-head"><h1>Plant Floor</h1><p>The Ontario plant floor in 3D. Tap a machine to see its specs.</p></div>
    <div class="floor-wrap" id="flWrap">
      <div class="fl-title">
        <div class="fl-brand">GoldenWest Packaging Group</div>
        <div class="fl-sub">Ontario Plant · Live floor view</div>
        <div class="fl-clock" id="flClock"></div>
      </div>
      <div class="floor-tools">
        <div class="fl-group">
          <button class="fl-btn" type="button" id="flLabels" aria-pressed="true" title="Show / hide machine status labels">Labels</button>
          <button class="fl-btn" type="button" id="flQuality" title="High: soft shadows and more detail (needs a good computer). Fast: smoother on phones.">Quality</button>
          <button class="fl-btn fl-photo" type="button" id="flPhoto" style="display:none" title="Photo: render this exact view with real light (ray tracing) — a picture for slides. Takes 30–90 seconds.">Photo</button>
        </div>
        <div class="fl-group fl-drills">
          <span class="fl-group-l">Drills</span>
          <button class="fl-btn drill-fire" type="button" id="flFire" title="Fire drill: everyone leaves the building and goes to the assembly point in the front lot">Fire</button>
          <button class="fl-btn drill-lock" type="button" id="flLock" title="Lockdown (active shooter): doors lock, everyone hides in the nearest room">Lockdown</button>
        </div>
      </div>
      <div class="fl-kpis" id="flKpis"></div>
      <div class="fl-chips" id="flChips"></div>
      <div class="fl-views" id="flViews" role="toolbar" aria-label="Camera views">
        <button class="fl-view on" type="button" data-view="overview">Overview</button>
        <button class="fl-view" type="button" data-view="production">Production</button>
        <button class="fl-view" type="button" data-view="shipping">Shipping & docks</button>
        <button class="fl-view" type="button" data-view="offices">Offices</button>
        <button class="fl-view" type="button" data-view="yard">Yard & lot</button>
        <button class="fl-view fl-walkbtn" type="button" id="flWalk" title="Walk around the plant as an employee">🚶 Walk</button>
        <button class="fl-view" type="button" id="flReset" title="Reset view">⟲</button>
      </div>
      <div class="fl-legend"><span><i class="st-run"></i>Running</span><span><i class="st-maint"></i>Maintenance</span><span><i class="st-stop"></i>Stopped</span><em>Drag to orbit · scroll to zoom · tap a machine</em></div>
      <div class="floor-card hidden" id="flCard" role="dialog" aria-live="polite"></div>
      <div class="fl-walkbar hidden" id="flWalkBar"><b>Walking</b><span class="fl-walkhint">W A S D / arrows to move · drag to look · Shift to run · tap a machine or person</span><button type="button" class="btn small" id="flWalkView">3rd person</button><button type="button" class="btn small" id="flWalkExit">Exit</button></div>
      <div class="fl-joy hidden" id="flJoy"><i></i></div>
      <div class="floor-banner hidden" id="flBanner" role="status" aria-live="assertive"><span id="flBannerText"></span><button class="btn small" type="button" id="flEnd">End drill</button></div>
      <div class="fl-photo-panel hidden" id="flPhotoPanel"><div><b id="flPhotoT">Preparing…</b><div class="fl-bar"><i id="flPhotoBar"></i></div><small id="flPhotoS">Drag to reframe — the picture restarts from the new view.</small></div><button class="fl-btn" type="button" id="flPhotoSave" disabled>Save image</button><button class="fl-btn" type="button" id="flPhotoExit">Close</button></div>
      <div class="floor-loading" id="flLoad"><span class="spinner"></span> Building the floor…</div>
    </div>
    <p class="note" style="margin:12px 0 0">Laid out from the Plant Floor Layout drawing. Positions are close, not surveyed. People, vehicles and machine status are a simulation for presentation, not live data.</p>`;
  $('#flQuality').addEventListener('click', () => {
    try { localStorage.setItem(HQ_KEY, highQuality() ? '0' : '1'); } catch {}
    $('#flCard')?.classList.add('hidden');
    build($('#flWrap'), '');
  });
  setTimeout(() => build($('#flWrap'), sub ? decodeURIComponent(sub) : ''), 20);
}

export function destroy() {
  if (!three) return;
  cancelAnimationFrame(three.raf);
  three.ro.disconnect();
  three.controls.dispose();
  three.cleanup.forEach((f) => f());
  three.scene.traverse((o) => {
    if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); }
    if (o.geometry && !gcacheHas(o.geometry)) o.geometry.dispose();
  });
  if (three.scene.environment) three.scene.environment.dispose();
  if (three.composer) { three.composer.passes.forEach((p) => p.dispose && p.dispose()); three.composer.dispose(); }
  three.renderer.dispose();
  three.renderer.domElement.remove();
  three = null;
  texCache.forEach((t) => t.dispose()); texCache.clear(); mcache.clear(); stripMats.clear(); stripeTex = null; beltTex = null; hmiTex = null; hazTex = null; carPlateMat = null; cpCache.clear();
}
const gcacheHas = (g) => { for (const v of gcache.values()) if (v === g) return true; return false; };

// High quality (ambient occlusion, big shadow map) by default on computers; phones and tablets start on Fast
const HQ_KEY = 'gwprod_floor_hq';
const three_pending = [];
function highQuality() {
  try { const v = localStorage.getItem(HQ_KEY); if (v) return v === '1'; } catch {}
  return matchMedia('(pointer: fine)').matches && innerWidth > 900;
}
function build(wrap, focusId) {
  if (!wrap || !wrap.isConnected) return;
  destroy();
  const hq = highQuality();
  const qb = $('#flQuality'); if (qb) qb.textContent = hq ? 'Quality: High' : 'Quality: Fast';
  const renderer = new THREE.WebGLRenderer({ antialias: !hq, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, hq ? 1.5 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // updated by the frame loop: moving shadows refresh every 2nd (High) or 3rd (Fast) frame
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;
  wrap.prepend(renderer.domElement);
  renderer.domElement.classList.add('floor-canvas');

  const scene = new THREE.Scene();
  { // studio backdrop for the model: soft light-grey gradient (replaces the sky)
    const c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d'); const gr = x.createRadialGradient(256, 200, 40, 256, 256, 420);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.65, '#f3f3f2'); gr.addColorStop(1, '#e4e4e2'); x.fillStyle = gr; x.fillRect(0, 0, 512, 512);
    const bg = new THREE.CanvasTexture(c); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg; }
  scene.fog = new THREE.Fog(0xf3f3f2, 600, 1400); // distances set again when the camera is fitted

  // soft light: a studio-room reflection map (gives metal and glass something to reflect), sky fill + one sun with soft shadows
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(renderer), 0.04);
  scene.environment = envRT.texture; pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xf4f7ff, 0xcfc6b8, 1.0));   // cool sky above, warm bounce off the floor
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.1);            // warm afternoon sun
  sun.position.set(-38, 70, 46);
  sun.castShadow = true;
  sun.shadow.mapSize.set(hq ? 4096 : 2048, hq ? 4096 : 2048); // sharper shadows on High
  Object.assign(sun.shadow.camera, { left: -64, right: 80, top: 58, bottom: -58, near: 10, far: 220 });
  sun.shadow.radius = hq ? 3 : 4; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03;
  scene.add(sun);

  // a real (perspective) lens, like a photo taken from up high
  const FOV = 24;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 2500);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.minPolarAngle = 0.15; controls.maxPolarAngle = 1.3;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = false; // the mouse wheel is handled below (steady steps toward the cursor, kept on the plant)

  const anims = [];          // (t, dt) => void
  const machines = new Map(); // id -> record
  const pickables = [];

  PEOPLE.length = 0; VEHICLES.clear(); AUDIT.pallets.length = 0; DOOR_SEGS.length = 0; NAV.grid = null; EMERG.mode = null;
  buildPlant(scene, anims);
  buildMachines(scene, anims, machines, pickables);
  const crew = buildPeople(scene, anims, machines);
  const fleet = buildForklifts(scene, anims);
  // outside is at grade (the front door is at ground level); only the truck well in front of the dock doors is sunk to dock height
  const outside = new THREE.Group(); scene.add(outside);
  buildTrucks(outside, anims);
  buildLandscape(outside, anims);
  const drill = drillController(anims, scene);
  shiftController(anims, scene);
  // ---- day and night: after sunset (Ontario, CA) the sky goes dark blue, sun → moon, and the lot and street lights come on ----
  { const hemi = scene.children.find((o) => o.isHemisphereLight), dayBg = scene.background, dayFog = scene.fog.color.clone(), nightFog = new THREE.Color(0x141b29), bg = new THREE.Color();
    const pool = canvasTex('lightpool', 128, (x, S) => { const gr = x.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2); gr.addColorStop(0, 'rgba(255,214,150,0.9)'); gr.addColorStop(0.5, 'rgba(255,200,130,0.35)'); gr.addColorStop(1, 'rgba(255,200,130,0)'); x.clearRect(0, 0, S, S); x.fillStyle = gr; x.fillRect(0, 0, S, S); });
    const pm = new THREE.MeshBasicMaterial({ map: pool, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, toneMapped: false });
    const pg = new THREE.PlaneGeometry(11, 11); pg.rotateX(-Math.PI / 2);
    const pools = new THREE.InstancedMesh(pg, pm, Math.max(1, NIGHT.lamps.length)), mtx = new THREE.Matrix4();
    NIGHT.lamps.forEach(([x, z], i) => pools.setMatrixAt(i, mtx.makeTranslation(x, -0.22, z))); pools.visible = false; pools.renderOrder = 2; pools.frustumCulled = false; scene.add(pools);
    const doy = (() => { const d = new Date(); return (d - new Date(d.getFullYear(), 0, 0)) / 864e5; })(), cw = Math.cos((2 * Math.PI * (doy - 172)) / 365);
    const rise = (6.3 - 0.62 * cw) * 60, set = (18.45 + 1.68 * cw) * 60;                          // minutes: ~6:55 / 4:45 pm in December, ~5:40 / 8:10 pm in June
    let last = -1, k0 = -1;
    anims.push((t) => {
      if (t - last < 1) return; last = t;
      const [, m] = wk(clockNow()), ss = (a, b, x) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
      const k = 1 - ss(rise - 20, rise + 25, m) + ss(set - 25, set + 20, m);                    // 0 = day, 1 = night (twilight blends)
      if (Math.abs(k - k0) < 0.01) return; k0 = k; three.night = k;
      if (hemi) { hemi.intensity = 1.0 - 0.7 * k; hemi.color.setHex(0xf4f7ff).lerp(new THREE.Color(0x8fa2d6), k); }
      sun.intensity = 2.1 - 1.75 * k; sun.color.setHex(0xfff1dc).lerp(new THREE.Color(0xa9bcff), k);
      scene.fog.color.copy(dayFog).lerp(nightFog, k);
      if (k < 0.02) scene.background = dayBg; else scene.background = bg.setHex(0xf0f0ef).lerp(nightFog, k);
      if (NIGHT.lampM) NIGHT.lampM.emissiveIntensity = 0.9 + 2.2 * k;
      pm.opacity = 0.85 * k; pools.visible = k > 0.02; renderer.toneMappingExposure = 0.98 - 0.6 * k;
    }); }
  { const tId = setTimeout(() => { if (three && three.scene === scene && !NAV.grid) buildNav(scene); }, 5000); three_pending.push(() => clearTimeout(tId)); } // map the walkways in the background so the drill buttons respond instantly

  // the reflection map lights everything a little; keep painted parts mostly lit by the sun (colors stay rich), metal reflects fully
  scene.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if ('envMapIntensity' in m) m.envMapIntensity = m.metalness > 0.5 ? 1 : m.transparent ? 0.9 : 0.35; }); });
  three = { renderer, scene, camera, controls, raf: 0, ro: null, cleanup: three_pending.splice(0), machines, view: { w: wrap.clientWidth, h: wrap.clientHeight, dirty: true } };
  // drill buttons
  const banner = $('#flBanner'), btext = $('#flBannerText');
  const setDrill = (mode) => {
    if (!mode || EMERG.mode === mode) { drill.stop(); banner.classList.add('hidden'); banner.classList.remove('fire', 'lock'); return; }
    drill.start(mode);
    banner.classList.remove('hidden', 'fire', 'lock'); banner.classList.add(mode);
    btext.textContent = mode === 'fire' ? 'FIRE DRILL — everyone out to the assembly point in the front lot (X).' : 'LOCKDOWN — doors locked, everyone hiding in the nearest room.';
  };
  $('#flFire').onclick = () => setDrill('fire'); $('#flLock').onclick = () => setDrill('lock'); $('#flEnd').onclick = () => setDrill(null);
  // ---- presentation overlay: machine status labels, live counts, clock ----
  const STATUS = (m) => (EMERG.mode || SHIFT.off || OFF.has(m.id) || LIVE.get(m.id)?.st === 'stop' ? 'stop' : LIVE.get(m.id)?.st === 'maint' ? 'maint' : 'run'); // simulated: the Isowa and the Mini FFG are switched off
  const SLBL = { run: 'Running', maint: 'Maintenance', stop: 'Stopped' };
  const chipsEl = $('#flChips'), chips = [];
  for (const m of machines.values()) {
    if (['Compressor', 'Baler'].includes(m.id)) continue;
    const el = document.createElement('div'); el.className = 'fl-chip';
    const nm = m.name.replace(/"/g, '″');
    el.innerHTML = `<i></i><b>${esc(/^\d/.test(m.id) ? '#' + m.id : nm)}</b><em class="nm">${esc(/^\d/.test(m.id) ? nm : '')}</em><span></span>`;
    el.onclick = () => select(m); chipsEl.appendChild(el);
    const at = LABEL_AT[m.id], pos = at ? new THREE.Vector3(X(at[0]), m.anchor.y, Z(at[1])) : m.anchor.clone();
    chips.push({ m, el, st: '', pos });
  }
  let labelsOn = true;
  $('#flLabels').onclick = (e) => { labelsOn = !labelsOn; e.currentTarget.setAttribute('aria-pressed', String(labelsOn)); chipsEl.style.display = labelsOn ? '' : 'none'; };
  const kpiEl = $('#flKpis'), clockEl = $('#flClock'), vtmp = new THREE.Vector3();
  let hudT = 0;
  const camKey = new Float32Array(17);
  three.hud = (tt) => {
    const W = three.view.w, H = three.view.h;
    // labels only need placing again when the camera or the canvas size changed
    const e = camera.matrixWorld.elements; let moved = three.view.dirty || camKey[16] !== (labelsOn ? 1 : 0);
    for (let i = 0; i < 16; i++) if (Math.abs(camKey[i] - e[i]) > 1e-5) { moved = true; camKey[i] = e[i]; }
    camKey[16] = labelsOn ? 1 : 0; three.view.dirty = false;
    if (labelsOn && moved) {
      const compact = zoomNow() < 1.7, placed = [];
      chipsEl.classList.toggle('compact', compact);
      // nearest labels first; a label that would overlap one already placed waits until you zoom in
      const list = chips.map((c) => { vtmp.copy(c.pos); vtmp.y += 0.6; vtmp.project(camera); return { c, x: (vtmp.x * 0.5 + 0.5) * W, y: (-vtmp.y * 0.5 + 0.5) * H, z: vtmp.z }; }).sort((a, b) => a.z - b.z);
      for (const { c, x, y, z } of list) {
        const w = compact ? 64 : 200, h = 24;
        let vis = z < 1 && x > -40 && x < W + 40 && y > 30 && y < H + 20;
        if (vis) for (const r of placed) if (Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(r.y - y) < h) { vis = false; break; }
        c.el.style.display = vis ? '' : 'none';
        if (vis) { placed.push({ x, y, w }); c.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; }
      }
    }
    if (labelsOn) for (const c of chips) {
      const st = STATUS(c.m); if (st !== c.st) { c.st = st; c.el.dataset.st = st; c.el.querySelector('span').textContent = SLBL[st]; }
    }
    if (tt - hudT < 0.5) return; hudT = tt;
    const ms = [...machines.values()].filter((m) => !['Compressor', 'Baler', 'Wrapper'].includes(m.id));
    const running = ms.filter((m) => STATUS(m) === 'run').length, onSite = PEOPLE.filter((p) => p.g.visible).length;
    const docked = [...DOCKS.values()].filter((d) => d.open > 0.5).length;
    const kHtml = [['Machines running', `${running}<small>/${ms.length}</small>`, running === ms.length ? 'ok' : running ? 'warn' : 'bad'],
      ['People on site', String(onSite), ''], ['Forklifts active', EMERG.mode ? `0<small>/${fleet.length}</small>` : SHIFT.off ? `${SHIFT.gap ? 1 : 0}<small>/${fleet.length}</small>` : `${fleet.length}<small>/${fleet.length}</small>`, ''], ['Trailers at doors', `${docked}<small>/12</small>`, '']]
      .map(([k, v, c]) => `<div class="fl-kpi ${c}"><span>${k}</span><b>${v}</b></div>`).join('');
    if (kHtml !== kpiEl._h) { kpiEl._h = kHtml; kpiEl.innerHTML = kHtml; }
    clockEl.textContent = new Date().toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + (EMERG.mode ? ' · DRILL IN PROGRESS' : SHIFT.mode === 'arrive' ? ' · Shift arriving' : SHIFT.off && SHIFT.gap ? ' · Between shifts (2nd shift starts 2:30 PM)' : SHIFT.off ? ` · Plant closed${maintOn(clockNow()) ? ' (maintenance on)' : ''} · next shift ${nextShift(clockNow())}` : ' · All systems normal');
    clockEl.classList.toggle('alert', !!EMERG.mode);
  };
  // ---- Photo mode: path-traced still of the current view (soft light, real shadows and reflections) ----
  {
    const panel = $('#flPhotoPanel'), tEl = $('#flPhotoT'), bar = $('#flPhotoBar'), sEl = $('#flPhotoS'), saveB = $('#flPhotoSave'), TARGET = 400;
    let busy = false, wantSave = false;
    const onCam = () => { if (three.photo) { three.photo.pt.pausePathTracing = false; three.photo.pt.updateCamera(); } };
    const exit = () => {
      const ph = three.photo; if (!ph) return;
      controls.removeEventListener('change', onCam);
      scene.background = ph.saved.bg; scene.environment = ph.saved.env; scene.fog = ph.saved.fog;
      ph.hidden.forEach((o) => (o.visible = true));
      try { ph.pt.dispose(); } catch {}
      ph.sky.dispose(); three.photo = null; panel.classList.add('hidden'); $('#flPhoto').setAttribute('aria-pressed', 'false'); $('#flChips').style.visibility = '';
    };
    $('#flPhotoExit').onclick = exit;
    saveB.onclick = () => { wantSave = true; };
    $('#flPhoto').onclick = async () => {
      if (three.photo) { exit(); return; } if (busy) return; busy = true;
      $('#flPhoto').setAttribute('aria-pressed', 'true');
      panel.classList.remove('hidden'); saveB.disabled = true; tEl.textContent = 'Preparing the scene for ray tracing…'; bar.style.width = '2%'; sEl.textContent = 'This takes a few seconds the first time.';
      await new Promise((r) => setTimeout(r, 60));
      try {
        if (!('backgroundRotation' in THREE.Scene.prototype)) { THREE.Scene.prototype.backgroundRotation = new THREE.Euler(); THREE.Scene.prototype.environmentRotation = new THREE.Euler(); } // fields from newer three.js that the ray tracer reads
        const { WebGLPathTracer, GradientEquirectTexture } = await import('../vendor/pathtracer.js');
        const sky = new GradientEquirectTexture(256); sky.topColor.set(0x9fc0e6); sky.bottomColor.set(0xe9e7e2); sky.exponent = 1.6; sky.update();
        const saved = { bg: scene.background, env: scene.environment, fog: scene.fog };
        const hidden = []; scene.traverse((o) => { if (o.visible && (o.isSprite || (o.material && o.material.blending === THREE.AdditiveBlending))) { o.visible = false; hidden.push(o); } });
        scene.background = sky; scene.environment = sky; scene.fog = null;
        if (!scene.backgroundRotation) scene.backgroundRotation = new THREE.Euler(); if (!scene.environmentRotation) scene.environmentRotation = new THREE.Euler(); // (newer three.js fields the ray tracer reads)
        await new Promise((r) => setTimeout(r, 30));
        // the ray tracer expects RGBA vertex colours: widen our RGB ones (once per geometry; the live view is unaffected)
        scene.traverse((o) => { const c = o.isMesh && o.geometry.attributes.color; if (c && c.itemSize === 3) { const a = new Float32Array(c.count * 4); for (let i = 0; i < c.count; i++) { a[i * 4] = c.getX(i); a[i * 4 + 1] = c.getY(i); a[i * 4 + 2] = c.getZ(i); a[i * 4 + 3] = 1; } o.geometry.setAttribute('color', new THREE.BufferAttribute(a, 4)); } });
        const pt = new WebGLPathTracer(renderer);
        pt.textureSize.set(256, 256); pt.tiles.set(3, 3); pt.renderDelay = 0; pt.minSamples = 1; pt.fadeDuration = 400; pt.bounces = 4;
        pt.setScene(scene, camera);
        $('#flChips').style.visibility = 'hidden'; $('#flCard')?.classList.add('hidden');
        controls.addEventListener('change', onCam);
        three.photo = { pt, sky, saved, hidden, tick: () => {
          pt.renderSample();
          const n = Math.floor(pt.samples), k = Math.min(1, n / TARGET);
          bar.style.width = (k * 100).toFixed(1) + '%';
          tEl.textContent = k < 1 ? `Rendering photo… ${Math.round(k * 100)}%` : 'Photo ready';
          sEl.textContent = k < 1 ? 'It sharpens as it goes. Drag to reframe — it restarts from the new view.' : 'Save it for your slides, or drag to try another angle.';
          saveB.disabled = n < 8;
          if (wantSave) { wantSave = false; renderer.domElement.toBlob((b) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'GoldenWest-Ontario-plant.png'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }, 'image/png'); }
          if (k >= 1) pt.pausePathTracing = true;
        } };
        onCam();
      } catch (e) { console.error('photo', e && e.stack); tEl.textContent = 'Photo mode is not available on this device.'; sEl.textContent = String(e.message || e).slice(0, 140); $('#flPhoto').setAttribute('aria-pressed', 'false'); }
      busy = false;
    };
    three.cleanup.push(exit);
  }
  // ---- camera views: smooth moves to set viewpoints ----
  let tw = null;
  const flyTo = (tx, tz, distK, azDeg, polDeg, dur = 1.6) => {
    const tgt = new THREE.Vector3(tx, 0, tz), A = THREE.MathUtils.degToRad(azDeg), P = THREE.MathUtils.degToRad(polDeg), d = fitDist * distK;
    tw = { t0: performance.now(), d: dur * 1000, p0: camera.position.clone(), c0: controls.target.clone(), c1: tgt, p1: new THREE.Vector3(Math.sin(P) * Math.sin(A) * d, Math.cos(P) * d, Math.sin(P) * Math.cos(A) * d).add(tgt) };
  };
  const VIEWS = {
    overview: () => { const p0 = camera.position.clone(), c0 = controls.target.clone(); fit(); const p1 = camera.position.clone(), c1 = controls.target.clone(); camera.position.copy(p0); controls.target.copy(c0); tw = { t0: performance.now(), d: 1600, p0, c0, p1, c1 }; },
    production: () => flyTo(X(480), Z(470), 0.42, 20, 48),
    shipping: () => flyTo(X(420), Z(70), 0.42, 195, 52),
    offices: () => flyTo(X(985), Z(240), 0.26, 340, 42),
    yard: () => flyTo(X(700), Z(-140), 0.55, 15, 52),
  };
  $$('#flViews [data-view]').forEach((b) => (b.onclick = () => { $$('#flViews .fl-view').forEach((x) => x.classList.toggle('on', x === b)); VIEWS[b.dataset.view](); }));
  three.tween = () => { if (!tw) return; const k0 = Math.min(1, (performance.now() - tw.t0) / tw.d), k = k0 < 0.5 ? 4 * k0 * k0 * k0 : 1 - Math.pow(-2 * k0 + 2, 3) / 2;
    camera.position.lerpVectors(tw.p0, tw.p1, k); controls.target.lerpVectors(tw.c0, tw.c1, k); if (k0 >= 1) tw = null; };
  controls.addEventListener('start', () => { tw = null; });
  three.setTw = (v) => { tw = v; };
  three.intro = !focusId;
  banner.classList.add('hidden');
  three.anims = anims; three.fleet = fleet;
  if (/[?&]debug\b/.test(location.search)) { window.__floor = three; three.THREE = THREE; three.nav = { buildNav, navPath, NAV, scene }; three.machines = machines; three.PEOPLE = PEOPLE; three.DOCKS = DOCKS; three.SHIFT = SHIFT; three.OFFICE = OFFICE; three.VEHICLES = VEHICLES; three.LIVE = LIVE; three.AUDIT = AUDIT; three.pickables = pickables; three.buildNav = () => buildNav(scene); three.NAV = NAV; three.WALK = WALK; three.buildWalk = () => buildWalkGrid(scene); three.inPlant = inPlant; three.make = { forklift, person, palletObj, truck, car }; } // for testing only
  // name tags keep about the same size on screen at any zoom
  const tags = [];
  scene.traverse((o) => { if (o.isSprite) { o.userData.base = o.scale.clone(); tags.push(o); } });
  let fitDist = 200, tagZoom = -1;
  const view = three.view; // canvas size (read once per resize, not every frame)
  const zoomNow = () => fitDist / Math.max(1, camera.position.distanceTo(controls.target));
  const sizeTags = () => {
    const z = Math.round(zoomNow() * 200) / 200;
    if (z === tagZoom) return;
    tagZoom = z;
    const k = 1.1 / Math.pow(z, 0.92);
    tags.forEach((o) => o.scale.copy(o.userData.base).multiplyScalar(k));
  };

  // ---------- High quality: ambient occlusion (soft contact shadows in every corner and under every part) ----------
  let composer = null;
  if (hq) {
    try {
      const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
      composer = new EffectComposer(renderer, rt);
      composer.addPass(new RenderPass(scene, camera));
      const ao = new GTAOPass(scene, camera, 16, 16);
      ao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 1.5, scale: 1.15, samples: 16, distanceFallOff: 1 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
      // name tags, glow halos and see-through parts don't cast ambient occlusion
      const hide = []; scene.traverse((o) => { if (o.isSprite || (o.material && !Array.isArray(o.material) && o.material.transparent)) hide.push(o); });
      const r0 = ao.render.bind(ao);
      ao.render = (...args) => { const vis = hide.map((o) => o.visible); hide.forEach((o) => (o.visible = false)); r0(...args); hide.forEach((o, i) => (o.visible = vis[i])); };
      composer.addPass(ao);
      composer.addPass(new OutputPass());
    } catch (e) { composer = null; }
  }
  three.composer = composer;

  // ---------- camera fit: a high-angle view of the whole building ----------
  const HOME = { az: THREE.MathUtils.degToRad(32), polar: THREE.MathUtils.degToRad(52) };
  function fit() {
    const w = wrap.clientWidth, h = wrap.clientHeight, aspect = w / Math.max(1, h);
    // tall screens (phones): turn the long building to run up the screen and look down a little more
    const tall = aspect < 0.9;
    const az = tall ? Math.PI / 2 : HOME.az, polar = tall ? THREE.MathUtils.degToRad(40) : HOME.polar;
    const zTop = tall ? Z(78) : Z(-252); // phones frame the building only; the yard is a zoom-out away
    const xRight = tall ? X(1078) : ROAD_X + 6;
    controls.target.set((X(35) + xRight) / 2, 0, (zTop + Z(698)) / 2);
    camera.aspect = aspect; camera.updateProjectionMatrix();
    const dir = new THREE.Vector3(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az));
    let dist = 200;
    const p = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), tH = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    for (let it = 0; it < 10; it++) { // move back / in and re-centre until the whole plant just fits
      camera.position.copy(dir).multiplyScalar(dist).add(controls.target); camera.lookAt(controls.target); camera.updateMatrixWorld();
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const x of [X(35), xRight]) for (const z of [zTop, Z(698)]) for (const y of [0, 2.5]) { p.set(x, y, z).project(camera); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
      right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);
      const hh = dist * tH, hw = hh * aspect;
      // shift the target so the plant sits in the middle (screen up is tilted: move along the ground)
      const shiftUp = up.clone().setY(0); if (shiftUp.lengthSq() > 1e-6) shiftUp.normalize().multiplyScalar(((y0 + y1) / 2) * hh / Math.max(0.3, Math.cos(polar)) * 0.6);
      controls.target.add(right.multiplyScalar(((x0 + x1) / 2) * hw)).add(shiftUp);
      dist *= Math.max((x1 - x0) / 2, (y1 - y0) / 2) / 0.96;
    }
    camera.position.copy(dir).multiplyScalar(dist).add(controls.target); camera.lookAt(controls.target);
    fitDist = dist;
    controls.minDistance = dist * 0.06; controls.maxDistance = dist * 2.2;
    scene.fog.near = dist * 3; scene.fog.far = dist * 8;
    size();
    controls.update();
  }
  function size() {
    const w = wrap.clientWidth, h = wrap.clientHeight;
    view.w = w; view.h = h; view.dirty = true;
    renderer.setSize(w, h, false);
    if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }
  fit();
  // opening shot: start high and wide, then settle into the overview
  if (three.intro && three.setTw) { const p1 = camera.position.clone(), c1 = controls.target.clone(); camera.position.copy(c1).add(p1.clone().sub(c1).multiplyScalar(1.9)).add(new THREE.Vector3(0, fitDist * 0.4, 0)); three.setTw({ t0: performance.now() + 250, d: 2600, p0: camera.position.clone(), c0: c1.clone(), p1, c1 }); }
  let lastW = wrap.clientWidth;
  const ro = new ResizeObserver(() => { if (Math.abs(wrap.clientWidth - lastW) > 40) { lastW = wrap.clientWidth; fit(); } else size(); });
  // (a big width change, like turning a phone, re-frames the whole plant)
  ro.observe(wrap); three.ro = ro;
  $('#flReset').addEventListener('click', () => { fit(); $$('#flViews .fl-view').forEach((x) => x.classList.toggle('on', x.dataset.view === 'overview')); });

  // ---------- picking ----------
  const ray = new THREE.Raycaster();
  const ptr = new THREE.Vector2();
  let hovered = null, selected = null, down = null;
  const el = renderer.domElement;
  // ---------- mouse-wheel zoom: each notch moves a fixed share of the way, toward the point under the cursor ----------
  // (the built-in zoom jumped on mice that send large wheel steps and could fly the view away from the plant)
  const BOUNDS = { x0: X(35) - 40, x1: ROAD_X + 20, z0: Z(-252) - 45, z1: Z(698) + 30 };
  let zoomGoal = 0, zoomAt = null;
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), zRay = new THREE.Raycaster(), zP = new THREE.Vector2();
  const onWheel = (e) => {
    e.preventDefault(); e.stopPropagation(); // OrbitControls never sees the wheel
    if (walk.on) return;
    tw = null;
    let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 600 : 1);
    dy = Math.max(-150, Math.min(150, dy));                 // one big spike can't jump the whole range
    const cur = camera.position.distanceTo(controls.target);
    const base = zoomGoal || cur;
    zoomGoal = Math.max(controls.minDistance, Math.min(controls.maxDistance, base * Math.exp(dy * 0.0016)));
    const r = el.getBoundingClientRect(); zP.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    zRay.setFromCamera(zP, camera);
    const hit = new THREE.Vector3();
    zoomAt = dy < 0 && zRay.ray.intersectPlane(ground, hit) && hit.distanceTo(camera.position) < cur * 3 ? hit : null; // zoom in toward the floor under the cursor (not the sky); zoom out straight back
    if (zoomAt) { zoomAt.x = Math.max(BOUNDS.x0, Math.min(BOUNDS.x1, zoomAt.x)); zoomAt.z = Math.max(BOUNDS.z0, Math.min(BOUNDS.z1, zoomAt.z)); }
  };
  wrap.addEventListener('wheel', onWheel, { passive: false, capture: true });
  three.cleanup.push(() => wrap.removeEventListener('wheel', onWheel, { capture: true }));
  const off = new THREE.Vector3();
  function wheelStep(dt) {
    if (!zoomGoal) return;
    const cur = camera.position.distanceTo(controls.target);
    const k = Math.pow(zoomGoal / cur, Math.min(1, dt * 14));  // ease toward the goal
    if (zoomAt) { controls.target.sub(zoomAt).multiplyScalar(k).add(zoomAt); }
    off.subVectors(camera.position, controls.target).multiplyScalar(zoomAt ? k : k); camera.position.copy(controls.target).add(off);
    if (Math.abs(zoomGoal / cur - 1) < 0.002) zoomGoal = 0;
  }
  // the point the camera orbits stays over the plant and yard, so panning or zooming can't lose the model
  function keepOnPlant() {
    const t = controls.target, cx = Math.max(BOUNDS.x0, Math.min(BOUNDS.x1, t.x)), cz = Math.max(BOUNDS.z0, Math.min(BOUNDS.z1, t.z)), cy = Math.max(-2, Math.min(8, t.y));
    if (cx !== t.x || cz !== t.z || cy !== t.y) { off.set(cx - t.x, cy - t.y, cz - t.z); t.add(off); camera.position.add(off); }
  }
  // people: tap one to see who they are
  const whoEl = document.createElement('div'); whoEl.className = 'floor-who'; whoEl.style.display = 'none'; wrap.append(whoEl);
  three.cleanup.push(() => whoEl.remove());
  let whoT = 0; const wp = new THREE.Vector3(), sph = new THREE.Sphere(), hitQ = new THREE.Vector3();
  const roleOf = (p) => {
    if (p.driver) return p.stays && SHIFT.gap ? 'Forklift driver · loading finished goods (works the break)' : p.stays ? 'Forklift driver · finished goods loader' : 'Forklift driver';
    if (p.role) return p.role;
    if (p.office) return 'Office staff';
    let best = null, bd = 6; for (const m of machines.values()) { const d = Math.hypot(m.anchor.x - p.g.position.x, m.anchor.z - p.g.position.z); if (d < bd) { bd = d; best = m; } }
    return best ? `Operator · ${best.name}` : 'Warehouse crew';
  };
  function pickPerson(e) {
    const r = el.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ptr, camera);
    let best = null, bd = Infinity;
    for (const p of PEOPLE) { let v = true; for (let o = p.g; o; o = o.parent) if (!o.visible) { v = false; break; } if (!v) continue;
      p.g.getWorldPosition(wp); wp.y += 0.9; sph.set(wp, 0.5); if (!ray.ray.intersectSphere(sph, hitQ)) continue;
      const d = hitQ.distanceTo(ray.ray.origin); if (d < bd) { bd = d; best = p; } }
    return best;
  }
  function showWho(p, e) {
    const r = wrap.getBoundingClientRect(), now = p.gone ? '' : (SHIFT.mode === 'leave' && !p.office) || (OFFICE.mode === 'leave' && p.office) ? ' · heading home' : (SHIFT.mode === 'arrive' && !p.office) || (OFFICE.mode === 'arrive' && p.office) ? ' · just got in' : '';
    whoEl.textContent = roleOf(p) + now; whoEl.style.left = (e.clientX - r.left) + 'px'; whoEl.style.top = (e.clientY - r.top) + 'px'; whoEl.style.display = '';
    clearTimeout(whoT); whoT = setTimeout(() => (whoEl.style.display = 'none'), 4000);
  }
  function pick(e) {
    const r = el.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    if (!boxes) { boxes = []; for (const m of machines.values()) { const b = new THREE.Box3(); m.group.traverse((o) => { if (o.isMesh && o.visible && o !== m.halo) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); b.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); } }); boxes.push({ m, b }); } }
    // nearest box the ray enters, then confirm on that machine's own parts (keeps clicks between machines from picking one)
    const cand = [];
    for (const { m, b } of boxes) if (ray.ray.intersectBox(b, hitP)) cand.push({ m, d: hitP.distanceTo(ray.ray.origin) });
    cand.sort((a, b) => a.d - b.d);
    for (const { m } of cand.slice(0, 3)) { const parts = byMachine.get(m.id) || []; const hit = ray.intersectObjects(parts, false)[0]; if (hit) return m; }
    return null;
  }
  let boxes = null; const hitP = new THREE.Vector3(), byMachine = new Map();
  for (const o of pickables) { if (!byMachine.has(o.userData.mid)) byMachine.set(o.userData.mid, []); byMachine.get(o.userData.mid).push(o); }
  let moveEv = null, moveRaf = 0;
  const onMove = (e) => {
    if (e.pointerType === 'touch' || e.buttons) return; // no hover while dragging the view
    moveEv = e; if (moveRaf) return;
    moveRaf = requestAnimationFrame(() => { moveRaf = 0; const m = pick(moveEv); if (m !== hovered) { hovered = m; el.style.cursor = m ? 'pointer' : ''; } });
  };
  three.cleanup.push(() => cancelAnimationFrame(moveRaf));
  const onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
  const onUp = (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 6) return; // that was a drag
    const w = pickPerson(e); if (w) { showWho(w, e); select(null); return; }
    whoEl.style.display = 'none';
    const m = pick(e);
    select(m && m !== selected ? m : null);
  };
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);
  // ---------- walk mode: go round the plant and the offices on foot, as an employee ----------
  const walk = (() => {
    const W = { on: false, third: false, x: 0, z: 0, yaw: 0, pitch: -0.05, keys: new Set(), joy: [0, 0], av: null, ph: 0, look: null,
      vx: 0, vz: 0, tyaw: 0, tpitch: -0.05, bob: 0, cam: new THREE.Vector3(), camOk: false, ayaw: 0 };
    const bar = $('#flWalkBar'), joyEl = $('#flJoy'), btn = $('#flWalk'), touch = matchMedia('(pointer: coarse)').matches;
    const R = 0.26, EYE = 1.62, RING = Array.from({ length: 12 }, (_, i) => [Math.cos(i * Math.PI / 6) * R, Math.sin(i * Math.PI / 6) * R]);
    const cell = (x, z) => { const i = Math.floor((x - WALK.x0) / WALK.cs), j = Math.floor((z - WALK.z0) / WALK.cs); return i < 0 || j < 0 || i >= WALK.nx || j >= WALK.nz ? 1 : WALK.grid[j * WALK.nx + i]; };
    const out = (x, z) => x < X(-130) || x > ROAD_X + 8 || z < Z(-255) || z > Z(760);
    const wallHit = (x, z) => { if (!WALK.grid || out(x, z) || cell(x, z)) return true; for (const [ox, oz] of RING) if (cell(x + ox, z + oz)) return true; return false; };
    // things that move: you bump into forklifts, trucks, cars and people (only when walking towards them, so nobody can trap you)
    const movers = () => { const L = []; scene.children.forEach((o) => { if (!o.visible) return; if (o.userData.mover) L.push([o.position.x, o.position.z, 1.4]); else if (VEHICLES.has(o)) L.push([o.position.x, o.position.z, 2.2]); });
      for (const p of PEOPLE) if (p.g.visible && p.g.parent === scene) L.push([p.g.position.x, p.g.position.z, 0.5]); return L; };
    let near = [], nearT = 0;
    const bump = (x0, z0, x1, z1) => { for (const [mx, mz, r] of near) { const d1 = Math.hypot(x1 - mx, z1 - mz); if (d1 < r && d1 < Math.hypot(x0 - mx, z0 - mz)) return true; } return false; };
    const groundY = (x, z) => (inPlant(x, z) ? 0 : -0.27);
    const start = () => {
      if (!NAV.grid) buildNav(scene);
      buildWalkGrid(scene, W.av && W.av.g);                                     // fresh every time: doors, parked cars and pallets as they are now
      W.x = X(660); W.z = Z(212); W.yaw = W.tyaw = -Math.PI / 2; W.pitch = W.tpitch = -0.08; W.vx = W.vz = 0; W.camOk = false; W.ayaw = W.yaw; // on the plant floor by the maintenance cage, looking west down the plant
      if (wallHit(W.x, W.z)) { let best = null; for (let r = 0.25; r < 12 && !best; r += 0.25) for (let a = 0; a < 24 && !best; a++) { const x = W.x + Math.cos(a * Math.PI / 12) * r, z = W.z + Math.sin(a * Math.PI / 12) * r; if (!wallHit(x, z)) best = [x, z]; } if (best) [W.x, W.z] = best; }
      W.on = true; tw = null; zoomGoal = 0; controls.enabled = false; camera.near = 0.08; camera.updateProjectionMatrix();
      if (!W.av) { W.av = person(scene, { vest: 0xf0a020, hat: C.blue, skin: SKINS[2] }); const i = PEOPLE.indexOf(W.av); if (i >= 0) PEOPLE.splice(i, 1); W.av.role = 'You'; }
      wrap.classList.add('walking'); W.av.g.visible = W.third; bar.classList.remove('hidden'); joyEl.classList.toggle('hidden', !touch); btn.classList.add('on'); btn.textContent = '🚶 Walking';
      $$('#flViews .fl-view').forEach((x) => x !== btn && x.classList.remove('on'));
      $('#flWalkView').textContent = W.third ? '1st person' : '3rd person';
      select(null);
    };
    const stop = () => {
      if (!W.on) return; W.on = false; W.keys.clear(); W.joy = [0, 0];
      controls.enabled = true; camera.near = 0.5; camera.updateProjectionMatrix();
      wrap.classList.remove('walking'); if (W.av) W.av.g.visible = false; bar.classList.add('hidden'); joyEl.classList.add('hidden'); btn.classList.remove('on'); btn.textContent = '🚶 Walk';
      fit(); $$('#flViews .fl-view').forEach((x) => x.classList.toggle('on', x.dataset.view === 'overview'));
    };
    const ease = (rate, dt) => 1 - Math.exp(-rate * dt);                       // frame-rate independent smoothing
    // try a move; if it hits something, slide along it (or squeeze past a corner) instead of stopping dead
    const tryMove = (dx, dz) => {
      const x0 = W.x, z0 = W.z, stuck = wallHit(x0, z0);                        // already overlapping something: let any move out
      const okAt = (x, z) => (stuck || !wallHit(x, z)) && !bump(x0, z0, x, z);
      if (okAt(x0 + dx, z0 + dz)) { W.x += dx; W.z += dz; return [dx, dz]; }
      if (okAt(x0 + dx, z0)) { W.x += dx; return [dx, 0]; }
      if (okAt(x0, z0 + dz)) { W.z += dz; return [0, dz]; }
      const L = Math.hypot(dx, dz);                                              // glance off at an angle
      for (const t of [0.5, -0.5, 0.9, -0.9, 1.4, -1.4, 1.65, -1.65]) { const c = Math.cos(t), s2 = Math.sin(t), rx = (dx * c - dz * s2) * 0.7, rz = (dx * s2 + dz * c) * 0.7; if (L > 0 && okAt(x0 + rx, z0 + rz)) { W.x += rx; W.z += rz; return [rx, rz]; } }
      return [0, 0];
    };
    const step = (dt0) => {
      const dt = Math.min(dt0, 0.05);
      if ((nearT -= dt) <= 0) { nearT = 0.2; near = movers().filter(([mx, mz, r]) => Math.hypot(mx - W.x, mz - W.z) < r + 6); }
      let f = 0, s2 = 0; const k = W.keys;
      if (k.has('w') || k.has('arrowup')) f += 1; if (k.has('s') || k.has('arrowdown')) f -= 1;
      if (k.has('a')) s2 -= 1; if (k.has('d')) s2 += 1;
      if (k.has('arrowleft')) W.tyaw += dt * 1.9; if (k.has('arrowright')) W.tyaw -= dt * 1.9;
      f += -W.joy[1]; s2 += W.joy[0];
      // look eases towards where you dragged
      W.yaw += (W.tyaw - W.yaw) * ease(18, dt); W.pitch += (W.tpitch - W.pitch) * ease(18, dt);
      const fx = Math.sin(W.yaw), fz = Math.cos(W.yaw), mag = Math.hypot(f, s2);
      // speed builds up and eases off instead of snapping
      const top = k.has('shift') ? 3.6 : 1.7, sc = mag > 0.05 ? top / Math.max(1, mag) : 0;
      const tvx = (fx * f - fz * s2) * sc, tvz = (fz * f + fx * s2) * sc, acc = mag > 0.05 ? 9 : 12;
      W.vx += (tvx - W.vx) * ease(acc, dt); W.vz += (tvz - W.vz) * ease(acc, dt);
      let spd = 0;
      if (Math.hypot(W.vx, W.vz) > 0.01) {
        const [mx, mz] = tryMove(W.vx * dt, W.vz * dt);
        spd = Math.hypot(mx, mz) / dt;
        if (spd < 0.05) { W.vx *= 0.5; W.vz *= 0.5; }                            // against a wall: lose the momentum
      }
      const moving = spd > 0.2;
      W.ph += dt * spd * 4.2;                                                    // step rhythm follows the actual speed
      W.bob += ((moving ? 1 : 0) - W.bob) * ease(6, dt);
      const gy = groundY(W.x, W.z), cp = Math.cos(W.pitch);
      if (!W.third) {
        const by = Math.abs(Math.sin(W.ph)) * 0.03 * W.bob, bx = Math.sin(W.ph) * 0.012 * W.bob;
        camera.position.set(W.x + fz * bx, gy + EYE + by, W.z - fx * bx);
        camera.lookAt(camera.position.x + fx * cp, camera.position.y + Math.sin(W.pitch), camera.position.z + fz * cp);
        W.camOk = false;
      } else {
        let back = 3.4; const hgt = 2.3 - W.pitch * 2;
        for (let b2 = 0.4; b2 <= 3.4; b2 += 0.15) if (cell(W.x - fx * b2, W.z - fz * b2)) { back = Math.max(0.5, b2 - 0.35); break; } // the camera stays on this side of a wall
        const want = new THREE.Vector3(W.x - fx * back, gy + hgt, W.z - fz * back);
        if (!W.camOk) { W.cam.copy(want); W.camOk = true; } else W.cam.lerp(want, ease(10, dt));
        camera.position.copy(W.cam);
        camera.lookAt(W.x + fx * 1.5, gy + 1.3, W.z + fz * 1.5);
      }
      controls.target.set(W.x + fx * 2, gy + 1, W.z + fz * 2);
      // the avatar turns smoothly to face where it is going and walks in step with its speed (third person)
      const p = W.av; if (p) { p.g.visible = W.third;
        const face = moving ? Math.atan2(W.vx, W.vz) : W.yaw; let dA = face - W.ayaw; dA = Math.atan2(Math.sin(dA), Math.cos(dA)); W.ayaw += dA * ease(10, dt);
        p.g.position.set(W.x, gy + Math.abs(Math.cos(W.ph)) * 0.04 * W.bob, W.z); p.g.rotation.y = -Math.atan2(Math.cos(W.ayaw), Math.sin(W.ayaw));
        const sw = Math.sin(W.ph) * W.bob, amp = Math.min(1, spd / 1.7) * 0.5 + 0.1;
        p.legL.rotation.z = sw * amp; p.legR.rotation.z = -sw * amp;
        p.knL.rotation.z = -Math.max(0, Math.cos(W.ph)) * 0.7 * W.bob - 0.05; p.knR.rotation.z = -Math.max(0, -Math.cos(W.ph)) * 0.7 * W.bob - 0.05;
        p.armL.rotation.z = -sw * amp * 0.8; p.armR.rotation.z = sw * amp * 0.8; p.elL.rotation.z = p.elR.rotation.z = 0.25 * W.bob; }
    };
    // look around: drag on the view (a click still picks a machine or a person)
    let drag = null;
    const onPD = (e) => { if (W.on) drag = { x: e.clientX, y: e.clientY }; };
    const onPM = (e) => { if (!W.on || !drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY };
      W.tyaw -= dx * 0.005; W.tpitch = Math.max(-1.1, Math.min(1.0, W.tpitch - dy * 0.004)); };
    const onPU = () => { drag = null; };
    el.addEventListener('pointerdown', onPD); window.addEventListener('pointermove', onPM); window.addEventListener('pointerup', onPU);
    const typing = (e) => /input|textarea|select/i.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable);
    const onKD = (e) => { if (!W.on || typing(e)) return; const k = e.key.toLowerCase();
      if (k === 'escape') { stop(); return; } if (k === 'v') { $('#flWalkView').click(); return; }
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) { W.keys.add(k); e.preventDefault(); } };
    const onKU = (e) => W.keys.delete(e.key.toLowerCase());
    const onBlur = () => W.keys.clear();
    window.addEventListener('keydown', onKD); window.addEventListener('keyup', onKU); window.addEventListener('blur', onBlur);
    // touch: a joystick in the corner moves, dragging anywhere else looks
    let jid = null; const knob = joyEl.querySelector('i');
    const joyMove = (e) => { const r = joyEl.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, m = r.width / 2;
      let dx = (e.clientX - cx) / m, dy = (e.clientY - cy) / m; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
      W.joy = [dx, dy]; knob.style.transform = `translate(${dx * m * 0.6}px, ${dy * m * 0.6}px)`; };
    joyEl.addEventListener('pointerdown', (e) => { e.stopPropagation(); jid = e.pointerId; joyEl.setPointerCapture(jid); joyMove(e); });
    joyEl.addEventListener('pointermove', (e) => { if (e.pointerId === jid) joyMove(e); });
    const joyEnd = (e) => { if (e.pointerId !== jid) return; jid = null; W.joy = [0, 0]; knob.style.transform = ''; };
    joyEl.addEventListener('pointerup', joyEnd); joyEl.addEventListener('pointercancel', joyEnd);
    btn.addEventListener('click', () => (W.on ? stop() : start()));
    $('#flWalkExit').addEventListener('click', stop);
    $('#flWalkView').addEventListener('click', () => { W.third = !W.third; $('#flWalkView').textContent = W.third ? '1st person' : '3rd person'; });
    $$('#flViews .fl-view').forEach((b) => b !== btn && b.addEventListener('click', () => { if (W.on) { W.on = false; wrap.classList.remove('walking'); controls.enabled = true; camera.near = 0.5; camera.updateProjectionMatrix(); if (W.av) W.av.g.visible = false; bar.classList.add('hidden'); joyEl.classList.add('hidden'); btn.classList.remove('on'); btn.textContent = '🚶 Walk'; } }, true));
    three.cleanup.push(() => { window.removeEventListener('pointermove', onPM); window.removeEventListener('pointerup', onPU); window.removeEventListener('keydown', onKD); window.removeEventListener('keyup', onKU); window.removeEventListener('blur', onBlur); });
    W.start = start; W.stop = stop; W.step = step;
    return W;
  })();
  three.walk = walk;
  el.addEventListener('pointerleave', () => { hovered = null; el.style.cursor = ''; });

  let saved = {};
  api('/api/specs').then((d) => { saved = d.machines || {}; if (selected) fillCard(selected); }).catch(() => {});
  // machine status from the latest Shift Handoff (Down / Idle → Stopped, Issue → Maintenance); checked again every 5 minutes
  const loadLive = () => api('/api/handoff?limit=1').then((d) => {
    LIVE.clear(); const e = (d.entries || [])[0]; if (!e) return;
    if (Date.now() - Date.parse(e.savedAt || e.date) > 36 * 3600e3) return;                 // older than a day and a half: ignore it
    const nm = (v) => String(v || '').toLowerCase().replace(/[″”“]/g, '"').replace(/\s+/g, ' ').trim();
    for (const mm of e.machines || []) { const want = nm(mm.machine), all = [...machines.values()];
      const m = all.find((x) => nm(x.name) === want) || all.find((x) => { const a = nm(x.name).split(' '), b = want.split(' '); return a[0] === b[0] && b.slice(1).some((w) => w.length > 3 && a.includes(w)); });
      if (!m) continue;
      const st = mm.status === 'Down' || mm.status === 'Idle' ? 'stop' : mm.status === 'Issue' ? 'maint' : null;
      if (st) LIVE.set(m.id, { st, status: mm.status, note: mm.note, shift: e.shift, sup: e.supervisor, date: e.date }); }
    if (selected) fillCard(selected);
  }).catch(() => {});
  loadLive(); { const iv = setInterval(loadLive, 5 * 60e3); three.cleanup.push(() => clearInterval(iv)); }

  const card = $('#flCard');
  function select(m) {
    selected = m;
    if (!m) { card.classList.add('hidden'); card.innerHTML = ''; return; }
    fillCard(m);
    card.classList.remove('hidden');
    placeCard();
  }
  function fillCard(m) {
    const spec = LIST.find((s) => s.id === m.id);
    const rows = spec ? rowsOf(spec, saved) : [];
    const s = saved[m.id] || {};
    card.innerHTML = `
      <button class="floor-card-x" type="button" aria-label="Close">×</button>
      <div class="floor-card-kicker">#${esc(m.id)} · ${esc(spec ? spec.type : m.type)}</div>
      <h3>${esc(spec ? spec.name : m.name)}</h3>
      ${LIVE.has(m.id) ? `<p class="floor-card-live" data-no-i18n><b>${esc(LIVE.get(m.id).status)}</b>${LIVE.get(m.id).note ? ' · ' + esc(LIVE.get(m.id).note) : ''}<br><small>Shift Handoff ${esc(LIVE.get(m.id).date || '')} ${esc(LIVE.get(m.id).shift || '')} · ${esc(LIVE.get(m.id).sup || '')}</small></p>` : ''}
      ${rows.length ? `<dl class="floor-kv">${rows.map(([k, v, added]) => `<dt${added ? ' data-no-i18n' : ''}>${esc(k)}</dt><dd${added ? ' data-no-i18n' : ''}>${esc(v)}</dd>`).join('')}</dl>`
        : '<p class="floor-card-empty">No specs on file yet. Tap Edit to add them.</p>'}
      ${spec && spec.notes ? `<p class="floor-card-notes">${esc(spec.notes)}</p>` : ''}
      ${s.notes ? `<p class="floor-card-notes" data-no-i18n>${esc(s.notes)}</p>` : ''}
      ${s.updatedBy ? `<p class="floor-card-by">Added on site by <span data-no-i18n>${esc(s.updatedBy)}</span> · ${esc(new Date(s.updatedAt).toLocaleDateString('en-US'))}</p>` : ''}
      <div class="floor-card-btns"><button class="btn small" type="button" data-fc="edit">Edit</button><button class="btn small" type="button" data-fc="print">Print</button></div>`;
    card.querySelector('.floor-card-x').onclick = () => select(null);
    card.querySelector('[data-fc=edit]').onclick = () => editCard(m);
    card.querySelector('[data-fc=print]').onclick = () => spec && printSpecs([spec], saved);
  }
  // add or change the extra spec lines and notes (the spec sheet lines stay as they are)
  const NAME_KEY = 'gwprod_specs_name';
  const rowHtml = (r) => `<div class="fc-row"><input type="text" data-r="label" placeholder="Spec (e.g. Max blank length)" value="${esc(r.label)}"><input type="text" data-r="value" placeholder="Value" value="${esc(r.value)}"><button class="btn small" type="button" data-del aria-label="Remove line">✕</button></div>`;
  function editCard(m) {
    const spec = LIST.find((x) => x.id === m.id);
    const s = saved[m.id] || {};
    let name = ''; try { name = localStorage.getItem(NAME_KEY) || ''; } catch {}
    const extra = s.extra && s.extra.length ? s.extra : [{ label: '', value: '' }];
    card.innerHTML = `
      <button class="floor-card-x" type="button" aria-label="Close">×</button>
      <div class="floor-card-kicker">#${esc(m.id)} · ${esc(spec ? spec.type : m.type)}</div>
      <h3>${esc(spec ? spec.name : m.name)}</h3>
      ${spec && spec.base.length ? '<p class="floor-card-notes" style="margin:0 0 8px">The spec sheet lines (sizes, colors, rule, speed) stay as they are. Add other specs below, like glue type, max box size or bundle count.</p>' : ''}
      <div class="fc-rows">${extra.map(rowHtml).join('')}</div>
      <button class="btn small" type="button" data-fc="add" style="margin:4px 0 10px">+ Add a line</button>
      <label class="fc-label">Notes<textarea data-fc="notes" rows="3">${esc(s.notes || '')}</textarea></label>
      <label class="fc-label">Your name<input type="text" data-fc="name" autocomplete="name" value="${esc(name)}"></label>
      <div class="floor-card-btns"><button class="btn small primary" type="button" data-fc="save">Save</button><button class="btn small" type="button" data-fc="cancel">Cancel</button></div>
      <div data-fc="msg"></div>`;
    const rows = card.querySelector('.fc-rows');
    const wireDel = () => $$('[data-del]', rows).forEach((b) => (b.onclick = () => b.closest('.fc-row').remove()));
    wireDel();
    card.querySelector('.floor-card-x').onclick = () => select(null);
    card.querySelector('[data-fc=add]').onclick = () => { rows.insertAdjacentHTML('beforeend', rowHtml({ label: '', value: '' })); wireDel(); rows.lastElementChild.querySelector('input').focus(); };
    card.querySelector('[data-fc=cancel]').onclick = () => fillCard(m);
    card.querySelector('[data-fc=save]').onclick = async (e) => {
      const msg = card.querySelector('[data-fc=msg]'), btn = e.currentTarget;
      const updatedBy = card.querySelector('[data-fc=name]').value.trim();
      if (!updatedBy) { msg.innerHTML = '<div class="alert err" style="margin-top:8px">Enter your name.</div>'; return; }
      try { localStorage.setItem(NAME_KEY, updatedBy); } catch {}
      const lines = $$('.fc-row', rows).map((r) => ({ label: r.querySelector('[data-r=label]').value.trim(), value: r.querySelector('[data-r=value]').value.trim() })).filter((r) => r.label || r.value);
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
      try {
        saved[m.id] = await api('/api/specs?id=' + encodeURIComponent(m.id), { method: 'PUT', body: JSON.stringify({ extra: lines, notes: card.querySelector('[data-fc=notes]').value, updatedBy }) });
        if (selected === m) fillCard(m);
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Save';
        msg.innerHTML = `<div class="alert err" style="margin-top:8px">Could not save: ${esc(err.message)}</div>`;
      }
    };
  }
  const tmp = new THREE.Vector3();
  function placeCard() {
    if (!selected || card.classList.contains('hidden')) return;
    const W = view.w, H = view.h;
    if (W < 640) { card.classList.add('sheet'); card.style.left = ''; card.style.top = ''; return; }
    card.classList.remove('sheet');
    tmp.copy(selected.anchor).project(camera);
    const sx = (tmp.x * 0.5 + 0.5) * W, sy = (-tmp.y * 0.5 + 0.5) * H;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let left = sx + 28;
    if (left + cw > W - 10) left = sx - 28 - cw;
    left = Math.max(10, Math.min(W - cw - 10, left));
    const top = Math.max(54, Math.min(H - ch - 10, sy - ch / 2));
    card.style.left = left + 'px'; card.style.top = top + 'px';
  }

  if (focusId && machines.get(focusId)) select(machines.get(focusId));

  // ---------- loop ----------
  const clock = new THREE.Clock();
  let t = 0;
  const glowCol = new THREE.Color(0x3a63ff), hoverCol = new THREE.Color(0x24357a), none = new THREE.Color(0);
  // keep it smooth on slower PCs: if frames take too long, draw fewer pixels (and back up again when there's room)
  let frameN = 0, aT = performance.now(), aN = 0;
  const prMax = renderer.getPixelRatio(), prMin = Math.min(prMax, 0.75);
  const adapt = () => {
    aN++; const now = performance.now(), el2 = now - aT;
    if (el2 < 2000) return;
    const fps = (aN * 1000) / el2; aT = now; aN = 0;
    if (document.hidden) return;
    let pr = renderer.getPixelRatio();
    if (fps < 22 && pr <= prMin && composer) { // still too slow at the lowest resolution: drop the ambient-occlusion pass
      composer.passes.forEach((p) => p.dispose && p.dispose()); composer.dispose(); composer = null; three.composer = null; three.fps = fps; return; }
    if (fps < 28 && pr > prMin) pr = Math.max(prMin, pr - 0.25); else if (fps > 55 && pr < prMax) pr = Math.min(prMax, pr + 0.25); else return;
    renderer.setPixelRatio(pr); size(); three.fps = fps;
  };
  three.adaptInfo = () => ({ pr: renderer.getPixelRatio(), prMax, fps: three.fps });
  function frame() {
    three.raf = requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.05);
    if (three.photo) { if (three.tween) three.tween(); controls.update(); three.photo.tick(); return; } // photo mode: the path tracer owns the canvas
    t += dt;
    for (const f of anims) f(t, dt);
    if (!EMERG.mode && !SHIFT.off) { stripes().offset.x -= dt * 1.6; belt().offset.x -= dt * 2.2; } // conveyors stop during a drill
    // hover tint + pulsing glow on the selected machine
    for (const m of machines.values()) {
      const target = m === selected ? glowCol : m === hovered ? hoverCol : none;
      const k = m === selected ? 0.55 + 0.3 * Math.sin(t * 4) : m === hovered ? 0.35 : 0;
      for (const mt of m.mats) { mt.emissive.copy(target); mt.emissiveIntensity = k; }
      m.halo.visible = m === selected || m === hovered;
      m.halo.material.opacity = m === selected ? 0.55 + 0.25 * Math.sin(t * 4) : 0.28;
    }
    if (three.tween) three.tween();
    for (const w of SHELL) { const c = camera.position; w.visible = w.name === 'n' ? c.z > Z(78) : w.name === 's' ? c.z < Z(698) : w.name === 'w' ? c.x > X(35) : c.x < X(1078); } // cut-away: hide the walls between you and the plant
    if (walk.on) walk.step(dt); else { wheelStep(dt); controls.update(); keepOnPlant(); }
    sizeTags();
    if (++frameN % (hq ? 2 : 3) === 0 || frameN < 4) renderer.shadowMap.needsUpdate = true;
    adapt(); // (before drawing: a resize clears the canvas, so never resize between drawing and showing a frame)
    if (composer) composer.render(); else renderer.render(scene, camera);
    placeCard();
    if (three.hud) three.hud(t);
  }


  $('#flLoad')?.remove();
  frame();
}

// =====================================================================
// Building, rooms, racks, columns, doors, exits, extinguishers
// =====================================================================
function buildPlant(scene, anims) {
  const strobeM = new THREE.MeshStandardMaterial({ color: 0xf2f2f0, emissive: 0xffffff, emissiveIntensity: 0 }); // fire alarm strobes (and blue for lockdown)
  anims.push((t) => { const m = EMERG.mode; strobeM.emissive.setHex(m === 'lock' ? 0x3a63ff : 0xffffff); strobeM.emissiveIntensity = m ? ((t * 1.6) % 1 < 0.12 ? 3 : 0) : 0; });
  const g = new THREE.Group(); scene.add(g);
  // ground and floor slab
  // the site is presented as a model on a plinth: ground only within the property, dark base edges below it
  const B0x = X(-135), B1x = ROAD_X + 53, B0z = YARD.far - 46, B1z = Z(785); // north edge takes in a slice of the neighbour's building across the lot
  const gs = new THREE.Shape([new THREE.Vector2(B0x, -B1z), new THREE.Vector2(B1x, -B1z), new THREE.Vector2(B1x, -B0z), new THREE.Vector2(B0x, -B0z)]);
  { const base = smat(0xf08a24, { roughness: 0.45, metalness: 0.05 }), base2 = smat(0xe2761a, { roughness: 0.5 }), lip = smat(0xd9dde3, { roughness: 0.5 }), Hb = 2.6;
    { // top layer is cut open where the truck well sinks into it
      const ps = new THREE.Shape([new THREE.Vector2(B0x - 0.3, B0z - 0.3), new THREE.Vector2(B1x + 0.3, B0z - 0.3), new THREE.Vector2(B1x + 0.3, B1z + 0.3), new THREE.Vector2(B0x - 0.3, B1z + 0.3)]);
      ps.holes.push(new THREE.Path([new THREE.Vector2(WELL.x0, YARD.wall - WELL.flat - WELL.ramp), new THREE.Vector2(WELL.x1, YARD.wall - WELL.flat - WELL.ramp), new THREE.Vector2(WELL.x1, YARD.wall), new THREE.Vector2(WELL.x0, YARD.wall)]));
      // a dark ground slab (asphalt / soil) holds the hole, so any seam around the truck well reads as ground, not orange
      const pg = new THREE.ExtrudeGeometry(ps, { depth: 1.0, bevelEnabled: false }); pg.rotateX(Math.PI / 2); pg.translate(0, -0.32, 0);
      g.add(mesh(pg, smat(0x4a4d52, { roughness: 0.95 }), 0, 0, 0, false));
      { const hz0 = YARD.wall - WELL.flat - WELL.ramp, hp = new THREE.Mesh(new THREE.PlaneGeometry(WELL.x1 - WELL.x0, YARD.wall - hz0), smat(0x3a3d42, { roughness: 1 })); hp.rotation.x = -Math.PI / 2; hp.position.set((WELL.x0 + WELL.x1) / 2, -1.31, (hz0 + YARD.wall) / 2); g.add(hp); } // backing under the truck well (no see-through seams)
      g.add(mesh(boxG(B1x - B0x + 0.6, Hb * 0.55 - 1.0, B1z - B0z + 0.6), base, (B0x + B1x) / 2, -1.32 - (Hb * 0.55 - 1.0) / 2, (B0z + B1z) / 2, false)); } // orange base under it
    g.add(mesh(boxG(B1x - B0x + 0.62, 0.06, B1z - B0z + 0.62), smat(0x9a4a0e), (B0x + B1x) / 2, -0.32 - Hb * 0.55, (B0z + B1z) / 2, false)); // seam between the layers
    g.add(mesh(boxG(B1x - B0x + 0.6, Hb * 0.45, B1z - B0z + 0.6), base2, (B0x + B1x) / 2, -0.32 - Hb * 0.55 - Hb * 0.225, (B0z + B1z) / 2, false));
    { const sh = canvasTex('plshadow', 128, (x, S) => { const gr = x.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S / 2); gr.addColorStop(0, 'rgba(40,40,40,0.35)'); gr.addColorStop(1, 'rgba(40,40,40,0)'); x.fillStyle = gr; x.fillRect(0, 0, S, S); });
      const sp = new THREE.Mesh(new THREE.PlaneGeometry((B1x - B0x) * 1.25, (B1z - B0z) * 1.25), new THREE.MeshBasicMaterial({ map: sh, transparent: true, depthWrite: false })); sp.rotation.x = -Math.PI / 2; sp.position.set((B0x + B1x) / 2, -0.32 - Hb - 0.02, (B0z + B1z) / 2); g.add(sp);
      const fl = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), smat(0xf3f3f2, { roughness: 0.35, metalness: 0.0 })); fl.rotation.x = -Math.PI / 2; fl.position.y = -0.32 - Hb - 0.05; fl.receiveShadow = true; g.add(fl); }
    for (const [w, d, x, z] of [[B1x - B0x + 0.7, 0.12, (B0x + B1x) / 2, B0z - 0.3], [B1x - B0x + 0.7, 0.12, (B0x + B1x) / 2, B1z + 0.3], [0.12, B1z - B0z + 0.7, B0x - 0.3, (B0z + B1z) / 2], [0.12, B1z - B0z + 0.7, B1x + 0.3, (B0z + B1z) / 2]]) g.add(mesh(boxG(w, 0.1, d), lip, x, -0.33, z, false)); }
  gs.holes.push(new THREE.Path([new THREE.Vector2(WELL.x0, -YARD.wall), new THREE.Vector2(WELL.x0, -(YARD.wall - WELL.flat - WELL.ramp)), new THREE.Vector2(WELL.x1, -(YARD.wall - WELL.flat - WELL.ramp)), new THREE.Vector2(WELL.x1, -YARD.wall)])); // the truck well
  const gg = new THREE.ShapeGeometry(gs); { const uv = gg.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 16, uv.getY(i) / 16); }
  const ground = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({ color: 0xe4e1da, map: concreteTex(), roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.31; ground.receiveShadow = true; g.add(ground);
  const W = X(1078) - X(35), D = Z(698) - Z(78);
  const slab = mesh(rbox(W + 1, 1.6, D + 1, 0.06), smat(0xbdb8ae, { map: concreteTex(), roughness: 0.9 }), (X(35) + X(1078)) / 2, -0.8, (Z(78) + Z(698)) / 2, false); // floor slab on its foundation (dock height above the yard)
  g.add(slab);
  // sealed concrete floor
  const grid = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(W, D), 8), new THREE.MeshStandardMaterial({ map: concreteTex(), roughness: 0.5, metalness: 0.0, bumpMap: concreteTex(), bumpScale: 0.6 }));
  grid.rotation.x = -Math.PI / 2; grid.position.set((X(35) + X(1078)) / 2, 0.005, (Z(78) + Z(698)) / 2); grid.receiveShadow = true; g.add(grid);

  // outer walls (low, so the floor stays in view) with a dark cap like the drawing's linework
  const WALLS = []; // drawing px segments, for hanging extinguishers
  // a closed door filling the opening between two drawing points (double door if it's wide), with a header above
  const doorIn = (ax, ay, bx, by, h = 2.4, t = 0.3) => {
    DOOR_SEGS.push([X(ax), Z(ay), X(bx), Z(by)]);
    const a = V(ax, ay), b = V(bx, by), len = a.distanceTo(b), ang = -Math.atan2(b.z - a.z, b.x - a.x);
    const grp = new THREE.Group(); grp.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2); grp.rotation.y = ang; g.add(grp);
    const leaves = len > 1.7 ? 2 : 1, lw = len / leaves - 0.04;
    for (let i = 0; i < leaves; i++) {
      const cx = -len / 2 + (i + 0.5) * (len / leaves);
      grp.add(mesh(rbox(lw, 2.1, 0.1, 0.03), smat(0xc99a62), cx, 1.05, 0));
      const hx = leaves === 2 ? cx + (i === 0 ? lw / 2 - 0.15 : -lw / 2 + 0.15) : cx + lw / 2 - 0.15;
      for (const sz of [-0.08, 0.08]) grp.add(mesh(rbox(0.06, 0.05, 0.1, 0.02), smat(C.frame), hx, 1.0, sz, false));
    }
    if (h > 2.15) grp.add(mesh(rbox(len + 0.1, h - 2.1, t, 0.04), smat(0xf3f5f9), 0, 2.1 + (h - 2.1) / 2, 0));
  };
  const wall = (x1, y1, x2, y2, h = 2.2, t = 0.5, color = C.wall) => {
    // door opening? (DOORS = drawing px points on the wall line)
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
    for (const [qx, qy, side = 1] of DOORS) {
      const u = ((qx - x1) * dx + (qy - y1) * dy) / (L * L), off = Math.abs((qx - x1) * dy - (qy - y1) * dx) / L;
      if (off < 4 && u * L > 6 && (1 - u) * L > 6) {
        const half = 5.5 / L; // ~1.1 units wide
        wall(x1, y1, x1 + dx * (u - half), y1 + dy * (u - half), h, t, color);
        wall(x1 + dx * (u + half), y1 + dy * (u + half), x2, y2, h, t, color);
        // door leaf, hinged at one side of the opening and standing open
        const hx = x1 + dx * (u - half), hy = y1 + dy * (u - half), ang = -Math.atan2(Z(y2) - Z(y1), X(x2) - X(x1));
        doorIn(hx, hy, x1 + dx * (u + half), y1 + dy * (u + half), h, t);
        return;
      }
    }
    WALLS.push([x1, y1, x2, y2, t]);
    const a = V(x1, y1), b = V(x2, y2), len = a.distanceTo(b);
    const m = mesh(rbox(len + t, h, t, 0.12), smat(color), (a.x + b.x) / 2, h / 2, (a.z + b.z) / 2);
    m.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    const cap = mesh(rbox(len + t, 0.12, t + 0.06, 0.04), smat(0xa9aaa8), 0, h / 2 + 0.03, 0, false);
    m.add(cap);
    g.add(m);
  };
  wall(35, 100, 145, 100); wall(145, 100, 145, 78);
  { const gaps = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((k) => [186 + ((12 - k) * (620 - 186)) / 11, 15]), [RAMP.x, RAMP.half + 1]].sort((a, b) => a[0] - b[0]);
    let x = 145; for (const [cx, hw] of gaps) { wall(x, 78, cx - hw, 78, DOCK_WALL_H); x = cx + hw; } wall(x, 78, 931.5, 78, DOCK_WALL_H); } // stops at the stairwell: the curved front room is the front of the building
  // wall between the dock yard and the parking lot
  wall(737, 77, 737, -100, 2.6, 0.5);
  g.add(mesh(boxG(0.5, 0.4, (77 + 100) * SC), smat(0xbdb8ae, { map: concreteTex() }), X(737), -0.2, Z((77 - 100) / 2))); // footing to the ground
  // offices: the east wall is one big window (floor-to-roof glass curtain wall with aluminum mullions)
  { WALLS.push([1078, 95, 1078, 318, 0.5]); // stops at the Design room (no windows)
    const x = X(1078), z0 = Z(95), z1 = Z(318), L = z1 - z0, al = smat(0xb9bec6, { metalness: 0.7, roughness: 0.3 });
    const gl = new THREE.MeshStandardMaterial({ color: 0x8fb4c8, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.32, depthWrite: false, userData: { keep: true } });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.2, L), gl); pane.position.set(x, 1.1, (z0 + z1) / 2); g.add(pane);
    const n = Math.round(L / 1.6); for (let i = 0; i <= n; i++) g.add(mesh(boxG(0.14, 2.2, 0.08), al, x, 1.1, z0 + (i * L) / n, false));
    for (const y of [0.05, 2.17]) g.add(mesh(boxG(0.16, 0.1, L), al, x, y, (z0 + z1) / 2, false)); }
  wall(1078, 318, 1078, 698); wall(1078, 698, 35, 698);
  // west wall with two roll-up doors (closed)
  { const ROLL = [[650, 26], [215, 26]]; let y = 698;
    for (const [cy, hw] of ROLL) {
      wall(35, y, 35, cy + hw); y = cy - hw;
      const len = hw * 2 * SC, zc = Z(cy), xw = X(35);
      const d = mesh(rbox(0.22, 2.7, len, 0.05), smat(0xcfd6e2), xw, 1.35, zc); g.add(d);
      for (let k = 0; k < 6; k++) g.add(mesh(rbox(0.26, 0.05, len - 0.05, 0.01), smat(0xb3bccb), xw, 0.25 + k * 0.45, zc, false));
      for (const sz of [-1, 1]) g.add(mesh(rbox(0.6, 3.2, 0.35, 0.06), smat(C.yellow), xw, 1.6, zc + sz * (len / 2 + 0.18)));
      g.add(mesh(rbox(0.7, 0.55, len + 0.8, 0.1), smat(0xd5dbe5), xw, 3.0, zc)); // door drum housing
    }
    wall(35, y, 35, 100); }
  // inside rooms: offices, design, maintenance, lunch, hallway
  const room = (x1, y1, x2, y2, h = 2.4, open = []) => {
    const sides = [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]];
    sides.forEach((s, i) => { if (!open.includes(i)) wall(...s, h, 0.3, 0xf3f5f9); });
  };
  // maintenance: a chain-link fence cage (posts, top and bottom rails, mesh) instead of solid walls, gate on the east side
  let fenceRun = null;
  { const meshT = canvasTex('chainlink', 64, (x, S) => { x.clearRect(0, 0, S, S); x.strokeStyle = 'rgba(70,76,84,0.95)'; x.lineWidth = 2; for (let i = -S; i <= S; i += 16) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + S, S); x.moveTo(i + S, 0); x.lineTo(i, S); x.stroke(); } });
    meshT.wrapS = meshT.wrapT = THREE.RepeatWrapping;
    const post = smat(0x8e959e, { metalness: 0.6, roughness: 0.4 }), H = 2.4;
    const run = (x1, y1, x2, y2) => {
      WALLS.push([x1, y1, x2, y2, 0.1]);
      const a = V(x1, y1), b = V(x2, y2), len = a.distanceTo(b), ang = -Math.atan2(b.z - a.z, b.x - a.x);
      const q = new THREE.Group(); q.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2); q.rotation.y = ang; g.add(q);
      const n = Math.max(1, Math.round(len / 2.4));
      for (let i = 0; i <= n; i++) q.add(mesh(cylG(0.05, H, 10), post, -len / 2 + (i * len) / n, H / 2, 0));
      for (const y of [0.08, H - 0.04, H / 2]) { const rl = mesh(cylG(0.03, len, 8), post, 0, y, 0, false); rl.rotation.z = Math.PI / 2; q.add(rl); }
      const t = meshT.clone(); t.needsUpdate = true; t.repeat.set(len / 0.6, (H - 0.1) / 0.6);
      const pm = new THREE.Mesh(new THREE.PlaneGeometry(len, H - 0.1), new THREE.MeshStandardMaterial({ map: t, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, metalness: 0.5, roughness: 0.5 }));
      pm.position.y = (H - 0.1) / 2 + 0.05; q.add(pm);
    };
    fenceRun = run;
    run(845, 150, 745, 150); run(745, 150, 745, 92);
    run(845, 92, 845, 127); run(845, 139, 845, 150);                       // gap for the gate at the door
    { const a = V(845, 127), q = new THREE.Group(); q.position.set(a.x, 0, a.z); q.rotation.y = -0.9; g.add(q); // gate standing open
      q.add(mesh(boxG(0.05, H - 0.1, 0.05), post, 0, H / 2, 0)); q.add(mesh(boxG(0.05, H - 0.1, 0.05), post, 0, H / 2, 1.15));
      for (const y of [0.1, H - 0.1]) q.add(mesh(boxG(0.04, 0.04, 1.15), post, 0, y, 0.575, false));
      const t = meshT.clone(); t.needsUpdate = true; t.repeat.set(1.15 / 0.6, H / 0.6);
      const gm = new THREE.Mesh(new THREE.PlaneGeometry(1.15, H - 0.2), new THREE.MeshStandardMaterial({ map: t, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide })); gm.rotation.y = Math.PI / 2; gm.position.set(0, H / 2, 0.575); q.add(gm); }
  }
  // ---- front office, from the office floor plan ----
  // OF(): office-plan coordinates → plant drawing px. Lined up on the double EXIT door and the curved front room;
  // the stairwell lands right beside Maintenance, as on the plant drawing.
  const OF = (ax, ay) => [Math.min(1078, 967 + (ax - 462) * 0.338), Math.max(78, 127 + (ay - 400) * 0.338)];
  const ow = (...pts) => { for (let i = 0; i < pts.length - 1; i++) wall(...OF(...pts[i]), ...OF(...pts[i + 1]), 2.4, 0.3, 0xf3f5f9); };
  // stairwell block: storage room | stairs, EXIT double door into the hall
  ow([107, 225], [107, 400]); ow([235, 225], [235, 400]); ow([357, 225], [357, 400]);
  ow([107, 400], [172, 400]); ow([205, 400], [390, 400]); ow([432, 400], [462, 400]);
  // west wall of the offices (door by the stairs, opening to the floor)
  ow([235, 440], [235, 640]); ow([235, 710], [235, 1115]);
  // curved front room: straight west wall, glass arc on the north
  ow([462, 305], [462, 490]);
  // curved wall from the stairwell corner around to the front room (closes in the entry by the EXIT double door)
  { const p0 = OF(357, 400), p1 = OF(357, 545), p2 = OF(462, 545), crv = new THREE.QuadraticBezierCurve(new THREE.Vector2(...p0), new THREE.Vector2(...p1), new THREE.Vector2(...p2));
    // glass block wall: 8" blocks with wavy glass, light gray mortar, a white cap on top and a base at the floor
    const gbTex = canvasTex('glassblock', 256, (x, S, r) => {
      const n = 4, B = S / n;
      for (let by = 0; by < n; by++) for (let bx = 0; bx < n; bx++) {
        const x0 = bx * B, y0 = by * B, gr = x.createLinearGradient(x0, y0, x0 + B, y0 + B);
        gr.addColorStop(0, '#e9f2f6'); gr.addColorStop(0.5, '#b9ccd6'); gr.addColorStop(1, '#dbe7ee'); x.fillStyle = gr; x.fillRect(x0, y0, B, B);
        x.save(); x.beginPath(); x.rect(x0 + 5, y0 + 5, B - 10, B - 10); x.clip();
        for (let k = 0; k < 9; k++) { x.strokeStyle = r() < 0.5 ? 'rgba(255,255,255,0.75)' : 'rgba(95,120,135,0.35)'; x.lineWidth = 1 + r() * 2.5; x.beginPath();
          const yy = y0 + r() * B; x.moveTo(x0, yy); x.bezierCurveTo(x0 + B * 0.3, yy + (r() - 0.5) * 30, x0 + B * 0.7, yy + (r() - 0.5) * 30, x0 + B, yy + (r() - 0.5) * 20); x.stroke(); }
        x.restore();
        x.strokeStyle = 'rgba(255,255,255,0.8)'; x.lineWidth = 2; x.strokeRect(x0 + 6, y0 + 6, B - 12, B - 12);          // the pressed rim of each block
      }
      x.fillStyle = '#d7dadd'; for (let k = 0; k <= n; k++) { x.fillRect(k * B - 3, 0, 6, S); x.fillRect(0, k * B - 3, S, 6); } // mortar joints
    });
    const capM = smat(0xf3f5f9, { roughness: 0.6 }), pts = crv.getPoints(14);
    for (let i = 0; i < pts.length - 1; i++) {
      const a2 = pts[i], b2 = pts[i + 1], ax = X(a2.x), az = Z(a2.y), bx = X(b2.x), bz = Z(b2.y), len = Math.hypot(bx - ax, bz - az) + 0.04, ry = -Math.atan2(bz - az, bx - ax);
      const t2 = gbTex.clone(); t2.needsUpdate = true; t2.repeat.set(len / 0.8, 2.3 / 0.8);       // 4 blocks per 0.8 m: about 8" blocks
      const gm = new THREE.MeshStandardMaterial({ map: t2, transparent: true, opacity: 0.8, roughness: 0.15, metalness: 0.05 });
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, 2.3, 0.2), gm); m.position.set((ax + bx) / 2, 0.08 + 1.15, (az + bz) / 2); m.rotation.y = ry; m.castShadow = true; m.receiveShadow = true; g.add(m);
      for (const [yy, hh] of [[0.04, 0.08], [2.42, 0.06]]) { const c2 = new THREE.Mesh(new THREE.BoxGeometry(len, hh, 0.26), capM); c2.position.set((ax + bx) / 2, yy, (az + bz) / 2); c2.rotation.y = ry; g.add(c2); }
    }
    wall(p2[0], p2[1], ...OF(462, 515), 2.4, 0.3, 0xf3f5f9); }
  // entry outside the EXIT doors: sidewalk instead of plant floor
  { const [ax, ay] = OF(357, 225), [bx, by] = OF(462, 400); const sw = new THREE.Mesh(new THREE.PlaneGeometry(X(bx) - X(ax), Z(by) - Z(ay)), smat(0xcfd5df)); sw.rotation.x = -Math.PI / 2; sw.position.set((X(ax) + X(bx)) / 2, 0.02, (Z(ay) + Z(by)) / 2); sw.receiveShadow = true; g.add(sw); }
  { const [ax0, az0] = OF(462, 305), [ax1, az1] = OF(790, 305), [, top] = OF(626, 265);
    const a = V(ax0, az0), b = V(ax1, az1), c = V((ax0 + ax1) / 2, 2 * top - az0), arc = new THREE.QuadraticBezierCurve3(a, c, b); const ps = arc.getPoints(10);
    for (let i = 0; i < ps.length - 1; i++) { const p0 = ps[i], p1 = ps[i + 1], len = p0.distanceTo(p1); const m = mesh(rbox(len + 0.3, 2.4, 0.3, 0.1), smat(0xdfe8fb, { transparent: true, opacity: 0.85 }), (p0.x + p1.x) / 2, 1.2, (p0.z + p1.z) / 2); m.rotation.y = -Math.atan2(p1.z - p0.z, p1.x - p0.x); g.add(m); } }
  // four restrooms (2 × 2)
  ow([235, 595], [565, 595]); ow([290, 595], [290, 770]); ow([405, 595], [405, 770]); ow([290, 682], [540, 682]);
  ow([565, 620], [565, 645], [540, 645], [540, 715], [565, 715], [565, 735]);
  ow([235, 770], [572, 770]);
  // east column: office, lunch room, office
  ow([614, 445], [614, 455]); ow([614, 480], [614, 595]); ow([614, 620], [614, 965]);
  ow([614, 445], [805, 445]); ow([614, 590], [740, 590]); ow([765, 590], [805, 590]); ow([614, 770], [805, 770]); ow([614, 965], [805, 965]);
  // offices below the restrooms
  ow([405, 770], [405, 915]); ow([565, 770], [565, 915]);
  ow([345, 915], [370, 915]); ow([395, 915], [410, 915]); ow([440, 915], [565, 915]);
  ow([345, 915], [345, 970]); ow([235, 970], [315, 970]); ow([340, 970], [380, 970]); ow([405, 970], [405, 1115]); ow([235, 1115], [405, 1115]);
  // closed doors in the plan's door openings (the wide opening to the floor stays open)
  for (const [a0, a1] of [[[172, 400], [205, 400]], [[235, 400], [235, 440]], [[390, 400], [432, 400]], [[462, 490], [462, 515]], [[614, 455], [614, 480]],
    [[565, 595], [565, 620]], [[614, 595], [614, 620]], [[740, 590], [765, 590]], [[565, 735], [565, 770]],
    [[370, 915], [395, 915]], [[410, 915], [440, 915]], [[315, 970], [340, 970]], [[380, 970], [405, 970]]]) doorIn(...OF(...a0), ...OF(...a1));
  // Design room below the east column
  room(980, OF(0, 965)[1], 1078, 450, 2.4, [1]);
  fenceRun(1032, 452, 1032, 515); fenceRun(1032, 515, 1078, 515); // chain-link cage south of the Design room
  // room floors tinted, and their names
  const tint = (x1, y1, x2, y2, col) => { const p = new THREE.Mesh(new THREE.PlaneGeometry(X(x2) - X(x1), Z(y2) - Z(y1)), smat(col)); p.rotation.x = -Math.PI / 2; p.position.set((X(x1) + X(x2)) / 2, 0.012, (Z(y1) + Z(y2)) / 2); p.receiveShadow = true; g.add(p); };
  tint(745, 92, 845, 150, 0xe9edf6);
  { const T = (a0, b0, a1, b1, col) => tint(...OF(a0, b0), ...OF(a1, b1), col);
    const OG = 0xb8bcc1;                                                      // office floors: grey
    T(107, 225, 805, 400, OG); T(235, 400, 805, 770, OG); T(235, 770, 565, 1115, OG);
    T(290, 595, 565, 770, OG); T(614, 770, 805, 965, OG); }
  tint(980, OF(0, 965)[1], 1078, 450, 0xb8bcc1); tint(700, 85, 745, 150, 0xf4efe6); tint(1032, 452, 1078, 515, 0xf3ece2);
  const tag = (txt, px, py, s = 0.75) => { const l = label(txt, '', s); l.position.copy(V(px, py, 3.2)); g.add(l); };

  // ===== furniture and fittings =====
  const F = furnishKit(g, anims, scene);
  // maintenance shop: workbench with vise, pegboard of tools, rolling tool chests, parts shelving with bins, drill press, welder
  F.workbench(X(780), Z(140), 0);
  F.pegboard(X(780), Z(147.5), Math.PI);
  F.toolChest(X(822), Z(100), 0); F.toolChest(X(768), Z(104), 0, 0x1f4f9c);
  F.partsShelf(X(800), Z(97), 0); F.partsShelf(X(765), Z(97), 0);
  F.drillPress(X(752), Z(118)); F.welder(X(838), Z(96));
  // break area by maintenance: tables with chairs, vending machines, microwave counter, water cooler
  for (const py of [105, 123, 141]) F.picnic(X(726), Z(py), 2.4);
  F.counter(X(726), Z(81.1) + 0.45, 0, 3.2, true); // light-blue cabinet + microwave against the north wall, under the clock
  F.waterCooler(X(708), Z(97));
  // on the plant-floor side of the office block's west wall: two vending machines, and two water dispensers past the opening
  F.vending(X(890) - 0.72, Z(186), -Math.PI / 2, 0); F.vending(X(890) - 0.72, Z(200), -Math.PI / 2, 1);
  F.waterCooler(X(890) - 0.42, Z(236), -Math.PI / 2); F.waterCooler(X(890) - 0.42, Z(243), -Math.PI / 2);
  // offices: a full workstation each (desk, two screens, chair, phone, papers, PC, bin) with a filing cabinet and a plant;
  // the desk faces north (screens at the back edge)
  const desks = [[1048, 168], [1048, 222], [868, 102], [918, 275], [975, 275], [918, 348], [1000, 345], [1045, 345]];
  const CUSTOM = new Set([0, 1, 3, 4]); // laid out by hand below
  desks.forEach(([a, b], i) => {
    if (CUSTOM.has(i)) return;
    const turned = i === 6 || i === 7; // these two sit on the north side of their desk, facing south
    F.workstation(X(a), Z(b), i, false, { rot: turned ? Math.PI : 0 });
    F.fileCab(X(a) + 2.1, Z(b) - 0.9, 0); F.plant(X(a) - 2.0, Z(b) - 1.1, i);
    if (i % 2 === 0) F.shelf(X(a) - 2.1, Z(b) + 1.6, Math.PI / 2, i);
    else if (turned) { F.chair(X(a) - 0.5, Z(b) + 2.0, Math.PI / 2, 0x3c4a63); F.chair(X(a) + 0.5, Z(b) + 2.0, Math.PI / 2, 0x3c4a63); } // guest chairs in front
    else F.guestChairs(X(a), Z(b) - 2.0);
    if (i % 3 === 1) F.printer(X(a) + 2.1, Z(b) + 1.4);
  });
  // office 0: desk turned around: the person sits with their back to the north wall, facing the room and the door
  // office 0: L desk on the east wall (return along the north side), the person faces east at the screens
  F.workstation(X(1070), Z(161), 0, false, { rot: -Math.PI / 2, L: 'left', Llen: 1.3 });
  F.fileCab(X(1071), Z(185), -Math.PI / 2); F.plant(X(1025), Z(186), 0); F.shelf(X(1046), Z(191) - 0.45, Math.PI, 0);
  // office 1: L desk (return on the east end, beside the chair); person and screens where they were
  F.workstation(X(1048), Z(222), 1, false, { L: 'right' });
  F.fileCab(X(1069), Z(222) - 0.9, 0); F.plant(X(1027), Z(222) - 1.1, 1); F.guestChairs(X(1044), Z(222) - 1.3); /* visitor chairs across the desk from the employee */ F.printer(X(1070), Z(244));
  // office 3: two L desks, two people: one on the north wall, one on the south wall, returns along the west wall (door stays clear)
  F.workstation(X(905), Z(260.4), 3, false, { L: 'left', Llen: 1.1, person: true });
  F.workstation(X(905), Z(292.8), 13, false, { rot: Math.PI, L: 'right', Llen: 1.1, person: true });
  F.fileCab(X(941), Z(257), 0); F.plant(X(942), Z(276), 3);
  // office 4: desk moved to the north wall, a second desk on the east wall
  F.workstation(X(962), Z(260.4), 4, false, { person: true });
  F.workstation(X(993.5), Z(284), 15, false, { rot: -Math.PI / 2, person: true });
  F.fileCab(X(984), Z(257), 0); F.plant(X(997), Z(257), 4); F.shelf(X(949.2) + 0.35, Z(286), Math.PI / 2, 4);
  // Design room: sample-making cutting table (flatbed with a moving gantry), CAD desk, plotter, sample shelves, big layout table
  F.bigTable(X(1032), Z(380), 7.0, 2.6, 0xf3f3f1, 0, true);   // layout table (swapped with the cutting table)
  F.sampleCutter(X(1030), Z(412), anims);                       // CAD sample cutting table
  F.shelf(X(990), Z(440), 0, 2);
  // lunch room in the east column: long table with chairs, fridge, counter with sink / microwave / coffee, first-aid station
  F.bigTable(X(1046), Z(285), 4.4, 2.0, C.wood, 0x5b6b8a, false, Math.PI / 2); // runs north–south
  F.fridge(X(1071), Z(310), -Math.PI / 2);
  F.counter(X(1071), Z(268), -Math.PI / 2, 3.0, true);
  { const fa = new THREE.Group(); fa.position.set(X(1018) + 0.2, 1.7, Z(266)); fa.rotation.y = Math.PI / 2; fa.add(mesh(rbox(0.75, 0.75, 0.06, 0.04), smat(0xffffff), 0, 0, 0, false)); fa.add(mesh(rbox(0.5, 0.15, 0.08, 0.02), smat(C.red), 0, 0, 0.01, false)); fa.add(mesh(rbox(0.15, 0.5, 0.08, 0.02), smat(C.red), 0, 0, 0.01, false)); g.add(fa); }
  // coffee and water station in the office hallway, against the west wall: counter with coffee maker, microwave and sink, cups, water dispenser
  { const cx = X(890) + 0.15 + 0.45;
    F.counter(cx, Z(165), Math.PI / 2, 2.6, true);
    const q = new THREE.Group(); q.position.set(cx, 0, Z(165)); q.rotation.y = Math.PI / 2; g.add(q);
    for (let k = 0; k < 5; k++) q.add(mesh(cylG(0.045, 0.1, 10), smat(0xf4f4f0), -0.55 + (k % 3) * 0.1, 1.11 + Math.floor(k / 3) * 0.09, -0.15, false)); // cup stack
    q.add(mesh(boxG(0.35, 0.3, 0.25), smat(0x6b4a2b), -0.15, 1.2, -0.2, false));                                   // coffee canister / pods box
    q.add(mesh(boxG(2.6, 0.7, 0.35), smat(0x6b7a8f, { roughness: 0.5 }), 0, 2.0, -0.22));                          // upper cabinet
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.3), smat(0xffffff, { map: canvasTex('coffeesign', 128, (x, S) => { x.fillStyle = '#3b2a1e'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.font = 'bold 24px Arial'; x.textAlign = 'center'; x.fillText('COFFEE', S / 2, S / 2 + 8); }) }));
    sg.position.set(0, 2.6, -0.38); q.add(sg);
    F.waterCooler(cx - 0.2, Z(186)); }
  // small shipping desk by the dock doors (east end of the die racks)
  F.workstation(X(538), Z(98), 11, true);
  // reception desk in the hall: tall counter with a screen, waiting chairs, plants
  F.plant(X(1010), Z(160), 3);
  // curved front room: conference table, 8 office chairs, TV on the wall
  F.workstation(X(1024.4), Z(122), 16, false, { rot: Math.PI / 2, w: 3.6, L: 'left', Llen: 1.9, person: true }); // L desk: long side against the partition, return along the south end; faces west
  F.workstation(X(984), Z(145), 17, false, { rot: Math.PI, person: true }); // person on the north side, faces south
  // grey office partitions (fabric lower panel, glass band on top, aluminium frame) between the two desks
  { const fab = smat(0xb4b8bd, { map: canvasTex('fabric', 64, (x, S, r) => grain(x, S, r, [185, 189, 194], 18, true)), roughness: 0.95 });
    const alu = smat(0xd9dde2, { metalness: 0.6, roughness: 0.35 }), gl = smat(0xe8f0f4, { transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.1 }), H = 1.7;
    const part = (x1, y1, x2, y2) => {
      const a = V(x1, y1), b = V(x2, y2), len = a.distanceTo(b), q = new THREE.Group(); q.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2); q.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x); g.add(q);
      const n = Math.max(1, Math.round(len / 1.2)), pw = len / n;
      for (let i = 0; i < n; i++) { const cx = -len / 2 + (i + 0.5) * pw;
        q.add(mesh(boxG(pw - 0.06, H - 0.5, 0.05), fab, cx, 0.05 + (H - 0.5) / 2, 0));                 // fabric panel
        q.add(mesh(boxG(pw - 0.06, 0.38, 0.02), gl, cx, H - 0.24, 0, false));                         // glass band
        q.add(mesh(boxG(pw - 0.06, 0.04, 0.06), alu, cx, H - 0.43, 0, false)); }                       // rail under the glass
      for (let i = 0; i <= n; i++) { const px = -len / 2 + i * pw; q.add(mesh(boxG(0.06, H, 0.07), alu, px, H / 2, 0)); q.add(mesh(boxG(0.08, 0.03, 0.35), alu, px, 0.015, 0, false)); } // posts + feet
      q.add(mesh(boxG(len, 0.04, 0.07), alu, 0, H - 0.02, 0, false));                                  // top cap
      WALLS_EXTRA.push([x1, y1, x2, y2]);
    };
    part(1018, 102, 1018, 141);   // continues the office wall north, between the two front desks
    part(996, 117, 996, 155); part(996, 155, 967.5, 155); // L around the west desk
  }
  F.plant(X(1068), Z(128), 4);
  // stairs up to the second floor, rising to the north, with a handrail
  { const [sx0, sz0] = OF(235, 400), [sx1, sz1] = OF(357, 236), n = 8, dz = (Z(sz0) - Z(sz1)) / n, w = X(sx1) - X(sx0) - 0.4;
    for (let i = 0; i < n; i++) g.add(mesh(rbox(w, 0.3 * (i + 1), dz, 0.04), smat(i % 2 ? 0xd5dbe5 : 0xe3e7ee), (X(sx0) + X(sx1)) / 2, 0.15 * (i + 1), Z(sz0) - dz * (i + 0.5)));
    g.add(mesh(rbox(0.12, 0.12, Z(sz0) - Z(sz1), 0.04), smat(C.frame), X(OF(297, 0)[0]), 3.0, (Z(sz0) + Z(sz1)) / 2)); }
  // restrooms: a stall with a door and toilet, a sink on a vanity with a mirror
  // four single-person restrooms: tiled floor, toilet (tank on the back wall), grab bars, sink vanity with mirror,
  // paper towel dispenser, hand dryer, trash can, and a MEN / WOMEN sign by each door
  { const por = smat(0xf6f7f8, { roughness: 0.15, metalness: 0.05 }), chrome = smat(0xd9dee6, { roughness: 0.15, metalness: 0.9 }), dark = smat(0x2a2d31);
    const tile = canvasTex('rrtile', 128, (x, S) => { x.fillStyle = '#d9dcdf'; x.fillRect(0, 0, S, S); x.strokeStyle = '#b7bbc0'; x.lineWidth = 2; for (let i = 0; i <= S; i += 32) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, S); x.moveTo(0, i); x.lineTo(S, i); x.stroke(); } });
    const room = (px0, px1, py0, py1, toilet, sink, sign, sx, sy) => {
      const x0 = X(px0) + 0.15, x1 = X(px1) - 0.15, z0 = Z(py0) + 0.15, z1 = Z(py1) - 0.15;
      const fl = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(x1 - x0, z1 - z0), 0.8), smat(0xffffff, { map: tile, roughness: 0.3 })); fl.rotation.x = -Math.PI / 2; fl.position.set((x0 + x1) / 2, 0.014, (z0 + z1) / 2); fl.receiveShadow = true; g.add(fl);
      // toilet on the toilet wall ('e' or 'w'), centred on it; the toilet faces into the room
      const tw = toilet === 'e' ? 1 : -1, tx = tw > 0 ? x1 : x0, tz = (z0 + z1) / 2, q = new THREE.Group(); q.position.set(tx, 0, tz); q.rotation.y = tw > 0 ? -Math.PI / 2 : Math.PI / 2; g.add(q); // local +z = into the room
      q.add(mesh(rbox(0.5, 0.42, 0.2, 0.05, true), por, 0, 0.62, 0.12));                    // tank
      q.add(mesh(rbox(0.52, 0.05, 0.22, 0.02, true), por, 0, 0.85, 0.12, false));           // tank lid
      q.add(mesh(cylG(0.13, 0.36, 14), por, 0, 0.18, 0.4));                                 // pedestal
      const bowl = mesh(new THREE.SphereGeometry(0.22, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), por, 0, 0.38, 0.45); bowl.rotation.x = Math.PI; bowl.scale.set(0.9, 0.7, 1.15); q.add(bowl);
      const seat = mesh(new THREE.TorusGeometry(0.17, 0.035, 8, 20), por, 0, 0.42, 0.45, false); seat.rotation.x = Math.PI / 2; seat.scale.set(0.95, 1.2, 1); q.add(seat);
      const lid = mesh(rbox(0.38, 0.03, 0.45, 0.12, true), por, 0, 0.62, 0.25, false); lid.rotation.x = -1.35; q.add(lid); // lid up
      q.add(mesh(boxG(0.04, 0.04, 0.9), chrome, 0.55, 0.85, 0.45, false));                   // grab bar on the side wall would be ideal; bar beside the toilet
      q.add(mesh(boxG(0.7, 0.04, 0.04), chrome, 0, 0.95, 0.03, false));                      // grab bar behind
      q.add(mesh(cylG(0.08, 0.12, 12), chrome, -0.45, 0.7, 0.25, false).rotateZ(Math.PI / 2)); // toilet paper
      // sink vanity on the sink wall ('n' or 's'), towards the door end; mirror above, towels and dryer beside
      const sw = sink === 's' ? 1 : -1, vz = sw > 0 ? z1 : z0, vx = sx, v = new THREE.Group(); v.position.set(vx, 0, vz); v.rotation.y = sw > 0 ? Math.PI : 0; g.add(v); // local +z = into the room
      v.add(mesh(rbox(0.9, 0.82, 0.5, 0.03, true), smat(0x6b7a8f, { roughness: 0.5 }), 0, 0.41, 0.25));
      v.add(mesh(rbox(0.95, 0.05, 0.55, 0.02, true), smat(0xd8d2c6, { roughness: 0.2 }), 0, 0.84, 0.27));
      const basin = mesh(new THREE.SphereGeometry(0.18, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), por, 0, 0.87, 0.28, false); basin.rotation.x = Math.PI; basin.scale.set(1, 0.4, 0.8); v.add(basin);
      v.add(mesh(cylG(0.02, 0.18, 8), chrome, 0, 0.95, 0.08, false)); v.add(mesh(boxG(0.03, 0.03, 0.14), chrome, 0, 1.03, 0.14, false)); // faucet
      v.add(mesh(boxG(0.75, 0.65, 0.02), smat(0xbfd3e0, { metalness: 0.9, roughness: 0.05 }), 0, 1.5, 0.02, false));      // mirror
      v.add(mesh(boxG(0.3, 0.38, 0.12), smat(0xf2f2f0), 0.75, 1.35, 0.07, false));                                         // paper towel dispenser
      v.add(mesh(rbox(0.25, 0.3, 0.15, 0.04, true), chrome, -0.75, 1.15, 0.08, false));                                     // hand dryer
      v.add(mesh(cylG(0.17, 0.5, 14), dark, 0.8, 0.25, 0.25));                                                               // trash can
      v.add(mesh(boxG(0.12, 0.2, 0.08), smat(0xf2f2f0), -0.3, 1.15, 0.04, false));                                          // soap
      // sign by the door
      const st = canvasTex('rr' + sign, 64, (x, S) => { x.fillStyle = sign === 'W' ? '#7a2a6b' : '#1f4f9c'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.beginPath(); x.arc(S / 2, 16, 7, 0, 7); x.fill();
        if (sign === 'W') { x.beginPath(); x.moveTo(S / 2, 24); x.lineTo(S / 2 + 12, 46); x.lineTo(S / 2 - 12, 46); x.fill(); } else x.fillRect(S / 2 - 8, 25, 16, 21);
        x.fillRect(S / 2 - 6, 46, 4, 12); x.fillRect(S / 2 + 2, 46, 4, 12); });
      const sp = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), new THREE.MeshStandardMaterial({ map: st })); sp.position.set(X(sy[0]), 1.6, Z(sy[1])); sp.rotation.y = sy[2]; g.add(sp);
    };
    // drawing px: west rooms x 909–948, east rooms x 948–1002; north row y 193–222, south row y 222–252
    room(908.9, 947.7, 192.9, 222.3, 'e', 'n', 'M', X(920), [907.2, 214, -Math.PI / 2]);
    room(947.7, 1001.8, 192.9, 222.3, 'w', 's', 'W', X(980), [1003.5, 205, Math.PI / 2]);
    room(908.9, 947.7, 222.3, 252.1, 'e', 's', 'W', X(920), [907.2, 229, -Math.PI / 2]);
    room(947.7, 993.4, 222.3, 252.1, 'w', 'n', 'M', X(972), [1003.5, 236, Math.PI / 2]);
  }
  // lunch room fridge moved into the furniture above
  // cage south of the Design room: steel shelving units loaded with supplies (boxes, bins, coils of steel rule, rubber, cans)
  { const steel = smat(0x9aa1aa, { metalness: 0.6, roughness: 0.4 }), deck = smat(0xb9bec6, { metalness: 0.5, roughness: 0.45 });
    const binC = [0x1f6fd1, 0xc0392b, 0xf0a020, 0x2b8a3e, 0x5d636b];
    const unit = (x, z, rot, k) => {
      const q = new THREE.Group(); q.position.set(x, 0, z); q.rotation.y = rot; g.add(q); const L = 2.4, Dd = 0.9, H = 2.2;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) q.add(mesh(boxG(0.05, H, 0.05), steel, sx * (L / 2 - 0.03), H / 2, sz * (Dd / 2 - 0.03)));
      for (let lv = 0; lv < 5; lv++) { const y = 0.12 + lv * 0.5; q.add(mesh(boxG(L, 0.03, Dd), deck, 0, y, 0));
        if (lv === 4) continue;
        let px = -L / 2 + 0.1, j = 0;
        while (px < L / 2 - 0.35) { const t = (j + lv * 3 + k * 5) % 6, sp = 0.02;
          if (t === 0 || t === 3) { const w = 0.5 + (j % 2) * 0.15, h = 0.28 + ((j + lv) % 3) * 0.05; q.add(mesh(boxG(w, h, 0.6), smat(t ? C.kraft2 : C.kraft), px + w / 2, y + 0.015 + h / 2, 0.02)); px += w + sp; } // cartons
          else if (t === 1) { for (let b = 0; b < 2; b++) { q.add(mesh(boxG(0.3, 0.22, 0.5), smat(binC[(j + lv + b) % 5], { roughness: 0.5 }), px + 0.15 + b * 0.32, y + 0.125, 0.05)); } px += 0.66; } // parts bins
          else if (t === 2) { const c = mesh(new THREE.TorusGeometry(0.18, 0.06, 8, 18), smat(0xc7ccd3, { metalness: 0.8, roughness: 0.3 }), px + 0.25, y + 0.08, 0); c.rotation.x = Math.PI / 2; q.add(c); q.add(mesh(cylG(0.08, 0.1, 10), smat(0x5d636b), px + 0.25, y + 0.07, 0, false)); px += 0.52; } // coil of steel rule
          else if (t === 4) { const r = mesh(cylG(0.13, 0.7, 14), smat(j % 2 ? 0xd8452e : 0x2a2d31, { roughness: 0.8 }), px + 0.17, y + 0.15, 0); r.rotation.x = Math.PI / 2; q.add(r); px += 0.36; } // roll of die rubber
          else { for (let c2 = 0; c2 < 4; c2++) q.add(mesh(cylG(0.035, 0.2, 8), smat([0xf2c200, 0x1f6fd1, 0xc0392b, 0xffffff][c2]), px + 0.05 + c2 * 0.08, y + 0.115, 0.15 - (c2 % 2) * 0.1, false)); px += 0.38; } // spray cans
          j++; }
      }
      q.add(mesh(boxG(0.35, 0.18, 0.01), smat(0xffffff, { map: rackLabelTex(20 + k) }), 0, 2.05, Dd / 2 + 0.01, false));
    };
    unit(X(1075.5) - 0.5, Z(470), -Math.PI / 2, 0); unit(X(1075.5) - 0.5, Z(497), -Math.PI / 2, 1); unit(X(1050), Z(451.5) + 0.5, 0, 2);
  }

  // silos / tanks (top-left circles)
  [[55, 92], [86, 92]].forEach(([a, b]) => { g.add(mesh(cylG(1.25, 3.4, 20), smat(C.body2), X(a), 1.7, Z(b))); g.add(mesh(cylG(1.3, 0.2, 20), smat(C.line), X(a), 3.45, Z(b))); });

  // columns (black circles on the drawing), with a yellow safety band
  const COLS = [[145, 188], [310, 180], [484, 180], [630, 180], [791, 178], [141, 320], [310, 323], [484, 330], [630, 330], [791, 330],
    [140, 464], [310, 465], [478, 464], [630, 457], [791, 455], [140, 570], [310, 570], [484, 570], [645, 566], [791, 570]];
  COLS.forEach(([a, b]) => {
    const cx = X(a), cz = Z(b), st = smat(0x9aa3ad, { roughness: 0.5, metalness: 0.45 });
    for (const s of [-1, 1]) g.add(mesh(boxG(0.62, 5, 0.07), st, cx, 2.5, cz + s * 0.27));  // flanges
    g.add(mesh(boxG(0.07, 5, 0.54), st, cx, 2.5, cz));                                     // web
    g.add(mesh(boxG(0.9, 0.05, 0.9), smat(0x7c838c, { metalness: 0.5, roughness: 0.5 }), cx, 0.03, cz)); // base plate
    g.add(mesh(cylG(0.56, 1.0, 24), smat(C.yellow, { roughness: 0.45 }), cx, 0.5, cz));    // concrete-filled guard, painted
    g.add(mesh(cylG(0.5, 0.02, 24), smat(0x2e333d), cx, 1.0, cz, false));
  });

  // cutting die racks: blue pallet-rack frames with braces, orange beams, wire decks; plywood dies standing in slots
  const rackBlue = smat(0x1f4f9c, { roughness: 0.5, metalness: 0.3 }), beamOr = smat(0xe2621b, { roughness: 0.5, metalness: 0.3 }), wire = smat(0x9aa1aa, { metalness: 0.6, roughness: 0.4 });
  const dieMats = [0, 1, 2].map((k) => smat(0xffffff, { map: dieTex(k), roughness: 0.85 }));
  for (const ry of [101, 128]) {
  const rackG = new THREE.Group(); rackG.position.set(X(402), 0, Z(ry)); g.add(rackG);
  const RL = X(515) - X(288), bays = 8;
  for (let i = 0; i <= bays; i++) { // upright frames: two posts, foot plates, cross and diagonal braces
    const x = -RL / 2 + (i * RL) / bays;
    for (const z of [-0.8, 0.8]) { rackG.add(mesh(boxG(0.12, 3.3, 0.1), rackBlue, x, 1.65, z)); rackG.add(mesh(boxG(0.22, 0.02, 0.2), wire, x, 0.01, z, false)); }
    for (let k = 0; k < 4; k++) { const br = mesh(boxG(0.04, 0.95, 0.04), rackBlue, x, 0.5 + k * 0.75, 0, false); br.rotation.x = k % 2 ? 1.0 : -1.0; rackG.add(br); }
    for (const y of [0.2, 3.2]) rackG.add(mesh(boxG(0.04, 0.04, 1.6), rackBlue, x, y, 0, false));
    rackG.add(mesh(boxG(0.25, 0.25, 0.02), smat(0xfff200), x, 2.95, 0.86, false)); // capacity sign
  }
  for (const y of [1.35, 2.65]) for (const z of [-0.8, 0.8]) rackG.add(mesh(boxG(RL, 0.14, 0.07), beamOr, 0, y, z)); // step beams
  for (let i = 0; i < bays; i++) for (const y of [1.35, 2.65]) rackG.add(mesh(boxG(0.45, 0.1, 0.01), smat(0xffffff, { map: rackLabelTex(i + (y > 2 ? 8 : 0) + (ry > 101 ? 16 : 0)) }), -RL / 2 + (i + 0.5) * RL / bays, y + 0.02, 0.84, false)); // location labels
  for (const y of [1.42, 2.72]) { rackG.add(mesh(boxG(RL, 0.02, 1.6), wire, 0, y, 0, false)); for (let k = 0; k < 40; k++) rackG.add(mesh(boxG(0.02, 0.03, 1.6), wire, -RL / 2 + (k + 0.5) * RL / 40, y + 0.02, 0, false)); }
  for (let s2 = 0; s2 < 3; s2++) for (let i = 0; i < 46; i++) {
    if ((i * 13 + s2 * 7 + ry) % 11 === 0) continue; // a few empty slots: those dies are out on a machine
    const h = 0.75 + ((i * 37 + s2 * 11) % 5) * 0.08, d = 1.15 + ((i * 17) % 4) * 0.08;
    const die = mesh(boxG(0.06, h, d), dieMats[(i + s2 + (ry > 101 ? 1 : 0)) % 3], -RL / 2 + 0.3 + i * (RL - 0.6) / 46, (s2 === 0 ? 0.05 : s2 === 1 ? 1.45 : 2.75) + h / 2, ((i * 7) % 3 - 1) * 0.08, false);
    die.rotation.z = ((i * 31) % 7 - 3) * 0.012; rackG.add(die);
    rackG.add(mesh(boxG(0.07, 0.08, 0.2), smat([0xffffff, 0xfff3a0, 0xd6ecff][i % 3]), die.position.x, die.position.y + h / 2 - 0.08, die.position.z + d / 2 - 0.2, false)); // die number tag
  }
  }
  // ink racks: steel shelving units of 45 lb (5-gal) ink buckets, three levels, buckets grouped by color with lid labels
  const inkCols = [0x1f4fbf, 0xd0312d, 0x23262d, 0x1f8f4e, 0xf0a020, 0x6c3fb5, 0x00a3c4, 0x8a5a2b, 0xe14f8f];
  const pail = smat(0xf1f3f7, { roughness: 0.55 }), shelfM = smat(0x9aa1aa, { metalness: 0.5, roughness: 0.4 }), lblM = smat(0xfafaf6);
  const plateRack = (x1, y1, x2, y2) => {
    const r = new THREE.Group(); r.position.set((X(x1) + X(x2)) / 2, 0, (Z(y1) + Z(y2)) / 2); g.add(r);
    let L = X(x2) - X(x1), Dd = Z(y2) - Z(y1); if (Dd > L) { r.rotation.y = Math.PI / 2; [L, Dd] = [Dd, L]; }
    Dd = Math.min(Dd, 1.1);
    const posts = Math.max(2, Math.round(L / 2.4) + 1);
    for (let i = 0; i < posts; i++) for (const sz of [-1, 1]) r.add(mesh(boxG(0.08, 2.2, 0.08), rackBlue, -L / 2 + 0.04 + i * (L - 0.08) / (posts - 1), 1.1, sz * (Dd / 2 - 0.04)));
    const per = Math.floor((L - 0.2) / 0.36), lv = [0.12, 0.85, 1.58];
    lv.forEach((y, li) => {
      r.add(mesh(boxG(L, 0.05, Dd), shelfM, 0, y, 0));                                                    // wire deck
      for (const sz of [-1, 1]) r.add(mesh(boxG(L, 0.1, 0.06), beamOr, 0, y + 0.02, sz * (Dd / 2 - 0.04))); // step beams
      for (let k = 0; k < per; k++) for (const rz of [-0.22, 0.22]) {
        if ((k * 7 + li * 3 + (rz > 0 ? 1 : 0)) % 9 === 4) continue;                                     // a few empty spots
        const x = -L / 2 + 0.28 + k * 0.36, c = inkCols[(Math.floor(k / 3) + li * 2 + Math.round(x1 / 50)) % inkCols.length];
        const b = mesh(new THREE.CylinderGeometry(0.15, 0.135, 0.38, 14), pail, x, y + 0.22, rz); r.add(b);     // bucket (tapered)
        r.add(mesh(cylG(0.158, 0.035, 14), smat(c, { roughness: 0.5 }), x, y + 0.42, rz, false));         // colored lid
        r.add(mesh(boxG(0.16, 0.12, 0.005), lblM, x, y + 0.24, rz + 0.145, false));                       // label
        r.add(mesh(boxG(0.16, 0.035, 0.006), smat(c), x, y + 0.3, rz + 0.147, false));                    // color band on the label
      }
    });
    r.add(mesh(boxG(0.5, 0.25, 0.02), smat(0xffffff, { map: rackLabelTex(Math.round(x1 / 40)) }), 0, 2.05, Dd / 2 + 0.01, false)); // rack sign
  };
  // printing plate racks: rolling frames with plates hanging on bars (polymer on clear carrier sheets)
  const plateMats = [0, 1, 2, 3].map((k) => smat(0xffffff, { map: plateTex(k), roughness: 0.4, metalness: 0.05 }));
  const platePlateRack = (x1, y1, x2, y2) => {
    const r = new THREE.Group(); r.position.set((X(x1) + X(x2)) / 2, 0, (Z(y1) + Z(y2)) / 2); g.add(r);
    const L = X(x2) - X(x1), Dd = Z(y2) - Z(y1);
    r.add(mesh(boxG(L, 0.12, Dd), smat(0x3a404b), 0, 0.2, 0));                            // base frame
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { r.add(mesh(boxG(0.1, 2.6, 0.1), rackBlue, sx * (L / 2 - 0.05), 1.4, sz * (Dd / 2 - 0.05))); r.add(mesh(cylG(0.1, 0.12, 10), smat(0x1b1d20), sx * (L / 2 - 0.2), 0.1, sz * (Dd / 2 - 0.2), false).rotateX(Math.PI / 2)); }
    for (const sz of [-1, 1]) r.add(mesh(boxG(L, 0.1, 0.1), rackBlue, 0, 2.65, sz * (Dd / 2 - 0.05)));
    const n = Math.round(L / 0.3);
    for (let i = 0; i < n; i++) {
      const x = -L / 2 + 0.2 + i * (L - 0.4) / (n - 1);
      r.add(mesh(boxG(0.04, 0.04, Dd), wire, x, 2.62, 0, false));                          // hanging bar
      if ((i * 5) % 9 === 4) continue;                                                       // empty bar
      const h = 1.6 + ((i * 7) % 4) * 0.12;
      r.add(mesh(boxG(0.025, h, Dd * 0.8), plateMats[i % 4], x, 2.58 - h, 0, false));
    }
    return r;
  };
  // print plate racks, turned to run north–south (six of them in the row)
  for (const cx of [300, 340, 380, 420, 460, 500]) { const r = platePlateRack(cx - 25, 213, cx + 25, 245); r.rotation.y = Math.PI / 2; r.position.z = Z(229); }
  plateRack(538, 574, 655, 588); // ink rack

  // dock doors 12 → 1: 3.0 wide × 3.4 tall roll-up doors (a 9' × 10' door for an 8.5' wide trailer), with dock seals, bumpers,
  // a leveler plate inside, a dock light, and a red / green signal outside. Doors roll up when a trailer is backed in.
  DOCKS.clear(); SHELL.length = 0;
  const lights = [], seal = smat(0x1c1e21, { roughness: 0.95 }), steelP = smat(0x8e959e, { roughness: 0.45, metalness: 0.6 });
  const ribM = smat(0xc9d0da, { roughness: 0.5, metalness: 0.3 }), panelM = smat(0xdfe4ea, { roughness: 0.45, metalness: 0.3 });
  for (let i = 0; i < 12; i++) {
    const px = 186 + (i * (620 - 186)) / 11, k = 12 - i, cx = X(px), zw = Z(78), DW = 3.0, DH = 3.4;
    g.add(mesh(boxG(DW + 0.1, DOCK_WALL_H - DH, 0.5), smat(C.wall), cx, DH + (DOCK_WALL_H - DH) / 2, zw));          // header over the door
    const drum = mesh(boxG(DW + 0.2, 0.55, 0.55), smat(0xb3bccb, { metalness: 0.3, roughness: 0.5 }), cx, DH + 0.3, zw + 0.5); g.add(drum); // coil housing inside
    for (const sx of [-1, 1]) g.add(mesh(boxG(0.1, DH, 0.12), steelP, cx + sx * (DW / 2 + 0.02), DH / 2, zw + 0.3, false)); // door tracks
    const panel = new THREE.Group(); panel.userData.dyn = true; panel.position.set(cx, DH / 2, zw + 0.3); g.add(panel);
    panel.add(mesh(boxG(DW, DH, 0.06), panelM, 0, 0, 0));
    for (let r = 0; r < 8; r++) panel.add(mesh(boxG(DW, 0.04, 0.09), ribM, 0, -DH / 2 + (r + 0.5) * DH / 8, 0, false));
    panel.add(mesh(boxG(0.7, 0.25, 0.02), smat(0x2a3138, { roughness: 0.05 }), 0, 0.3, 0.05, false));                 // vision window
    // outside: foam seals on the sides and head, rubber bumpers, signal light
    for (const sx of [-1, 1]) { g.add(mesh(boxG(0.35, DH + 0.2, 0.45), seal, cx + sx * (DW / 2 + 0.2), (DH + 0.2) / 2, zw - 0.45)); g.add(mesh(boxG(0.36, 0.06, 0.46), smat(C.yellow), cx + sx * (DW / 2 + 0.2), 1.6, zw - 0.45, false)); }
    g.add(mesh(boxG(DW + 0.75, 0.45, 0.45), seal, cx, DH + 0.3, zw - 0.45));
    for (const sx of [-1, 1]) g.add(mesh(boxG(0.3, 0.45, 0.32), seal, cx + sx * 1.1, -0.3, zw - 0.4));
    const sig = new THREE.Group(); sig.position.set(cx + DW / 2 + 0.65, 2.3, zw - 0.3); g.add(sig);
    sig.add(mesh(boxG(0.3, 0.6, 0.12), smat(0x1c1e21), 0, 0, 0, false));
    const red = new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff2a1a, emissiveIntensity: 0 }), grn = new THREE.MeshStandardMaterial({ color: 0x22d46b, emissive: 0x22d46b, emissiveIntensity: 1 });
    sig.add(mesh(cylG(0.09, 0.04, 12), red, 0, 0.14, -0.07, false).rotateX(Math.PI / 2)); sig.add(mesh(cylG(0.09, 0.04, 12), grn, 0, -0.14, -0.07, false).rotateX(Math.PI / 2));
    // inside: leveler plate (hinged lip), hazard edge, swing-arm dock light, yellow bollards
    g.add(mesh(boxG(2.6, 0.05, 2.0), smat(0x7c838c, { roughness: 0.35, metalness: 0.7 }), cx, 0.02, zw + 1.3));
    g.add(mesh(boxG(2.6, 0.012, 0.18), smat(C.yellow), cx, 0.05, zw + 2.35, false));
    g.add(mesh(boxG(0.08, 0.08, 1.3), smat(0x2a2d31), cx - DW / 2 - 0.4, 2.6, zw + 0.9, false)); g.add(mesh(cylG(0.14, 0.22, 12), smat(0xf2f2f0, { emissive: 0xfff2cc, emissiveIntensity: 0.4 }), cx - DW / 2 - 0.4, 2.5, zw + 1.55, false));
    for (const sx of [-1, 1]) g.add(mesh(cylG(0.16, 1.1, 14), smat(C.yellow, { roughness: 0.4 }), cx + sx * (DW / 2 + 0.25), 0.55, zw + 0.9));
    g.add(mesh(boxG(0.5, 0.35, 0.3), smat(0x2a2d31, { metalness: 0.4 }), cx, DH + 0.85, zw - 0.4)); g.add(mesh(boxG(0.42, 0.02, 0.22), smat(0xfff6dd, { emissive: 0xfff2cc, emissiveIntensity: 0.9 }), cx, DH + 0.67, zw - 0.45, false)); // wall pack light
    g.add(mesh(cylG(0.09, DOCK_WALL_H + 1.0, 10), smat(0x8e959e, { metalness: 0.5 }), cx + DW / 2 + 1.15, (DOCK_WALL_H - 1.0) / 2, zw - 0.35)); // downspout
    { const nt = canvasTex('dock' + k, 128, (x, S) => { x.fillStyle = '#1d2a4f'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.font = 'bold 76px Arial'; x.textAlign = 'center'; x.fillText(String(k), S / 2, 92); });
      const np = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.75), new THREE.MeshStandardMaterial({ map: nt })); np.position.set(cx, DH + 0.95, zw - 0.26); np.rotation.y = Math.PI; g.add(np);       // door number outside
      const ni = np.clone(); ni.position.set(cx + 1.1, DH + 0.95, zw + 0.27); ni.rotation.y = 0; g.add(ni); }                                                                                 // and inside
    const st = { panel, open: OPEN_DOORS.includes(k) ? 1 : 0, target: OPEN_DOORS.includes(k) ? 1 : 0, red, grn };
    DOCKS.set(k, st);
  }
  { const sh = canvasTex('shiprec', 512, (x, S) => { x.fillStyle = '#1d2a4f'; x.fillRect(0, 0, S, S / 4); x.fillStyle = '#fff'; x.font = 'bold 72px Arial'; x.textAlign = 'center'; x.fillText('SHIPPING  •  RECEIVING', S / 2, 88); });
    const sp = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.25), new THREE.MeshStandardMaterial({ map: sh })); sh.repeat.set(1, 0.25); sh.offset.set(0, 0.75);
    sp.position.set(X(400), DOCK_WALL_H - 0.35, Z(78) - 0.27); sp.rotation.y = Math.PI; sp.scale.y = 0.4; g.add(sp); }
  anims.push((t, dt) => {
    for (const d of DOCKS.values()) {
      d.open += Math.max(-dt * 0.45, Math.min(dt * 0.45, d.target - d.open));         // a roll-up door takes ~2 s
      const h = 3.4 * (1 - d.open * 0.93);
      d.panel.scale.y = h / 3.4; d.panel.position.y = 3.4 - h / 2;
      const busy = d.target > 0.5;
      d.red.emissiveIntensity = busy ? 0.9 + 0.3 * Math.sin(t * 4) : 0; d.grn.emissiveIntensity = busy ? 0 : 0.9;
    }
  });
  // big drive-in door (rolled up) and the truck ramp outside it
  { const cx = X(RAMP.x), w = (RAMP.half * 2) * SC, z = Z(78);
    for (const sx of [-1, 1]) { const post = mesh(rbox(0.4, 3.4, 0.6, 0.06), smat(C.yellow), cx + sx * (w / 2 + 0.2), 1.7, z); g.add(post); for (let k = 0; k < 4; k++) g.add(mesh(rbox(0.42, 0.25, 0.62, 0.02), smat(C.line), cx + sx * (w / 2 + 0.2), 0.4 + k * 0.8, z, false)); }
    g.add(mesh(rbox(w + 1.2, 0.6, 0.7, 0.1), smat(0xd5dbe5), cx, 3.4, z));                 // header
    g.add(mesh(boxG(w + 1.4, DOCK_WALL_H - 3.4, 0.5), smat(C.wall), cx, 3.4 + (DOCK_WALL_H - 3.4) / 2, z));
    { const roll = mesh(cylG(0.45, w, 14), smat(0xb3bccb), cx, 3.25, z - 0.1); roll.rotation.z = Math.PI / 2; g.add(roll); } // rolled-up door
    // ramp: concrete slope from the yard up to the door, with curbs and yellow edges
    const L = RAMP.len, zc = z - L / 2;
    const ang = Math.atan2(0.3, L), slab = mesh(boxG(w, 0.3, L), smat(0xc9ced8, { map: concreteTex() }), cx, -0.28, zc); slab.rotation.x = -ang; g.add(slab);
    for (let i = 0; i < 5; i++) g.add(mesh(boxG(w * 0.7, 0.02, 0.35), smat(C.yellow), cx, -0.1 + i * 0.05, z - 1.2 - i * (L - 2) / 5, false));
    for (const sx of [-1, 1]) { g.add(mesh(boxG(0.5, 0.9, L), smat(0xd5dbe5, { map: concreteTex() }), cx + sx * (w / 2 + 0.25), 0.05, zc)); g.add(mesh(boxG(0.52, 0.08, L), smat(C.yellow), cx + sx * (w / 2 + 0.25), 0.52, zc, false)); }
  }
  anims.push((t) => lights.forEach((l) => (l.lm.emissiveIntensity = 0.3 + 0.9 * Math.max(0, Math.sin(t * 2.4 + l.ph)))));


  // fire extinguishers (red on the drawing), hung on the nearest wall or column with a sign above
  const mountOn = (a, b, cols = true) => {
      let best = null;
      for (const [x1, y1, x2, y2, t] of WALLS) {
        const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0.02, Math.min(0.98, ((a - x1) * dx + (b - y1) * dy) / L2));
        const qx = x1 + u * dx, qy = y1 + u * dy, d = Math.hypot(a - qx, b - qy);
        if (!best || d < best.d) { let nx = -dy, ny = dx; const n = Math.hypot(nx, ny) || 1; nx /= n; ny /= n; if ((a - qx) * nx + (b - qy) * ny < 0) { nx = -nx; ny = -ny; } best = { px: qx, py: qy, nx, ny, d, gap: (t / SC) / 2 + 0.6 }; }
      }
      if (cols) for (const [cx, cy] of COLS) { const d = Math.hypot(a - cx, b - cy) - 4; if (d < best.d) { const n = Math.hypot(a - cx, b - cy) || 1; best = { px: cx, py: cy, nx: (a - cx) / n, ny: (b - cy) / n, d, gap: 6.2 }; } }
      const e = new THREE.Group(); e.position.set(X(best.px + best.nx * best.gap), 0, Z(best.py + best.ny * best.gap)); e.rotation.y = Math.atan2(best.nx, best.ny); g.add(e); return e; // +z points away from the wall
    };
  // file cabinets: back against the nearest wall, drawers facing the room
  CABS.forEach((q) => { const e = mountOn(q.position.x / SC + OX, q.position.z / SC + OY, false); g.remove(e);
    q.rotation.y = e.rotation.y; q.position.set(e.position.x + Math.sin(e.rotation.y) * 0.47, 0, e.position.z + Math.cos(e.rotation.y) * 0.47); });
  CABS.length = 0;
  // wall fittings: fire alarm pulls, electrical panels, safety boards, eyewash, time clock, clocks
  const wallItems = [
    ['panel', 48, 250], ['panel', 48, 290], ['panel', 160, 85], ['panel', 640, 85], ['panel', 300, 690], ['panel', 900, 690], ['panel', 848, 200],
    ['board', 700, 150], ['board', 600, 690], ['board', 48, 520], ['eyewash', 760, 150], ['eyewash', 48, 380], ['timeclock', 690, 150],
    ['clock', 726, 86], ['clock', 1048, 300], ['clock', 1000, 95], ['speaker', 400, 690], ['speaker', 48, 450], ['speaker', 800, 86],
  ];
  const signTex = (k) => canvasTex('sign' + k, 256, (x, S) => {
    x.fillStyle = ['#0b6e3a', '#ffffff', '#1d2a4f'][k]; x.fillRect(0, 0, S, S); x.textAlign = 'center';
    if (k === 0) { x.fillStyle = '#ffffff'; x.font = 'bold 34px Arial'; x.fillText('SAFETY', S / 2, 60); x.fillText('FIRST', S / 2, 100); x.font = 'bold 22px Arial'; x.fillText('DAYS WITHOUT', S / 2, 160); x.fillText('A LOST-TIME INJURY', S / 2, 186); x.fillStyle = '#ffffff'; x.fillRect(70, 200, 116, 46); x.fillStyle = '#0b6e3a'; x.font = 'bold 40px Arial'; x.fillText('127', S / 2, 238); }
    if (k === 1) { x.fillStyle = '#c0392b'; x.fillRect(0, 0, S, 50); x.fillStyle = '#ffffff'; x.font = 'bold 30px Arial'; x.fillText('DANGER', S / 2, 37); x.fillStyle = '#1c1e21'; x.font = 'bold 22px Arial'; ['HEARING AND EYE', 'PROTECTION', 'REQUIRED', 'IN THIS AREA'].forEach((t, i) => x.fillText(t, S / 2, 100 + i * 34)); }
    if (k === 2) { x.fillStyle = '#ffffff'; x.font = 'bold 22px Arial'; x.fillText('PRODUCTION BOARD', S / 2, 34); x.fillStyle = '#e8eef8'; for (let i = 0; i < 6; i++) x.fillRect(16, 52 + i * 32, S - 32, 24); x.fillStyle = '#1d2a4f'; x.font = '15px Arial'; ['147  EMBA      RUN', '144  McKINLEY  SETUP', '126  JUMBO     RUN', '132  SHANGHAI  RUN', '137  MARUMATSU RUN', '130  ISOWA     DOWN'].forEach((t, i) => { x.textAlign = 'left'; x.fillText(t, 24, 69 + i * 32); }); }
  });
  wallItems.forEach(([kind, a, b], i) => {
    const e = mountOn(a, b, false);
    if (kind === 'panel') { e.add(mesh(boxG(0.9, 1.3, 0.2), smat(0xb9bec6, { metalness: 0.4, roughness: 0.5 }), 0, 1.5, 0.1)); e.add(mesh(boxG(0.02, 1.2, 0.01), smat(0x4a505b), 0, 1.5, 0.21, false)); e.add(mesh(boxG(0.25, 0.25, 0.01), smat(C.yellow), 0, 1.9, 0.21, false)); e.add(mesh(boxG(0.1, 2.0, 0.1), smat(0x8e959e, { metalness: 0.6 }), 0.3, 2.5, 0.05)); } // panel + conduit up
    if (kind === 'board') { e.add(mesh(boxG(1.4, 1.4, 0.05), smat(0xffffff, { map: signTex(i % 3), roughness: 0.6 }), 0, 1.7, 0.03)); }
    if (kind === 'eyewash') { e.add(mesh(boxG(0.6, 0.6, 0.05), smat(0x2fae6a), 0, 2.0, 0.03)); e.add(mesh(cylG(0.04, 1.2, 8), smat(C.yellow), 0, 0.6, 0.25)); e.add(mesh(cylG(0.22, 0.08, 16), smat(C.yellow), 0, 1.25, 0.3)); }
    if (kind === 'timeclock') { e.add(mesh(boxG(0.45, 0.55, 0.2), smat(0x2a2d31), 0, 1.5, 0.1)); e.add(mesh(boxG(0.3, 0.12, 0.01), smat(0x37d67a, { emissive: 0x37d67a, emissiveIntensity: 0.7 }), 0, 1.65, 0.21, false)); e.add(mesh(boxG(1.2, 0.9, 0.08), smat(0x8a6845), 0.9, 1.5, 0.04)); for (let k = 0; k < 24; k++) e.add(mesh(boxG(0.08, 0.13, 0.01), smat(0xf2f2f0), 0.45 + (k % 8) * 0.12, 1.2 + Math.floor(k / 8) * 0.25, 0.09, false)); } // time clock + badge rack
    if (kind === 'clock') { const c0 = mesh(cylG(0.25, 0.05, 24), smat(0xffffff), 0, 2.0, 0.03); c0.rotation.x = Math.PI / 2; e.add(c0); const rim = mesh(cylG(0.27, 0.04, 24), smat(0x1c1e21), 0, 2.0, 0.02); rim.rotation.x = Math.PI / 2; e.add(rim); e.add(mesh(boxG(0.03, 0.17, 0.01), smat(0x1c1e21), 0, 2.07, 0.06, false)); const hh = mesh(boxG(0.03, 0.12, 0.01), smat(0x1c1e21), 0.04, 1.98, 0.06, false); hh.rotation.z = -2; e.add(hh); }
    if (kind === 'speaker') { e.add(mesh(cylG(0.2, 0.3, 14), smat(0x9aa1aa), 0, 2.0, 0.2).rotateX(Math.PI / 2 - 0.4)); }
  });
  // exit signs over the doors (green, lit) and an alarm strobe
  for (const [a, b] of DOORS) { const e = mountOn(a, b, false); e.position.y = 0; e.add(mesh(boxG(0.65, 0.25, 0.08), smat(0x0f9d58, { emissive: 0x0f9d58, emissiveIntensity: 0.8 }), 0, 2.25, 0.05, false)); e.add(mesh(boxG(0.18, 0.12, 0.08), smat(0xf2f2f0, { emissive: 0xffffff, emissiveIntensity: 0.3 }), 0.5, 2.25, 0.05, false)); }
  [[180, 92], [295, 113], [510, 113], [322, 180], [667, 180], [768, 90], [715, 90], [48, 172], [155, 320], [495, 330], [808, 330], [320, 463], [680, 453], [320, 568], [495, 568], [805, 568], [48, 610], [665, 682], [960, 262], [990, 370], [1070, 460], [998, 222], [1068, 540]]
    .forEach(([a, b]) => {
      let best = null; // { px, py, nx, ny, d, gap }
      for (const [x1, y1, x2, y2, t] of WALLS) {
        const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0.02, Math.min(0.98, ((a - x1) * dx + (b - y1) * dy) / L2));
        const qx = x1 + u * dx, qy = y1 + u * dy, d = Math.hypot(a - qx, b - qy);
        if (!best || d < best.d) { let nx = -dy, ny = dx; const n = Math.hypot(nx, ny) || 1; nx /= n; ny /= n; if ((a - qx) * nx + (b - qy) * ny < 0) { nx = -nx; ny = -ny; } best = { px: qx, py: qy, nx, ny, d, gap: (t / SC) / 2 + 3 }; }
      }
      for (const [cx, cy] of COLS) {
        const d = Math.hypot(a - cx, b - cy) - 4;
        if (d < best.d) { const n = Math.hypot(a - cx, b - cy) || 1; best = { px: cx, py: cy, nx: (a - cx) / n, ny: (b - cy) / n, d, gap: 4.2 + 2.6 }; }
      }
      const ex = best.px + best.nx * best.gap, ey = best.py + best.ny * best.gap;
      const e = new THREE.Group(); e.position.set(X(ex), 0, Z(ey)); e.rotation.y = Math.atan2(best.nx, best.ny); g.add(e); // back of the bracket against the wall
      e.add(mesh(rbox(0.5, 0.08, 0.3, 0.02), smat(C.line), 0, 0.55, -0.12, false));            // bracket
      e.add(mesh(cylG(0.2, 0.75, 10), smat(C.red), 0, 0.98, 0));                               // extinguisher, off the floor
      e.add(mesh(cylG(0.08, 0.16, 8), smat(C.line), 0, 1.43, 0, false));
      e.add(mesh(rbox(0.5, 0.7, 0.05, 0.02), smat(C.red), 0, 2.1, -0.2, false));               // sign on the wall
      e.add(mesh(boxG(0.22, 0.3, 0.1), smat(C.red), 0.45, 1.25, -0.2, false)); e.add(mesh(boxG(0.1, 0.06, 0.04), smat(0xffffff), 0.45, 1.25, -0.14, false)); // fire alarm pull station
      e.add(mesh(boxG(0.28, 0.22, 0.1), smat(C.red), 0, 2.65, -0.2, false)); e.add(mesh(boxG(0.2, 0.12, 0.06), strobeM, 0, 2.65, -0.13, false)); // horn / strobe
    });
  // security cameras on the building corners and over the docks: they pan slowly
  for (const [px, py, face] of [[35, 78, -2.4], [1078, 95, -0.8], [1078, 698, 0.8], [35, 698, 2.4], [400, 78, -Math.PI / 2], [737, -60, -2.0]]) {
    const cam = new THREE.Group(); cam.position.set(X(px), px === 737 ? 2.7 : (py === 78 ? DOCK_WALL_H : 2.4) + 0.1, Z(py)); g.add(cam);
    cam.add(mesh(boxG(0.1, 0.35, 0.1), smat(0xe9ebee), 0, -0.1, 0, false));
    const head = new THREE.Group(); head.userData.dyn = true; cam.add(head);
    head.add(mesh(boxG(0.5, 0.2, 0.2), smat(0xf2f2f0, { roughness: 0.4 }), 0.25, 0.05, 0, false));
    head.add(mesh(cylG(0.07, 0.04, 12), smat(0x111317, { roughness: 0.05 }), 0.51, 0.05, 0, false).rotateZ(Math.PI / 2));
    head.add(mesh(boxG(0.55, 0.03, 0.26), smat(0xe9ebee), 0.25, 0.17, 0, false));
    const ph = px * 0.01;
    anims.push((t) => { head.rotation.y = face + Math.sin(t * 0.25 + ph) * 0.6; head.rotation.z = -0.35; });
  }
  // ink room corner (sign on the wall)
  { const ix = X(90), iz = Z(235);
    const lbl = canvasTex('inkroom', 128, (x, S) => { x.fillStyle = '#fff'; x.fillRect(0, 0, S, S); x.fillStyle = '#c8302e'; x.fillRect(0, 0, S, 36); x.fillStyle = '#fff'; x.font = 'bold 22px Arial'; x.textAlign = 'center'; x.fillText('INK', S / 2, 26); x.fillStyle = '#111'; x.font = 'bold 15px Arial'; ['STORAGE', 'NO SMOKING', 'SDS ON FILE'].forEach((t, i) => x.fillText(t, S / 2, 62 + i * 24)); });
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshStandardMaterial({ map: lbl })); sg.position.set(ix - 1.2, 2.7, iz - 0.5); sg.rotation.y = Math.PI; g.add(sg); }
  // gas unit heaters hung high on the walls (louvered fronts, gas pipe and flue)
  for (const [a, b] of [[48, 330], [48, 560], [200, 690], [450, 690], [700, 690], [160, 85], [1000, 690]]) {
    const e = mountOn(a, b, false);
    e.add(mesh(boxG(1.0, 0.7, 0.7), smat(0xb9bec6, { metalness: 0.4, roughness: 0.4 }), 0, 1.65, 0.45));          // on brackets just under the top of the wall
    for (let k = 0; k < 5; k++) e.add(mesh(boxG(0.9, 0.03, 0.06), smat(0x5d636b), 0, 1.42 + k * 0.11, 0.81, false));
    for (const sx of [-0.4, 0.4]) e.add(mesh(boxG(0.05, 0.05, 0.4), smat(0x2a2d31), sx, 1.95, 0.2, false));
    e.add(mesh(cylG(0.06, 0.3, 8), smat(0x2a2d31), 0.35, 2.12, 0.35, false)); e.add(mesh(boxG(0.05, 0.05, 0.5), smat(0xd6a400), -0.35, 1.9, 0.25, false));
  }
  // offices: a whiteboard (with notes) and a framed picture on the walls of each office
  { const wb = canvasTex('wb', 256, (x, S, r) => { x.fillStyle = '#fbfbf8'; x.fillRect(0, 0, S, S); const cols = ['#1f4fbf', '#c8302e', '#1c1e21', '#1f8f4e'];
      for (let i = 0; i < 9; i++) { x.strokeStyle = cols[i % 4]; x.lineWidth = 3; x.beginPath(); let px = 20, py = 30 + i * 24; x.moveTo(px, py); for (let k = 0; k < 10; k++) { px += 12 + r() * 10; x.lineTo(px, py + (r() - 0.5) * 6); } x.stroke(); }
      x.strokeStyle = '#c8302e'; x.strokeRect(150, 150, 80, 60); });
    const art = (k) => canvasTex('art' + k, 128, (x, S, r) => { const g2 = x.createLinearGradient(0, 0, 0, S); g2.addColorStop(0, ['#7fb3d5', '#f5cba7', '#a9dfbf'][k % 3]); g2.addColorStop(1, ['#2e86c1', '#dc7633', '#27ae60'][k % 3]); x.fillStyle = g2; x.fillRect(0, 0, S, S); x.fillStyle = 'rgba(30,40,50,0.5)'; x.beginPath(); x.moveTo(0, S * 0.7); for (let i = 0; i <= 8; i++) x.lineTo(i * S / 8, S * (0.55 + r() * 0.2)); x.lineTo(S, S); x.lineTo(0, S); x.fill(); });
    [[1048, 168], [1048, 222], [868, 102], [918, 275], [975, 275], [918, 348], [1000, 345], [1045, 345]].forEach(([a, b], i) => {
      const w1 = mountOn(a - 28, b - 4, false); w1.add(mesh(boxG(1.8, 1.1, 0.04), smat(0xffffff, { map: wb, roughness: 0.2 }), 0, 1.6, 0.03)); w1.add(mesh(boxG(1.9, 0.05, 0.1), smat(0xb9bec6, { metalness: 0.6 }), 0, 1.03, 0.06));
      const w2 = mountOn(a + 26, b + 8, false); w2.add(mesh(boxG(0.8, 0.6, 0.04), smat(0x1c1e21), 0, 1.7, 0.02)); w2.add(mesh(boxG(0.7, 0.5, 0.01), smat(0xffffff, { map: art(i) }), 0, 1.7, 0.045, false));
    }); }
  // entrance: concrete planters with flowers and two light bollards
  for (const px of [936, 962]) { g.add(mesh(boxG(1.4, 0.7, 1.4), smat(0xbdb8ae, { map: concreteTex() }), X(px), 0.35, Z(92))); g.add(mesh(boxG(1.3, 0.05, 1.3), smat(0x3b2a1e), X(px), 0.71, Z(92)));
    for (let k = 0; k < 14; k++) g.add(mesh(new THREE.SphereGeometry(0.12, 8, 6), smat([0xd63c6b, 0xf4d03f, 0xffffff, 0x4d8a3a][k % 4]), X(px) - 0.5 + (k % 4) * 0.33, 0.8 + (k % 3) * 0.05, Z(92) - 0.5 + Math.floor(k / 4) * 0.33, false)); }
  for (const px of [940, 958]) { g.add(mesh(cylG(0.12, 1.0, 12), smat(0x2a2d31, { metalness: 0.4 }), X(px), 0.5, Z(84))); g.add(mesh(cylG(0.11, 0.12, 12), smat(0xfff6dd, { emissive: 0xfff2cc, emissiveIntensity: 0.8 }), X(px), 0.95, Z(84), false)); }
  // die carts parked by the flatbed die cutters (a cutting die standing in each)
  for (const [px, py] of [[1010, 612], [650, 385]]) { const cx = X(px), cz = Z(py);
    g.add(mesh(boxG(1.6, 0.08, 0.8), smat(0x5d636b, { metalness: 0.5 }), cx, 0.35, cz)); for (const sx of [-0.7, 0.7]) for (const sz of [-0.3, 0.3]) { g.add(mesh(boxG(0.06, 0.3, 0.06), smat(0x5d636b), cx + sx, 0.2, cz + sz)); g.add(mesh(new THREE.SphereGeometry(0.07, 8, 6), smat(0x1c1e21), cx + sx, 0.07, cz + sz)); }
    for (const sz of [-0.25, 0.25]) g.add(mesh(boxG(1.6, 0.6, 0.05), smat(0x5d636b, { metalness: 0.5 }), cx, 0.7, cz + sz));
    g.add(mesh(boxG(1.5, 1.2, 0.06), smat(0xffffff, { map: dieTex(1), roughness: 0.8 }), cx, 1.0, cz)); }
  // rotary cutting die rack along the south wall: blue upright frames dividing bays, cross bars at every level,
  // curved plywood rotary dies lying on the bars like half pipes (arch up), two per bay on each level
  const dieRack = (cx, cz, rot, L, bays) => { const Dd = 1.1, H = 2.7, levels = 5, frame = smat(0x1f4fbf, { roughness: 0.45, metalness: 0.35 });
    const r = new THREE.Group(); r.position.set(cx, 0, cz); r.rotation.y = rot; g.add(r); // front (sign side) faces local -z
    for (let b = 0; b <= bays; b++) { const x = -L / 2 + (b * L) / bays;
      for (const sz of [-1, 1]) r.add(mesh(boxG(0.08, H, 0.08), frame, x, H / 2, sz * (Dd / 2 - 0.04)));               // uprights
      for (const y of [0.08, H - 0.05]) r.add(mesh(boxG(0.06, 0.06, Dd), frame, x, y, 0));                             // frame ties
      for (let k = 0; k < 3; k++) { const br = mesh(boxG(0.03, Math.hypot(Dd, H / 3), 0.03), frame, x, H / 6 + (k * H) / 3, 0, false); br.rotation.x = (k % 2 ? 1 : -1) * Math.atan2(Dd, H / 3); r.add(br); } } // side bracing
    for (const sz of [-1, 1]) r.add(mesh(boxG(L, 0.08, 0.08), frame, 0, H - 0.05, sz * (Dd / 2 - 0.04)));              // top beams
    const ply = smat(0xc9a36a, { map: dieTex(2), roughness: 0.85, side: THREE.DoubleSide }), rub = smat(0xd8452e, { roughness: 0.8 }), rub2 = smat(0xf08a24, { roughness: 0.8 });
    const rad = 0.42, dieL = Dd - 0.12;
    if (!gcache.has('rdarch')) gcache.set('rdarch', new THREE.CylinderGeometry(rad, rad, dieL, 18, 1, true, Math.PI / 2, Math.PI).rotateX(Math.PI / 2));
    for (let lv = 0; lv < levels; lv++) {
      const y = 0.2 + lv * ((H - 0.45) / levels);
      for (const sz of [-1, 1]) r.add(mesh(cylG(0.025, L, 6), frame, 0, y, sz * (Dd / 2 - 0.12), false).rotateZ(Math.PI / 2)); // cross bars the dies rest on
      for (let b = 0; b < bays; b++) for (let k = 0; k < 2; k++) {
        if ((lv * 5 + b * 3 + k) % 7 === 3) continue;                                                                  // an empty spot
        const x = -L / 2 + (b * L) / bays + (L / bays) * (0.27 + k * 0.46);
        const d = new THREE.Mesh(gcache.get('rdarch'), ply); d.position.set(x, y + 0.03, 0); d.castShadow = lv === levels - 1; r.add(d);
        for (let j = 0; j < 3; j++) { const a = -0.9 + j * 0.9, st = mesh(boxG(0.06, 0.05, dieL * 0.7), (j + lv) % 2 ? rub : rub2, x + Math.sin(a) * (rad + 0.02), y + 0.03 + Math.cos(a) * (rad + 0.02), 0, false); st.rotation.z = -a; r.add(st); } // rubber strips on the die
        r.add(mesh(boxG(0.16, 0.08, 0.005), smat([0xffffff, 0xfff3a0, 0xd6ecff][(b + lv + k) % 3]), x, y + 0.2, -dieL / 2 - 0.005, false)); // die number tag on the edge
      }
    }
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.3), smat(0xffffff, { map: canvasTex('rdcrack', 128, (x, S) => { x.fillStyle = '#1d2a4f'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.font = 'bold 22px Arial'; x.textAlign = 'center'; x.fillText('ROTARY DIES', S / 2, S / 2 + 8); }) }));
    sg.position.set(0, H + 0.25, -Dd / 2 + 0.02); sg.rotation.y = Math.PI; r.add(sg); };
  dieRack(X(862) - 0.3 + 3.8, Z(698) - 0.75, 0, 7.6, 4);                       // south wall, by the break area
  dieRack(X(1075.5) - 0.6, Z(620), Math.PI / 2, 12.0, 6);                     // east wall, south of the man door (faces west)
  // fire sprinkler risers (red pipe, control valve, gauges, alarm bell) and an AED cabinet in the hall
  for (const [a, b] of [[48, 220], [840, 690], [300, 86]]) { const e = mountOn(a, b, false);
    e.add(mesh(cylG(0.16, 3.6, 14), smat(0xc8302e, { roughness: 0.4, metalness: 0.3 }), 0, 1.8, 0.35));
    e.add(mesh(cylG(0.28, 0.25, 14), smat(0xc8302e, { metalness: 0.3 }), 0, 1.1, 0.35)); e.add(mesh(new THREE.TorusGeometry(0.22, 0.03, 6, 16), smat(0xc8302e), 0, 1.1, 0.7, false));
    for (const y of [1.45, 0.75]) { const gg = mesh(cylG(0.08, 0.04, 12), smat(0xf4f5f2), 0.2, y, 0.42, false); gg.rotation.x = Math.PI / 2; e.add(gg); }
    const bell = mesh(new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), smat(0xc8302e, { metalness: 0.4 }), 0, 2.6, 0.2, false); bell.rotation.x = Math.PI / 2; e.add(bell);
    e.add(mesh(boxG(0.4, 0.25, 0.02), smat(0xc8302e), 0, 3.3, 0.05, false)); }
  { const e = mountOn(980, 150, false); e.add(mesh(boxG(0.45, 0.55, 0.2), smat(0xf2f2f0), 0, 1.4, 0.1)); e.add(mesh(boxG(0.35, 0.4, 0.01), smat(0x2fae6a), 0, 1.4, 0.21, false)); e.add(mesh(boxG(0.4, 0.15, 0.01), smat(0x2fae6a), 0, 1.85, 0.02, false)); } // AED
  // the Isowa is down for maintenance: stanchions with a red/white chain, cones, lockout tag on the disconnect, a tech at work
  { const x0 = X(955), x1 = X(1040), z = Z(634);
    for (let k = 0; k <= 4; k++) { const x = x0 + (k * (x1 - x0)) / 4; g.add(mesh(cylG(0.05, 1.0, 8), smat(0xd6dbe1, { metalness: 0.7 }), x, 0.5, z)); g.add(mesh(cylG(0.2, 0.05, 14), smat(0x2a2d31), x, 0.025, z)); g.add(mesh(new THREE.SphereGeometry(0.07, 8, 6), smat(0xc8302e), x, 1.02, z, false));
      if (k < 4) for (let j = 0; j < 8; j++) g.add(mesh(boxG((x1 - x0) / 32, 0.05, 0.05), smat(j % 2 ? 0xffffff : 0xc8302e), x + (j + 0.5) * (x1 - x0) / 32, 0.92 - Math.sin((j + 0.5) / 8 * Math.PI) * 0.18, z, false)); }
    for (const x of [x0 - 0.8, x1 + 0.8]) { g.add(mesh(new THREE.ConeGeometry(0.22, 0.7, 14), smat(0xf26a1b, { roughness: 0.6 }), x, 0.35, z)); g.add(mesh(cylG(0.17, 0.08, 14), smat(0xffffff), x, 0.38, z, false)); g.add(mesh(boxG(0.48, 0.04, 0.48), smat(0xf26a1b), x, 0.02, z)); }
    const sgn = canvasTex('loto', 128, (x, S) => { x.fillStyle = '#c8302e'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.textAlign = 'center'; x.font = 'bold 26px Arial'; x.fillText('DANGER', S / 2, 34); x.font = 'bold 16px Arial'; ['LOCKED OUT', 'DO NOT', 'OPERATE'].forEach((t, i) => x.fillText(t, S / 2, 66 + i * 20)); });
    const tg = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.6), new THREE.MeshStandardMaterial({ map: sgn, side: THREE.DoubleSide })); tg.position.set((x0 + x1) / 2, 0.75, z + 0.02); g.add(tg);
    g.add(mesh(boxG(1.0, 0.9, 0.6), smat(0xb3221f, { metalness: 0.4, roughness: 0.35 }), X(1045), 0.45, Z(626)));          // tool chest
    for (let k = 0; k < 4; k++) g.add(mesh(boxG(0.95, 0.015, 0.01), smat(0x1c1e21), X(1045), 0.2 + k * 0.18, Z(626) + 0.31, false)); }
  // pneumatic trim collection: galvanized spiral duct from each machine's scrap point up to a header along the dock wall,
  // through the wall to a cyclone over the baler (how box plants move trim to the baler)
  { const spiral = canvasTex('spiral', 64, (x, S) => { x.fillStyle = '#c9ced4'; x.fillRect(0, 0, S, S); for (let i = 0; i < S; i += 8) { x.fillStyle = 'rgba(90,96,104,0.55)'; x.fillRect(0, i, S, 2); x.fillStyle = 'rgba(255,255,255,0.35)'; x.fillRect(0, i + 3, S, 1); } });
    spiral.repeat.set(1, 6);
    void spiral; const dm = smat(0xc4c9cf, { map: enamelTex(), metalness: 0.7, roughness: 0.38, userData: { keep: true } }), ringM = smat(0x9ea4ab, { metalness: 0.75, roughness: 0.3 }), hy = 5.6, hz = Z(92);
    const seg = (a, b, r) => { const v = new THREE.Vector3().subVectors(b, a), L = v.length(); const m = mesh(cylG(r, L, 16), dm, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, false); const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize()); m.quaternion.copy(q); g.add(m);
      for (let t = 1.5; t < L; t += 1.5) { const rg = mesh(cylG(r * 1.04, 0.06, 16), ringM, a.x + (v.x * t) / L, a.y + (v.y * t) / L, a.z + (v.z * t) / L, false); rg.quaternion.copy(q); g.add(rg); } /* spiral-lock seams */ g.add(mesh(new THREE.SphereGeometry(r * 1.05, 12, 8), dm, b.x, b.y, b.z, false)); };
    const P = (x, y, z) => new THREE.Vector3(x, y, z);
    seg(P(X(170), hy, hz), P(X(820), hy, hz), 0.42);                                                  // main header along the dock wall
    seg(P(X(404), hy, hz), P(X(404), hy, Z(78) - 3.2), 0.55);                                         // through the wall to the cyclone
    for (const [px, py, w] of [[470, 291, 2.9], [480, 430, 3.6], [560, 520, 5.6], [570, 650, 5.0], [280, 621, 4.0], [560, 361, 2.2]]) { // (the slitters and the big Marumatsu bin their trim: no duct runs over the offices)
      const x = X(px), z = Z(py) + w / 2 + 1.4;
      g.add(mesh(boxG(0.9, 0.6, 0.7), smat(0x9aa1aa, { metalness: 0.6 }), x, 1.3, z));                // pickup hood at the scrap point
      seg(P(x, 1.6, z), P(x, hy - 0.4, z), 0.22); seg(P(x, hy - 0.4, z), P(x, hy, hz), 0.22);          // riser, then across to the header
      for (let k = 1; k < 4; k++) g.add(mesh(boxG(0.05, 0.05, 0.6), smat(0x5d636b), x, hy - 0.4 + 0.35, z - k * (z - hz) / 4, false)); // hanger straps
    }
    for (let x = X(190); x < X(820); x += 6) g.add(mesh(boxG(0.05, DOCK_WALL_H + 1.2 - hy, 0.05), smat(0x5d636b), x, (hy + DOCK_WALL_H + 1.2) / 2, hz, false)); // hangers to the structure
    // cyclone separator on steel legs over the baler, with its blower
    const cx = X(404), cz = Z(78) - 3.2, cy = 7.0;
    g.add(mesh(cylG(1.4, 2.6, 24), dm, cx, cy + 1.3, cz)); g.add(mesh(new THREE.ConeGeometry(1.4, 2.8, 24, 1, true), dm, cx, cy - 1.4, cz).rotateX(Math.PI));
    g.add(mesh(cylG(0.5, 1.2, 16), dm, cx, cy + 3.2, cz)); g.add(mesh(cylG(1.45, 0.1, 24), smat(0x5d636b), cx, cy, cz, false));
    for (const [dx, dz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) g.add(mesh(boxG(0.18, cy + 1.27, 0.18), smat(0x5d636b, { metalness: 0.5 }), cx + dx, (cy - 1.27) / 2, cz + dz));
    g.add(mesh(boxG(1.4, 1.2, 1.1), smat(0x2f5597, { metalness: 0.4 }), cx + 3.0, 5.0, cz)); g.add(mesh(cylG(0.4, 0.8, 16), smat(0x5d636b), cx + 3.0, 5.9, cz)); // blower
  }
  // quality check station at the end of the EMBA line: inspection table, box gauge, tally board (operators pull and check samples)
  { const tx = X(446), tz = Z(347);
    g.add(mesh(boxG(2.4, 0.06, 1.2), smat(0xd8d2c6, { roughness: 0.4 }), tx, 1.0, tz)); for (const sx of [-1.1, 1.1]) for (const sz of [-0.5, 0.5]) g.add(mesh(boxG(0.06, 1.0, 0.06), smat(0x5d636b), tx + sx, 0.5, tz + sz));
    g.add(mesh(boxG(0.9, 0.5, 0.6), smat(C.kraft), tx - 0.5, 1.28, tz)); g.add(mesh(boxG(0.9, 0.02, 0.6), smat(C.kraft2), tx + 0.6, 1.04, tz - 0.1)); // sample box, a flat blank
    g.add(mesh(boxG(0.35, 0.25, 0.3), smat(0xf2c200), tx + 0.8, 1.03, tz + 0.35)); g.add(mesh(boxG(0.25, 0.32, 0.02), smat(0xffffff), tx + 0.2, 1.08, tz + 0.4)); // tape measure, QC sheet
    const qb = canvasTex('qc', 128, (x, S) => { x.fillStyle = '#fff'; x.fillRect(0, 0, S, S); x.fillStyle = '#2f5597'; x.fillRect(0, 0, S, 26); x.fillStyle = '#fff'; x.font = 'bold 18px Arial'; x.textAlign = 'center'; x.fillText('QF120 CHECK', S / 2, 19); x.strokeStyle = '#9aa3b5'; for (let i = 0; i < 6; i++) { x.strokeRect(10, 34 + i * 15, S - 20, 13); } x.fillStyle = '#2fae6a'; for (let i = 0; i < 4; i++) x.fillText('✓', S - 20, 46 + i * 15); });
    const pb = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), new THREE.MeshStandardMaterial({ map: qb })); pb.position.set(tx, 1.9, tz - 0.62); g.add(pb); g.add(mesh(boxG(0.06, 1.0, 0.06), smat(0x5d636b), tx, 1.5, tz - 0.62, false)); }
  // tilt-up wall panels: reveal joints and a navy accent band on the north (dock / lot) face; big company sign over the lot
  { const zf = Z(78) - 0.27;
    for (let px = 150; px <= 925; px += 38) g.add(mesh(boxG(0.06, DOCK_WALL_H, 0.02), smat(0xa9aaa8), X(px), DOCK_WALL_H / 2, zf, false));
    g.add(mesh(boxG(X(931) - X(145), 0.35, 0.03), smat(0x1d2a4f), (X(145) + X(931)) / 2, DOCK_WALL_H - 0.6, zf - 0.01, false));
    const sgT = canvasTex('bldgsign', 512, (x, S) => { x.clearRect(0, 0, S, S); x.fillStyle = '#1d2a4f'; x.font = 'bold 64px Arial'; x.textAlign = 'left'; x.fillText('GOLDENWEST', 70, 150); x.fillStyle = '#f0a020'; x.fillRect(10, 100, 46, 56); x.fillStyle = '#1d2a4f'; x.font = '600 30px Arial'; x.fillText('PACKAGING GROUP', 72, 196); });
    sgT.repeat.set(1, 0.4); sgT.offset.set(0, 0.55);
    const sg = new THREE.Mesh(new THREE.PlaneGeometry(12, 4.8 * 0.4 * 2.5 / 2.5), new THREE.MeshStandardMaterial({ map: sgT, transparent: true })); sg.position.set(X(835), 3.0, zf - 0.03); sg.rotation.y = Math.PI; g.add(sg); }
  // front entrance: aluminium-and-glass storefront with a flat canopy and the company name over the door
  { const cx = X(949), z0 = Z(118), al = smat(0xb9bec6, { metalness: 0.7, roughness: 0.3 });
    g.add(mesh(boxG(3.6, 0.25, 3.0), smat(0xe9ebee, { roughness: 0.5 }), cx, 3.1, z0 - 1.0)); g.add(mesh(boxG(3.6, 0.08, 0.08), smat(0x1d2a4f), cx, 3.0, z0 - 2.5));
    for (const sx of [-1.7, 1.7]) g.add(mesh(cylG(0.1, 3.0, 12), al, cx + sx, 1.5, z0 - 2.3));
    const nt = canvasTex('entr', 256, (x, S) => { x.fillStyle = '#1d2a4f'; x.fillRect(0, 0, S, 48); x.fillStyle = '#fff'; x.font = 'bold 24px Arial'; x.textAlign = 'center'; x.fillText('GOLDENWEST', S / 2, 32); });
    nt.repeat.set(1, 48 / 256); nt.offset.set(0, 1 - 48 / 256);
    const np = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.64), new THREE.MeshStandardMaterial({ map: nt })); np.position.set(cx, 3.1, z0 - 2.51); np.rotation.y = Math.PI; g.add(np); }
  // building shell: tilt-up concrete panels rising to the roof line on all four sides (above the existing walls)
  { const tilt = canvasTex('tilt', 512, (x, S, r) => { grain(x, S, r, [206, 204, 199], 7); blotches(x, S, r, 40, '150,146,140', 0.1, 20, 120); blotches(x, S, r, 30, '235,233,228', 0.12, 20, 90);
      x.fillStyle = 'rgba(120,118,112,0.55)'; x.fillRect(0, 0, 3, S); for (const yy of [S * 0.5]) x.fillRect(0, yy, S, 2);
      x.fillStyle = 'rgba(90,88,84,0.45)'; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { x.beginPath(); x.arc(64 + i * 128, 64 + j * 128, 5, 0, Math.PI * 2); x.fill(); }
      for (let i = 0; i < 12; i++) { x.fillStyle = `rgba(110,100,90,${0.04 + r() * 0.05})`; const xx = r() * S; x.fillRect(xx, 0, 3 + r() * 6, S * (0.3 + r() * 0.7)); } }); // rain streaks
    const tm = smat(0xffffff, { map: tilt, roughness: 0.85 }), TOP = 7.6, cap = smat(0xbfbcb6, { roughness: 0.8 });
    const band = (grp, x1, z1, x2, z2, y0) => { const L = Math.hypot(x2 - x1, z2 - z1), h = TOP - y0; const geo = new THREE.BoxGeometry(L, h, 0.5); const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * L / 9, uv.getY(i) * h / 9 + y0 / 9);
      const m = mesh(geo, tm, (x1 + x2) / 2, y0 + h / 2, (z1 + z2) / 2); m.rotation.y = -Math.atan2(z2 - z1, x2 - x1); grp.add(m);
      const c2 = mesh(boxG(L + 0.1, 0.18, 0.62), cap, (x1 + x2) / 2, TOP + 0.09, (z1 + z2) / 2, false); c2.rotation.y = m.rotation.y; grp.add(c2); };
    const side = (name) => { const grp = new THREE.Group(); grp.userData.dyn = true; grp.name = name; g.add(grp); SHELL.push(grp); return grp; };
    const N = side('n'), Wt = side('w'), S2 = side('s'), E = side('e');
    band(N, X(35), Z(78), X(1078), Z(78), DOCK_WALL_H);
    band(Wt, X(35), Z(78), X(35), Z(698), 2.15);
    band(S2, X(35), Z(698), X(1078), Z(698), 2.15);
    band(E, X(1078), Z(78), X(1078), Z(95), 2.45); band(E, X(1078), Z(318), X(1078), Z(698), 2.45);
    { const x = X(1078), z0 = Z(95), z1 = Z(318), L = z1 - z0, y0 = 2.2, h = TOP - y0, al = smat(0xb9bec6, { metalness: 0.7, roughness: 0.3 }); // the glass carries on up to the roof line
      const gl = new THREE.MeshStandardMaterial({ color: 0x8fb4c8, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.32, depthWrite: false, userData: { keep: true } });
      const pane = new THREE.Mesh(new THREE.BoxGeometry(0.06, h, L), gl); pane.position.set(x, y0 + h / 2, (z0 + z1) / 2); E.add(pane);
      const n = Math.round(L / 1.6); for (let i = 0; i <= n; i++) E.add(mesh(boxG(0.14, h, 0.08), al, x, y0 + h / 2, z0 + (i * L) / n, false));
      for (const y of [y0 + h / 2, TOP - 0.05]) E.add(mesh(boxG(0.16, 0.1, L), al, x, y, (z0 + z1) / 2, false));
      E.add(mesh(boxG(0.62, 0.18, L), cap, x, TOP + 0.09, (z0 + z1) / 2, false)); }
    for (const grp of SHELL) bake(grp); }
  // column grid tags and convex safety mirrors at the blind corners
  COLS.forEach(([a, b], i) => {
    const tag = canvasTex('col' + i, 64, (x, S) => { x.fillStyle = '#1d2a4f'; x.fillRect(0, 0, S, S); x.fillStyle = '#fff'; x.font = 'bold 26px Arial'; x.textAlign = 'center'; x.fillText(String.fromCharCode(65 + (i % 5)) + (Math.floor(i / 5) + 1), S / 2, 42); });
    const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshStandardMaterial({ map: tag })); pl.position.set(X(a), 2.6, Z(b) + 0.32); g.add(pl);
  });
  for (const [a, b, r] of [[630, 330, 0.8], [791, 330, -0.8], [791, 455, -0.8], [484, 180, 0.8]]) {
    const m = new THREE.Group(); m.position.set(X(a), 3.3, Z(b)); m.rotation.y = r; g.add(m);
    m.add(mesh(boxG(0.06, 0.06, 0.7), smat(0x5d636b), 0, 0, 0.55, false));
    const dome = mesh(new THREE.SphereGeometry(0.45, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), smat(0xe9eef3, { metalness: 1, roughness: 0.05, userData: { keep: true } }), 0, 0, 0.95, false); dome.rotation.x = Math.PI / 2; m.add(dome);
    const rim = mesh(new THREE.TorusGeometry(0.45, 0.05, 6, 20), smat(C.amber), 0, 0, 0.95, false); m.add(rim);
  }
  // shop equipment parked around: manual pallet jacks, a rolling ladder at the die racks, hand truck, brooms, trash cans
  const jack = (px, py, r) => { const j = new THREE.Group(); j.position.set(X(px), 0, Z(py)); j.rotation.y = r; g.add(j);
    for (const z of [-0.33, 0.33]) j.add(mesh(boxG(1.5, 0.08, 0.2), smat(0x2a2d31, { metalness: 0.4 }), 0.75, 0.06, z));
    j.add(mesh(boxG(0.3, 0.5, 0.8), smat(0xc8302e, { metalness: 0.3, roughness: 0.4 }), -0.1, 0.25, 0)); const h = mesh(boxG(0.06, 1.2, 0.06), smat(0x2a2d31), -0.35, 0.95, 0); h.rotation.z = 0.35; j.add(h); j.add(mesh(boxG(0.06, 0.06, 0.4), smat(0x1c1e21), -0.55, 1.5, 0));
    j.add(mesh(cylG(0.1, 0.18, 12), smat(0x1c1e21), -0.1, 0.1, 0).rotateX(Math.PI / 2)); };
  jack(845, 262, 0.3); jack(100, 470, -1.2); jack(684, 172, 2.1); /* (out of the forklift aisle at x 708) */
  { const l = new THREE.Group(); l.position.set(X(278), 0, Z(118)); l.rotation.y = Math.PI / 2; g.add(l); // rolling safety ladder
    for (let k = 0; k < 6; k++) l.add(mesh(boxG(0.8, 0.05, 0.28), smat(0x8e959e, { metalness: 0.6 }), 0, 0.35 + k * 0.4, -k * 0.25));
    for (const sx of [-0.42, 0.42]) { const r1 = mesh(boxG(0.06, 2.8, 0.06), smat(C.yellow), sx, 1.3, -0.65); r1.rotation.x = 0.55; l.add(r1); l.add(mesh(boxG(0.06, 1.0, 0.06), smat(C.yellow), sx, 2.95, -1.35)); }
    l.add(mesh(boxG(0.9, 0.06, 0.7), smat(0x8e959e, { metalness: 0.6 }), 0, 2.45, -1.4)); }
  { const ht = new THREE.Group(); ht.position.set(X(560), 0, Z(160)); g.add(ht); ht.add(mesh(boxG(0.5, 0.05, 0.35), smat(0x8e959e, { metalness: 0.6 }), 0.1, 0.03, 0)); for (const z of [-0.2, 0.2]) { const r1 = mesh(boxG(0.05, 1.5, 0.05), smat(0xc8302e), -0.1, 0.75, z); r1.rotation.z = 0.15; ht.add(r1); ht.add(mesh(cylG(0.12, 0.08, 12), smat(0x1c1e21), -0.15, 0.12, z * 1.3).rotateX(Math.PI / 2)); } }
  for (const [px, py] of [[612, 365], [470, 440], [330, 600], [870, 520], [700, 640], [150, 470]]) { g.add(mesh(cylG(0.32, 0.95, 16), smat(0x5d636b, { roughness: 0.6 }), X(px), 0.475, Z(py))); g.add(mesh(cylG(0.34, 0.05, 16), smat(0x3a404b), X(px), 0.97, Z(py))); } // trash cans
  { const br = new THREE.Group(); br.position.set(X(688), 0, Z(150)); g.add(br); // broom & dustpan station
    br.add(mesh(boxG(0.6, 0.06, 0.2), smat(0x2fae6a), 0, 1.6, 0)); for (let k = 0; k < 3; k++) { br.add(mesh(cylG(0.025, 1.5, 6), smat(0x8a6845), -0.2 + k * 0.2, 0.85, 0.1)); br.add(mesh(boxG(0.35, 0.12, 0.08), smat(k ? 0x1c1e21 : 0xc8302e), -0.2 + k * 0.2, 0.1, 0.1)); } }
  // finished goods staged for shipping: painted lanes, stretch-wrapped pallets of bundled boxes, lane signs
  { const wrapM = smat(0xdfe9f0, { transparent: true, opacity: 0.14, roughness: 0.05, metalness: 0.3, depthWrite: false });
    const bund = smat(C.kraft, { map: stackTex(), roughness: 0.9 }), cap = smat(0xd9c39a, { roughness: 0.9 });
    // three lanes running east–west south of the dock, kept clear of the drive-in door's path (flatbeds come in there)
    [232, 256, 280].forEach((ly, li) => {
      const zL = Z(ly);
      const lbl = canvasTex('lane' + li, 128, (c, S) => { c.fillStyle = '#ffffff'; c.fillRect(0, 0, S, S); c.fillStyle = '#1d2a4f'; c.font = 'bold 30px Arial'; c.textAlign = 'center'; c.fillText('LANE', S / 2, 50); c.font = 'bold 54px Arial'; c.fillText(String(li + 1), S / 2, 108); });
      const sg = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), smat(0xffffff, { map: lbl })); sg.rotation.x = -Math.PI / 2; sg.rotation.z = -Math.PI / 2; sg.position.set(X(598) - 3.7, 0.012, zL); void sg; // (floor label removed with the floor markings)
      [578, 598, 618].forEach((px, k) => {
        if ((li + k) % 4 === 3) return; // an empty spot in the lane
        if (li === 2 || (li === 1 && k === 0)) return; // (these spots ran into the EMBA's pre-feeder and outfeed conveyor)
        const x = X(px), z = zL, tiers = (li + k) % 2 ? 2 : 1;
        for (let tier = 0; tier < tiers; tier++) {
          const y0 = tier * 1.55;
          pallet(g, x, y0, z, k + li);
          // bundles of folded boxes: layers of flat bundles, each tied with a strap
          for (let r = 0; r < 4; r++) for (const bz of [-0.33, 0.33]) { g.add(mesh(boxG(1.38, 0.3, 0.62), bund, x, y0 + 0.2 + r * 0.31 + 0.15, z + bz)); g.add(mesh(boxG(0.05, 0.31, 0.63), smat(0xf2f2f0), x + 0.3, y0 + 0.2 + r * 0.31 + 0.155, z + bz, false)); }
          g.add(mesh(boxG(1.42, 0.03, 1.32), cap, x, y0 + 1.46, z));                                         // top sheet
          g.add(mesh(boxG(1.46, 1.08, 1.36), wrapM, x, y0 + 0.95, z, false));                                // stretch wrap
          g.add(mesh(boxG(0.4, 0.3, 0.01), smat(0xffffff), x + 0.3, y0 + 1.1, z + 0.685, false));            // shipping label
        }
      });
    }); }
  bake(g);
}


// =====================================================================
// Furniture kit: offices, break rooms, maintenance shop, design room, restrooms
// =====================================================================
const officeTex = (k) => canvasTex('office' + k, 256, (x, S, r) => {
  x.fillStyle = '#f4f6fa'; x.fillRect(0, 0, S, S);
  x.fillStyle = ['#1f6fd1', '#2b8a3e', '#c0392b', '#6c3fb5'][k % 4]; x.fillRect(0, 0, S, 22);
  x.fillStyle = '#e1e6ee'; x.fillRect(0, 22, 46, S);
  if (k % 3 === 0) { // spreadsheet
    x.strokeStyle = '#cfd6e0'; for (let i = 0; i < 14; i++) { x.beginPath(); x.moveTo(50, 34 + i * 16); x.lineTo(S - 6, 34 + i * 16); x.stroke(); }
    for (let c = 0; c < 5; c++) { x.beginPath(); x.moveTo(50 + c * 41, 26); x.lineTo(50 + c * 41, S - 6); x.stroke(); }
    x.fillStyle = '#5a6478'; for (let i = 0; i < 40; i++) x.fillRect(54 + (i % 5) * 41, 38 + Math.floor(i / 5) * 16, 14 + r() * 18, 5);
  } else if (k % 3 === 1) { // email list
    for (let i = 0; i < 9; i++) { x.fillStyle = i === 2 ? '#dbe8fb' : '#ffffff'; x.fillRect(50, 28 + i * 24, S - 56, 22); x.fillStyle = '#2e333d'; x.fillRect(56, 33 + i * 24, 60 + r() * 50, 5); x.fillStyle = '#9aa3b5'; x.fillRect(56, 42 + i * 24, 100 + r() * 70, 4); }
  } else { // chart dashboard
    x.fillStyle = '#ffffff'; x.fillRect(52, 30, S - 60, 120); x.fillStyle = '#2f5597';
    for (let i = 0; i < 9; i++) { const h = 20 + r() * 90; x.fillRect(62 + i * 21, 146 - h, 14, h); }
    x.strokeStyle = '#f0a020'; x.lineWidth = 3; x.beginPath(); for (let i = 0; i < 9; i++) x.lineTo(69 + i * 21, 60 + r() * 60); x.stroke();
    x.fillStyle = '#ffffff'; x.fillRect(52, 160, S - 60, 88); x.fillStyle = '#9aa3b5'; for (let i = 0; i < 5; i++) x.fillRect(58, 168 + i * 16, 120 + r() * 60, 5);
  }
});
const vendTex = (k) => canvasTex('vend' + k, 128, (x, S, r) => {
  x.fillStyle = '#1a1c20'; x.fillRect(0, 0, S, S);
  const cols = k ? ['#c0392b', '#1f6fd1', '#f0a020', '#2b8a3e', '#ffffff'] : ['#d35400', '#8e44ad', '#27ae60', '#e74c3c', '#f1c40f'];
  for (let row = 0; row < 6; row++) for (let c = 0; c < 6; c++) { x.fillStyle = cols[(row * 3 + c + k) % 5]; x.fillRect(8 + c * 19, 8 + row * 20, k ? 9 : 15, 14); }
  x.fillStyle = 'rgba(255,255,255,0.15)'; x.fillRect(0, 0, S, 4);
});
const tvTex = () => canvasTex('tv', 256, (x, S) => {
  const gr = x.createLinearGradient(0, 0, S, S); gr.addColorStop(0, '#1d2a4f'); gr.addColorStop(1, '#2f5597'); x.fillStyle = gr; x.fillRect(0, 0, S, S);
  x.fillStyle = '#ffffff'; x.font = 'bold 28px Arial'; x.textAlign = 'center'; x.fillText('Q4 PRODUCTION', S / 2, 70);
  x.fillStyle = '#f0a020'; for (let i = 0; i < 6; i++) x.fillRect(40 + i * 30, 200 - (40 + i * 15), 20, 40 + i * 15);
});
function furnishKit(g, anims, scene) {
  const add = (geo, mat, x, y, z, sh = true) => { const o = mesh(geo, mat, x, y, z, sh); g.add(o); return o; };
  const grp = (x, z, rot = 0) => { const q = new THREE.Group(); q.position.set(x, 0, z); q.rotation.y = rot; g.add(q); return q; };
  const B = (q, w, h, d, mat, x, y, z, sh = true) => { const o = mesh(boxG(w, h, d), mat, x, y + h / 2, z, sh); q.add(o); return o; };
  const Cy = (q, r, h, mat, x, y, z, seg = 16) => { const o = mesh(cylG(r, h, seg), mat, x, y + h / 2, z); q.add(o); return o; };
  const M = {
    lam: smat(0xb08a62, { roughness: 0.55 }), white: smat(0xf2f2f0, { roughness: 0.5 }), metal: smat(0x5d636b, { roughness: 0.4, metalness: 0.6 }),
    black: smat(0x1c1e21, { roughness: 0.6 }), fabric: smat(0x2e3440, { roughness: 0.95 }), grey: smat(0x9aa1aa, { roughness: 0.5, metalness: 0.3 }),
    bezel: smat(0x141518, { roughness: 0.3 }), chrome: smat(0xd6dbe1, { roughness: 0.2, metalness: 0.9 }), paper: smat(0xfbfbf8, { roughness: 0.9 }),
    red: smat(0xb3221f, { roughness: 0.4, metalness: 0.3 }), porcelain: smat(0xf7f8f9, { roughness: 0.15 }), stall: smat(0x8a97a8, { roughness: 0.4, metalness: 0.3 }),
    mirror: smat(0xc9d6e3, { roughness: 0.02, metalness: 1, userData: { keep: true } }), wood: smat(0x8a6845, { roughness: 0.7 }),
  };
  const screenM = (k) => smat(0xffffff, { map: officeTex(k), emissive: 0xffffff, emissiveMap: officeTex(k), emissiveIntensity: 0.5, roughness: 0.3 });
  const K = {
    // office chair: five-star base with casters, gas lift, seat, mesh back, arms
    chairOffice(x, z, rot, col = 0x2e3440) {
      const q = grp(x, z, rot), fab = smat(col, { roughness: 0.95 });
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2, leg = mesh(boxG(0.42, 0.05, 0.07), M.black, Math.cos(a) * 0.21, 0.12, Math.sin(a) * 0.21); leg.rotation.y = -a; q.add(leg); q.add(mesh(new THREE.SphereGeometry(0.05, 8, 6), M.black, Math.cos(a) * 0.4, 0.05, Math.sin(a) * 0.4, false)); }
      Cy(q, 0.04, 0.45, M.chrome, 0, 0.12, 0, 10);
      q.add(mesh(rbox(0.62, 0.1, 0.6, 0.04, true), fab, 0, 0.62, 0));
      const back = mesh(rbox(0.08, 0.75, 0.56, 0.04, true), fab, -0.3, 1.05, 0); back.rotation.z = 0.1; q.add(back);
      for (const zz of [-0.3, 0.3]) { B(q, 0.35, 0.04, 0.06, M.black, 0, 0.88, zz); B(q, 0.04, 0.22, 0.04, M.black, -0.1, 0.66, zz); }
      return q;
    },
    // simple stacking chair (break room, waiting area)
    chair(x, z, rot, col = 0x5b6b8a) {
      const q = grp(x, z, rot), sm = smat(col, { roughness: 0.6 });
      for (const [lx, lz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) B(q, 0.04, 0.6, 0.04, M.chrome, lx, 0, lz);
      B(q, 0.5, 0.06, 0.5, sm, 0, 0.6, 0); B(q, 0.06, 0.55, 0.48, sm, -0.24, 0.66, 0);
      return q;
    },
    workstation(x, z, i, compact = false, o = {}) {
      // o.rot: turn the whole desk (0 = the person faces north); o.L: 'left' / 'right' adds a return wing on that end (an L desk)
      const rot = o.rot || 0, q = grp(x, z, rot), w = o.w || (compact ? 2.0 : 2.4), d = 1.15, top = i % 2 ? M.lam : M.white;
      const W = (lx, lz) => [x + lx * Math.cos(rot) + lz * Math.sin(rot), z - lx * Math.sin(rot) + lz * Math.cos(rot)]; // local → world
      B(q, w, 0.06, d, top, 0, 1.0, 0);                                            // desk top
      for (const sx of [-1, 1]) B(q, 0.06, 1.0, d - 0.1, M.metal, sx * (w / 2 - 0.08), 0, 0); // side panels
      if (o.L) { const sx = o.L === 'left' ? -1 : 1, wl = o.Llen || 1.5;           // L return: same top, along the side of the chair
        B(q, 0.65, 0.06, wl, top, sx * (w / 2 - 0.325), 1.0, d / 2 + wl / 2 - 0.02);
        B(q, 0.6, 1.0, 0.06, M.metal, sx * (w / 2 - 0.325), 0, d / 2 + wl - 0.05);
        B(q, 0.4, 0.6, 0.5, M.metal, sx * (w / 2 - 0.3), 0.05, d / 2 + wl - 0.4);     // drawer pedestal under the return
        B(q, 0.3, 0.012, 0.4, M.paper, sx * (w / 2 - 0.35), 1.06, d / 2 + 0.6); }
      B(q, w - 0.2, 0.6, 0.03, M.metal, 0, 0.35, -d / 2 + 0.06);                   // modesty panel
      // screens on arms, keyboard, mouse, phone, mug, papers, desk lamp
      const n = compact ? 1 : 2;
      for (let k = 0; k < n; k++) {
        const sx = n === 1 ? 0 : (k - 0.5) * 0.95;
        B(q, 0.06, 0.32, 0.06, M.black, sx, 1.06, -0.4); B(q, 0.3, 0.02, 0.22, M.black, sx, 1.06, -0.4);
        const mon = new THREE.Group(); mon.position.set(sx, 1.62, -0.36); mon.rotation.y = n === 1 ? 0 : -k * 0.25 + 0.12; q.add(mon);
        mon.add(mesh(boxG(0.88, 0.52, 0.04), M.bezel, 0, 0, 0));
        const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.46), screenM(i + k)); sc.position.set(0, 0, 0.025); mon.add(sc);
      }
      B(q, 0.75, 0.03, 0.24, M.black, 0, 1.06, 0.12); B(q, 0.1, 0.03, 0.15, M.black, 0.6, 1.06, 0.15);
      B(q, 0.25, 0.06, 0.2, M.black, -w / 2 + 0.35, 1.06, -0.25);                  // desk phone
      Cy(q, 0.06, 0.14, smat([0xffffff, 0x2f5597, 0xc0392b][i % 3]), w / 2 - 0.35, 1.06, 0.15, 12); // mug
      for (let k = 0; k < 3 + (i % 3); k++) { const p = B(q, 0.3, 0.012, 0.4, M.paper, -w / 2 + 0.45 + (k % 2) * 0.02, 1.06 + k * 0.012, 0.15); p.rotation.y = (k - 1) * 0.08; }
      if (!compact) { B(q, 0.45, 1.0, 0.75, M.black, w / 2 - 0.45, 0, 0.1); B(q, 0.02, 0.06, 0.06, smat(0x37d67a, { emissive: 0x37d67a, emissiveIntensity: 0.8 }), w / 2 - 0.22, 0.85, 0.48); } // PC tower + power light
      Cy(q, 0.18, 0.4, M.grey, -w / 2 - 0.25, 0, 0.3, 12);                           // waste basket
      { const [cx, cz] = W(0, 0.78 + (o.back || 0)); K.chairOffice(cx, cz, Math.PI / 2 + rot + (i % 3 - 1) * 0.2, [0x2e3440, 0x3c4a63, 0x1c1e21][i % 3]); }
      // someone working at most desks: typing, glancing at the second screen, now and then a sip / phone
      if (o.person !== undefined ? o.person : i % 3 !== 2) {
        const p = person(scene, { skin: SKINS[i % SKINS.length], hat: 0xffffff, vest: [0x2f5597, 0xe9e9e6, 0x9b4d5f, 0x3c4656][i % 4], bald: true, office: true });
        { const [px, pz] = W(0, 0.84 + (o.back || 0)); p.g.position.set(px, -0.27, pz); } p.g.rotation.y = Math.PI / 2 + rot;
        p.legL.rotation.z = p.legR.rotation.z = 1.5; p.knL.rotation.z = p.knR.rotation.z = -1.5;
        const ph = i * 1.7;
        anims.push((t) => {
          const u = (t * 0.07 + ph) % 1;
          const type = u < 0.7, sip = u >= 0.7 && u < 0.8, lean = Math.sin(t * 0.4 + ph) * 0.04;
          p.up.rotation.z = -0.12 + lean; p.up.rotation.y = type ? Math.sin(t * 0.25 + ph) * 0.18 : 0.35;
          if (type) { p.armL.rotation.z = p.armR.rotation.z = 0.75; p.elL.rotation.z = 0.75 + Math.max(0, Math.sin(t * 13 + ph)) * 0.08; p.elR.rotation.z = 0.75 + Math.max(0, Math.sin(t * 11 + ph + 1)) * 0.08; }
          else if (sip) { const k = Math.sin((u - 0.7) / 0.1 * Math.PI); p.armR.rotation.z = 0.5 + k * 0.6; p.elR.rotation.z = 0.6 + k * 1.6; p.armL.rotation.z = 0.7; p.elL.rotation.z = 0.7; }
          else { p.armL.rotation.z = 0.3; p.elL.rotation.z = 0.5; p.armR.rotation.z = 0.2; p.elR.rotation.z = 0.4; }
        });
      }
      return q;
    },
    guestChairs(x, z) { K.chair(x - 0.5, z, -Math.PI / 2, 0x3c4a63); K.chair(x + 0.5, z, -Math.PI / 2, 0x3c4a63); },
    fileCab(x, z, rot, snap = true) {
      const q = grp(x, z, rot); if (snap) CABS.push(q); // pushed back against the nearest wall once the walls are known B(q, 0.75, 1.9, 0.9, M.grey, 0, 0, 0);
      for (let k = 0; k < 4; k++) { B(q, 0.76, 0.02, 0.88, M.black, 0, 0.45 + k * 0.46, 0, false); B(q, 0.3, 0.05, 0.03, M.chrome, 0, 0.25 + k * 0.46, 0.47, false); B(q, 0.12, 0.08, 0.01, M.paper, 0, 0.36 + k * 0.46, 0.46, false); }
    },
    shelf(x, z, rot, k) { // bookcase with binders and boxes
      const q = grp(x, z, rot); B(q, 2.0, 2.2, 0.06, M.lam, 0, 0, -0.27);
      for (const sx of [-1, 1]) B(q, 0.06, 2.2, 0.6, M.lam, sx * 0.98, 0, 0);
      const cols = [0x1f6fd1, 0xc0392b, 0x2b8a3e, 0xf0a020, 0x1d2a4f, 0xffffff, 0x6c3fb5];
      for (let lv = 0; lv < 4; lv++) {
        B(q, 1.9, 0.04, 0.56, M.lam, 0, 0.05 + lv * 0.55, 0);
        let px = -0.88; let j = 0;
        while (px < 0.8) { const bw = 0.08 + ((j * 7 + lv + k) % 3) * 0.02, bh = 0.36 + ((j * 5 + lv) % 3) * 0.05;
          if ((j + lv + k) % 9 === 4) { B(q, 0.35, 0.28, 0.4, smat(C.kraft), px + 0.18, 0.09 + lv * 0.55, 0); px += 0.4; }
          else { B(q, bw, bh, 0.42, smat(cols[(j * 3 + lv + k) % cols.length], { roughness: 0.5 }), px + bw / 2, 0.09 + lv * 0.55, 0, false); px += bw + 0.005; }
          j++; }
      }
    },
    plant(x, z, k) {
      const q = grp(x, z, k); Cy(q, 0.26, 0.5, smat([0xe8e4dc, 0x3a3f46, 0xb5654a][k % 3], { roughness: 0.6 }), 0, 0, 0, 16);
      Cy(q, 0.24, 0.02, smat(0x3b2a1e), 0, 0.49, 0, 16);
      const leaf = smat([0x3f7a34, 0x4d8a3a, 0x356b2c][k % 3], { map: leafTex(), roughness: 0.8 });
      for (let i = 0; i < 7; i++) { const a = i * 2.4 + k, l = mesh(new THREE.SphereGeometry(0.22, 10, 8), leaf, Math.cos(a) * 0.15, 0.85 + (i % 3) * 0.28, Math.sin(a) * 0.15); l.scale.set(1, 1.4, 0.6); l.rotation.y = a; q.add(l); }
    },
    printer(x, z) { const q = grp(x, z, 0); B(q, 0.9, 0.85, 0.7, M.metal, 0, 0, 0); B(q, 0.85, 0.5, 0.65, smat(0xe4e6e9), 0, 0.85, 0); B(q, 0.5, 0.02, 0.35, M.paper, 0, 1.36, 0.1); B(q, 0.2, 0.08, 0.12, smat(0x2f5597, { emissive: 0x2f5597, emissiveIntensity: 0.5 }), 0.25, 1.35, 0.25, false); },
    bigTable(x, z, w, d, top, chairs, samples = false, rot = 0) {
      const q = grp(x, z, rot), Wt = (lx, lz) => [x + lx * Math.cos(rot) + lz * Math.sin(rot), z - lx * Math.sin(rot) + lz * Math.cos(rot)];
      B(q, w, 0.08, d, smat(top, { roughness: 0.45 }), 0, 0.98, 0);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(q, 0.1, 0.98, 0.1, M.metal, sx * (w / 2 - 0.3), 0, sz * (d / 2 - 0.25));
      const n = Math.max(2, Math.round(w / 1.3));
      if (chairs) for (let i = 0; i < n; i++) for (const sz of [-1, 1]) {
        const [cx, cz] = Wt(-w / 2 + 0.65 + (i * (w - 1.3)) / (n - 1), sz * (d / 2 + 0.5)), cr = (sz > 0 ? Math.PI / 2 : -Math.PI / 2) + rot;
        if (chairs === 'office') K.chairOffice(cx, cz, cr, 0x1c1e21); else K.chair(cx, cz, cr, chairs);
      }
      if (chairs === 'office') { for (let i = 0; i < 4; i++) { B(q, 0.35, 0.02, 0.45, M.paper, -w / 3 + i * 0.9, 1.06, 0.3 * (i % 2 ? 1 : -1)); } Cy(q, 0.15, 0.08, M.black, 0, 1.06, 0, 16); } // notes + speakerphone
      if (samples) for (let i = 0; i < 7; i++) { const bw = 0.5 + (i % 3) * 0.2; B(q, bw, 0.3 + (i % 2) * 0.25, 0.45, smat(i % 2 ? C.kraft : 0xf2f2f0), -w / 2 + 0.6 + i * 0.95, 1.06, ((i * 5) % 3 - 1) * 0.6); }
    },
    lunchTable(x, z, w, d, n) {
      const q = grp(x, z, 0); B(q, w, 0.06, d, smat(0xe9e6df, { roughness: 0.4 }), 0, 0.98, 0); Cy(q, 0.06, 0.98, M.chrome, -w / 3, 0, 0, 10); Cy(q, 0.06, 0.98, M.chrome, w / 3, 0, 0, 10);
      for (let i = 0; i < n; i++) for (const sz of [-1, 1]) K.chair(x - w / 2 + w / (n * 2) + (i * w) / n, z + sz * (d / 2 + 0.4), sz > 0 ? Math.PI / 2 : -Math.PI / 2, [0x2f5597, 0xc0392b][i % 2]);
      B(q, 0.25, 0.02, 0.35, M.paper, -0.4, 1.04, 0.1); Cy(q, 0.05, 0.16, smat(0xc0392b), 0.3, 1.04, -0.2, 10); // napkin + soda can
    },
    // steel picnic table: perforated top and benches on a welded frame (seat at chair height, top at table height)
    picnic(x, z, w) {
      const q = grp(x, z, 0), st = smat(0x7d8a96, { roughness: 0.45, metalness: 0.55 }), fr = smat(0x4d5560, { roughness: 0.4, metalness: 0.6 });
      for (let k = 0; k < 6; k++) B(q, w, 0.04, 0.15, st, 0, 0.98, -0.42 + k * 0.168);                       // top slats
      for (const sz of [-1, 1]) for (let k = 0; k < 2; k++) B(q, w, 0.04, 0.14, st, 0, 0.62, sz * (0.72 + k * 0.16)); // bench slats
      for (const sx of [-w / 2 + 0.3, w / 2 - 0.3]) {
        for (const sz of [-1, 1]) { const lg = mesh(boxG(0.06, 1.1, 0.06), fr, sx, 0.5, sz * 0.45); lg.rotation.x = sz * 0.42; q.add(lg); } // A-frame legs
        B(q, 0.07, 0.06, 1.95, fr, sx, 0.55, 0); B(q, 0.07, 0.06, 0.95, fr, sx, 0.94, 0);                        // seat and top cross bars
      }
      B(q, 0.25, 0.02, 0.35, M.paper, -0.4, 1.0, 0.1); Cy(q, 0.05, 0.16, smat(0xc0392b), 0.3, 1.0, -0.2, 10);      // napkin + soda can
    },
    vending(x, z, rot, k) {
      const q = grp(x, z, rot); B(q, 1.3, 2.6, 1.1, smat(k ? 0xb3221f : 0x1f4f9c, { roughness: 0.4, metalness: 0.3 }), 0, 0, 0);
      const front = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 1.9), smat(0xffffff, { map: vendTex(k), emissive: 0xffffff, emissiveMap: vendTex(k), emissiveIntensity: 0.35 })); front.position.set(-0.15, 1.45, 0.56); q.add(front);
      B(q, 0.25, 0.7, 0.02, M.black, 0.45, 1.2, 0.56, false); B(q, 0.7, 0.25, 0.02, M.black, -0.15, 0.25, 0.56, false);
    },
    counter(x, z, rot, w, appliances) {
      const q = grp(x, z, rot); B(q, w, 1.0, 0.8, smat(0x6b7a8f, { roughness: 0.5 }), 0, 0, 0); B(q, w + 0.05, 0.06, 0.85, smat(0xd8d2c6, { roughness: 0.3 }), 0, 1.0, 0);
      for (let k = 0; k < Math.floor(w / 0.75); k++) B(q, 0.02, 0.9, 0.01, M.black, -w / 2 + (k + 1) * 0.75, 0.05, 0.41, false); // cabinet doors
      B(q, 0.7, 0.02, 0.5, M.chrome, -w / 2 + 0.6, 1.07, 0); Cy(q, 0.03, 0.35, M.chrome, -w / 2 + 0.6, 1.07, -0.3, 8); // sink + faucet
      if (appliances) { B(q, 0.75, 0.45, 0.55, smat(0x2a2d31, { roughness: 0.3 }), w / 2 - 0.55, 1.06, 0); B(q, 0.4, 0.3, 0.02, smat(0x111317, { roughness: 0.05 }), w / 2 - 0.65, 1.15, 0.28, false); // microwave
        B(q, 0.35, 0.5, 0.35, M.black, 0, 1.06, -0.1); Cy(q, 0.09, 0.2, smat(0x3b2a1e, { roughness: 0.1 }), 0, 1.12, 0.05, 12); } // coffee maker + pot
    },
    fridge(x, z, rot) { const q = grp(x, z, rot); B(q, 1.0, 2.4, 0.95, smat(0xdfe3e8, { roughness: 0.2, metalness: 0.6 }), 0, 0, 0); B(q, 1.0, 0.02, 0.02, M.black, 0, 1.55, 0.48, false); for (const y of [1.0, 1.85]) B(q, 0.04, 0.5, 0.05, M.chrome, 0.4, y, 0.5, false); },
    waterCooler(x, z, rot = 0) { const q = grp(x, z, rot); B(q, 0.45, 1.05, 0.45, M.white, 0, 0, 0); Cy(q, 0.18, 0.55, smat(0x6fa8dc, { transparent: true, opacity: 0.6, roughness: 0.05 }), 0, 1.05, 0, 16); B(q, 0.06, 0.06, 0.04, smat(0x1f6fd1), -0.08, 0.8, 0.24, false); B(q, 0.06, 0.06, 0.04, M.red, 0.08, 0.8, 0.24, false); },
    reception(x, z) {
      const q = grp(x, z, 0); B(q, 3.4, 1.4, 0.3, M.white, 0, 0, 0.35); B(q, 3.6, 0.06, 0.55, smat(0x2f5597, { roughness: 0.3 }), 0, 1.4, 0.3);
      B(q, 3.2, 0.06, 0.9, M.lam, 0, 1.0, -0.2); B(q, 3.4, 0.25, 0.04, smat(0xd8d2c6), 0, 0.5, 0.52, false);
      const mon = new THREE.Group(); mon.position.set(0.5, 1.6, -0.2); q.add(mon); mon.rotation.y = Math.PI; mon.add(mesh(boxG(0.88, 0.52, 0.04), M.bezel, 0, 0, 0)); const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.46), screenM(1)); sc.position.z = 0.025; mon.add(sc);
      K.chairOffice(x + 0.5, z - 0.9, -Math.PI / 2);
    },
    tv(x, z, rot) { const q = grp(x, z, rot); B(q, 2.6, 1.5, 0.08, M.bezel, 0, 1.4, 0); const sc = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 1.4), smat(0xffffff, { map: tvTex(), emissive: 0xffffff, emissiveMap: tvTex(), emissiveIntensity: 0.6 })); sc.position.set(0, 2.15, -0.045); sc.rotation.y = Math.PI; q.add(sc); },
    workbench(x, z, rot) {
      const q = grp(x, z, rot); B(q, 5, 0.12, 1.4, smat(0x9b7a52, { roughness: 0.8 }), 0, 1.0, 0);
      for (const sx of [-2.3, 0, 2.3]) for (const sz of [-0.6, 0.6]) B(q, 0.12, 1.0, 0.12, M.grey, sx, 0, sz);
      B(q, 4.8, 0.05, 1.3, M.grey, 0, 0.3, 0);                                         // lower shelf
      B(q, 0.5, 0.25, 0.3, smat(0x1f4f9c, { metalness: 0.5, roughness: 0.4 }), -1.9, 1.12, 0.5); B(q, 0.08, 0.08, 0.6, M.chrome, -1.9, 1.25, 0.6); // vise
      for (let k = 0; k < 6; k++) { const t = B(q, 0.35, 0.05, 0.08, [M.red, M.black, smat(0xf0a020)][k % 3], -0.8 + k * 0.4, 1.12, ((k * 7) % 3 - 1) * 0.3, false); t.rotation.y = k; } // tools lying around
      B(q, 0.5, 0.35, 0.35, M.red, 1.6, 1.12, 0); Cy(q, 0.12, 0.2, smat(0x2b8a3e), 1.1, 1.12, -0.3, 10); // toolbox + parts can
      for (let k = 0; k < 4; k++) B(q, 0.5, 0.3, 0.4, smat([0x1f4f9c, 0xc0392b, 0xf0a020, 0x2b8a3e][k]), -1.6 + k * 1.1, 0.35, 0, false); // bins on the shelf
    },
    pegboard(x, z, rot) {
      const q = grp(x, z, rot); B(q, 4.6, 1.6, 0.05, smat(0xc8a878, { roughness: 0.9 }), 0, 1.4, 0);
      const cols = [0xc0392b, 0x1c1e21, 0xf0a020, 0x8e959e, 0x1f4f9c];
      for (let k = 0; k < 22; k++) { const t = B(q, 0.06 + (k % 3) * 0.04, 0.3 + (k % 4) * 0.12, 0.05, smat(cols[k % 5], { metalness: k % 5 === 3 ? 0.8 : 0.2, roughness: 0.4 }), -2.1 + (k % 11) * 0.42, 1.55 + Math.floor(k / 11) * 0.7, 0.05, false); t.rotation.z = ((k * 13) % 5 - 2) * 0.12; }
    },
    toolChest(x, z, rot, col = 0xb3221f) {
      const q = grp(x, z, rot), cm = smat(col, { roughness: 0.3, metalness: 0.4 });
      B(q, 1.5, 1.5, 0.8, cm, 0, 0.12, 0); B(q, 1.45, 0.5, 0.75, cm, 0, 1.62, 0);
      for (let k = 0; k < 8; k++) { B(q, 1.4, 0.015, 0.01, M.black, 0, 0.3 + k * 0.17, 0.41, false); B(q, 1.2, 0.03, 0.04, M.chrome, 0, 0.36 + k * 0.17, 0.42, false); }
      for (const sx of [-0.6, 0.6]) for (const sz of [-0.3, 0.3]) q.add(mesh(new THREE.SphereGeometry(0.07, 8, 6), M.black, sx, 0.07, sz, false));
    },
    partsShelf(x, z, rot) {
      const q = grp(x, z, rot);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(q, 0.06, 2.4, 0.06, M.grey, sx * 1.6, 0, sz * 0.35);
      const cols = [0x1f4f9c, 0xc0392b, 0xf0a020, 0x2b8a3e];
      for (let lv = 0; lv < 5; lv++) { B(q, 3.2, 0.03, 0.75, M.grey, 0, 0.1 + lv * 0.55, 0);
        for (let k = 0; k < 7; k++) { const bin = B(q, 0.38, 0.25, 0.55, smat(cols[(k + lv) % 4], { roughness: 0.6 }), -1.35 + k * 0.45, 0.13 + lv * 0.55, 0, false); B(q, 0.15, 0.06, 0.005, M.paper, -1.35 + k * 0.45, 0.25 + lv * 0.55, 0.28, false); } }
    },
    drillPress(x, z) { const q = grp(x, z, 0); B(q, 0.7, 0.08, 0.5, M.metal, 0, 0, 0); Cy(q, 0.06, 1.9, M.chrome, 0, 0, -0.1, 10); B(q, 0.5, 0.4, 0.4, smat(0x2b6b4a, { metalness: 0.4, roughness: 0.4 }), 0, 1.6, 0); Cy(q, 0.03, 0.3, M.chrome, 0, 1.3, 0.05, 8); B(q, 0.45, 0.04, 0.4, M.metal, 0, 0.9, 0.05); },
    welder(x, z) { const q = grp(x, z, 0); B(q, 0.7, 0.9, 0.5, smat(0x1f4f9c, { metalness: 0.4, roughness: 0.4 }), 0, 0.15, 0); Cy(q, 0.15, 1.4, smat(0x3a6b3a), 0.45, 0, 0, 12); for (const sx of [-0.25, 0.25]) q.add(mesh(new THREE.SphereGeometry(0.1, 8, 6), M.black, sx, 0.1, 0.2, false)); },
    restroom(x, z) {
      const q = grp(x, z, 0);
      for (const sz of [-0.7, 0.7]) B(q, 1.4, 1.8, 0.04, M.stall, -0.5, 0.15, sz);       // stall walls
      const dr = B(q, 0.04, 1.6, 1.3, M.stall, 0.22, 0.2, 0); dr.rotation.y = 0.35;     // stall door, ajar
      B(q, 0.05, 0.08, 0.15, M.chrome, 0.22, 1.0, 0.4, false);
      B(q, 0.35, 0.6, 0.45, M.porcelain, -0.95, 0.45, 0); q.add(mesh(new THREE.SphereGeometry(0.25, 14, 10), M.porcelain, -0.6, 0.45, 0)); B(q, 0.5, 0.05, 0.42, M.porcelain, -0.55, 0.72, 0); // toilet
      Cy(q, 0.08, 0.15, M.chrome, -0.6, 1.2, 0.6, 10);                                    // paper holder
      B(q, 0.55, 0.85, 0.5, smat(0x6b7a8f), 0.95, 0, 0); B(q, 0.6, 0.06, 0.55, smat(0xd8d2c6, { roughness: 0.2 }), 0.95, 0.85, 0); // vanity
      Cy(q, 0.15, 0.04, M.porcelain, 0.95, 0.91, 0, 14); Cy(q, 0.025, 0.2, M.chrome, 1.12, 0.91, 0, 8);
      B(q, 0.03, 0.7, 0.55, M.mirror, 1.24, 1.35, 0, false);                              // mirror
      B(q, 0.12, 0.35, 0.3, M.white, 1.2, 1.15, -0.45, false);                            // towel dispenser
    },
    // design room sample maker: flatbed cutting table, gantry with a cutting head that sweeps back and forth
    sampleCutter(x, z, an, rot = 0) {
      const q = grp(x, z, rot);
      B(q, 5.0, 0.95, 2.2, smat(0xe6e8eb, { roughness: 0.5 }), 0, 0, 0); B(q, 5.1, 0.06, 2.3, smat(0x30353c, { roughness: 0.8 }), 0, 0.95, 0); // table + cutting mat
      for (const sz of [-1.15, 1.15]) B(q, 5.0, 0.12, 0.12, M.metal, 0, 1.0, sz);         // rails
      const gan = D(new THREE.Group()); q.add(gan);
      gan.add(mesh(boxG(0.3, 0.35, 2.5), smat(0xe9ebee, { roughness: 0.4 }), 0, 1.35, 0)); for (const sz of [-1.2, 1.2]) gan.add(mesh(boxG(0.35, 0.4, 0.15), M.metal, 0, 1.15, sz));
      const head = D(mesh(boxG(0.3, 0.4, 0.3), smat(0x2f5597, { metalness: 0.4, roughness: 0.4 }), 0.25, 1.25, 0)); gan.add(head);
      const sh = B(q, 1.6, 0.01, 1.2, smat(0xf2f2f0), -1.0, 1.02, 0); B(q, 1.2, 0.012, 0.9, smat(C.kraft), 1.3, 1.02, 0.2);
      B(q, 0.9, 0.8, 0.6, M.metal, 2.8, 0, 1.2); // controller
      an.push((t) => { gan.position.x = Math.sin(t * 0.6) * 2.1; head.position.z = Math.sin(t * 1.7) * 0.9; });
    },
  };
  return K;
}

// =====================================================================
// Machines
// =====================================================================
// satin enamel paint on steel: faint orange-peel, light scuffs and a little grime toward the bottom
const enamelTex = () => canvasTex('enamel', 256, (x, S, r) => {
  grain(x, S, r, [246, 246, 244], 5, true);
  for (let i = 0; i < 40; i++) { x.fillStyle = `rgba(90,85,80,${0.02 + r() * 0.04})`; x.beginPath(); x.ellipse(r() * S, r() * S, 4 + r() * 18, 2 + r() * 6, r() * 3, 0, 7); x.fill(); }
  for (let i = 0; i < 25; i++) { x.strokeStyle = `rgba(120,115,110,${0.05 + r() * 0.08})`; x.lineWidth = 0.6; x.beginPath(); const a = r() * S, b = r() * S; x.moveTo(a, b); x.lineTo(a + (r() - 0.5) * 30, b + (r() - 0.5) * 8); x.stroke(); }
});
const enamelRough = () => canvasTex('enamelR', 128, (x, S, r) => { grain(x, S, r, [120, 120, 120], 40, true); }, false);
// generic machine detailing: panel seams, louvred vents, bolt heads, warning and lock-out labels on big cabinets
const warnTex = () => canvasTex('warnlbl', 128, (x, S) => {
  x.fillStyle = '#f7f7f2'; x.fillRect(0, 0, S, S); x.fillStyle = '#f2c200'; x.fillRect(0, 0, S, S * 0.42);
  x.fillStyle = '#111'; x.beginPath(); x.moveTo(S / 2, 6); x.lineTo(S / 2 + 24, 48); x.lineTo(S / 2 - 24, 48); x.closePath(); x.fill();
  x.fillStyle = '#f2c200'; x.beginPath(); x.moveTo(S / 2, 16); x.lineTo(S / 2 + 15, 42); x.lineTo(S / 2 - 15, 42); x.closePath(); x.fill();
  x.fillStyle = '#111'; x.fillRect(S / 2 - 2, 22, 4, 12); x.fillRect(S / 2 - 2, 37, 4, 4);
  x.font = 'bold 15px Arial'; x.textAlign = 'center'; x.fillText('WARNING', S / 2, 70); x.font = '10px Arial'; x.fillText('Moving parts can', S / 2, 88); x.fillText('crush and cut.', S / 2, 101); x.fillText('Lock out before service', S / 2, 116);
});
function detailBoxes(ctx, list) {
  const seam = smat(0x3a3e45, { roughness: 0.7 }), ventM = smat(0x2b2f35, { roughness: 0.6 }), bolt = smat(0x9aa1aa, { metalness: 0.8, roughness: 0.35 });
  const lbl = smat(0xffffff, { map: warnTex(), roughness: 0.5 });
  list.forEach(({ o, w, h, d, parent }, i) => {
    if (o.rotation.x || o.rotation.y || o.rotation.z || o.parent !== parent) return;
    const { x, y, z } = o.position, y0 = y - h / 2;
    for (const sd of [-1, 1]) {
      // long faces (±z when the box is long in x, else ±x)
      const alongX = w >= d, L = alongX ? w : d, T = alongX ? d : w, n = Math.max(1, Math.round(L / 1.15));
      const put = (u, yy, sx, sy, sz, mat) => { const m = alongX ? mesh(boxG(sx, sy, sz), mat, x + u, yy, z + sd * (T / 2 + sz / 2 - 0.004), false) : mesh(boxG(sz, sy, sx), mat, x + sd * (T / 2 + sz / 2 - 0.004), yy, z + u, false); parent.add(m); return m; };
      for (let k = 1; k < n; k++) put(-L / 2 + (k * L) / n, y, 0.018, h * 0.84, 0.012, seam);                                  // panel seams
      for (let k = 0; k <= n; k++) for (const yy of [y0 + 0.12, y0 + h - 0.12]) put(-L / 2 + 0.1 + (k * (L - 0.2)) / n, yy, 0.035, 0.035, 0.02, bolt); // bolts at the panel corners
      if ((i + (sd > 0 ? 0 : 1)) % 2 === 0 && h > 1.1) {                                                                       // louvred cooling vent
        const vw = Math.min(0.7, L / n * 0.6), u = -L / 2 + (L / n) * 0.5;
        put(u, y0 + 0.45, vw + 0.06, 0.42, 0.012, seam);
        for (let k = 0; k < 6; k++) put(u, y0 + 0.28 + k * 0.065, vw, 0.025, 0.03, ventM);
      }
      if (sd > 0 && h > 1.2 && i % 2 === 0) {                                                                                     // warning label
        const p = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.28), lbl), u = L / 2 - Math.min(0.5, L * 0.2);
        if (alongX) { p.position.set(x + u, y0 + h * 0.72, z + T / 2 + 0.012); } else { p.position.set(x + T / 2 + 0.012, y0 + h * 0.72, z + u); p.rotation.y = Math.PI / 2; }
        parent.add(p);
      }
    }
    for (const yy of [y0 + 0.02]) { const kick = mesh(boxG(w + 0.02, 0.06, d + 0.02), smat(0x2e3238, { roughness: 0.8 }), x, yy + 0.03, z, false); parent.add(kick); } // dark base / kick plate
  });
}
function buildMachines(scene, anims, machines, pickables) {
  // haloTex: soft blue glow under a selected machine
  const hc = document.createElement('canvas'); hc.width = hc.height = 128;
  const hx = hc.getContext('2d'); const grd = hx.createRadialGradient(64, 64, 10, 64, 64, 64);
  grd.addColorStop(0, 'rgba(70,110,255,0.9)'); grd.addColorStop(0.6, 'rgba(70,110,255,0.35)'); grd.addColorStop(1, 'rgba(70,110,255,0)');
  hx.fillStyle = grd; hx.fillRect(0, 0, 128, 128);
  const haloTex = new THREE.CanvasTexture(hc);

  // machine paint: most machines are white with blue trim; the Marumatsu die cutters are green
  const THEME = { body: C.body, body2: C.body2, accent: C.blue, accent2: C.blueSoft };
  const GREEN = { body: 0xd6e7d4, body2: 0xb7d1b8, accent: 0x2e7d4f, accent2: 0x5c9f6e };
  const INKS = [0x1f4fbf, 0xd0312d, 0x23262d, 0x1f8f4e];
  const STEEL = 0xc3c9d3, DARK = 0x4a505b;
  const glassM = smat(0x9fc3e8, { transparent: true, opacity: 0.42, roughness: 0.08, metalness: 0.2 });
  const chromeM = smat(0xd9dee6, { roughness: 0.25, metalness: 0.75 });

  function machine(id, name, type, fn) {
    const group = new THREE.Group(); scene.add(group);
    const mats = [];
    const mm = new Map();
    const mAnims = { push: (f) => anims.push((t, dt) => { if (!EMERG.mode && !SHIFT.off && !OFF.has(id) && LIVE.get(id)?.st !== 'stop') f(t, dt); }) }; // machines stop during a drill (and stay still when switched off)
    const ctx = {
      g: group, anims: mAnims, id, name, th: THEME, ink: 0,
      brand: (name.match(/EMBA|McKinley|Marumatsu|Isowa|Shanghai|Jumbo/i) || [''])[0],
      m(color, extra) { const k = color + matKey(extra || {}); if (!mm.has(k)) { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.12, ...(KRAFT.has(color) ? { map: boardTex(), roughness: 0.9 } : {}), ...(extra || {}) }); mm.set(k, m); mats.push(m); } return mm.get(k); },
      box(w, h, d, color, x, y, z, r = 0.14, parent = group) { const o = KRAFT.has(color) ? mesh(stackBox(w, h, d), stackMats(), x, y + h / 2, z) : mesh(rbox(w, h, d, r), this.m(color), x, y + h / 2, z); parent.add(o); if (h >= 0.9 && Math.max(w, d) >= 1.0 && !KRAFT.has(color)) bigBoxes.push({ o, w, h, d, parent, color }); return o; },
      cyl(rad, h, color, x, y, z, seg = 14, parent = group) { const o = mesh(cylG(rad, h, seg), this.m(color), x, y, z); parent.add(o); return o; },
      // plain box (bottom at y): small parts
      pb(w, h, d, color, x, y, z, parent = group) { const o = mesh(boxG(w, h, d), this.m(color), x, y + h / 2, z); o.castShadow = h > 0.35 || w > 0.8 || d > 0.8; parent.add(o); return o; },
      glass(w, h, d, x, y, z, parent = group) { const o = mesh(boxG(w, h, d), glassM, x, y + h / 2, z, false); parent.add(o); return o; },
      chrome(rad, h, x, y, z, parent = group, seg = 12) { const o = mesh(cylG(rad, h, seg), chromeM, x, y, z, false); parent.add(o); return o; },
      tube(pts, r, color, parent = group) {
        const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
        const o = mesh(new THREE.TubeGeometry(curve, 10, r, 6), this.m(color), 0, 0, 0, false); parent.add(o); return o;
      },
      // operator screen on the side of a unit; side = -1 (north face) or +1 (south face)
      screen(x, y, z, side, parent = group, w = 0.9) {
        this.pb(w + 0.12, w * 0.68, 0.12, DARK, x, y, z, parent);
        const sc = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.56), smat(0xffffff, { map: hmi(), emissive: 0xffffff, emissiveMap: hmi(), emissiveIntensity: 0.55 }));
        sc.position.set(x, y + w * 0.34, z + side * 0.065); if (side < 0) sc.rotation.y = Math.PI; parent.add(sc);
      },
      // emergency stop: yellow box with a red mushroom button
      estop(x, y, z, side, parent = group) {
        this.pb(0.24, 0.24, 0.12, C.yellow, x, y, z, parent);
        const b = this.cyl(0.08, 0.08, C.red, x, y + 0.12, z + side * 0.09, 10, parent); b.rotation.x = Math.PI / 2; b.castShadow = false;
      },
      // push-button box: green start, red stop, amber jog
      buttons(x, y, z, side, parent = group) {
        this.pb(0.5, 0.3, 0.1, 0xe3e7ee, x, y, z, parent);
        [C.green, C.red, C.amber].forEach((col, i) => { const b = this.cyl(0.05, 0.05, col, x - 0.15 + i * 0.15, y + 0.15, z + side * 0.06, 8, parent); b.rotation.x = Math.PI / 2; b.castShadow = false; });
      },
      // 5-gallon ink pail with a colored lid and a hose up to the unit
      pail(x, z, col, to, parent = group) {
        this.cyl(0.24, 0.46, 0xf1f3f7, x, 0.23, z, 12, parent);
        this.cyl(0.25, 0.05, col, x, 0.48, z, 12, parent);
        this.cyl(0.2, 0.02, col, x, 0.12, z, 12, parent).scale.set(1.02, 1, 1.02);
        if (to) this.tube([[x, 0.5, z], [x, to[1] * 0.75, z - 0.1], [(x + to[0]) / 2, to[1] + 0.3, (z + to[2]) / 2], to], 0.04, DARK, parent);
      },
      // yellow guard rail along x (posts + two bars)
      rail(xa, xb, z, h = 1.1, parent = group) {
        const L = Math.abs(xb - xa), n = Math.max(1, Math.round(L / 1.4)), x0 = Math.min(xa, xb);
        for (let i = 0; i <= n; i++) this.pb(0.1, h, 0.1, C.yellow, x0 + (i * L) / n, 0, z, parent);
        for (const y of [h * 0.5, h - 0.05]) this.pb(L, 0.07, 0.07, C.yellow, x0 + L / 2, y, z, parent);
      },
      // nameplate on a side face
      plate(text, sub, x, y, z, side, parent = group, w = 1.9) {
        const c = document.createElement('canvas'); c.width = 384; c.height = 96;
        const k = c.getContext('2d'); k.fillStyle = '#1d2a66'; k.fillRect(0, 0, 384, 96); k.strokeStyle = '#c3c9d3'; k.lineWidth = 6; k.strokeRect(3, 3, 378, 90);
        k.fillStyle = '#ffffff'; k.textAlign = 'center'; k.font = 'bold 46px Arial, sans-serif'; k.fillText(text, 192, sub ? 50 : 62);
        if (sub) { k.font = '600 24px Arial, sans-serif'; k.fillStyle = '#c9d3f2'; k.fillText(sub, 192, 82); }
        const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
        const p = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 4), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }));
        p.position.set(x, y, z + side * 0.02); if (side < 0) p.rotation.y = Math.PI; parent.add(p);
      },
      // painted floor line rectangle (yellow) around a machine
      outline() { /* floor markings removed */ },
      outlineOld(x0, x1, z0, z1, parent = group) {
        const t = 0.14, y = 0.004, col = C.yellow;
        const ln = (w, d, x, z) => { const o = this.pb(w, 0.012, d, col, x, y, z, parent); o.castShadow = false; };
        ln(x1 - x0, t, (x0 + x1) / 2, z0); ln(x1 - x0, t, (x0 + x1) / 2, z1); ln(t, z1 - z0, x0, (z0 + z1) / 2); ln(t, z1 - z0, x1, (z0 + z1) / 2);
      },
      // yellow / black striped floor patch (feed ends: keep clear)
      hazard() { /* floor markings removed */ },
      hazardOld(w, d, x, z, parent = group) {
        const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2);
        const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 0.9, uv.getY(i) * d / 0.9);
        const o = new THREE.Mesh(g, smat(0xffffff, { map: hazard() })); o.position.set(x, 0.006, z); o.receiveShadow = true; parent.add(o);
      },
      light(x, y, z, parent = group) { // status tower light, pulsing
        const lm = new THREE.MeshStandardMaterial({ color: C.green, emissive: C.green, emissiveIntensity: 1 });
        const pole = mesh(cylG(0.06, 1.1, 8), this.m(C.frame), x, y + 0.55, z, false); parent.add(pole);
        const a = mesh(cylG(0.16, 0.28, 10), lm, x, y + 1.2, z, false); parent.add(a);
        const b = mesh(cylG(0.16, 0.28, 10), new THREE.MeshStandardMaterial({ color: C.amber, emissive: C.amber, emissiveIntensity: 0.15 }), x, y + 1.5, z, false); parent.add(b);
        const r = mesh(cylG(0.16, 0.28, 10), this.m(0x8c2a2b), x, y + 0.92, z, false); parent.add(r);
        const ph = Math.random() * 6;
        const off = OFF.has(this.id); if (off) { r.material = new THREE.MeshStandardMaterial({ color: 0xd0312d, emissive: 0xff2a2a, emissiveIntensity: 0.9 }); }
        anims.push((t) => { lm.emissiveIntensity = EMERG.mode || SHIFT.off || off || LIVE.get(this.id)?.st === 'stop' ? 0.05 : 0.5 + 0.6 * (0.5 + 0.5 * Math.sin(t * 2 + ph)); }); // dark when stopped for a drill; red light on when switched off
      },
    };
    const bigBoxes = [];
    fn(ctx);
    detailBoxes(ctx, bigBoxes);
    bake(group, mats);
    // pick targets, bounds, halo
    const bb = new THREE.Box3().setFromObject(group);
    const center = bb.getCenter(new THREE.Vector3()), sz = bb.getSize(new THREE.Vector3());
    group.traverse((o) => { if (o.isMesh) { o.userData.mid = id; pickables.push(o); } });
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(sz.x + 4, sz.z + 4), new THREE.MeshBasicMaterial({ map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.rotation.x = -Math.PI / 2; halo.position.set(center.x, 0.03, center.z); halo.visible = false; scene.add(halo);
    machines.set(id, { id, name, type, group, mats, halo, anchor: new THREE.Vector3(center.x, bb.max.y, center.z) });
  }

  // ---- line machine: units laid along the x axis from the feed end ----
  // flow +1 = feed on the west end, -1 = feed on the east end. The operators work the north side (-z);
  // motors, gear boxes and ink pails sit on the south side (+z).
  function lineMachine(ctx, { x0, x1, yc, wpx, flow, units, fence }) {
    const L = (x1 - x0) * SC, W = wpx * SC, zc = Z(yc);
    const total = units.reduce((a, u) => a + u.len, 0);
    let cur = flow > 0 ? X(x0) : X(x1);
    units.forEach((u, i) => {
      const len = (u.len / total) * L;
      unit(ctx, u.t, cur + (flow * len) / 2, zc, len, W, flow, i === 0, i === units.length - 1);
      if (i === 0 && ctx.brand) ctx.plate(ctx.brand.toUpperCase(), `#${ctx.id}`, cur + (flow * len) / 2, 0.95, zc - W / 2 - 0.02, -1, ctx.g, Math.min(1.9, len * 0.8));
      cur += flow * len;
    });
    // drive side: electrical cabinets by the feed end, overhead cable tray along the machine with cables dropping to each unit,
    // compressed-air line with drops
    const zc2 = zc + W / 2 + 1.5, feedX = flow > 0 ? X(x0) : X(x1);
    for (let k = 0; k < 3; k++) {
      const cx = feedX + flow * (0.7 + k * 0.95);
      ctx.pb(0.9, 2.3, 0.55, 0xc9ced6, cx, 0, zc2, ctx.g);
      ctx.pb(0.02, 2.1, 0.01, 0x4a505b, cx, 0.1, zc2 - 0.28, ctx.g);                       // door seam
      ctx.pb(0.05, 0.25, 0.05, 0x2a2d31, cx + 0.3, 1.1, zc2 - 0.29, ctx.g);                 // handle
      ctx.pb(0.3, 0.3, 0.01, C.yellow, cx, 1.6, zc2 - 0.285, ctx.g);                        // arc-flash warning
      ctx.pb(0.5, 0.12, 0.01, 0x4a505b, cx, 0.3, zc2 - 0.285, ctx.g);                       // vent
      const sw = ctx.pb(0.06, 0.18, 0.08, k === 0 ? C.red : 0x2a2d31, cx - 0.3, 1.3, zc2 - 0.32, ctx.g); sw.castShadow = false; // disconnect handle
    }
    const xa = Math.min(X(x0), X(x1)) + 0.3, xb = Math.max(X(x0), X(x1)) - 0.3, ty = 4.2, tz = zc + W / 2 + 1.05;
    for (let x = xa; x <= xb + 0.01; x += (xb - xa) / Math.max(1, Math.round((xb - xa) / 3.5))) {
      ctx.pb(0.1, ty, 0.1, 0x7c838c, x, 0, tz + 0.3, ctx.g);                               // tray post
      ctx.pb(0.08, 0.08, 0.7, 0x7c838c, x, ty - 0.1, tz, ctx.g);
    }
    ctx.pb(xb - xa, 0.05, 0.5, 0x9aa1aa, (xa + xb) / 2, ty, tz, ctx.g);                     // cable tray
    for (const s of [-1, 1]) ctx.pb(xb - xa, 0.12, 0.03, 0x9aa1aa, (xa + xb) / 2, ty, tz + s * 0.25, ctx.g);
    for (let k = 0; k < 4; k++) ctx.pb(xb - xa, 0.07, 0.07, [0x1c1e21, 0x2f5597, 0x1c1e21, 0xd6a400][k], (xa + xb) / 2, ty + 0.05, tz - 0.15 + k * 0.1, ctx.g); // cables
    ctx.pb(xb - xa, 0.07, 0.07, 0x2b6cd1, (xa + xb) / 2, ty - 0.6, tz + 0.3, ctx.g);          // air line (blue)
    let ux = flow > 0 ? X(x0) : X(x1);
    units.forEach((u) => { const len = (u.len / total) * L, cx = ux + (flow * len) / 2; ux += flow * len;
      ctx.tube([[cx, ty, tz], [cx, ty - 0.6, tz - 0.1], [cx, 3.0, zc + W / 2 - 0.1]], 0.05, 0x1c1e21, ctx.g);   // cable drop into the unit
      ctx.tube([[cx + 0.3, ty - 0.6, tz + 0.3], [cx + 0.3, 2.2, tz + 0.2], [cx + 0.3, 1.6, zc + W / 2 + 0.2]], 0.03, 0x2b6cd1, ctx.g); // air drop
      ctx.pb(0.18, 0.25, 0.12, 0x5d636b, cx + 0.3, 1.45, zc + W / 2 + 0.25, ctx.g);         // filter / regulator
      ctx.chrome(0.06, 0.02, cx + 0.3, 1.62, zc + W / 2 + 0.32, ctx.g).rotation.x = Math.PI / 2;
    });
    // machine guarding: black wire-mesh panels on yellow posts closing off the drive side, with an interlocked gate
    if (fence) {
      const fz = zc + W / 2 + 2.15, fx0 = Math.min(X(x0), X(x1)) - 0.3, fx1 = Math.max(X(x0), X(x1)) + 0.3, gx = (fx0 + fx1) / 2, hf = 1.9;
      const wire = canvasTex('wire', 64, (x, S) => { x.clearRect(0, 0, S, S); x.strokeStyle = '#1c1e21'; x.lineWidth = 2.5; for (let i = 0; i <= S; i += 16) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, S); x.moveTo(0, i); x.lineTo(S, i); x.stroke(); } });
      const wm = new THREE.MeshStandardMaterial({ map: wire, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6 });
      const run = (a, b) => { const L2 = b - a; if (L2 < 0.3) return; const pg = worldUV(new THREE.PlaneGeometry(L2, hf - 0.15), 0.35); const pn = new THREE.Mesh(pg, wm); pn.position.set((a + b) / 2, 0.15 + (hf - 0.15) / 2, fz); ctx.g.add(pn);
        for (let x = a; x <= b + 0.01; x += L2 / Math.max(1, Math.round(L2 / 1.5))) ctx.pb(0.08, hf, 0.08, C.yellow, x, 0, fz, ctx.g);
        ctx.pb(L2, 0.05, 0.05, 0x1c1e21, (a + b) / 2, hf - 0.03, fz, ctx.g); };
      run(fx0, gx - 0.7); run(gx + 0.7, fx1);
      const gate = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(1.35, hf - 0.15), 0.35), wm); gate.position.set(gx - 0.7 + 0.6, 0.15 + (hf - 0.15) / 2, fz + 0.55); gate.rotation.y = -0.9; ctx.g.add(gate); // gate, standing open
      ctx.pb(0.14, 0.2, 0.1, 0xc8302e, gx - 0.75, 1.1, fz - 0.06, ctx.g);                                                                                          // interlock switch
    }
    // scrap: a gaylord box of trim at the delivery end, and a few trim strips that missed it
    { const dx = (flow > 0 ? X(x1) : X(x0)) - flow * 1.2, dz = zc + W / 2 + 1.5;
      ctx.pb(1.6, 1.3, 1.4, C.kraft2, dx, 0, dz, ctx.g); ctx.pb(1.66, 0.12, 1.46, C.kraft, dx, 1.18, dz, ctx.g);
      for (let k = 0; k < 10; k++) { const tr = ctx.pb(0.9 + (k % 3) * 0.3, 0.04, 0.12, k % 2 ? C.kraft : 0xd9c39a, dx + ((k * 37) % 9 - 4) * 0.14, 1.3 + (k % 3) * 0.05, dz + ((k * 23) % 7 - 3) * 0.15, ctx.g); tr.rotation.set(0.3 * (k % 3 - 1), k * 0.7, 0.2 * (k % 2)); }
      for (let k = 0; k < 6; k++) { const tr = ctx.pb(0.7 + (k % 2) * 0.4, 0.015, 0.1, 0xd9c39a, dx + ((k * 41) % 11 - 5) * 0.3, 0, dz - 1.2 + ((k * 17) % 5) * 0.25, ctx.g); tr.rotation.y = k * 1.3; tr.castShadow = false; } }
    // painted floor line around the machine, and a striped keep-clear patch at the feed end
    ctx.outline(X(x0) - 0.6, X(x1) + 0.6, zc - W / 2 - 0.75, zc + W / 2 + 0.75);
    ctx.hazard(1.1, W + 1.2, flow > 0 ? X(x0) - 1.25 : X(x1) + 1.25, zc);
  }
  function unit(ctx, t, cx, cz, len, W, flow, first, last) {
    const g = new THREE.Group(); g.position.set(cx, 0, cz); ctx.g.add(g);
    const th = ctx.th, sideZ = W / 2 + 0.06, op = -1, dr = 1; // op = operator side, dr = drive side
    const spin = (o, sp) => ctx.anims.push((tt, dt) => { o.rotation.y += dt * sp; });
    // a roll across the machine (axis along z) inside a holder group; returns the spinning mesh
    const roll = (r, w, color, x, y, chrome = false) => {
      const h = new THREE.Group(); h.position.set(x, y, 0); h.rotation.x = Math.PI / 2; g.add(h);
      return D(chrome ? ctx.chrome(r, w, 0, 0, 0, h, 14) : ctx.cyl(r, w, color, 0, 0, 0, 14, h));
    };
    if (t === 'feeder') {
      const hb = 1.45, fx = flow * len * 0.2;
      ctx.box(len * 0.94, hb, W, th.body, 0, 0, 0, 0.18, g);                          // base
      ctx.pb(len * 0.9, 0.05, W * 0.9, DARK, 0, hb, 0, g);                             // feed table (lead-edge feed)
      for (const s of [-1, 1]) {                                                       // side frames over the downstream half
        ctx.box(len * 0.46, 3.1, 0.34, th.body, fx, 0, s * (W / 2 - 0.17), 0.12, g);
        ctx.pb(len * 0.47, 0.3, 0.36, th.accent, fx, 2.45, s * (W / 2 - 0.17), g);
      }
      ctx.box(len * 0.46, 0.45, W, th.body2, fx, 2.7, 0, 0.12, g);                    // top beam
      const gx = fx - flow * len * 0.23;                                               // feed gates hanging to the table
      for (let i = 0; i < 5; i++) ctx.pb(0.07, 1.15, W * 0.14, 0x8a93a3, gx, hb + 0.05, -W * 0.36 + i * W * 0.18, g);
      for (const s of [-1, 1]) ctx.pb(len * 0.34, 0.85, 0.06, 0x8a93a3, gx - flow * len * 0.18, hb + 0.05, s * W * 0.4, g); // side guides
      ctx.pb(0.1, 0.75, W * 0.55, DARK, -flow * len * 0.43, hb + 0.05, 0, g);          // back stop
      // vacuum blower on the drive side with its duct into the feed table
      const bx = -flow * len * 0.12;
      ctx.pb(0.9, 0.25, 0.9, DARK, bx, 0, sideZ + 0.45, g);
      ctx.cyl(0.36, 0.55, th.accent, bx, 0.52, sideZ + 0.45, 14, g);
      ctx.tube([[bx, 0.8, sideZ + 0.45], [bx, 1.1, sideZ + 0.3], [bx, 1.2, sideZ - 0.05]], 0.14, DARK, g);
      // operator side: screen, buttons, e-stop
      ctx.screen(fx, 1.75, -sideZ, op, g);
      ctx.buttons(fx + flow * 0.9, 1.9, -sideZ, op, g);
      ctx.estop(-flow * len * 0.42, 1.1, -sideZ, op, g);
      ctx.estop(-flow * len * 0.42, 1.1, sideZ, dr, g);
      ctx.light(flow * len * 0.32, 3.1, -W / 2 + 0.4, g);
      if (first) { // board on a pallet waiting to feed, going down then refilled
        const sx = -flow * (len / 2 + 1.3);
        ctx.pb(Math.min(2.3, len * 0.85), 0.16, W * 0.84, C.wood, sx, 0, 0, g);
        for (const s of [-1, 1]) ctx.pb(Math.min(2.3, len * 0.85), 0.06, 0.12, DARK, sx, 0.16, s * W * 0.43, g); // pallet stringers
        const st = D(ctx.box(Math.min(2.2, len * 0.8), 1, W * 0.8, C.kraft, sx, 0, 0, 0.05, g));
        const ph = Math.random() * 10;
        ctx.anims.push((tt) => { const k = 1 - ((tt * 0.07 + ph) % 1); st.scale.y = 0.25 + k * 1.15; st.position.y = 0.22 + (0.25 + k * 1.15) / 2; });
      }
    } else if (t === 'print' || t === 'slot' || t === 'die') {
      const h = t === 'print' ? 2.8 : t === 'slot' ? 2.5 : 3.2, fl = len * 0.9, hl = h * 0.58;
      ctx.box(fl, hl, W * 0.94, t === 'die' ? th.body2 : th.body, 0, 0, 0, 0.16, g); // lower body
      for (const s of [-1, 1]) {
        ctx.box(fl, h, 0.36, th.body, 0, 0, s * (W / 2 - 0.18), 0.12, g);           // heavy side frames
        ctx.box(len * 0.3, h * 0.7, 0.12, t === 'print' ? th.accent : th.accent2, 0, 0.3, s * sideZ, 0.04, g);
        ctx.pb(fl * 0.96, 0.08, 0.1, DARK, 0, h - 0.04, s * (W / 2 - 0.18), g);   // frame cap
      }
      for (const s of [-1, 1]) ctx.pb(0.08, 0.08, W - 0.7, C.yellow, s * fl * 0.43, h - 0.3, 0, g); // safety bars across the top
      for (const s of [-1, 1]) for (let b = 0; b < 6; b++) for (const yy of [0.25, h - 0.35]) { const bo = ctx.cyl(0.04, 0.05, 0x4a505b, -fl * 0.42 + b * fl * 0.168, yy, s * (W / 2 + 0.005), 6, g); bo.rotation.x = Math.PI / 2; bo.castShadow = false; } // frame bolts
      for (const s of [-1, 1]) { ctx.pb(0.22, 0.2, 0.01, C.yellow, fl * 0.32, h * 0.78, s * (W / 2 + 0.01), g); ctx.pb(0.06, 0.1, 0.012, 0x1c1e21, fl * 0.32, h * 0.8, s * (W / 2 + 0.012), g); } // pinch-point labels
      for (let k = 0; k < 2; k++) { const gx = -fl * 0.15 + k * 0.32, gy = h * 0.5; const gd = ctx.cyl(0.11, 0.04, 0xf4f5f2, gx, gy, sideZ + 0.32, 16, g); gd.rotation.x = Math.PI / 2; const rim = ctx.cyl(0.125, 0.03, 0x2a2d31, gx, gy, sideZ + 0.31, 16, g); rim.rotation.x = Math.PI / 2; const nd = ctx.pb(0.015, 0.09, 0.01, C.red, gx, gy - 0.02, sideZ + 0.345, g); nd.rotation.z = -0.6 - k; } // gauges
      // operator side: door with a window, handle, buttons; the drive side: gear box and motor
      ctx.glass(len * 0.24, h * 0.32, 0.04, -len * 0.2, h * 0.36, -sideZ - 0.03, g);
      ctx.pb(0.06, 0.5, 0.08, DARK, -len * 0.05, h * 0.4, -sideZ - 0.06, g);
      ctx.buttons(len * 0.26, h * 0.5, -sideZ - 0.02, op, g);
      ctx.estop(len * 0.26, h * 0.3, -sideZ - 0.02, op, g);
      ctx.box(fl * 0.72, h * 0.52, 0.3, th.body2, 0, 0.3, sideZ + 0.15, 0.08, g);      // gear box cover
      ctx.pb(fl * 0.72, 0.08, 0.32, th.accent, 0, 0.3 + h * 0.52, sideZ + 0.15, g);
      const mo = new THREE.Group(); mo.position.set(-len * 0.18, 0.75, sideZ + 0.62); mo.rotation.x = Math.PI / 2; g.add(mo);
      ctx.cyl(0.3, 0.55, th.accent, 0, 0, 0, 14, mo); ctx.cyl(0.33, 0.06, DARK, 0, -0.28, 0, 14, mo);
      for (let i = 0; i < 4; i++) ctx.pb(0.06, 0.04, 0.5, DARK, -len * 0.18 - 0.2 + i * 0.13, 1.06, sideZ + 0.62, g); // motor fins
      if (t === 'print') {
        // plate cylinder with the plate (red band), anilox roll and the doctor blade chamber above it
        const pr = 0.5, py = hl + 0.42;
        const cy = roll(pr, W - 0.66, C.frame, 0, py);
        const band = ctx.box(0.4, W * 0.86, 0.12, C.red, 0, -W * 0.43, pr - 0.02, 0.03, cy); // (centred on the cylinder: box() sits on its y) band.castShadow = false;
        const an = roll(0.24, W - 0.7, 0, flow * 0.66, py + 0.22, true);
        const ink = INKS[ctx.ink++ % INKS.length];
        ctx.box(0.36, 0.3, W - 0.75, ink, flow * 0.92, py + 0.2, 0, 0.06, g);         // doctor chamber (ink colored)
        const imp = roll(0.36, W - 0.7, 0x5b616c, 0, hl - 0.25);                      // impression roll below the sheet line
        spin(cy, -3.2 * flow); spin(an, 5.5 * flow); spin(imp, 4.2 * flow);
        ctx.pail(len * 0.18, sideZ + 0.62, ink, [flow * 0.92, py + 0.35, W / 2 - 0.4], g);
        ctx.pb(0.5, 0.05, 0.7, 0xb3bccb, len * 0.18, 0, sideZ + 0.62, g);             // drip tray under the pail
      } else if (t === 'slot') {
        // slotter: two shafts with knife heads, turning against each other; scrap chute out the drive side
        const knives = [];
        for (const [y, dir] of [[hl + 0.55, 1], [hl + 0.05, -1]]) {
          const sh = roll(0.1, W - 0.6, 0, 0, y, true);
          for (let i = 0; i < 4; i++) { const k = D(ctx.cyl(0.38, 0.07, STEEL, 0, -W * 0.3 + i * W * 0.2, 0, 16, sh)); k.castShadow = false; ctx.box(0.1, 0.08, 0.16, C.red, 0.3, -W * 0.3 + i * W * 0.2 - 0.04, 0, 0.02, sh).castShadow = false; }
          knives.push([sh, dir]);
        }
        knives.forEach(([sh, dir]) => spin(sh, 6 * dir * flow));
        const ch = ctx.pb(len * 0.5, 0.08, 1.2, DARK, 0, 0.6, sideZ + 0.7, g); ch.rotation.x = -0.35; // scrap chute
        ctx.pb(1.1, 0.55, 0.9, th.accent2, 0, 0, sideZ + 1.15, g);                    // scrap bin
      } else {
        // rotary die cutter: steel die drum wrapped with the plywood die (rubber strips on it) over a urethane anvil
        const dr2 = 0.72, dy = h - 0.35;
        const drum = roll(dr2, W - 0.66, C.frame, 0, dy);
        const die = new THREE.Mesh(new THREE.CylinderGeometry(dr2 + 0.09, dr2 + 0.09, W - 0.8, 18, 1, true, 0, Math.PI * 1.25), ctx.m(0xc49a62, { side: THREE.DoubleSide }));
        die.castShadow = true; drum.add(die);
        for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 1.2 + 0.1; const r = ctx.box(0.14, W * 0.7, 0.1, i % 2 ? 0xe0383a : 0xf08a24, Math.sin(a) * (dr2 + 0.12), -W * 0.35, Math.cos(a) * (dr2 + 0.12), 0.03, drum); r.rotation.y = a; r.castShadow = false; }
        const anv = roll(0.5, W - 0.7, 0xe8a33a, 0, dy - dr2 - 0.52);
        spin(drum, -2.2 * flow); spin(anv, 3.1 * flow);
        const ch = ctx.pb(len * 0.6, 0.08, 1.3, DARK, 0, 0.55, sideZ + 0.7, g); ch.rotation.x = -0.3; // scrap out the drive side
        ctx.pb(1.3, 0.6, 1.0, th.accent2, 0, 0, sideZ + 1.25, g);
      }
    } else if (t === 'folder') {
      ctx.box(len * 0.98, 1.3, W * 0.86, th.body2, 0, 0, 0, 0.14, g);
      for (const s of [-1, 1]) { const b = stripPlane(len * 0.96, W * 0.22, belt(), 0.4); b.position.set(0, 1.32, s * W * 0.22); if (flow < 0) b.rotation.y = Math.PI; g.add(b); }
      // overhead carrier: posts on both sides, rails along the top, cross beams, upper belts and vacuum boxes
      const n = Math.max(2, Math.round(len / 2.4));
      for (let i = 0; i <= n; i++) {
        const x = -len * 0.47 + (i * len * 0.94) / n;
        for (const s of [-1, 1]) ctx.pb(0.18, 2.5, 0.18, C.frame, x, 0, s * (W / 2 - 0.05), g);
        ctx.pb(0.16, 0.16, W, th.accent, x, 2.4, 0, g);
      }
      for (const s of [-1, 1]) { ctx.pb(len * 0.95, 0.22, 0.24, th.accent, 0, 2.3, s * (W / 2 - 0.05), g); ctx.pb(len * 0.9, 0.18, 0.5, DARK, 0, 1.75, s * W * 0.22, g); }
      for (let i = 0; i < n; i++) ctx.cyl(0.2, 0.3, 0xe3e7ee, -len * 0.47 + ((i + 0.5) * len * 0.94) / n, 2.75, 0, 12, g);
      // folding rods: the flaps are folded over as the box runs down the section
      for (const s of [-1, 1]) { const r = ctx.pb(len * 0.45, 0.06, 0.06, STEEL, flow * len * 0.05, 1.5, s * W * 0.32, g); r.rotation.y = s * flow * 0.06; }
      // glue station at the start of the section, glue tank on the drive side
      const gx = -flow * len * 0.4;
      ctx.box(0.7, 0.6, 0.5, C.yellow, gx, 1.3, W * 0.3, 0.06, g);
      ctx.cyl(0.32, 0.7, 0xf1f3f7, gx, 0.35, sideZ + 0.45, 12, g); ctx.cyl(0.33, 0.06, C.yellow, gx, 0.72, sideZ + 0.45, 12, g);
      ctx.tube([[gx, 0.72, sideZ + 0.45], [gx, 1.6, sideZ + 0.2], [gx, 1.62, W * 0.32]], 0.04, DARK, g);
      // gap rollers near the end (squares the box)
      for (const s of [-1, 1]) ctx.chrome(0.12, 0.5, flow * len * 0.42, 1.55, s * W * 0.18, g, 10);
      ctx.screen(0, 1.0, -W * 0.43, op, g, 0.7);
      ctx.estop(-len * 0.3, 0.9, -W * 0.43, op, g); ctx.estop(len * 0.3, 0.9, -W * 0.43, op, g);
      // folded boxes riding the belts
      const nb = Math.max(2, Math.round(len / 3));
      const items = [];
      for (let i = 0; i < nb; i++) items.push(D(ctx.box(1.1, 0.14, W * 0.62, C.kraft, 0, 1.35, 0, 0.03, g)));
      const ph = Math.random();
      ctx.anims.push((tt) => items.forEach((it, i) => { const u = ((tt * 0.25 + ph + i / nb) % 1); it.position.x = flow * (-len / 2 + 0.6 + u * (len - 1.2)); }));
    } else if (t === 'stack') {
      // counter-ejector: tall housing with windows, a hopper on top, the squared bundle comes out the end
      ctx.box(len * 0.9, 3.0, W, th.body, 0, 0, 0, 0.22, g);
      ctx.pb(len * 0.92, 0.3, W + 0.06, th.accent, 0, 2.3, 0, g);
      ctx.box(len * 0.6, 0.6, W * 0.8, th.body2, 0, 3.0, 0, 0.12, g);
      for (const s of [-1, 1]) ctx.glass(len * 0.5, 1.1, 0.04, 0, 0.9, s * (W / 2 + 0.03), g);
      for (const s of [-1, 1]) ctx.pb(len * 0.5, 0.06, 0.06, DARK, 0, 2.02, s * (W / 2 + 0.05), g);
      ctx.screen(-flow * len * 0.25, 1.6, -W / 2 - 0.02, op, g, 0.7);
      ctx.estop(flow * len * 0.35, 1.2, -W / 2 - 0.02, op, g);
      ctx.light(flow * len * 0.3, 3.0, W / 2 - 0.4, g);
      // exit rollers
      for (let i = 0; i < 4; i++) ctx.chrome(0.09, W * 0.7, flow * (len / 2 + 0.1 + i * 0.4), 0.3, 0, g, 8).rotation.x = Math.PI / 2;
      const b = D(ctx.box(1.5, 1.0, W * 0.6, C.kraft2, flow * (len / 2 + 0.4), 0.1, 0, 0.05, g));
      const strap = D(ctx.pb(0.08, 1.02, W * 0.61, C.navy, 0, 0, 0, b)); strap.position.y = 0;
      const ph = Math.random() * 3;
      ctx.anims.push((tt) => { const u = (tt * 0.35 + ph) % 1; b.position.x = flow * (len / 2 - 0.4 + u * 1.6); b.scale.y = 0.4 + u * 0.8; b.position.y = 0.1 + (0.4 + u * 0.8) / 2; });
    } else if (t === 'platen') {
      // flatbed (platen) die cutter: enclosed, heavy crown on four columns, gripper-bar chain along both sides
      const hb = 1.1;
      ctx.box(len * 0.92, hb, W, th.body, 0, 0, 0, 0.2, g);
      for (const sx of [-1, 1]) for (const s of [-1, 1]) ctx.box(0.5, 3.6, 0.5, th.body, sx * len * 0.42, 0, s * (W / 2 - 0.25), 0.1, g);
      ctx.box(len * 0.92, 0.9, W, th.body2, 0, 3.3, 0, 0.18, g);                      // crown
      ctx.pb(len * 0.94, 0.28, W + 0.08, th.accent, 0, 3.4, 0, g);
      for (const s of [-1, 1]) {
        ctx.glass(len * 0.74, 2.0, 0.04, 0, hb + 0.15, s * (W / 2 - 0.02), g);        // see-through doors
        ctx.pb(len * 0.92, 0.3, 0.24, DARK, 0, hb - 0.15, s * (W / 2 + 0.1), g);      // chain guard
        ctx.pb(0.06, 0.6, 0.08, DARK, len * 0.1, hb + 1.0, s * (W / 2 + 0.03), g);    // door handle
      }
      ctx.pb(len * 0.8, 0.12, W * 0.86, STEEL, 0, hb + 0.1, 0, g);                    // lower (fixed) platen
      const top = D(ctx.box(len * 0.78, 0.5, W * 0.84, th.accent2, 0, 2.2, 0, 0.1, g)); // moving platen with the die board
      ctx.pb(len * 0.7, 0.1, W * 0.75, 0xc49a62, 0, -0.3, 0, top);
      const ph = Math.random() * 3;
      ctx.anims.push((tt) => { const k = Math.abs(Math.sin(tt * 2.6 + ph)); top.position.y = 2.2 + 0.25 + k * 0.55; });
      ctx.screen(-len * 0.25, 1.4, -W / 2 - 0.12, op, g);
      ctx.buttons(len * 0.25, 1.6, -W / 2 - 0.12, op, g); ctx.estop(len * 0.25, 1.15, -W / 2 - 0.12, op, g);
      ctx.light(len * 0.35, 4.2, -W / 2 + 0.35, g);
      // main drive motor + flywheel on the drive side
      const fw = new THREE.Group(); fw.position.set(-len * 0.2, 1.4, W / 2 + 0.45); fw.rotation.x = Math.PI / 2; g.add(fw);
      const wheel = D(ctx.cyl(0.75, 0.25, DARK, 0, 0, 0, 18, fw)); ctx.box(0.18, 0.27, 0.6, C.red, 0, 0, 0.35, 0.03, wheel).castShadow = false; spin(wheel, 3);
      ctx.pb(1.0, 0.7, 0.7, th.accent, len * 0.15, 0, W / 2 + 0.4, g);
    } else if (t === 'strip') {
      // stripping section: lifts the scrap out through a grid; scrap falls into the bin on the drive side
      ctx.box(len * 0.9, 1.1, W, th.body, 0, 0, 0, 0.16, g);
      ctx.box(len * 0.9, 1.1, W, th.body2, 0, 2.5, 0, 0.16, g);
      for (const s of [-1, 1]) { ctx.box(len * 0.9, 1.4, 0.2, th.body, 0, 1.1, s * (W / 2 - 0.1), 0.06, g); ctx.glass(len * 0.6, 0.9, 0.04, 0, 1.3, s * (W / 2 + 0.02), g); }
      for (let i = 0; i < 6; i++) ctx.pb(len * 0.8, 0.05, 0.05, STEEL, 0, 1.6, -W * 0.38 + i * W * 0.15, g); // stripping grid
      const ch = ctx.pb(len * 0.5, 0.08, 1.0, DARK, 0, 0.55, W / 2 + 0.55, g); ch.rotation.x = -0.35;
      ctx.pb(1.2, 0.7, 0.9, th.accent2, 0, 0, W / 2 + 1.0, g);
      ctx.estop(0, 0.8, -W / 2 - 0.02, op, g);
    } else if (t === 'table') {
      ctx.box(len * 0.96, 1.05, W * 0.9, th.body2, 0, 0, 0, 0.1, g);
      const top = stripPlane(len * 0.9, W * 0.7, stripes(), 0.42); top.position.set(0, 1.06, 0); g.add(top);
      for (const s of [-1, 1]) ctx.pb(len * 0.8, 0.5, 0.06, 0x8a93a3, 0, 1.05, s * W * 0.4, g); // side guides
      const st = D(ctx.box(Math.min(2.2, len * 0.7), 0.6, W * 0.7, C.kraft, 0, 1.05, 0, 0.04, g));
      const ph = Math.random() * 5;
      ctx.anims.push((tt) => { const k = (tt * 0.12 + ph) % 1; const h = 0.15 + (first ? 1 - k : k) * 0.9; st.scale.y = h / 0.6; st.position.y = 1.05 + h / 2; });
      if (last) { // delivery end: light curtain posts guard the open side
        for (const s of [-1, 1]) { ctx.pb(0.14, 1.9, 0.14, C.yellow, flow * len * 0.46, 0, s * (W / 2 + 0.15), g); ctx.pb(0.16, 0.14, 0.16, C.red, flow * len * 0.46, 1.9, s * (W / 2 + 0.15), g); }
      }
      if (first) ctx.estop(0, 0.75, -W * 0.45 - 0.02, op, g);
    }
  }

  // ---- roller conveyor along drawing points, with bundles riding it ----
  function conveyor(ctx, pts, wpx, { items = true, h = 0.85, speed = 2.2, r = 1.6, color = C.frame } = {}) {
    const path = roundedPath(pts, r);
    const L = path.getLength(), W = wpx * SC;
    const n = Math.max(1, Math.ceil(L / (pts.length > 2 ? 0.8 : 1.4)));
    for (let i = 0; i < n; i++) {
      const a = path.getPointAt(i / n), b = path.getPointAt((i + 1) / n);
      const len = a.distanceTo(b) + 0.06, ang = -Math.atan2(b.z - a.z, b.x - a.x);
      // open steel bed: two side channels with the rollers between, on legs with cross braces
      const piece = new THREE.Group(); piece.position.set((a.x + b.x) / 2, h, (a.z + b.z) / 2); piece.rotation.y = ang; ctx.g.add(piece);
      for (const s2 of [-1, 1]) piece.add(mesh(boxG(len, 0.26, 0.08), ctx.m(color), 0, -0.13, s2 * (W / 2 - 0.04)));
      piece.add(mesh(boxG(len, 0.04, W * 0.9), ctx.m(0x2a2d31), 0, -0.22, 0, false));
      const top = stripPlane(len, W * 0.86, stripes(), 0.42); top.position.set(0, 0.01, 0); top.receiveShadow = true; piece.add(top);
      for (const s2 of [-1, 1]) { const rl = mesh(boxG(len, 0.12, 0.08), ctx.m(0xc3c9d3), 0, 0.08, s2 * (W / 2 - 0.02), false); piece.add(rl); } // side rails
      if (i % 2 === 0) { for (const s2 of [-1, 1]) { piece.add(mesh(boxG(0.1, h - 0.26, 0.1), ctx.m(color), 0, -0.26 - (h - 0.26) / 2, s2 * (W / 2 - 0.08))); piece.add(mesh(boxG(0.22, 0.03, 0.22), ctx.m(0x7c838c), 0, -h + 0.015, s2 * (W / 2 - 0.08), false)); }
        piece.add(mesh(boxG(0.06, 0.06, W - 0.2), ctx.m(color), 0, -h + 0.25, 0, false)); }
      if (i === 0) { piece.add(mesh(boxG(0.5, 0.45, 0.4), ctx.m(0x2f5597), 0, -0.55, W / 2 + 0.2)); piece.add(mesh(cylG(0.16, 0.4, 14), ctx.m(0x5d636b), 0.35, -0.55, W / 2 + 0.2).rotateZ(Math.PI / 2)); } // drive motor + gearbox
    }
    if (!items) return;
    const k = Math.max(1, Math.floor(L / 4.5));
    const list = [];
    for (let i = 0; i < k; i++) list.push(D(ctx.box(Math.min(1.5, W * 0.9), 0.7, W * 0.75, i % 2 ? C.kraft : C.kraft2, 0, h, 0, 0.06)));
    const ph = Math.random();
    const tan = new THREE.Vector3();
    ctx.anims.push((tt) => list.forEach((it, i) => {
      const u = ((tt * speed) / L + ph + i / k) % 1;
      const p = path.getPointAt(u); path.getTangentAt(u, tan);
      it.position.set(p.x, h + 0.35, p.z); it.rotation.y = -Math.atan2(tan.z, tan.x);
    }));
  }

  // ---------------- the machines (positions from the drawing) ----------------
  machine('147', '42" EMBA FFG', 'FFG', (c) => {
    lineMachine(c, { x0: 322, x1: 585, yc: 291, wpx: 29, flow: -1, units: [{ t: 'feeder', len: 3 }, { t: 'print', len: 2 }, { t: 'print', len: 2 }, { t: 'slot', len: 2 }, { t: 'folder', len: 9 }, { t: 'stack', len: 2.5 }] });
    conveyor(c, [[642, 292], [588, 292]], 20);
    conveyor(c, [[320, 292], [296, 293], [291, 318], [312, 333], [398, 333]], 14);
    c.box(3.4, 2.3, 2.3, C.body2, X(572), 0, Z(262), 0.18); // pre-feeder / ink station
    for (const [a, b] of [[540, 258], [552, 262], [546, 270]]) c.cyl(0.42, 1.1, C.blue, X(a), 0.55, Z(b), 12);
  }, [450, 291]);
  machine('144', '66" McKinley FFG', 'FFG', (c) => {
    lineMachine(c, { x0: 377, x1: 570, yc: 430, wpx: 36, flow: -1, units: [{ t: 'feeder', len: 3 }, { t: 'print', len: 2 }, { t: 'print', len: 2 }, { t: 'slot', len: 2 }, { t: 'folder', len: 7 }, { t: 'stack', len: 2.5 }] });
    conveyor(c, [[642, 433], [572, 433]], 28);
    conveyor(c, [[375, 430], [345, 428], [331, 448], [342, 468], [368, 472]], 15);
  }, [470, 430]);
  machine('138', 'Small Marumatsu FBDC', 'FLATBED', (c) => {
    c.th = GREEN;
    lineMachine(c, { x0: 505, x1: 632, yc: 361, wpx: 22, flow: -1, units: [{ t: 'table', len: 2 }, { t: 'platen', len: 3 }, { t: 'strip', len: 1.4 }, { t: 'table', len: 1.8 }] });
    c.box(1.4, 1.5, 1.0, C.body2, X(560), 0, Z(399), 0.12);
    c.cyl(0.12, 0.12, C.red, X(560), 1.56, Z(399), 10);
  });
  machine('126', '86" Jumbo Press', 'PRESS', (c) => {
    lineMachine(c, { x0: 485, x1: 635, yc: 520, wpx: 56, flow: -1, fence: true, units: [{ t: 'feeder', len: 3 }, { t: 'print', len: 3 }, { t: 'slot', len: 3 }, { t: 'stack', len: 2 }, { t: 'table', len: 1.2 }] });
    conveyor(c, [[678, 520], [637, 520]], 40);
  }, [560, 520]);
  machine('132', '66" Shanghai RDC Slotter', 'PRESS', (c) => {
    lineMachine(c, { x0: 485, x1: 657, yc: 650, wpx: 50, flow: -1, units: [{ t: 'feeder', len: 3 }, { t: 'print', len: 2.5 }, { t: 'print', len: 2.5 }, { t: 'die', len: 3 }, { t: 'stack', len: 2 }, { t: 'table', len: 1.2 }] });
    conveyor(c, [[714, 648], [659, 648]], 34);
  }, [575, 650]);
  machine('149', 'Shanghai Juer Mini FFG', 'FFG', (c) => {
    lineMachine(c, { x0: 160, x1: 360, yc: 621, wpx: 40, flow: -1, fence: true, units: [{ t: 'feeder', len: 3 }, { t: 'print', len: 2 }, { t: 'print', len: 2 }, { t: 'slot', len: 2 }, { t: 'folder', len: 7 }, { t: 'stack', len: 2.5 }] });
    conveyor(c, [[394, 622], [362, 622]], 20);
    conveyor(c, [[158, 612], [136, 618], [130, 648], [142, 672], [172, 678], [232, 678]], 14);
  }, [260, 621]);
  machine('137', 'Large Marumatsu FBDC', 'FLATBED', (c) => {
    c.th = GREEN;
    lineMachine(c, { x0: 878, x1: 990, yc: 580, wpx: 24, flow: -1, units: [{ t: 'table', len: 2 }, { t: 'platen', len: 3.4 }, { t: 'strip', len: 1.4 }, { t: 'table', len: 1.8 }] });
    conveyor(c, [[1027, 580], [992, 580]], 18);
    c.box(3.6, 1.4, 1.6, C.body2, X(953), 0, Z(603), 0.14);
    c.cyl(0.12, 0.12, C.red, X(940), 1.46, Z(603), 10);
  });
  machine('130', 'Isowa Rotary Die Cut', 'RDC', (c) => {
    lineMachine(c, { x0: 960, x1: 1036, yc: 662, wpx: 42, flow: 1, units: [{ t: 'feeder', len: 2 }, { t: 'die', len: 2.4 }, { t: 'stack', len: 1.6 }] });
    conveyor(c, [[1049, 576], [1049, 668]], 17);
  });
  // finished bundles stacking up on a pallet at the end of each outfeed conveyor (a forklift takes it away when full)
  machine('Outfeed', 'Outfeed pallets', 'Outfeed', (c) => {
    for (const [px, py] of [[416, 333], [386, 474], [250, 678]]) {
      const x = X(px), z = Z(py);
      pallet(c.g, x, 0, z, 1);
      const st = D(new THREE.Group()); st.position.set(x, 0.2, z); c.g.add(st);
      const layers = [];
      for (let r = 0; r < 6; r++) { const ly = new THREE.Group(); ly.position.y = r * 0.3; st.add(ly); for (const bz of [-0.33, 0.33]) { ly.add(mesh(boxG(1.38, 0.28, 0.62), smat(C.kraft, { map: stackTex(), roughness: 0.9 }), 0, 0.14, bz)); ly.add(mesh(boxG(0.05, 0.29, 0.63), smat(0xf2f2f0), 0.3, 0.145, bz, false)); } layers.push(ly); }
      const ph = px * 0.013;
      c.anims.push((t) => { const n = Math.floor(((t * 0.06 + ph) % 1) * 7); layers.forEach((ly, i) => { ly.visible = i < n; }); });
    }
  });
  machines.delete('Outfeed'); for (let i = pickables.length - 1; i >= 0; i--) if (pickables[i].userData.mid === 'Outfeed') pickables.splice(i, 1); // scenery, not a machine card
  // two slitters side by side, running east: feed table → slitter head → outfeed conveyor toward the Design room
  const slitter = (id, name, yc) => machine(id, name, 'Slitter', (c) => {
    const z = Z(yc);
    c.box(1.2, 1.4, 1.0, C.body2, X(862), 0, z - 0.9, 0.1);                 // control panel at the feed end
    c.cyl(0.12, 0.12, C.red, X(862), 1.46, z - 0.9, 10);
    c.box(2.4, 1.1, 2.9, C.body2, X(878), 0, z, 0.12);                       // feed table
    c.box(2.6, 2.0, 3.2, C.body, X(903), 0, z, 0.2);                         // slitter head
    c.box(2.7, 0.3, 3.3, C.blue, X(903), 1.7, z, 0.08);
    const blades = [];
    for (let i = 0; i < 5; i++) { const h = new THREE.Group(); h.position.set(X(903), 2.3, z - 1.1 + i * 0.55); h.rotation.x = Math.PI / 2; c.g.add(h); blades.push(D(c.cyl(0.55, 0.06, 0xc7ccd6, 0, 0, 0, 16, h))); }
    c.anims.push((t, dt) => blades.forEach((b) => (b.rotation.y += dt * 9)));
    const sheet = D(c.box(2.0, 0.05, 2.4, C.kraft, X(870), 1.1, z, 0.02));
    const ph = Math.random();
    c.anims.push((t) => { const u = (t * 0.35 + ph) % 1; sheet.position.x = X(912) - u * 4.4; }); // right to left: head → table
    conveyor(c, [[944, yc], [917, yc]], 22, { speed: 1.6 });
    c.light(X(903) + 0.9, 2.0, z - 1.4);
    // clear guard over the knives, scrap trim chute, screen and e-stops
    c.glass(2.2, 0.9, 3.0, X(903), 2.0, z);
    const ch = c.pb(1.4, 0.08, 1.0, 0x4a505b, X(903), 0.6, z + 2.0); ch.rotation.x = -0.35;
    c.pb(1.3, 0.7, 1.0, C.blueSoft, X(903), 0, z + 2.3);
    c.screen(X(862), 1.4, z - 1.4 - 0.06, -1, c.g, 0.6);
    c.estop(X(878) - 0.8, 0.8, z - 1.47, -1); c.estop(X(903), 0.9, z - 1.62, -1);
    c.outline(X(862) - 1.2, X(944), z - 2.2, z + 2.0);
  });
  slitter('110', '142" Slitter', 418);
  slitter('111', '120" Slitter', 458);
  machine('112', 'Band Saw', 'Band saw', (c) => {
    c.box(1.4, 1.0, 1.6, C.body, X(803), 0, Z(588), 0.12);
    c.box(0.7, 2.6, 0.7, C.blue, X(803), 1.0, Z(584), 0.12);
    const h = new THREE.Group(); h.position.set(X(803), 3.1, Z(590)); c.g.add(h);
    const wheel = D(c.cyl(0.55, 0.16, C.frame, 0, 0, 0, 14, h)); wheel.rotation.x = Math.PI / 2;
    c.box(0.3, 0.06, 0.3, C.red, 0, 0.55, 0.12, 0.02, wheel);
    c.anims.push((t, dt) => { wheel.rotation.y += dt * 8; });
  });
  machine('113', 'Eccentric', 'Eccentric', (c) => {
    c.box(3.0, 1.6, 2.0, C.body, X(744), 0, Z(679), 0.18);
    c.box(1.2, 1.4, 1.4, C.body2, X(744), 1.6, Z(679), 0.14);
    const fw = new THREE.Group(); fw.position.set(X(744) + 1.2, 2.4, Z(679)); fw.rotation.z = Math.PI / 2; c.g.add(fw);
    const wheel = D(c.cyl(0.8, 0.22, C.blue, 0, 0, 0, 14, fw));
    c.box(0.2, 0.25, 0.9, C.red, 0, 0.13, 0.4, 0.03, wheel);
    const ram = D(c.box(0.6, 0.7, 0.6, C.frame, X(744), 1.0, Z(679) + 1.2, 0.08));
    c.anims.push((t, dt) => { wheel.rotation.y += dt * 5; ram.position.y = 1.0 + 0.35 + Math.abs(Math.sin(t * 2.5)) * 0.5; });
  });
  // specialty folder gluer: feeder at one end (local +x), folding section with overhead rails, glue tank, compression section
  const gluer = (id, x0, x1, yc, wpx, along = 'x', stitch = false) => machine(id, stitch ? 'Stitcher' : `${id} Gluer`, stitch ? 'Stitcher' : 'Gluer', (c) => { // stitch: the same line with a wire stitching head instead of the glue unit
    const L = (x1 - x0) * SC, W = wpx * SC;
    const grp = new THREE.Group(); grp.position.set(along === 'x' ? X((x0 + x1) / 2) : X(yc), 0, along === 'x' ? Z(yc) : Z((x0 + x1) / 2)); if (along === 'z') grp.rotation.y = -Math.PI / 2; c.g.add(grp);
    const DK = 0x4a505b;
    c.box(L, 1.2, W, C.body, 0, 0, 0, 0.16, grp);
    // feeder: hopper with a stack of flat blanks, gates and side guides
    c.box(L * 0.25, 1.4, W * 1.05, C.blue, L * 0.32, 1.2, 0, 0.14, grp);
    const st = D(c.box(L * 0.12, 0.8, W * 0.6, C.kraft, L * 0.44, 1.2, 0, 0.04, grp));
    for (const s2 of [-1, 1]) c.pb(L * 0.14, 0.9, 0.05, 0x8a93a3, L * 0.44, 1.2, s2 * W * 0.33, grp);
    for (let i = 0; i < 3; i++) c.pb(0.06, 0.9, W * 0.16, 0x8a93a3, L * 0.37, 1.2, -W * 0.22 + i * W * 0.22, grp);
    // folding section: posts and rails over the belts, fold bars, upper carrier
    const n = Math.max(2, Math.round(L * 0.6 / 2));
    for (let i = 0; i <= n; i++) { const x = L * 0.18 - (i * L * 0.6) / n; for (const s2 of [-1, 1]) c.pb(0.14, 1.2, 0.14, C.frame, x, 1.2, s2 * (W / 2 - 0.08), grp); c.pb(0.12, 0.12, W, C.blue, x, 2.35, 0, grp); }
    for (const s2 of [-1, 1]) { c.pb(L * 0.6, 0.16, 0.18, C.blue, L * 0.18 - L * 0.3, 2.3, s2 * (W / 2 - 0.08), grp); const r = c.pb(L * 0.45, 0.05, 0.05, 0xc3c9d3, -L * 0.05, 1.45, s2 * W * 0.3, grp); r.rotation.y = s2 * 0.07; }
    c.pb(L * 0.55, 0.14, W * 0.4, DK, -L * 0.1, 1.75, 0, grp);
    // compression section at the out end: upper belt pressing the glued joint
    c.box(L * 0.18, 0.5, W * 0.7, C.body2, -L * 0.4, 1.6, 0, 0.08, grp);
    const ub = stripPlane(L * 0.17, W * 0.5, belt(), 0.4); ub.position.set(-L * 0.4, 1.58, 0); ub.rotation.x = Math.PI; grp.add(ub);
    let pot;
    if (!stitch) {
      pot = D(c.cyl(0.3, 0.6, C.yellow, L * 0.05, 1.5, W / 2 + 0.1, 12, grp));
      c.cyl(0.32, 0.8, 0xf1f3f7, L * 0.05, 0.4, W / 2 + 0.55, 12, grp); c.cyl(0.33, 0.06, C.yellow, L * 0.05, 0.82, W / 2 + 0.55, 12, grp); // glue tank
      c.tube([[L * 0.05, 0.82, W / 2 + 0.55], [L * 0.05, 1.5, W / 2 + 0.45], [L * 0.05, 1.8, W / 2 + 0.1]], 0.035, DK, grp);
    } else {
      // stitching head: a bridge over the belt carrying the head (it hammers down), wire spools on top feeding it
      for (const s2 of [-1, 1]) c.pb(0.22, 2.6, 0.22, C.blue, L * 0.05, 1.2, s2 * (W / 2 + 0.05), grp);
      c.pb(0.5, 0.3, W + 0.3, C.blue, L * 0.05, 3.7, 0, grp);
      pot = D(c.box(0.4, 0.6, 0.45, C.frame, L * 0.05, 2.0, 0, 0.05, grp));
      c.pb(0.12, 0.25, 0.12, 0xc3c9d3, L * 0.05, 1.8, 0, grp);                                        // anvil under the head
      pot.userData.stitch = true;
      for (const s2 of [-0.25, 0.25]) { const sp = new THREE.Group(); sp.position.set(L * 0.05, 4.2, s2 * W); sp.rotation.x = Math.PI / 2; grp.add(sp);
        const spool = D(c.cyl(0.3, 0.25, 0xb87333, 0, 0, 0, 14, sp)); c.cyl(0.34, 0.04, DK, 0, 0.13, 0, 14, sp); c.cyl(0.34, 0.04, DK, 0, -0.13, 0, 14, sp);
        c.anims.push((t, dt) => { spool.rotation.y += dt * 2; });
        c.tube([[L * 0.05, 4.2, s2 * W], [L * 0.05 + 0.2, 3.3, s2 * W * 0.4], [L * 0.05, 2.65, 0]], 0.015, 0xb87333, grp); }
      c.box(0.7, 1.5, 0.6, C.blue, L * 0.05, 0, -W / 2 - 0.6, 0.08, grp);                            // head drive cabinet (back side, away from the operator)
    }
    const b = stripPlane(L * 0.9, W * 0.5, belt(), 0.4); b.position.set(0, 1.22, 0); b.rotation.y = Math.PI; grp.add(b);
    const items = [0, 1, 2].map(() => D(c.box(1.0, 0.12, W * 0.55, C.kraft, 0, 1.25, 0, 0.03, grp)));
    c.screen(L * 0.25, 0.55, -W / 2 - 0.02, -1, grp, 0.6);
    c.estop(L * 0.4, 0.75, -W / 2 - 0.02, -1, grp); c.estop(-L * 0.4, 0.75, -W / 2 - 0.02, -1, grp);
    c.outline(-L / 2 - 0.5, L / 2 + 0.5, -W / 2 - 0.6, W / 2 + 0.6, grp);
    const ph = Math.random();
    c.anims.push((t) => { items.forEach((it, i) => { const u = (t * 0.3 + ph + i / 3) % 1; it.position.x = L / 2 - 0.5 - u * (L - 1); }); if (pot.userData.stitch) pot.position.y = 2.0 + 0.25 - Math.abs(Math.sin(t * 7)) * 0.32; else pot.scale.y = 1 + 0.05 * Math.sin(t * 6); const k = 1 - ((t * 0.05 + ph) % 1); st.scale.y = 0.2 + k; st.position.y = 1.2 + (0.8 * st.scale.y) / 2; });
    c.light(-L * 0.38, 1.2, -W / 2 + 0.25, grp);
  });
  gluer('150', 350, 405, 567, 28);
  gluer('151', 220, 262, 572, 19);
  gluer('152', 490, 535, 100, 22, 'z');
  gluer('155', 39, 80, 506, 16, 'x', true);                     // stitcher: built like the gluers, with a wire stitching head
  machine('Shredder', 'Shredder', 'Shredder', (c) => {
    // a cardboard shredder: inclined infeed belt up into an open hopper with the cutter shafts, control cabinet on the side
    const GR = 0x2f8a4e, x0 = X(462), xh = X(486), x1 = X(498), zc = Z(358), W = 1.9;
    const g = new THREE.Group(); c.g.add(g);
    const inc = new THREE.Group(); inc.position.set((x0 + xh) / 2, 0.85, zc); inc.rotation.z = Math.atan2(1.0, xh - x0); g.add(inc); // the infeed, rising toward the hopper
    const Li = Math.hypot(xh - x0, 1.0);
    for (const s2 of [-1, 1]) c.pb(Li, 0.32, 0.12, GR, 0, -0.16, s2 * (W / 2 - 0.06), inc);
    const bl = stripPlane(Li - 0.1, W - 0.25, belt(), 0.6); bl.position.set(0, 0.02, 0); inc.add(bl);
    for (const [x, h] of [[x0 + 0.3, 0.55], [x0 + (xh - x0) * 0.55, 1.05]]) for (const s2 of [-1, 1]) c.pb(0.12, h, 0.12, GR, x, 0, zc + s2 * (W / 2 - 0.06), g); // legs
    for (const s2 of [-1, 1]) c.pb(0.12, 0.06, 0.12, 0x2a2d31, x0 + 0.3, 0, zc + s2 * (W / 2 - 0.06), g);
    // hopper: four walls, open top, cutter shafts inside
    const hw = x1 - xh;
    c.pb(hw, 1.3, W + 0.2, GR, (xh + x1) / 2, 0, zc, g);                                   // base housing
    for (const s2 of [-1, 1]) c.pb(hw, 1.1, 0.1, GR, (xh + x1) / 2, 1.3, zc + s2 * (W / 2 + 0.05), g);
    c.pb(0.1, 1.1, W + 0.2, GR, x1 - 0.05, 1.3, zc, g); c.pb(0.1, 0.35, W + 0.2, GR, xh + 0.05, 1.3, zc, g);
    const shafts = [];
    for (const dx of [-0.3, 0.3]) { const sh = new THREE.Group(); sh.position.set((xh + x1) / 2 + dx, 1.35, zc); g.add(sh); D(sh);
      c.cyl(0.08, W - 0.1, 0x55595f, 0, 0, 0, 10, sh).rotation.x = Math.PI / 2;
      for (let i = 0; i < 7; i++) { const k = c.cyl(0.24, 0.08, 0x2a2d31, 0, 0, -W / 2 + 0.2 + i * (W - 0.4) / 6, 8, sh); k.rotation.x = Math.PI / 2; }
      shafts.push([sh, dx < 0 ? 1 : -1]); }
    c.anims.push((t, dt) => shafts.forEach(([sh, d]) => (sh.rotation.z += d * dt * 2.5)));
    // control cabinet, warning label, e-stop, a few flattened boxes on the belt
    c.box(0.7, 2.0, 0.9, GR, x1 + 0.45, 0, zc - W / 2 + 0.45, 0.06, g);
    c.pb(0.3, 0.3, 0.01, C.yellow, (xh + x1) / 2, 1.9, zc + W / 2 + 0.11, g);
    c.estop(x1 + 0.45, 1.4, zc - W / 2 + 0.9 + 0.01, 1, g);
    const cut = D(c.pb(1.0, 0.05, 0.8, C.kraft, (x0 + xh) / 2, 0, zc, g)); cut.position.y = 0.85 + 0.3; cut.rotation.z = Math.atan2(1.0, xh - x0);
    c.anims.push((t) => { const u = (t * 0.12) % 1; cut.position.x = x0 + 0.5 + u * (xh - x0 - 0.6); cut.position.y = 0.85 + 0.05 + (cut.position.x - x0) * 1.0 / (xh - x0); });
    c.outline(x0 - 0.3, x1 + 1.0, zc - W / 2 - 0.4, zc + W / 2 + 0.4);
  }, [480, 358]);
  machine('Strapper', 'Strapper', 'Strapper', (c) => {
    conveyor(c, [[452, 491], [261, 491], [261, 238]], 20, { r: 2 });
    conveyor(c, [[295, 412], [295, 478]], 18);
    // strapping arch with the head going up and down
    const ax = X(261), az = Z(361);
    c.box(0.4, 3.6, 0.6, C.blue, ax - 1.5, 0, az, 0.1); c.box(0.4, 3.6, 0.6, C.blue, ax + 1.5, 0, az, 0.1);
    c.box(3.4, 0.5, 0.7, C.blue, ax, 3.4, az, 0.12);
    const head = D(c.box(1.2, 0.4, 0.6, C.frame, ax, 2.8, az, 0.08));
    c.anims.push((t) => { head.position.y = 2.6 + 0.2 + Math.abs(Math.sin(t * 1.8)) * 0.7; });
    c.light(ax + 1.5, 3.6, az + 0.4);
    // strap coil dispenser and control box beside the arch
    c.box(0.9, 1.0, 0.9, C.body2, ax + 2.4, 0, az + 0.6, 0.1);
    const ch = new THREE.Group(); ch.position.set(ax + 2.4, 1.55, az + 0.6); ch.rotation.z = Math.PI / 2; c.g.add(ch);
    const coil = D(c.cyl(0.5, 0.22, 0x2b45d6, 0, 0, 0, 16, ch)); c.cyl(0.18, 0.24, 0xe3e7ee, 0, 0, 0, 12, ch);
    c.anims.push((t, dt) => { coil.rotation.y += dt * 2; });
    c.box(0.7, 1.4, 0.4, C.body, ax - 2.3, 0, az - 0.5, 0.08); c.buttons(ax - 2.3, 1.0, az - 0.72, -1); c.estop(ax - 2.3, 0.6, az - 0.72, -1);
    c.outline(ax - 2.9, ax + 3.0, az - 1.1, az + 1.3);
  }, [261, 361]);
  // baler: outside against the north wall, fed through a chute in the wall; bales come out the east end
  machine('Baler', 'Baler', 'Baler', (c) => {
    const x0 = X(359), x1 = X(449), xc = (x0 + x1) / 2, L = x1 - x0, zc = Z(78) - 2.0, y0 = -0.27 - WELL.depth; // in the yard by the dock wall
    c.box(L, 2.6, 3.0, C.body, xc, y0, zc, 0.25);
    c.box(L + 0.05, 0.35, 3.05, C.blue, xc, y0 + 2.1, zc, 0.1);
    c.box(2.6, 1.6, 2.2, C.body2, xc - L * 0.25, y0 + 2.6, zc, 0.2);          // hopper on top
    c.box(2.2, 1.4, 1.6, C.body2, xc - L * 0.25, 0.8, Z(78) + 0.6, 0.12);    // feed chute inside the building
    c.box(1.4, 1.6, 1.0, C.body2, x1 - 1.2, y0, zc - 2.0, 0.12);            // control panel
    c.cyl(0.12, 0.12, C.red, x1 - 1.2, y0 + 1.66, zc - 2.0, 10);
    const rod = D(c.box(L * 0.45, 0.35, 0.35, C.frame, xc, y0 + 2.75, zc + 0.9, 0.06)); // hydraulic ram on top
    const bale = D(c.box(1.6, 1.3, 1.6, C.kraft2, x1 + 0.9, y0, zc, 0.08));
    for (const [dx, dz, dy] of [[2.8, -0.8, 0], [2.8, 0.9, 0], [2.8, 0.05, 1.3]]) c.box(1.6, 1.3, 1.6, C.kraft, x1 + dx, y0 + dy, zc + dz, 0.08); // finished bales
    c.light(x0 + 0.8, y0 + 2.6, zc - 1.2);
    c.anims.push((t) => { const k = 0.5 + 0.5 * Math.sin(t * 1.1); rod.position.x = xc - k * L * 0.25; const u = (t * 0.12) % 1; bale.position.x = x1 + 0.9 + u * 0.8; bale.scale.y = 0.4 + 0.6 * Math.min(1, u * 1.5); bale.position.y = y0 + (1.3 * bale.scale.y) / 2; });
  });
  // air compressor: northwest corner, along the west wall below the tanks (tank runs north–south)
  machine('Compressor', 'Air Compressor', 'Air compressor', (c) => {
    const xc = X(57), zc = Z(140);
    for (const dz of [-1.2, 1.2]) for (const dx of [-0.45, 0.45]) c.box(0.2, 0.5, 0.2, C.frame, xc + dx, 0, zc + dz, 0.04);
    const tank = D(new THREE.Group()); tank.position.set(xc, 1.25, zc); tank.rotation.x = Math.PI / 2; c.g.add(tank);
    c.cyl(0.8, 3.6, C.blue, 0, 0, 0, 16, tank);
    for (const sy of [-1.8, 1.8]) { const capm = mesh(new THREE.SphereGeometry(0.8, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), c.m(C.blue), 0, sy, 0); if (sy < 0) capm.rotation.x = Math.PI; tank.add(capm); }
    c.box(1.1, 0.9, 1.6, C.body, xc, 2.0, zc + 0.5, 0.15);                   // motor + pump
    c.box(1.0, 1.1, 0.25, C.yellow, xc, 1.9, zc - 0.6, 0.06);                // belt guard
    const fan = new THREE.Group(); fan.position.set(xc, 2.45, zc - 0.78); c.g.add(fan);
    const pulley = D(c.cyl(0.38, 0.08, C.frame, 0, 0, 0, 12, fan)); pulley.rotation.x = Math.PI / 2;
    c.box(0.12, 0.5, 0.1, C.red, 0, 0.2, 0, 0.02, pulley);
    c.box(1.0, 1.9, 1.2, C.body2, xc, 0, zc + 3.0, 0.15);                    // dryer cabinet
    c.cyl(0.2, 0.06, 0xffffff, xc + 0.82, 1.25, zc - 1.2, 12).rotation.z = Math.PI / 2; // gauge
    c.light(xc + 0.3, 1.9, zc + 3.0);
    c.anims.push((t, dt) => { pulley.rotation.y += dt * 14; tank.position.y = 1.25 + Math.sin(t * 40) * 0.006; });
  });
}

// =====================================================================
// People: walkers on aisle loops, and operators working at machines
// =====================================================================
// ---------- drills: fire evacuation and lockdown ----------
const EMERG = { mode: null };   // null | 'fire' | 'lock'
// between shifts (12:00–2:30 pm, plant clock): the warehouse crew walks out to their cars in the north row and drives home; machines and forklifts stop
const NIGHT = { lamps: [], lampM: null }; // lot and street light heads [x, z] (they light up after dark)
const VEHICLES = new Set(); // trucks and cars that drive through the yard (the gate opens for them)
// the plant's week (minutes since Sunday 00:00): 1st shift Mon–Thu 4 am–12 pm, 2nd shift Tue–Fri 2:30–10:30 pm, maintenance Mon–Fri 8 pm–4 am, office Mon–Fri 8 am–5 pm
const wk = (wm) => { wm = ((wm % 10080) + 10080) % 10080; return [Math.floor(wm / 1440), wm % 1440]; };
const crewOn = (wm) => { const [d, m] = wk(wm); return (d >= 1 && d <= 4 && m >= 240 && m < 720) || (d >= 2 && d <= 5 && m >= 870 && m < 1350); };
const maintOn = (wm) => { const [d, m] = wk(wm); return (d >= 1 && d <= 5 && m >= 1200) || (d >= 2 && d <= 6 && m < 240); };
const gapOn = (wm) => { const [d, m] = wk(wm); return d >= 1 && d <= 5 && m >= 720 && m < 870; };     // the break between 1st and 2nd shift
const SHIFT = { off: false, mode: null, spots: [], t0: 0, gap: false, win: (wm) => !crewOn(wm) };     // warehouse crew. mode: null | 'leave' (walking out now) | 'gone' | 'arrive'
const OFFICE = { off: false, mode: null, spots: [], win: (wm) => { const [d, m] = wk(wm); return !(d >= 1 && d <= 5 && m >= 480 && m < 1020); } };
const clockNow = () => { const q = /[?&]shift=(\d+)/.exec(location.search), dq = /[?&]day=(\d)/.exec(location.search), d = new Date(); // ?shift=<minutes>&day=<0-6> to test
  return (dq ? +dq[1] : d.getDay()) * 1440 + (q ? +q[1] + (performance.now() - SHIFT.t0) / 60000 : d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60); };
const nextShift = (wm) => { for (let i = 1; i <= 1008; i++) if (crewOn(wm + i * 10)) { const t = Math.ceil((wm + i * 10 - 10) / 30) * 30; let [d, m] = wk(t); while (!crewOn(d * 1440 + m)) { m += 30; if (m >= 1440) { m -= 1440; d = (d + 1) % 7; } }
  const h = Math.floor(m / 60), mm = m % 60; return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]} ${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; } return ''; };
const PEOPLE = [];               // every worker made by person()
const LIMBS = (p) => [p.legL, p.legR, p.knL, p.knR, p.armL, p.armR, p.elL, p.elR, p.up];
const POSE = (p) => ({ y: p.g.position.y, r: LIMBS(p).map((o) => [o.rotation.x, o.rotation.y, o.rotation.z]) });   // a worker's pose (seated, reaching…) to put back after a walk
const UNPOSE = (p, s) => { LIMBS(p).forEach((o, i) => o.rotation.set(...s.r[i])); p.g.position.y = s.y; };
// where each machine's status label sits (drawing px: the middle of the machine itself, not its conveyors)
const LABEL_AT = { 147: [450, 291], 144: [470, 430], 138: [568, 361], 126: [560, 520], 132: [575, 650], 149: [260, 621], 137: [934, 580], 130: [998, 662],
  110: [903, 418], 111: [903, 458], 112: [803, 588], 113: [744, 679], 150: [377, 567], 151: [241, 572], 152: [100, 512], 155: [62, 506], Strapper: [261, 361] };
const DOOR_SEGS = [];            // door openings (world x/z of both ends): people can walk through these
// ---- walkable map for drills: a 0.5-unit grid of the whole site, built from the real geometry ----
// A cell is blocked if any surface sits between knee and head height there (walls, machines, racks, desks, cars...).
const NAV = { x0: X(-130), z0: Z(-270), cs: 0.5, nx: 0, nz: 0, grid: null };
function buildNav(scene) {
  NAV.nx = Math.ceil((ROAD_X + 10 - NAV.x0) / NAV.cs); NAV.nz = Math.ceil((Z(780) - NAV.z0) / NAV.cs);
  const grid = new Uint8Array(NAV.nx * NAV.nz), skip = new Set();
  for (const p of PEOPLE) p.g.traverse((o) => skip.add(o));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const lo = 0.35, hi = 2.1;
  const mark = (x0, x1, z0, z1) => {
    const i0 = Math.max(0, Math.floor((x0 - NAV.x0) / NAV.cs)), i1 = Math.min(NAV.nx - 1, Math.floor((x1 - NAV.x0) / NAV.cs));
    const j0 = Math.max(0, Math.floor((z0 - NAV.z0) / NAV.cs)), j1 = Math.min(NAV.nz - 1, Math.floor((z1 - NAV.z0) / NAV.cs));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) grid[j * NAV.nx + i] = 1;
  };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh || skip.has(o) || !o.visible || (o.material && o.material.blending === THREE.AdditiveBlending)) return;
    let vis = true; for (let p = o.parent; p; p = p.parent) if (!p.visible) vis = false; if (!vis) return;
    const pos = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : pos.count, m = o.matrixWorld;
    // ground under this object: the yard is 0.27 lower than the plant floor (and the truck well a metre lower again)
    for (let k = 0; k < n; k += 3) {
      const ia = idx ? idx.getX(k) : k, ib = idx ? idx.getX(k + 1) : k + 1, ic = idx ? idx.getX(k + 2) : k + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(m); b.fromBufferAttribute(pos, ib).applyMatrix4(m); c.fromBufferAttribute(pos, ic).applyMatrix4(m);
      const gr = (v) => v.y - (inPlant(v.x, v.z) ? 0 : -0.27 + wellY(v.x, v.z)); // height above the ground right under each corner
      if (Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y) < 0.02 && Math.max(a.y, b.y, c.y) < 0.3) continue; // flat ground / floor surfaces
      const ra = gr(a), rb = gr(b), rc = gr(c), ymin = Math.min(ra, rb, rc), ymax = Math.max(ra, rb, rc);
      if (ymax < lo || ymin > hi) continue;
      mark(Math.min(a.x, b.x, c.x) - 0.05, Math.max(a.x, b.x, c.x) + 0.05, Math.min(a.z, b.z, c.z) - 0.05, Math.max(a.z, b.z, c.z) + 0.05);
    }
  });
  // the truck well is a drop: keep out
  mark(WELL.x0, WELL.x1, YARD.wall - WELL.flat - WELL.ramp, YARD.wall);
  // doorways are open (the door leaves swing)
  for (const [ax, az, bx, bz] of DOOR_SEGS) {
    const L = Math.hypot(bx - ax, bz - az), steps = Math.ceil(L / 0.25);
    for (let k = 1; k < steps; k++) { const x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps;
      for (let d = -0.9; d <= 0.9; d += 0.25) { const nx2 = -(bz - az) / L, nz2 = (bx - ax) / L, i = Math.floor((x + nx2 * d - NAV.x0) / NAV.cs), j = Math.floor((z + nz2 * d - NAV.z0) / NAV.cs); if (i >= 0 && j >= 0 && i < NAV.nx && j < NAV.nz) grid[j * NAV.nx + i] = 0; } }
  }
  NAV.grid = grid;
}
// ---- walk mode map: a finer 0.25 m grid built by sampling each triangle (not its bounding box), without anything that drives
// or walks around (forklifts, trucks, cars, people) — those are bumped into live instead
const WALK = { x0: 0, z0: 0, cs: 0.25, nx: 0, nz: 0, grid: null };
function buildWalkGrid(scene, skipObj) {
  WALK.x0 = NAV.x0; WALK.z0 = NAV.z0;
  WALK.nx = Math.ceil((ROAD_X + 10 - WALK.x0) / WALK.cs); WALK.nz = Math.ceil((Z(780) - WALK.z0) / WALK.cs);
  const grid = new Uint8Array(WALK.nx * WALK.nz), cs = WALK.cs;
  const lo = 0.3, hi = 1.9;                                                    // a curb or pallet edge under 0.3 m is a step; an overhead beam above 1.9 m clears your head
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const set = (x, z) => { const i = Math.floor((x - WALK.x0) / cs), j = Math.floor((z - WALK.z0) / cs); if (i >= 0 && j >= 0 && i < WALK.nx && j < WALK.nz) grid[j * WALK.nx + i] = 1; };
  const skipTree = (o) => { for (let p = o; p; p = p.parent) { if (p.userData.mover || VEHICLES.has(p) || p === skipObj) return true; } return false; };
  const people = new Set(); for (const p of PEOPLE) people.add(p.g);
  const shell = new Set(SHELL);
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh || (o.material && (o.material.blending === THREE.AdditiveBlending || (o.material.transparent && o.material.opacity < 0.05)))) return;
    let ok = true; for (let p = o; p; p = p.parent) { if (people.has(p)) { ok = false; break; } if (!p.visible && !shell.has(p)) { ok = false; break; } } if (!ok || skipTree(o)) return;
    const pos = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : pos.count, m = o.matrixWorld;
    const gr = (x, y, z) => y - (inPlant(x, z) ? 0 : -0.27 + wellY(x, z));
    for (let k = 0; k < n; k += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(k) : k).applyMatrix4(m); b.fromBufferAttribute(pos, idx ? idx.getX(k + 1) : k + 1).applyMatrix4(m); c.fromBufferAttribute(pos, idx ? idx.getX(k + 2) : k + 2).applyMatrix4(m);
      const y0 = Math.min(a.y, b.y, c.y), y1 = Math.max(a.y, b.y, c.y);
      if (y1 - y0 < 0.02 && y1 < 0.3) continue;                                // floor, paint, mats
      if (y1 < lo - 1.4 || y0 > hi + 0.3) continue;                            // nowhere near body height (allows for the lower yard)
      const hz = (p, q) => Math.hypot(p.x - q.x, p.z - q.z), Lh = Math.max(hz(a, b), hz(b, c), hz(c, a));
      const N = Math.max(1, Math.ceil(Lh / (cs * 0.6)), Math.min(8, Math.ceil((y1 - y0) / 0.5))); // dense across the floor plan, a few steps up a tall face
      for (let u = 0; u <= N; u++) for (let v = 0; v <= N - u; v++) {        // points across the triangle itself
        const wa = u / N, wb = v / N, wc = 1 - wa - wb;
        const x = a.x * wa + b.x * wb + c.x * wc, y = a.y * wa + b.y * wb + c.y * wc, z = a.z * wa + b.z * wb + c.z * wc, h = gr(x, y, z);
        if (h >= lo && h <= hi) set(x, z);
      }
    }
  });
  for (let z = YARD.wall - WELL.flat - WELL.ramp; z <= YARD.wall; z += cs / 2) for (let x = WELL.x0; x <= WELL.x1; x += cs / 2) set(x, z); // the truck well is a drop
  for (const [ax, az, bx, bz] of DOOR_SEGS) {                                // door leaves swing: doorways stay open
    const L = Math.hypot(bx - ax, bz - az), steps = Math.ceil(L / 0.1), nx2 = -(bz - az) / L, nz2 = (bx - ax) / L;
    for (let k = 1; k < steps; k++) { const x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps;
      for (let d = -0.9; d <= 0.9; d += 0.1) { const i = Math.floor((x + nx2 * d - WALK.x0) / cs), j = Math.floor((z + nz2 * d - WALK.z0) / cs); if (i >= 0 && j >= 0 && i < WALK.nx && j < WALK.nz) grid[j * WALK.nx + i] = 0; } }
  }
  WALK.grid = grid;
}
const inPlant = (x, z) => x > X(35) && x < X(1078) && z > Z(78) && z < Z(698);
const cellOf = (x, z) => [Math.floor((x - NAV.x0) / NAV.cs), Math.floor((z - NAV.z0) / NAV.cs)];
const free = (i, j) => i >= 0 && j >= 0 && i < NAV.nx && j < NAV.nz && !NAV.grid[j * NAV.nx + i];
function nearestFree(i, j) {
  if (free(i, j)) return [i, j];
  for (let r = 1; r < 40; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if ((Math.abs(di) === r || Math.abs(dj) === r) && free(i + di, j + dj)) return [i + di, j + dj];
  return [i, j];
}
// A* on the grid (8 directions, no corner cutting), then straightened with line-of-sight checks
function navPath(x0, z0, x1, z1) {
  const [si, sj] = cellOf(x0, z0), [gi, gj] = nearestFree(...cellOf(x1, z1));
  const N = NAV.nx, start = sj * N + si, goal = gj * N + gi;
  const gS = new Float32Array(N * NAV.nz).fill(Infinity), came = new Int32Array(N * NAV.nz).fill(-1), closed = new Uint8Array(N * NAV.nz);
  const heap = [], push = (k, f) => { heap.push([f, k]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const h = (k) => { const dx = Math.abs((k % N) - gi), dz = Math.abs(Math.floor(k / N) - gj); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  gS[start] = 0; push(start, h(start));
  let guard = 0;
  while (heap.length && guard++ < 400000) {
    const [, k] = pop(); if (closed[k]) continue; closed[k] = 1; if (k === goal) break;
    const i = k % N, j = Math.floor(k / N);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue; const ni = i + di, nj = j + dj;
      const near = Math.abs(ni - si) <= 7 && Math.abs(nj - sj) <= 7 && ni >= 0 && nj >= 0 && ni < N && nj < NAV.nz; // getting up from a desk / out of a chair
      if (!free(ni, nj) && !near) continue;
      if (di && dj && !near && (!free(i + di, j) || !free(i, j + dj))) continue;
      const nk = nj * N + ni, ng = gS[k] + (di && dj ? 1.414 : 1) * (free(ni, nj) ? 1 : 4);
      if (ng < gS[nk]) { gS[nk] = ng; came[nk] = k; push(nk, ng + h(nk)); }
    }
  }
  if (came[goal] < 0 && goal !== start) return null;
  const cells = []; for (let k = goal; k >= 0; k = came[k]) { cells.unshift(k); if (k === start) break; }
  const clear = (k0, k1) => { const i0 = k0 % N, j0 = Math.floor(k0 / N), i1 = k1 % N, j1 = Math.floor(k1 / N), n = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0)) * 2;
    for (let s = 0; s <= n; s++) { const fi = i0 + (i1 - i0) * s / n, fj = j0 + (j1 - j0) * s / n; for (const [oi, oj] of [[0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]]) if (!free(Math.floor(fi + 0.5 + oi), Math.floor(fj + 0.5 + oj))) return false; } return true; };
  const pts = [cells[0]]; let anchor = 0;
  for (let k = 2; k < cells.length; k++) if (!clear(cells[anchor], cells[k])) { pts.push(cells[k - 1]); anchor = k - 1; }
  pts.push(cells[cells.length - 1]);
  return pts.map((k) => { const x = NAV.x0 + ((k % N) + 0.5) * NAV.cs, z = NAV.z0 + (Math.floor(k / N) + 0.5) * NAV.cs; return [x, groundY(x, z), z]; });
}
const groundY = (x, z) => inPlant(x, z) || (x > X(931) && x < X(967) && z > Z(78) - 0.5) ? 0 : (Math.abs(x - X(RAMP.x)) < RAMP.half * SC && z > Z(78) - RAMP.len ? -0.27 * (Z(78) - z) / RAMP.len : -0.27);
const ASM = () => ({ x: X(772) + 3.4 * 2.9, z: YARD.wall - 8 }); // assembly point (the X painted in the front lot's drive aisle)
const pxOf = (x, z) => [x / SC + OX, z / SC + OY];
// open aisles on the plant floor (drawing px): people walk these instead of through machines
const AISLE = { A: [170, 195], B: [440, 195], C: [620, 195], D: [760, 200], E: [760, 400], F: [760, 597], G: [705, 597], H: [420, 597], I: [340, 528], J: [170, 528] };
const AISLE_E = [['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'E'], ['E', 'F'], ['F', 'G'], ['G', 'H'], ['H', 'I'], ['I', 'J'], ['J', 'A']];
function aislePath(px, py, goal) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let start = 'A'; for (const k in AISLE) if (dist(AISLE[k], [px, py]) < dist(AISLE[start], [px, py])) start = k;
  const D = {}, prev = {}, Q = new Set(Object.keys(AISLE)); for (const k of Q) D[k] = Infinity; D[start] = 0;
  while (Q.size) { let u = null; for (const k of Q) if (u === null || D[k] < D[u]) u = k; Q.delete(u); if (u === goal) break;
    for (const [a, b] of AISLE_E) { const v = a === u ? b : b === u ? a : null; if (v && Q.has(v) && D[u] + dist(AISLE[u], AISLE[v]) < D[v]) { D[v] = D[u] + dist(AISLE[u], AISLE[v]); prev[v] = u; } } }
  const out = []; for (let k = goal; k; k = prev[k]) { out.unshift(AISLE[k]); if (k === start) break; }
  return out;
}
const HIDE_ROOMS = [[1048, 168], [1048, 222], [868, 102], [918, 275], [975, 275], [918, 348], [1000, 345], [1045, 345], [928, 207], [970, 207], [928, 237], [970, 237], [790, 120], [1030, 420], [1048, 284]];
function drillController(anims, scene) {
  const ctl = { list: [] };
  const snap = (p) => ({ pos: p.g.position.clone(), rot: p.g.rotation.y, vis: p.g.visible, r: [p.legL, p.legR, p.knL, p.knR, p.armL, p.armR, p.elL, p.elR, p.up].map((o) => [o.rotation.x, o.rotation.y, o.rotation.z]) });
  const restore = (p, sn) => { p.g.position.copy(sn.pos); p.g.rotation.y = sn.rot; p.g.visible = sn.vis; [p.legL, p.legR, p.knL, p.knR, p.armL, p.armR, p.elL, p.elR, p.up].forEach((o, i) => o.rotation.set(...sn.r[i])); };
  ctl.start = (mode) => {
    if (EMERG.mode) ctl.stop();
    EMERG.mode = mode; ctl.list = []; NAV.grid = null;
    const asm = ASM(), used = {};
    let n = 0;
    for (const p of PEOPLE) {
      if (p.g.parent !== scene || p.gone) continue;               // forklift drivers stay with their trucks (parked); the crew that went home stays gone
      const sn = snap(p), [px, py] = pxOf(p.g.position.x, p.g.position.z);
      const outside = py < 80 || px > 1078;
      const office = !outside && px >= 845, brk = !outside && px >= 698 && px <= 748 && py <= 152;
      let route = [];                                              // [px, py, y]
      if (!NAV.grid) buildNav(scene);
      if (mode === 'fire') {
        const k = n++, col = k % 10, row = Math.floor(k / 10);             // lined up in rows on the X, facing the building (for the head count)
        const goal = [asm.x + (col - 4.5) * 0.85 + (row % 2) * 0.3, asm.z + 2.0 - row * 0.95];
        const nav = navPath(p.g.position.x, p.g.position.z, goal[0], goal[1]);
        if (nav) { ctl.list.push({ p, sn, pts: [[p.g.position.x, p.g.position.y, p.g.position.z], ...nav, [goal[0], -0.27, goal[1]]], i: 0, done: false, speed: 2.4 + (k % 4) * 0.25, face: [asm.x, asm.z] }); p.g.visible = true; p.up.rotation.set(0, 0, 0); continue; }
        const toRamp = [[680, 110, 0], [680, 79, 0], [680, -12, -0.27], [745, -110, -0.27]];
        if (outside) route = [];
        else if (office) route = [[950, 140, 0], [950, 120, 0], [945, 82, 0], [945, 70, -0.27], [945, 20, -0.27]];
        else if (brk) route = [[722, 160, 0], [690, 150, 0], ...toRamp];
        else route = [...aislePath(px, py, 'C').map(([a, b]) => [a, b, 0]), ...toRamp];
        ctl.list.push({ p, sn, pts: [[p.g.position.x, p.g.position.y, p.g.position.z], ...route.map(([a, b, y]) => [X(a), y, Z(b)]), [goal[0], -0.27, goal[1]]], i: 0, done: false, speed: 2.4 + (k % 4) * 0.25, face: [asm.x, asm.z] });
      } else {
        // lockdown: get into the nearest room with a door, lock it, keep away from the door, crouch down
        const byDist = HIDE_ROOMS.slice().sort((h1, h2) => Math.hypot(h1[0] - px, h1[1] - py) - Math.hypot(h2[0] - px, h2[1] - py));
        let best = byDist.find((h) => (used[h.join(',')] || 0) < 6) || byDist[0];        // a room holds about 6; the rest go to the next room
        if (outside) best = [1048, 168];
        const key = best.join(','), c = used[key] = (used[key] || 0) + 1;
        const goal = [X(best[0]) + ((c % 3) - 1) * 0.9, Z(best[1]) - 1.2 + Math.floor(c / 3) * 0.8];
        { const nav = navPath(p.g.position.x, p.g.position.z, goal[0], goal[1]);
          if (nav) { const last = nav[nav.length - 1]; ctl.list.push({ p, sn, pts: [[p.g.position.x, p.g.position.y, p.g.position.z], ...nav], i: 0, done: false, speed: 3.6, face: null, hide: last }); p.g.visible = true; p.up.rotation.set(0, 0, 0); continue; } }
        if (outside) route = [[945, 20, -0.27], [945, 70, -0.27], [945, 82, 0], [950, 120, 0], [950, 140, 0]];
        else if (!office && !brk) route = [...aislePath(px, py, 'D').map(([a, b]) => [a, b, 0])];
        if (!office && !brk && best[0] > 845 && !outside) route.push([850, 200, 0]);
        ctl.list.push({ p, sn, pts: [[p.g.position.x, p.g.position.y, p.g.position.z], ...route.map(([a, b, y]) => [X(a), y, Z(b)]), [goal[0], 0, goal[1]]], i: 0, done: false, speed: 3.6, face: null });
      }
      p.g.visible = true;
      p.up.rotation.set(0, 0, 0); p.armL.rotation.x = p.armR.rotation.x = 0;
    }
    // doors: fire → dock doors open for the way out; lockdown → every dock door rolls down and locks
    for (const d of DOCKS.values()) { d.saved = d.target; d.target = mode === 'fire' ? d.target : 0; }
  };
  ctl.stop = () => {
    if (!EMERG.mode) return;
    for (const it of ctl.list) restore(it.p, it.sn);
    for (const d of DOCKS.values()) if (d.saved !== undefined) d.target = d.saved;
    EMERG.mode = null; ctl.list = [];
  };
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  anims.push((t, dt) => {                                         // runs last: overrides each worker's normal routine
    if (!EMERG.mode) return;
    for (const it of ctl.list) {
      const { p } = it;
      if (!it.cur) { it.cur = new THREE.Vector3(...it.pts[0]); it.rot = p.g.rotation.y; }
      p.g.position.copy(it.cur); p.g.rotation.y = it.rot; p.g.visible = true;    // our own position (the normal routine keeps moving theirs)
      if (!it.done) {
        let step = it.speed * dt;
        while (step > 0 && it.i < it.pts.length - 1) {
          a.set(...it.pts[it.i]); b.set(...it.pts[it.i + 1]);
          const cur = it.cur, segLen = Math.hypot(b.x - cur.x, b.z - cur.z);
          if (segLen <= step) { cur.copy(b); it.i++; step -= segLen; continue; }
          const k = step / segLen; cur.x += (b.x - cur.x) * k; cur.z += (b.z - cur.z) * k;
          const tot = Math.hypot(b.x - a.x, b.z - a.z) || 1, done = 1 - Math.hypot(b.x - cur.x, b.z - cur.z) / tot; cur.y = a.y + (b.y - a.y) * done;
          it.rot = -Math.atan2(b.z - a.z, b.x - a.x); step = 0;
        }
        p.g.position.copy(it.cur); p.g.rotation.y = it.rot;
        if (it.i >= it.pts.length - 1) it.done = true;
        const ph = t * (EMERG.mode === 'lock' ? 9 : 7.5) + p.g.id, sw = Math.sin(ph), run = EMERG.mode === 'lock' ? 1.3 : 1;
        p.legL.rotation.z = sw * 0.55 * run; p.legR.rotation.z = -sw * 0.55 * run;
        p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.9 - 0.1; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.9 - 0.1;
        p.armL.rotation.z = -sw * 0.5 * run; p.armR.rotation.z = sw * 0.5 * run; p.elL.rotation.z = p.elR.rotation.z = EMERG.mode === 'lock' ? 1.2 : 0.4;
        p.up.rotation.z = EMERG.mode === 'lock' ? -0.25 : -0.05;
      } else if (EMERG.mode === 'fire') {                            // at the assembly point: stand facing the building, shift a little, look around
        if (it.face) { it.rot = -Math.atan2(Z(300) - it.cur.z, X(600) - it.cur.x); p.g.rotation.y = it.rot; }
        p.legL.rotation.z = p.legR.rotation.z = 0; p.knL.rotation.z = p.knR.rotation.z = -0.05;
        p.armL.rotation.z = 0.1; p.armR.rotation.z = 0.1; p.elL.rotation.z = p.elR.rotation.z = 0.5; p.armL.rotation.x = -0.3; p.armR.rotation.x = 0.3; // arms folded
        p.up.rotation.y = Math.sin(t * 0.6 + p.g.id) * 0.35; p.up.rotation.z = 0;
      } else {                                                       // hiding: crouched low, still, against the wall away from the door
        p.legL.rotation.z = p.legR.rotation.z = 1.7; p.knL.rotation.z = p.knR.rotation.z = -2.3;
        p.g.position.y = -0.55; p.up.rotation.z = -0.55; p.up.rotation.y = 0;
        p.armL.rotation.z = p.armR.rotation.z = 0.9; p.elL.rotation.z = p.elR.rotation.z = 1.8;
      }
    }
  });
  return ctl;
}
// between shifts: the warehouse crew walks out to the north row, gets in their cars and drives home; back at 2nd shift
function shiftController(anims, scene) { SHIFT.t0 = performance.now(); goHome(anims, scene, SHIFT, false); goHome(anims, scene, OFFICE, true); }
function goHome(anims, scene, G, office) {
  G.off = false; G.mode = null;
  let list = [], hidden = [];
  const begin = (fresh) => {
    G.off = true; G.mode = fresh ? 'leave' : 'gone'; list = []; hidden = [];
    for (const sp of G.spots) { sp.need = 0; sp.arrived = 0; }
    const wm = clockNow(), mOn = !office && maintOn(wm); if (!office) SHIFT.gap = gapOn(wm);
    const walkers = PEOPLE.filter((p) => !p.office === !office && p.g.parent === scene && !(p.maint && mOn)); // everyone in a vest goes (the maintenance techs stay for their shift)
    for (const p of walkers) p.pose = POSE(p);
    if (!office) for (const p of PEOPLE) if (p.driver && !(p.stays && SHIFT.gap)) { hidden.push(p); p.gone = true; }   // forklift drivers park and go too (the FG loader works the break)
    const spots = G.spots;
    walkers.forEach((p, k) => {
      p.gone = true; hidden.push(p);
      if (!fresh || !spots.length) return;
      if (!NAV.grid) buildNav(scene);
      const sp = spots[k % spots.length]; sp.need++;
      const gx = sp.x - 1.25 + (sp.need > 1 ? 2.5 : 0), gz = sp.z + 0.3;                      // driver's door, or the passenger side for a second rider
      const nav = navPath(p.g.position.x, p.g.position.z, gx, gz);
      if (!nav) { sp.need--; return; }
      list.push({ p, sp, pts: [[p.g.position.x, p.g.position.y, p.g.position.z], ...nav, [gx, -0.27, gz]], i: 0, done: false, wait: (k % 12) * 1.5, speed: 1.5 + (k % 4) * 0.15 });
    });
    spots.forEach((sp, i) => (sp.delay = sp.need ? 2 : 8 + (i % 9) * 6));                     // empty cars: their drivers already left
  };
  const back = (p) => { p.gone = false; p.g.visible = true; if (p.pose) { UNPOSE(p, p.pose); p.pose = null; } };
  const end = () => { for (const p of hidden) back(p); G.off = false; G.mode = null; list = []; hidden = []; };
  if (!office) { const near = PEOPLE.filter((p) => !p.office && p.g.parent === scene).map((p) => [p, Math.hypot(p.g.position.x - X(795), p.g.position.z - Z(121))]).sort((u, v) => u[1] - v[1]); // the two nearest the maintenance cage are the maintenance techs
    near.slice(0, 2).forEach(([p]) => { p.maint = true; p.role = 'Maintenance tech'; }); }
  const arrive = () => {                                           // next shift: each car parks, its riders walk in to their posts
    G.mode = 'arrive'; G.carsIn = false; list = [];
    if (!NAV.grid) buildNav(scene);
    const spots = G.spots, ws = hidden.filter((p) => !p.driver), seat = new Map();
    if (!spots.length) return;
    ws.forEach((p, k) => { const sp = spots[k % spots.length], n = seat.get(sp) || 0; seat.set(sp, n + 1);
      const side = n % 2 ? 1 : -1, post = p.g.position.clone();                                        // out of the car, round the back, in to work
      const [gx, gz] = sp.kind === 'C' ? [sp.x + 0.3, sp.z + side * 1.25] : sp.kind === 'A' || sp.kind === 'B' ? [sp.x + side * 1.25, sp.z - 0.3] : [sp.x + side * 1.25, sp.z + 2.8];
      const nav = navPath(gx, gz, post.x, post.z);
      if (!nav) { list.push({ p, sp, arr: true, pts: [[post.x, post.y, post.z]], i: 0, done: false, wait: 0, speed: 1.6 }); return; }
      list.push({ p, sp, arr: true, pts: [[gx, -0.27, gz], ...nav, [post.x, post.y, post.z]], i: 0, done: false, wait: 1 + n * 1.2, speed: 1.5 + (k % 4) * 0.15 }); });
  };
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  anims.push((t, dt) => {                                         // runs after the normal routines: overrides the crew that is leaving
    const wm = clockNow(), inWin = G.win(wm);
    if (inWin && !G.off) begin(!G.win(wm - 20));                    // only walk out if the shift just ended; later on they are already gone
    else if (G.off && G.mode !== 'arrive' && !G.win(wm + 12) && (inWin || G.win(wm - 20))) arrive();   // they start coming in about 12 minutes before the shift, so it starts on time
    else if (!inWin && G.off && G.mode !== 'arrive') end();                                              // (page opened well into the shift: they are already at work)
    if (!office && G.off && G.mode !== 'arrive') { const on = maintOn(wm); for (const p of PEOPLE) if (p.maint) { // maintenance techs: on the floor for their shift only
      if (on && p.gone) { back(p); const i = hidden.indexOf(p); if (i >= 0) hidden.splice(i, 1); }
      else if (!on && !p.gone && p.g.parent === scene) { p.gone = true; hidden.push(p); } } }
    if (G.mode === 'arrive' && !inWin && G.carsIn && list.every((it) => it.done)) end();                // machines start at shift time, once everyone is in
    if (!G.off || EMERG.mode) { if (G.off) for (const it of list) if (!it.done) it.p.g.visible = false; return; }
    if (G.mode === 'arrive' && G.spots.some((sp) => sp.carIn)) for (const p of hidden) if (p.driver) p.gone = false;   // the first ones in take the forklifts
    for (const p of hidden) if (p.gone) p.g.visible = false;
    for (const it of list) {
      if (it.done) continue;
      const { p } = it;
      if (it.arr && !it.sp.carIn) continue;                                                      // still on the way in
      if (it.arr && it.wait > 0) { it.wait -= dt; continue; }                                    // getting out of the car
      if (!it.cur) { it.cur = new THREE.Vector3(...it.pts[0]); it.rot = p.g.rotation.y; }
      if (it.wait > 0) { it.wait -= dt; p.g.visible = true; p.g.position.copy(it.cur); p.g.rotation.y = it.rot; continue; } // finishing up before walking out
      p.up.rotation.set(0, 0, 0); p.armL.rotation.x = p.armR.rotation.x = 0;
      let step = it.speed * dt;
      while (step > 0 && it.i < it.pts.length - 1) {
        a.set(...it.pts[it.i]); b.set(...it.pts[it.i + 1]);
        const cur = it.cur, segLen = Math.hypot(b.x - cur.x, b.z - cur.z);
        if (segLen <= step) { cur.copy(b); it.i++; step -= segLen; continue; }
        const k = step / segLen; cur.x += (b.x - cur.x) * k; cur.z += (b.z - cur.z) * k;
        const tot = Math.hypot(b.x - a.x, b.z - a.z) || 1, f = 1 - Math.hypot(b.x - cur.x, b.z - cur.z) / tot; cur.y = a.y + (b.y - a.y) * f;
        it.rot = -Math.atan2(b.z - a.z, b.x - a.x); step = 0;
      }
      if (it.i >= it.pts.length - 1) { it.done = true; if (it.arr) back(p); else it.sp.arrived++; continue; } // in the car / at work
      p.g.visible = true; p.g.position.copy(it.cur); p.g.rotation.y = it.rot;
      const ph = t * 6 + p.g.id, sw = Math.sin(ph);                                          // an easy walk
      p.legL.rotation.z = sw * 0.45; p.legR.rotation.z = -sw * 0.45;
      p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.7 - 0.1; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.7 - 0.1;
      p.armL.rotation.z = -sw * 0.35; p.armR.rotation.z = sw * 0.35; p.elL.rotation.z = p.elR.rotation.z = 0.25; p.up.rotation.z = -0.03;
    }
  });
}
const SHIRTS = [0x8a929c, 0xe9e9e6, 0x3c4656, 0x6b4f3a, 0x2f3f5c];
let personN = 0;
// a worker: legs with knees, an upper body that can lean and twist (arms with elbows, head on top).
// Facing +x. Positive rotation.z swings a limb forward.
const capG = (r, len, seg = 10) => { const k = `cap${r}|${len}|${seg}`; if (!gcache.has(k)) gcache.set(k, new THREE.CapsuleGeometry(r, len, 4, seg)); return gcache.get(k); };
// torso built along x then stood up: depth (front-back) and half width change from hips to shoulders
function torsoG(key, h, depthF, widthF) {
  const k = 'torso' + key; if (gcache.has(k)) return gcache.get(k);
  const g = loft(k + 'raw', 0, h, 14, (x) => { const t = x / h, f = endF(x, 0, h, Math.min(0.03, h * 0.1), Math.min(0.1, h * 0.1), 2.2); const d = depthF(t), w = widthF(t) * (0.55 + 0.45 * f); return { yb: -d / 2 * (0.6 + 0.4 * f), yt: d / 2 * (0.6 + 0.4 * f), wb: w, wt: w, p: 2.6 }; }, 18).clone();
  g.rotateZ(Math.PI / 2); gcache.set(k, g); return g;
}
function hatG() {
  if (gcache.has('hardhat')) return gcache.get('hardhat');
  const pts = [[0, 0.2], [0.06, 0.197], [0.12, 0.18], [0.16, 0.14], [0.18, 0.08], [0.185, 0.03], [0.2, 0.012], [0.235, 0.0], [0.235, -0.012], [0.18, -0.005], [0.17, 0.0]];
  const g = new THREE.LatheGeometry(pts.map(([a, b]) => new THREE.Vector2(a, b)), 22); gcache.set('hardhat', g); return g;
}
function person(scene, { vest = C.amber, hat = C.blue, skin = 0xe0b48a, bald = false, office = false } = {}) {
  const g = new THREE.Group(); scene.add(g);
  const n = personN++;
  const pants = smat(n % 3 ? 0x27324a : 0x3d4350, { roughness: 0.95 }), vestM = smat(vest, { roughness: 0.7 }), skinM = smat(skin, { roughness: 0.6 }), hatM = smat(hat, { roughness: 0.3, metalness: 0.05 });
  const shirt = smat(SHIRTS[n % SHIRTS.length], { roughness: 0.9 }), boot = smat(0x3b2a1e, { roughness: 0.75 }), refl = smat(0xe6eaef, { roughness: 0.3, metalness: 0.5 });
  const glove = smat(n % 2 ? 0x8a6a3a : 0x3a3f46, { roughness: 0.9 }), hair = smat([0x1d1712, 0x3b2a1e, 0x5a4632, 0x121212, 0x7a5a32, 0x5e5e5e][(n * 5) % 6], { roughness: 0.9 });
  const leg = (s) => { const p = D(new THREE.Group()); p.position.set(0, 1.0, s * 0.11); g.add(p);
    p.add(mesh(capG(0.09, 0.3), pants, 0, -0.24, 0));                                         // thigh
    const kn = D(new THREE.Group()); kn.position.set(0, -0.48, 0); p.add(kn);
    kn.add(mesh(capG(0.07, 0.32), pants, 0, -0.22, 0));                                      // shin
    kn.add(mesh(rbox(0.3, 0.12, 0.15, 0.05, true), boot, 0.05, -0.44, 0));                   // boot
    kn.add(mesh(new THREE.SphereGeometry(0.075, 10, 8), boot, 0.17, -0.45, 0, false)); kn.children[kn.children.length - 1].scale.set(1, 0.75, 1); // steel toe cap
    kn.add(mesh(rbox(0.33, 0.035, 0.17, 0.015, true), smat(0x161210), 0.05, -0.505, 0, false)); // sole
    kn.add(mesh(cylG(0.085, 0.06, 12), boot, 0, -0.36, 0, false));                            // boot collar
    bake(kn); bake(p); p.userData.knee = kn; return p; };
  const legL = leg(1), legR = leg(-1);
  const up = D(new THREE.Group()); up.position.set(0, 1.0, 0); g.add(up);                // hips: lean / twist from here
  const depth = (t) => 0.22 + 0.06 * Math.sin(Math.PI * Math.min(1, t * 1.2)), width = (t) => t < 0.35 ? 0.18 - 0.02 * (t / 0.35) : 0.16 + 0.1 * Math.min(1, (t - 0.35) / 0.5);
  up.add(mesh(torsoG('b', 0.9, depth, width), shirt, 0, 0, 0));                           // torso: hips → waist → chest → shoulders
  if (!office) {
    up.add(mesh(torsoG('v', 0.62, (t) => depth((0.2 + 0.62 * t) / 0.9) + 0.035, (t) => width((0.2 + 0.62 * t) / 0.9) + 0.02), vestM, 0, 0.2, 0)); // safety vest
    for (const y of [0.38, 0.56]) up.add(mesh(torsoG('s' + y, 0.05, () => depth((y + 0.025) / 0.9) + 0.05, () => width((y + 0.025) / 0.9) + 0.03), refl, 0, y, 0, false)); // reflective bands
    up.add(mesh(boxG(0.01, 0.6, 0.03), smat(0x2a2d31), 0.16, 0.5, 0, false));               // vest zipper
  } else { up.add(mesh(boxG(0.02, 0.55, 0.04), smat(0xffffff), 0.15, 0.55, 0, false)); for (let i = 0; i < 4; i++) up.add(mesh(cylG(0.012, 0.01, 6), smat(0xffffff), 0.16, 0.38 + i * 0.12, 0.03, false).rotateZ(Math.PI / 2)); } // placket + buttons
  up.add(mesh(torsoG('belt', 0.07, () => depth(0.03) + 0.015, () => width(0.03) + 0.01), smat(0x2a2420), 0, 0.0, 0));     // belt
  up.add(mesh(rbox(0.03, 0.06, 0.08, 0.01, true), smat(0xb0b6bd, { metalness: 0.8, roughness: 0.3 }), depth(0.03) / 2 + 0.01, 0.035, 0, false)); // buckle
  up.add(mesh(rbox(0.02, 0.1, 0.07, 0.01, true), smat(0xf4f6f8), 0.17, 0.66, 0.1, false));  // ID badge
  up.add(mesh(cylG(0.065, 0.14, 12), skinM, 0, 0.93, 0));                                   // neck
  const hd = mesh(new THREE.SphereGeometry(0.15, 22, 16), skinM, 0.005, 1.1, 0); hd.scale.set(1.05, 1.18, 0.92); up.add(hd); // head
  up.add(mesh(new THREE.SphereGeometry(0.1, 14, 10), skinM, 0.045, 1.02, 0, false)); up.children[up.children.length - 1].scale.set(0.85, 0.65, 1.1); // jaw
  const ns = mesh(new THREE.ConeGeometry(0.03, 0.07, 8), skinM, 0.16, 1.09, 0, false); ns.rotation.z = -Math.PI / 2 - 0.3; up.add(ns); // nose
  for (const z of [-0.135, 0.135]) { const e = mesh(new THREE.SphereGeometry(0.035, 8, 6), skinM, -0.005, 1.1, z, false); e.scale.set(0.7, 1.2, 0.5); up.add(e); } // ears
  for (const z of [-0.055, 0.055]) { up.add(mesh(new THREE.SphereGeometry(0.022, 8, 6), smat(0xf6f6f2), 0.148, 1.13, z, false)); up.add(mesh(new THREE.SphereGeometry(0.012, 6, 5), smat(0x1a1a1a), 0.166, 1.13, z, false)); up.add(mesh(boxG(0.02, 0.012, 0.05), hair, 0.155, 1.168, z, false)); } // eyes, brows
  up.add(mesh(boxG(0.01, 0.012, 0.07), smat(0x9a5a50), 0.15, 1.035, 0, false));             // mouth
  if (!office) up.add(mesh(rbox(0.03, 0.045, 0.26, 0.015, true), smat(0x9fb4c2, { roughness: 0.08, metalness: 0.6 }), 0.178, 1.13, 0, false)); // safety glasses
  { // hair (no hard hats): a cap over the top and a band around the back and sides, styles vary by person
    const style = bald ? 3 : n % 4, hs = (o) => { o.scale.set(1.05, 1.18, 0.92); return o; }, r = style === 2 ? 0.172 : style === 3 ? 0.155 : 0.162;
    up.add(hs(mesh(new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.36), hair, 0.0, 1.1, 0, false)));                 // top
    up.add(hs(mesh(new THREE.SphereGeometry(r, 16, 10, -Math.PI * 0.5, Math.PI, 0, Math.PI * (style === 1 ? 0.7 : 0.6)), hair, -0.005, 1.1, 0, false))); // back and sides
    if (style === 1) { up.add(mesh(new THREE.SphereGeometry(0.06, 10, 8), hair, -0.17, 1.12, 0, false)); const pt = mesh(new THREE.CylinderGeometry(0.045, 0.02, 0.22, 8), hair, -0.2, 1.0, 0, false); pt.rotation.z = -0.3; up.add(pt); } // ponytail
    if (style === 2) for (let k = 0; k < 7; k++) { const a = (k / 7) * Math.PI * 2; up.add(mesh(new THREE.SphereGeometry(0.05, 8, 6), hair, -0.02 + Math.cos(a) * 0.09, 1.27, Math.sin(a) * 0.1, false)); } // curls on top
  }
  const arm = (s) => { const p = D(new THREE.Group()); p.position.set(0, 0.84, s * 0.29); up.add(p);
    p.add(mesh(new THREE.SphereGeometry(0.075, 12, 8), shirt, 0, -0.02, 0, false)); // shoulder
    p.add(mesh(capG(0.068, 0.3), shirt, 0, -0.21, 0));                                       // upper arm (sleeve)
    const el = D(new THREE.Group()); el.position.set(0, -0.44, 0); p.add(el);
    el.add(mesh(capG(0.055, 0.25), office ? shirt : skinM, 0, -0.17, 0));                   // forearm
    el.add(mesh(capG(0.05, 0.08), glove, 0, -0.39, 0));                                      // hand
    el.add(mesh(capG(0.02, 0.06), glove, 0.04, -0.37, s * -0.03, false));                    // thumb
    bake(el); bake(p); p.userData.elbow = el; return p; };
  const armL = arm(1), armR = arm(-1);
  bake(up);
  for (const part of [armL, armR, legL.userData.knee, legR.userData.knee, armL.userData.elbow, armR.userData.elbow]) part.traverse((o) => { if (o.isMesh) o.castShadow = false; }); // small parts: no shadow pass (the body's shadow is enough)
  const P = { g, legL, legR, armL, armR, up, knL: legL.userData.knee, knR: legR.userData.knee, elL: armL.userData.elbow, elR: armR.userData.elbow, office };
  PEOPLE.push(P);
  return P;
}
const SKINS = [0xe0b48a, 0xc68e5e, 0x8d5a3b, 0xf0c9a0, 0xa8714a];
function buildPeople(scene, anims) {
  let madeBald = false;
  const crew = [];
  // walking loops through the aisles (drawing coordinates)
  const loops = [
    { pts: [[195, 150], [440, 150], [440, 156], [195, 156]], speed: 1.5 }, // (clear of the building columns)
    { pts: [[856, 285], [880, 285], [880, 385], [856, 385]], speed: 1.4 },
    { pts: [[130, 525], [340, 525], [340, 532], [130, 532]], speed: 1.3 },
    { pts: [[420, 594], [705, 594], [705, 600], [420, 600]], speed: 1.6 },
    { pts: [[415, 556], [470, 556], [470, 564], [415, 564]], speed: 1.2 },
    { pts: [[134, 120], [156, 120], [156, 170], [134, 170]], speed: 1.5 }, // beside the finished-goods block, not through it
    { pts: [[890, 500], [965, 500], [965, 512], [890, 512]], speed: 1.25 },
    { pts: [[908, 140], [918, 140], [918, 186], [908, 186]], speed: 1.1 }, // clear of the coffee counter
  ];
  loops.forEach((lp, i) => {
    const path = roundedPath(lp.pts, 0.6, true), L = path.getLength();
    for (let k = 0; k < (i < 4 ? 2 : 1); k++) {
      const green = (i + k) % 4 === 3;
      const p = person(scene, { skin: SKINS[(i + k) % SKINS.length], hat: (i + k) % 3 ? C.blue : 0xffffff, vest: green ? 0xc6e03a : C.amber, bald: green && !madeBald });
      if (green) madeBald = true; // one green-shirt walker goes without a hard hat
      p.role = 'Material handler';
      crew.push(p.g);
      let s = (k * 0.5 + i * 0.13) * L;
      const tan = new THREE.Vector3();
      // what they carry: a box in both hands, a clipboard, or nothing (arms swing)
      const carry = (i + k) % 3 === 0 ? 'box' : (i + k) % 3 === 1 ? 'clip' : '';
      if (carry === 'box') { const bx = mesh(boxG(0.55, 0.4, 0.6), smat(C.kraft), 0.5, 0.42, 0); p.up.add(bx); bx.add(mesh(boxG(0.56, 0.06, 0.1), smat(0xd7bf8f), 0, 0.17, 0, false)); }
      if (carry === 'clip') { const cb = mesh(boxG(0.03, 0.4, 0.3), smat(0x6b4f2a), 0.33, 0.25, -0.33); cb.rotation.z = 0.5; p.up.add(cb); cb.add(mesh(boxG(0.01, 0.34, 0.26), smat(0xffffff), 0.02, -0.01, 0, false)); }
      let look = 0;
      anims.push((t, dt) => {
        const v = lp.speed * (0.85 + 0.15 * Math.sin(t * 0.3 + i));
        s += v * dt;
        const u = (s / L) % 1, pt = path.getPointAt(u); path.getTangentAt(u, tan);
        const ph = s * 3.1, sw = Math.sin(ph);
        p.g.position.set(pt.x, Math.abs(Math.cos(ph)) * 0.06, pt.z);              // bob: highest when passing the other foot
        p.g.rotation.y = -Math.atan2(tan.z, tan.x);
        // legs: hip swing, knee bends while the leg comes forward and as the foot lands
        p.legL.rotation.z = sw * 0.5; p.legR.rotation.z = -sw * 0.5;
        p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.75 - 0.08; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.75 - 0.08;
        // upper body: small counter-twist and forward lean; now and then a look to the side
        look += ((Math.sin(t * 0.37 + i * 2) > 0.85 ? 0.6 : 0) - look) * Math.min(1, dt * 3);
        p.up.rotation.y = -sw * 0.08 + look * 0.4; p.up.rotation.z = -0.05;
        if (carry === 'box') { p.armL.rotation.z = p.armR.rotation.z = 0.9; p.elL.rotation.z = p.elR.rotation.z = 0.9; p.armL.rotation.x = -0.15; p.armR.rotation.x = 0.15; }
        else if (carry === 'clip') { p.armR.rotation.z = 0.5; p.elR.rotation.z = 1.2; p.armL.rotation.z = -sw * 0.45; p.elL.rotation.z = 0.25 + Math.max(0, sw) * 0.3; }
        else { p.armL.rotation.z = -sw * 0.45; p.armR.rotation.z = sw * 0.45; p.elL.rotation.z = 0.2 + Math.max(0, -sw) * 0.35; p.elR.rotation.z = 0.2 + Math.max(0, sw) * 0.35; }
      });
    }
  });
  // operators: standing at a machine, reaching and stepping side to side
  [[600, 274, 'z', 1], [590, 412, 'z', 1], [520, 478, 'z', 1], [520, 614, 'z', 1], [380, 318, 'z', 1], [570, 342, 'z', 1], [300, 586, 'z', 1],
    [930, 560, 'z', 1], /* (no operator at the Isowa: it is switched off) */ [856, 432, 'x', 1], [1035, 259, 'z', 1], [546, 109, 'z', -1], [236, 361, 'x', 1], [72, 520, 'z', -1], [378, 545, 'z', 1], [240, 555, 'z', 1], [118, 512, 'x', -1], [767, 676, 'x', -1]]
    .forEach(([a, b, axis, face], i) => {
      const p = person(scene, { skin: SKINS[i % SKINS.length], hat: i % 2 ? C.blue : 0xffffff, vest: i % 5 === 2 ? 0xc6e03a : C.amber });
      crew.push(p.g);
      const base = V(a, b);
      p.g.position.copy(base);
      // face the machine
      p.g.rotation.y = axis === 'z' ? (face > 0 ? -Math.PI / 2 : Math.PI / 2) : (face > 0 ? 0 : Math.PI);
      const ph = i * 1.3, sp = 0.055 + (i % 4) * 0.008;
      const sheet = mesh(boxG(0.9, 0.02, 0.7), smat(C.kraft), 0.6, 0.55, 0); sheet.visible = false; p.up.add(sheet); // a sheet picked up to check
      const ease = (x) => x * x * (3 - 2 * x), seg = (u, a, b) => ease(Math.max(0, Math.min(1, (u - a) / (b - a))));
      // a work cycle: feed / adjust at the machine, step along it, bend to pick a sheet, hold it up and check it, step back
      anims.push((t, dt) => {
        const u = (t * sp + ph) % 1;
        let step = 0, lean = 0, kneel = 0, armsL = 0, armsR = 0, elL = 0.3, elR = 0.3, look = 0, walk = 0, hold = 0;
        if (u < 0.4) { const r = Math.sin(t * 2.4 + ph); armsL = 0.9 + 0.5 * Math.max(0, r); armsR = 0.9 + 0.5 * Math.max(0, -r); elL = 0.5 - 0.3 * Math.max(0, r); elR = 0.5 - 0.3 * Math.max(0, -r); lean = 0.18 + 0.06 * Math.abs(r); }
        else if (u < 0.5) { step = seg(u, 0.4, 0.5); walk = 1; }
        else if (u < 0.68) { const k = Math.sin(seg(u, 0.5, 0.68) * Math.PI); lean = 0.95 * k; kneel = 0.75 * k; armsL = armsR = 0.5 + 0.7 * k; hold = u > 0.6 ? 1 : 0; }
        else if (u < 0.86) { hold = 1; armsL = armsR = 1.15; elL = elR = 0.9; look = Math.sin(t * 1.3 + ph) * 0.25; lean = -0.05; }
        else { step = 1 - seg(u, 0.86, 0.96); walk = u < 0.96 ? 1 : 0; armsL = armsR = 0.1; }
        const off = step * 1.6 - 0.8;
        if (axis === 'z') p.g.position.x = base.x + off; else p.g.position.z = base.z + off;
        const wph = t * 7 + ph, ws = walk ? Math.sin(wph) : 0;
        p.legL.rotation.z = ws * 0.4 + kneel * 0.9; p.legR.rotation.z = -ws * 0.4 + kneel * 0.9;
        p.knL.rotation.z = -kneel * 1.6 - (walk ? Math.max(0, Math.cos(wph)) * 0.6 : 0); p.knR.rotation.z = -kneel * 1.6 - (walk ? Math.max(0, -Math.cos(wph)) * 0.6 : 0);
        p.g.position.y = -kneel * 0.32 + (walk ? Math.abs(Math.cos(wph)) * 0.05 : 0);
        p.up.rotation.z = -lean; p.up.rotation.y = look;
        p.armL.rotation.z = armsL; p.armR.rotation.z = armsR; p.elL.rotation.z = elL; p.elR.rotation.z = elR;
        sheet.visible = !!hold; sheet.rotation.z = hold && u > 0.68 ? -0.9 : 0; sheet.position.set(hold && u > 0.68 ? 0.55 : 0.6, hold && u > 0.68 ? 0.85 : 0.2, 0);
      });
    });
  // a worker sweeping the north aisle with a push broom, back and forth
  { const p = person(scene, { skin: SKINS[4], hat: C.blue, vest: C.amber }); crew.push(p.g); p.role = 'Utility · sweeping the aisles';
    const broom = new THREE.Group(); broom.position.set(0.35, 0.55, 0); p.up.add(broom);
    const hd = mesh(boxG(0.04, 1.7, 0.04), smat(0x8a6845), 0.55, -0.6, 0); hd.rotation.z = 0.9; broom.add(hd);
    broom.add(mesh(boxG(0.18, 0.1, 1.1), smat(0x1c1e21), 1.25, -1.48, 0)); broom.add(mesh(boxG(0.1, 0.08, 1.1), smat(0xd6a400), 1.25, -1.56, 0));
    const pile = mesh(boxG(0.4, 0.03, 0.5), smat(0x9a8a70), 0, 0.02, 0); scene.add(pile);
    let x = X(300), dir = 1; const z = Z(164); // (clear of the columns)
    anims.push((t, dt) => {
      const push = Math.max(0, Math.sin(t * 2.2)); x += dir * dt * 0.7 * (0.3 + push); if (x > X(500)) dir = -1; if (x < X(300)) dir = 1;
      p.g.position.set(x, 0, z); p.g.rotation.y = dir > 0 ? 0 : Math.PI;
      const ph = t * 4.4, sw = Math.sin(ph);
      p.legL.rotation.z = sw * 0.3; p.legR.rotation.z = -sw * 0.3; p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.5 - 0.1; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.5 - 0.1;
      p.armL.rotation.z = p.armR.rotation.z = 0.8 + push * 0.25; p.elL.rotation.z = p.elR.rotation.z = 0.6 - push * 0.3; p.up.rotation.z = -0.2 - push * 0.08;
      pile.position.set(x + dir * 1.7, 0.02, z);
    }); }
  // pairs of workers stopped to talk: gesturing, nodding, shifting weight
  for (const [px, py] of [[690, 196], [690, 560]]) { // (out of the WIP block and the forklift aisle)
    [0, 1].forEach((k) => {
      const p = person(scene, { skin: SKINS[(px + k) % SKINS.length], hat: k ? 0xffffff : C.blue, vest: k ? 0xc6e03a : C.amber }); crew.push(p.g); p.role = k ? 'Lead · going over a job' : 'Warehouse crew · going over a job';
      p.g.position.set(X(px) + (k ? 0.65 : -0.65), 0, Z(py)); p.g.rotation.y = k ? Math.PI : 0;
      const ph = px * 0.1 + k * 2;
      anims.push((t) => {
        const talking = Math.sin(t * 0.5 + ph) > 0;                          // they take turns
        p.armR.rotation.z = talking ? 0.6 + Math.sin(t * 3 + ph) * 0.35 : 0.1; p.elR.rotation.z = talking ? 0.9 + Math.sin(t * 2.3 + ph) * 0.4 : 0.2;
        p.armL.rotation.z = talking ? 0.3 + Math.sin(t * 2.6 + ph) * 0.2 : 0.05; p.elL.rotation.z = talking ? 0.6 : 0.15;
        p.up.rotation.z = Math.sin(t * (talking ? 1.4 : 2.2) + ph) * 0.05 - 0.03; p.up.rotation.y = Math.sin(t * 0.4 + ph) * 0.15;
        p.legL.rotation.z = Math.sin(t * 0.3 + ph) * 0.06; p.legR.rotation.z = -Math.sin(t * 0.3 + ph) * 0.06;
      });
    });
  }
  // QC inspector at the EMBA check table (turns a sample over, measures it, writes on the sheet); plate mounter at the mounting table
  for (const [px, py, rot, kind] of [[446, 356, Math.PI / 2, 'qc']]) {
    const p = person(scene, { skin: SKINS[(px >> 3) % SKINS.length], hat: kind === 'qc' ? 0xffffff : C.blue, vest: kind === 'qc' ? 0xc6e03a : C.amber }); if (kind === 'qc') p.role = 'QC inspector · EMBA check table'; crew.push(p.g);
    p.g.position.set(X(px), 0, Z(py)); p.g.rotation.y = rot;
    const ph = px * 0.05;
    anims.push((t) => { if (EMERG.mode) return; const u = (t * 0.12 + ph) % 1;
      p.up.rotation.z = -0.25 - (u < 0.5 ? 0.1 : 0);
      if (u < 0.5) { p.armL.rotation.z = p.armR.rotation.z = 0.95 + Math.sin(t * 1.5) * 0.15; p.elL.rotation.z = p.elR.rotation.z = 0.7 + Math.sin(t * 2 + 1) * 0.2; p.up.rotation.y = Math.sin(t * 0.8) * 0.2; }
      else { p.armR.rotation.z = 0.8; p.elR.rotation.z = 1.0 + Math.sin(t * 9) * 0.06; p.armL.rotation.z = 0.6; p.elL.rotation.z = 0.9; p.up.rotation.y = 0.25; } }); }
  // break room: a few people eating at the tables (fork to mouth, chatting, looking around)
  [[726, 105, 1], [726, 123, -1], [722, 141, 1], [732, 141, -1]].forEach(([a, b, side], i) => {
    const p = person(scene, { skin: SKINS[(i + 2) % SKINS.length], hat: C.blue, vest: i % 2 ? 0xc6e03a : C.amber, bald: i === 2 }); p.role = 'On break';
    crew.push(p.g);
    p.g.position.set(X(a) + (i % 2 ? 0.6 : -0.6), -0.27, Z(b) + side * 0.95); p.g.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    p.legL.rotation.z = p.legR.rotation.z = 1.5; p.knL.rotation.z = p.knR.rotation.z = -1.5;
    const ph = i * 2.3;
    anims.push((t) => {
      const u = (t * 0.25 + ph) % 1, bite = u < 0.35 ? Math.sin(u / 0.35 * Math.PI) : 0;
      p.armR.rotation.z = 0.6 + bite * 0.6; p.elR.rotation.z = 0.8 + bite * 1.5; p.armL.rotation.z = 0.7; p.elL.rotation.z = 0.8;
      p.up.rotation.z = -0.15 + bite * 0.1; p.up.rotation.y = u > 0.5 ? Math.sin(t * 0.8 + ph) * 0.4 : 0;
    });
  });
  // people coming and going between the parking lot and the front entrance (up the steps, through the door)
  { const yardY = -0.27, wall = Z(78);
    // up the drive aisle, then in through the striped access aisle between the accessible spaces (not across the parked cars)
    const hatch = X(772) + 6.5 * 2.9, aisleZ = YARD.wall - 8;
    const route = [[X(800), aisleZ, yardY], [hatch, aisleZ, yardY], [hatch, wall - 1.0, yardY], [X(945), wall - 1.0, yardY], [X(945), wall + 0.3, 0.02], [X(950), Z(118), 0], [X(950), Z(125), 0]];
    const pts = route.map(([x, z, y]) => new THREE.Vector3(x, y, z)), path = new THREE.CurvePath();
    for (let i = 0; i < pts.length - 1; i++) path.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
    const L = path.getLength();
    [0, 0.5].forEach((off, i) => {
      const p = person(scene, { skin: SKINS[(i + 3) % SKINS.length], hat: 0xffffff, vest: [0x2f5597, 0x9b4d5f][i], bald: true, office: true });
      crew.push(p.g);
      const tan = new THREE.Vector3();
      anims.push((t) => {
        const cyc = (t * 0.022 + off) % 1, goingIn = cyc < 0.5, u0 = goingIn ? cyc * 2 : 2 - cyc * 2; // walk in, then back out to the car
        const u = Math.min(0.999, Math.max(0, u0 * 1.15 - 0.075));
        const pt = path.getPointAt(u); path.getTangentAt(u, tan); if (!goingIn) tan.multiplyScalar(-1);
        p.g.visible = u < 0.995 && u > 0.005;
        const ph = t * 6.2 + i, sw = Math.sin(ph);
        p.g.position.set(pt.x, pt.y + Math.abs(Math.cos(ph)) * 0.05, pt.z); p.g.rotation.y = -Math.atan2(tan.z, tan.x);
        p.legL.rotation.z = sw * 0.5; p.legR.rotation.z = -sw * 0.5; p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.75 - 0.08; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.75 - 0.08;
        p.armL.rotation.z = -sw * 0.4; p.armR.rotation.z = sw * 0.4; p.elL.rotation.z = p.elR.rotation.z = 0.3;
      });
    }); }
  // a supervisor walking the floor between the machine lines with a tablet, stopping to look now and then
  { // (the old loop crossed the McKinley line and an outfeed table: now the aisle between the EMBA and the McKinley)
    const path = roundedPath([[300, 378], [452, 378], [452, 392], [300, 392]], 1.0, true), L = path.getLength();
    const p = person(scene, { skin: SKINS[1], hat: 0xffffff, vest: 0xc6e03a }); p.role = 'Floor supervisor';
    crew.push(p.g);
    const tab = mesh(boxG(0.04, 0.32, 0.45), smat(0x1c1e21), 0.4, 0.55, -0.1); tab.rotation.z = 0.9; p.up.add(tab);
    tab.add(mesh(boxG(0.01, 0.28, 0.4), smat(0xffffff, { map: officeTex(2), emissive: 0xffffff, emissiveMap: officeTex(2), emissiveIntensity: 0.6 }), 0.025, 0, 0, false));
    let sPos = 0, stop = 0; const tan = new THREE.Vector3();
    anims.push((t, dt) => {
      if (stop > 0) { stop -= dt; p.legL.rotation.z = p.legR.rotation.z = 0; p.knL.rotation.z = p.knR.rotation.z = -0.05; p.up.rotation.y = Math.sin(t * 0.7) * 0.5; return; }
      sPos += dt * 1.1; if (Math.random() < dt * 0.05) stop = 3 + Math.random() * 3;
      const u = (sPos / L) % 1, pt = path.getPointAt(u); path.getTangentAt(u, tan);
      const ph = sPos * 3.1, sw = Math.sin(ph);
      p.g.position.set(pt.x, Math.abs(Math.cos(ph)) * 0.05, pt.z); p.g.rotation.y = -Math.atan2(tan.z, tan.x);
      p.legL.rotation.z = sw * 0.5; p.legR.rotation.z = -sw * 0.5; p.knL.rotation.z = -Math.max(0, Math.cos(ph)) * 0.75 - 0.08; p.knR.rotation.z = -Math.max(0, -Math.cos(ph)) * 0.75 - 0.08;
      p.armR.rotation.z = 0.5; p.elR.rotation.z = 1.2; p.armL.rotation.z = -sw * 0.4; p.elL.rotation.z = 0.3; p.up.rotation.y = 0;
    });
  }
  return crew;
}

// =====================================================================
// Forklifts: drive their routes, stop to lift and set down loads
// =====================================================================
// real pallet: three stringers, seven top deck boards, three bottom boards (1.5 × 1.4, 0.2 high)
const AUDIT = { pallets: [] }; // (?debug: where every pallet went, to check nothing sits inside a machine)
function pallet(parent, x, y, z, tone = 0) {
  AUDIT.pallets.push([parent, x, y, z]);
  const wd = smat([C.wood, 0xa77a48, 0x9a7a55][tone % 3], { roughness: 0.95 });
  for (const zz of [-0.62, 0, 0.62]) parent.add(mesh(boxG(1.5, 0.11, 0.1), wd, x, y + 0.035 + 0.055, z + zz));
  for (let i = 0; i < 7; i++) parent.add(mesh(boxG(0.16, 0.035, 1.4), wd, x - 0.67 + i * 0.223, y + 0.165 + 0.0175, z));
  for (const xx of [-0.67, 0, 0.67]) parent.add(mesh(boxG(0.18, 0.035, 1.4), wd, x + xx, y + 0.0175, z));
}
// stacked corrugated sheets: the sheet edges show as fine lines on the sides
const stackTex = () => canvasTex('stack', 256, (x, S, r) => {
  grain(x, S, r, [226, 212, 190], 8, false);
  for (let i = 0; i < S; i += 4) { x.fillStyle = `rgba(110,80,45,${0.18 + r() * 0.15})`; x.fillRect(0, i, S, 1); }
  for (let i = 0; i < 30; i++) { x.fillStyle = 'rgba(90,60,30,0.12)'; x.fillRect(0, r() * S, S, 2); }
});
const stackMats = () => { const side = smat(C.kraft, { map: stackTex(), roughness: 0.95 }), top = smat(C.kraft, { map: boardTex(), roughness: 0.9 }); return [side, top]; };
// box for a sheet stack with just two draw groups: the four sides (sheet edges) and top + bottom (board face)
function stackBox(w, h, d) {
  const k = `sbox${w}|${h}|${d}`; if (gcache.has(k)) return gcache.get(k);
  const g = new THREE.BoxGeometry(w, h, d), ix = g.index.array, sides = [], tops = [];
  for (const gr of g.groups) { const dst = gr.materialIndex === 2 || gr.materialIndex === 3 ? tops : sides; for (let i = gr.start; i < gr.start + gr.count; i++) dst.push(ix[i]); }
  g.setIndex([...sides, ...tops]); g.clearGroups(); g.addGroup(0, sides.length, 0); g.addGroup(sides.length, tops.length, 1);
  gcache.set(k, g); return g;
}
function forklift(scene) {
  const g = new THREE.Group(); g.userData.mover = true; scene.add(g);
  const amber = paint(C.amber), dark = smat(0x2a2d31, { roughness: 0.6 }), steel = smat(0x8e959e, { roughness: 0.4, metalness: 0.7, userData: { keep: true } });
  const black = smat(0x15171a, { roughness: 0.85 }), rubber = smat(0x1b1d20, { roughness: 0.95 }), rim = smat(0xd6d9dd, { roughness: 0.35, metalness: 0.6 });
  // body (side profile) with a heavy rounded counterweight at the back
  // chassis with soft edges, front fenders over the drive tires, engine hood behind the seat, rounded cast counterweight
  g.add(mesh(loft('flch', -1.15, 0.98, 20, (x) => { const f = endF(x, -1.15, 0.98, 0.08, 0.3, 2.5); return { yb: 0.3, yt: 0.3 + (pw([[-1.15, 0.98], [0.55, 0.95], [0.98, 0.72]], x) - 0.3) * (0.7 + 0.3 * f), wb: 0.62, wt: 0.6 * (0.85 + 0.15 * f), p: 7 }; }, 24), amber, 0, 0, 0));
  for (const z of [-1, 1]) { const fd = new THREE.CylinderGeometry(0.46, 0.46, 0.34, 22, 1, true, Math.PI / 2, Math.PI); fd.rotateX(Math.PI / 2); g.add(mesh(fd, amber, 0.65, 0.4, z * 0.64)); g.add(mesh(new THREE.TorusGeometry(0.46, 0.025, 6, 22, Math.PI).rotateY(0), black, 0.65, 0.4, z * 0.81, false)); }
  g.add(mesh(loft('flhood', -1.05, -0.2, 14, (x) => { const f = endF(x, -1.05, -0.2, 0.1, 0.12, 2.5); return { yb: 0.9, yt: 0.9 + 0.2 * f, wb: 0.6, wt: 0.56 * (0.8 + 0.2 * f), p: 5 }; }, 20), amber, 0, 0, 0));
  for (let i = 0; i < 6; i++) g.add(mesh(boxG(0.03, 0.012, 0.7), black, -0.95 + i * 0.07, 1.11, 0, false)); // engine hood vents
  g.add(mesh(loft('flcw', -1.78, -1.02, 16, (x) => { const f = endF(x, -1.78, -1.02, 0.4, 0.04, 2.2); return { yb: 0.3 + 0.12 * (1 - f), yt: 1.36 - 0.1 * (1 - f), wb: 0.68 * (0.7 + 0.3 * f), wt: 0.62 * (0.7 + 0.3 * f), p: 6 }; }, 26), dark, 0, 0, 0));
  g.add(mesh(rbox(0.3, 0.08, 0.1, 0.03, true), C.yellow ? smat(C.yellow) : amber, -1.79, 1.0, 0, false));                       // tow pin
  g.add(mesh(cylG(0.05, 0.2, 10), steel, -1.8, 1.0, 0, false));
  g.add(mesh(boxG(0.01, 0.18, 0.42), smat(0xf2f2f0), 0.4, 0.7, 0.62, false));                                                    // capacity data plate
  g.add(mesh(boxG(1.0, 0.04, 1.0), black, 0.3, 0.96, 0, false));                         // floor mat
  // seat, steering column and wheel, hood over the engine
  g.add(mesh(rbox(0.55, 0.14, 0.62, 0.06, true), black, -0.45, 1.18, 0));
  const sb = mesh(rbox(0.14, 0.66, 0.62, 0.06, true), black, -0.76, 1.55, 0); sb.rotation.z = -0.12; g.add(sb);
  for (const z of [-0.33, 0.33]) g.add(mesh(rbox(0.42, 0.06, 0.07, 0.02, true), black, -0.48, 1.42, z, false));                     // arm rests
  bar(g, [-0.72, 1.75, 0.26], [-0.35, 1.25, -0.26], 0.05, smat(0xff6a00, { roughness: 0.5 }), 0.01);                            // orange seat belt
  for (let i = 0; i < 3; i++) { bar(g, [0.42, 1.1, 0.2 + i * 0.09], [0.36, 1.45, 0.2 + i * 0.09], 0.025, steel); g.add(mesh(new THREE.SphereGeometry(0.04, 10, 8), smat([0x15171a, 0x15171a, 0xc8302e][i]), 0.36, 1.47, 0.2 + i * 0.09, false)); } // hydraulic levers
  for (const z of [-1, 1]) { bar(g, [0.6, 2.4, z * 0.64], [0.75, 2.45, z * 0.8], 0.025, black); g.add(mesh(rbox(0.04, 0.16, 0.2, 0.03, true), black, 0.77, 2.45, z * 0.85, false)); } // mirrors
  bar(g, [-1.02, 1.6, 0.66], [-1.02, 2.4, 0.66], 0.06, smat(C.yellow)); g.add(mesh(cylG(0.035, 0.04, 10), smat(0xc8302e), -1.02, 2.0, 0.71, false).rotateX(Math.PI / 2)); // rear grab handle + horn
  const col = mesh(cylG(0.05, 0.75, 8), dark, 0.45, 1.3, 0); col.rotation.z = 0.5; g.add(col);
  const sw = mesh(new THREE.TorusGeometry(0.2, 0.03, 8, 20), black, 0.27, 1.65, 0); sw.rotation.y = Math.PI / 2; sw.rotation.x = 0.5; g.add(sw);
  g.add(mesh(boxG(0.3, 0.32, 1.0), amber, 0.7, 0.95, 0));                                  // dash
  // overhead guard: four posts, roof frame, slats; headlights on the front posts
  for (const z of [-0.6, 0.6]) {
    bar(g, [0.62, 0.95, z], [0.5, 2.95, z], 0.1, black, 0.1);
    bar(g, [-0.98, 1.3, z], [-0.98, 2.95, z], 0.1, black, 0.1);
    g.add(mesh(boxG(0.12, 0.12, 0.12), smat(0xfff7e0, { emissive: 0xfff2cc, emissiveIntensity: 0.6 }), 0.62, 2.55, z * 1.08, false));
    g.add(mesh(boxG(1.65, 0.08, 0.08), black, -0.2, 2.95, z));
  }
  for (let i = 0; i < 6; i++) g.add(mesh(boxG(0.05, 0.05, 1.25), black, -0.95 + i * 0.29, 2.97, 0, false));
  // propane tank on its bracket over the counterweight
  const tank = mesh(new THREE.CapsuleGeometry(0.2, 0.6, 8, 18), smat(0xdfe3e8, { roughness: 0.35, metalness: 0.5 }), -1.35, 1.62, 0); tank.rotation.x = Math.PI / 2; g.add(tank);
  for (const z of [-0.22, 0.22]) { const st = mesh(new THREE.TorusGeometry(0.205, 0.02, 6, 20), black, -1.35, 1.62, z, false); g.add(st); }
  bar(g, [-1.35, 1.72, 0.48], [-1.1, 1.4, 0.55], 0.03, black); // fuel hose
  for (const z of [-0.3, 0.3]) g.add(mesh(boxG(0.06, 0.32, 0.05), dark, -1.35, 1.38, z, false));
  g.add(mesh(cylG(0.05, 0.1, 8), smat(0xc9a227, { metalness: 0.7, roughness: 0.3 }), -1.35, 1.66, 0.5, false));
  g.add(mesh(boxG(0.08, 0.1, 0.18), smat(0xb3121b, { emissive: 0x7a0000, emissiveIntensity: 0.6 }), -1.72, 1.1, 0.5, false)); // tail light
  g.add(mesh(boxG(0.08, 0.1, 0.18), smat(0xb3121b, { emissive: 0x7a0000, emissiveIntensity: 0.6 }), -1.72, 1.1, -0.5, false));
  const beaconM = new THREE.MeshStandardMaterial({ color: 0x2a6bff, emissive: 0x1e5bff, emissiveIntensity: 1 }); // blue safety beacon
  g.add(mesh(cylG(0.11, 0.2, 14), beaconM, -0.85, 3.1, 0.45, false));
  // wheels: big drive tires at the front, smaller steer tires at the back
  for (const [x, z, r] of [[0.65, 0.64, 0.38], [0.65, -0.64, 0.38], [-1.2, 0.6, 0.3], [-1.2, -0.6, 0.3]]) {
    const w = D(new THREE.Group()); w.position.set(x, r, z); w.rotation.x = Math.PI / 2; g.add(w); w.userData.wheel = true;
    w.add(mesh(tireG(r, 0.3, r * 0.56), rubber, 0, 0, 0)); w.add(mesh(cylG(r * 0.56, 0.27, 20), rim, 0, 0, 0, false));
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; w.add(mesh(cylG(0.018, 0.31, 6), steel, Math.cos(a) * r * 0.3, 0, Math.sin(a) * r * 0.3, false)); }
    w.add(mesh(cylG(r * 0.18, 0.33, 12), smat(0xc8302e, { roughness: 0.5 }), 0, 0, 0, false));
    bake(w);
  }
  // driver
  const d = person(scene); d.driver = true; D(d.g); g.add(d.g); d.g.position.set(-0.45, 0.25, 0); d.legL.rotation.z = d.legR.rotation.z = 1.5; d.knL.rotation.z = d.knR.rotation.z = -1.45; d.armL.rotation.z = d.armR.rotation.z = 0.9; d.elL.rotation.z = d.elR.rotation.z = 0.6;
  // mast: outer and inner channels, cross ties, lift cylinder, chains, tilt cylinders
  for (const z of [-0.45, 0.45]) {
    g.add(mesh(boxG(0.16, 3.1, 0.05), steel, 1.12, 1.75, z * 1.12));                         // outer channel flange
    g.add(mesh(boxG(0.05, 3.1, 0.14), steel, 1.18, 1.75, z));                               // web
    g.add(mesh(boxG(0.12, 3.0, 0.1), steel, 1.08, 1.8, z * 0.82));                          // inner channel
    g.add(mesh(boxG(0.03, 2.8, 0.05), black, 1.02, 1.8, z * 0.6, false));                   // chain
    const tc = mesh(cylG(0.05, 0.6, 8), dark, 0.95, 0.95, z * 1.15); tc.rotation.z = 1.2; g.add(tc); // tilt cylinder
  }
  for (const y of [0.4, 1.6, 3.25]) g.add(mesh(boxG(0.14, 0.12, 1.1), steel, 1.12, y, 0));
  g.add(mesh(cylG(0.07, 2.4, 10), smat(0xd9dde2, { metalness: 0.8, roughness: 0.2 }), 1.02, 1.55, 0));
  // carriage: plate, load backrest, two forks
  const car = D(new THREE.Group()); car.position.set(1.25, 0.25, 0); g.add(car);
  car.add(mesh(boxG(0.1, 0.45, 1.15), dark, 0, 0.3, 0));
  for (let i = 0; i < 6; i++) car.add(mesh(boxG(0.05, 0.8, 0.05), dark, 0, 0.9, -0.5 + i * 0.2, false));
  car.add(mesh(boxG(0.06, 0.06, 1.15), dark, 0, 1.3, 0, false));
  for (const z of [0.35, -0.35]) { car.add(mesh(boxG(0.07, 0.5, 0.14), steel, 0.04, 0.25, z)); car.add(mesh(boxG(1.5, 0.06, 0.14), steel, 0.78, 0.03, z)); }
  const load = D(new THREE.Group()); load.position.set(0.85, 0.1, 0); car.add(load);
  pallet(load, 0, 0, 0);
  const lb = new THREE.Mesh(stackBox(1.4, 1.1, 1.3), stackMats()); lb.position.set(0, 0.2 + 0.55, 0); lb.castShadow = true; load.add(lb);
  for (const xx of [-0.35, 0.35]) load.add(mesh(boxG(0.04, 1.12, 1.32), smat(0x2b3f73), xx, 0.75, 0, false)); // straps
  bake(load); bake(car);
  const wheels = g.children.filter((c) => c.userData.wheel);
  d.g.traverse((o) => { o.userData.dyn = false; }); // seated driver doesn't move: merge into the forklift
  bake(g);
  // blue safety spot lights projected on the floor ahead of and behind the truck (warns people it is coming)
  { const bt = canvasTex('bluespot', 64, (x, S) => { x.clearRect(0, 0, S, S); const gr = x.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2); gr.addColorStop(0, 'rgba(70,140,255,0.95)'); gr.addColorStop(0.5, 'rgba(50,110,255,0.55)'); gr.addColorStop(1, 'rgba(50,110,255,0)'); x.fillStyle = gr; x.fillRect(0, 0, S, S); });
    const bm = new THREE.MeshBasicMaterial({ map: bt, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    for (const dx of [4.2, -3.6]) { const sp = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), bm); sp.rotation.x = -Math.PI / 2; sp.position.set(dx, 0.03, 0); g.add(sp); } }
  return { g, car, load, beaconM, wheels };
}
// Pallet staging areas (the circled spots on the floor). Each slot holds one full pallet.
// face = the way a forklift points when it picks from the slot.
// door openings (drawing px on the wall line; last value = which way the door swings)
// machines switched off (no motion, status Stopped): the Isowa and the Juer Mini FFG
const OFF = new Set(['130', '149', '111']);
const LIVE = new Map(); // machine id → { st: 'stop' | 'maint', status, note, shift, sup } from the latest Shift Handoff entry
const CABS = []; // file cabinets waiting to be pushed against a wall
const WALLS_EXTRA = []; // partitions (drawing px segments)
const DOORS = [[1078, 530, 1], [845, 133, 1], [922, 127, 1], [909, 205, -1], [909, 238, -1], [1018, 302, -1], [980, 412, -1]];
const OPEN_DOORS = [12, 11, 2];
// truck well: the strip in front of dock doors 12–1 is sunk 1.0 below grade so trailer floors meet the dock; a ramp leads down
const WELL = { x0: X(160), x1: X(645), flat: 15, ramp: 8, depth: 0 }; // the yard in front of the docks is flat (no sunken truck well)
function wellY(x, z) {
  if (x < WELL.x0 || x > WELL.x1) return 0;
  const w = YARD.wall, d = w - z; if (d < 0 || d > WELL.flat + WELL.ramp) return 0;
  return d <= WELL.flat ? -WELL.depth : -WELL.depth * (1 - (d - WELL.flat) / WELL.ramp);
}
const DOCK_WALL_H = 4.6; // the dock wall is tall enough for the 3.4-unit doors and trailers
const DOCKS = new Map();
const SHELL = []; // the four upper wall bands (n, w, s, e): a side facing the camera is cut away like a model // dock door number → { panel, open, target }
// big drive-in door with a ramp (drawing px: center x, half width; ramp length in units)
const RAMP = { x: 680, half: 30, len: 9 }; // trailers parked here are loaded by the forklifts
const FACE = { w: [-1, 0], e: [1, 0], n: [0, -1], s: [0, 1] };
const REACH = 21, BACK = 45; // drawing px from the pallet center to the forklift center, and to its approach point
function spot(cx, cy, face) {
  const [dx, dy] = FACE[face];
  return { p: [cx, cy], face, at: [cx - dx * REACH, cy - dy * REACH], approach: [cx - dx * BACK, cy - dy * BACK] };
}
let palletN = 0;
function palletObj(parent, h = 1.1, sheets = false) { // sheets: a WIP stack of flat corrugated sheets (never finished bundles)
  const g = new THREE.Group(); parent.add(g);
  pallet(g, 0, 0, 0, (parent.children.length) % 3);
  // load: a stack of flat sheets (the side shows each sheet), two straps and corner boards; scales with the load
  const strap = smat(0x2b3f73, { roughness: 0.5 }), cb = smat(0xcfb58a, { roughness: 0.9 });
  const n = palletN++, bundled = sheets === 'fg' || (!sheets && n % 3 !== 0); // 'fg' = finished goods: always bundles
  let load;
  if (!bundled) { load = new THREE.Mesh(stackBox(1.4, h, 1.3), stackMats()); load.castShadow = true; load.receiveShadow = true; }
  else { // finished goods: layers of tied bundles of folded boxes, each layer turned the other way, slightly uneven
    load = new THREE.Group(); const r = rng(n * 977 + 13), mats = stackMats(), tie = smat(0xf2f2ee, { roughness: 0.6 });
    const nl = Math.max(2, Math.round(h / 0.2)), lh = h / nl;
    for (let l = 0; l < nl; l++) {
      const turn = l % 2, cols = turn ? 3 : 2, rows = turn ? 2 : 3, bw = 1.4 / cols, bd = 1.3 / rows;
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const bx = -0.7 + bw * (i + 0.5) + (r() - 0.5) * 0.04, bz = -0.65 + bd * (j + 0.5) + (r() - 0.5) * 0.04, by = -h / 2 + lh * (l + 0.5);
        const bm = new THREE.Mesh(stackBox(bw - 0.02, lh - 0.012, bd - 0.02), mats); bm.position.set(bx, by, bz); bm.rotation.y = (r() - 0.5) * 0.03; bm.castShadow = l === nl - 1; bm.receiveShadow = true; load.add(bm);
        for (const t of [-0.25, 0.25]) load.add(mesh(boxG(turn ? 0.025 : bw - 0.0, lh - 0.006, turn ? bd - 0.0 : 0.025), tie, bx + (turn ? t * bw : 0), by, bz + (turn ? 0 : t * bd), false)); // poly ties
      }
    }
    if (n % 2) load.add(mesh(boxG(1.44, h * 0.7, 1.34), smat(0xe8f0f4, { transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false, userData: { keep: true } }), 0, h * 0.12, 0, false)); // stretch wrap
  }
  load.position.set(0, 0.2 + h / 2, 0); g.add(load);
  for (const xx of [-0.4, 0.4]) { load.add(mesh(boxG(0.05, 1.01, 1.31), strap, xx, 0, 0, false)); load.add(mesh(boxG(0.05, 0.01, 1.31), strap, xx, 0.505, 0, false)); }
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) load.add(mesh(boxG(0.1, 1.0, 0.1), cb, sx * 0.68, 0, sz * 0.63, false)); // corner boards
  const tag = new THREE.Mesh(boxG(0.3, 0.2, 0.01), smat(0xffffff)); tag.position.set(0.2, 0.1, 0.656); load.add(tag);  // load tag
  load.userData.dyn = true; bake(load); bake(g);
  g.userData.load = load;
  return g;
}
function buildForklifts(scene, anims) {
  // ---- staging areas ----
  const decor = new THREE.Group(); scene.add(decor);
  const empties = (px, py, n = 6) => { for (let i = 0; i < n; i++) pallet(decor, X(px) + ((i * 7) % 3 - 1) * 0.03, i * 0.205, Z(py), i); };
  const full = (px, py, two = false, sheets = false) => { const a = palletObj(decor, 1.1, sheets); a.position.set(X(px), 0, Z(py)); if (two) { const b = palletObj(decor, 1.1, sheets); b.position.set(X(px), 1.32, Z(py)); } };
  const AREAS = {
    A: [290, 350, 380, 410, 440].map((y) => spot(128, y, 'w')),     // west wall
    B: [735, 760, 785, 810, 835].map((x) => spot(x, 205, 'n')),     // by maintenance
    C: [353, 378, 403, 428].map((y) => spot(830, y, 'e')),  // clear of the column at (791, 330)           // east aisle, by the slitter
  };
  [290, 350, 380, 410, 440].forEach((y, i) => full(100, y, i % 2 === 0, 'fg'));
  // finished orders by the west wall (were empty-pallet stacks), and a second block in the north-west corner below the tanks
  for (const px of [58, 75]) for (let py = 290; py <= 450; py += 17) full(px, py, (py / 17 | 0) % 3 !== 0, 'fg');
  for (let px = 70; px <= 121; px += 17) for (let py = 115; py <= 236; py += 17) if (py < 180) full(px, py, ((px + py) / 17 | 0) % 3 !== 1, 'fg');
  [735, 760, 810, 835].forEach((x, i) => full(x, 184, i % 2 === 1, true));
  // WIP: flat sheets from the corrugator waiting for their machine, stacked on pallets in the open floor east of the presses
  // (two blocks with a walkway between, clear of the forklift aisles at x 708 and 760)
  for (const [x0, x1, y0, y1] of [[726, 743, 274, 308], [778, 812, 274, 308], [726, 743, 545, 562]] /* clear of the aisles at x 708 and 760, the pick-up spots at y 205 and the run to the Jumbo at y 520 */)
    for (let px = x0; px <= x1; px += 17) for (let py = y0; py <= y1; py += 17) full(px, py, ((px + py) / 17 | 0) % 3 !== 0, true);
  // finished orders waiting to ship: stretch-wrapped bundles, rows by the west wall (clear of the forklift lanes at x 172 and 193)
  for (let px = 205; px <= 239; px += 17) for (let py = 250; py <= 470; py += 17) { if (py >= 350 && py < 370) continue; /* cross aisle (a real gap: 352 used to slip in) */ full(px, py, ((px * 3 + py) / 17 | 0) % 3 !== 1, 'fg'); }
  empties(852, 230, 5); empties(805, 448, 6); empties(830, 448, 4);
  bake(decor);
  for (const slots of Object.values(AREAS)) for (const sl of slots) {
    sl.obj = palletObj(scene, 1.1, slots !== AREAS.A ? true : 'fg'); sl.obj.position.set(X(sl.p[0]), 0, Z(sl.p[1])); // B and C hold WIP sheets; A (west wall) finished goods
    sl.full = true; sl.reserved = false; sl.restockAt = 0;
  }
  // ---- where the pallets go ----
  const trailer = (k) => spot(186 + ((12 - k) * (620 - 186)) / 11, 50, 'n');
  const DEST = {
    T12: { ...trailer(12), truck: true }, T11: { ...trailer(11), truck: true }, T2: { ...trailer(2), truck: true },
    EMBA: spot(645, 292, 'w'), McKinley: spot(645, 433, 'w'), Jumbo: spot(681, 520, 'w'),
    Shanghai: spot(717, 648, 'w'), LargeMatsu: spot(1012, 578, 's'),
  };
  // dropped pallets at a machine get used up, then disappear
  const dropped = [];
  anims.push((t, dt) => {
    for (let i = dropped.length - 1; i >= 0; i--) {
      const d = dropped[i]; d.life -= dt;
      const k = Math.max(0.05, d.life / d.total);
      d.obj.userData.load.scale.y = k; d.obj.userData.load.position.y = 0.2 + (1.1 * k) / 2;
      if (d.life <= 0) { d.obj.parent.remove(d.obj); dropped.splice(i, 1); }
    }
    for (const slots of Object.values(AREAS)) for (const sl of slots) if (!sl.full && !sl.reserved && t > sl.restockAt) { sl.full = true; sl.obj.visible = true; }
  });

  // ---- three forklifts, each with its own trunk aisle ----
  const crews = [
    { area: 'A', dests: ['T12', 'T11'], start: [172, 330],
      lane: (p) => (p[1] < 150 ? [[p[0], 145], [172, 145]] : []) },
    { area: 'B', dests: ['EMBA', 'T2', 'McKinley'], start: [708, 330],
      lane: (p) => (p[1] < 150 ? [[p[0], 160], [708, 160]] : [[708, p[1]]]) },
    { area: 'C', dests: ['Jumbo', 'Shanghai', 'LargeMatsu'], start: [760, 470],
      lane: (p) => [[760, p[1]]] },
  ];
  const yawOf = (dx, dz) => -Math.atan2(dz, dx);
  const fleet = [];
  crews.forEach((crew, ci) => {
    const f = forklift(scene);
    const stays = ci === 0; if (stays) for (const p of PEOPLE) if (p.g.parent === f.g) p.stays = true; // the finished-goods loader works through the break between shifts
    f.load.visible = false;
    const pos = V(...crew.start);
    let yaw = -Math.PI / 2, fh = 0.5, steps = [], di = 0;
    f.g.position.copy(pos);
    const route = (a, b) => {
      const pts = [a, ...crew.lane(a), ...crew.lane(b).slice().reverse(), b];
      return pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1);
    };
    const move = (pts, v, rev = false) => {
      const curve = pts.length > 2 ? roundedPath(pts, 1.4) : new THREE.LineCurve3(V(...pts[0]), V(...pts[1]));
      return { kind: 'move', curve, len: curve.getLength(), v, rev, s: 0, turned: false };
    };
    const plan = () => {
      const slot = AREAS[crew.area].find((sl) => sl.full && !sl.reserved);
      if (!slot) { steps.push({ kind: 'wait', left: 2 }); return; }
      slot.reserved = true;
      const dest = DEST[crew.dests[di++ % crew.dests.length]];
      const here = [Math.round(pos.x / SC + OX), Math.round(pos.z / SC + OY)];
      steps.push(
        move(route(here, slot.approach), 3.4),
        move([slot.approach, slot.at], 1.3),
        { kind: 'act', what: 'pick', slot, time: 0, dur: 1.8 },
        move([slot.at, slot.approach], 1.3, true),
        move(route(slot.approach, dest.approach), 3.4),
        move([dest.approach, dest.at], 1.3),
        { kind: 'act', what: 'drop', dest, time: 0, dur: 1.8 },
        move([dest.at, dest.approach], 1.3, true),
      );
    };
    const tan = new THREE.Vector3(), wp = new THREE.Vector3();
    fleet.push({ f, steps, pos, get carrying() { return f.load.visible; } });
    anims.push((t, dt) => { if (EMERG.mode || (SHIFT.off && !(stays && SHIFT.gap))) return; // stopped for a drill / between shifts (except the finished-goods loader)
      if (!steps.length) plan();
      const st = steps[0];
      let moving = false;
      if (st.kind === 'wait') { st.left -= dt; if (st.left <= 0) steps.shift(); }
      else if (st.kind === 'move') {
        if (!st.turned) { // turn on the spot to face the way it will drive (backwards when reversing)
          st.curve.getTangentAt(0, tan);
          let want = yawOf(tan.x, tan.z) + (st.rev ? Math.PI : 0);
          let d = ((want - yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
          const stepA = 2.4 * dt;
          if (Math.abs(d) <= stepA) { yaw = want; st.turned = true; } else yaw += Math.sign(d) * stepA;
          moving = true;
        } else {
          st.s += st.v * dt;
          const u = Math.min(1, st.s / st.len);
          pos.copy(st.curve.getPointAt(u)); st.curve.getTangentAt(u, tan);
          yaw = yawOf(tan.x, tan.z) + (st.rev ? Math.PI : 0);
          f.wheels.forEach((w) => (w.rotation.y += (st.rev ? -1 : 1) * dt * st.v * 2.5));
          moving = true;
          if (u >= 1) steps.shift();
        }
      } else if (st.kind === 'act') {
        st.time += dt;
        const k = st.time / st.dur;
        fh = k < 0.5 ? 0.5 * (1 - k / 0.5) : 0.5 * Math.min(1, (k - 0.5) / 0.5); // forks down, then back up
        if (!st.done && k >= 0.5) {
          st.done = true;
          if (st.what === 'pick') { st.slot.full = false; st.slot.reserved = false; st.slot.obj.visible = false; st.slot.restockAt = t + 28; f.load.visible = true; }
          else {
            f.load.visible = false;
            if (!st.dest.truck) { // set it on the machine's infeed; it gets used up
              f.load.getWorldPosition(wp);
              const o = palletObj(scene, 1.1, true); o.position.set(wp.x, 0.05, wp.z); o.rotation.y = yaw; // WIP sheets at the machine infeed
              dropped.push({ obj: o, life: 16, total: 16 });
            }
          }
        }
        if (st.time >= st.dur) { fh = 0.5; steps.shift(); }
      }
      if (steps.length && steps[0].kind === 'act' && !steps[0].log) { steps[0].log = true; f.log = (f.log || []).slice(-30).concat(`${t.toFixed(0)}s ${steps[0].what} ${steps[0].what === 'pick' ? crew.area : Object.keys(DEST).find((k) => DEST[k] === steps[0].dest)}`); }
      f.g.position.set(pos.x, Math.max(0, Math.min(1, (YARD.wall - pos.z) / 1.4)) * (1 - WELL.depth), pos.z); // up the dock plate into a trailer
      f.g.rotation.y = yaw;
      f.car.position.y = 0.2 + fh;
      f.beaconM.emissiveIntensity = moving ? 0.3 + 1.2 * Math.max(0, Math.sin(t * 8 + ci)) : 0.25;
    });
  });
  // ---- three more forklifts shuttling loads up and down their own aisle (west side, south-west cross aisle, east by the slitters) ----
  // each picks up at one end, drives the aisle loaded, sets the load down at the other end and drives back empty (lanes checked clear)
  [[[188, 135], [188, 425]], [[145, 521], [420, 521]], [[963, 375], [963, 555]]].forEach(([A, B], si) => {
    const f = forklift(scene), a = V(...A), b = V(...B), len = a.distanceTo(b), dir = b.clone().sub(a).normalize();
    let s0 = (si * 0.37 % 1) * len, fwd = si % 2 === 0, state = 'drive', timer = 0, fh = 0.5, yaw = Math.atan2(-dir.z, dir.x) + (fwd ? 0 : Math.PI);
    f.load.visible = fwd;
    fleet.push({ f, steps: [], pos: f.g.position, get carrying() { return f.load.visible; } });
    anims.push((t, dt) => { if (EMERG.mode || SHIFT.off) return;
      let moving = false;
      const want = Math.atan2(-dir.z, dir.x) + (fwd ? 0 : Math.PI);
      let d = ((want - yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      if (state === 'drive') {
        if (Math.abs(d) > 0.02) { yaw += Math.sign(d) * Math.min(Math.abs(d), 2.2 * dt); moving = true; } // turn to face the way
        else { yaw = want; s0 += (fwd ? 1 : -1) * 3.0 * dt; moving = true; f.wheels.forEach((w) => (w.rotation.y += dt * 7.5));
          if (s0 >= len || s0 <= 0) { s0 = Math.max(0, Math.min(len, s0)); state = 'act'; timer = 0; } }
      } else { // forks down, set down / pick up, forks up, then head back
        timer += dt; const k = timer / 2.0;
        fh = k < 0.5 ? 0.5 * (1 - k / 0.5) : 0.5 * Math.min(1, (k - 0.5) / 0.5);
        if (k >= 0.5 && !f.load.userData.toggled) { f.load.visible = !f.load.visible; f.load.userData.toggled = true; }
        if (k >= 1) { fh = 0.5; f.load.userData.toggled = false; fwd = !fwd; state = 'drive'; }
      }
      f.g.position.set(a.x + dir.x * s0, 0, a.z + dir.z * s0);
      f.g.rotation.y = yaw; f.car.position.y = 0.2 + fh;
      f.beaconM.emissiveIntensity = moving ? 0.3 + 1.2 * Math.max(0, Math.sin(t * 8 + si + 3)) : 0.25;
    });
  });
  return fleet;
}

// =====================================================================
// Semi-trucks: back into a dock door, wait while loading, pull out and leave
// =====================================================================
// Truck yard north of the dock wall. Door k (1–12) sits at drawing x = 186 + (12 − k) × 39.45.
const YARD = { wall: Z(78), near: Z(78) - 24, far: Z(78) - 24 }; // one lane in and out (vehicles take turns)
const ROAD_X = X(1205); // north–south road past the east end of the yard
const LOT_TREES = []; // trees in the parking lot planters: [x, z], filled in by buildTrucks, planted by buildLandscape
const ISLAND = []; // grass island by the lot entrance: [x0, x1, z0, z1], filled in by buildTrucks
const doorX = (k) => X(186 + ((12 - k) * (620 - 186)) / 11);
const TRAILER = 14, CAB = 3.4;

function truck(scene, cabColor, withCab = true, open = !withCab, flat = false) { // flat: a flatbed trailer (deck, no box)
  const g = new THREE.Group(); scene.add(g);
  // origin = middle of the trailer; the cab points along +x
  const white = smat(0xf3f4f2, { roughness: 0.45, metalness: 0.2, userData: { keep: true } }), dark = smat(0x2b2e33, { roughness: 0.7 }), steel = smat(0x9aa1aa, { roughness: 0.45, metalness: 0.6 });
  const cab = paint(cabColor), chrome = smat(0xe6e9ee, { roughness: 0.12, metalness: 0.95, userData: { keep: true } }), glass = smat(0x1c2530, { roughness: 0.06, metalness: 0.4, userData: { keep: true } });
  const tire = smat(0x1b1d20, { roughness: 0.92 }), alu = smat(0xcfd4da, { roughness: 0.2, metalness: 0.9, userData: { keep: true } });
  const amberL = new THREE.MeshStandardMaterial({ color: C.amber, emissive: 0xff8a00, emissiveIntensity: 1 });
  const redL = smat(0xb3121b, { emissive: 0x7a0000, emissiveIntensity: 0.5 });
  const L = TRAILER, H = 3.6, Wt = 2.7, y0 = 1.27;
  // 22.5" truck wheel: lathe tire with shoulders, polished aluminium disc with hand holes, hub, 10 lug nuts
  const truckWheel = (side, isDual) => {
    const w = new THREE.Group(), r = 0.5, tw = 0.3;
    for (const dz of isDual ? [-0.17, 0.17] : [0]) { w.add(mesh(tireG(r, tw, 0.3), tire, 0, dz, 0)); w.add(mesh(cylG(0.3, tw * 0.9, 24), steel, 0, dz, 0, false)); }
    const oy = side * (isDual ? 0.33 : 0.16);
    w.add(mesh(cylG(0.29, 0.03, 28), alu, 0, oy, 0, false));
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; w.add(mesh(cylG(0.045, 0.035, 10), dark, Math.sin(a) * 0.21, oy, Math.cos(a) * 0.21, false)); } // hand holes
    w.add(mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.14, 16), alu, 0, oy + side * 0.07, 0, false).rotateX(side < 0 ? Math.PI : 0)); // hub cap
    for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2; w.add(mesh(cylG(0.016, 0.06, 6), steel, Math.sin(a) * 0.15, oy + side * 0.02, Math.cos(a) * 0.15, false)); }
    return w;
  }; // trailer floor at dock height (level with the plant floor)
  // dry-van trailer: smooth white panels, posts every ~1.1 units, top / bottom rails, rear doors
  let load = null;
  if (flat) { // flatbed: hardwood deck on a steel frame, side rails with stake pockets, a load of sheet pallets strapped down
    g.add(mesh(boxG(L, 0.1, Wt), smat(0x8a6a48, { roughness: 0.85 }), 0, y0 + 0.02, 0));
    for (let i = 0; i < 14; i++) g.add(mesh(boxG(0.012, 0.005, Wt - 0.1), smat(0x5d4630), -L / 2 + (i + 0.5) * (L / 14), y0 + 0.075, 0, false)); // deck board seams
    for (const z of [-1, 1]) { g.add(mesh(boxG(L, 0.22, 0.08), steel, 0, y0 - 0.05, z * (Wt / 2 - 0.02))); for (let i = 0; i < 10; i++) g.add(mesh(boxG(0.1, 0.12, 0.1), dark, -L / 2 + 0.6 + i * (L - 1.2) / 9, y0 - 0.06, z * (Wt / 2 + 0.03), false)); }
    load = new THREE.Group(); g.add(load);
    const strapM = smat(0xf2c200, { roughness: 0.6 });
    for (let k = 0; k < Math.floor((L - 0.6) / 1.65); k++) { const px = L / 2 - 1.0 - k * 1.65;
      for (const pz of [-0.68, 0.68]) { const o = palletObj(load, 1.1, true); o.position.set(px, y0 + 0.07, pz); }
      load.add(mesh(boxG(0.06, 0.02, Wt + 0.1), strapM, px, y0 + 1.4, 0, false));                                   // ratchet strap over the top
      for (const z of [-1, 1]) load.add(mesh(boxG(0.06, 1.35, 0.02), strapM, px, y0 + 0.7, z * (Wt / 2 + 0.03), false)); }
    bake(load); load.userData.dyn = true;
  } else if (!open) g.add(mesh(boxG(L, H, Wt), white, 0, y0 + H / 2, 0));
  else { // a dropped trailer being loaded: open box (roof, floor, walls, nose), plywood lining, doors swung back, pallets inside
    g.add(mesh(boxG(L, 0.08, Wt), white, 0, y0 + H - 0.04, 0)); g.add(mesh(boxG(L, 0.1, Wt), smat(0x6b5038, { roughness: 0.9 }), 0, y0 + 0.05, 0));
    for (const z of [-1, 1]) { g.add(mesh(boxG(L, H, 0.06), white, 0, y0 + H / 2, z * (Wt / 2 - 0.03))); g.add(mesh(boxG(L - 0.2, 1.2, 0.02), smat(0xb08a62, { roughness: 0.9 }), 0, y0 + 0.7, z * (Wt / 2 - 0.08), false)); }
    g.add(mesh(boxG(0.08, H, Wt), white, L / 2 - 0.04, y0 + H / 2, 0));
    for (const z of [-1, 1]) { const dr = mesh(boxG(0.05, H - 0.15, Wt / 2), white, -L / 2 + Wt / 4 * 0 - 0.02, y0 + H / 2, z * (Wt / 2 + Wt / 4 + 0.05)); dr.rotation.y = 0; dr.position.x = -L / 2 + Wt / 4; dr.rotation.y = Math.PI / 2; g.add(dr); }
    const ld = smat(C.kraft, { map: stackTex(), roughness: 0.9 }), wrapM = smat(0xdfe9f0, { transparent: true, opacity: 0.18, roughness: 0.05, depthWrite: false });
    for (let k = 0; k < 8; k++) { const px = L / 2 - 0.9 - Math.floor(k / 2) * 1.55, pz = (k % 2 ? 0.66 : -0.66); pallet(g, px, y0 + 0.1, pz, k); g.add(mesh(boxG(1.38, 1.15, 1.25), ld, px, y0 + 0.3 + 0.575, pz)); g.add(mesh(boxG(1.42, 1.2, 1.3), wrapM, px, y0 + 0.3 + 0.6, pz, false)); }
  }
  const nP = Math.round(L / 1.1);
  if (!flat) for (let i = 0; i <= nP; i++) for (const z of [-1, 1]) g.add(mesh(boxG(0.07, H, 0.03), steel, -L / 2 + (i * L) / nP, y0 + H / 2, z * (Wt / 2 + 0.015), false));
  if (!flat) for (const y of [y0 + 0.06, y0 + H - 0.06]) for (const z of [-1, 1]) g.add(mesh(boxG(L, 0.12, 0.05), steel, 0, y, z * (Wt / 2 + 0.02), false));
  const vk = (cabColor >>> 2) % 4;                                                                     // a little fleet variety
  const stripe = [C.blue, 0xc8302e, 0x2a2d31, 0x1f8f4e][vk];
  if (vk === 0 && !flat) { const nt = canvasTex('fleet', 512, (x, S) => { x.clearRect(0, 0, S, S); x.fillStyle = '#1d2a4f'; x.font = 'bold 70px Arial'; x.textAlign = 'center'; x.fillText('GOLDENWEST', S / 2, 90); x.font = '600 34px Arial'; x.fillText('PACKAGING GROUP', S / 2, 135); });
    nt.repeat.set(1, 0.35); nt.offset.set(0, 0.62);
    for (const sd of [-1, 1]) { const np = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.55, L * 0.55 * 0.35), new THREE.MeshStandardMaterial({ map: nt, transparent: true })); np.position.set(0.4, y0 + H * 0.55, sd * (Wt / 2 + 0.035)); if (sd < 0) np.rotation.y = Math.PI; g.add(np); } }
  if (vk === 2 && !flat) { g.add(mesh(boxG(0.7, 1.6, 2.0), smat(0xe9ebee, { roughness: 0.4, metalness: 0.3 }), L / 2 + 0.38, y0 + H - 1.0, 0)); for (let k = 0; k < 6; k++) g.add(mesh(boxG(0.02, 0.06, 1.7), smat(0x2a2d31), L / 2 + 0.74, y0 + H - 1.6 + k * 0.2, 0, false)); } // reefer unit
  if (!flat) g.add(mesh(boxG(L * 0.6, vk === 0 ? 0.1 : 0.32, 0.02), smat(stripe), 0.4, y0 + H * (vk === 0 ? 0.3 : 0.62), Wt / 2 + 0.04, false));  // fleet stripe
  if (!flat) g.add(mesh(boxG(L * 0.6, vk === 0 ? 0.1 : 0.32, 0.02), smat(stripe), 0.4, y0 + H * (vk === 0 ? 0.3 : 0.62), -Wt / 2 - 0.04, false));
  // rear doors: two leaves, hinges and lock rods, tail lights, bumper
  const rx = -L / 2 - 0.02;
  if (!open && !flat) { g.add(mesh(boxG(0.04, H - 0.2, 0.02), dark, rx, y0 + H / 2, 0, false));
  for (const z of [-0.95, -0.35, 0.35, 0.95]) g.add(mesh(boxG(0.05, H - 0.4, 0.05), chrome, rx - 0.02, y0 + H / 2, z, false)); } // lock rods
  if (!flat) for (const y of [y0 + 0.5, y0 + H / 2, y0 + H - 0.5]) for (const z of [-1, 1]) g.add(mesh(boxG(0.05, 0.12, 0.3), steel, rx - 0.02, y, z * 1.15, false)); // hinges
  for (const z of [-1, 1]) { g.add(mesh(cylG(0.09, 0.05, 12), redL, rx - 0.05, y0 - 0.1, z * 1.0, false).rotateZ(Math.PI / 2)); }
  g.add(mesh(boxG(0.12, 0.14, Wt * 0.85), steel, rx - 0.15, y0 - 0.45, 0, false)); // ICC bumper
  for (let i = 0; i < 5; i++) for (const z of [-1, 1]) g.add(mesh(cylG(0.04, 0.03, 8), amberL, -L / 2 + 1 + i * (L - 2) / 4, flat ? y0 - 0.05 : y0 + H - 0.15, z * (Wt / 2 + 0.04), false).rotateX(Math.PI / 2)); // side markers
  // floor frame, landing gear, tandem axles with dual wheels, mud flaps
  g.add(mesh(boxG(L, 0.25, 1.1), dark, 0, y0 - 0.12, 0));
  g.add(mesh(boxG(2.6, 0.3, 1.2), dark, -L / 2 + 1.65, y0 - 0.35, 0)); // slider
  for (const z of [-0.6, 0.6]) { g.add(mesh(boxG(0.12, y0 - 0.2, 0.12), steel, L / 2 - 2.5, (y0 - 0.2) / 2, z)); g.add(mesh(boxG(0.4, 0.06, 0.4), steel, L / 2 - 2.5, 0.05, z)); g.add(mesh(boxG(0.1, 0.1, 0.3), dark, L / 2 - 2.5, y0 - 0.5, z + 0.1)); } // landing gear + crank
  const wheels = [];
  const dual = (x, roll) => { for (const z of [1, -1]) {
    const w0 = new THREE.Group(); w0.position.set(x, 0.5, z * 0.98); w0.rotation.x = Math.PI / 2;
    w0.add(truckWheel(z, true));
    bake(w0); const w = roll ? D(w0) : w0; g.add(w); wheels.push(w); } };
  for (const x of [-L / 2 + 1.0, -L / 2 + 2.3]) dual(x, withCab);
  for (const z of [-1, 1]) g.add(mesh(boxG(0.04, 0.6, 0.6), dark, -L / 2 + 0.3, 0.35, z * 1.0, false)); // mud flaps
  { // DOT reflective tape (red / white) along the sides and around the rear; aero side skirts on most trailers
    const dt = canvasTex('dottape', 128, (x, S) => { for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? '#f4f4f2' : '#c8202a'; x.fillRect(i * S / 8, 0, S / 8, S); } });
    dt.wrapS = THREE.RepeatWrapping; const tapeM = (n) => { const t = dt.clone(); t.needsUpdate = true; t.repeat.set(n, 1); return new THREE.MeshStandardMaterial({ map: t, roughness: 0.3, emissive: 0x222222 }); };
    const sideT = tapeM(Math.round(L / 1.2));
    for (const z of [-1, 1]) { const tp = new THREE.Mesh(new THREE.PlaneGeometry(L - 0.4, 0.07), sideT); tp.position.set(0, y0 + 0.08, z * (Wt / 2 + 0.05)); if (z < 0) tp.rotation.y = Math.PI; g.add(tp); }
    const rearT = tapeM(3);
    for (const [w, h, y, z] of flat ? [[Wt - 0.2, 0.07, y0 - 0.1, 0]] : [[Wt - 0.2, 0.07, y0 + 0.2, 0], [Wt - 0.2, 0.07, y0 + H - 0.12, 0]]) { const tp = new THREE.Mesh(new THREE.PlaneGeometry(w, h), rearT); tp.position.set(-L / 2 - 0.06, y, z); tp.rotation.y = -Math.PI / 2; g.add(tp); }
    if (vk !== 3) for (const z of [-1, 1]) { g.add(mesh(rbox(L * 0.42, 0.75, 0.03, 0.01, true), smat(0x9ea4ab, { roughness: 0.5, metalness: 0.3 }), 0.4, y0 - 0.55, z * (Wt / 2 - 0.1), false));
      for (let i = 0; i < 4; i++) bar(g, [0.4 - L * 0.18 + i * L * 0.12, y0 - 0.25, z * (Wt / 2 - 0.12)], [0.4 - L * 0.18 + i * L * 0.12, y0 - 0.1, z * 0.55], 0.04, dark); }
    // landing gear crank handle
    g.add(mesh(boxG(0.04, 0.04, 0.4), steel, L / 2 - 2.5, y0 - 0.7, -1.0, false)); g.add(mesh(boxG(0.04, 0.25, 0.04), steel, L / 2 - 2.5, y0 - 0.82, -1.2, false));
  }
  if (withCab) {
    // modern aero day cab (Cascadia / T680 style): sloped hood, wraparound bumper, roof fairing, chassis fairings
    const cx = L / 2 + 0.3, cl = CAB, cp = carPaint(cabColor);
    const blk = smat(0x1b1d21, { roughness: 0.6 }), poly = smat(0x26282c, { roughness: 0.8 }), alum = smat(0xdfe3e8, { roughness: 0.18, metalness: 0.95, userData: { keep: true } });
    const glassT = smat(0x131a22, { roughness: 0.03, metalness: 0.35, envMapIntensity: 1.8, userData: { keep: true } });
    const T = new THREE.Group(); T.position.x = cx; g.add(T);
    T.add(mesh(boxG(cl + 2.4, 0.3, 1.0), dark, -0.8 + cl / 2, 0.85, 0));                                  // frame rails
    T.add(mesh(rbox(1.5, 0.15, 1.5, 0.05, true), steel, -1.3, 1.08, 0));                                   // fifth wheel
    T.add(mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.1, 28, 1, false, -Math.PI * 0.75, Math.PI * 1.5), smat(0x2b2e33, { metalness: 0.6, roughness: 0.5 }), -1.3, 1.17, 0));
    // cab: tall box with soft edges, the front slopes back into the windshield
    const cabF = (x) => { const f = endF(x, -0.02, 1.68, 0.12, 0.18, 3); const yt = x < 1.2 ? 3.4 : lerp(3.4, 2.4, (x - 1.2) / 0.48); return { yb: 0.95, yt: 0.95 + (yt - 0.95) * (0.92 + 0.08 * f), wb: 1.24 * (0.9 + 0.1 * f), wt: 1.12 * (0.9 + 0.1 * f), p: 7 }; };
    T.add(mesh(loft(`tcab`, -0.02, 1.68, 26, cabF, 28), cp, 0, 0, 0));
    // hood: falls toward the nose, rounded nose; fenders are part of it
    const hoodF = (x) => { const f = endF(x, 1.5, cl + 0.25, 0.05, 0.6, 2.2); const yt = lerp(2.35, 1.82, (x - 1.5) / (cl - 1.25)); return { yb: 0.92, yt: 0.92 + (yt - 0.92) * (0.55 + 0.45 * f), wb: 1.22 * (0.72 + 0.28 * f), wt: 0.98 * (0.72 + 0.28 * f), p: 4.5 }; };
    T.add(mesh(loft(`thood`, 1.5, cl + 0.25, 30, hoodF, 28), cp, 0, 0, 0));
    for (const z of [-1, 1]) { const ar = new THREE.CylinderGeometry(0.6, 0.6, 0.3, 24, 1, false, Math.PI / 2, Math.PI); ar.rotateX(Math.PI / 2); T.add(mesh(ar, blk, cl - 0.55, 0.5, z * 1.08, false)); } // steer wheel wells
    // roof fairing up to the trailer height, with side extenders
    const fairF = (x) => { const f = endF(x, -0.05, 1.3, 0.05, 0.25, 2); const yt = lerp(4.75, 3.45, (x - 0.1) / 1.2); return { yb: 3.3, yt: 3.3 + (yt - 3.3) * (0.4 + 0.6 * f), wb: 1.12, wt: 1.02 * (0.7 + 0.3 * f), p: 5 }; };
    T.add(mesh(loft(`tfair`, -0.05, 1.3, 18, fairF, 24), cp, 0, 0, 0));
    for (const z of [-1, 1]) T.add(mesh(rbox(0.45, 3.5, 0.06, 0.03, true), cp, -0.2, 2.65, z * 1.2));         // cab side extenders
    // windshield (two panes), sun visor, wipers
    for (const z of [-0.53, 0.53]) bar(T, [1.665, 2.5, z], [1.235, 3.3, z], 0.03, glassT, 1.0);
    bar(T, [1.68, 2.5, 0], [1.25, 3.3, 0], 0.05, blk, 0.06);
    T.add(mesh(rbox(0.32, 0.06, 2.3, 0.02, true), cp, 1.3, 3.42, 0, false));
    for (const z of [-0.5, 0.45]) bar(T, [1.7, 2.48, z - 0.4], [1.62, 2.62, z + 0.3], 0.025, blk);
    // grille: chrome surround, dark mesh with horizontal bars, emblem; headlights swept back into the fenders
    const nx = cl + 0.21;
    T.add(mesh(rbox(0.08, 0.95, 1.12, 0.05, true), alum, nx, 1.38, 0, false));
    T.add(mesh(boxG(0.06, 0.82, 1.0), blk, nx + 0.02, 1.38, 0, false));
    for (let i = 0; i < 9; i++) T.add(mesh(boxG(0.03, 0.025, 0.98), alum, nx + 0.055, 1.02 + i * 0.09, 0, false));
    T.add(mesh(rbox(0.04, 0.12, 0.34, 0.03, true), alum, nx + 0.07, 1.75, 0, false));
    for (const z of [-1, 1]) {
      const hlg = mesh(rbox(0.5, 0.2, 0.36, 0.06, true), smat(0xeef4fb, { emissive: 0xe6f0ff, emissiveIntensity: 0.3, roughness: 0.05, metalness: 0.4 }), cl - 0.08, 1.62, z * 0.78, false); hlg.rotation.y = z * 0.5; hlg.rotation.z = -0.12; T.add(hlg);
      T.add(mesh(rbox(0.36, 0.03, 0.3, 0.01, true), smat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 1 }), cl - 0.05, 1.53, z * 0.8, false).rotateY(z * 0.5)); // LED bar
    }
    // bumper: wraparound, chrome centre with tow hooks and fog lamps, black lower air dam
    const bumpF = (x) => { const f = endF(x, cl - 0.45, cl + 0.42, 0.05, 0.3, 2); return { yb: 0.55, yt: 0.98, wb: 1.27 * (0.75 + 0.25 * f), wt: 1.27 * (0.75 + 0.25 * f), p: 6 }; };
    T.add(mesh(loft('tbump', cl - 0.45, cl + 0.42, 14, bumpF, 20), alum, 0, 0, 0));
    T.add(mesh(rbox(0.2, 0.14, 2.3, 0.04, true), poly, cl + 0.25, 0.46, 0, false));
    for (const z of [-0.85, 0.85]) T.add(mesh(cylG(0.07, 0.05, 14), smat(0xffffff, { emissive: 0xfff8e8, emissiveIntensity: 0.7 }), cl + 0.42, 0.76, z, false).rotateZ(Math.PI / 2));
    for (const z of [-0.3, 0.3]) T.add(mesh(rbox(0.1, 0.12, 0.06, 0.02, true), smat(0xc8302e), cl + 0.43, 0.62, z, false));
    // cab sides: doors with seams, windows, vent window, chrome grab handles, steps, mirrors
    for (const z of [-1, 1]) {
      const sz = z * 1.245;
      T.add(mesh(boxG(0.62, 0.66, 0.02), glassT, 0.95, 2.82, sz, false));                                    // door glass
      T.add(mesh(boxG(0.22, 0.5, 0.02), glassT, 1.38, 2.75, sz * 0.99, false));                              // vent glass
      for (const x of [0.5, 1.5]) T.add(mesh(boxG(0.015, 2.2, 0.015), blk, x, 2.15, sz, false));            // door seams
      T.add(mesh(boxG(1.0, 0.015, 0.015), blk, 1.0, 1.05, sz, false));
      T.add(mesh(rbox(0.16, 0.05, 0.04, 0.02, true), alum, 0.65, 2.25, z * 1.27, false));                     // door handle
      for (const x of [0.42, 1.58]) T.add(mesh(cylG(0.025, 1.1, 8), alum, x, 2.0, z * 1.29, false));        // grab handles
      for (const [x, y] of [[1.0, 0.62], [1.0, 0.95]]) { T.add(mesh(rbox(0.65, 0.05, 0.32, 0.02, true), smat(0xc4c9cf, { metalness: 0.8, roughness: 0.35 }), x, y, z * 1.2, false)); } // steps
      // west-coast mirror on arms + hood mirror
      bar(T, [1.55, 2.4, z * 1.25], [1.75, 2.35, z * 1.55], 0.04, alum); bar(T, [1.5, 3.1, z * 1.2], [1.75, 3.15, z * 1.55], 0.04, alum);
      T.add(mesh(rbox(0.1, 0.75, 0.24, 0.04, true), blk, 1.78, 2.75, z * 1.58, false));
      T.add(mesh(boxG(0.02, 0.68, 0.19), smat(0x9fb2c4, { metalness: 1, roughness: 0.03 }), 1.72, 2.75, z * 1.58, false));
      bar(T, [cl - 0.15, 1.95, z * 0.95], [cl - 0.1, 2.25, z * 1.25], 0.03, blk); T.add(mesh(rbox(0.08, 0.16, 0.18, 0.03, true), blk, cl - 0.1, 2.3, z * 1.3, false));
      // fuel tank with straps and a diamond-plate step on top; DEF tank / battery box on the other side
      const tankR = 0.36, tk = mesh(cylG(tankR, 1.3, 26), alum, 0.75, 0.8, z * 1.0); tk.rotation.z = Math.PI / 2; T.add(tk);
      for (const x of [0.3, 1.2]) { const st = mesh(cylG(tankR + 0.015, 0.06, 26), blk, x, 0.8, z * 1.0, false); st.rotation.z = Math.PI / 2; T.add(st); }
      T.add(mesh(cylG(0.08, 0.05, 12), blk, 1.0, 1.17, z * 1.0, false));                                     // fuel cap
      if (z > 0) T.add(mesh(rbox(0.35, 0.35, 0.4, 0.05, true), smat(0xdfe3e8, { roughness: 0.5 }), -0.15, 0.72, 1.05, false));     // DEF tank
      if (z > 0) T.add(mesh(cylG(0.07, 0.06, 12), smat(0x1f5fbf), -0.15, 0.93, 1.05, false));
      // chassis fairing between tank and drive axle, black poly quarter fenders over the drives, mud flaps
      T.add(mesh(rbox(1.9, 0.1, 0.75, 0.04, true), poly, -1.2, 1.12, z * 1.0, false));
      T.add(mesh(rbox(0.04, 0.7, 0.62, 0.02, true), poly, -2.4, 0.42, z * 1.0, false));
      T.add(mesh(rbox(0.02, 0.1, 0.62, 0.01, true), alum, -2.38, 0.79, z * 1.0, false));
    }
    // exhaust stack with heat shield behind the cab, air intake, horns, cab marker lights
    T.add(mesh(cylG(0.11, 3.3, 18), alum, -0.18, 2.6, 0.95)); T.add(mesh(cylG(0.135, 1.2, 18), smat(0xc9ced6, { metalness: 0.9, roughness: 0.3 }), -0.18, 2.3, 0.95, false));
    for (let i = 0; i < 6; i++) T.add(mesh(cylG(0.138, 0.03, 18), blk, -0.18, 1.8 + i * 0.2, 0.95, false));
    T.add(mesh(cylG(0.12, 0.08, 16), smat(0x202226), -0.18, 4.28, 0.95, false));
    for (const z of [-0.35, -0.1]) { const hn = mesh(new THREE.CylinderGeometry(0.06, 0.025, 0.7, 12), alum, 0.6, 3.55, z, false); hn.rotation.z = -Math.PI / 2; T.add(hn); }
    for (let i = 0; i < 5; i++) T.add(mesh(rbox(0.08, 0.05, 0.12, 0.02, true), amberL, 1.22, 3.47, -0.5 + i * 0.25, false));
    // air lines and the electrical cord between cab and trailer nose (they sag in a loop)
    for (const [z, col] of [[0.25, 0xc8302e], [0, 0x2a5bd7], [-0.25, 0x2a2b2e]]) {
      const cv = new THREE.CatmullRomCurve3([new THREE.Vector3(-0.1, 2.1, z), new THREE.Vector3(-0.35, 1.55, z * 1.2), new THREE.Vector3(-0.55, 1.7, z), new THREE.Vector3(-0.3 - (cx - L / 2), 2.0, z * 0.8)]);
      T.add(mesh(new THREE.TubeGeometry(cv, 24, 0.028, 6, false), smat(col, { roughness: 0.5 }), 0, 0, 0, false));
    }
    // steer axle + drive tandem
    const steer = (x) => { for (const z of [1, -1]) { const w0 = new THREE.Group(); w0.position.set(x, 0.5, z * 1.05); w0.rotation.x = Math.PI / 2; w0.add(truckWheel(z, false)); bake(w0); const w = D(w0); g.add(w); wheels.push(w); } };
    steer(cx + cl - 0.55);
    dual(L / 2 - 0.2, true); dual(L / 2 + 1.0, true);
  }
  // running lights
  const lm = amberL;
  if (withCab) for (const z of [1, -1]) g.add(mesh(rbox(0.1, 0.06, 0.16, 0.02, true), lm, L / 2 + 0.3 + CAB - 0.3, 1.5, z * 1.13, false)); // fender marker lights
  bake(g);
  return { g, wheels, lm, load };
}

// ---------- vehicles ----------
// side profile (x along the car, y up) pushed out across the width, with soft edges
const profCache = new Map();
function profile(key, pts, depth, bevel = 0.06) {
  const k = key + '|' + depth.toFixed(3);
  if (profCache.has(k)) return profCache.get(k);
  const sh = new THREE.Shape(); sh.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]);
  const g = new THREE.ExtrudeGeometry(sh, { depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 4 });
  g.translate(0, 0, -(depth - bevel * 2) / 2); g.computeVertexNormals();
  profCache.set(k, g); return g;
}
const paint = (c) => smat(c, { roughness: 0.28, metalness: 0.55, userData: { keep: true } });
// ---------- smooth vehicle bodies ----------
// loft: a body built from cross-sections along x. fn(x) → { yb, yt, wb, wt, p } (bottom/top height,
// half width at bottom/top, p = squareness of the section). Sections are packed tighter at the ends.
function loft(key, x0, x1, n, fn, m = 22) {
  if (gcache.has(key)) return gcache.get(key);
  const pos = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const x = x0 + (x1 - x0) * (1 - Math.cos((Math.PI * i) / n)) / 2, s = fn(x);
    const ym = (s.yb + s.yt) / 2, hh = Math.max(0.0005, (s.yt - s.yb) / 2), p = s.p || 4;
    for (let k = 0; k < m; k++) {
      const a = (2 * Math.PI * k) / m, c = Math.cos(a), sn = Math.sin(a);
      const u = Math.sign(c) * Math.pow(Math.abs(c), 2 / p), v = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / p);
      const hw = s.wb + (s.wt - s.wb) * (v + 1) / 2;
      pos.push(x, ym + v * hh, u * hw);
    }
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) {
    const a = i * m + k, b = i * m + (k + 1) % m, c = (i + 1) * m + k, d = (i + 1) * m + (k + 1) % m;
    idx.push(a, c, b, b, c, d);
  }
  for (const [i, flip] of [[0, true], [n, false]]) { // end caps
    const ci = pos.length / 3; let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < m; k++) { cx += pos[(i * m + k) * 3]; cy += pos[(i * m + k) * 3 + 1]; cz += pos[(i * m + k) * 3 + 2]; }
    pos.push(cx / m, cy / m, cz / m);
    for (let k = 0; k < m; k++) { const a = i * m + k, b = i * m + (k + 1) % m; flip ? idx.push(ci, a, b) : idx.push(ci, b, a); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  g.computeVertexNormals(); gcache.set(key, g); return g;
}
// rounding toward the ends of a loft: 1 in the middle, falls to 0 at x0 / x1 over rf / rr
function endF(x, x0, x1, rr, rf, p = 2.4) {
  let t = 0;
  if (x > x1 - rf) t = (x - (x1 - rf)) / rf; else if (x < x0 + rr) t = (x0 + rr - x) / rr;
  return Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, t), p)), 1 / p);
}
const lerp = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t));
// piecewise-linear curve through [x, y] points (sorted by x)
function pw(pts, x) { if (x <= pts[0][0]) return pts[0][1]; for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], (x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0])); return pts[pts.length - 1][1]; }
// half width of a loft section at height y (for placing trim on the skin)
function skinZ(s, y) { const ym = (s.yb + s.yt) / 2, hh = (s.yt - s.yb) / 2, p = s.p || 4, v = Math.max(-1, Math.min(1, (y - ym) / hh)); return Math.pow(1 - Math.pow(Math.abs(v), p), 1 / p) * (s.wb + (s.wt - s.wb) * (v + 1) / 2); }
// a thin bar from point a to point b
function bar(parent, a, b, t, mat, tz = t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), len = A.distanceTo(B);
  const m = mesh(boxG(t, len, tz), mat, (A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2, false);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize()); parent.add(m); return m;
}
// a real tire: rounded shoulders and sidewalls (lathe), tread grooves
function tireG(r, w, ri) {
  const key = `tire${r}|${w}|${ri}`; if (gcache.has(key)) return gcache.get(key);
  const h = w / 2, sh = Math.min(0.06, w * 0.22), pts = [[ri, -h * 0.92], [r - sh * 1.6, -h], [r - sh * 0.4, -h + sh * 0.5], [r, -h + sh * 1.3], [r, h - sh * 1.3], [r - sh * 0.4, h - sh * 0.5], [r - sh * 1.6, h], [ri, h * 0.92]];
  const g = new THREE.LatheGeometry(pts.map(([a, b]) => new THREE.Vector2(a, b)), 36); gcache.set(key, g); return g;
}
const cpCache = new Map();
function carPaint(color) { // clear-coated car paint: picks up the sky reflection like a real car
  if (!cpCache.has(color)) cpCache.set(color, new THREE.MeshPhysicalMaterial({ color, metalness: 0.45, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.2, userData: { keep: true } }));
  return cpCache.get(color);
}
// alloy wheel: tire, barrel, 5 or 10 spokes, hub cap, lug nuts
function carWheel(r, w, style, mats) {
  const g = new THREE.Group(), ri = r * 0.66;
  g.add(mesh(tireG(r, w, ri), mats.tire, 0, 0, 0));
  g.add(mesh(cylG(ri, w * 0.9, 24), mats.barrel, 0, 0, 0, false));
  for (const sd of [-1, 1]) {
    g.add(mesh(new THREE.TorusGeometry(ri, 0.018, 6, 28).rotateX(Math.PI / 2), mats.rim, 0, sd * w * 0.44, 0, false)); // rim lip
    const nS = style === 1 ? 10 : style === 2 ? 6 : 5;
    for (let k = 0; k < nS; k++) { const a = (k / nS) * Math.PI * 2, sp = mesh(boxG(style === 1 ? 0.035 : 0.06, 0.03, ri * 0.92), style === 2 ? mats.dark : mats.rim, Math.sin(a) * ri * 0.46, sd * w * 0.42, Math.cos(a) * ri * 0.46, false); sp.rotation.y = a; g.add(sp); }
    g.add(mesh(cylG(ri * 0.26, 0.04, 16), mats.rim, 0, sd * w * 0.44, 0, false));            // hub
    g.add(mesh(cylG(ri * 0.11, 0.05, 12), mats.dark, 0, sd * w * 0.46, 0, false));           // center cap
    for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2; g.add(mesh(cylG(0.014, 0.05, 6), mats.chrome, Math.sin(a) * ri * 0.17, sd * w * 0.46, Math.cos(a) * ri * 0.17, false)); }
  }
  g.add(mesh(cylG(ri * 0.7, w * 0.5, 20), mats.disc, 0, 0, 0, false));                        // brake disc behind the spokes
  return g;
}
// body shapes (x forward; lengths in units ≈ meters)
let carPlateMat = null;
const CAR_TYPES = {
  sedan: { L: 4.6, W: 0.9, yb: 0.36, nose: 0.78, hood: 0.9, belt: [0.94, 1.0], deck: 0.95, tail: 0.88, ws: 0.95, roofF: 0.02, roofR: -0.9, rw: -1.6, roof: 1.44, r: 0.34, tw: 0.23 },
  suv: { L: 4.75, W: 0.93, yb: 0.48, nose: 0.98, hood: 1.08, belt: [1.12, 1.16], deck: 1.15, tail: 1.1, ws: 1.05, roofF: 0.1, roofR: -2.0, rw: -2.22, roof: 1.78, r: 0.39, tw: 0.26, rails: true },
  pickup: { L: 5.2, W: 0.95, yb: 0.55, nose: 1.08, hood: 1.18, belt: [1.2, 1.2], deck: 1.2, tail: 1.18, ws: 1.25, roofF: 0.4, roofR: -0.45, rw: -0.55, roof: 1.92, r: 0.42, tw: 0.28, bed: true },
  hatch: { L: 4.2, W: 0.88, yb: 0.36, nose: 0.78, hood: 0.88, belt: [0.94, 1.0], deck: 1.0, tail: 0.98, ws: 0.85, roofF: -0.05, roofR: -1.65, rw: -1.95, roof: 1.48, r: 0.33, tw: 0.22 },
};
function car(scene, color, moving = false, kind) {
  const g = new THREE.Group(); scene.add(g); // scene may also be a parent group
  kind = kind || ['sedan', 'suv', 'sedan', 'pickup', 'suv', 'hatch'][(color >>> 3) % 6];
  const T = CAR_TYPES[kind], hl = T.L / 2, W = T.W;
  const body = carPaint(color);
  const glass = smat(0x141b24, { roughness: 0.03, metalness: 0.35, envMapIntensity: 1.8, userData: { keep: true } });
  const tire = smat(0x1c1d20, { roughness: 0.88 }), rim = smat(0xc9ced6, { roughness: 0.22, metalness: 0.9, userData: { keep: true } });
  const trim = smat(0x1e2024, { roughness: 0.55 }), chrome = smat(0xe1e5ea, { roughness: 0.1, metalness: 1, userData: { keep: true } });
  const plast = smat(0x2a2c30, { roughness: 0.75 }), seat = smat(0x34373c, { roughness: 0.85 });
  const head = smat(0xf4f7fb, { emissive: 0xeaf2ff, emissiveIntensity: 0.25, roughness: 0.08, metalness: 0.3 });
  const tailM = smat(0xa3111a, { emissive: 0x6a0008, emissiveIntensity: 0.45, roughness: 0.15 }), amb = smat(0xf09a1a, { emissive: 0x9a5400, emissiveIntensity: 0.4, roughness: 0.2 });
  // lower body: hood, beltline and trunk; rounded nose and tail
  const topY = (x) => x > T.ws ? pw([[T.ws, T.hood], [hl, T.nose]], x) : x > T.rw ? lerp(T.belt[1], T.belt[0], (x - T.rw) / (T.ws - T.rw)) : pw([[-hl, T.tail], [T.rw, T.deck]], x);
  const low = (x) => { const f = endF(x, -hl, hl, 0.42, 0.55); const yt = topY(x), yb = T.yb - 0.1 * (1 - f); return { yb, yt: yb + (yt - yb) * (0.45 + 0.55 * f), wb: W * (0.6 + 0.4 * f), wt: W * 0.88 * (0.6 + 0.4 * f), p: 5 }; };
  g.add(mesh(loft(`cb${kind}`, -hl, hl, 46, low), body, 0, 0, 0));
  // glass house: its ends taper to the beltline, which forms the windshield and rear window
  const gh = (x) => { const b = topY(x) - 0.03; const y = x > T.roofF ? lerp(T.roof, b, (x - T.roofF) / (T.ws - T.roofF)) : x < T.roofR ? lerp(T.roof, b, (T.roofR - x) / (T.roofR - T.rw)) : T.roof;
    return { yb: b, yt: Math.max(b + 0.002, y), wb: W * 0.86, wt: W * 0.66, p: 3.2 }; };
  g.add(mesh(loft(`cg${kind}`, T.rw, T.ws, 30, gh, 20), glass, 0, 0, 0, false));
  // roof skin in body colour, slightly proud of the glass
  g.add(mesh(loft(`cr${kind}`, T.roofR - 0.05, T.roofF + 0.06, 12, (x) => { const f = endF(x, T.roofR - 0.05, T.roofF + 0.06, 0.12, 0.12); return { yb: T.roof - 0.05, yt: T.roof + 0.025 * f + 0.005, wb: W * 0.69 * (0.85 + 0.15 * f), wt: W * 0.62 * (0.85 + 0.15 * f), p: 4 }; }, 16), body, 0, 0, 0));
  // pillars (A, B, C) and the black window trim along the belt
  for (const sd of [-1, 1]) {
    const bz = (x) => skinZ(gh(x), topY(x) + 0.01) + 0.01;
    bar(g, [T.ws - 0.02, topY(T.ws) + 0.02, sd * W * 0.8], [T.roofF, T.roof - 0.02, sd * W * 0.66], 0.075, body);                       // A pillar
    const bx = (T.roofF + T.roofR) / 2 + (kind === 'pickup' ? -0.15 : 0.1);
    bar(g, [bx, topY(bx) + 0.02, sd * W * 0.85], [bx - 0.03, T.roof - 0.02, sd * W * 0.67], 0.09, kind === 'suv' || kind === 'hatch' ? trim : body); // B pillar
    if (kind === 'sedan' || kind === 'pickup') bar(g, [T.rw + 0.05, topY(T.rw) + 0.02, sd * W * 0.8], [T.roofR, T.roof - 0.02, sd * W * 0.66], kind === 'pickup' ? 0.22 : 0.18, body);
    else bar(g, [T.rw + 0.1, topY(T.rw) + 0.02, sd * W * 0.82], [T.roofR + 0.12, T.roof - 0.02, sd * W * 0.66], 0.16, body); // D pillar
    bar(g, [T.ws - 0.05, topY(T.ws) + 0.015, sd * bz(T.ws - 0.05)], [T.rw + 0.08, topY(T.rw) + 0.015, sd * bz(T.rw + 0.08)], 0.025, chrome, 0.012); // window chrome
    // door seams, handles, side mirror, rocker panel, wheel arches
    const sx = kind === 'pickup' ? [T.ws - 0.1, bx - 0.02, T.rw + 0.15] : [T.ws - 0.12, bx - 0.02, T.rw + 0.25 + (kind === 'hatch' ? 0.1 : 0)];
    for (const x of sx) { const s = low(x); bar(g, [x, T.yb + 0.12, sd * (skinZ(s, T.yb + 0.12) + 0.004)], [x - 0.04, topY(x) - 0.02, sd * (skinZ(s, topY(x) - 0.02) + 0.004)], 0.012, trim, 0.008); }
    for (const x of [sx[0] - 0.3, sx[1] - 0.3]) { const yy = topY(x) - 0.12, s = low(x); g.add(mesh(rbox(0.16, 0.035, 0.03, 0.01), chrome, x, yy, sd * (skinZ(s, yy) + 0.012), false)); }
    const mx = T.ws - 0.18, my = topY(mx) + 0.1, mz = sd * (W * 0.86 + 0.12);
    g.add(mesh(rbox(0.2, 0.15, 0.22, 0.06, true), body, mx, my, mz, false)); g.add(mesh(boxG(0.012, 0.12, 0.17), smat(0x8fa0b0, { metalness: 0.95, roughness: 0.05 }), mx - 0.1, my, mz, false));
    bar(g, [mx + 0.02, my - 0.05, sd * W * 0.84], [mx, my - 0.02, mz], 0.04, trim);
    g.add(mesh(rbox(T.L * 0.55, 0.1, 0.06, 0.03, true), trim, -0.05, T.yb + 0.04, sd * (W * 0.62 + 0.21), false)); // rocker
    for (const x of [hl - 0.95 - (kind === 'pickup' ? 0.3 : 0), -hl + 0.88 + (kind === 'pickup' ? 0.35 : 0)]) {
      const ar = new THREE.CylinderGeometry(T.r + 0.07, T.r + 0.07, 0.16, 20, 1, false, Math.PI / 2, Math.PI); ar.rotateX(Math.PI / 2);
      g.add(mesh(ar, kind === 'sedan' || kind === 'hatch' ? smat(0x101114, { roughness: 0.9 }) : plast, x, T.r, sd * (W * 0.84), false));
      g.add(mesh(rbox(0.06, 0.12, 0.08, 0.02, true), smat(0x9d1d1d, { roughness: 0.4, metalness: 0.4 }), x + 0.14, T.r + 0.05, sd * (W * 0.78), false)); // brake caliper
    }
    // headlight and tail light clusters wrap around the corners
    const hx = hl - 0.12, hy = T.nose - 0.08;
    const hz = skinZ(low(hx), hy) - 0.2; const hd = mesh(rbox(0.24, 0.1, 0.42, 0.04, true), head, hx, hy, sd * hz, false); hd.rotation.y = sd * 0.32; g.add(hd);
    g.add(mesh(rbox(0.22, 0.025, 0.38, 0.01, true), smat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.9 }), hx + 0.02, hy - 0.06, sd * hz, false).rotateY(sd * 0.32)); // LED strip
    g.add(mesh(rbox(0.06, 0.06, 0.1, 0.02, true), amb, hx - 0.18, hy, sd * W * 0.82, false));                                // side marker
    const tx = -hl + 0.1, ty = (kind === 'pickup' || kind === 'suv' || kind === 'hatch') ? T.tail - 0.12 : T.tail - 0.06;
    const tz = skinZ(low(tx), ty) - 0.17; const tl = mesh(rbox(0.16, kind === 'sedan' ? 0.12 : 0.3, 0.36, 0.04, true), tailM, tx, ty - (kind === 'sedan' ? 0 : 0.1), sd * tz, false); tl.rotation.y = -sd * 0.35; g.add(tl);
    g.add(mesh(cylG(0.05, 0.03, 12), smat(0xf2f4f6, { emissive: 0xffffff, emissiveIntensity: 0.6 }), hl - 0.04, T.yb + 0.08, sd * W * 0.7, false).rotateZ(Math.PI / 2)); // fog lamp
  }
  // front: grille with bars, emblem, lower intake, plate; rear: bumper, plate, third brake light, exhaust
  const fy = T.nose - 0.2;
  g.add(mesh(rbox(0.08, kind === 'pickup' ? 0.4 : 0.2, W * 0.95, 0.03, true), trim, hl - 0.02, fy - (kind === 'pickup' ? 0.06 : 0), 0, false));
  for (let i = 0; i < (kind === 'pickup' ? 5 : 3); i++) g.add(mesh(boxG(0.02, 0.018, W * 0.92), kind === 'pickup' ? chrome : plast, hl + 0.025, fy - 0.08 + i * 0.07 - (kind === 'pickup' ? 0.1 : 0), 0, false));
  g.add(mesh(cylG(0.055, 0.02, 16), chrome, hl + 0.03, fy + 0.02, 0, false).rotateZ(Math.PI / 2));                       // emblem
  g.add(mesh(rbox(0.06, 0.11, W * 1.2, 0.03, true), trim, hl - 0.06, T.yb + 0.06, 0, false));                           // lower intake
  g.add(mesh(boxG(0.02, 0.12, 0.38), smat(0xf4f5f2, { roughness: 0.4 }), hl + 0.0, T.yb + 0.22, 0, false));          // front plate
  g.add(mesh(rbox(0.1, 0.14, W * 1.7, 0.04, true), kind === 'sedan' || kind === 'hatch' ? body : plast, -hl + 0.06, T.yb + 0.04, 0, false)); // rear bumper
  const pl = carPlateMat || (carPlateMat = new THREE.MeshStandardMaterial({ roughness: 0.4, map: canvasTex('plate', 128, (x, S) => { x.fillStyle = '#f5f6f2'; x.fillRect(0, 0, S, S); x.fillStyle = '#b3121b'; x.font = 'italic 18px serif'; x.textAlign = 'center'; x.fillText('California', S / 2, 26); x.fillStyle = '#1b2a6b'; x.font = 'bold 40px Arial'; x.fillText('8GWP' + (color % 997), S / 2, 82); }) }));
  const rp = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.2), pl); rp.position.set(-hl - 0.012, T.tail - 0.33, 0); rp.rotation.y = -Math.PI / 2; g.add(rp);
  g.add(mesh(boxG(0.04, 0.03, 0.3), tailM, T.roofR - 0.03, T.roof - 0.02, 0, false));                                        // 3rd brake light
  g.add(mesh(cylG(0.04, 0.12, 10), chrome, -hl + 0.02, T.yb + 0.02, -W * 0.55, false).rotateZ(Math.PI / 2));            // exhaust tip
  g.add(mesh(rbox(0.14, 0.06, 0.05, 0.02, true), body, T.roofR + 0.25, T.roof + 0.05, 0, false));                       // shark-fin antenna
  for (const sd of [-0.3, 0.3]) bar(g, [T.ws - 0.05, topY(T.ws) + 0.03, sd - 0.25], [T.ws - 0.12, topY(T.ws) + 0.06, sd + 0.2], 0.018, trim); // wipers
  if (T.rails) for (const sd of [-1, 1]) { g.add(mesh(rbox(T.roofF - T.roofR - 0.2, 0.05, 0.05, 0.02, true), smat(0x2b2d31, { metalness: 0.5, roughness: 0.4 }), (T.roofF + T.roofR) / 2, T.roof + 0.08, sd * W * 0.56, false)); }
  if (T.bed) { // pickup bed: tonneau cover, tailgate seam and handle, bed rails
    g.add(mesh(boxG(-T.rw - 0.15 + hl - 0.2, 0.02, W * 1.6), smat(0x1d1f23, { roughness: 0.7 }), (T.rw - 0.1 - hl + 0.2) / 2, T.deck + 0.01, 0, false));
    g.add(mesh(rbox(0.04, 0.05, 0.22, 0.02, true), trim, -hl - 0.0, T.tail - 0.1, 0, false));
  }
  if (kind === 'sedan' && color % 3 === 0) g.add(mesh(boxG(0.5, 0.012, 0.7), glass, (T.roofF + T.roofR) / 2 + 0.1, T.roof + 0.03, 0, false)); // sunroof
  // interior through the glass: dash, wheel, front and rear seats with headrests
  const dx = T.ws - 0.35;
  g.add(mesh(rbox(0.4, 0.14, W * 1.6, 0.05, true), plast, dx, topY(T.ws) + 0.02, 0, false));
  const sw = mesh(new THREE.TorusGeometry(0.15, 0.025, 6, 18), trim, dx - 0.22, topY(T.ws) + 0.12, -W * 0.4, false); sw.rotation.y = Math.PI / 2; sw.rotation.z = 0.35; g.add(sw);
  for (const [sxp, n] of [[dx - 0.85, 2], [dx - 1.65, kind === 'pickup' ? 0 : 1]]) {
    if (!n) continue;
    for (const sz of n === 2 ? [-0.42, 0.42] : [0]) {
      const wd = n === 2 ? 0.48 : W * 1.5;
      g.add(mesh(rbox(0.5, 0.12, wd, 0.05, true), seat, sxp, T.yb + 0.35, sz * W, false));
      const bk = mesh(rbox(0.12, 0.6, wd, 0.05, true), seat, sxp - 0.24, T.yb + 0.66, sz * W, false); bk.rotation.z = 0.2; g.add(bk);
      if (n === 2) g.add(mesh(rbox(0.1, 0.15, 0.24, 0.04, true), seat, sxp - 0.3, T.yb + 1.04, sz * W, false));
    }
  }
  // wheels
  const wmats = { tire, rim, barrel: smat(0x7d838b, { metalness: 0.8, roughness: 0.4 }), dark: trim, chrome, disc: smat(0x6a6e74, { metalness: 0.9, roughness: 0.5 }) };
  const style = (color >>> 5) % 3, wheels = [];
  for (const x of [hl - 0.95 - (kind === 'pickup' ? 0.3 : 0), -hl + 0.88 + (kind === 'pickup' ? 0.35 : 0)]) for (const z of [W * 0.82, -W * 0.82]) {
    const w0 = new THREE.Group(); w0.position.set(x, T.r, z); w0.rotation.x = Math.PI / 2;
    w0.add(carWheel(T.r, T.tw, style, wmats));
    bake(w0); const w = moving ? D(w0) : w0; g.add(w); wheels.push(w);
  }
  g.add(mesh(boxG(T.L * 0.8, 0.1, W * 1.3), smat(0x15161a, { roughness: 0.9 }), 0, T.yb - 0.02, 0, false));                 // underbody
  bake(g);
  return { g, wheels };
}

function buildTrucks(scene, anims) {
  const TRK = []; if (/[?&]debug\b/.test(location.search)) window.__TRK = TRK; // moving trucks (street cars keep their distance)
  const yardLock = { owner: null }; // only one vehicle moves through the yard / junction at a time
  // asphalt yard, lane lines, dock stripes
  const yard = new THREE.Group(); scene.add(yard);
  const x0 = X(-110), x1 = ROAD_X, z0 = Z(-250), z1 = YARD.wall; // north edge leaves room for the parking row along the top
  // the side road (two lanes, north–south)
  const rz0 = YARD.far - 22, rz1 = Z(698) + 8;
  const road = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(10, rz1 - rz0), 10), smat(0xffffff, { roughness: 0.95, map: asphaltTex() }));
  road.rotation.x = -Math.PI / 2; road.position.set(ROAD_X, -0.28, (rz0 + rz1) / 2); road.receiveShadow = true; yard.add(road);
  for (let z = rz0 + 2; z < rz1 - 2; z += 4) if (z < z0 - 1 || z > z1 + 1) yard.add(mesh(rbox(0.18, 0.02, 2, 0.01), smat(0xffd257), ROAD_X, -0.26, z, false));
  // employee parking in front of maintenance and the offices: two rows, nose to the building and to the aisle
  LOT_TREES.length = 0;
  const PX0 = X(772), SPOT = 2.9, NS = 10, rowA = YARD.wall - 2.6, rowB = YARD.wall - 13.4, aisle = YARD.wall - 8;
  // front lot laid out like the aerial photo (street on the east, the dock yard and gate on the west):
  //  row A nose to the building (cars at the west end, 3 accessible spaces, a planter by the entrance),
  //  a tree island in the middle with two spaces nosed into its north side, a column of spaces along the east edge,
  //  and the exit lane between the island and that column
  const ACC0 = 5, ACC1 = 8, EX = X(1003), lane0 = YARD.far;                                        // accessible: row A spaces 5–7; exit lane x
  const isl = [X(1003) - 3.1 - 15.9, X(1003) - 3.1, aisle - 3.4, lane0 + 3.7];                    // island: x0, x1, z0 (south edge), z1 (north edge)
  const NOTCH = [isl[0] + 2.9, isl[0] + 2.9 + 3 * SPOT], NZ = isl[2] - 2.3 - 4.5;                               // three spaces cut into the island's north side
  const COLX = X(1080) - 2.3, COLZ = [aisle - 2.0, aisle - 4.9, aisle - 7.8, aisle - 10.7];        // east column (nose east, to the grass)
  for (let i = 0; i <= ACC1; i++) yard.add(mesh(rbox(0.14, 0.02, 4.6, 0.01), smat(0xffffff), PX0 + i * SPOT, -0.26, rowA, false));
  yard.add(mesh(rbox(ACC1 * SPOT, 0.02, 0.14, 0.01), smat(0xffffff), PX0 + (ACC1 * SPOT) / 2, -0.26, rowA - 2.3, false));
  for (let k = 0; k <= 3; k++) yard.add(mesh(rbox(0.14, 0.02, 4.6, 0.01), smat(0xffffff), NOTCH[0] + k * SPOT, -0.26, NZ, false));
  for (let k = 0; k <= COLZ.length; k++) yard.add(mesh(rbox(4.6, 0.02, 0.14, 0.01), smat(0xffffff), COLX, -0.26, COLZ[0] + 1.45 - k * 2.9, false));
  { const cm = smat(0xc9ced8), gm = smat(0xffffff, { roughness: 1, map: grassTex() });
    const bed = (x0, x1, z0, z1) => { yard.add(mesh(rbox(x1 - x0, 0.18, z1 - z0, 0.08), cm, (x0 + x1) / 2, -0.2, (z0 + z1) / 2)); yard.add(mesh(rbox(x1 - x0 - 0.4, 0.2, z1 - z0 - 0.4, 0.06), gm, (x0 + x1) / 2, -0.18, (z0 + z1) / 2)); };
    const zN = NZ + 2.3 + 0.1;                                                                     // island: full depth either side of the notch, shallow behind it
    bed(isl[0], isl[1], zN, isl[2] + 0.0001 > zN ? isl[2] : isl[2]);
    bed(isl[0], NOTCH[0], isl[3], zN); bed(NOTCH[1], isl[1], isl[3], zN);
    for (const [x, z] of [[isl[0] + 1.6, isl[3] + 2.6], [isl[0] + 5.5, zN + 1.6], [isl[0] + 9.5, zN + 1.4], [isl[1] - 4.5, zN + 1.4], [isl[1] - 2.0, isl[3] + 2.4]]) LOT_TREES.push([x, z]);
    bed(PX0 + ACC1 * SPOT + 0.2, X(1080), rowA - 2.3, YARD.wall - 0.3);                            // planter by the office entrance
    LOT_TREES.push([PX0 + ACC1 * SPOT + 3.2, rowA - 0.2]);
    bed(X(737) + 0.9, PX0 - 0.1, aisle - 9.5, YARD.wall - 0.3); LOT_TREES.push([X(737) + 2.3, aisle - 7]); LOT_TREES.push([X(737) + 2.3, rowA - 1]); } // planter along the dock-yard wall, all the way to the building
  // parking row along the top of the truck yard (north of the lane)
  const NPX0 = X(100), NNS = Math.floor((X(1060) - X(100)) / SPOT), nRow = Z(-208);
  const NTREE = Math.round((isl[0] + 4 - NPX0) / SPOT);                                          // one space in the north row is a tree planter
  for (let i = 0; i <= NNS; i++) yard.add(mesh(rbox(0.14, 0.02, 4.6, 0.01), smat(0xffffff), NPX0 + i * SPOT, -0.26, nRow, false));
  { const x0 = NPX0 + NTREE * SPOT + 0.2, x1 = x0 + SPOT - 0.4;
    yard.add(mesh(rbox(x1 - x0, 0.18, 4.8, 0.08), smat(0xc9ced8), (x0 + x1) / 2, -0.2, nRow - 0.1));
    yard.add(mesh(rbox(x1 - x0 - 0.4, 0.2, 4.4, 0.06), smat(0xffffff, { roughness: 1, map: grassTex() }), (x0 + x1) / 2, -0.18, nRow - 0.1));
    LOT_TREES.push([(x0 + x1) / 2, nRow - 0.3]); }
  { const x0 = NPX0 + NNS * SPOT + 0.2, x1 = ROAD_X - 6.2, z0 = nRow - 2.5, z1 = nRow + 2.3;   // planter at the street end of the north row
    yard.add(mesh(rbox(x1 - x0, 0.18, z1 - z0, 0.08), smat(0xc9ced8), (x0 + x1) / 2, -0.2, (z0 + z1) / 2));
    yard.add(mesh(rbox(x1 - x0 - 0.4, 0.2, z1 - z0 - 0.4, 0.06), smat(0xffffff, { roughness: 1, map: grassTex() }), (x0 + x1) / 2, -0.18, (z0 + z1) / 2));
    LOT_TREES.push([(x0 + x1) / 2, (z0 + z1) / 2]); }
  yard.add(mesh(rbox(NNS * SPOT, 0.02, 0.14, 0.01), smat(0xffffff), NPX0 + (NNS * SPOT) / 2, -0.26, nRow + 2.3, false));
  yard.add(mesh(rbox(NNS * SPOT + 1, 0.3, 0.5, 0.08), smat(0xc9ced8), NPX0 + (NNS * SPOT) / 2, -0.12, nRow - 2.6)); // curb at the back
  // pallet yard on the west side: stacks of empty pallets (roll-up door left clear)
  for (const px of [-82, -59, -36, -13, 10]) for (let py = 445; py <= 693; py += 22) {
    if ((px < -36 && py < 555) || (px > -36 && py > 605)) continue;  // extra rows fill the back (south-west) corner; the lane to the roll-up door stays clear
    if ((px === -36 && py < 660) || (px === -59 && py < 610)) continue; // a clear aisle between the stacks along the wall and the outer rows
    const n = 5 + ((px * 7 + py * 3) % 9 + 9) % 9; // 5–13 pallets high
    for (let k = 0; k < n; k++) pallet(yard, X(px) + ((k * 13) % 3 - 1) * 0.03, -0.28 + k * 0.205, Z(py), k);
  }
  yard.add(mesh(rbox(NS * SPOT + 1, 0.3, 0.5, 0.08), smat(0xc9ced8), PX0 + (NS * SPOT) / 2, -0.12, YARD.wall - 0.6)); // curb at the building
  { const am = smat(0xffffff, { roughness: 0.95, map: asphaltTex() }), conc = smat(0xc9c5bc, { map: concreteTex(), roughness: 0.9 });
    const flat = (ax0, ax1, az0, az1, y) => { const m = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(ax1 - ax0, az1 - az0), 10), am); m.rotation.x = -Math.PI / 2; m.position.set((ax0 + ax1) / 2, y, (az0 + az1) / 2); m.receiveShadow = true; yard.add(m); };
    const wz = YARD.wall, wf = wz - WELL.flat, wr = wf - WELL.ramp, D2 = WELL.depth;
    flat(x0, WELL.x0, z0, z1, -0.28); flat(WELL.x1, x1, z0, z1, -0.28); flat(WELL.x0, WELL.x1, z0, wr, -0.28);
    flat(WELL.x0, WELL.x1, wf, z1, -0.28 - D2);                                                     // well floor
    const rl = Math.hypot(WELL.ramp, D2), rp = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(WELL.x1 - WELL.x0, rl), 10), am);
    rp.rotation.x = -Math.PI / 2 - Math.atan2(D2, WELL.ramp); rp.position.set((WELL.x0 + WELL.x1) / 2, -0.28 - D2 / 2, (wf + wr) / 2); rp.receiveShadow = true; yard.add(rp); // ramp down
    // retaining walls on both ends of the well, with yellow safety tops and a guard rail
    if (D2 > 0.05) for (const xw of [WELL.x0 - 0.25, WELL.x1 + 0.25]) {
      yard.add(mesh(boxG(0.5, D2 + 0.15, WELL.flat), conc, xw, -0.28 - D2 / 2 + 0.075, wz - WELL.flat / 2));
      const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.lineTo(WELL.ramp, 0); sh.lineTo(0, D2 + 0.15); sh.lineTo(0, 0);
      const wg = new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: false }); wg.rotateY(Math.PI / 2);
      const wedge = mesh(wg, conc, xw - 0.25, -0.28 - D2, wf); yard.add(wedge);
      yard.add(mesh(boxG(0.52, 0.06, WELL.flat), smat(C.yellow), xw, -0.1, wz - WELL.flat / 2, false));
      for (let zz = wz - 1; zz > wf; zz -= 2.5) yard.add(mesh(boxG(0.08, 1.0, 0.08), smat(C.yellow), xw, 0.35, zz));
      yard.add(mesh(boxG(0.08, 0.08, WELL.flat - 1), smat(C.yellow), xw, 0.85, wz - WELL.flat / 2 - 0.5));
    }
    // trench drain along the bottom of the well
    if (D2 > 0.05) yard.add(mesh(boxG(WELL.x1 - WELL.x0, 0.02, 0.4), smat(0x2a2d31, { metalness: 0.6 }), (WELL.x0 + WELL.x1) / 2, -0.27 - D2, wf + 1.0)); }
  // dead end on the left: curb and bollards
  // asphalt continues down the west side of the building
  { const wx0 = X(-110), wx1 = X(35) - 0.3, wz0 = YARD.wall - 0.01, wz1 = Z(707);
    const wa = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(wx1 - wx0, wz1 - wz0), 10), smat(0xffffff, { roughness: 0.95, map: asphaltTex() }));
    wa.rotation.x = -Math.PI / 2; wa.position.set((wx0 + wx1) / 2, -0.28, (wz0 + wz1) / 2); wa.receiveShadow = true; yard.add(wa); }
  // trash dumpsters in the corner of the lot
  for (const dz of [Z(-186), Z(-144)]) {
    const dx = X(-82);
    yard.add(mesh(rbox(2.8, 2.0, 3.8, 0.15), smat(C.blue), dx, 0.73, dz));
    yard.add(mesh(rbox(3.0, 0.16, 4.0, 0.06), smat(C.frame), dx, 1.8, dz));
    for (const ox of [-1.1, 1.1]) for (const oz of [-1.5, 1.5]) yard.add(mesh(cylG(0.18, 0.15, 10), smat(C.frame), dx + ox, -0.1, dz + oz));
  }
  // trailer drop lot on the west side: empty trailers parked nose-in on their landing gear, and the yard tractor that moves them
  [[-48, 0x1f8f4e], [-13, C.blue], [22, 0x2a2d31]].forEach(([px, col], k) => { const t = truck(yard, col + k, false, false); t.g.rotation.y = Math.PI / 2; t.g.position.set(X(px), -0.27, Z(-60)); });
  { const yt = new THREE.Group(); yt.position.set(X(-80), -0.27, Z(-60)); yt.rotation.y = -Math.PI / 2; yard.add(yt); // yard tractor (single-seat cab, lift fifth wheel)
    yt.add(mesh(boxG(4.2, 0.35, 1.2), smat(0x2a2d31), 0, 0.8, 0)); yt.add(mesh(rbox(1.6, 1.9, 2.2, 0.1), smat(0xf0a020, { roughness: 0.4, metalness: 0.2 }), 1.3, 0.9, 0));
    yt.add(mesh(boxG(0.04, 0.8, 1.9), smat(0x1c2530, { roughness: 0.05, metalness: 0.4 }), 2.11, 2.2, 0, false)); yt.add(mesh(boxG(1.6, 0.08, 0.04), smat(0x1c2530, { roughness: 0.05 }), 1.3, 2.3, 1.11, false));
    yt.add(mesh(boxG(1.5, 0.15, 1.5), smat(0x8e959e, { metalness: 0.6 }), -1.1, 1.05, 0)); yt.add(mesh(cylG(0.1, 1.8, 10), smat(0xd6dbe1, { metalness: 0.9 }), 0.6, 2.3, 0.9));
    for (const [x, z] of [[1.4, 0.75], [1.4, -0.75], [-1.2, 0.75], [-1.2, -0.75]]) yt.add(mesh(cylG(0.5, 0.35, 18), smat(0x1b1d20), x, 0.5, z).rotateX(Math.PI / 2));
    yt.add(mesh(cylG(0.11, 0.18, 10), new THREE.MeshStandardMaterial({ color: C.amber, emissive: 0xff8a00, emissiveIntensity: 0.8 }), 1.3, 2.95, 0, false)); }
  // trash enclosure around the dumpsters: split-face block walls on three sides, steel gates on the open side
  { const cmu = canvasTex('cmu', 128, (x, S, r) => { grain(x, S, r, [176, 170, 160], 14); x.strokeStyle = 'rgba(90,86,80,0.8)'; x.lineWidth = 2; for (let row = 0; row < 4; row++) { const y = row * 32; x.beginPath(); x.moveTo(0, y); x.lineTo(S, y); x.stroke(); for (let c = 0; c < 2; c++) { const xx = c * 64 + (row % 2) * 32; x.beginPath(); x.moveTo(xx, y); x.lineTo(xx, y + 32); x.stroke(); } } });
    const bm = smat(0xffffff, { map: cmu, roughness: 0.95 }), dx = X(-82), za = Z(-186) - 2.6, zb = Z(-144) + 2.6, xa = dx - 2.1, xb = dx + 2.1, hh = 2.4;
    const wallB = (w, d, x, z) => { const geo = new THREE.BoxGeometry(w, hh, d); const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(w, d) / 1.6, uv.getY(i) * hh / 0.8); yard.add(mesh(geo, bm, x, -0.27 + hh / 2, z)); };
    wallB(xb - xa + 0.4, 0.4, dx, za); wallB(xb - xa + 0.4, 0.4, dx, zb); wallB(0.4, zb - za, xa, (za + zb) / 2);
    for (const z of [za, zb]) yard.add(mesh(boxG(xb - xa + 0.5, 0.1, 0.5), smat(0xbdb8ae), dx, -0.27 + hh + 0.05, z));
    for (const [z, ry] of [[za + 1.9, 0.6], [zb - 1.9, -0.6]]) { const gt = mesh(boxG(0.08, hh - 0.3, 3.8), smat(0x3a404b, { metalness: 0.5, roughness: 0.4 }), xb + 0.1 + Math.sin(ry) * 1.9, -0.27 + 0.15 + (hh - 0.3) / 2, z + (1 - Math.cos(ry)) * (ry > 0 ? -1.9 : 1.9)); gt.rotation.y = ry; yard.add(gt); } }
  // grass island between the parking lot and the street (narrows the lot entrance), with the company sign
  { const cx0 = X(1080), cx1 = ROAD_X - 5.1, cz0 = Z(-100), cz1 = YARD.wall;
    yard.add(mesh(rbox(cx1 - cx0 + 0.3, 0.16, cz1 - cz0 + 0.3, 0.06), smat(0xc9ced8), (cx0 + cx1) / 2, -0.22, (cz0 + cz1) / 2)); // curb
    yard.add(mesh(rbox(cx1 - cx0, 0.18, cz1 - cz0, 0.06), smat(0xffffff, { roughness: 1, map: grassTex() }), (cx0 + cx1) / 2, -0.19, (cz0 + cz1) / 2));
    { const ex1 = cx1, ez0 = aisle - 10.7 - 1.45;                                                    // ends in line with the end of the last parking space                                                      // planter carried on past the end of the island, beside the last parking space
      yard.add(mesh(rbox(ex1 - cx0 + 0.3, 0.16, cz0 - ez0 + 0.3, 0.06), smat(0xc9ced8), (cx0 + ex1) / 2, -0.22, (ez0 + cz0) / 2));
      yard.add(mesh(rbox(ex1 - cx0, 0.18, cz0 - ez0 + 0.2, 0.06), smat(0xffffff, { roughness: 1, map: grassTex() }), (cx0 + ex1) / 2, -0.19, (ez0 + cz0) / 2));
      LOT_TREES.push([cx0 + 2.4, ez0 + 1.6]); }
    ISLAND.push(cx0, cx1, cz0, cz1); }
  for (let k = 1; k <= 13; k++) { const px = 186 + ((12 - k) * (620 - 186)) / 11 + (620 - 186) / 22; const st = mesh(rbox(0.16, 0.02, TRAILER - 1, 0.01), smat(0xffffff), X(px), -0.26 - WELL.depth, YARD.wall - (TRAILER - 1) / 2, false); yard.add(st); }
  bake(yard);
  // parked cars (one spot in row A is left open for the car that comes and goes)
  const CAR_COLORS = [0xf2f2f0, 0x1a1c20, 0xa9aeb5, 0x5d636b, 0x1f3354, 0x8e1c1f, 0xe8e6e0, 0x2c3a2e, 0x6e2230, 0xc7c9cc, 0x0f1012, 0x34507a];
  let ci = 0;
  const parked = new THREE.Group(); scene.add(parked); OFFICE.spots.length = 0;
  const park = (x, z, rot, kind) => { const col = CAR_COLORS[ci++ % CAR_COLORS.length], c = car(parked, col); c.g.position.set(x, -0.27, z); c.g.rotation.y = rot;
    OFFICE.spots.push({ x, z, kind, col, rot, need: 0, arrived: 0, delay: 0 }); };
  for (let i = 0; i < ACC0; i++) if (i > 2) park(PX0 + (i + 0.5) * SPOT, rowA, -Math.PI / 2, 'A');  // row A: nose south, to the building (space 2 is the visitor's)
  for (let k = 0; k < 3; k++) park(NOTCH[0] + (k + 0.5) * SPOT, NZ, -Math.PI / 2, 'B');            // the two spaces in the island: nose south
  COLZ.forEach((z, k) => { if (k !== 2) park(COLX, z, 0, 'C'); });                                 // east column: nose east
  bake(parked);
  // north row: the warehouse crew's cars (their own group, so it can be swapped for cars that drive off between shifts)
  const crewCars = new THREE.Group(); scene.add(crewCars); SHIFT.spots.length = 0;
  for (let i = 0; i < NNS; i++) {
    if ((i * 5 + 2) % 7 === 0 || (i * 3) % 11 === 4 || i === NTREE) continue; // some open spots; the tree planter
    const col = CAR_COLORS[ci++ % CAR_COLORS.length], c = car(crewCars, col);
    c.g.position.set(NPX0 + (i + 0.5) * SPOT, -0.27, nRow); c.g.rotation.y = Math.PI / 2; // nose north, away from the lane
    SHIFT.spots.push({ x: NPX0 + (i + 0.5) * SPOT, z: nRow, col, rot: Math.PI / 2, need: 0, arrived: 0, delay: 0 });
  }
  bake(crewCars);
  // going home: each car waits for its riders, pulls out and drives off to the street; the cars leave spaced out, trucks wait until they are all out
  { const NB = ROAD_X + 2.2, nEnd = YARD.far - 16, lane = YARD.far, xe = EX, tan = new THREE.Vector3(), all = [];
    const ln = (ax, az, bx, bz) => new THREE.LineCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(bx, 0, bz));
    const bz = (ax, az, cx, cz, bx, bzz) => new THREE.QuadraticBezierCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(cx, 0, cz), new THREE.Vector3(bx, 0, bzz));
    const toStreet = [{ c: bz(NB - 6, lane, NB, lane, NB, lane - 6), v: 3.5 }, { c: ln(NB, lane - 6, NB, nEnd), v: 7 }];   // left onto the street, north
    const crewRoute = (sp) => [{ c: bz(sp.x, sp.z, sp.x, lane, sp.x - 4.5, lane), v: 1.6, rev: true },                     // north row: back out, ending pointed east
      { c: ln(sp.x - 4.5, lane, NB - 6, lane), v: 6 }, ...toStreet];
    const north = [{ c: ln(xe, aisle - 4, xe, lane + 4), v: 4 }, { c: bz(xe, lane + 4, xe, lane, xe + 5, lane), v: 3 }, { c: ln(xe + 5, lane, NB - 6, lane), v: 5 }, ...toStreet]; // up the exit lane, right onto the lane, out
    const officeRoute = (sp) => sp.kind === 'A'
      ? [{ c: bz(sp.x, sp.z, sp.x, aisle, sp.x - 4, aisle), v: 1.6, rev: true }, { c: ln(sp.x - 4, aisle, xe - 4, aisle), v: 4 }, { c: bz(xe - 4, aisle, xe, aisle, xe, aisle - 4), v: 3 }, ...north]
      : sp.kind === 'B'
      ? [{ c: bz(sp.x, sp.z, sp.x, lane, sp.x - 4, lane), v: 1.6, rev: true }, { c: ln(sp.x - 4, lane, NB - 6, lane), v: 5 }, ...toStreet] // island spaces: back out into the lane
      : [{ c: bz(sp.x, sp.z, xe + 1, sp.z, xe + 1, sp.z + 3), v: 1.4, rev: true }, { c: ln(xe + 1, sp.z + 3, xe + 1, lane + 4), v: 3 }, { c: bz(xe + 1, lane + 4, xe + 1, lane, xe + 6, lane), v: 3 }, { c: ln(xe + 6, lane, NB - 6, lane), v: 5 }, ...toStreet];
    const inLot = (o) => o.state === 'drive' && o.si < o.segs.length - 2;
    const SB = ROAD_X - 2.2, inStart = [{ c: ln(SB, nEnd, SB, lane - 7), v: 7 }, { c: bz(SB, lane - 7, SB, lane, SB - 7, lane), v: 3.5 }]; // down the street, right into the lot
    const crewIn = (sp) => [...inStart, { c: ln(SB - 7, lane, sp.x + 4.5, lane), v: 6 }, { c: bz(sp.x + 4.5, lane, sp.x, lane, sp.x, sp.z), v: 2 }]; // along the lane, right into the space
    const officeIn = (sp) => sp.kind === 'B' ? [...inStart, { c: ln(SB - 7, lane, sp.x + 4.5, lane), v: 5 }, { c: bz(sp.x + 4.5, lane, sp.x, lane, sp.x, sp.z), v: 2 }] // island spaces: off the lane, left in
      : [...inStart, { c: ln(SB - 7, lane, xe + 5, lane), v: 5 }, { c: bz(xe + 5, lane, xe, lane, xe, lane + 4), v: 3 },                     // left into the exit lane, heading south
        ...(sp.kind === 'C' ? [{ c: ln(xe, lane + 4, xe, sp.z - 4), v: 3 }, { c: bz(xe, sp.z - 4, xe, sp.z, xe + 4, sp.z), v: 2 }, { c: ln(xe + 4, sp.z, sp.x, sp.z), v: 1.5 }] // east column: left into the space
          : [{ c: ln(xe, lane + 4, xe, aisle - 4), v: 3.5 }, { c: bz(xe, aisle - 4, xe, aisle, xe - 4, aisle), v: 3 }, { c: ln(xe - 4, aisle, sp.x + 4, aisle), v: 4 }, { c: bz(sp.x + 4, aisle, sp.x, aisle, sp.x, sp.z), v: 2 }])]; // row A: along the aisle, left in
    const freeCar = (g) => g.traverse((o) => { if (o.isMesh && o.userData.merged) { o.geometry.dispose(); if (o.material.vertexColors) o.material.dispose(); } }); // its own merged parts only (shared ones stay)
    const fleetFor = (G, baked, route, inRoute, strict) => {
      let cars = null, clock = 0;
      const clear = () => { if (cars) for (const sc of cars) { baked.parent.remove(sc.c.g); VEHICLES.delete(sc.c.g); freeCar(sc.c.g); all.splice(all.indexOf(sc), 1); } cars = null; if (yardLock.owner === 'crew' && !all.some(inLot)) yardLock.owner = null; };
      anims.push((t, dt) => {
        if (!G.off) { if (cars) clear(); baked.visible = true; return; }
        if (G.mode === 'arrive') {                                                         // next shift: cars come in off the street one after another and park
          if (!cars || !cars.arr) { if (cars) clear(); baked.visible = false; clock = 0; G.carsIn = false;
            cars = G.spots.slice().sort((p, q) => p.x - q.x).map((sp, i) => { const c = car(baked.parent, sp.col); c.g.visible = false; sp.carIn = false;   // farthest space first
              const segs = inRoute(sp);
              segs.forEach((x) => (x.len = x.c.getLength())); const sc = { c, sp, segs, state: 'queued', si: 0, s: 0, delay: i * 4 }; all.push(sc); VEHICLES.add(c.g); return sc; });
            cars.arr = true; }
          if (EMERG.mode) return;
          clock += dt;
          cars.forEach((sc, i) => {
            if (sc.state === 'queued') { const prev = cars[i - 1];
              if (clock < sc.delay || (prev && (prev.state === 'queued' || (prev.state === 'drive' && (strict || prev.si < 2)))) || (yardLock.owner && yardLock.owner !== 'crew')) return; // office cars: one at a time
              yardLock.owner = 'crew'; sc.state = 'drive'; sc.c.g.visible = true; }
            if (sc.state !== 'drive') return;
            const g = sc.segs[sc.si]; sc.s += g.v * dt;
            const u = Math.min(1, sc.s / g.len), p = g.c.getPointAt(u); g.c.getTangentAt(u, tan);
            sc.c.g.position.set(p.x, -0.27, p.z); sc.c.g.rotation.y = -Math.atan2(tan.z, tan.x);
            if (u >= 1) { sc.si++; sc.s = 0; if (sc.si >= sc.segs.length) { sc.state = 'in'; sc.sp.carIn = true; if (yardLock.owner === 'crew' && !cars.some((q) => q.state === 'drive')) yardLock.owner = null; } } // parked: trucks may move until the next car goes
          });
          if (!G.carsIn && cars.every((o) => o.state === 'in')) { G.carsIn = true; if (yardLock.owner === 'crew') yardLock.owner = null; }
          return;
        }
        if (G.mode === 'gone' && !cars) { baked.visible = false; return; }
        if (!cars || cars.arr) { if (cars) clear(); baked.visible = false; clock = 0;                                     // swap the baked cars for ones that can move
          cars = G.spots.map((sp) => { const c = car(baked.parent, sp.col); c.g.position.set(sp.x, -0.27, sp.z); c.g.rotation.y = sp.rot;
            const segs = route(sp); segs.forEach((x) => (x.len = x.c.getLength())); const sc = { c, sp, segs, state: 'parked', si: 0, s: 0 }; all.push(sc); VEHICLES.add(c.g); return sc; }); }
        if (EMERG.mode) return;
        clock += dt;
        for (const sc of cars) {
          if (sc.state === 'parked' && sc.sp.arrived >= sc.sp.need && clock > sc.sp.delay) sc.state = 'ready';
          if (sc.state === 'ready') {
            if (yardLock.owner && yardLock.owner !== 'crew') continue;
            const x = sc.c.g.position.x, z = sc.sp.z;
            if (all.some((o) => o !== sc && inLot(o) && Math.abs(o.sp.z - z) < 12 && (o.c.g.position.x < x + 8 || (o.si === 0 && o.c.g.position.x < x + 30)))) continue;
            yardLock.owner = 'crew'; sc.state = 'drive'; }
          if (sc.state !== 'drive') continue;
          const g = sc.segs[sc.si]; sc.s += g.v * dt;
          const u = Math.min(1, sc.s / g.len), p = g.c.getPointAt(u); g.c.getTangentAt(u, tan); if (g.rev) tan.multiplyScalar(-1);
          sc.c.g.position.set(p.x, -0.27, p.z); sc.c.g.rotation.y = -Math.atan2(tan.z, tan.x);
          if (u >= 1) { sc.si++; sc.s = 0;
            if (sc.si >= sc.segs.length) { sc.state = 'gone'; sc.c.g.visible = false; }
            if (!all.some(inLot) && yardLock.owner === 'crew') yardLock.owner = null; }         // all out on the street: trucks can move again
        }
      });
    };
    fleetFor(SHIFT, crewCars, crewRoute, crewIn, false); fleetFor(OFFICE, parked, officeRoute, officeIn, true);
  }

  {
    const c = car(scene, 0x2fc28a, true), tan = new THREE.Vector3();
    const SB = ROAD_X - 2.2, NB = ROAD_X + 2.2, spotX = PX0 + 2.5 * SPOT;
    const ln = (ax, az, bx, bz) => new THREE.LineCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(bx, 0, bz));
    const bz = (ax, az, cx, cz, bx, bzz) => new THREE.QuadraticBezierCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(cx, 0, cz), new THREE.Vector3(bx, 0, bzz));
    const xe = EX, nEnd = YARD.far - 16; // in and out by the exit lane between the island and the east column
    const segs = [
      { wait: 6, hidden: true },
      { lock: 'get' },
      { c: ln(SB, nEnd, SB, YARD.far - 6), v: 7 },
      { c: bz(SB, YARD.far - 6, SB, YARD.far, SB - 6, YARD.far), v: 3.5 },     // right onto the far lane
      { c: ln(SB - 6, YARD.far, xe + 5, YARD.far), v: 5 },
      { c: bz(xe + 5, YARD.far, xe, YARD.far, xe, YARD.far + 5), v: 3 },        // left into the lot
      { c: ln(xe, YARD.far + 5, xe, aisle - 4), v: 4 },
      { c: bz(xe, aisle - 4, xe, aisle, xe - 4, aisle), v: 3 },
      { lock: 'free' },
      { c: ln(xe - 4, aisle, spotX + 4, aisle), v: 4 },
      { c: bz(spotX + 4, aisle, spotX, aisle, spotX, rowA), v: 2 },     // pull into the spot, nose to the building
      { wait: 22 },
      { c: bz(spotX, rowA, spotX, aisle, spotX - 4, aisle), v: 1.6, rev: true }, // back out, ending pointed east
      { c: ln(spotX - 4, aisle, xe - 4, aisle), v: 4 },
      { lock: 'get' },
      { c: bz(xe - 4, aisle, xe, aisle, xe, aisle - 4), v: 3 },
      { c: ln(xe, aisle - 4, xe, YARD.near + 4), v: 4 },
      { c: bz(xe, YARD.near + 4, xe, YARD.near, xe + 5, YARD.near), v: 3 },   // right onto the near lane
      { c: ln(xe + 5, YARD.near, NB - 6, YARD.near), v: 5 },
      { c: bz(NB - 6, YARD.near, NB, YARD.near, NB, YARD.near - 6), v: 3.5 },  // left onto the street, north
      { c: ln(NB, YARD.near - 6, NB, nEnd), v: 7 },
      { lock: 'free' },
    ];
    segs.forEach((x) => { if (x.c) x.len = x.c.getLength(); });
    let si = 0, s = 0;
    anims.push((t, dt) => { if (EMERG.mode) return; // stopped for a drill
      const g = segs[si];
      if (si === 0 && OFFICE.off) { c.g.visible = false; return; }                       // visitors come in office hours only
      if (g.lock) { if (g.lock === 'get') { if (yardLock.owner && yardLock.owner !== c) return; yardLock.owner = c; } else if (yardLock.owner === c) yardLock.owner = null; si = (si + 1) % segs.length; s = 0; return; }
      if (g.wait !== undefined) { c.g.visible = !g.hidden; s += dt; if (s >= g.wait) { si = (si + 1) % segs.length; s = 0; } return; }
      c.g.visible = true;
      s += g.v * dt;
      const u = Math.min(1, s / g.len), p = g.c.getPointAt(u); g.c.getTangentAt(u, tan);
      if (g.rev) tan.multiplyScalar(-1);
      c.g.position.set(p.x, -0.27, p.z); c.g.rotation.y = -Math.atan2(tan.z, tan.x);
      c.wheels.forEach((w) => (w.rotation.y += (g.rev ? -1 : 1) * dt * g.v * 2.5));
      if (u >= 1) { si = (si + 1) % segs.length; s = 0; }
    });
  }

  // trailers already at the docks (no tractor)
  for (const k of [12, 11, 2]) {
    const t = truck(scene, C.red, false);
    t.g.position.set(doorX(k), -0.27 - WELL.depth, YARD.wall - 0.35 - TRAILER / 2);
    t.g.rotation.y = Math.PI / 2;
  }
  // two trucks taking turns at the free doors
  const agents = [
    { doors: [8, 10], color: C.blue, delay: 0 },   // the trucks use doors that aren't next to each other
    { doors: [3, 4], color: C.red, delay: 30 },
    { doors: ['R'], color: 0x1f8f4e, delay: 14, flat: true }, // flatbed with pallets of sheets: backs up the ramp, is unloaded, leaves empty
  ];
  // yard traffic control: only one truck moves in the yard / at the road junction at a time
  agents.forEach((a) => {
    const tk = truck(scene, a.color, true, false, !!a.flat); VEHICLES.add(tk.g);
    const drv = person(tk.g, { skin: SKINS[a.color % SKINS.length], hat: 0x2a2d31, vest: 0xc6e03a }); drv.g.position.set(TRAILER / 2 + 1.0, 0, 1.9); drv.g.rotation.y = Math.PI; drv.g.visible = false; // the driver waits beside the cab while loading
    const clip = mesh(boxG(0.03, 0.4, 0.3), smat(0x6b4f2a), 0.33, 0.25, -0.33); clip.rotation.z = 0.5; drv.up.add(clip);
    tk.g.visible = false; TRK.push(tk.g);
    let segs = [], si = 0, s = 0, di = 0, hold = a.delay;
    const tan = new THREE.Vector3();
    const line = (ax, az, bx, bz) => new THREE.LineCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(bx, 0, bz));
    const plan = () => {
      const door = a.doors[di % a.doors.length], ramp = door === 'R'; a.door = door;
      const xd = ramp ? X(RAMP.x) : doorX(door);
      const fromNorth = di % 2 === 0, toNorth = (di + (a.color === C.red ? 1 : 0)) % 3 !== 0; di++;
      const dock = ramp ? Z(296) - TRAILER / 2 : YARD.wall - 0.35 - TRAILER / 2, turnX = xd - 15; // ramp: back up the ramp and right into the plant down the drive-in aisle, to be unloaded inside
      const SB = ROAD_X - 2.2, NB = ROAD_X + 2.2, northEnd = YARD.far - 16, southEnd = Z(698) + 6;
      const bez = (ax, az, cx, cz, bx, bz) => new THREE.QuadraticBezierCurve3(new THREE.Vector3(ax, 0, az), new THREE.Vector3(cx, 0, cz), new THREE.Vector3(bx, 0, bz));
      // arriving trucks only drive in (appear at the street end) once the yard is clear, so they never queue on the short street
      const arrive = fromNorth
        ? [{ lock: 'get' }, { c: line(SB, northEnd, SB, YARD.far - 7), v: 6 }, { c: bez(SB, YARD.far - 7, SB, YARD.far, SB - 7, YARD.far), v: 3.5 }]   // southbound, turn right into the yard
        : [{ lock: 'get' }, { c: line(NB, southEnd, NB, YARD.far + 6), v: 7 }, { c: bez(NB, YARD.far + 6, NB, YARD.far, NB - 9, YARD.far), v: 3.5 }];  // northbound, turn left into the yard
      // leaving trucks free the yard once they are well clear of the junction
      const leave = toNorth
        ? [{ c: bez(NB - 9, YARD.near, NB, YARD.near, NB, YARD.near - 7), v: 3.5 }, { c: line(NB, YARD.near - 7, NB, northEnd), v: 7 }, { lock: 'free' }] // turn left, head north
        : [{ c: bez(SB - 7, YARD.near, SB, YARD.near, SB, YARD.near + 7), v: 3.5 }, { c: line(SB, YARD.near + 7, SB, YARD.near + 35), v: 7 }, { lock: 'free' }, { c: line(SB, YARD.near + 35, SB, southEnd), v: 7 }]; // turn right, head south
      segs = [
        ...arrive,
        { c: line(arrive[arrive.length - 1].c.v2.x, YARD.far, turnX, YARD.far), v: 7 },                            // along the far lane (heading west)
        { wait: 1.0 },
        { c: new THREE.QuadraticBezierCurve3(new THREE.Vector3(turnX, 0, YARD.far), new THREE.Vector3(xd, 0, YARD.far), new THREE.Vector3(xd, 0, dock)), v: 2.6, rev: true }, // back into the door
        { lock: 'free' },                                                                             // backed in: the yard is free while loading
        { wait: 12, docked: true },                                                                   // loading
        { lock: 'get' },                                                                              // wait for a clear yard to pull out
        ...(ramp
          ? [{ c: line(xd, dock, xd, YARD.near + 4), v: 2.6 }, { c: bez(xd, YARD.near + 4, xd, YARD.near, xd + 8, YARD.near), v: 3 }] // straight down the ramp, then east (clears the yard wall)
          : [{ c: bez(xd, dock, xd, YARD.near, xd + 15, YARD.near), v: 3.2 }]),                                                  // pull out, turn east
        { c: line(ramp ? xd + 8 : xd + 15, YARD.near, leave[0].c.v0.x, YARD.near), v: 7 },                          // back out to the road (the yard is a dead end on the left)
        ...leave,
        { wait: 4, hidden: true },
      ];
      segs.forEach((g) => { if (g.c) g.len = g.c.getLength(); });
      si = 0; s = 0;
      if (tk.load) tk.load.visible = true; // arrives loaded
    };
    plan();
    anims.push((t, dt) => { if (EMERG.mode) return; // stopped for a drill
      if (hold > 0) { hold -= dt; return; }
      let g = segs[si];
      if (si === 0 && SHIFT.off && !SHIFT.gap) { tk.g.visible = false; return; }          // plant closed: no deliveries or pickups until the next shift
      if (si === 0) tk.g.visible = false;                                                  // waiting to come in: off the map until it is moving
      if (g.lock) {
        if (g.lock === 'get') { if (yardLock.owner && yardLock.owner !== a) return; yardLock.owner = a; }
        else if (yardLock.owner === a) yardLock.owner = null;
        si++; s = 0; if (si >= segs.length) plan();
        return;
      }
      const dk = DOCKS.get(a.door);
      if (dk) { if (g.docked || (g.rev && s / g.len > (a.door === 'R' ? 0.02 : 0.55))) { dk.target = 1; a.atDock = true; } else if (a.atDock && g.c && !g.rev && (a.door === 'R' ? tk.g.position.z + TRAILER / 2 + 1 < YARD.wall - 1 : s / g.len > 0.05)) { dk.target = 0; a.atDock = false; } /* the ramp door waits until the whole truck is out */ }
      drv.g.visible = !!g.docked;
      if (drv.g.visible) { drv.up.rotation.y = Math.sin(t * 0.4) * 0.5; drv.armR.rotation.z = 0.5; drv.elR.rotation.z = 1.2; }
      if (g.wait !== undefined) {
        tk.g.visible = !g.hidden;
        s += dt;
        if (g.docked && tk.load && s > g.wait * 0.5) tk.load.visible = false; // unloaded by the forklifts: leaves empty
        if (s >= g.wait) { si++; s = 0; if (si >= segs.length) plan(); }
        tk.lm.emissiveIntensity = g.docked ? 0.2 : 0.6 + 0.6 * Math.max(0, Math.sin(t * 6));
        return;
      }
      tk.g.visible = true;
      s += g.v * dt;
      const u = Math.min(1, s / g.len);
      const p = g.c.getPointAt(u); g.c.getTangentAt(u, tan);
      if (g.rev) tan.multiplyScalar(-1);
      const onRamp = Math.abs(p.x - X(RAMP.x)) < 4 && p.z > YARD.wall - RAMP.len - 4 ? Math.min(1, Math.max(0, (p.z - (YARD.wall - RAMP.len - 4)) / (RAMP.len + 4))) : 0;
      const hd = TRAILER / 2, fx = Math.cos(tk.g.rotation.y), fz = -Math.sin(tk.g.rotation.y), dirS = g.rev ? -1 : 1;
      const hr = wellY(p.x - fx * hd, p.z - fz * hd), hf = wellY(p.x + fx * (hd + CAB), p.z + fz * (hd + CAB)); // truck well: rear and front heights
      tk.g.position.set(p.x, -0.27 + onRamp * 0.27 + (hr + hf) / 2, p.z); tk.g.rotation.z = Math.atan2(hf - hr, TRAILER + CAB);
      tk.g.rotation.y = -Math.atan2(tan.z, tan.x);
      tk.wheels.forEach((w) => (w.rotation.y += (g.rev ? -1 : 1) * dt * g.v * 2));
      tk.lm.emissiveIntensity = g.rev ? 0.6 + 0.6 * Math.max(0, Math.sin(t * 9)) : 0.8;
      if (u >= 1) { si++; s = 0; if (si >= segs.length) plan(); }
    });
  });
  // ---- site details: light poles, wheel stops, accessible spot, hydrant, fence, trash bins ----
  { const ext = new THREE.Group(); scene.add(ext);
    const conc = smat(0xc9c5bc, { map: concreteTex(), roughness: 0.9 }), pole = smat(0x5d636b, { metalness: 0.6, roughness: 0.4 });
    const lamp = smat(0xfff6dd, { emissive: 0xfff2cc, emissiveIntensity: 0.9 });
    NIGHT.lamps.length = 0; NIGHT.lampM = lamp;
    const lightPole = (x, z, arms = 2) => {
      for (let k = 0; k < arms; k++) NIGHT.lamps.push([x + (k ? -1.5 : 1.5), z]);
      ext.add(mesh(cylG(0.35, 0.8, 16), conc, x, -0.27 + 0.4, z));
      ext.add(mesh(cylG(0.1, 8.5, 10), pole, x, -0.27 + 0.8 + 4.25, z));
      for (let k = 0; k < arms; k++) { const s2 = k ? -1 : 1; ext.add(mesh(boxG(1.4, 0.08, 0.08), pole, x + s2 * 0.7, 8.95, z)); ext.add(mesh(boxG(0.8, 0.2, 0.5), smat(0x2a2d31, { metalness: 0.4 }), x + s2 * 1.5, 8.85, z)); ext.add(mesh(boxG(0.7, 0.02, 0.42), lamp, x + s2 * 1.5, 8.74, z, false)); }
    };
    for (const x of [isl[0] + 7.5, isl[1] - 2.2]) lightPole(x, isl[2] - 1.6, 2);                 // on the tree island, out of the drive aisles
    for (let i = 2; i < NNS; i += 6) lightPole(NPX0 + i * SPOT, nRow - 2.9, 1);
    // wheel stops in every parking spot
    for (let i = 0; i < ACC1; i++) ext.add(mesh(boxG(1.6, 0.14, 0.22), conc, PX0 + (i + 0.5) * SPOT, -0.2, rowA + 1.95));
    for (let k = 0; k < 3; k++) ext.add(mesh(boxG(1.6, 0.14, 0.22), conc, NOTCH[0] + (k + 0.5) * SPOT, -0.2, NZ + 1.95));
    for (const z of COLZ) ext.add(mesh(boxG(0.22, 0.14, 1.6), conc, COLX + 1.95, -0.2, z));
    for (let i = 0; i < NNS; i++) if (i !== NTREE) ext.add(mesh(boxG(1.6, 0.14, 0.22), conc, NPX0 + (i + 0.5) * SPOT, -0.2, nRow - 1.95));
    // three accessible spaces in row A by the office entrance (blue, with the hatched loading aisle in the middle)
    for (let i = ACC0; i < ACC1; i++) { const ax = PX0 + (i + 0.5) * SPOT;
      const p = new THREE.Mesh(new THREE.PlaneGeometry(SPOT - 0.3, 4.4), smat(0x1f5fbf)); p.rotation.x = -Math.PI / 2; p.position.set(ax, -0.255, rowA); ext.add(p);
      if (i === ACC0 + 1) { for (let k = 0; k < 6; k++) { const h = mesh(boxG(0.1, 0.02, 1.4), smat(0xffffff), ax - 1.0 + k * 0.4, -0.25, rowA, false); h.rotation.y = 0.6; ext.add(h); } continue; }
      const c = new THREE.Mesh(new THREE.CircleGeometry(0.6, 24), smat(0xffffff)); c.rotation.x = -Math.PI / 2; c.position.set(ax, -0.25, rowA - 0.6); ext.add(c);
      ext.add(mesh(cylG(0.05, 2.6, 8), pole, ax, -0.27 + 1.3, rowA + 2.5)); ext.add(mesh(boxG(0.6, 0.6, 0.04), smat(0x1f5fbf), ax, 2.2, rowA + 2.47)); }
    // fire hydrant on the grass by the street; trash and recycle bins by the entrance
    { const hx = ROAD_X - 6.2, hz = Z(420), red = smat(0xc8302e, { roughness: 0.4, metalness: 0.2 });
      ext.add(mesh(cylG(0.25, 0.9, 16), red, hx, -0.27 + 0.45, hz)); ext.add(mesh(new THREE.SphereGeometry(0.27, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), red, hx, 0.63 - 0.27 + 0.02, hz));
      for (const r of [0, Math.PI / 2, Math.PI]) { const n = mesh(cylG(0.09, 0.2, 10), red, hx + Math.cos(r) * 0.3, 0.6 - 0.27, hz + Math.sin(r) * 0.3); n.rotation.z = Math.PI / 2; n.rotation.y = -r; ext.add(n); } }
    for (const [k, col] of [[0, 0x2a2d31], [1, 0x1f5fbf]]) ext.add(mesh(cylG(0.4, 1.1, 16), smat(col, { roughness: 0.6 }), X(1090) + k * 1.0, -0.27 + 0.55, Z(70)));
    // north edge of the lot: the neighbour's building wall (fence material kept for the yard gate)
    { const ft = canvasTex('fence', 64, (x, S) => { x.clearRect(0, 0, S, S); x.strokeStyle = '#a7adb5'; x.lineWidth = 3; x.beginPath(); x.moveTo(0, 0); x.lineTo(S, S); x.moveTo(S, 0); x.lineTo(0, S); x.stroke(); }, true);
      const fm = new THREE.MeshStandardMaterial({ map: ft, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, metalness: 0.5, roughness: 0.5 });
      const fx0 = X(-110), fx1 = ROAD_X - 5.5, fz = Z(-250) + 0.6, fh = 2.6;
      /* (the long fence is gone: the neighbour's building wall is the edge of the lot) */
      // chain-link fence and rolling gate carrying on from the end of the dock-yard wall to the north fence (truck yard | parking lot).
      // The gate rolls back along the wall to open whenever a truck or car comes up to it, then rolls shut.
      const wx = X(737), zw = Z(-100), zg = nRow + 2.4, GL = zw - zg, frm = smat(0x9aa1aa, { metalness: 0.7, roughness: 0.35 });
      { const fg = worldUV(new THREE.PlaneGeometry(zg - fz, fh), 0.5); const f2 = new THREE.Mesh(fg, fm); f2.rotation.y = Math.PI / 2; f2.position.set(wx, -0.27 + fh / 2, (zg + fz) / 2); ext.add(f2);
        ext.add(mesh(boxG(0.06, 0.06, zg - fz), pole, wx, -0.27 + fh, (zg + fz) / 2)); }
      for (const z of [zg, zw]) ext.add(mesh(cylG(0.1, fh + 0.3, 10), pole, wx, -0.27 + (fh + 0.3) / 2, z));       // heavy gate posts
      ext.add(mesh(boxG(0.3, 0.45, 0.25), smat(0x4a505b, { metalness: 0.4 }), wx + 0.55, -0.27 + 0.5, zw + 0.6));     // gate operator on a pad by the wall
      const gate = D(new THREE.Group()); gate.name = "yardGate"; gate.position.set(wx + 0.4, -0.27, (zw + zg) / 2); ext.add(gate);
      { const gm = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(GL, fh - 0.2), 0.5), fm); gm.rotation.y = Math.PI / 2; gm.position.y = fh / 2; gate.add(gm);
        for (const y of [0.15, fh / 2, fh - 0.05]) gate.add(mesh(boxG(0.07, 0.07, GL), frm, 0, y, 0, false));
        for (let i = 0; i <= 4; i++) gate.add(mesh(boxG(0.07, fh - 0.1, 0.07), frm, 0, fh / 2 + 0.05, -GL / 2 + (i * GL) / 4, false));
        for (let i = 0; i < 3; i++) { const d = mesh(boxG(0.04, 0.04, Math.hypot(GL / 4, fh - 0.3)), frm, 0, fh / 2, -GL / 2 + GL / 8 + (i * GL) / 4 + GL / 8, false); d.rotation.x = Math.atan2(fh - 0.3, GL / 4); gate.add(d); } // cross braces
        for (const z of [-GL / 2 + 0.4, GL / 2 - 0.4]) { const w = mesh(cylG(0.14, 0.08, 14), smat(0x2a2d31), 0, 0.14, z, false); w.rotation.z = Math.PI / 2; gate.add(w); } }
      let k = 0, hold = 0;
      anims.push((t, dt) => {
        let near = EMERG.mode === 'fire';                                                     // fire drill: the gate stays open
        for (const v of VEHICLES) if (v.visible && v.parent && Math.abs(v.position.x - wx) < 32 && v.position.z < zw + 6 && v.position.z > fz - 2) { near = true; break; }
        hold = near ? 4 : Math.max(0, hold - dt);                                             // stays open a few seconds after the last vehicle is through
        k = Math.max(0, Math.min(1, k + (hold > 0 ? 1 : -1) * dt * 0.6));
        gate.position.z = (zw + zg) / 2 + (0.5 - 0.5 * Math.cos(Math.PI * k)) * (GL + 0.3);  // rolls south, alongside the wall
      }); }
    // emergency assembly point: a big painted X in the front lot and a green sign
    { const { x: ax, z: az } = ASM(), paintG = smat(0x2fae6a, { roughness: 0.8 });
      for (const r of [Math.PI / 4, -Math.PI / 4]) { const st = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 0.6), paintG); st.rotation.x = -Math.PI / 2; st.rotation.z = r; st.position.set(ax, -0.255, az); ext.add(st); }
      const ring = new THREE.Mesh(new THREE.RingGeometry(2.55, 2.8, 48), smat(0xffffff)); ring.rotation.x = -Math.PI / 2; ring.position.set(ax, -0.256, az); ext.add(ring);
      const at = canvasTex('asm', 256, (c, S) => { c.fillStyle = '#0b8a4a'; c.fillRect(0, 0, S, S); c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.font = 'bold 40px Arial'; c.fillText('EMERGENCY', S / 2, 70); c.fillText('ASSEMBLY', S / 2, 118); c.fillText('POINT', S / 2, 166);
        c.beginPath(); for (const [dx, dy] of [[-30, 0], [30, 0]]) { c.arc(S / 2 + dx, 210 + dy, 14, 0, Math.PI * 2); } c.fill(); });
      ext.add(mesh(cylG(0.06, 3.2, 8), pole, ax + 1.2, -0.27 + 1.6, isl[2] - 0.6));                          // the sign stands on the tree island
      const sg = mesh(boxG(1.3, 1.3, 0.05), smat(0xffffff, { map: at }), ax + 1.2, 2.6, isl[2] - 0.56); ext.add(sg); }
    // outdoor break area on the east lawn: picnic tables, a bench, an ashtray stand; bike rack by the entrance
    for (const [k, zz] of [[0, Z(470)], [1, Z(520)]]) { const px = X(1078) + 3.0; const wood = smat(0x8a6845, { roughness: 0.9 });
      ext.add(mesh(boxG(2.2, 0.08, 1.0), wood, px, 0.55, zz)); for (const sz of [-0.85, 0.85]) ext.add(mesh(boxG(2.2, 0.06, 0.35), wood, px, 0.18, zz + sz));
      for (const sx of [-0.8, 0.8]) for (const sz of [-1, 1]) { const lg = mesh(boxG(0.08, 1.0, 0.08), wood, px + sx, 0.15, zz + sz * 0.45); lg.rotation.x = sz * 0.45; ext.add(lg); } }
    ext.add(mesh(boxG(2.0, 0.08, 0.5), smat(0x8a6845), X(1078) + 3.0, 0.22, Z(565))); ext.add(mesh(boxG(2.0, 0.5, 0.06), smat(0x8a6845), X(1078) + 3.0, 0.5, Z(565) + 0.25));
    ext.add(mesh(cylG(0.18, 0.9, 12), smat(0x5d636b, { metalness: 0.5 }), X(1078) + 4.6, 0.18, Z(565)));
    for (let k = 0; k < 5; k++) { const hoop = mesh(new THREE.TorusGeometry(0.45, 0.04, 6, 16, Math.PI), smat(0x8e959e, { metalness: 0.7 }), X(985) + k * 0.6, -0.27, YARD.wall - 1.2, false); hoop.rotation.y = Math.PI / 2; ext.add(hoop); }
    // propane exchange cage (forklift tanks) next to the baler, on the truck-well floor, with a sign
    { const cx = (X(359) + X(449)) / 2 - 2.0, cz = Z(78) - 5.6, gy = -0.27 + wellY(cx, cz), mesh2 = canvasTex('cage', 64, (x, S) => { x.clearRect(0, 0, S, S); x.strokeStyle = '#d6dbe1'; x.lineWidth = 3; for (let i = 0; i <= S; i += 16) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, S); x.moveTo(0, i); x.lineTo(S, i); x.stroke(); } });
      const cm = new THREE.MeshStandardMaterial({ map: mesh2, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.4 });
      for (const [w, d, ox, oz, ry] of [[3.2, 2.2, 0, -0.75, 0], [3.2, 2.2, 0, 0.75, 0], [1.5, 2.2, -1.6, 0, Math.PI / 2], [1.5, 2.2, 1.6, 0, Math.PI / 2]]) { const pn = new THREE.Mesh(new THREE.PlaneGeometry(w, d), cm); pn.position.set(cx + ox, gy + 1.1, cz + oz); pn.rotation.y = ry; ext.add(pn); }
      ext.add(mesh(boxG(3.3, 0.06, 1.6), smat(0x8e959e, { metalness: 0.6 }), cx, gy + 2.2, cz));
      for (let k = 0; k < 8; k++) { const tk = mesh(cylG(0.2, 0.95, 16), smat(0xdfe3e8, { metalness: 0.5, roughness: 0.35 }), cx - 1.2 + (k % 4) * 0.7, gy + 0.25 + Math.floor(k / 4) * 1.0, cz - 0.2 + (k % 2) * 0.35); tk.rotation.z = Math.PI / 2; ext.add(tk); }
      ext.add(mesh(boxG(1.2, 0.4, 0.03), smat(0xc8302e), cx, gy + 1.6, cz + 0.78)); }
    // the street: sidewalk and curb on the far side, street lights, a stop sign at the lot exit, speed limit sign
    { const sx = ROAD_X + 6.2, z0 = YARD.far - 22, z1 = Z(698) + 8, side = smat(0xc9c5bc, { map: concreteTex(), roughness: 0.9 });
      ext.add(mesh(boxG(2.4, 0.15, z1 - z0), side, sx, -0.2, (z0 + z1) / 2));
      ext.add(mesh(boxG(0.25, 0.2, z1 - z0), smat(0xbdb8ae), ROAD_X + 5.0, -0.18, (z0 + z1) / 2));
      for (let z = z0 + 6; z < z1; z += 18) { ext.add(mesh(cylG(0.1, 7.5, 10), pole, sx + 0.8, -0.27 + 3.75, z)); ext.add(mesh(boxG(2.2, 0.08, 0.08), pole, sx - 0.25, 7.2, z)); ext.add(mesh(boxG(0.8, 0.18, 0.4), smat(0x2a2d31), sx - 1.2, 7.1, z)); ext.add(mesh(boxG(0.7, 0.02, 0.32), lamp, sx - 1.2, 7.0, z, false)); NIGHT.lamps.push([sx - 1.2, z]); }
      const stopS = canvasTex('stopsign', 128, (x, S) => { x.fillStyle = '#c8302e'; x.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; x.lineTo(S / 2 + Math.cos(a) * 60, S / 2 + Math.sin(a) * 60); } x.fill(); x.fillStyle = '#fff'; x.font = 'bold 34px Arial'; x.textAlign = 'center'; x.fillText('STOP', S / 2, S / 2 + 12); });
      const sp = (x, z, tex, ry) => { ext.add(mesh(cylG(0.04, 2.6, 8), pole, x, -0.27 + 1.3, z)); const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.75), new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide })); pl.position.set(x, 2.3, z); pl.rotation.y = ry; ext.add(pl); };
      sp(ROAD_X - 5.6, aisle - 10.7 - 1.45 + 0.6, stopS, Math.PI / 2);         // on the corner of the planter
      const spd = canvasTex('speed', 128, (x, S) => { x.fillStyle = '#fff'; x.fillRect(8, 0, S - 16, S); x.strokeStyle = '#111'; x.lineWidth = 4; x.strokeRect(12, 4, S - 24, S - 8); x.fillStyle = '#111'; x.textAlign = 'center'; x.font = 'bold 18px Arial'; x.fillText('SPEED', S / 2, 34); x.fillText('LIMIT', S / 2, 56); x.font = 'bold 44px Arial'; x.fillText('5', S / 2, 108); });
      sp(PX0 - 2, aisle + 2.5, spd, Math.PI / 2); }
    // neighboring industrial buildings across the street (tilt-up concrete, dock doors, roof units)
    for (const [bz0, bz1] of [[YARD.far - 30, Z(200)], [Z(260), Z(700)]]) {
      const bx0 = ROAD_X + 11, bx1 = ROAD_X + 50, h = 5.0, zc = (bz0 + bz1) / 2;
      ext.add(mesh(boxG(bx1 - bx0, h, bz1 - bz0), smat(0xd9d4ca, { map: concreteTex(), roughness: 0.85 }), (bx0 + bx1) / 2, -0.27 + h / 2, zc));
      ext.add(mesh(boxG(bx1 - bx0 + 0.3, 0.4, bz1 - bz0 + 0.3), smat(0x9aa1aa), (bx0 + bx1) / 2, -0.27 + h + 0.1, zc));
      for (let z = bz0 + 3; z < bz1 - 3; z += 4.2) { ext.add(mesh(boxG(0.1, 3.0, 2.8), smat(0xc9d0da, { metalness: 0.3 }), bx0 - 0.05, -0.27 + 1.5, z)); }
      for (let k = 0; k < 4; k++) ext.add(mesh(boxG(2.0, 1.0, 1.6), smat(0xb9bec6, { metalness: 0.4 }), bx0 + 6 + k * 9, -0.27 + h + 0.8, zc + (k % 2 ? 4 : -4))); // rooftop AC units
    }
    // next-door building across the lot (as on the aerial map): a big tilt-up warehouse whose long wall faces our lot just past
    // the fence; it is cut off at the edge of the model like the rest of the diorama. White roof with skylights and roof units.
    { const nz0 = Z(-250) + 0.6, nz1 = YARD.far - 46 + 0.4, nx0 = X(-118), nx1 = ROAD_X - 7, h = 6.2, zc = (nz0 + nz1) / 2, xc = (nx0 + nx1) / 2;
      const wallM = smat(0xe2ddd2, { map: concreteTex(), roughness: 0.85 }), roofM = smat(0xf1f1ee, { roughness: 0.7 });
      ext.add(mesh(boxG(nx1 - nx0, h, nz0 - nz1), wallM, xc, -0.27 + h / 2, zc));
      ext.add(mesh(boxG(nx1 - nx0 + 0.25, 0.08, nz0 - nz1 + 0.1), roofM, xc, -0.27 + h + 0.04, zc, false));                       // roof membrane
      ext.add(mesh(boxG(nx1 - nx0 + 0.3, 0.5, 0.3), smat(0xd3cec3, { map: concreteTex() }), xc, -0.27 + h + 0.2, nz0 - 0.1, false)); // parapet on the facing wall
      for (let x = nx0 + 4; x < nx1 - 3; x += 4.8) ext.add(mesh(boxG(0.05, h - 0.4, 0.03), smat(0xc9c3b6), x, -0.27 + (h - 0.4) / 2, nz0 + 0.02, false)); // panel joints
      ext.add(mesh(boxG(nx1 - nx0, 0.25, 0.03), smat(0x6b7a8f), xc, -0.27 + h - 1.0, nz0 + 0.03, false));                         // accent band
      for (const x of [nx0 + 12, nx0 + 45, nx1 - 30]) { ext.add(mesh(boxG(1.1, 2.2, 0.05), smat(0x5d636b, { metalness: 0.4 }), x, -0.27 + 1.1, nz0 + 0.03, false)); // man doors
        ext.add(mesh(boxG(1.6, 0.08, 0.6), smat(0x9aa1aa), x, -0.27 + 2.5, nz0 + 0.3, false)); }
      for (let x = nx0 + 20; x < nx0 + 40; x += 3.2) ext.add(mesh(boxG(2.2, 1.0, 0.04), smat(0x2a3540, { roughness: 0.1, metalness: 0.4 }), x, -0.27 + 2.6, nz0 + 0.03, false)); // office windows
      for (let x = nx0 + 6; x < nx1 - 4; x += 9) for (let z = nz1 + 4; z < nz0 - 2; z += 7) ext.add(mesh(boxG(1.6, 0.25, 1.0), smat(0xdfe8f0, { roughness: 0.2, metalness: 0.2 }), x, -0.27 + h + 0.2, z, false)); // skylights
      for (let k = 0; k < 6; k++) { const x = nx0 + 14 + k * 18, z = zc + (k % 2 ? 3 : -3); ext.add(mesh(boxG(2.4, 1.2, 1.8), smat(0xb9bec6, { metalness: 0.4, roughness: 0.5 }), x, -0.27 + h + 0.7, z)); ext.add(mesh(cylG(0.45, 0.1, 14), smat(0x5d636b), x + 0.5, -0.27 + h + 1.35, z, false)); } // roof units with fans
    }
    /* (oil stains removed: they read as dark blotches in the wrong places) */
    // California landscaping: Mexican fan palms along the street, agaves and boulders in gravel beds
    { const trunk = smat(0x8a7356, { roughness: 1 }), frond = smat(0x4f7a3a, { roughness: 0.8, side: THREE.DoubleSide });
      const palm = (x, z, h) => { ext.add(mesh(cylG(0.22, h, 10), trunk, x, -0.27 + h / 2, z)); ext.add(mesh(cylG(0.35, 0.6, 10), smat(0x6b5a44), x, -0.27 + h - 0.2, z));
        for (let k = 0; k < 14; k++) { const a = (k / 14) * Math.PI * 2 + (k % 2) * 0.2, arm = new THREE.Group(); arm.rotation.order = 'YZX'; arm.position.set(x, -0.27 + h + 0.05, z); arm.rotation.y = a; arm.rotation.z = -0.25 - (k % 3) * 0.18 + (k % 4 === 0 ? 0.5 : 0); ext.add(arm);
          const fg = new THREE.PlaneGeometry(2.6, 0.7, 4, 1); { const p = fg.attributes.position; for (let i = 0; i < p.count; i++) { const u = (p.getX(i) + 1.3) / 2.6; p.setY(i, p.getY(i) * (1 - u * 0.8)); } } fg.translate(1.3, 0, 0); fg.rotateX(-Math.PI / 2);
          const f2 = new THREE.Mesh(fg, frond); f2.castShadow = true; arm.add(f2); } };
      for (let z = YARD.far - 18; z < Z(690); z += 13) palm(ROAD_X + 8.6, z, 9 + ((z * 7) | 0) % 3);
      const gravel = smat(0xcbbfa8, { map: concreteTex(), roughness: 1 }), agave = smat(0x7d9b8a, { roughness: 0.7 });
      for (const [bx, bz] of [[X(1078) + 4.2, Z(150)], [X(1078) + 4.2, Z(330)], [X(1078) + 4.2, Z(620)]]) {
        const bed = new THREE.Mesh(new THREE.CircleGeometry(1.8, 28), gravel); bed.rotation.x = -Math.PI / 2; bed.position.set(bx, -0.27, bz); ext.add(bed);
        for (let k = 0; k < 3; k++) { const ax = bx + Math.cos(k * 2.1) * 0.9, az2 = bz + Math.sin(k * 2.1) * 0.9;
          for (let l = 0; l < 9; l++) { const lf = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.8, 5), agave); lf.position.set(ax + Math.cos(l * 0.7) * 0.12, -0.27 + 0.3, az2 + Math.sin(l * 0.7) * 0.12); lf.rotation.set(Math.sin(l * 0.7) * 0.7, 0, -Math.cos(l * 0.7) * 0.7); ext.add(lf); } }
        ext.add(mesh(new THREE.DodecahedronGeometry(0.45, 0), smat(0x9a8f80, { roughness: 1 }), bx - 0.6, -0.1, bz + 0.8)); } }
    // electrical service: pad-mounted transformer (green, cooling fins, guard posts) and switchgear against the west wall
    { const tx = X(15), tz = Z(160);
      ext.add(mesh(boxG(2.6, 0.2, 2.6), smat(0xc9c5bc, { map: concreteTex() }), tx - 2.2, -0.17, tz));
      ext.add(mesh(boxG(2.0, 1.8, 2.0), smat(0x4f6b4a, { roughness: 0.5, metalness: 0.3 }), tx - 2.2, 0.83, tz));
      for (let k = 0; k < 8; k++) ext.add(mesh(boxG(0.04, 1.2, 0.35), smat(0x4f6b4a), tx - 3.22, 0.7, tz - 0.85 + k * 0.24, false));
      ext.add(mesh(boxG(0.3, 0.25, 0.02), smat(0xf2c200), tx - 2.2, 1.4, tz + 1.01, false));
      for (const [ox, oz] of [[-1.6, -1.6], [1.0, -1.6], [-1.6, 1.6], [1.0, 1.6]]) ext.add(mesh(cylG(0.15, 1.1, 12), smat(C.yellow, { roughness: 0.4 }), tx - 2.2 + ox, -0.27 + 0.55, tz + oz));
      const sgz = tz - 3.5; // switchgear north of the transformer (clear of the roll-up door)
      ext.add(mesh(boxG(0.9, 2.3, 4.2), smat(0xb9bec6, { metalness: 0.4, roughness: 0.45 }), X(35) - 0.75, -0.27 + 1.15, sgz));
      for (let k = 0; k < 4; k++) { ext.add(mesh(boxG(0.02, 2.1, 0.02), smat(0x4a505b), X(35) - 1.21, -0.27 + 1.15, sgz - 1.9 + k * 1.05, false)); ext.add(mesh(boxG(0.03, 0.2, 0.06), smat(0x2a2d31), X(35) - 1.22, 1.0, sgz - 1.6 + k * 1.05, false)); } }
    // backflow preventer for the fire water line, in a cage on the lawn by the street
    { const bx = ROAD_X - 6.3, bz = Z(560), g2 = smat(0x2e7d4f, { metalness: 0.4, roughness: 0.4 });
      for (const dz of [-0.9, 0.9]) ext.add(mesh(cylG(0.13, 1.1, 12), g2, bx, -0.27 + 0.55, bz + dz));
      const pipe = mesh(cylG(0.15, 2.0, 12), g2, bx, 1.05, bz); pipe.rotation.x = Math.PI / 2; ext.add(pipe);
      for (const dz of [-0.45, 0.45]) ext.add(mesh(cylG(0.24, 0.3, 14), smat(0xc8302e, { metalness: 0.3 }), bx, 1.05, bz + dz).rotateX(Math.PI / 2));
      for (const [ox, oz] of [[-0.5, -1.3], [0.5, -1.3], [-0.5, 1.3], [0.5, 1.3]]) ext.add(mesh(boxG(0.05, 1.6, 0.05), smat(0x5d636b, { metalness: 0.6 }), bx + ox, -0.27 + 0.8, bz + oz));
      for (const y of [0.4, 1.3]) for (const s2 of [-1, 1]) { ext.add(mesh(boxG(1.0, 0.04, 0.04), smat(0x5d636b), bx, y, bz + s2 * 1.3, false)); ext.add(mesh(boxG(0.04, 0.04, 2.6), smat(0x5d636b), bx + s2 * 0.5, y, bz, false)); } }
    // speed bumps across the parking aisle, fire-lane red curb and lettering by the entrance
    for (const x of [PX0 + 1.6 * SPOT, PX0 + 6.6 * SPOT]) { ext.add(mesh(boxG(0.6, 0.1, 5.4), smat(0x2a2d31, { roughness: 0.8 }), x, -0.23, aisle)); for (let k = 0; k < 5; k++) ext.add(mesh(boxG(0.62, 0.02, 0.5), smat(C.yellow), x, -0.17, aisle - 2.2 + k * 1.1, false)); }
    { const ft = canvasTex('firelane', 256, (x, S) => { x.clearRect(0, 0, S, S); x.fillStyle = '#ffffff'; x.font = 'bold 44px Arial'; x.textAlign = 'center'; x.fillText('FIRE LANE', S / 2, 110); x.font = 'bold 30px Arial'; x.fillText('NO PARKING', S / 2, 160); });
      const fl = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ map: ft, transparent: true, alphaTest: 0.3 })); fl.rotation.x = -Math.PI / 2; fl.rotation.z = Math.PI / 2; fl.position.set(X(1085) + 1.5, -0.255, aisle); ext.add(fl);
      ext.add(mesh(boxG(ROAD_X - 5.1 - X(1080) - 4.8, 0.04, 0.32), smat(0xc8302e), (X(1080) + 4.8 + ROAD_X - 5.1) / 2, -0.1, (aisle - 10.7 - 1.45) - 0.2, false)); } // red fire-lane curb along the end of the planter
    // storm drains in the yard
    for (const x of [X(200), X(400), X(600)]) ext.add(mesh(boxG(1.0, 0.02, 0.7), smat(0x2a2d31, { metalness: 0.6 }), x, -0.265, YARD.far - 2));
    bake(ext); }
  // street traffic: cars drive both ways on the side road, slow down and stop behind a truck
  { const SB = ROAD_X - 2.2, NB = ROAD_X + 2.2, zN = rz0 + 1, zS = rz1 - 1, cols = [0xf2f2f0, 0x1a1c20, 0x8e1c1f, 0xa9aeb5, 0x1f3354, 0x5d636b];
    const cars = [];
    for (let i = 0; i < 6; i++) {
      const south = i % 2 === 0, c = car(scene, cols[i], true);
      c.g.rotation.y = south ? -Math.PI / 2 : Math.PI / 2; // nose along the lane
      const st = { c, south, x: south ? SB : NB, z: zN + ((i * 37) % 60) / 60 * (zS - zN), v: 5 + (i % 3), vNow: 0 };
      cars.push(st);
    }
    anims.push((t, dt) => { if (EMERG.mode) return; // stopped for a drill
      for (const st of cars) {
        const dir = st.south ? 1 : -1;
        let gap = 99;
        for (const g of TRK) if (g.visible && Math.abs(g.position.x - st.x) < 2.6) { const d = (g.position.z - st.z) * dir; if (d > 0) gap = Math.min(gap, d - 9); }
        for (const o of cars) if (o !== st && o.south === st.south) { const d = (o.z - st.z) * dir; if (d > 0) gap = Math.min(gap, d - 4.5); }
        const want = gap < 1 ? 0 : Math.min(st.v, gap * 0.9);
        st.vNow += Math.max(-dt * 8, Math.min(dt * 3, want - st.vNow));
        st.z += dir * st.vNow * dt;
        if (st.south && st.z > zS) st.z = zN; if (!st.south && st.z < zN) st.z = zS;
        st.c.g.position.set(st.x, -0.27, st.z);
        st.c.wheels.forEach((w) => (w.rotation.y -= dt * st.vNow * 2.6));
      }
    });
  }
}

// =====================================================================
// Landscaping: grass along the east and south sides, bushes against the building, trees
// =====================================================================
function buildLandscape(scene, anims) {
  const g = new THREE.Group(); scene.add(g);
  const grassM = smat(0xffffff, { roughness: 1, map: grassTex() });
  const plane = (x0, z0, x1, z1) => { const m = new THREE.Mesh(worldUV(new THREE.PlaneGeometry(x1 - x0, z1 - z0), 6), grassM); m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, -0.29, (z0 + z1) / 2); m.receiveShadow = true; g.add(m); };
  const east0 = X(1078) + 0.3, east1 = ROAD_X - 5.05, south0 = Z(698) + 0.3, south1 = Z(758);
  plane(east0, YARD.wall, east1, south1);            // east side, building to street
  plane(X(-110), south0, east0, south1);             // south side
  // bushes against the building: low-poly clumps in a few greens
  // leafy clumps: a sphere pushed in and out by noise, with a leaf texture
  const lumpy = (seed, det = 3) => { const geo = new THREE.IcosahedronGeometry(1, det), p = geo.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const n = Math.sin(v.x * 5.1 + seed) * Math.sin(v.y * 4.3 + seed * 1.7) * Math.sin(v.z * 4.7 + seed * 0.6) + 0.5 * Math.sin(v.x * 11 + v.z * 9 + seed); v.multiplyScalar(1 + 0.16 * n); p.setXYZ(i, v.x, v.y, v.z); }
    geo.computeVertexNormals(); return geo; };
  const bushGs = [lumpy(1, 2), lumpy(2.3, 2), lumpy(4.1, 2)], greens = [0x5f8f3a, 0x6b9c42, 0x4f7f32];
  const leafM = (c) => smat(c, { map: leafTex(), roughness: 0.85 });
  const bush = (x, z, k) => { const sc = 0.65 + ((k * 37) % 7) * 0.06; const m = mesh(bushGs[k % 3], leafM(greens[k % 3]), x, 0.35 * sc, z); m.scale.set(sc * 1.1, sc * 0.8, sc); m.rotation.y = k; g.add(m); };
  let k = 0;
  for (let z = Z(110); z < Z(690); z += 2.6) bush(east0 + 1.0, z, k++);        // along the east wall
  for (let x = X(45); x < X(1070); x += 2.6) bush(x, south0 + 1.0, k++);        // along the south wall
  // trees: trunk + canopy; the canopies sway a little in the breeze
  const trunkM = smat(0x6b5038, { roughness: 1 }), canopyGs = [lumpy(0.7, 2), lumpy(3.3, 2), lumpy(5.9, 2)];
  const spots = [];
  // grass island by the lot entrance: a few bushes, two trees and the monument sign
  if (ISLAND.length) {
    const [ix0, ix1, iz0, iz1] = ISLAND;
    for (let i = 0; i < 5; i++) bush(ix0 + 0.9 + i * ((ix1 - ix0 - 1.8) / 4), iz0 + 0.9, k++);
    for (const [tx, tz] of [[ix0 + (ix1 - ix0) * 0.62, iz0 + 4.2], [ix0 + (ix1 - ix0) * 0.3, iz0 + 9.5]]) spots.push([tx, tz, 0.1]);
    // flagpole beside the sign, flag waving in the breeze
    { const fx = (ix0 + ix1) / 2 - 4.2, fz = iz1 - 3.0;
      g.add(mesh(cylG(0.08, 9, 12), smat(0xd6dbe1, { metalness: 0.9, roughness: 0.2 }), fx, -0.29 + 4.5, fz));
      g.add(mesh(new THREE.SphereGeometry(0.16, 12, 8), smat(0xd4af37, { metalness: 0.9, roughness: 0.25 }), fx, -0.29 + 9.1, fz));
      const fc = document.createElement('canvas'); fc.width = 380; fc.height = 200; const fk = fc.getContext('2d');
      for (let i = 0; i < 13; i++) { fk.fillStyle = i % 2 ? '#ffffff' : '#b22234'; fk.fillRect(0, (i * 200) / 13, 380, 200 / 13 + 1); }
      fk.fillStyle = '#3c3b6e'; fk.fillRect(0, 0, 152, 108); fk.fillStyle = '#ffffff';
      for (let r = 0; r < 9; r++) for (let c = 0; c < (r % 2 ? 5 : 6); c++) { fk.beginPath(); fk.arc(13 + c * 25 + (r % 2 ? 12 : 0), 8 + r * 11, 3.2, 0, Math.PI * 2); fk.fill(); }
      const ft = new THREE.CanvasTexture(fc); ft.colorSpace = THREE.SRGBColorSpace;
      const fg = new THREE.PlaneGeometry(3.0, 1.6, 24, 8); fg.translate(1.5, 0, 0);
      const flag = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ map: ft, side: THREE.DoubleSide, roughness: 0.8 }));
      flag.position.set(fx + 0.08, -0.29 + 8.1, fz); flag.castShadow = true; scene.add(flag);
      const p0 = fg.attributes.position.array.slice();
      anims.push((t) => { const p = fg.attributes.position; for (let i = 0; i < p.count; i++) { const x = p0[i * 3], y = p0[i * 3 + 1]; const k = x / 3; p.setZ(i, Math.sin(x * 2.2 - t * 5) * 0.22 * k + Math.sin(y * 3 + t * 3) * 0.04 * k); p.setY(i, y - k * k * 0.12); } p.needsUpdate = true; fg.computeVertexNormals(); }); }
    // monument sign: stone base, white panel with the company name on both faces
    const sx = (ix0 + ix1) / 2 + 0.6, sz = iz1 - 3.2;
    g.add(mesh(rbox(5.2, 0.7, 1.0, 0.12), smat(0x9aa2af), sx, -0.1 + 0.35, sz));
    for (const ox of [-2.2, 2.2]) g.add(mesh(rbox(0.5, 2.4, 0.9, 0.08), smat(0x9aa2af), sx + ox, 0.25 + 1.2, sz));
    const c = document.createElement('canvas'); c.width = 1024; c.height = 360;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1024, 360);
    x.fillStyle = '#2b45d6'; x.fillRect(0, 300, 1024, 60);
    x.fillStyle = '#14204f'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = 'bold 118px Inter, system-ui, sans-serif'; x.fillText('GoldenWest', 512, 108);
    x.font = '600 70px Inter, system-ui, sans-serif'; x.fillStyle = '#2b45d6'; x.fillText('PACKAGING GROUP', 512, 222);
    x.font = '600 34px Inter, system-ui, sans-serif'; x.fillStyle = '#ffffff'; x.fillText('ONTARIO', 512, 331);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const side = smat(0xf1f3f7);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(3.9, 1.37, 0.3), [side, side, side, side, face, face]); // front (+z) and back (−z) carry the name
    panel.position.set(sx, 0.25 + 1.25, sz); panel.castShadow = true; scene.add(panel);
  }
  for (const [x, z] of LOT_TREES) spots.push([x, z, 0.1]);                       // parking-lot planters
  for (let z = Z(160); z < Z(700); z += 8.5) spots.push([(east0 + east1) / 2 + 1.2, z]);
  for (let x = X(-60); x < X(1060); x += 10.5) spots.push([x, (south0 + south1) / 2 + 0.8]);
  spots.forEach(([x, z], i) => {
    const t = new THREE.Group(); t.position.set(x, -0.29, z); scene.add(t);
    g.add(mesh(cylG(0.22, 2.2, 8), trunkM, x, 1.1 - 0.29, z));
    const crown = D(new THREE.Group()); crown.position.y = 2.2; t.add(crown);
    const s = 0.9 + (i % 4) * 0.12;
    // a few leafy clumps make up the crown
    [[0, 1.5, 0, 1.55], [0.9, 2.2, 0.3, 1.15], [-0.8, 2.3, -0.4, 1.1], [0.1, 3.0, 0.1, 0.95], [-0.3, 1.9, 0.9, 1.0]].forEach(([cx, cy, cz, r], j) => {
      const c1 = mesh(canopyGs[(i + j) % 3], leafM(greens[i % 3]), cx * s, cy * s, cz * s); c1.scale.setScalar(r * s); c1.rotation.y = i + j; crown.add(c1); });
    for (const [bx, by, bz] of [[0.6, 1.4, 0.2], [-0.5, 1.5, -0.3]]) { const br = mesh(cylG(0.08, 1.2, 6), trunkM, bx * 0.5, by - 0.4, bz * 0.5); br.rotation.z = -bx; br.rotation.x = bz; crown.add(br); }
    bake(crown); // one mesh per crown
    const ph = i * 0.9;
    anims.push((tt) => { crown.rotation.z = Math.sin(tt * 0.9 + ph) * 0.035; crown.rotation.x = Math.cos(tt * 0.7 + ph) * 0.03; });
  });
  bake(g);
}
