import * as THREE from 'three';
import { AssetLibrary } from '../assets/assets';
import { mulberry32 } from '../core/math';
import { Terrain } from './terrain';
import { addLeafTranslucency, addWind } from './vegetation';
import { floraTexture, grassTuftGeometry, keepFrontNormals } from './flora';

const CELL = 6;
/** Instance buffer size: enough for the High preset's radius. */
const CAPACITY = 15000;
/** Stratified grid per 6 m cell: one tuft per 0.75 m sub-cell, jittered inside it. */
const GRID = 8;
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
  private radius = 44;
  private full = 16;
  private cap = 8500;

  /** Draw distance from the quality preset (32 / 44 / 58 m). */
  setRadius(r: number): void {
    this.radius = r;
    this.full = r * 0.36;
    this.cap = Math.min(CAPACITY, Math.round(8500 * (r / 44) ** 2));
    this.center.set(1e9, 1e9);
  }

  constructor(private terrain: Terrain, lib: AssetLibrary, private bare: { x: number; z: number; r: number }[] = [], private blocked: ((x: number, z: number) => boolean) | null = null) {
    void lib;
    const geo = grassTuftGeometry(3);
    // Real blades with a hard alpha cut. No dark ramp at the roots: the photo's own olive and
    // straw tones carry the whole tuft, tinted toward the ground's hue per instance.
    const mat = new THREE.MeshStandardMaterial({ map: floraTexture('grass_tuft_512.png'), alphaTest: 0.45, color: 0xffffff, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
    addWind(mat, 0.08, 0.14);
    // DoubleSide normally flips the normal on back faces, which would point it down and
    // turn those blades black. Keep the up-normal on both sides.
    keepFrontNormals(mat, 'grass-tuft');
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
      const s = 0.65 + 0.7 * THREE.MathUtils.clamp(clump * 0.65 + rand() * 0.35, 0, 1);
      const yaw = rand() * Math.PI * 2;
      const tint = 0.9 + rand() * 0.2;
      const tiltX = this.terrain.noise.noise(x * 0.35 - 3, z * 0.35 + 11) * 0.16;
      const tiltZ = this.terrain.noise.noise(x * 0.35 + 19, z * 0.35 - 2) * 0.16;
      if (this.terrain.surfaceAt(x, z) !== 'grass' || this.terrain.slope(x, z) >= 0.48) continue;
      if (this.bare.some((b) => Math.hypot(x - b.x, z - b.z) < b.r)) continue;
      if (this.blocked?.(x, z)) continue;
      // Deep forest: the carpet breaks into tufts with natural clearings of dark soil.
      const forest = this.terrain.forestAt(x, z);
      if (forest > 0.35) {
        const gap = this.terrain.noise.noise(x * 0.09 + 5, z * 0.09 - 17) * 0.5 + 0.5;
        if (gap < (forest - 0.35) * 1.1 || rand() < forest * 0.3) continue;
      }
      d.position.set(x, this.terrain.height(x, z) - 0.02, z);
      d.rotation.set(tiltX, yaw, tiltZ);
      d.scale.set(s, s * (0.85 + rand() * 0.3), s);
      d.updateMatrix();
      d.matrix.toArray(m, n * 16);
      // Lean the photo's olive/straw toward the hue of the ground underneath (hue only, never
      // its darkness), a little dimmer and greener under the trees.
      this.terrain.colorAt(x, z, this.col);
      const top = Math.max(this.col.r, this.col.g, this.col.b, 1e-3);
      const fr = THREE.MathUtils.smoothstep(forest, 0.1, 0.6);
      const k = 0.68 + 0.12 * fr;
      const bright = THREE.MathUtils.lerp(0.96, 0.8, fr) * tint;
      // The photo is a pale, dry-ish olive: a fixed green bias keeps the field alive, with a
      // few straw-coloured tufts left as they are.
      const dry = rand() < 0.12 ? 1 : 0;
      colors[n * 3] = THREE.MathUtils.lerp(1, this.col.r / top, k) * bright * (dry ? 1 : 0.8);
      colors[n * 3 + 1] = THREE.MathUtils.lerp(1, this.col.g / top, k) * bright;
      colors[n * 3 + 2] = THREE.MathUtils.lerp(1, this.col.b / top, k) * bright * (dry ? 0.95 : 0.66);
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
