import * as THREE from 'three';
import { mulberry32 } from '../core/math';

/**
 * Photographed CC0 flora from Poly Haven (see ASSETS_LICENSE.md): the grass tuft strip
 * (grass_medium_02), the periwinkle and lesser celandine atlases. Every card below is mapped
 * onto one exact island of its atlas (pixel boxes measured on the 1024 px source, the shipped
 * 512 px texture keeps the same fractions), so no card shows an empty corner or a half-cut leaf.
 */

const loader = new THREE.TextureLoader();
const cache = new Map<string, THREE.Texture>();

/** An sRGB, mip-mapped, clamped photo texture from public/assets/textures. */
export function floraTexture(file: string): THREE.Texture {
  let t = cache.get(file);
  if (t) return t;
  t = loader.load(`assets/textures/${file}`);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 4;
  cache.set(file, t);
  return t;
}

/** Keeps the up-leaning normal on both faces of a double-sided card (no black backs). */
export function keepFrontNormals(mat: THREE.Material, key: string): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''),
    );
  };
  const prevKey = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => `${prevKey}-${key}`;
}

class CardBuilder {
  pos: number[] = [];
  uv: number[] = [];
  nrm: number[] = [];
  idx: number[] = [];

  /**
   * A quad grid (cols × rows) from a function giving each vertex's position, mapped onto the
   * pixel box [x0,y0,x1,y1] of a 1024 px atlas (u along s, v along t; t = 0 is the box bottom).
   */
  grid(cols: number, rows: number, box: readonly number[], at: (s: number, t: number) => THREE.Vector3, normal: (s: number, t: number) => THREE.Vector3): void {
    const base = this.pos.length / 3;
    const [x0, y0, x1, y1] = box;
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const s = i / cols;
        const t = j / rows;
        const p = at(s, t);
        const n = normal(s, t);
        this.pos.push(p.x, p.y, p.z);
        this.nrm.push(n.x, n.y, n.z);
        // Image rows go down; texture v goes up (flipY).
        this.uv.push((x0 + (x1 - x0) * s) / 1024, 1 - (y1 - (y1 - y0) * t) / 1024);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = base + j * (cols + 1) + i;
        const b = a + 1;
        const c = a + cols + 1;
        const d = c + 1;
        this.idx.push(a, b, d, a, d, c);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * A wild grass tuft: four curved cards in a loose star, each showing a different stretch of the
 * blade strip, 3 rows tall (24 triangles). Roots at y = 0, ~0.5 m tall before instance scale.
 * Normals lean up so the tuft takes the ground's light from every side.
 */
export function grassTuftGeometry(CARDS = 4): THREE.BufferGeometry {
  const r = mulberry32(31);
  const cb = new CardBuilder();
  // Fewer cards are a little wider so the tuft keeps its body.
  const wide = 4 / CARDS;
  for (let k = 0; k < CARDS; k++) {
    const yaw = (k / CARDS) * Math.PI + (r() - 0.5) * 0.35;
    const ax = Math.cos(yaw);
    const az = Math.sin(yaw);
    // Card normal (horizontal) and a small offset so the cards do not all cross in one line.
    const nx = -az;
    const nz = ax;
    const off = (r() - 0.5) * 0.08;
    const cx = nx * off;
    const cz = nz * off;
    const w = (0.5 + r() * 0.14) * Math.sqrt(wide);
    const h = 0.46 + r() * 0.12;
    const bow = (r() < 0.5 ? -1 : 1) * (0.05 + r() * 0.05);
    const lean = 0.05 + r() * 0.08;
    // A different window of the 1024 px strip per card (about half its width).
    const u0 = 8 + r() * 470;
    const box = [u0, 0, u0 + 520, 1024];
    const n = new THREE.Vector3(nx * 0.35, 1, nz * 0.35).normalize();
    cb.grid(1, 3, box, (s, t) => {
      const across = (s - 0.5) * w * (1 - 0.18 * t);
      // Bend outward along the card's normal, more toward the tips; tips also splay sideways.
      const out = bow * t * t + lean * t;
      return new THREE.Vector3(cx + ax * across * (1 + 0.15 * t) + nx * out, h * t, cz + az * across * (1 + 0.15 * t) + nz * out);
    }, () => n);
  }
  return cb.build();
}

// ---------------------------------------------------------------- wildflowers

type Box = readonly [number, number, number, number];

/** Periwinkle atlas islands (1024 px boxes). Leaves: petiole on the left unless flagged. */
const PERI_FLOWERS: Box[] = [[296, 252, 540, 500], [816, 612, 992, 792]];
const PERI_LEAVES: { box: Box; baseRight?: boolean }[] = [
  { box: [600, 68, 768, 148] },
  { box: [208, 120, 380, 204] },
  { box: [584, 272, 776, 372], baseRight: true },
  { box: [560, 676, 764, 776] },
  { box: [324, 816, 624, 992] },
  { box: [620, 816, 896, 996] },
];
/** Celandine atlas islands: three flower heads, four heart leaves (stem sinus at the bottom). */
const CELA_FLOWERS: Box[] = [[288, 756, 420, 892], [468, 836, 576, 948], [78, 858, 190, 978]];
const CELA_LEAVES: Box[] = [[30, 10, 222, 214], [444, 44, 616, 222], [764, 128, 984, 336], [570, 300, 730, 450]];

/** A leaf card from its stalk end outward along +X, rising then arching down, folded on its rib. */
function leafCard(cb: CardBuilder, box: Box, baseRight: boolean, length: number, yaw: number, rise: number, y0: number, start: number): void {
  const aspect = (box[3] - box[1]) / (box[2] - box[0]);
  const width = length * aspect;
  const ca = Math.cos(yaw);
  const sa = Math.sin(yaw);
  const place = (along: number, across: number, up: number) => new THREE.Vector3(ca * along - sa * across, up, sa * along + ca * across);
  cb.grid(3, 2, box, (s, t) => {
    // s runs along the image x; the stalk end sits at s = 0 (or 1 when flagged).
    const a = baseRight ? 1 - s : s;
    const along = start + a * length;
    const across = (t - 0.5) * width;
    // A gentle arch (up then down at the tip) and a V fold along the midrib.
    const up = y0 + Math.sin(a * Math.PI * 0.85) * rise + Math.abs(t - 0.5) * width * 0.35;
    return place(along, across, up);
  }, () => UP);
}

/** A flower head card: roughly facing up, tilted toward the outside, a slight cup. */
function flowerCard(cb: CardBuilder, box: Box, size: number, x: number, y: number, z: number, tiltX: number, tiltZ: number): void {
  const aspect = (box[3] - box[1]) / (box[2] - box[0]);
  const n = new THREE.Vector3(tiltX, 1, tiltZ).normalize();
  // An orthonormal frame on the tilted face.
  const ex = new THREE.Vector3(1, 0, 0).sub(n.clone().multiplyScalar(n.x)).normalize();
  const ez = new THREE.Vector3().crossVectors(ex, n).normalize();
  cb.grid(2, 2, box, (s, t) => {
    const a = (s - 0.5) * size;
    const b = (t - 0.5) * size * aspect;
    const cup = (Math.abs(s - 0.5) + Math.abs(t - 0.5)) * size * 0.25;
    return new THREE.Vector3(x, y, z).addScaledVector(ex, a).addScaledVector(ez, b).addScaledVector(n, cup);
  }, () => n);
}

/** A thin stalk: one bent card mapped onto a stem stretch of the leaf rib (uses the leaf's own colour). */
function stalk(cb: CardBuilder, box: Box, x: number, z: number, top: number): void {
  // The first 12 % of a leaf box is its pale petiole: a cheap, matching stem colour.
  const b: Box = [box[0], box[1] + (box[3] - box[1]) * 0.42, box[0] + (box[2] - box[0]) * 0.12, box[1] + (box[3] - box[1]) * 0.58];
  const yaw = Math.atan2(z, x) + Math.PI / 2;
  const ca = Math.cos(yaw) * 0.006;
  const sa = Math.sin(yaw) * 0.006;
  cb.grid(1, 2, b, (s, t) => new THREE.Vector3(x * t * 0.85 + (s - 0.5) * 2 * ca, top * t, z * t * 0.85 + (s - 0.5) * 2 * sa), () => UP);
}

/**
 * A periwinkle clump (~0.5 m across): a rosette of 7 glossy leaves near the ground and 3 open
 * flowers held just above them on short stalks. 20 cards.
 */
export function periwinkleGeometry(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed);
  const cb = new CardBuilder();
  for (let k = 0; k < 7; k++) {
    const L = PERI_LEAVES[(k + seed) % PERI_LEAVES.length];
    const yaw = (k / 7) * Math.PI * 2 + (r() - 0.5) * 0.6;
    leafCard(cb, L.box, !!L.baseRight, 0.13 + r() * 0.06, yaw, 0.03 + r() * 0.04, 0.02 + (k % 2) * 0.04, 0.01 + r() * 0.04);
  }
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + r() * 1.2;
    const d = 0.04 + r() * 0.1;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const y = 0.13 + r() * 0.07;
    stalk(cb, PERI_LEAVES[0].box, x, z, y);
    flowerCard(cb, PERI_FLOWERS[k % 2], 0.075 + r() * 0.02, x, y, z, Math.cos(a) * 0.35, Math.sin(a) * 0.35);
  }
  return cb.build();
}

/**
 * A lesser celandine clump: 5 heart leaves on short stalks, half raised, and 4 glossy yellow
 * stars facing the sky. 13 cards.
 */
export function celandineGeometry(seed: number): THREE.BufferGeometry {
  const r = mulberry32(seed);
  const cb = new CardBuilder();
  for (let k = 0; k < 5; k++) {
    const box = CELA_LEAVES[(k + seed) % CELA_LEAVES.length];
    const yaw = (k / 5) * Math.PI * 2 + (r() - 0.5) * 0.7;
    const size = 0.09 + r() * 0.04;
    const raise = 0.25 + r() * 0.45;
    const aspect = (box[2] - box[0]) / (box[3] - box[1]);
    const out = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const stemTop = 0.03 + r() * 0.05;
    const reach = 0.04 + r() * 0.05;
    // The leaf's sinus (image bottom, t = 0) sits on its stalk; the blade opens outward, tipped up by `raise`.
    const dir = out.clone().multiplyScalar(Math.cos(raise)).add(new THREE.Vector3(0, Math.sin(raise), 0));
    const n = new THREE.Vector3().crossVectors(side, dir).normalize();
    if (n.y < 0) n.negate();
    const base = out.clone().multiplyScalar(reach).setY(stemTop);
    cb.grid(2, 2, box, (s, t) => base.clone().addScaledVector(side, (s - 0.5) * size * aspect).addScaledVector(dir, t * size).addScaledVector(n, -Math.abs(s - 0.5) * size * 0.2), () => n.clone().lerp(UP, 0.4).normalize());
    stalk(cb, CELA_LEAVES[1], base.x, base.z, stemTop);
  }
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + r() * 1.3;
    const d = 0.03 + r() * 0.09;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const y = 0.1 + r() * 0.08;
    stalk(cb, CELA_LEAVES[1], x, z, y);
    flowerCard(cb, CELA_FLOWERS[(k + seed) % 3], 0.05 + r() * 0.015, x, y, z, Math.cos(a) * 0.25, Math.sin(a) * 0.25);
  }
  return cb.build();
}

/** Merges a few seeded clumps side by side into one wider bed piece (still one draw). */
export function flowerPatchGeometry(make: (seed: number) => THREE.BufferGeometry, seeds: number[]): THREE.BufferGeometry {
  const parts = seeds.map((s, i) => {
    const g = make(s);
    const a = i * 2.4;
    const d = i === 0 ? 0 : 0.22 + 0.06 * i;
    g.rotateY(i * 1.7);
    g.translate(Math.cos(a) * d, 0, Math.sin(a) * d);
    return g;
  });
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (const g of parts) {
    const base = pos.length / 3;
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    uv.push(...(g.attributes.uv.array as Float32Array));
    const ia = g.index!.array;
    for (let i = 0; i < ia.length; i++) idx.push(base + ia[i]);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}
