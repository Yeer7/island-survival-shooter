import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { InstancePart } from '../assets/assets';
import { mulberry32 } from '../core/math';
import { gridGeometry } from './airliner';
import { detailTextures } from './textures';

/**
 * Pines built in code: a tapered, slightly wandering trunk with the Poly Haven "Pine
 * Bark" maps (CC0, 512 px), branches all the way up (the lowest ones dry and bare), and
 * layers of alpha-cut needle sprays along every living branch so light and shadow pass
 * between them. The foot of the trunk is exactly (0, 0, 0); PINE_CUT is where the axe
 * cuts and the stump ends.
 */
export const PINE_CUT = 0.85;

let bark: THREE.MeshStandardMaterial | null = null;

/** Matte pine bark (colour, normal and roughness maps). Shared by pines, stumps and logs. */
export function barkMaterial(): THREE.MeshStandardMaterial {
  if (bark) return bark;
  const L = new THREE.TextureLoader();
  const load = (f: string, srgb: boolean) => {
    const t = L.load(`assets/textures/${f}`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  bark = new THREE.MeshStandardMaterial({
    map: load('pine_bark_diff_512.jpg', true),
    normalMap: load('pine_bark_nor_gl_512.jpg', false),
    roughnessMap: load('pine_bark_rough_512.jpg', false),
    normalScale: new THREE.Vector2(1.2, 1.2),
    color: 0xe2d8cc,
    roughness: 1,
    metalness: 0,
  });
  return bark;
}

let cutMat: THREE.MeshStandardMaterial | null = null;
/** Pale ring-cut wood for the cut faces. */
export function pineCutMaterial(): THREE.MeshStandardMaterial {
  if (!cutMat) cutMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0xd9b98a), roughness: 0.85, map: detailTextures().rings, side: THREE.DoubleSide });
  return cutMat;
}

/**
 * A spray of pine needles along a twig (u = along, v = across): dozens of small tufts of
 * radiating needles inside a tapering outline, alpha cut-out so light passes between.
 */
function needleTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const r = mulberry32(19);
  g.lineCap = 'round';
  // A full spray: a slightly crooked twig with close alternate twiglets of uneven length and
  // angle, clothed in thick tufts of needles along the main twig and every twiglet, so no
  // branch reads as a bare stick; the needle tips stay cut out at the edges.
  const tuft = (x: number, y: number, dir: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const a = dir + (r() - 0.5) * 2.2;
      const len = 9 + r() * 7;
      const s = 0.45 + r() * 0.55;
      g.strokeStyle = `rgb(${Math.round(42 + 38 * s)},${Math.round(74 + 56 * s)},${Math.round(34 + 22 * s)})`;
      g.lineWidth = 2.3 + r() * 1.0;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + Math.cos(a) * len * 0.5, y + Math.sin(a) * len * 0.5 + 1.5, x + Math.cos(a) * len, y + Math.sin(a) * len + 2.5);
      g.stroke();
    }
  };
  const twigY = (x: number) => H / 2 + Math.sin(x * 0.03) * 4 + (x / W) * 6;
  g.strokeStyle = '#3a2b1c';
  g.lineWidth = 1.8;
  g.beginPath();
  g.moveTo(0, twigY(0));
  for (let x = 8; x <= W * 0.88; x += 8) g.lineTo(x, twigY(x));
  g.stroke();
  let side = 1;
  for (let x = 10 + r() * 6; x < W - 30; x += 10 + r() * 7) {
    side = -side;
    const half = (H / 2 - 12) * (1 - (x / W) * 0.6) * (0.55 + r() * 0.45);
    const ang = side * (0.5 + r() * 0.5);
    const ex = x + Math.cos(ang) * half;
    const ey = twigY(x) + Math.sin(ang) * half;
    g.strokeStyle = '#3a2b1c';
    g.lineWidth = 1.0;
    g.beginPath();
    g.moveTo(x, twigY(x));
    g.lineTo(ex, ey);
    g.stroke();
    // Tufts along and at the tip of the twiglet, gaps between them.
    const nT = 4 + Math.floor(r() * 3);
    for (let k = 1; k <= nT; k++) {
      const f = k / nT;
      tuft(x + (ex - x) * f, twigY(x) + (ey - twigY(x)) * f, ang * 0.6, 14 + Math.floor(r() * 7));
    }
  }
  // The leader's tip and a few tufts on the main twig.
  for (let x = 6; x < W * 0.92; x += 12 + r() * 8) tuft(x, twigY(x), (r() - 0.5) * 0.6, 10 + Math.floor(r() * 5));
  tuft(W * 0.92, twigY(W * 0.92), 0, 18);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false;
  t.anisotropy = 4;
  return t;
}

let needles: THREE.MeshStandardMaterial | null = null;
/** Needle sprays: alpha-tested so light passes between the twigs and shadows are lacy. */
export function needleMaterial(): THREE.MeshStandardMaterial {
  if (needles) return needles;
  needles = new THREE.MeshStandardMaterial({ map: needleTexture(), alphaTest: 0.38, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
  return needles;
}

/** Tall forest pines: a clean trunk to ~5 m, a few dead stubs, then a high, wide crown. */
const VARIANTS = [
  { height: 17.0, seed: 5, branches: 21, clear: 4.0 },
  { height: 19.5, seed: 13, branches: 23, clear: 4.8 },
];


/** How a trunk is built, so a chopped tree can rebuild its foot ring for ring. */
export interface TrunkSpec {
  /** Polygon sides of the trunk. */
  sides: number;
  /** Corner j (0..sides) of the trunk ring at height h, exactly as the trunk mesh places it. */
  ring(h: number, j: number): THREE.Vector3;
  /** Axis point at height h. */
  center(h: number): THREE.Vector3;
  /** Bark texture coordinates of corner j at height h. */
  uv(j: number, h: number): [number, number];
  /** Heights of the trunk mesh's rings, bottom to top. */
  rows: number[];
}

export interface PineVariant {
  standing: InstancePart[];
  falling: InstancePart[];
  height: number;
  /** Trunk axis point, radius and polygon side count at height h (model space). */
  trunkAt(h: number): { c: THREE.Vector3; r: number; sides: number };
  trunk: TrunkSpec;
  /** Clearance samples (model space, root to crown) for resting a fallen tree on the ground. */
  spine: { p: THREE.Vector3; r: number }[];
}

/** Trunk radius at height h of a tree of height H. */
export function pineRadius(h: number, H = 9.8): number {
  return 0.04 + 0.3 * Math.pow(Math.max(0, 1 - h / H), 0.85) + 0.07 * Math.exp(-h * 3);
}

export function buildPineVariants(): PineVariant[] {
  const barkM = barkMaterial();
  const needleM = needleMaterial();
  const cut = pineCutMaterial();
  const up = new THREE.Vector3(0, 1, 0);
  return VARIANTS.map((v) => {
    const H = v.height;
    const r = mulberry32(v.seed);
    const ph = r() * 6;
    const spine = (h: number) => {
      const k = THREE.MathUtils.smoothstep(h, 0.6, 2.0);
      return new THREE.Vector3(0.06 * Math.sin(h * 0.8 + ph) * k, h, 0.06 * Math.cos(h * 0.65 + ph) * k);
    };
    // Thicker for their height: a tall forest trunk.
    const girth = Math.pow(H / 9.8, 0.55);
    const radius = (h: number) => pineRadius(h, H) * girth * (1 + 0.035 * Math.sin(h * 7 + ph));
    // Rings: dense at the foot (where the axe bites), sparse up the long clean trunk.
    const rows: number[] = [];
    for (let h = 0; h < 3; h += 0.25) rows.push(h);
    for (let h = 3; h < H; h += 1.2) rows.push(h);
    rows.push(H);
    const trunk = (h0: number) => {
      const hs = [h0, ...rows.filter((h) => h > h0 + 1e-3)];
      const geo = gridGeometry(hs.length - 1, 9, (i, j) => {
        const h = hs[i];
        const c = spine(h);
        const phi = (j / 9) * Math.PI * 2;
        const rad = radius(h);
        return { p: new THREE.Vector3(c.x + Math.cos(phi) * rad, h, c.z + Math.sin(phi) * rad), u: (j / 9) * 2, v: h / 1.4, c: 1 };
      });
      geo.deleteAttribute('color');
      return geo;
    };
    // Branches: golden-angle spiral from the clear trunk up. A few dead stubs just above
    // the clear height (high, never in the face); the crown is wide through its upper part
    // so neighbouring crowns nearly meet overhead.
    const branchGeos: THREE.BufferGeometry[] = [];
    const quads: { c: THREE.Vector3; a: THREE.Vector3; s: THREE.Vector3; len: number; w: number; sag?: number }[] = [];
    const twig = (from: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number) => {
      // Open-ended and four-sided: the branch ends are hidden in the trunk and the needles.
      const g = new THREE.CylinderGeometry(r0 * 0.25, r0, len, 4, 1, true);
      g.translate(0, len / 2, 0);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir));
      g.translate(from.x, from.y, from.z);
      branchGeos.push(g);
    };
    const yLow = v.clear;
    const yLive = yLow + 2.2;
    const crownW = (u: number) => 0.7 + 3.6 * Math.pow(1 - u, 0.7) * (0.55 + 0.45 * THREE.MathUtils.smoothstep(u, 0, 0.35));
    for (let k = 0; k < v.branches * 3; k++) {
      const level = Math.floor(k / 3);
      const t = level / (v.branches - 1);
      const y = yLow + (H - 1.0 - yLow) * Math.pow(t, 0.85) + (r() - 0.5) * 0.15;
      const az = (k % 3) * 2.094 + level * 0.9 + (r() - 0.5) * 0.5;
      const dead = y < yLive;
      // Dead stubs are rare and short (never a row of straight spikes at face height).
      if (dead && r() < 0.88) continue;
      // Some whorls miss a branch: the crown is never a symmetric star.
      if (!dead && r() < 0.18) continue;
      const u = Math.max(0, (y - yLive) / (H - yLive));
      const len = dead ? 0.35 + r() * 0.35 : crownW(u) * (0.65 + r() * 0.6);
      // Natural sag: low, long branches hang, the young ones near the top lift.
      const droop = dead ? -0.2 - r() * 0.3 : -0.32 - r() * 0.3 + u * 0.45;
      const az2 = az + (r() - 0.5) * 0.7;
      const dir = new THREE.Vector3(Math.cos(az2), droop, Math.sin(az2)).normalize();
      const c = spine(y);
      const from = c.clone().addScaledVector(new THREE.Vector3(Math.cos(az2), 0, Math.sin(az2)), radius(y) * 0.7);
      twig(from, dir, len, dead ? 0.03 : 0.06 + 0.05 * (1 - u));
      if (dead) continue;
      // Needle sprays: a few narrow, irregular cards scattered along the branch at random
      // tilts and lengths, the outer ones hanging more.
      const side = new THREE.Vector3().crossVectors(dir, up).normalize();
      const norm = new THREE.Vector3().crossVectors(side, dir).normalize();
      const nCards = len > 2.2 ? 5 + Math.floor(r() * 2) : 4;
      for (let q = 0; q < nCards; q++) {
        const along = Math.min(0.92, 0.2 + (q / (nCards - 1)) * 0.72 + (r() - 0.5) * 0.06);
        const tt = (r() - 0.5) * 2.6;
        const s2 = side.clone().multiplyScalar(Math.cos(tt)).addScaledVector(norm, Math.sin(tt));
        const a = dir.clone().applyAxisAngle(norm, (r() - 0.5) * 0.6).normalize();
        quads.push({ c: from.clone().addScaledVector(dir, len * along), a, s: s2, len: len * (0.32 + r() * 0.25) + 0.45, w: (0.6 + len * 0.12) * (0.7 + r() * 0.5), sag: 0.18 + along * 0.22 });
      }
    }
    // The leader at the top: a spire of cards.
    const top = spine(H);
    for (let k = 0; k < 5; k++) {
      const az = (k / 5) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(az) * 0.35, 1, Math.sin(az) * 0.35).normalize();
      const s2 = new THREE.Vector3(-Math.sin(az), 0, Math.cos(az));
      quads.push({ c: top.clone().addScaledVector(dir, 0.3), a: dir, s: s2, len: 1.5, w: 0.8 });
    }
    const spineSamples: { p: THREE.Vector3; r: number }[] = [];
    // Clearance for resting a fallen tree: the trunk itself below 60 % of the height, then only
    // a little more (0.25-0.45 m) for the branches, which bend and break on the ground, so
    // the tree lies on the floor instead of hanging on a solid crown.
    for (let y = 1; y <= H; y += 0.9) spineSamples.push({ p: spine(y), r: y < H * 0.6 ? radius(y) + 0.08 : radius(y) + 0.25 + 0.2 * THREE.MathUtils.smoothstep(y, H * 0.6, H) });
    // Cards as one geometry; normals lean up so the sprays light like a canopy.
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (const q of quads) {
      const n = new THREE.Vector3().crossVectors(q.s, q.a).normalize();
      if (n.y < 0) n.negate();
      n.lerp(up, 0.55).normalize();
      const b = pos.length / 3;
      for (const [ua, vs] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]) {
        const p = q.c
          .clone()
          .addScaledVector(q.a, (ua - 0.5) * q.len)
          .addScaledVector(q.s, (vs - 0.5) * q.w);
        p.y -= ua * ua * q.len * (q.sag ?? 0.12);
        pos.push(p.x, p.y, p.z);
        nor.push(n.x, n.y, n.z);
        uv.push(ua, vs);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const foliage = new THREE.BufferGeometry();
    foliage.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    foliage.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    foliage.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    foliage.setIndex(idx);
    const wood = (h0: number) => mergeGeometries([trunk(h0), ...branchGeos.map((g) => g.clone())], false)!;
    const cutCap = new THREE.CircleGeometry(radius(PINE_CUT) * 1.02, 14);
    cutCap.rotateX(Math.PI / 2);
    cutCap.translate(0, PINE_CUT, 0);
    return {
      standing: [
        { geometry: wood(0), material: barkM },
        { geometry: foliage, material: needleM },
      ],
      falling: [
        { geometry: wood(PINE_CUT), material: barkM },
        { geometry: foliage, material: needleM },
        { geometry: cutCap, material: cut },
      ],
      height: H,
      spine: spineSamples,
      trunkAt: (h: number) => ({ c: spine(h).clone(), r: radius(h), sides: 9 }),
      trunk: {
        sides: 9,
        ring: (h: number, j: number) => {
          const c = spine(h);
          const phi = (j / 9) * Math.PI * 2;
          const rad = radius(h);
          return new THREE.Vector3(c.x + Math.cos(phi) * rad, h, c.z + Math.sin(phi) * rad);
        },
        center: (h: number) => spine(h),
        uv: (j: number, h: number) => [(j / 9) * 2, h / 1.4],
        rows,
      },
    };
  });
}

/** Pine stump: the trunk's own foot (same radius and bark) up to the cut, ring-cut top. */
export function pineStumpGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(pineRadius(PINE_CUT), pineRadius(0) * 1.03, PINE_CUT + 0.3, 12, 1);
  g.translate(0, (PINE_CUT - 0.3) / 2, 0);
  return g;
}
