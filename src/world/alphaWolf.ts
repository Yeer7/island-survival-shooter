import * as THREE from 'three';
import { mulberry32 } from '../core/math';
import { PuffEmitter } from '../fx/particles';

/**
 * The Alpha Wolf, the island's final beast, built entirely in code (no third-party
 * model). A colossal black wolf, ~2.2 m at the head and ~4.1 m from nose to tail tip:
 * a sculpted, deep-chested body with high shoulders and a lean waist, a wild mane of
 * flat pointed fur tufts round the neck, cheeks and withers, a thick bushy tail, four
 * jointed legs on wide paws with dark curved claws, and a fierce head: an articulated
 * jaw with long fangs, tall ears (cream inside, the one on its left torn by a V notch),
 * narrow slanted red eyes set deep under the brow, pale brow marks, a crimson diamond
 * on the forehead, glowing nostrils and a jagged cream blaze on the chest.
 *
 * The model faces +Z with its feet on y = 0. `updateAnim` drives the rig procedurally:
 * idle (heavy breathing), walk (diagonal pairs), run (gallop), attack (wind-up, lunge,
 * bite), roar and death (falls on its side, the glow dying out).
 */

export type WolfMode = 'idle' | 'walk' | 'run' | 'attack' | 'roar' | 'death';

export interface WolfLeg {
  upper: THREE.Group;
  lower: THREE.Group;
  paw: THREE.Group;
}

export interface AlphaWolf {
  root: THREE.Group;
  /** Body materials that take the hit flash (not the glowing eyes and marks). */
  mats: THREE.MeshStandardMaterial[];
  /** Red embers and dark smoke off the chest (add `points` to the scene). */
  fx: PuffEmitter[];
  /** The joints, for anything that needs to follow a part of the body. */
  rig: { spine: THREE.Group; chest: THREE.Group; hips: THREE.Group; neck: THREE.Group; head: THREE.Group; jaw: THREE.Group; tail: THREE.Group[]; legs: WolfLeg[] };
  mode: WolfMode;
  /**
   * `speed` in m/s picks walk or gallop and the stride rate; `attack` is the attack's
   * progress 0..1 and `bite` the fraction of it where the jaws snap shut; `look` turns
   * the head toward the player (radians, relative to the body).
   */
  updateAnim(dt: number, p: { mode: WolfMode; speed: number; attack?: number; bite?: number; look?: number }): void;
}

type V3 = THREE.Vector3;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const ss = (e0: number, e1: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- textures and materials

/** Short and medium hairs over a base colour, mostly along v (the length of each part). */
function furTexture(base: string, strands: string[], seed: number): THREE.CanvasTexture {
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  const r = mulberry32(seed);
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  for (let k = 0; k < 3200; k++) {
    const x = r() * S;
    const y = r() * S;
    const len = 5 + r() * 15;
    const a = Math.PI / 2 + (r() - 0.5) * 0.55;
    g.strokeStyle = strands[Math.floor(r() * strands.length)];
    g.lineWidth = 0.6 + r() * 1.0;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a) * len * 0.5 + (r() - 0.5) * 3, y + Math.sin(a) * len * 0.5, x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** The chest blaze: a cream shield of fur with jagged, spiky edges (alpha cut-out). */
function blazeTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 320;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const r = mulberry32(41);
  g.beginPath();
  // Top edge: a row of tall fur spikes pointing up into the black.
  const top: [number, number][] = [];
  const spikes = 9;
  for (let k = 0; k <= spikes * 2; k++) {
    const x = 26 + (k / (spikes * 2)) * (W - 52);
    const centre = 1 - Math.abs(x - W / 2) / (W / 2);
    const y = k % 2 ? 150 - centre * 60 + r() * 20 : 120 - centre * 40 - (40 + r() * 50) * (0.5 + centre);
    top.push([x, Math.max(4, y)]);
  }
  g.moveTo(top[0][0], top[0][1]);
  for (const p of top.slice(1)) g.lineTo(p[0], p[1]);
  // Right side down, spiky, to a ragged bottom fringe, and back up the left side.
  for (let k = 1; k <= 6; k++) g.lineTo(W - 26 - (k % 2 ? 0 : 18) - k * 4, 150 + k * 22);
  for (let k = 0; k <= 12; k++) {
    const x = W - 60 - (k / 12) * (W - 120);
    g.lineTo(x, k % 2 ? H - 8 - r() * 16 : H - 40 - r() * 10);
  }
  for (let k = 6; k >= 1; k--) g.lineTo(26 + (k % 2 ? 0 : 18) + k * 4, 150 + k * 22);
  g.closePath();
  g.save();
  g.clip();
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, '#8f8474');
  grd.addColorStop(0.5, '#b9ad99');
  grd.addColorStop(1, '#a39784');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  for (let k = 0; k < 1600; k++) {
    const x = r() * W;
    const y = r() * H;
    const len = 6 + r() * 14;
    g.strokeStyle = r() < 0.5 ? 'rgba(90,80,68,0.45)' : 'rgba(225,215,196,0.45)';
    g.lineWidth = 0.7 + r();
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * 4, y + len);
    g.stroke();
  }
  g.restore();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A thin vertical crimson diamond with a hot core (alpha cut-out, also the glow map). */
function diamondTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 256;
  const g = cv.getContext('2d')!;
  g.beginPath();
  g.moveTo(32, 4);
  g.lineTo(54, 128);
  g.lineTo(32, 252);
  g.lineTo(10, 128);
  g.closePath();
  const grd = g.createRadialGradient(32, 128, 2, 32, 128, 120);
  grd.addColorStop(0, '#ff6a40');
  grd.addColorStop(0.5, '#d81a0c');
  grd.addColorStop(1, '#6a0604');
  g.fillStyle = grd;
  g.fill();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function materials() {
  const furTex = furTexture('#17181d', ['rgba(58,60,70,0.7)', 'rgba(0,0,0,0.6)', 'rgba(96,98,112,0.35)', 'rgba(40,40,48,0.8)'], 7);
  const creamTex = furTexture('#a99c87', ['rgba(214,202,180,0.7)', 'rgba(110,98,84,0.5)', 'rgba(190,180,160,0.6)'], 13);
  const diamond = diamondTexture();
  return {
    // Charcoal black (#111216 on average) with lighter hairs so the muscles catch light.
    fur: new THREE.MeshStandardMaterial({ map: furTex, bumpMap: furTex, bumpScale: 1.6, roughness: 0.82, color: 0xb4b6c0 }),
    cream: new THREE.MeshStandardMaterial({ map: creamTex, bumpMap: creamTex, bumpScale: 1, roughness: 0.85 }),
    blaze: new THREE.MeshStandardMaterial({ map: blazeTexture(), alphaTest: 0.5, roughness: 0.88, side: THREE.DoubleSide }),
    tuft: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, side: THREE.DoubleSide }),
    redTuft: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, emissive: 0x5a0604, emissiveIntensity: 1 }),
    nose: new THREE.MeshStandardMaterial({ color: 0x08080a, roughness: 0.3 }),
    nostril: new THREE.MeshStandardMaterial({ color: 0x200000, emissive: 0xff3414, emissiveIntensity: 1.4, toneMapped: false }),
    bone: new THREE.MeshStandardMaterial({ color: 0xeee8d8, roughness: 0.35 }),
    claw: new THREE.MeshStandardMaterial({ color: 0x2b2622, roughness: 0.45 }),
    mouth: new THREE.MeshStandardMaterial({ color: 0x2c0709, roughness: 0.55, side: THREE.DoubleSide }),
    tongue: new THREE.MeshStandardMaterial({ color: 0x5a1416, roughness: 0.5 }),
    socket: new THREE.MeshBasicMaterial({ color: 0x030202, side: THREE.DoubleSide }),
    eye: new THREE.MeshStandardMaterial({ color: 0x5a0000, emissive: 0xff1e12, emissiveIntensity: 2.6, toneMapped: false, side: THREE.DoubleSide }),
    pupil: new THREE.MeshBasicMaterial({ color: 0x050000, side: THREE.DoubleSide }),
    mark: new THREE.MeshStandardMaterial({ map: diamond, emissiveMap: diamond, emissive: 0xff3018, emissiveIntensity: 1.3, alphaTest: 0.4, roughness: 0.6, toneMapped: false, side: THREE.DoubleSide }),
    earIn: new THREE.MeshStandardMaterial({ color: 0xcdbd9f, roughness: 0.9, side: THREE.DoubleSide }),
    brow: new THREE.MeshStandardMaterial({ color: 0x9e988d, roughness: 0.85 }),
  };
}

// ---------------------------------------------------------------- geometry helpers

/**
 * A closed organic tube along a path (smoothed with a Catmull-Rom curve), with an
 * elliptical section (rx across, ry up) at each point and rounded caps. `bulge` adds
 * soft muscle bumps round and along the tube.
 */
function loft(path: V3[], radii: [number, number][], seg = 18, bulge = 0, seed = 1, steps = 4): THREE.BufferGeometry {
  // Smooth the path and the radii.
  const curve = new THREE.CatmullRomCurve3(path, false, 'centripetal');
  const n = (path.length - 1) * steps + 1;
  const pts: V3[] = [];
  const rad: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    pts.push(curve.getPoint(u));
    const f = u * (path.length - 1);
    const k = Math.min(path.length - 2, Math.floor(f));
    const t = f - k;
    const a = radii[Math.max(0, k - 1)];
    const b = radii[k];
    const c = radii[k + 1];
    const d = radii[Math.min(radii.length - 1, k + 2)];
    const cr = (p0: number, p1: number, p2: number, p3: number) =>
      0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
    rad.push([Math.max(0.005, cr(a[0], b[0], c[0], d[0])), Math.max(0.005, cr(a[1], b[1], c[1], d[1]))]);
  }
  const r = mulberry32(seed);
  const ph = [r() * 6, r() * 6, r() * 6];
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const up = V(0, 1, 0);
  let lenAcc = 0;
  for (let i = 0; i < n; i++) {
    const t = new THREE.Vector3().subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
    const ref = Math.abs(t.y) > 0.9 ? V(0, 0, 1) : up;
    const side = new THREE.Vector3().crossVectors(t, ref).normalize();
    const nrm = new THREE.Vector3().crossVectors(side, t).normalize();
    if (i > 0) lenAcc += pts[i].distanceTo(pts[i - 1]);
    const [rx, ry] = rad[i];
    const along = i / (n - 1);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const b = 1 + bulge * (Math.sin(a * 2 + ph[0] + along * 7) * 0.45 + Math.sin(a * 3 + ph[1] - along * 11) * 0.35 + Math.sin(along * 17 + ph[2]) * 0.2);
      const p = pts[i]
        .clone()
        .addScaledVector(side, Math.cos(a) * rx * b)
        .addScaledVector(nrm, Math.sin(a) * ry * b);
      pos.push(p.x, p.y, p.z);
      uv.push((j / seg) * 3, lenAcc * 1.6);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j;
      const b = a + seg + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  for (const [ring, sign] of [
    [0, -1],
    [n - 1, 1],
  ] as const) {
    const t = new THREE.Vector3().subVectors(pts[Math.min(n - 1, ring + 1)], pts[Math.max(0, ring - 1)]).normalize();
    const c = pts[ring].clone().addScaledVector(t, sign * Math.min(rad[ring][0], rad[ring][1]) * 0.55);
    const ci = pos.length / 3;
    pos.push(c.x, c.y, c.z);
    uv.push(1.5, sign > 0 ? lenAcc * 1.6 : 0);
    for (let j = 0; j < seg; j++) {
      const a = ring * (seg + 1) + j;
      if (sign < 0) idx.push(a + 1, ci, a);
      else idx.push(a, ci, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const ellipsoid = (rx: number, ry: number, rz: number, seg = 16) => {
  const g = new THREE.SphereGeometry(1, seg, Math.max(6, seg / 2));
  g.scale(rx, ry, rz);
  return g;
};

/**
 * A grid laid onto a surface: each vertex of a w x h plane (centred on `center`, facing
 * `normal`) is projected along the normal onto `target` and lifted off it by `lift`.
 */
function conform(target: THREE.BufferGeometry, center: V3, normal: V3, up: V3, w: number, h: number, sx: number, sy: number, lift: number): THREE.BufferGeometry {
  const n = normal.clone().normalize();
  const x = new THREE.Vector3().crossVectors(up, n).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  const g = new THREE.PlaneGeometry(w, h, sx, sy);
  const probe = new THREE.Mesh(target, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  probe.updateMatrixWorld(true);
  const rc = new THREE.Raycaster();
  const back = n.clone().negate();
  const p = g.attributes.position;
  const o = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    o.copy(center).addScaledVector(x, p.getX(i)).addScaledVector(y, p.getY(i));
    rc.set(o.clone().addScaledVector(n, 0.5), back);
    rc.far = 1.2;
    const hit = rc.intersectObject(probe, false)[0];
    const q = hit ? hit.point.addScaledVector(n, lift) : o;
    p.setXYZ(i, q.x, q.y, q.z);
  }
  g.computeVertexNormals();
  return g;
}

/** The first point where a ray from outside along -`dir` meets `target` (or the aim point). */
function surfacePoint(target: THREE.BufferGeometry, aim: V3, dir: V3): V3 {
  const probe = new THREE.Mesh(target, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  probe.updateMatrixWorld(true);
  const n = dir.clone().normalize();
  const rc = new THREE.Raycaster(aim.clone().addScaledVector(n, 0.6), n.clone().negate(), 0, 1.2);
  const hit = rc.intersectObject(probe, false)[0];
  return hit ? hit.point : aim.clone();
}

/** An orientation whose +Z faces `n`, its +Y as close to `up` as allowed, then rolled. */
function facing(n: V3, roll = 0, up = V(0, 1, 0)): THREE.Quaternion {
  const z = n.clone().normalize();
  const x = new THREE.Vector3().crossVectors(up, z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  return q.multiply(new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), roll));
}

/**
 * Fur tufts: fans of flat, pointed blades (a raised centre ridge, curling toward `curl`),
 * root colour fading to the tip colour, all in one geometry per part of the body.
 */
class Tufts {
  private pos: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];
  private r: () => number;
  constructor(seed: number) {
    this.r = mulberry32(seed);
  }
  add(at: V3, dir: V3, curl: V3, len: number, width: number, root: number, tip: number, blades = 3, spread = 0.32): void {
    const r = this.r;
    const Y = dir.clone().normalize();
    const c = curl.clone().addScaledVector(Y, -curl.dot(Y));
    if (c.lengthSq() < 1e-6) c.set(Y.y, -Y.x, 0.3).addScaledVector(Y, -0.3 * Y.z);
    const Z = c.normalize();
    const X = new THREE.Vector3().crossVectors(Y, Z);
    const c0 = new THREE.Color(root);
    const c1 = new THREE.Color(tip).multiplyScalar(0.85 + r() * 0.3);
    const N = 4;
    for (let b = 0; b < blades; b++) {
      const fan = blades === 1 ? 0 : (b / (blades - 1) - 0.5) * 2 * spread + (r() - 0.5) * 0.12;
      const L = len * (b === (blades - 1) / 2 ? 1 : 0.72 + r() * 0.2);
      const cs = Math.cos(fan);
      const sn = Math.sin(fan);
      const curlK = 0.22 + r() * 0.18;
      const base = this.pos.length / 3;
      for (let k = 0; k <= N; k++) {
        const t = k / N;
        const hw = width * 0.5 * Math.pow(1 - t, 0.85) * (1 + 0.25 * Math.sin(Math.PI * t));
        const ly = L * t;
        const lz = curlK * L * t * t;
        const col = c0.clone().lerp(c1, Math.pow(t, 1.3));
        for (const [lx, ridge] of [
          [-hw, 0],
          [0, hw * 0.4],
          [hw, 0],
        ]) {
          // Fan: turn the blade about Z, then into the tuft's frame.
          const fx = lx * cs - ly * sn;
          const fy = lx * sn + ly * cs;
          const fz = lz + ridge;
          this.pos.push(at.x + X.x * fx + Y.x * fy + Z.x * fz, at.y + X.y * fx + Y.y * fy + Z.y * fz, at.z + X.z * fx + Y.z * fy + Z.z * fz);
          this.col.push(col.r, col.g, col.b);
        }
        if (k < N) {
          const l0 = base + k * 3;
          const l1 = l0 + 3;
          this.idx.push(l0, l0 + 1, l1, l0 + 1, l1 + 1, l1, l0 + 1, l0 + 2, l1 + 1, l0 + 2, l1 + 2, l1 + 1);
        }
      }
    }
  }
  mesh(mat: THREE.Material, parent: THREE.Object3D, shadow = true): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = shadow;
    parent.add(m);
    return m;
  }
}

// Fur colours (tufts are vertex-coloured): charcoal roots, lighter grey tips so the mane
// reads against the dark; cream; blood-red tips.
const FUR_ROOT = 0x0e0f12;
const FUR_TIP = 0x3c3d46;
const CREAM_ROOT = 0x8c8170;
const CREAM_TIP = 0xd0c4ad;
const RED_TIP = 0xb8160c;

// ---------------------------------------------------------------- build

export function buildAlphaWolf(): AlphaWolf {
  const m = materials();
  const r = mulberry32(2026);
  const rand = (a: number, b: number) => a + (b - a) * r();
  const root = new THREE.Group();
  root.name = 'alphaWolf';
  const mesh = (g: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, shadow = true) => {
    const o = new THREE.Mesh(g, mat);
    o.castShadow = shadow;
    o.receiveShadow = true;
    parent.add(o);
    return o;
  };

  // ---------------------------------------------------------- spine: chest and hips
  const body = new THREE.Group();
  body.name = 'spine';
  root.add(body);
  const chest = new THREE.Group();
  chest.name = 'chest';
  chest.position.set(0, 1.45, 0.25);
  body.add(chest);
  const hips = new THREE.Group();
  hips.name = 'hips';
  hips.position.set(0, 1.42, -0.55);
  body.add(hips);

  // Front half: a broad, deep ribcage under high shoulders, closing at the breastbone.
  const torsoFrontGeo = loft(
    [V(0, -0.02, -0.5), V(0, -0.05, -0.25), V(0, -0.06, 0), V(0, -0.03, 0.25), V(0, 0.0, 0.48), V(0, 0.02, 0.64), V(0, 0.03, 0.74)],
    [
      [0.33, 0.32],
      [0.4, 0.41],
      [0.47, 0.5],
      [0.5, 0.54],
      [0.45, 0.5],
      [0.34, 0.4],
      [0.18, 0.24],
    ],
    24,
    0.045,
    3,
  );
  const torsoFront = mesh(torsoFrontGeo, m.fur, chest);
  // Back half: a lean, tucked waist swelling into heavy haunches.
  mesh(
    loft(
      [V(0, -0.02, 0.45), V(0, 0.0, 0.2), V(0, 0.02, -0.1), V(0, 0.02, -0.35), V(0, 0.0, -0.55), V(0, 0.0, -0.68)],
      [
        [0.37, 0.37],
        [0.31, 0.3],
        [0.32, 0.33],
        [0.35, 0.36],
        [0.28, 0.3],
        [0.13, 0.15],
      ],
      22,
      0.05,
      4,
    ),
    m.fur,
    hips,
  );
  // Shoulder blades: muscle swelling over the top of each front leg.
  for (const sx of [-1, 1]) {
    const blade = mesh(ellipsoid(0.16, 0.3, 0.22, 14), m.fur, chest);
    blade.position.set(sx * 0.36, 0.12, 0.3);
    blade.rotation.set(-0.35, 0, sx * 0.12);
  }

  // Jagged cream blaze laid over the middle of the chest.
  mesh(conform(torsoFrontGeo, V(0, -0.2, 0.6), V(0, -0.3, 1), V(0, 1, 0), 0.72, 0.95, 18, 24, 0.012), m.blaze, chest, false);

  // ---------------------------------------------------------- neck and head
  const NECK = 0.95;
  const HEAD = 0.12;
  const neckBase = new THREE.Group();
  neckBase.position.set(0, 0.2, 0.48);
  chest.add(neckBase);
  const neck = new THREE.Group();
  neck.name = 'neck';
  neck.rotation.x = NECK;
  neckBase.add(neck);
  mesh(
    loft([V(0, -0.2, 0), V(0, 0.12, 0.01), V(0, 0.4, 0), V(0, 0.62, -0.01)], [
      [0.36, 0.38],
      [0.31, 0.33],
      [0.25, 0.27],
      [0.21, 0.22],
    ], 18, 0.04, 5),
    m.fur,
    neck,
  );
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.57, 0);
  head.rotation.x = -NECK + HEAD;
  neck.add(head);
  const headYaw = new THREE.Group();
  head.add(headYaw);
  const H = headYaw;

  // Skull: broad behind, a defined stop at the brow, then a long tapering muzzle.
  const skullGeo = loft(
    [V(0, 0.05, -0.17), V(0, 0.05, -0.06), V(0, 0.045, 0.06), V(0, 0.025, 0.16), V(0, -0.005, 0.26), V(0, -0.03, 0.4), V(0, -0.045, 0.52), V(0, -0.05, 0.6)],
    [
      [0.13, 0.12],
      [0.23, 0.19],
      [0.26, 0.19],
      [0.2, 0.15],
      [0.135, 0.105],
      [0.115, 0.085],
      [0.095, 0.07],
      [0.065, 0.055],
    ],
    22,
    0.02,
    7,
  );
  mesh(skullGeo, m.fur, H);
  // Furred cheeks flaring out at the sides.
  for (const sx of [-1, 1]) {
    const ch = mesh(ellipsoid(0.12, 0.13, 0.15, 14), m.fur, H);
    ch.position.set(sx * 0.17, -0.07, -0.03);
    ch.rotation.y = sx * 0.3;
  }
  // Nose and the faintly glowing nostrils.
  mesh(ellipsoid(0.052, 0.038, 0.042, 12), m.nose, H).position.set(0, -0.022, 0.615);
  for (const sx of [-1, 1]) {
    const ns = mesh(ellipsoid(0.013, 0.009, 0.008, 8), m.nostril, H, false);
    ns.position.set(sx * 0.02, -0.03, 0.654);
    ns.rotation.z = sx * 0.4;
  }

  // Lower jaw: hinged under the cheeks, pale underneath, with fangs, tongue and gums.
  const jaw = new THREE.Group();
  jaw.name = 'jaw';
  jaw.position.set(0, -0.075, 0.0);
  H.add(jaw);
  mesh(
    loft([V(0, -0.02, 0.0), V(0, -0.04, 0.18), V(0, -0.045, 0.36), V(0, -0.045, 0.53)], [
      [0.15, 0.06],
      [0.12, 0.05],
      [0.09, 0.04],
      [0.06, 0.03],
    ], 14, 0, 11),
    m.fur,
    jaw,
  );
  mesh(ellipsoid(0.06, 0.022, 0.18, 12), m.cream, jaw).position.set(0, -0.078, 0.3);
  mesh(ellipsoid(0.065, 0.014, 0.2, 10), m.tongue, jaw, false).position.set(0, -0.012, 0.28);
  // The mouth's lining, seen when the jaws part.
  const palate = mesh(ellipsoid(0.085, 0.012, 0.25, 12), m.mouth, H, false);
  palate.position.set(0, -0.098, 0.33);
  const floor = mesh(ellipsoid(0.08, 0.01, 0.22, 12), m.mouth, jaw, false);
  floor.position.set(0, -0.02, 0.28);

  // Teeth: long curved fangs, incisors and a row of smaller teeth along each side.
  const tooth = (len: number, rad: number, bend: number) => {
    const g = new THREE.ConeGeometry(rad, len, 7, 4);
    g.translate(0, -len / 2, 0);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = -p.getY(i) / len;
      p.setZ(i, p.getZ(i) - bend * t * t * len);
    }
    g.computeVertexNormals();
    return g;
  };
  for (const sx of [-1, 1]) {
    const up = mesh(tooth(0.13, 0.021, 0.35), m.bone, H, false);
    up.position.set(sx * 0.08, -0.095, 0.46);
    up.rotation.z = sx * -0.06;
    const lo = mesh(tooth(0.095, 0.017, 0.3), m.bone, jaw, false);
    lo.position.set(sx * 0.052, -0.02, 0.44);
    lo.rotation.set(Math.PI, 0, sx * 0.05);
    for (let k = 0; k < 4; k++) {
      const z = 0.2 + k * 0.06;
      const t1 = mesh(tooth(0.035, 0.012, 0.1), m.bone, H, false);
      t1.position.set(sx * (0.1 - k * 0.006), -0.1, z);
      const t2 = mesh(tooth(0.03, 0.011, 0.1), m.bone, jaw, false);
      t2.position.set(sx * (0.085 - k * 0.007), -0.03, z - 0.02);
      t2.rotation.x = Math.PI;
    }
  }
  for (let k = 0; k < 6; k++) {
    const x = (k - 2.5) * 0.019;
    const t1 = mesh(tooth(0.035, 0.009, 0.05), m.bone, H, false);
    t1.position.set(x, -0.085, 0.565 - Math.abs(x) * 0.6);
    const t2 = mesh(tooth(0.03, 0.008, 0.05), m.bone, jaw, false);
    t2.position.set(x * 0.85, -0.03, 0.51 - Math.abs(x) * 0.6);
    t2.rotation.x = Math.PI;
  }

  // Tall pointed ears: charcoal outside, cream inside, cupped; the left one (on the
  // viewer's right, as in the reference) has a battle tear, a V notch near the tip.
  const ears: THREE.Group[] = [];
  const earX: number[] = [];
  for (const sx of [-1, 1]) {
    const torn = sx > 0;
    const outline = (k: number, base: number) => {
      const s = new THREE.Shape();
      s.moveTo(-0.095 * k, base);
      s.quadraticCurveTo(-0.08 * k, 0.2 * k, 0, 0.38 * k);
      if (torn) {
        s.lineTo(0.035 * k, 0.3 * k);
        s.lineTo(0.0, 0.215 * k);
        s.lineTo(0.07 * k, 0.2 * k);
      }
      s.quadraticCurveTo(0.085 * k, 0.15 * k, 0.095 * k, base);
      s.lineTo(-0.095 * k, base);
      return s;
    };
    const cup = (g: THREE.BufferGeometry, z0: number) => {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + z0 + 3.4 * p.getX(i) * p.getX(i));
      g.computeVertexNormals();
    };
    const outer = new THREE.ExtrudeGeometry(outline(1, 0), { depth: 0.03, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.01, bevelSegments: 2, curveSegments: 10 });
    cup(outer, -0.03);
    const inner = new THREE.ShapeGeometry(outline(0.78, 0.03), 10);
    cup(inner, 0.018);
    const ear = new THREE.Group();
    ear.position.set(sx * 0.13, 0.19, -0.05);
    ear.rotation.set(0.05, sx * 0.18, -sx * 0.24);
    H.add(ear);
    mesh(outer, m.fur, ear);
    const inn = mesh(inner, m.earIn, ear, false);
    inn.position.y = 0.01;
    ears.push(ear);
    earX.push(ear.rotation.x);
  }

  // Eyes: narrow slanted almonds set into the stop under a heavy brow, inner corner low.
  const almond = (w: number, top: number, bot: number) => {
    const s = new THREE.Shape();
    s.moveTo(-w, 0);
    s.quadraticCurveTo(-w * 0.1, top, w, bot * 0.25 + top * 0.25);
    s.quadraticCurveTo(w * 0.1, -bot, -w, 0);
    return new THREE.ShapeGeometry(s, 12);
  };
  for (const sx of [-1, 1]) {
    const n = V(sx * 0.62, 0.22, 0.75).normalize();
    const p = surfacePoint(skullGeo, V(sx * 0.11, 0.08, 0.18), n);
    const q = facing(n, sx * 0.32);
    const eyeG = new THREE.Group();
    eyeG.position.copy(p).addScaledVector(n, 0.003);
    eyeG.quaternion.copy(q);
    H.add(eyeG);
    // Local +X points to the outer corner on the left eye and the inner on the right:
    // mirror the right eye's shapes so both outer corners rise.
    const sock = almond(0.088, 0.046, 0.04).scale(sx, 1, 1);
    const iris = almond(0.072, 0.036, 0.03).scale(sx, 1, 1);
    mesh(sock, m.socket, eyeG, false).position.z = -0.001;
    mesh(iris, m.eye, eyeG, false).position.z = 0.002;
    const pupil = mesh(ellipsoid(0.0055, 0.02, 0.002, 8), m.pupil, eyeG, false);
    pupil.position.set(0.004 * sx, 0.003, 0.005);
    // Heavy brow ridge overhanging the eye.
    const brow = mesh(ellipsoid(0.095, 0.026, 0.04, 12), m.fur, eyeG);
    brow.position.set(-0.005 * sx, 0.058, -0.008);
    brow.rotation.z = 0.12 * sx;
    // Pale slanted brow mark along its top edge, rising toward the outer corner.
    const mark = mesh(ellipsoid(0.07, 0.007, 0.012, 10), m.brow, eyeG, false);
    mark.position.set(0.008 * sx, 0.082, 0.022);
    mark.rotation.z = 0.3 * sx;
  }
  // Crimson diamond running up the forehead between the brows.
  mesh(conform(skullGeo, V(0, 0.17, 0.16), V(0, 0.82, 0.57), V(0, 0, -1), 0.045, 0.19, 2, 10, 0.006), m.mark, H, false);

  // ---------------------------------------------------------- mane and fur
  // Collar: layers of long flat tufts all round the neck, flaring out and back over the
  // shoulders; longest at the sides and the nape, falling down over the throat.
  const mane = new Tufts(101);
  const maneRed = new Tufts(102);
  const throatDown = V(0, -Math.cos(NECK), Math.sin(NECK));
  for (let ring = 0; ring < 5; ring++) {
    const y = -0.04 + ring * 0.13;
    const rad = 0.36 - ring * 0.025;
    const count = 22 - ring * 2;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + ring * 0.37 + rand(-0.12, 0.12);
      const radial = V(Math.cos(a), 0, Math.sin(a));
      const at = V(Math.cos(a) * rad, y, Math.sin(a) * rad);
      const sideK = Math.abs(Math.cos(a));
      const throat = Math.sin(a) > 0.45;
      const dir = throat ? throatDown.clone().multiplyScalar(0.9).addScaledVector(radial, 0.45).add(V(0, -0.2, 0)) : radial.clone().multiplyScalar(0.75 + sideK * 0.25).add(V(0, -0.62, 0));
      const len = (throat ? 0.27 : 0.36 + sideK * 0.16) * (1 - ring * 0.05) + rand(0, 0.1);
      const red = !throat && ring >= 2 && k % 5 === 2;
      if (red) maneRed.add(at, dir, radial, len * 0.9, 0.05, FUR_ROOT, RED_TIP, 1);
      mane.add(at, dir, radial, len, 0.15, FUR_ROOT, FUR_TIP, 3, 0.34);
    }
  }
  const maneMesh = mane.mesh(m.tuft, neck);
  const maneRedMesh = maneRed.mesh(m.redTuft, neck, false);

  // Cheek ruffs flaring sideways and back, a few strands tipped blood red; fur over the
  // crown between the ears.
  const cheek = new Tufts(103);
  const cheekRed = new Tufts(104);
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 12; k++) {
      const y = -0.13 + (k % 6) * 0.04;
      const z = 0.08 - Math.floor(k / 6) * 0.1 + rand(-0.02, 0.02);
      const at = V(sx * (0.2 + rand(0, 0.04)), y, z);
      const dir = V(sx, 0.05 - (k % 6) * 0.06 + rand(-0.1, 0.1), -0.45 - rand(0, 0.3));
      const red = k === 3 || k === 9;
      if (red) cheekRed.add(at, dir, V(0, -1, -0.3), 0.3, 0.04, FUR_ROOT, RED_TIP, 1);
      else cheek.add(at, dir, V(0, -1, -0.3), 0.26 + rand(0, 0.12), 0.11, FUR_ROOT, FUR_TIP, 3, 0.3);
    }
    // Thin red streaks running back from the eyes.
    cheekRed.add(V(sx * 0.17, 0.06, 0.14), V(sx * 0.9, 0.1, -0.6), V(0, 1, 0), 0.2, 0.035, 0x1a0606, RED_TIP, 1);
  }
  for (let k = 0; k < 7; k++) {
    cheek.add(V(rand(-0.1, 0.1), 0.2, -0.04 - k * 0.025), V(rand(-0.3, 0.3), 0.35, -1), V(0, 1, 0), 0.2 + rand(0, 0.08), 0.1, FUR_ROOT, FUR_TIP, 3, 0.3);
  }
  const cheekMesh = cheek.mesh(m.tuft, H);
  cheekRed.mesh(m.redTuft, H, false);

  // Withers and back: a bristling crest along the top, flowing back.
  const back = new Tufts(105);
  for (let k = 0; k < 16; k++) {
    const z = 0.52 - k * 0.075;
    const top = 0.5 - Math.abs(z - 0.25) * 0.12;
    back.add(V(rand(-0.18, 0.18), top - 0.05, z), V(rand(-0.4, 0.4), 0.55, -1), V(0, 1, 0), 0.32 + rand(0, 0.12), 0.14, FUR_ROOT, FUR_TIP, 3, 0.35);
  }
  // Shaggy fringe under the deep chest, and cream tufts round the bottom of the blaze.
  for (let k = 0; k < 14; k++) {
    const z = 0.45 - k * 0.07;
    back.add(V(rand(-0.3, 0.3), -0.5, z), V(rand(-0.3, 0.3), -1, -0.35), V(0, 0, -1), 0.24 + rand(0, 0.1), 0.12, FUR_ROOT, FUR_TIP, 3, 0.3);
  }
  for (let k = 0; k < 7; k++) {
    const x = (k - 3) * 0.075;
    back.add(V(x, -0.52 + Math.abs(x) * 0.2, 0.5 - Math.abs(x) * 0.25), V(x, -1, 0.25), V(0, 0, 1), 0.22 + rand(0, 0.08), 0.12, CREAM_ROOT, CREAM_TIP, 3, 0.3);
  }
  // Ruff over the shoulders.
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 6; k++) back.add(V(sx * 0.46, 0.15 - k * 0.06, 0.38 - k * 0.04), V(sx, -0.3, -0.7), V(0, -1, 0), 0.26 + rand(0, 0.08), 0.13, FUR_ROOT, FUR_TIP, 3, 0.3);
  }
  back.mesh(m.tuft, chest);
  const rump = new Tufts(106);
  for (let k = 0; k < 12; k++) {
    const z = 0.35 - k * 0.08;
    rump.add(V(rand(-0.15, 0.15), 0.33, z), V(rand(-0.3, 0.3), 0.3, -1), V(0, 1, 0), 0.22 + rand(0, 0.08), 0.12, FUR_ROOT, FUR_TIP, 3, 0.3);
  }
  for (const sx of [-1, 1]) for (let k = 0; k < 4; k++) rump.add(V(sx * 0.33, -0.05 - k * 0.07, -0.25 - k * 0.04), V(sx * 0.6, -0.4, -1), V(0, -1, 0), 0.22, 0.12, FUR_ROOT, FUR_TIP, 3, 0.3);
  rump.mesh(m.tuft, hips);

  // ---------------------------------------------------------- legs
  interface Leg extends WolfLeg {
    front: boolean;
    side: number;
    rest: [number, number, number];
    foot: THREE.Group;
  }
  const legs: Leg[] = [];
  const PAD = 0.06;
  const buildLeg = (parent: THREE.Group, at: V3, front: boolean, side: number) => {
    const upper = new THREE.Group();
    upper.position.copy(at);
    parent.add(upper);
    const L1 = front ? 0.6 : 0.58;
    const L3 = front ? 0.14 : 0.28;
    const a1 = front ? 0.22 : -0.5;
    const a2 = front ? -0.3 : 1.0;
    const a3 = -(a1 + a2);
    // The paw reaches the ground: solve the lower segment from the rest angles.
    const jointY = parent.position.y + at.y;
    const L2 = (jointY - PAD - L3 - L1 * Math.cos(a1)) / Math.cos(a1 + a2);
    mesh(
      loft([V(0, 0.15, 0), V(0, -L1 * 0.4, 0.02 * side), V(0, -L1, 0)], front
        ? [
            [0.22, 0.27],
            [0.17, 0.21],
            [0.12, 0.13],
          ]
        : [
            [0.26, 0.33],
            [0.21, 0.28],
            [0.125, 0.14],
          ], 14, 0.06, front ? 21 : 23),
      m.fur,
      upper,
    );
    const lower = new THREE.Group();
    lower.position.set(0, -L1, 0);
    upper.add(lower);
    mesh(
      loft([V(0, 0.05, 0), V(0, -L2 * 0.45, front ? 0.01 : -0.015), V(0, -L2, 0)], front
        ? [
            [0.12, 0.13],
            [0.1, 0.11],
            [0.085, 0.09],
          ]
        : [
            [0.14, 0.15],
            [0.1, 0.12],
            [0.08, 0.085],
          ], 12, 0.04, front ? 25 : 27),
      m.fur,
      lower,
    );
    const paw = new THREE.Group();
    paw.position.set(0, -L2, 0);
    lower.add(paw);
    mesh(loft([V(0, 0.03, 0), V(0, -L3, 0.015)], [
      [0.085, 0.09],
      [0.08, 0.085],
    ], 10, 0, 29), m.fur, paw);
    // A wide paw: pad, four toes and dark curved claws.
    const foot = new THREE.Group();
    foot.position.set(0, -L3, 0);
    paw.add(foot);
    mesh(ellipsoid(0.13, 0.058, 0.16, 12), m.fur, foot).position.set(0, -0.002, 0.05);
    for (let k = 0; k < 4; k++) {
      const x = (k - 1.5) * 0.06;
      const zt = 0.17 - Math.abs(k - 1.5) * 0.028;
      mesh(ellipsoid(0.042, 0.036, 0.055, 8), m.fur, foot).position.set(x, -0.024, zt);
      const claw = tooth(0.075, 0.011, 0.5);
      claw.rotateX(-Math.PI / 2);
      const c = mesh(claw, m.claw, foot, false);
      c.position.set(x * 1.05, -0.03, zt + 0.035);
      c.rotation.x = 0.35;
    }
    upper.rotation.x = a1;
    lower.rotation.x = a2;
    paw.rotation.x = a3;
    legs.push({ upper, lower, paw, foot, front, side, rest: [a1, a2, a3] });
    return upper;
  };
  // Order: left front (+X), right front, left hind, right hind.
  const legLF = buildLeg(chest, V(0.3, -0.12, 0.42), true, 1);
  const legRF = buildLeg(chest, V(-0.3, -0.12, 0.42), true, -1);
  const legLH = buildLeg(hips, V(0.28, -0.02, -0.28), false, 1);
  const legRH = buildLeg(hips, V(-0.28, -0.02, -0.28), false, -1);
  // Feathering behind the elbows and the thighs.
  for (const [g, front] of [
    [legLF, true],
    [legRF, true],
    [legLH, false],
    [legRH, false],
  ] as const) {
    const fe = new Tufts(front ? 107 : 108);
    for (let k = 0; k < 5; k++) fe.add(V(rand(-0.06, 0.06), (front ? -0.28 : -0.12) - k * 0.06, front ? -0.13 : -0.2), V(rand(-0.2, 0.2), -0.55, -1), V(0, -1, 0), (front ? 0.2 : 0.24) + rand(0, 0.06), 0.11, FUR_ROOT, FUR_TIP, 3, 0.28);
    fe.mesh(m.tuft, g);
  }

  // ---------------------------------------------------------- tail
  const tail: THREE.Group[] = [];
  const tailRest = [-2.2, -0.22, -0.2];
  let tParent: THREE.Object3D = hips;
  let tPos = V(0, 0.12, -0.6);
  for (let k = 0; k < 3; k++) {
    const seg = new THREE.Group();
    seg.name = `tail${k}`;
    seg.position.copy(tPos);
    seg.rotation.x = tailRest[k];
    tParent.add(seg);
    const L = 0.36;
    const r0 = [0.14, 0.13, 0.1][k];
    mesh(loft([V(0, -0.02, 0), V(0, L * 0.5, 0), V(0, L + 0.03, 0)], [
      [r0, r0],
      [r0 * 1.05, r0 * 1.05],
      [r0 * 0.85, r0 * 0.85],
    ], 12, 0.05, 31 + k), m.fur, seg);
    const tt = new Tufts(110 + k);
    const rings = 3;
    for (let ring = 0; ring < rings; ring++) {
      for (let j = 0; j < 8; j++) {
        const a = (j / 8) * Math.PI * 2 + ring * 0.4;
        const radial = V(Math.cos(a), 0, Math.sin(a));
        tt.add(V(Math.cos(a) * r0 * 0.8, 0.04 + ring * (L / rings), Math.sin(a) * r0 * 0.8), radial.clone().multiplyScalar(0.55).add(V(0, 1, 0)), radial, 0.3 + rand(0, 0.1) - k * 0.03, 0.14, FUR_ROOT, FUR_TIP, 3, 0.3);
      }
    }
    if (k === 2) for (let j = 0; j < 5; j++) tt.add(V(0, L, 0), V(rand(-0.3, 0.3), 1, rand(-0.3, 0.3)), V(0, 0, 1), 0.34, 0.15, FUR_ROOT, FUR_TIP, 3, 0.4);
    tt.mesh(m.tuft, seg);
    tail.push(seg);
    tParent = seg;
    tPos = V(0, L, 0);
  }

  // ---------------------------------------------------------- embers
  const embers = new PuffEmitter(16, { life: 1.8, rise: 0.55, spread: 0.7, size0: 0.12, size1: 0.03, alpha: 0.85, color: 0xff3a10, color2: 0x7a0a04, additive: true });
  const smoke = new PuffEmitter(10, { life: 2.4, rise: 0.3, spread: 0.6, size0: 0.3, size1: 0.8, alpha: 0.18, color: 0x161010, color2: 0x0a0606, additive: false });
  embers.wind.set(0.2, 0, -0.1);
  smoke.wind.set(0.3, 0, -0.1);
  const fx = [embers, smoke];

  // ---------------------------------------------------------- animation
  const st = { t: 0, gait: 0, moveW: 0, runW: 0, atkW: 0, atk: 1, bite: 0.5, roarT: -1, deadT: -1, look: 0, side: r() < 0.5 ? 1 : -1 };
  const glowMats: [THREE.MeshStandardMaterial, number][] = [
    [m.eye, m.eye.emissiveIntensity],
    [m.mark, m.mark.emissiveIntensity],
    [m.nostril, m.nostril.emissiveIntensity],
    [m.redTuft, m.redTuft.emissiveIntensity],
  ];
  const tmp = new THREE.Vector3();
  const hipPivot = V(0, 1.42, -0.8);
  const leg = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const tailD = [
    [0, 0],
    [0, 0],
    [0, 0],
  ];

  /** One leg's swing at phase `th`: reach (`amp`) and the fold of the lifted leg. */
  const stride = (i: number, th: number, amp: number, lift: number, w: number) => {
    const l = legs[i];
    const s = Math.sin(th);
    const up = Math.max(0, Math.cos(th));
    const u = -amp * s;
    leg[i][0] += u * w;
    if (l.front) {
      leg[i][1] += -0.35 * up * lift * w;
      leg[i][2] += 1.3 * up * lift * w;
    } else {
      leg[i][1] += 0.75 * up * lift * w;
      leg[i][2] += -0.75 * up * lift * w;
    }
  };

  const wolf: AlphaWolf = {
    root,
    mats: [m.fur, m.cream, m.blaze, m.tuft, m.earIn],
    fx,
    rig: { spine: body, chest, hips, neck, head, jaw, tail, legs },
    mode: 'idle',
    updateAnim(dt, p) {
      st.t += dt;
      wolf.mode = p.mode;
      const t = st.t;
      const k = (rate: number) => 1 - Math.exp(-rate * dt);
      for (const l of leg) l.fill(0);
      for (const d of tailD) d.fill(0);
      let bodyY = 0;
      let bodyZ = 0;
      let pitch = 0;
      let roll = 0;
      let chestP = 0;
      let hipsP = 0;
      let neckP = 0;
      let headP = 0;
      let jawX = 0.05;
      let earBack = 0;
      let maneK = 1;
      let breath = 0;
      let glow = 1;
      let fall = 0;

      if (p.mode === 'death') {
        st.deadT = st.deadT < 0 ? 0 : st.deadT + dt;
        const d = st.deadT;
        // Legs buckle, then it rolls onto its side; the legs fold, the glow fades.
        const buckle = ss(0, 0.5, d);
        fall = ss(0.25, 1.2, d);
        for (let i = 0; i < 4; i++) {
          const f = legs[i].front;
          leg[i][0] += (f ? 0.45 : -0.55) * buckle + (f ? -0.35 : 0.3) * fall;
          leg[i][1] += (f ? -0.9 : 0.95) * buckle;
          leg[i][2] += (f ? 0.7 : -0.5) * buckle;
        }
        bodyY -= 0.4 * buckle;
        neckP += 0.2 * buckle + 0.4 * fall;
        headP += 0.3 * fall;
        jawX = 0.05 + 0.3 * fall;
        earBack = 0.5 * fall;
        maneK = 1 - 0.08 * fall;
        tailD[0][0] -= 0.3 * fall;
        glow = 1 - ss(0.3, 2.0, d);
      } else {
        st.deadT = -1;
        // Locomotion weights from the ground speed (walk below ~2 m/s, gallop above).
        const moving = p.mode === 'walk' || p.mode === 'run' || p.speed > 0.3;
        st.moveW += ((moving ? 1 : 0) - st.moveW) * k(5);
        st.runW += ((p.mode === 'run' || p.speed > 3 ? 1 : 0) - st.runW) * k(4);
        const mw = st.moveW;
        const rw = st.runW;
        const strideLen = THREE.MathUtils.lerp(1.7, 3.4, rw);
        st.gait += (dt * Math.max(0.35, p.speed)) / strideLen;
        const g = st.gait * Math.PI * 2;

        // Idle: heavy breathing, head low and staring, jaws parted, a slow tail.
        breath = Math.sin(t * 1.5);
        const iw = 1 - mw;
        neckP += 0.16 * iw;
        headP += 0.2 * iw;
        jawX += (0.06 + 0.05 * (breath * 0.5 + 0.5)) * iw;
        roll += 0.018 * Math.sin(t * 0.7) * iw;
        chestP -= 0.02 * breath * iw;
        maneK += 0.035 * breath * iw;
        for (let j = 0; j < 3; j++) tailD[j][1] += Math.sin(t * 0.9 - j * 0.7) * (0.12 + j * 0.06) * iw;

        // Walk: diagonal pairs (left fore with right hind), knees and wrists folding.
        const ww = mw * (1 - rw);
        if (ww > 0.001) {
          const ph = [0, 0.5, 0.5, 0];
          for (let i = 0; i < 4; i++) stride(i, g + ph[i] * Math.PI * 2, legs[i].front ? 0.36 : 0.32, 0.75, ww);
          bodyY += 0.025 * Math.cos(g * 2) * ww;
          roll += 0.025 * Math.sin(g) * ww;
          neckP += (0.1 + 0.04 * Math.sin(g * 2)) * ww;
          hipsP += 0.03 * Math.sin(g) * ww;
          for (let j = 0; j < 3; j++) tailD[j][1] += Math.sin(g - j * 0.6) * (0.1 + j * 0.05) * ww;
        }
        // Gallop: the fores reach together, the hinds drive together, the spine
        // gathers and stretches with each bound; ears back, jaws open, tail streaming.
        if (rw > 0.001) {
          const w = mw * rw;
          const ph = [0, 0.1, 0.55, 0.65];
          for (let i = 0; i < 4; i++) stride(i, g + ph[i] * Math.PI * 2, legs[i].front ? 0.72 : 0.62, 1, w);
          const flex = -Math.sin(g);
          chestP += 0.1 * flex * w;
          hipsP -= 0.13 * flex * w;
          bodyY += (0.07 * Math.cos(g + 0.6) - 0.04) * w;
          pitch += 0.05 * Math.sin(g) * w;
          neckP += (0.32 + 0.05 * Math.sin(g)) * w;
          headP -= 0.22 * w;
          jawX += 0.25 * w;
          earBack += 0.75 * w;
          tailD[0][0] += 0.6 * w;
          for (let j = 0; j < 3; j++) tailD[j][0] += 0.08 * Math.sin(g - j * 0.8) * w;
        }

        // Attack: crouch and pull back, then lunge with the neck shooting out and the
        // jaws gaping, snap them shut at the bite, and recover.
        const attacking = p.mode === 'attack';
        if (attacking) {
          st.atk = THREE.MathUtils.clamp(p.attack ?? 0, 0, 1);
          st.bite = p.bite ?? 0.5;
        }
        st.atkW += ((attacking ? 1 : 0) - st.atkW) * k(attacking ? 14 : 5);
        if (st.atkW > 0.001) {
          const a = st.atk;
          const b = st.bite;
          const w = st.atkW;
          const crouch = ss(0, b * 0.8, a) * (1 - ss(b * 0.8, b, a));
          const lunge = ss(b * 0.75, b, a) * (1 - ss(b + 0.08, 1, a));
          const gape = ss(b * 0.25, b * 0.85, a) * (1 - ss(b * 0.92, b + 0.02, a));
          const after = ss(b + 0.02, b + 0.15, a) * (1 - ss(0.7, 1, a));
          bodyY -= 0.2 * crouch * w;
          bodyZ += (-0.2 * crouch + 0.45 * lunge) * w;
          pitch += 0.06 * crouch * w;
          for (let i = 0; i < 4; i++) {
            if (legs[i].front) {
              leg[i][0] += (0.3 * crouch - 0.45 * lunge) * w;
              leg[i][1] += -0.45 * crouch * w;
            } else {
              leg[i][0] += (-0.3 * crouch + 0.3 * lunge) * w;
              leg[i][1] += 0.55 * crouch * w;
              leg[i][2] += -0.25 * crouch * w;
            }
          }
          neckP += (0.3 * crouch + 0.5 * lunge) * w;
          headP += (-0.25 * crouch - 0.35 * lunge) * w;
          jawX += (0.8 * gape + 0.15 * after) * w;
          earBack += 0.6 * (crouch + lunge) * w;
          maneK += 0.1 * lunge * w;
        }

        // Roar: chest and head up, jaws wide and shaking, mane bristling.
        st.roarT = p.mode === 'roar' ? (st.roarT < 0 ? 0 : st.roarT + dt) : -1;
        if (st.roarT >= 0) {
          const e = ss(0, 0.25, st.roarT) * (1 - ss(1.15, 1.4, st.roarT));
          pitch -= 0.1 * e;
          chestP -= 0.08 * e;
          bodyY += 0.05 * e;
          neckP -= 0.5 * e;
          headP -= 0.4 * e;
          jawX += (0.85 + 0.05 * Math.sin(t * 38)) * e;
          maneK += 0.3 * e;
          earBack += 0.35 * e;
          leg[0][0] -= 0.1 * e;
          leg[1][0] -= 0.1 * e;
        }
      }

      // Apply. The body pitches about the hind hips so the hind paws stay planted.
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      body.rotation.set(pitch, 0, roll);
      body.position.set(0, hipPivot.y - (hipPivot.y * cp - hipPivot.z * sp) + bodyY, hipPivot.z - (hipPivot.y * sp + hipPivot.z * cp) + bodyZ);
      chest.rotation.x = chestP;
      hips.rotation.x = hipsP;
      torsoFront.scale.set(1 + 0.03 * breath, 1 + 0.035 * breath, 1);
      st.look += (THREE.MathUtils.clamp(p.mode === 'death' ? 0 : (p.look ?? 0), -0.8, 0.8) - st.look) * k(4);
      neckBase.rotation.y = st.look * 0.55;
      headYaw.rotation.y = st.look * 0.45;
      neck.rotation.x = NECK + neckP;
      head.rotation.x = -NECK + HEAD + headP;
      jaw.rotation.x = THREE.MathUtils.clamp(jawX, 0, 0.85);
      maneMesh.scale.set(maneK, 1, maneK);
      maneRedMesh.scale.copy(maneMesh.scale);
      cheekMesh.scale.setScalar(0.5 + maneK * 0.5);
      for (let i = 0; i < 2; i++) ears[i].rotation.x += (earX[i] - earBack * 0.9 - ears[i].rotation.x) * k(10);
      for (let i = 0; i < 4; i++) {
        const l = legs[i];
        l.upper.rotation.x = l.rest[0] + leg[i][0];
        l.lower.rotation.x = l.rest[1] + leg[i][1];
        // The pastern stays upright unless the gait folds it.
        l.paw.rotation.x = -(l.upper.rotation.x + l.lower.rotation.x) + leg[i][2];
        l.foot.rotation.x = -leg[i][2] * 0.4;
      }
      for (let j = 0; j < 3; j++) {
        tail[j].rotation.x = tailRest[j] + tailD[j][0];
        tail[j].rotation.z = tailD[j][1];
      }
      root.rotation.z = st.side * 1.45 * fall;
      root.position.y = 0.4 * fall;
      for (const [mat, base] of glowMats) mat.emissiveIntensity = base * glow;

      // Embers and dark wisps rising off the mane and chest.
      chest.localToWorld(tmp.set(0, 0.25, 0.55));
      for (const f of fx) {
        f.origin.copy(tmp);
        f.points.visible = glow > 0.5 && f.points.visible;
        f.update(dt);
      }
    },
  };
  return wolf;
}
