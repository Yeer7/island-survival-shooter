import * as THREE from 'three';
import { AssetLibrary } from '../assets/assets';
import { mulberry32 } from '../core/math';
import { Terrain } from './terrain';
import { addLeafTranslucency, addWind } from './vegetation';
import { keepFrontNormals } from './flora';

const CELL = 6;
/** Instance buffer size: enough for the High preset's radius. */
const CAPACITY = 13000;
/** Stratified grid per 6 m cell: one tuft per 0.6 m sub-cell, jittered inside it. */
const GRID = 10;
const PER_CELL = GRID * GRID;
const REBUILD_STEP = 6;

interface Cell {
  /** Packed matrices (16 floats each) and colours (3 floats each). */
  m: Float32Array;
  c: Float32Array;
  x: Float32Array;
  z: Float32Array;
  n: number;
}

/**
 * Wild grass (photographed Poly Haven grass_medium_02 blades on 4 curved cards per tuft,
 * ~0.3-0.75 m) carpeting the terrain around the
 * player. Clumps are generated per 6 m cell (deterministically, cached) and the
 * instance buffer is refilled from the cells inside a 75 m disc whenever the
 * player has moved a few metres, so the whole island reads as grassy at one
 * draw call. Normals point straight up so every blade takes the ground's light
 * and no face ever turns black.
 */
export class GrassField {
  readonly mesh: THREE.InstancedMesh;
  private cells = new Map<number, Cell>();
  private center = new THREE.Vector2(1e9, 1e9);
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  /** Grass reaches this far (m); full density to `full`, then it thins and shrinks away. */
  private radius = 36;
  private full = 16;
  private cap = 6800;

  /** Draw distance from the quality preset (26 / 36 / 48 m). */
  setRadius(r: number): void {
    this.radius = r;
    this.full = r * 0.45;
    // ~2.8 tufts per m² at full density, thinning past `full`: about 60 % of the full disc.
    this.cap = Math.min(CAPACITY, Math.round(Math.PI * r * r * (PER_CELL / (CELL * CELL)) * 0.6));
    this.center.set(1e9, 1e9);
  }

  constructor(private terrain: Terrain, lib: AssetLibrary, private bare: { x: number; z: number; r: number }[] = [], private blocked: ((x: number, z: number) => boolean) | null = null) {
    void lib;
    // Opaque 3D blades (no alpha test, so the GPU's early depth test culls hidden blades):
    // a soft vertical ramp from olive roots to pale sunlit tips in vertex colours, tinted per
    // tuft.
    const geo = denseTuftGeometry();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, color: 0xffffff, roughness: 0.88, metalness: 0, side: THREE.DoubleSide });
    addWind(mat, 0.08, 0.14);
    // DoubleSide normally flips the normal on back faces, which would point it down and
    // turn those blades black. Keep the up-normal on both sides.
    keepFrontNormals(mat, 'grass-blades');
    addLeafTranslucency(mat);
    this.mesh = new THREE.InstancedMesh(geo, mat, CAPACITY);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    // The instances always surround the camera; skip culling instead of chasing bounds.
    this.mesh.frustumCulled = false;
  }

  private key(cx: number, cz: number): number {
    return (cx + 500) * 1000 + (cz + 500);
  }

  private cell(cx: number, cz: number): Cell {
    const k = this.key(cx, cz);
    let c = this.cells.get(k);
    if (c) return c;
    const rand = mulberry32(k * 2654435761);
    const m = new Float32Array(PER_CELL * 16);
    const colors = new Float32Array(PER_CELL * 3);
    const xs = new Float32Array(PER_CELL);
    const zs = new Float32Array(PER_CELL);
    let n = 0;
    const d = this.dummy;
    // Stratified: one patch per sub-cell, jittered inside it, so there are no bare gaps.
    for (let i = 0; i < PER_CELL; i++) {
      const x = (cx + ((i % GRID) + rand()) / GRID) * CELL;
      const z = (cz + (Math.floor(i / GRID) + rand()) / GRID) * CELL;
      // Irregular clumps: a slow noise decides tall tussocks vs low tufts, plus a random part.
      const clump = this.terrain.noise.noise(x * 0.21 + 31, z * 0.21 - 7) * 0.5 + 0.5;
      const s = 0.75 + 0.6 * THREE.MathUtils.clamp(clump * 0.65 + rand() * 0.35, 0, 1);
      const yaw = rand() * Math.PI * 2;
      const tint = 0.9 + rand() * 0.2;
      const tiltX = this.terrain.noise.noise(x * 0.35 - 3, z * 0.35 + 11) * 0.16;
      const tiltZ = this.terrain.noise.noise(x * 0.35 + 19, z * 0.35 - 2) * 0.16;
      if (this.terrain.surfaceAt(x, z) !== 'grass' || this.terrain.slope(x, z) >= 0.48) continue;
      if (this.bare.some((b) => Math.hypot(x - b.x, z - b.z) < b.r)) continue;
      if (this.blocked?.(x, z)) continue;
      const forest = this.terrain.forestAt(x, z);
      d.position.set(x, this.terrain.height(x, z) - 0.02, z);
      d.rotation.set(tiltX, yaw, tiltZ);
      d.scale.set(s, s * (0.85 + rand() * 0.3), s);
      d.updateMatrix();
      d.matrix.toArray(m, n * 16);
      // A living green per tuft (between #4f782b and #6c9638, relative to the ramp), leaning
      // gently toward the ground's hue, in soft darker/lighter patches; ~5 % dry straw.
      this.terrain.colorAt(x, z, this.col);
      const top = Math.max(this.col.r, this.col.g, this.col.b, 1e-3);
      const live = rand();
      const patch = 0.88 + 0.24 * (this.terrain.noise.noise(x * 0.12 - 9, z * 0.12 + 4) * 0.5 + 0.5);
      const bright = patch * tint * THREE.MathUtils.lerp(1, 0.92, THREE.MathUtils.smoothstep(forest, 0.2, 0.8));
      const dry = rand() < 0.05;
      const gr = THREE.MathUtils.lerp(0.75, 1, live) * THREE.MathUtils.lerp(1, this.col.r / top, 0.15);
      const gg = THREE.MathUtils.lerp(0.82, 1, live) * THREE.MathUtils.lerp(1, this.col.g / top, 0.15);
      const gb = THREE.MathUtils.lerp(0.78, 1, live) * THREE.MathUtils.lerp(1, this.col.b / top, 0.15);
      colors[n * 3] = (dry ? 1.25 : gr) * bright;
      colors[n * 3 + 1] = (dry ? 1.08 : gg) * bright;
      colors[n * 3 + 2] = (dry ? 0.62 : gb) * bright;
      xs[n] = x;
      zs[n] = z;
      n++;
    }
    c = { m, c: colors, x: xs, z: zs, n };
    this.cells.set(k, c);
    return c;
  }

  /** Refill around (x, z) once the player has moved far enough. */
  update(x: number, z: number): void {
    if (Math.hypot(x - this.center.x, z - this.center.y) < REBUILD_STEP) return;
    this.center.set(x, z);
    const im = this.mesh.instanceMatrix.array as Float32Array;
    const ic = this.mesh.instanceColor!.array as Float32Array;
    const RADIUS = this.radius;
    const FULL = this.full;
    const CAP = this.cap;
    let count = 0;
    const r = Math.ceil(RADIUS / CELL);
    const pcx = Math.floor(x / CELL);
    const pcz = Math.floor(z / CELL);
    for (let dz = -r; dz <= r && count < CAP; dz++) {
      for (let dx = -r; dx <= r && count < CAP; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const cellDist = Math.hypot((cx + 0.5) * CELL - x, (cz + 0.5) * CELL - z);
        if (cellDist > RADIUS + CELL) continue;
        const c = this.cell(cx, cz);
        for (let i = 0; i < c.n && count < CAP; i++) {
          const dist = Math.hypot(c.x[i] - x, c.z[i] - z);
          if (dist > RADIUS) continue;
          // Full density close by, then thinning more and more toward the edge.
          if (dist > FULL && ((i * 7919) % 997) / 997 > Math.pow(1 - (dist - FULL) / (RADIUS - FULL), 1.7)) continue;
          im.set(c.m.subarray(i * 16, i * 16 + 16), count * 16);
          // ...and shrinking into the ground over the last third, so the edge never pops.
          const k = 1 - 0.75 * THREE.MathUtils.smoothstep(dist, RADIUS * 0.62, RADIUS);
          if (k < 1) {
            const o = count * 16;
            for (const j of [0, 1, 2, 4, 5, 6, 8, 9, 10]) im[o + j] *= k;
          }
          ic.set(c.c.subarray(i * 3, i * 3 + 3), count * 3);
          count++;
        }
      }
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    // Forget cells far behind so the cache stays small on long walks.
    if (this.cells.size > 2500) {
      for (const [k, c] of this.cells) {
        if (c.n === 0 || Math.hypot(c.x[0] - x, c.z[0] - z) > this.radius * 2) this.cells.delete(k);
      }
    }
  }
}

/**
 * One opaque tuft: 16 curved blades of 2 segments and a sharp tip (3 triangles each),
 * rooted over a small disc and fanned outward at varied angles, wide at the base
 * (3.2-4.4 cm) narrowing to a point, 0.36-0.58 m tall. Vertex colours ramp from #5d7244
 * at the root through #98b366 to #dcf0a8 at the tip; normals lean up so the blades take
 * the ground's light on both faces.
 */
function denseTuftGeometry(): THREE.BufferGeometry {
  const r = mulberry32(5150);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const root = new THREE.Color(0x5d7244);
  const mid = new THREE.Color(0x98b366);
  const tipC = new THREE.Color(0xdcf0a8);
  const c = new THREE.Color();
  const ramp = (t: number, tipW: number) => (t < 0.55 ? c.copy(root).lerp(mid, t / 0.55) : c.copy(mid).lerp(tipC, ((t - 0.55) / 0.45) * tipW));
  const up = new THREE.Vector3(0, 1, 0);
  const BLADES = 16;
  for (let b = 0; b < BLADES; b++) {
    // Root on a disc (0.10-0.65 m across), denser toward the middle.
    const ra = r() * Math.PI * 2;
    const rr = Math.sqrt(r()) * (0.05 + r() * 0.275);
    const bx = Math.cos(ra) * rr;
    const bz = Math.sin(ra) * rr;
    // Fan outward from the tuft's centre, with a random swing.
    const az = ra + (r() - 0.5) * 1.4;
    const dx = Math.cos(az);
    const dz = Math.sin(az);
    const h = 0.36 + r() * 0.22;
    const lean = 0.1 + r() * 0.16;
    const w = 0.032 + r() * 0.012;
    const tipW = 0.75 + r() * 0.25;
    // Width runs across the lean direction.
    const sx = -dz;
    const sz = dx;
    const n = new THREE.Vector3(dx, 0.2, dz).normalize().lerp(up, 0.65).normalize();
    const base = pos.length / 3;
    const ring = (t: number, half: number) => {
      const bend = lean * h * (t * t * 1.6 + t * 0.4);
      const y = h * t * (1 - 0.18 * t * t * lean * 4);
      const cx = bx + dx * bend;
      const cz = bz + dz * bend;
      ramp(t, tipW);
      for (const sgn of [-1, 1]) {
        pos.push(cx + sx * half * sgn, y, cz + sz * half * sgn);
        nor.push(n.x, n.y, n.z);
        col.push(c.r, c.g, c.b);
      }
    };
    ring(0, w / 2);
    ring(0.55, w * 0.36);
    // The tip: one vertex.
    const tBend = lean * h * 2.0;
    pos.push(bx + dx * tBend, h * (1 - 0.18 * lean * 4), bz + dz * tBend);
    nor.push(n.x, n.y, n.z);
    ramp(1, tipW);
    col.push(c.r, c.g, c.b);
    idx.push(base, base + 1, base + 3, base, base + 3, base + 2, base + 2, base + 3, base + 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}
