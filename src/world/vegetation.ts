import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AssetLibrary, AssetName, InstancePart } from '../assets/assets';
import { mulberry32, smoothstep } from '../core/math';
import { ColliderGrid, Circle } from './colliders';
import { LAKE_CENTER, LAKE_LEVEL, LAKE_RADIUS, Terrain } from './terrain';
import { detailTextures } from './textures';
import { BUSH_CENTER, BUSH_STICKS, buildBushVariants, bushMaterials } from './bushes';
import { buildBroadleafVariants, broadleafLeafMaterial } from './broadleaf';
import { PALM_CUT, buildPalmVariants, palmMaterials, palmStumpGeometry } from './palms';
import { PINE_CUT, TrunkSpec, barkMaterial, pineCutMaterial, pineStumpGeometry } from './pines';
import { SEA_LEVEL } from './terrain';
import { celandineGeometry, floraTexture, flowerPatchGeometry, keepFrontNormals, periwinkleGeometry } from './flora';

export interface Exclusion {
  x: number;
  z: number;
  r: number;
}

/**
 * Sun seen through leaves: the view-space sun direction and the light it carries, shared by
 * every leaf material (updated once per frame).
 */
export const leafLight = { uSunView: { value: new THREE.Vector3(0, 1, 0) }, uLeafSun: { value: new THREE.Color(0, 0, 0) } };

/**
 * Fake translucency for leaf cards: when the sun is behind the leaves (looking toward it),
 * they glow a warm green-gold through, so a crown lights up against the sky. Chained after
 * any existing onBeforeCompile (wind, normals).
 */
export function addLeafTranslucency(mat: THREE.Material): void {
  const prev = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.uniforms.uSunView = leafLight.uSunView;
    sh.uniforms.uLeafSun = leafLight.uLeafSun;
    sh.fragmentShader = 'uniform vec3 uSunView;\nuniform vec3 uLeafSun;\n' + sh.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{
    float back = pow(max(dot(-normalize(vViewPosition), uSunView), 0.0), 5.0);
    outgoingLight += diffuseColor.rgb * vec3(1.15, 1.1, 0.7) * uLeafSun * (0.15 + 1.6 * back);
  }
  #include <opaque_fragment>`,
    );
  };
  mat.customProgramCacheKey = () => key + '-sss';
}

/** Shared wind clock for every swaying material. */
export const windUniform = { value: 0 };

const winded = new WeakSet<THREE.Material>();

/** Sways vertices above `start` metres (in the model's own space). */
export function addWind(mat: THREE.Material, start: number, amount: number): void {
  if (winded.has(mat)) return;
  winded.add(mat);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float swayK = max(position.y - ${start.toFixed(2)}, 0.0) * ${amount.toFixed(4)};
        #ifdef USE_INSTANCING
          float swayPh = instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.11;
        #else
          float swayPh = 0.0;
        #endif
        transformed.x += sin(uWindTime * 1.1 + swayPh) * swayK;
        transformed.z += cos(uWindTime * 0.83 + swayPh) * swayK * 0.7;`,
      );
  };
  mat.customProgramCacheKey = () => `wind-${start}-${amount}`;
}

/** One instanced draw per material part of a model, sharing one set of matrices. */
class InstancedSet {
  readonly meshes: THREE.InstancedMesh[];
  count = 0;

  private castsShadow: boolean;

  constructor(parts: InstancePart[], capacity: number, castShadow: boolean) {
    this.castsShadow = castShadow;
    this.meshes = parts.map((p) => {
      const m = new THREE.InstancedMesh(p.geometry, p.material, Math.max(1, capacity));
      m.castShadow = castShadow;
      m.receiveShadow = true;
      m.count = 0;
      return m;
    });
  }

  push(matrix: THREE.Matrix4, color?: THREE.Color): number {
    const i = this.count++;
    for (const m of this.meshes) {
      m.setMatrixAt(i, matrix);
      if (color) m.setColorAt(i, color);
    }
    return i;
  }

  set(i: number, matrix: THREE.Matrix4): void {
    for (const m of this.meshes) {
      m.setMatrixAt(i, matrix);
      m.instanceMatrix.needsUpdate = true;
    }
  }

  /** Hides the whole set when its bounds are further than `maxDist` from `eye` (lost in fog). */
  cullFar(eye: THREE.Vector3, maxDist: number, leafShadowDist = Infinity): void {
    for (let i = 0; i < this.meshes.length; i++) {
      const m = this.meshes[i];
      const s = m.boundingSphere;
      const d = s ? eye.distanceTo(s.center) - s.radius : 0;
      m.visible = d < maxDist;
      // Foliage (every part after the bark) of far cells stays out of the shadow pass:
      // millions of alpha-tested card triangles for shadows nobody can make out.
      if (i > 0 && this.castsShadow) m.castShadow = d < leafShadowDist;
    }
  }

  finish(group: THREE.Group): void {
    for (const m of this.meshes) {
      m.count = this.count;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      group.add(m);
    }
  }
}

const PALM_HEIGHT = 8;
/** Normalised tree height in metres before the per-tree scale. */
const TREE_HEIGHT = 9.5;

export interface Tree {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  hp: number;
  maxHp: number;
  state: 'alive' | 'falling' | 'stump';
  collider: Circle;
  variant: number;
  slot: number;
  kind: 'pine' | 'palm';
  /** A tall broadleaf (chopped like a pine; drops leaves rather than needles). */
  broad?: boolean;
}

interface FallingTree {
  tree: Tree;
  group: THREE.Group;
  pivot: THREE.Group;
  axis: THREE.Vector3;
  dir: THREE.Vector3;
  /** Where the pivot (top of the cut) starts, and the resting angle the ground allows. */
  base: THREE.Vector3;
  rest: number;
  cut: number;
  /** Cut height in model space: spine samples below it stay with the stump. */
  cutM: number;
  angle: number;
  vel: number;
  landed: number;
  bounces: number;
  /** How far the butt drops off the stump (m) and kicks back from it as the tree lands. */
  drop: number;
  kick: number;
}


/** A tree being chopped: drawn on its own so its notch can deepen and the tree can shake. */
interface Wounded {
  tree: Tree;
  /** At the tree's foot: shakes as a whole. */
  group: THREE.Group;
  /** At the cut: carries the part above, leans and finally falls. */
  pivot: THREE.Group;
  upper: THREE.Group;
  /** The rebuilt foot of the trunk (bark + bitten wood). */
  foot: THREE.Mesh;
  spec: TrunkSpec;
  /** Horizontal direction (world) the tree leans away from the player, and its axis. */
  away: THREE.Vector3;
  axis: THREE.Vector3;
  axisModel: THREE.Vector3;
  lean: number;
  leanTarget: number;
  /** Lean the foot mesh was last bent to. */
  builtLean: number;
  shakeT: number;
  shakeAmp: number;
  /** Direction to the player in model space (the side the axe bites). */
  dx: number;
  dz: number;
  /** Trunk radius at the cut (model space), and jag phases. */
  r: number;
  ph: number[];
  /** Cut height in model space and in metres; top of the rebuilt foot (a trunk ring). */
  cutM: number;
  cut: number;
  yTop: number;
}

/** Height (m) where every tree is felled: a low, natural stump. */
const CUT_HEIGHT = 0.78;

export interface ForestEvents {
  onFallStart(tree: Tree): void;
  /** `crown`: where the top hit the ground. */
  onLanded(tree: Tree, dir: THREE.Vector3, crown: THREE.Vector3): void;
  /** `along`: world points on the fallen trunk at 25 %, 50 %, 75 % and 100 % of its length. */
  onSettled(tree: Tree, dir: THREE.Vector3, along: THREE.Vector3[]): void;
}

/** ~350 instanced CC0 pines (three variants) that can be chopped, fall and leave stumps. */
export class Forest {
  readonly trees: Tree[] = [];
  readonly group = new THREE.Group();
  private variants: InstancePart[][];
  /** The piece that falls (palms: everything above the cut, with a closed base). */
  private fallParts: InstancePart[][];
  /** Spine samples per variant (model space) used to rest a fallen tree on the ground. */
  private spines: { p: THREE.Vector3; r: number }[][];
  /** Instanced sets per variant and map cell, so far cells are culled (and kept out of the shadow pass). */
  private sets: InstancedSet[] = [];
  private treeSet: InstancedSet[] = [];
  private heights: number[] = [];
  /** Number of tall (broadleaf) variants; palms follow them. */
  private tallCount = 0;
  private stumps: InstancedSet;
  private palmStumps: InstancedSet;
  private falling: FallingTree[] = [];
  private wounded = new Map<number, Wounded>();
  private trunkSpecs: TrunkSpec[] = [];
  private barkAboveCache = new Map<string, THREE.BufferGeometry>();
  /** Axe-cut stumps (their own mesh, split-wood point on top), by tree index. */
  private choppedStumps = new Map<number, THREE.Group>();
  private dummy = new THREE.Object3D();
  private q = new THREE.Quaternion();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(private terrain: Terrain, colliders: ColliderGrid, exclusions: Exclusion[], private events: ForestEvents, lib: AssetLibrary, count = 350, groves: { x: number; z: number; r0: number; r1: number; count: number }[] = []) {
    // Variants: the tall broadleaves first (the whole forest), then the beach's coconut
    // palms; all built in code. No pines: pines.ts only lends its bark, cut and stump.
    const palmsV = buildPalmVariants();
    const broadV = buildBroadleafVariants();
    const tall = broadV;
    this.variants = [...tall.map((v) => v.standing), ...palmsV.map((v) => v.standing)];
    this.fallParts = [...tall.map((v) => v.falling), ...palmsV.map((v) => v.falling)];
    this.trunkSpecs = [...tall.map((v) => v.trunk), ...palmsV.map((v) => v.trunk)];
    this.spines = [...tall.map((v) => v.spine), ...palmsV.map((v) => v.spine)];
    this.heights = [...tall.map((v) => v.height), ...palmsV.map(() => PALM_HEIGHT)];
    const TALL = tall.length;
    this.tallCount = TALL;
    this.variants.forEach((parts, v) => {
      for (const p of parts) {
        const sm = p.material as THREE.MeshStandardMaterial;
        if (sm.alphaTest > 0) addWind(sm, 5.0, v < TALL ? 0.008 : 0.02);
      }
    });
    {
      // Broadleaf leaf clusters are double-sided cards too.
      const lm = broadleafLeafMaterial();
      const windCompile = lm.onBeforeCompile;
      lm.onBeforeCompile = (shader, renderer) => {
        windCompile.call(lm, shader, renderer);
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
      };
      lm.customProgramCacheKey = () => 'broadleaf-wind';
    }
    addLeafTranslucency(broadleafLeafMaterial());
    addLeafTranslucency(palmMaterials().frond);

    const rand = mulberry32(4242);
    const placed: { x: number; z: number; kind: 'pine' | 'palm' }[] = [];
    const minDist = 3.4;
    // A coarse grid so the spacing test stays cheap with ~900 trees.
    const cellOf = (x: number, z: number) => `${Math.floor(x / 8)}:${Math.floor(z / 8)}`;
    const grid = new Map<string, { x: number; z: number }[]>();
    const near = (x: number, z: number, d: number) => {
      const gx = Math.floor(x / 8);
      const gz = Math.floor(z / 8);
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++) for (const p of grid.get(`${gx + i}:${gz + j}`) ?? []) if ((p.x - x) ** 2 + (p.z - z) ** 2 < d * d) return true;
      return false;
    };
    const place = (p: { x: number; z: number; kind: 'pine' | 'palm' }) => {
      placed.push(p);
      const k = cellOf(p.x, p.z);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push(p);
    };
    let attempts = 0;
    // Dense groves first (e.g. the pines walling in the crash clearing).
    for (const gv of groves) {
      let n = 0;
      for (let k = 0; k < gv.count * 30 && n < gv.count; k++) {
        const a = rand() * Math.PI * 2;
        const r = gv.r0 + rand() * (gv.r1 - gv.r0);
        const x = gv.x + Math.cos(a) * r;
        const z = gv.z + Math.sin(a) * r;
        if (terrain.slope(x, z) > 0.34 || terrain.height(x, z) < 3) continue;
        if (near(x, z, 2.9)) continue;
        place({ x, z, kind: 'pine' });
        n++;
      }
    }
    // The rest of the island: a stratified grid with full random jitter inside each cell, a
    // tree in every valid cell, so the forest is evenly closed everywhere (no noise holes,
    // no straight rows). Only the intentional exclusions, the lake and the sand stay open.
    const STEP = 6.2;
    for (let gz = -250; gz < 250 && placed.length < count; gz += STEP) {
      for (let gx = -250; gx < 250 && placed.length < count; gx += STEP) {
        attempts++;
        const x = gx + rand() * STEP;
        const z = gz + rand() * STEP;
        const h = terrain.height(x, z);
        const beachTop = terrain.beachTopAt(z);
        if (h < beachTop + 0.35 || h > 38) continue;
        if (terrain.slope(x, z) > 0.48) continue;
        if (Math.hypot(x - LAKE_CENTER.x, z - LAKE_CENTER.z) < LAKE_RADIUS * 1.2) continue;
        if (exclusions.some((e) => Math.hypot(x - e.x, z - e.z) < e.r)) continue;
        if (!near(x, z, minDist)) place({ x, z, kind: 'pine' });
      }
    }

    // Palms along the southern beach, on the sand strip.
    let palms = 0;
    attempts = 0;
    while (palms < 42 && attempts < 20000) {
      attempts++;
      const a = Math.PI * (0.12 + rand() * 0.76);
      const r0 = terrain.islandRadius(Math.cos(a), Math.sin(a)) * (0.84 + rand() * 0.1);
      const x = Math.cos(a) * r0;
      const z = Math.sin(a) * r0;
      const h = terrain.height(x, z);
      if (h < 0.7 || h > 4 || z < 40 || terrain.slope(x, z) > 0.2) continue;
      if (exclusions.some((e) => Math.hypot(x - e.x, z - e.z) < e.r)) continue;
      if (near(x, z, 5)) continue;
      place({ x, z, kind: 'palm' });
      palms++;
    }

    // Variant per tree first (pine or broadleaf in patches; palms on the beach), then one
    // instanced set per variant and 96 m map cell.
    const CELL = 40;
    const plan = placed.map((p) => {
      const palm = p.kind === 'palm';
      // Every forest tree is one of the broadleaf variants; palms only on the beach.
      const variant = palm ? TALL + Math.floor(rand() * 3) : Math.floor(rand() * TALL);
      return { ...p, variant, cell: `${variant}:${Math.floor(p.x / CELL)}:${Math.floor(p.z / CELL)}` };
    });
    const counts = new Map<string, number>();
    for (const p of plan) counts.set(p.cell, (counts.get(p.cell) ?? 0) + 1);
    const setByCell = new Map<string, InstancedSet>();
    for (const [key, n] of counts) {
      const v = Number(key.split(':')[0]);
      const set = new InstancedSet(this.variants[v], n, true);
      setByCell.set(key, set);
      this.sets.push(set);
    }
    // Cut stump: dark bark on the side (same as the logs) and a pale ring-cut top.
    const tex = detailTextures();
    // Pine stump: the trunk's own foot in the same Poly Haven bark, ring-cut top at PINE_CUT.
    void tex;
    const stumpGeo = pineStumpGeometry();
    const bark = barkMaterial();
    const cut = pineCutMaterial();
    const stumpMesh = new THREE.InstancedMesh(stumpGeo, [bark, cut, bark], Math.max(1, placed.length));
    this.stumps = new InstancedSet([], placed.length, true);
    stumpMesh.castShadow = true;
    stumpMesh.receiveShadow = true;
    stumpMesh.count = 0;
    // Stumps appear one by one from zero-scale instances, so the computed bounds are
    // useless: never cull them (they are one cheap draw).
    stumpMesh.frustumCulled = false;
    this.stumps.meshes.push(stumpMesh);
    // Palm stump: same radius and ringed bark as the palm trunk, so the cut lines up.
    const pm = palmMaterials();
    this.palmStumps = new InstancedSet([{ geometry: palmStumpGeometry(), material: pm.trunk }], placed.length, true);
    const palmStumpMesh = this.palmStumps.meshes[0];
    palmStumpMesh.material = [pm.trunk, pm.cut, pm.trunk];
    palmStumpMesh.frustumCulled = false;
    const tint = new THREE.Color();
    plan.forEach((p, i) => {
      const palm = p.kind === 'palm';
      // Real spread of size: ~30 % young/mid trees (0.55-0.82, ~6-11 m crowns) closing the
      // band between the trunks of the 17-22 m giants.
      // A gentle noise drift in size from stand to stand (never a gap).
      const drift = palm ? 1 : 1 + 0.05 * terrain.noise.noise(p.x * 0.02 + 3, p.z * 0.02 - 8);
      const scale = (palm ? 0.8 + rand() * 0.45 : rand() < 0.3 ? 0.55 + rand() * 0.27 : 0.82 + rand() * 0.36) * drift;
      const variant = p.variant;
      const y = terrain.height(p.x, p.z) - 0.1;
      const height = this.heights[variant] * scale;
      const broad = variant < TALL;
      const collider = colliders.add({ x: p.x, z: p.z, r: (palm ? 0.32 : 0.5) * scale, y0: y, y1: y + height, kind: 'tree', ref: i });
      // A palm comes down in 3 axe blows; a pine takes 4.
      const hp = 100;
      const tree: Tree = { x: p.x, y, z: p.z, scale, rotY: rand() * Math.PI * 2, hp, maxHp: hp, state: 'alive', collider, variant, slot: 0, kind: p.kind, broad };
      this.dummy.position.set(p.x, y, p.z);
      this.dummy.rotation.set(0, tree.rotY, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      if (palm) tint.setRGB(1, 1, 1);
      else tint.setScalar(0.88 + rand() * 0.22);
      const set = setByCell.get(p.cell)!;
      tree.slot = set.push(this.dummy.matrix, tint);
      this.treeSet[i] = set;
      this.stumps.push(this.zero);
      this.palmStumps.push(this.zero);
      this.trees.push(tree);
    });
    for (const s of this.sets) s.finish(this.group);
    this.stumps.finish(this.group);
    this.palmStumps.finish(this.group);
  }

  /** Skips the tree cells (both passes) that the fog has already swallowed. */
  cullFar(eye: THREE.Vector3, maxDist: number, leafShadowDist = Infinity): void {
    for (const s of this.sets) s.cullFar(eye, maxDist, leafShadowDist);
  }

  private setOf(t: Tree): InstancedSet {
    return this.treeSet[this.trees.indexOf(t)];
  }

  /** Hide the standing instance and show the stump; `cutM` (model space) sets its top. */
  private writeStump(i: number, cutM?: number): void {
    const t = this.trees[i];
    this.setOf(t).set(t.slot, this.zero);
    // The stump is the trunk's own foot: same place, yaw and scale, top exactly at the cut.
    const set = t.kind === 'palm' ? this.palmStumps : this.stumps;
    this.dummy.position.set(t.x, t.y, t.z);
    this.dummy.rotation.set(0, t.rotY, 0);
    this.dummy.scale.setScalar(t.scale);
    this.dummy.updateMatrix();
    const m = this.dummy.matrix.clone();
    if (cutM !== undefined) {
      // Stretch the stump (foot at -0.3, top at the default cut) so its top meets this cut.
      const base = t.kind === 'palm' ? PALM_CUT : PINE_CUT;
      const k = (cutM + 0.3) / (base + 0.3);
      m.multiply(new THREE.Matrix4().makeTranslation(0, 0.3 * k - 0.3, 0)).multiply(new THREE.Matrix4().makeScale(1, k, 1));
    }
    set.set(i, m);
    for (const mm of set.meshes) mm.computeBoundingSphere();
  }

  /** Builds the chopping materials once so their shaders compile at load, not mid-play. */
  makeWarmupObject(): THREE.Object3D {
    const g = new THREE.Group();
    for (const v of [0, Math.min(1, this.tallCount - 1), this.variants.length - 1]) {
      const bark = this.variants[v][0].material as THREE.Material;
      void bark;
      const box = new THREE.BoxGeometry(0.1, 0.1, 0.1);
      box.setAttribute('aWood', new THREE.Float32BufferAttribute(new Float32Array(box.attributes.position.count), 1));
      g.add(new THREE.Mesh(box, this.footMaterial(v < this.tallCount ? 'pine' : 'palm', bark)));
      for (const p of this.variants[v]) g.add(new THREE.Mesh(p.geometry, p.material));
    }
    for (const m of [pineCutMaterial(), palmMaterials().cut]) g.add(new THREE.Mesh(new THREE.CircleGeometry(0.1, 6), m));
    return g;
  }

  /** The standing bark mesh with everything below `yTop` removed (cached per variant/height). */
  private barkAbove(variant: number, yTop: number): THREE.BufferGeometry {
    const key = `${variant}:${yTop.toFixed(4)}`;
    const known = this.barkAboveCache.get(key);
    if (known) return known;
    const src = this.variants[variant][0].geometry;
    const g = src.index ? src.toNonIndexed() : src.clone();
    const p = g.attributes.position;
    const keep: number[] = [];
    for (let t = 0; t < p.count; t += 3) {
      if (Math.min(p.getY(t), p.getY(t + 1), p.getY(t + 2)) >= yTop - 0.02) keep.push(t);
    }
    const out = new THREE.BufferGeometry();
    for (const name of Object.keys(g.attributes)) {
      const a = g.attributes[name];
      const n = a.itemSize;
      const arr = new Float32Array(keep.length * 3 * n);
      keep.forEach((t, k) => arr.set((a.array as Float32Array).subarray(t * n, (t + 3) * n), k * 3 * n));
      out.setAttribute(name, new THREE.BufferAttribute(arr, n));
    }
    this.barkAboveCache.set(key, out);
    return out;
  }

  /** Half the height (m, world) of the bite at the bark for a bite depth fraction D. */
  private static biteHalfHeight(D: number): number {
    const pts = [
      [0, 0],
      [0.25, 0.055],
      [0.55, 0.085],
      [0.8, 0.12],
      [0.9, 0.13],
    ];
    for (let k = 1; k < pts.length; k++) {
      if (D <= pts[k][0]) {
        const [x0, y0] = pts[k - 1];
        const [x1, y1] = pts[k];
        return y0 + ((D - x0) / (x1 - x0)) * (y1 - y0);
      }
    }
    return 0.13;
  }

  /**
   * Rebuild the foot of a tree being chopped as one closed tube of rings, matching the
   * trunk ring for ring at the top so it joins seamlessly. Rings through the cut are very
   * dense and pulled in toward the axis: a narrow wedge bitten from the side facing the
   * player, deepening with damage, then an hourglass down to a thin core. The bite is only
   * ~11 / 17 / 24 cm tall over three blows; its edge wavers around the trunk, and the faces
   * pulled in show pale split wood. Optional: bend above the cut with the lean, and close
   * the top (the stump) or the bottom (the falling butt) where it parts.
   */
  private buildFoot(w: Wounded, opt: { from?: number; to?: number; deform?: boolean; bend?: boolean; cap?: 'top' | 'bottom' } = {}): THREE.BufferGeometry {
    const from = opt.from ?? 0;
    const to = opt.to ?? w.yTop;
    const deform = opt.deform ?? true;
    const bendOn = opt.bend ?? true;
    const spec = w.spec;
    const S = 14;
    const M = spec.sides * S;
    const cutM = w.cutM;
    const frac = THREE.MathUtils.clamp(1 - Math.max(0, w.tree.hp) / w.tree.maxHp, 0, 1);
    const D = deform ? Forest.depthFrac(frac) : 0;
    const R = w.r;
    const depth = 2 * R * D;
    const hM = Math.max(1e-3, Forest.biteHalfHeight(D) / w.tree.scale);
    const K = depth > 0 ? hM / depth : 1;
    const core = R * (1 - 0.74 * THREE.MathUtils.smoothstep(D, 0.6, 0.85));

    // Rings: sparse at the foot and above, very dense through the bite.
    const set = new Set<number>([from, to]);
    for (let h = 0.25; h < to; h += 0.25) set.add(h);
    const band = hM + 0.03;
    for (let h = cutM - band; h <= cutM + band + 1e-6; h += 0.003) set.add(h);
    set.add(cutM);
    const hs = [...set].filter((h) => h >= from - 1e-6 && h <= to + 1e-6).sort((a, b) => a - b);
    const clean: number[] = [];
    for (const h of hs) if (!clean.length || h > clean[clean.length - 1] + 1e-4) clean.push(h);

    const axisM = w.axisModel;
    const pivot = new THREE.Vector3(0, cutM, 0);
    const q = new THREE.Quaternion();
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const wood: number[] = [];
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    const spread = THREE.MathUtils.lerp(0.72, 0.2, THREE.MathUtils.smoothstep(D, 0.25, 0.75));
    for (const h of clean) {
      const c = spec.center(h);
      const bend = bendOn ? w.lean * THREE.MathUtils.smoothstep(h, cutM, cutM + 0.12) : 0;
      q.setFromAxisAngle(axisM, bend);
      for (let m = 0; m <= M; m++) {
        const j = Math.floor(m / S);
        const f = (m % S) / S;
        const a = spec.ring(h, j);
        const b = spec.ring(h, Math.min(spec.sides, j + 1));
        const p = a.lerp(b, f);
        const rx = p.x - c.x;
        const rz = p.z - c.z;
        const rr = Math.hypot(rx, rz) || 1e-6;
        const ux = rx / rr;
        const uz = rz / rr;
        const cos = ux * w.dx + uz * w.dz;
        const th = Math.atan2(uz, ux);
        const dy = h - cutM;
        let s = rr;
        if (D > 0) {
          // The bite's reach wavers smoothly around the trunk (axe strokes), not ring by ring.
          const jag = 0.6 * Math.sin(th * 5 + w.ph[0]) + 0.4 * Math.sin(th * 11 + w.ph[1]);
          const dyE = Math.abs(dy) * (1 + 0.18 * jag);
          const T = R - depth * THREE.MathUtils.smoothstep(cos, spread, 0.97) + dyE / K;
          if (cos > 0.02) {
            if (rr * cos > T) s = Math.max(T / cos, R * 0.05);
          } else if (T < 0 && rr * cos > T) s = R * 0.05;
          // Hourglass: the last blows bite all the way round, leaving a thin core.
          if (core < R) s = Math.min(s, core + (R - core) * (dyE / hM));
          if (s < rr - 1e-4) s *= 1 + 0.035 * Math.sin(th * 17 + dy * 60 + w.ph[3]);
          s = Math.min(s, rr);
        }
        const isWood = THREE.MathUtils.clamp((rr - s - 0.002) / 0.008, 0, 1);
        v.set(c.x + ux * s, p.y, c.z + uz * s);
        n.set(ux, 0, uz);
        if (bend) {
          v.sub(pivot).applyQuaternion(q).add(pivot);
          n.applyQuaternion(q);
        }
        pos.push(v.x, v.y, v.z);
        nor.push(n.x, n.y, n.z);
        const [u0, v0] = spec.uv(j, h);
        const [u1] = spec.uv(Math.min(spec.sides, j + 1), h);
        uv.push(u0 + (u1 - u0) * f, v0);
        wood.push(isWood);
      }
    }
    const row = M + 1;
    const idx: number[] = [];
    for (let i = 0; i < clean.length - 1; i++) {
      for (let j = 0; j < M; j++) {
        const a = i * row + j;
        const b = (i + 1) * row + j;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    // Where it parts, close the end with split wood: a low fibrous point, never a flat disc.
    if (opt.cap) {
      const top = opt.cap === 'top';
      const ringStart = top ? (clean.length - 1) * row : 0;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let m = 0; m < M; m++) {
        cx += pos[(ringStart + m) * 3];
        cy += pos[(ringStart + m) * 3 + 1];
        cz += pos[(ringStart + m) * 3 + 2];
      }
      const ci = pos.length / 3;
      // A small splintered tip a little proud of the ring (up on the stump, down on the butt).
      pos.push(cx / M, cy / M + (top ? 0.012 : -0.012), cz / M);
      nor.push(0, top ? 1 : -1, 0);
      uv.push(0.5, 0.5);
      wood.push(1);
      for (let m = 0; m < M; m++) {
        const a = ringStart + m;
        const b = ringStart + m + 1;
        // Wound so the stump's tip faces up and the butt's faces down (ring order runs
        // counter-clockwise seen from above), or the cap is culled and shows a hole.
        if (top) idx.push(a, ci, b);
        else idx.push(a, b, ci);
        // The rim where it parted is split wood too.
        wood[a] = 1;
      }
      wood[ringStart + M] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aWood', new THREE.Float32BufferAttribute(wood, 1));
    g.setIndex(idx);
    // Bitten faces take their own shading; the intact bark keeps the trunk's radial normals.
    if (wood.some((x) => x > 0)) {
      const smooth = g.clone();
      smooth.computeVertexNormals();
      const sn = smooth.attributes.normal;
      const gn = g.attributes.normal;
      for (let k = 0; k < wood.length; k++) {
        const near = wood[k] > 0 || (k >= row && wood[k - row] > 0) || (k + row < wood.length && wood[k + row] > 0);
        if (near) gn.setXYZ(k, sn.getX(k), sn.getY(k), sn.getZ(k));
      }
      smooth.dispose();
    }
    return g;
  }

  /**
   * At the first blow, swap the instance for the tree's own mesh: the trunk above yTop as
   * it was, and its foot rebuilt as a solid tube that the axe bites into at a fixed, low,
   * natural cut height. The whole tree sits on a group that shakes from the foot; the part
   * above the cut sits on a pivot that leans and, at the last blow, falls.
   */
  private wound(i: number, from: THREE.Vector3): Wounded {
    const t = this.trees[i];
    const set = this.setOf(t);
    set.set(t.slot, this.zero);
    for (const m of set.meshes) m.computeBoundingSphere();
    const spec = this.trunkSpecs[t.variant];
    const cut = CUT_HEIGHT;
    const cutM = cut / t.scale;
    const yTop = spec.rows.find((h) => h >= cutM + 0.45) ?? spec.rows[spec.rows.length - 1];
    const toPlayer = new THREE.Vector3(from.x - t.x, 0, from.z - t.z);
    if (toPlayer.lengthSq() < 1e-4) toPlayer.set(1, 0, 0);
    toPlayer.normalize();
    const local = toPlayer.clone().applyAxisAngle(this.yAxis, -t.rotY);
    const away = toPlayer.clone().negate();
    const axis = new THREE.Vector3(away.z, 0, -away.x);
    const frame = (y: number) => {
      const g = new THREE.Group();
      g.rotation.y = t.rotY;
      g.scale.setScalar(t.scale);
      g.position.y = y;
      return g;
    };
    const group = new THREE.Group();
    group.position.set(t.x, t.y, t.z);
    const pivot = new THREE.Group();
    pivot.position.y = cut;
    const upper = frame(-cut);
    const parts = this.variants[t.variant];
    for (const p of parts) {
      const m = new THREE.Mesh(p === parts[0] ? this.barkAbove(t.variant, yTop) : p.geometry, p.material);
      m.castShadow = true;
      m.receiveShadow = true;
      upper.add(m);
    }
    pivot.add(upper);
    const footFrame = frame(0);
    const rCut = this.trunkSpecs[t.variant].ring(cutM, 0).sub(spec.center(cutM));
    const r = mulberry32(i * 7 + 3);
    const w: Wounded = {
      tree: t,
      group,
      pivot,
      upper,
      foot: new THREE.Mesh(new THREE.BufferGeometry(), this.footMaterial(t.kind, parts[0].material as THREE.Material)),
      spec,
      away,
      axis,
      axisModel: axis.clone().applyAxisAngle(this.yAxis, -t.rotY),
      lean: 0,
      leanTarget: 0,
      builtLean: -1,
      shakeT: 10,
      shakeAmp: 0,
      dx: local.x,
      dz: local.z,
      r: Math.hypot(rCut.x, rCut.z),
      ph: [r() * 6, r() * 6, r() * 6, r() * 6],
      cutM,
      cut,
      yTop,
    };
    w.foot.castShadow = true;
    w.foot.receiveShadow = true;
    footFrame.add(w.foot);
    group.add(footFrame, pivot);
    this.group.add(group);
    this.wounded.set(i, w);
    return w;
  }

  private footMats = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  /**
   * The bark of the rebuilt foot, blending into fresh split wood by a per-vertex weight
   * (aWood) with a soft threshold, so the edge between bark and bitten wood follows the
   * bite as a clean, torn line instead of stepping triangle by triangle.
   */
  private footMaterial(kind: 'pine' | 'palm', source: THREE.Material): THREE.MeshStandardMaterial {
    const m = this.footMats.get(source);
    if (m) return m;
    const bark = (source as THREE.MeshStandardMaterial).clone();
    const woodMap = this.freshWood(kind).map!;
    bark.onBeforeCompile = (sh) => {
      sh.uniforms.woodMap = { value: woodMap };
      sh.vertexShader = 'attribute float aWood;\nvarying float vWood;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vWood = aWood;');
      sh.fragmentShader =
        'uniform sampler2D woodMap;\nvarying float vWood;\n' +
        sh.fragmentShader
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
  float woodK = smoothstep(0.42, 0.58, vWood);
  vec3 woodC = texture2D(woodMap, vMapUv * vec2(2.0, 3.0)).rgb;
  diffuseColor.rgb = mix(diffuseColor.rgb, woodC, woodK);`,
          )
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += woodC * 0.1 * woodK;')
          .replace('#include <normal_fragment_maps>', 'if (vWood < 0.42) {\n#include <normal_fragment_maps>\n}');
    };
    bark.customProgramCacheKey = () => `foot-blend-${kind}`;
    this.footMats.set(source, bark);
    return bark;
  }

  private freshWoodMats: Partial<Record<'pine' | 'palm', THREE.MeshStandardMaterial>> = {};
  /** Freshly split wood for the bite: pale, fibrous and torn along the grain. */
  private freshWood(kind: 'pine' | 'palm'): THREE.MeshStandardMaterial {
    let m = this.freshWoodMats[kind];
    if (!m) {
      const S = 128;
      const cv = document.createElement('canvas');
      cv.width = cv.height = S;
      const c = cv.getContext('2d')!;
      const r = mulberry32(kind === 'palm' ? 71 : 37);
      c.fillStyle = kind === 'palm' ? '#dcc69c' : '#ead0a0';
      c.fillRect(0, 0, S, S);
      // Long fibres along the grain (v), lighter and darker, with torn splinter marks.
      for (let k = 0; k < 90; k++) {
        const x = r() * S;
        const wd = 0.6 + r() * 1.6;
        c.fillStyle = r() < 0.5 ? `rgba(120,80,40,${0.08 + r() * 0.16})` : `rgba(255,244,220,${0.1 + r() * 0.2})`;
        c.fillRect(x, 0, wd, S);
      }
      for (let k = 0; k < 18; k++) {
        c.strokeStyle = `rgba(90,60,30,${0.25 + r() * 0.25})`;
        c.lineWidth = 1;
        c.beginPath();
        const x = r() * S;
        const y = r() * S;
        c.moveTo(x, y);
        c.lineTo(x + (r() - 0.5) * 6, y + 10 + r() * 20);
        c.stroke();
      }
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(2, 3);
      tex.anisotropy = 4;
      m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, emissive: 0x4a3520, emissiveIntensity: 0.2, emissiveMap: tex });
      this.freshWoodMats[kind] = m;
    }
    return m;
  }

  /** Map damage to bite depth: ~25 %, ~55 %, ~80 % of the trunk over three blows. */
  private static depthFrac(frac: number): number {
    const pts = [
      [0, 0],
      [0.25, 0.25],
      [0.34, 0.33],
      [0.5, 0.55],
      [0.67, 0.75],
      [0.75, 0.8],
      [1, 0.9],
    ];
    for (let k = 1; k < pts.length; k++) {
      if (frac <= pts[k][0]) {
        const [x0, y0] = pts[k - 1];
        const [x1, y1] = pts[k];
        return y0 + ((frac - x0) / (x1 - x0)) * (y1 - y0);
      }
    }
    return 0.9;
  }

  /** Bite deeper to the damage done; a dry elastic shudder, and a lean when nearly through. */
  private chop(w: Wounded): void {
    const t = w.tree;
    w.shakeT = 0;
    w.shakeAmp = t.kind === 'palm' ? 0.022 : 0.016;
    w.leanTarget = t.hp > 0 && t.hp / t.maxHp <= 0.3 ? 0.06 : 0;
    w.foot.geometry.dispose();
    w.foot.geometry = this.buildFoot(w);
    w.builtLean = w.lean;
  }

  /** True when this tree has just been brought to its last blow (it creaks). */
  nearlyThrough(t: Tree): boolean {
    return t.state === 'alive' && t.hp > 0 && t.hp / t.maxHp <= 0.3;
  }

  /** Every tree being chopped (for leaf fall and checks). */
  get chopping(): Tree[] {
    return [...this.wounded.values()].map((w) => w.tree);
  }

  /** Cut height (world, above the tree's foot) of a tree being chopped, or null. */
  cutHeight(t: Tree): number | null {
    for (const w of this.wounded.values()) if (w.tree === t) return w.cut;
    return null;
  }

  /** Ray vs trunk cylinders. `inflate` widens trunks for forgiving melee. */
  raycast(o: THREE.Vector3, d: THREE.Vector3, maxDist: number, inflate = 0): { t: number; tree: number } | null {
    let best = maxDist;
    let hit = -1;
    const dl = Math.hypot(d.x, d.z);
    if (dl < 1e-5) return null;
    for (let i = 0; i < this.trees.length; i++) {
      const tr = this.trees[i];
      if (tr.state !== 'alive') continue;
      const ox = o.x - tr.x;
      const oz = o.z - tr.z;
      if (ox * ox + oz * oz > (best + 3) * (best + 3)) continue;
      const r = tr.collider.r + inflate;
      const a = d.x * d.x + d.z * d.z;
      const b = 2 * (ox * d.x + oz * d.z);
      const c = ox * ox + oz * oz - r * r;
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      let t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t < 0) t = c < 0 ? 0 : -1;
      if (t < 0 || t > best) continue;
      const y = o.y + d.y * t;
      if (y < tr.y - 0.2 || y > tr.y + this.heights[tr.variant] * tr.scale) continue;
      best = t;
      hit = i;
    }
    return hit >= 0 ? { t: best, tree: hit } : null;
  }

  /** Returns true when this hit felled the tree. */
  damage(i: number, amount: number, from: THREE.Vector3): boolean {
    const t = this.trees[i];
    if (t.state !== 'alive') return false;
    t.hp -= amount;
    const w = this.wounded.get(i) ?? this.wound(i, from);
    this.chop(w);
    if (t.hp > 0) return false;
    t.state = 'falling';
    this.wounded.delete(i);
    const dir = new THREE.Vector3(t.x - from.x, 0, t.z - from.z);
    if (dir.lengthSq() < 1e-4) dir.set(1, 0, 0);
    dir.normalize();
    // Lean a little sideways so trees never fall straight onto the player.
    dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), (Math.random() - 0.5) * 0.6);
    if (t.kind === 'palm') {
      // A palm goes where its curve and the weight of its crown pull it, nudged by the blow,
      // so it never swings over backwards onto its fronds.
      const lean = new THREE.Vector3(Math.cos(t.rotY), 0, -Math.sin(t.rotY));
      dir.multiplyScalar(0.55).addScaledVector(lean, 1.0);
      if (dir.lengthSq() < 0.05) dir.copy(lean);
      dir.normalize();
    }
    t.collider.r = (t.kind === 'palm' ? 0.3 : 0.38) * t.scale;
    t.collider.y1 = t.y + w.cut + 0.05;

    // It parts at the notch: the foot becomes the stump, its top exactly at the cut, and
    // the piece above falls hinging there, from the lean it already had, a clean cut cap
    // closing its base.
    // The thin core snaps: the foot becomes the stump, its top at the cut, and the tree
    // above falls hinging there, from the lean it already had. Its butt is the trunk from
    // the cut up to the foot's top ring, closed by a clean cut cap.
    // The thin core snaps where it is thinnest: the bitten foot is split there. Its lower
    // half stays as the stump (a low, split-wood point), its upper half goes with the tree
    // as the butt (pointed and splintered too), so nothing straightens out as it falls.
    const footFrame = w.foot.parent!;
    w.group.remove(footFrame);
    w.foot.geometry.dispose();
    w.foot.geometry = this.buildFoot(w, { to: w.cutM, bend: false, cap: 'top' });
    const stump = new THREE.Group();
    stump.position.set(t.x, t.y, t.z);
    stump.add(footFrame);
    this.group.add(stump);
    this.choppedStumps.set(i, stump);
    const butt = new THREE.Mesh(this.buildFoot(w, { from: w.cutM, bend: false, cap: 'bottom' }), w.foot.material);
    butt.castShadow = true;
    butt.receiveShadow = true;
    w.upper.add(butt);
    const cut = w.cut;
    const base = new THREE.Vector3(t.x, t.y + cut, t.z);
    const { group, pivot } = w;
    group.position.copy(base);
    group.quaternion.identity();
    pivot.position.set(0, 0, 0);
    const axis = new THREE.Vector3(dir.z, 0, -dir.x);
    const f: FallingTree = { tree: t, group, pivot, axis, dir, base, rest: Math.PI / 2, cut, cutM: w.cutM, angle: 0.02 + w.lean * 0.8, vel: 0.25, landed: -1, bounces: 0, drop: 0, kick: 0 };
    // Rest pose: the butt slides forward off the stump as the crown comes down, so
    // the trunk lies on the ground along its length. Lower the butt step by step while the
    // tree can still swing further down, keeping the deepest pose.
    f.rest = this.restAngle(f);
    {
      const kickFull = 1.0 * t.scale;
      let best = { d: 0, a: f.rest };
      for (let d = 0.05; d <= cut + 0.25; d += 0.05) {
        f.drop = d;
        f.kick = kickFull * Math.min(1, d / 0.3);
        const a = this.restAngle(f);
        if (a < best.a - 0.03) break;
        best = { d, a };
      }
      f.drop = best.d;
      f.kick = kickFull * Math.min(1, best.d / 0.3);
      f.rest = best.a;
    }
    this.falling.push(f);
    this.events.onFallStart(t);
    return true;
  }

  /** Slide out of the axe notch: a few centimetres along the fall as it tips. */
  private slip(f: FallingTree, angle: number): number {
    return 0.14 * f.tree.scale * smoothstep(0.2, f.rest, angle);
  }

  /** World point of a model-space point on a falling tree at a given angle. */
  private fallPoint(f: FallingTree, p: THREE.Vector3, angle: number, out: THREE.Vector3, settle = 1): THREE.Vector3 {
    this.q.setFromAxisAngle(f.axis, angle);
    out.copy(p).multiplyScalar(f.tree.scale).applyAxisAngle(this.yAxis, f.tree.rotY);
    out.y -= f.cut;
    out.applyQuaternion(this.q).add(f.base).addScaledVector(f.dir, this.slip(f, angle) + f.kick * settle);
    out.y -= f.drop * settle;
    return out;
  }

  /** 0 → 1 over the last part of the fall: the butt leaves the stump as the crown lands. */
  private settleK(f: FallingTree): number {
    return smoothstep(f.rest * 0.7, f.rest, f.angle);
  }

  /** Lowest surface a fallen trunk can lie on at (x, z). */
  private restHeight(x: number, z: number): number {
    return Math.max(this.terrain.height(x, z), SEA_LEVEL - 0.35);
  }

  /** First angle at which any part of the trunk or crown touches the ground (slopes included). */
  private restAngle(f: FallingTree): number {
    const spine = this.spines[f.tree.variant];
    const w = new THREE.Vector3();
    for (let a = 0.3; a < 2.3; a += 0.015) {
      for (const sp of spine) {
        if (sp.p.y < f.cutM + 0.2) continue;
        this.fallPoint(f, sp.p, a, w);
        if (w.y - sp.r * f.tree.scale < this.restHeight(w.x, w.z)) return Math.max(0.6, a - 0.015);
      }
    }
    return 2.3;
  }

  private yAxis = new THREE.Vector3(0, 1, 0);

  /** World points on a fallen trunk at fractions of its spine (root → crown). */
  private alongTrunk(f: FallingTree, fracs: number[]): THREE.Vector3[] {
    const spine = this.spines[f.tree.variant];
    const trunk = spine.filter((sp) => Math.abs(sp.p.x) + Math.abs(sp.p.z) < 6 || sp === spine[0]);
    const top = f.tree.kind === 'palm' ? trunk.findIndex((sp) => sp.r >= 0.45) : trunk.length - 1;
    const last = top > 0 ? top : trunk.length - 1;
    return fracs.map((fr) => {
      const k = Math.min(last, Math.round(fr * last));
      return this.fallPoint(f, trunk[k].p, f.angle, new THREE.Vector3());
    });
  }

  update(dt: number): void {
    for (const w of this.wounded.values()) {
      // A dry, elastic shudder from the foot after each blow, dying out fast.
      w.shakeT += dt;
      const shake = w.shakeAmp * Math.exp(-7 * w.shakeT) * Math.sin(w.shakeT * 26);
      this.q.setFromAxisAngle(w.axis, shake);
      w.group.quaternion.copy(this.q);
      // Nearly through: the part above the cut leans, the foot bending with it.
      w.lean += (w.leanTarget - w.lean) * Math.min(1, dt * 2.5);
      this.q.setFromAxisAngle(w.axis, w.lean);
      w.pivot.quaternion.copy(this.q);
      if (Math.abs(w.lean - w.builtLean) > 0.002) {
        w.foot.geometry.dispose();
        w.foot.geometry = this.buildFoot(w);
        w.builtLean = w.lean;
      }
    }
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const f = this.falling[k];
      if (f.landed < 0) {
        f.vel += 2.4 * Math.sin(f.angle + 0.06) * dt;
        f.angle += f.vel * dt;
        if (f.angle >= f.rest) {
          f.angle = f.rest;
          if (f.bounces === 0) {
            const crown = this.alongTrunk(f, [1])[0];
            crown.y = this.restHeight(crown.x, crown.z) + 0.3;
            this.events.onLanded(f.tree, f.dir, crown);
          }
          f.bounces++;
          // A damped rebound or two, then it lies still.
          f.vel = f.bounces < 3 ? -Math.abs(f.vel) * (f.bounces === 1 ? 0.2 : 0.1) : 0;
          if (f.bounces >= 3) f.landed = 0;
        }
      } else {
        f.landed += dt;
        if (f.landed > 0.55) {
          const along = this.alongTrunk(f, [0.25, 0.5, 0.75, 1]);
          this.group.remove(f.group);
          this.falling.splice(k, 1);
          f.tree.state = 'stump';
          this.events.onSettled(f.tree, f.dir, along);
          continue;
        }
      }
      this.q.setFromAxisAngle(f.axis, f.angle);
      f.pivot.quaternion.copy(this.q);
      const e = this.settleK(f);
      f.group.position.copy(f.base).addScaledVector(f.dir, this.slip(f, f.angle) + f.kick * e);
      f.group.position.y -= f.drop * e;
    }
  }

  get aliveCount(): number {
    let n = 0;
    for (const t of this.trees) if (t.state === 'alive') n++;
    return n;
  }
}

/** Rocks, bushes, ferns, grass and small collectible stones and sticks: all instanced. */
export class Props {
  readonly group = new THREE.Group();
  readonly smallRocks: { x: number; y: number; z: number; active: boolean }[] = [];
  readonly smallSticks: { x: number; y: number; z: number; active: boolean }[] = [];
  /** Every shrub: where it stands, its size, which instanced set and slot draws it. */
  readonly bushes: { x: number; y: number; z: number; scale: number; rotY: number; variant: number; set: number; slot: number; active: boolean }[] = [];
  /** Shrubs being cut down (toppling, then sinking away) and shrubs swaying from a blow. */
  private falling: { i: number; t: number; dx: number; dz: number; landed: boolean; onLand?: (landX: number, landZ: number, dirX: number, dirZ: number) => void }[] = [];
  private shaking: { i: number; t: number; dx: number; dz: number }[] = [];
  private animQ = new THREE.Quaternion();
  private animYaw = new THREE.Quaternion();
  private animM = new THREE.Matrix4();
  private animP = new THREE.Vector3();
  private animS = new THREE.Vector3();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  private animAxis = new THREE.Vector3();
  readonly bushSets: InstancedSet[];
  /** Fern sets per (shape, 64 m cell), culled with the shrubs. */
  private fernSets: InstancedSet[] = [];
  /** Fallen logs (centre, unit axis, length, radius): ferns gather along them. */
  private logSpots: { x: number; z: number; ax: number; az: number; len: number; r: number }[] = [];
  private pebbles: InstancedSet;
  private stickMesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(terrain: Terrain, colliders: ColliderGrid, exclusions: Exclusion[], tree: Forest, lib: AssetLibrary, blocked: (x: number, z: number) => boolean = () => false, grove?: { x: number; z: number; r0: number; r1: number }) {
    const rand = mulberry32(99);
    const d = this.dummy;
    const color = new THREE.Color();
    // Trees in an 8 m hash: with ~1750 trees a linear scan per placement try is far too slow.
    const treeGrid = new Map<string, Tree[]>();
    for (const t of tree.trees) {
      const k = `${Math.floor(t.x / 8)}:${Math.floor(t.z / 8)}`;
      let l = treeGrid.get(k);
      if (!l) treeGrid.set(k, (l = []));
      l.push(t);
    }
    const nearTree = (x: number, z: number, r: number) => {
      const n = Math.ceil(r / 8);
      const gx = Math.floor(x / 8);
      const gz = Math.floor(z / 8);
      for (let i = -n; i <= n; i++)
        for (let j = -n; j <= n; j++) for (const t of treeGrid.get(`${gx + i}:${gz + j}`) ?? []) if ((t.x - x) ** 2 + (t.z - z) ** 2 < r * r) return true;
      return false;
    };
    const excluded = (x: number, z: number, pad = 0) => exclusions.some((e) => Math.hypot(x - e.x, z - e.z) < e.r + pad);

    // Boulders: CC0 rocks normalised to a 2 m footprint (radius ~1), scaled per instance.
    // Highland rocks are the big cliff/tall shapes; the lowlands get rounder stones.
    const highland: AssetName[] = ['rockCliff', 'rockLarge', 'rockTall'];
    const lowland: AssetName[] = ['rockMedium', 'rockRound', 'rockSmall'];
    const rockNames = [...highland, ...lowland];
    // The CC0 rock shapes keep their geometry but share one natural grey stone material
    // (the detail rock texture with bump), so every rock reads as the same stone.
    const tex = detailTextures();
    const stone = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x9a978f).multiplyScalar(1.25), roughness: 0.93, map: tex.rock, bumpMap: tex.rockBump, bumpScale: 3, flatShading: true });
    const stoneNoUv = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x8e8b84).multiplyScalar(1.1), roughness: 0.93, flatShading: true });
    const rockSets = rockNames.map((n) => {
      const parts = lib.parts(n, { by: 'footprint', value: 2 }).map((p) => ({ geometry: p.geometry, material: p.geometry.attributes.uv ? stone : stoneNoUv }));
      return new InstancedSet(parts, 120, true);
    });
    // Rock heights after normalisation, to bury each one by a fraction of its height.
    const rockHeights = rockNames.map((n) => {
      const parts = lib.parts(n, { by: 'footprint', value: 2 });
      let top = 0;
      for (const p of parts) {
        p.geometry.computeBoundingBox();
        top = Math.max(top, p.geometry.boundingBox!.max.y);
      }
      return top;
    });
    /** Lowest ground under a footprint of radius r (centre plus a ring of samples). */
    const lowest = (x: number, z: number, r: number) => {
      let low = terrain.height(x, z);
      for (let k = 0; k < 8; k++) {
        const a2 = (k / 8) * Math.PI * 2;
        low = Math.min(low, terrain.height(x + Math.cos(a2) * r, z + Math.sin(a2) * r));
      }
      return low;
    };
    // Place a rock with its base sunk ~35% of its height below the lowest ground
    // under its footprint, so no rock ever floats over a slope.
    const placeRock = (set: number, x: number, z: number, s: number, sy: number, yaw: number) => {
      const footR = s * 0.9;
      const ground = lowest(x, z, footR);
      const height = rockHeights[set] * s * sy;
      d.position.set(x, ground - height * 0.35, z);
      d.rotation.set((rand() - 0.5) * 0.12, yaw, (rand() - 0.5) * 0.12);
      d.scale.set(s * (0.9 + rand() * 0.25), s * sy, s * (0.9 + rand() * 0.25));
      d.updateMatrix();
      color.setHSL(0.09, 0.03 + rand() * 0.05, 0.42 + rand() * 0.16).multiplyScalar(1.9);
      rockSets[set].push(d.matrix, color);
      const top = ground + height * 0.65;
      if (s > 0.7) colliders.add({ x, z, r: s * 0.85, y0: ground - 1, y1: top, kind: 'rock', ref: 0 });
    };

    // Northern cliffs: rows of large cliff/boulder rocks along the highland spine.
    let tries = 0;
    let clusters = 0;
    while (clusters < 16 && tries < 4000) {
      tries++;
      const cx = (rand() - 0.5) * 380;
      const cz = -110 - rand() * 90;
      const h = terrain.height(cx, cz);
      if (h < 6 || excluded(cx, cz, 10) || terrain.coastDistance(cx, cz) < 18) continue;
      const along = rand() * Math.PI;
      const count = 3 + Math.floor(rand() * 4);
      for (let k = 0; k < count; k++) {
        const off = (k - count / 2) * (3.2 + rand() * 1.5);
        const x = cx + Math.cos(along) * off + (rand() - 0.5) * 2;
        const z = cz + Math.sin(along) * off + (rand() - 0.5) * 2;
        if (nearTree(x, z, 2)) continue;
        const s = 2.2 + rand() * 2.6;
        placeRock(rand() < 0.6 ? 0 : 1, x, z, s, 0.9 + rand() * 0.6, along + (rand() - 0.5) * 0.8);
      }
      clusters++;
    }

    // Scattered boulders elsewhere, mostly smaller and rounder.
    let b = 0;
    tries = 0;
    while (b < 150 && tries < 24000) {
      tries++;
      const x = (rand() - 0.5) * 540;
      const z = (rand() - 0.5) * 540;
      const h = terrain.height(x, z);
      if (h < 0.6 || excluded(x, z, 4)) continue;
      const north = smoothstep(30, 150, -z);
      if (rand() > 0.12 + north * 0.6) continue;
      if (terrain.isInLake(x, z) || nearTree(x, z, 2.5)) continue;
      const big = north > 0.5 && rand() < 0.35;
      const s = big ? 1.2 + rand() * rand() * 2.5 : 0.45 + rand() * rand() * 1.8;
      const set = big ? Math.floor(rand() * 3) : 3 + Math.floor(rand() * 3);
      placeRock(set, x, z, s, 0.8 + rand() * 0.4, rand() * Math.PI * 2);
      b++;
    }
    for (const s of rockSets) s.finish(this.group);

    // Shrubs built in code (dark twigs, alpha-cut moss/olive leaf sprays, four shapes from a
    // low spreading bush to a tall open sapling); swaying, no cast shadows.
    const BUSHES_PER_VARIANT = 480;
    const bushVariants = buildBushVariants();
    // One instanced set per (variant, 64 m cell), like the trees: far cells are culled.
    const bushSets: InstancedSet[] = [];
    this.bushSets = bushSets;
    for (const parts of bushVariants) for (const p of parts) addWind(p.material as THREE.Material, 0.1, 0.06);
    {
      // Leaf sprays are double-sided cards: keep their up-leaning normal on both faces.
      const lm = bushMaterials().leaf;
      const windCompile = lm.onBeforeCompile;
      lm.onBeforeCompile = (shader, renderer) => {
        windCompile.call(lm, shader, renderer);
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
      };
      lm.customProgramCacheKey = () => 'bush-leaves-wind';
      addLeafTranslucency(lm);
    }
    const perVariant = bushVariants.map(() => 0);
    const bushPlan: { x: number; y: number; z: number; s: number; rotY: number; variant: number; bright: number }[] = [];
    // Candidates: a ring at the edge of the wreck's clearing, then a jittered grid over the
    // whole island (one spot per cell), visited in shuffled order so the per-variant budget
    // never runs out in one corner and leaves another bare.
    const cand: { x: number; z: number; inGrove: boolean }[] = [];
    if (grove) {
      for (let k = 0; k < 190; k++) {
        const ga = rand() * Math.PI * 2;
        const gr = grove.r0 + rand() * (grove.r1 - grove.r0);
        cand.push({ x: grove.x + Math.cos(ga) * gr, z: grove.z + Math.sin(ga) * gr, inGrove: true });
      }
    }
    const BSTEP = 6.2;
    for (let gz = -250; gz < 250; gz += BSTEP) for (let gx = -250; gx < 250; gx += BSTEP) cand.push({ x: gx + rand() * BSTEP, z: gz + rand() * BSTEP, inGrove: false });
    for (let i = cand.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [cand[i], cand[j]] = [cand[j], cand[i]];
    }
    for (const { x, z, inGrove } of cand) {
      if (bushPlan.length >= BUSHES_PER_VARIANT * bushVariants.length) break;
      if (terrain.surfaceAt(x, z) !== 'grass' || (!inGrove && excluded(x, z))) continue;
      const h = terrain.height(x, z);
      // Shrubs keep off the wreck's dirt, the luggage and the ramp, and out of tree trunks.
      if (blocked(x, z) || nearTree(x, z, 1.2)) continue;
      // Concentrated in the forest: open grassland keeps only a few.
      if (!inGrove && terrain.forestAt(x, z) < 0.3 && !nearTree(x, z, 5) && rand() < 0.8) continue;
      let variant = Math.floor(rand() * bushVariants.length);
      for (let k = 0; k < bushVariants.length && perVariant[variant] >= BUSHES_PER_VARIANT; k++) variant = (variant + 1) % bushVariants.length;
      if (perVariant[variant] >= BUSHES_PER_VARIANT) continue;
      perVariant[variant]++;
      const s = variant === 2 ? 0.9 + rand() * 0.25 : 0.95 + rand() * 0.6;
      // Shrubs only vary in brightness (their leaves carry the colour).
      bushPlan.push({ x, y: h - 0.05, z, s, rotY: rand() * 6, variant, bright: 0.85 + rand() * 0.3 });
    }
    {
      const BCELL = 40;
      const byCell = new Map<string, number>();
      const cellKey = (p: { x: number; z: number; variant: number }) => `${p.variant}:${Math.floor(p.x / BCELL)}:${Math.floor(p.z / BCELL)}`;
      for (const p of bushPlan) byCell.set(cellKey(p), (byCell.get(cellKey(p)) ?? 0) + 1);
      const setIndex = new Map<string, number>();
      for (const [key, n] of byCell) {
        setIndex.set(key, bushSets.length);
        bushSets.push(new InstancedSet(bushVariants[Number(key.split(':')[0])], n, false));
      }
      for (const p of bushPlan) {
        const si = setIndex.get(cellKey(p))!;
        d.position.set(p.x, p.y, p.z);
        d.rotation.set(0, p.rotY, 0);
        d.scale.setScalar(p.s);
        d.updateMatrix();
        color.setScalar(p.bright);
        const slot = bushSets[si].push(d.matrix, color);
        this.bushes.push({ x: p.x, y: p.y, z: p.z, scale: p.s, rotY: p.rotY, variant: p.variant, set: si, slot, active: true });
      }
    }
    for (const b2 of bushSets) b2.finish(this.group);

    this.buildFallenLogs(terrain, colliders, rand, nearTree, excluded, blocked);

    // Wildflower beds from photographed CC0 atlases (Poly Haven): blue-violet periwinkle and
    // yellow lesser celandine, in small drifts around the lake, in clearings and along the
    // forest edge. One instanced draw per species, cards cut with a hard alpha test.
    {
      const flowerMat = (file: string, key: string) => {
        const m = new THREE.MeshStandardMaterial({ map: floraTexture(file), alphaTest: 0.45, roughness: 0.7, metalness: 0, side: THREE.DoubleSide });
        addWind(m, 0.06, 0.12);
        keepFrontNormals(m, key);
        addLeafTranslucency(m);
        return m;
      };
      const beds: { geo: THREE.BufferGeometry; mat: THREE.Material; n: number; lake: number; scale: number; tint: () => void }[] = [
        {
          geo: flowerPatchGeometry(periwinkleGeometry, [11, 12, 13]),
          mat: flowerMat('flower_periwinkle_512.png', 'periwinkle'),
          n: 520,
          lake: 0.5,
          scale: 1.05,
          // Shifts the photo's pink toward the blue-violet of the wild plant.
          tint: () => color.setRGB(0.56 + rand() * 0.08, 0.7 + rand() * 0.08, 1.05),
        },
        {
          geo: flowerPatchGeometry(celandineGeometry, [21, 22, 23]),
          mat: flowerMat('flower_celandine_512.png', 'celandine'),
          n: 460,
          lake: 0.55,
          scale: 1.35,
          tint: () => color.setScalar(0.92 + rand() * 0.14),
        },
      ];
      for (const bed of beds) {
        const set = new InstancedSet([{ geometry: bed.geo, material: bed.mat }], bed.n, false);
        let ft = 0;
        while (set.count < bed.n && ft < 60000) {
          ft++;
          // A drift centre, then 4-9 patches scattered around it.
          const lakeSide = rand() < bed.lake;
          const a = rand() * Math.PI * 2;
          const cx = lakeSide ? LAKE_CENTER.x + Math.cos(a) * LAKE_RADIUS * (1.0 + rand() * 0.45) : (rand() - 0.5) * 480;
          const cz = lakeSide ? LAKE_CENTER.z + Math.sin(a) * LAKE_RADIUS * (1.0 + rand() * 0.45) : (rand() - 0.5) * 480;
          if (terrain.surfaceAt(cx, cz) !== 'grass' || excluded(cx, cz) || blocked(cx, cz) || terrain.isInLake(cx, cz)) continue;
          // Away from the lake: clearings and forest edges, not deep shade.
          if (!lakeSide && (terrain.forestAt(cx, cz) > 0.55 || rand() < 0.4)) continue;
          const patches = 4 + Math.floor(rand() * 6);
          for (let k = 0; k < patches && set.count < bed.n; k++) {
            const pa = rand() * Math.PI * 2;
            const pr = Math.sqrt(rand()) * 2.6;
            const x = cx + Math.cos(pa) * pr;
            const z = cz + Math.sin(pa) * pr;
            if (terrain.surfaceAt(x, z) !== 'grass' || blocked(x, z) || terrain.isInLake(x, z) || nearTree(x, z, 0.6)) continue;
            d.position.set(x, terrain.height(x, z) - 0.015, z);
            d.rotation.set(0, rand() * 6.3, 0);
            d.scale.setScalar(bed.scale * (0.85 + rand() * 0.4));
            d.updateMatrix();
            bed.tint();
            set.push(d.matrix, color);
          }
        }
        set.finish(this.group);
      }
    }

    // Ferns: the photoscanned Pine Forest fern (Poly Haven fern_02, 4 shapes) in the
    // understorey, under the trees and along fallen logs. One set per (shape, 64 m cell) so
    // the cells lost in the fog are skipped like the shrubs.
    {
      const fernMats = new Set<THREE.Material>();
      // Only the two light shapes (~800 tris each); the two ~2300-tri ones are dropped and
      // the light ones vary by scale and yaw instead.
      const tris = (parts: InstancePart[]) => parts.reduce((s, p) => s + (p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count) / 3, 0);
      const shapes = [0, 1, 2, 3]
        .map((k) => lib.parts('fernForest', { by: 'height', value: [1.05, 0.9, 0.75, 0.62][k] }, k))
        .sort((a, b) => tris(a) - tris(b))
        .slice(0, 2);
      for (const parts of shapes) {
        for (const p of parts) {
          const m = p.material as THREE.MeshStandardMaterial;
          if (fernMats.has(m)) continue;
          fernMats.add(m);
          m.alphaTest = 0.45;
          m.side = THREE.DoubleSide;
          m.roughness = 0.8;
          addWind(m, 0.12, 0.08);
          keepFrontNormals(m, 'fern');
          addLeafTranslucency(m);
        }
      }
      const FERNS = 450;
      const plan: { x: number; z: number; s: number; yaw: number; shape: number; b: number }[] = [];
      let tries2 = 0;
      while (plan.length < FERNS && tries2 < 80000) {
        tries2++;
        let x: number;
        let z: number;
        if (this.logSpots.length && rand() < 0.3) {
          // Beside a fallen log, on either flank.
          const L = this.logSpots[Math.floor(rand() * this.logSpots.length)];
          const t = (rand() - 0.5) * L.len * 0.9;
          const side = (rand() < 0.5 ? -1 : 1) * (L.r + 0.35 + rand() * 0.6);
          x = L.x + L.ax * t - L.az * side;
          z = L.z + L.az * t + L.ax * side;
        } else {
          const tr = tree.trees[Math.floor(rand() * tree.trees.length)];
          if (!tr) break;
          const a = rand() * Math.PI * 2;
          const rr = 0.9 + rand() * 2.8;
          x = tr.x + Math.cos(a) * rr;
          z = tr.z + Math.sin(a) * rr;
        }
        if (terrain.surfaceAt(x, z) !== 'grass' || excluded(x, z) || blocked(x, z) || terrain.isInLake(x, z) || terrain.slope(x, z) > 0.45) continue;
        if (terrain.forestAt(x, z) < 0.25 || nearTree(x, z, 0.55)) continue;
        plan.push({ x, z, s: 0.75 + rand() * 0.6, yaw: rand() * 6.3, shape: Math.floor(rand() * shapes.length), b: 1.5 + rand() * 0.35 });
      }
      const FCELL = 40;
      const key = (p: { x: number; z: number; shape: number }) => `${p.shape}:${Math.floor(p.x / FCELL)}:${Math.floor(p.z / FCELL)}`;
      const counts = new Map<string, number>();
      for (const p of plan) counts.set(key(p), (counts.get(key(p)) ?? 0) + 1);
      const byCell = new Map<string, InstancedSet>();
      for (const [k, n] of counts) byCell.set(k, new InstancedSet(shapes[Number(k.split(':')[0])], n, false));
      for (const p of plan) {
        d.position.set(p.x, terrain.height(p.x, p.z) - 0.03, p.z);
        d.rotation.set(0, p.yaw, 0);
        d.scale.setScalar(p.s);
        d.updateMatrix();
        byCell.get(key(p))!.push(d.matrix, color.setScalar(p.b));
      }
      for (const set of byCell.values()) {
        set.finish(this.group);
        this.fernSets.push(set);
      }
    }

    // Lily pads: round, notched leaves resting on the calm water near the lake's edge,
    // a few with a pale flower. One instanced draw.
    {
      const pad = new THREE.CircleGeometry(0.3, 14, 0.25, Math.PI * 2 - 0.5);
      pad.rotateX(-Math.PI / 2);
      const pc = new Float32Array(pad.attributes.position.count * 3);
      for (let i = 0; i < pc.length; i += 3) new THREE.Color(0x4e6e30).toArray(pc, i);
      pad.setAttribute('color', new THREE.BufferAttribute(pc, 3));
      pad.deleteAttribute('uv');
      const padMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
      const pads = new InstancedSet([{ geometry: pad, material: padMat }], 90, false);
      let pt = 0;
      while (pads.count < 90 && pt < 20000) {
        pt++;
        const a = rand() * Math.PI * 2;
        const rr = LAKE_RADIUS * (0.55 + rand() * 0.45);
        const x = LAKE_CENTER.x + Math.cos(a) * rr;
        const z = LAKE_CENTER.z + Math.sin(a) * rr;
        if (!terrain.isInLake(x, z) || terrain.height(x, z) > LAKE_LEVEL - 0.15) continue;
        d.position.set(x, LAKE_LEVEL + 0.02, z);
        d.rotation.set(0, rand() * 6, 0);
        d.scale.setScalar(0.7 + rand() * 0.8);
        d.updateMatrix();
        color.setHSL(0.24 + rand() * 0.05, 0.4, 0.3 + rand() * 0.12).multiplyScalar(2.2);
        pads.push(d.matrix, color);
      }
      pads.finish(this.group);
    }

    // Palms are part of the Forest now, so they can be chopped.


    // Grass is the dynamic low carpet in grass.ts (GrassField).

    // Small stones the player can pick up (CC0 pebble).
    this.pebbles = new InstancedSet(lib.parts('pebble', { by: 'footprint', value: 0.32 }).map((p) => ({ geometry: p.geometry, material: p.geometry.attributes.uv ? stone : stoneNoUv })), 70, true);
    tries = 0;
    while (this.pebbles.count < 70 && tries < 20000) {
      tries++;
      const x = (rand() - 0.5) * 480;
      const z = (rand() - 0.5) * 480;
      const h = terrain.height(x, z);
      if (h < 0.5 || terrain.isInLake(x, z) || terrain.slope(x, z) > 0.3) continue;
      if (this.pebbles.count < 12 && Math.abs(h - LAKE_LEVEL) > 2.5 && z < 120) continue;
      d.position.set(x, lowest(x, z, 0.15) - 0.04, z);
      d.rotation.set(0, rand() * 6, 0);
      d.scale.setScalar(0.9 + rand() * 0.4);
      d.updateMatrix();
      this.pebbles.push(d.matrix, color.setRGB(1, 1, 1));
      this.smallRocks.push({ x, y: h + 0.08, z, active: true });
    }
    this.pebbles.finish(this.group);

    // Sticks (gravetos) under the trees.
    const stickGeo = new THREE.CylinderGeometry(0.022, 0.03, 0.75, 5);
    stickGeo.rotateZ(Math.PI / 2);
    const twig = new THREE.CylinderGeometry(0.012, 0.016, 0.25, 4);
    twig.rotateZ(Math.PI / 2 - 0.7);
    twig.translate(0.12, 0.06, 0);
    const stickAll = mergeGeometries([stickGeo, twig])!;
    const stickMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x8a6440).multiplyScalar(1.3), roughness: 0.95, map: tex.bark });
    this.stickMesh = new THREE.InstancedMesh(stickAll, stickMat, 110);
    let nst = 0;
    tries = 0;
    while (nst < 110 && tries < 20000) {
      tries++;
      const tr = tree.trees[Math.floor(rand() * tree.trees.length)];
      if (!tr) break;
      const a = rand() * Math.PI * 2;
      const dist = 1.5 + rand() * 4;
      const x = tr.x + Math.cos(a) * dist;
      const z = tr.z + Math.sin(a) * dist;
      if (terrain.slope(x, z) > 0.3 || terrain.isInLake(x, z)) continue;
      const h = terrain.height(x, z);
      d.position.set(x, h + 0.04, z);
      d.rotation.set(0, rand() * 6, 0);
      d.scale.setScalar(0.9 + rand() * 0.3);
      d.updateMatrix();
      this.stickMesh.setMatrixAt(nst, d.matrix);
      this.smallSticks.push({ x, y: h + 0.05, z, active: true });
      nst++;
    }
    this.stickMesh.count = nst;
    this.stickMesh.castShadow = true;
    this.group.add(this.stickMesh);
  }

  /**
   * ~110 fallen logs lying in the forest, built like the logs the player carries: a clean
   * 14-sided bark tube (continuous u 0..2, bark v in metres, analytic normals) with only a
   * whisper of bow and girth change, pale ring-cut ends, and an olive moss tint on the upper
   * side in vertex colours over a near-white base so the bark stays readable. Three length
   * classes (so the bark is never stretched), two draws each. Each log is set on the ground
   * along its length (rejected where the ground under it bends too much) and blocks as a row
   * of low colliders.
   */
  private buildFallenLogs(terrain: Terrain, colliders: ColliderGrid, rand: () => number, nearTree: (x: number, z: number, r: number) => boolean, excluded: (x: number, z: number, pad?: number) => boolean, blocked: (x: number, z: number) => boolean): void {
    const SIDES = 14;
    const bark = barkMaterial().clone();
    bark.vertexColors = true;
    bark.color.setHex(0xffffff);
    const cutMat = pineCutMaterial();
    // Olive moss (0.52, 0.66, 0.36) as a tint; the vertex colour multiplies the dark bark map, so
    // it is lifted ×1.9 to read as green moss rather than darker bark.
    const mossC = new THREE.Color(0.52 * 1.9, 0.66 * 1.9, 0.36 * 1.9);
    /** A log of length L along +X, radius 1 (scaled per instance), centred on the origin. */
    const build = (L: number, seed: number): InstancePart[] => {
      const lr = mulberry32(seed);
      const ph = [lr() * 6, lr() * 6, lr() * 6];
      const rows = Math.max(6, Math.round(L * 1.6));
      const pos: number[] = [];
      const nor: number[] = [];
      const uv: number[] = [];
      const col: number[] = [];
      const idx: number[] = [];
      const c = new THREE.Color();
      const radius = (t: number, phi: number) => 1 + 0.025 * Math.sin(phi * 2 + ph[0]) + 0.02 * Math.sin(t * 5 + ph[1]) - 0.06 * t;
      const bow = (t: number) => 0.05 * Math.sin(Math.PI * t);
      for (let i = 0; i <= rows; i++) {
        const t = i / rows;
        const x = (t - 0.5) * L;
        for (let j = 0; j <= SIDES; j++) {
          const phi = (j / SIDES) * Math.PI * 2;
          const cy = Math.cos(phi);
          const cz = Math.sin(phi);
          const rr = radius(t, phi);
          pos.push(x, cy * rr + bow(t), cz * rr);
          nor.push(0, cy, cz);
          uv.push((j / SIDES) * 2, (x + L / 2) / 1.4);
          // Neutral bark (0.95-1.05) with soft olive moss on top, in patches along the log.
          const patch = 0.5 + 0.5 * Math.sin(x * 1.7 + ph[2]) * Math.cos(phi * 1.5 + x * 0.6);
          const m = THREE.MathUtils.smoothstep(cy + patch * 0.35, 0.35, 0.95) * 0.85;
          const b = 0.95 + 0.1 * (0.5 + 0.5 * Math.sin(x * 3.1 + phi * 3 + ph[0]));
          c.setScalar(b).lerp(mossC, m);
          col.push(c.r, c.g, c.b);
        }
      }
      const row = SIDES + 1;
      for (let i = 0; i < rows; i++)
        for (let j = 0; j < SIDES; j++) {
          const a = i * row + j;
          const b = a + row;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      const body = new THREE.BufferGeometry();
      body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      body.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      body.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      body.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      body.setIndex(idx);
      // Ring-cut ends: discs matching the end rings, very slightly domed.
      const cp: number[] = [];
      const cn: number[] = [];
      const cu: number[] = [];
      const ci: number[] = [];
      for (const end of [0, 1]) {
        const t = end;
        const x = (t - 0.5) * L;
        const sgn = end ? 1 : -1;
        const base = cp.length / 3;
        cp.push(x + sgn * 0.04, bow(t), 0);
        cn.push(sgn, 0, 0);
        cu.push(0.5, 0.5);
        for (let j = 0; j <= SIDES; j++) {
          const phi = (j / SIDES) * Math.PI * 2;
          const rr = radius(t, phi);
          cp.push(x, Math.cos(phi) * rr + bow(t), Math.sin(phi) * rr);
          cn.push(sgn, 0, 0);
          cu.push(0.5 + Math.cos(phi) * 0.48, 0.5 + Math.sin(phi) * 0.48);
        }
        for (let j = 0; j < SIDES; j++) {
          if (end) ci.push(base, base + 1 + j, base + 2 + j);
          else ci.push(base, base + 2 + j, base + 1 + j);
        }
      }
      const caps = new THREE.BufferGeometry();
      caps.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
      caps.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3));
      caps.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2));
      caps.setIndex(ci);
      return [
        { geometry: body, material: bark },
        { geometry: caps, material: cutMat },
      ];
    };
    const CLASSES = [4.5, 6.5, 8.5];
    const N = 110;
    const sets = CLASSES.map((L, k) => new InstancedSet(build(L, 2718 + k * 31), N, true));
    const d = this.dummy;
    const tint = new THREE.Color();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    let placed = 0;
    let tries = 0;
    while (placed < N && tries < 120000) {
      tries++;
      const x = (rand() - 0.5) * 480;
      const z = (rand() - 0.5) * 480;
      if (terrain.surfaceAt(x, z) !== 'grass' || excluded(x, z, 3) || blocked(x, z) || terrain.isInLake(x, z)) continue;
      // In the forest: a tree near, but none under the log.
      if (!nearTree(x, z, 7)) continue;
      const cls = Math.floor(rand() * CLASSES.length);
      const sx = 0.9 + rand() * 0.2;
      const len = CLASSES[cls] * sx;
      const r = 0.2 + rand() * 0.18;
      const yaw = rand() * Math.PI;
      const ax = Math.cos(yaw);
      const az = -Math.sin(yaw);
      const x0 = x - (ax * len) / 2;
      const z0 = z - (az * len) / 2;
      const x1 = x + (ax * len) / 2;
      const z1 = z + (az * len) / 2;
      const h0 = terrain.height(x0, z0);
      const h1 = terrain.height(x1, z1);
      // The ground along the log against the straight line between its ends: the log rests
      // on the highest bumps, and is rejected where it would bridge a dip or bury a hump.
      let ok = true;
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = 0; k <= 8 && ok; k++) {
        const t = k / 8;
        const px = x0 + (x1 - x0) * t;
        const pz = z0 + (z1 - z0) * t;
        if (nearTree(px, pz, r + 0.9) || terrain.slope(px, pz) > 0.22 || blocked(px, pz)) ok = false;
        const dev = terrain.height(px, pz) - (h0 + (h1 - h0) * t);
        hi = Math.max(hi, dev);
        lo = Math.min(lo, dev);
      }
      if (!ok || hi - lo > r * 0.7) continue;
      const pitch = Math.atan2(h1 - h0, len);
      // Sunk ~28 % of the radius into the highest ground under it.
      const y = (h0 + h1) / 2 + hi + r * 0.72;
      d.position.set(x, y, z);
      e.set(0, yaw, pitch, 'YZX');
      q.setFromEuler(e);
      // A slight roll so the moss is never on exactly the same side.
      d.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (rand() - 0.5) * 0.5));
      d.scale.set(sx, r, r);
      d.updateMatrix();
      tint.setScalar(0.92 + rand() * 0.14);
      sets[cls].push(d.matrix, tint);
      placed++;
      this.logSpots.push({ x, z, ax, az, len, r });
      const top = y + r * 0.95;
      const nc = Math.max(2, Math.round(len / (r * 1.6)));
      for (let k = 0; k <= nc; k++) {
        const t = k / nc - 0.5;
        colliders.add({ x: x + ax * len * t * 0.92, z: z + az * len * t * 0.92, r: r * 0.95, y0: y - r, y1: top, kind: 'rock', ref: 0 });
      }
    }
    for (const st of sets) st.finish(this.group);
  }

  /** Skips the shrub cells the fog has already swallowed (they are small: a shorter range). */
  cullFar(eye: THREE.Vector3, maxDist: number): void {
    for (const s of this.bushSets) s.cullFar(eye, maxDist);
    for (const s of this.fernSets) s.cullFar(eye, maxDist);
  }

  /** Ray vs shrubs (a sphere over each one's leafy mass). */
  raycastBush(o: THREE.Vector3, d: THREE.Vector3, maxDist: number, inflate = 0): { t: number; index: number } | null {
    let best = maxDist;
    let idx = -1;
    for (let i = 0; i < this.bushes.length; i++) {
      const b = this.bushes[i];
      if (!b.active) continue;
      const r = (b.variant === 2 ? 0.45 : 0.55) * b.scale + inflate;
      const cy = b.y + Math.max(0.45, BUSH_CENTER[b.variant]) * b.scale;
      const ox = o.x - b.x;
      const oy = o.y - cy;
      const oz = o.z - b.z;
      if (ox * ox + oz * oz > (best + r + 1) * (best + r + 1)) continue;
      const bb = ox * d.x + oy * d.y + oz * d.z;
      const c = ox * ox + oy * oy + oz * oz - r * r;
      const disc = bb * bb - c;
      if (disc < 0) continue;
      let t = -bb - Math.sqrt(disc);
      if (t < 0) t = c < 0 ? 0 : -1;
      if (t >= 0 && t < best) {
        best = t;
        idx = i;
      }
    }
    return idx >= 0 ? { t: best, index: idx } : null;
  }

  /** Unit direction on the ground away from `from`, turned by up to ±0.25 rad at random. */
  private awayFrom(b: { x: number; z: number }, from: THREE.Vector3, jitter: number): [number, number] {
    let dx = b.x - from.x;
    let dz = b.z - from.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-4) {
      dx = 1;
      dz = 0;
    } else {
      dx /= d;
      dz /= d;
    }
    const a = (Math.random() * 2 - 1) * jitter;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    return [dx * c - dz * sn, dx * sn + dz * c];
  }

  /**
   * Writes shrub `i`'s slot: its own yaw, tipped by `angle` about the horizontal axis
   * across the direction (dx, dz) so its top falls that way, the base anchored at its
   * root and slid `slide` m along the fall, scaled by `shrink` and squashed in Y by `squash`,
   * sunk `sink` m into the ground.
   */
  private poseBush(i: number, angle: number, dx: number, dz: number, slide = 0, shrink = 1, squash = 1, sink = 0): void {
    const b = this.bushes[i];
    this.animYaw.setFromAxisAngle(Props.UP, b.rotY);
    this.animQ.setFromAxisAngle(this.animAxis.set(dz, 0, -dx), angle).multiply(this.animYaw);
    this.animP.set(b.x + dx * slide, b.y - sink, b.z + dz * slide);
    const s = b.scale * shrink;
    this.animS.set(s, s * squash, s);
    this.bushSets[b.set].set(b.slot, this.animM.compose(this.animP, this.animQ, this.animS));
  }

  /**
   * Cut a shrub down. It stops taking hits at once, then falls away from `fromPos`: the
   * tall sapling (variant 2) topples about its base like a felled tree (accelerating to
   * 84°, sliding forward a little), bounces as it lands and sinks into the undergrowth;
   * the low shrubs crush over fast (72°, flattening) and sink away. `onLand` fires where
   * the crown touches the ground, with the fall direction. Its slot is zeroed only at the end.
   */
  breakBush(i: number, fromPos: THREE.Vector3, onLand?: (landX: number, landZ: number, dirX: number, dirZ: number) => void): void {
    const b = this.bushes[i];
    if (!b || !b.active) return;
    b.active = false;
    this.shaking = this.shaking.filter((s) => s.i !== i);
    const [dx, dz] = this.awayFrom(b, fromPos, 0.25);
    this.falling.push({ i, t: 0, dx, dz, landed: false, onLand });
  }

  /** A blow that does not cut: a quick damped sway (~12°) away from `fromPos` and back. */
  shakeBush(i: number, fromPos: THREE.Vector3): void {
    const b = this.bushes[i];
    if (!b || !b.active) return;
    const [dx, dz] = this.awayFrom(b, fromPos, 0.15);
    const cur = this.shaking.find((s) => s.i === i);
    if (cur) Object.assign(cur, { t: 0, dx, dz });
    else this.shaking.push({ i, t: 0, dx, dz });
  }

  /** Advances the falling and swaying shrubs (only their own instance slots move). */
  update(dt: number): void {
    const D = Math.PI / 180;
    const ease = (x: number) => x * x * (3 - 2 * x);
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const f = this.falling[k];
      const b = this.bushes[f.i];
      f.t += dt;
      const tall = b.variant === 2;
      const fallT = tall ? 0.42 : 0.28;
      const endT = tall ? 0.72 : 0.52;
      if (f.t >= fallT && !f.landed) {
        f.landed = true;
        const reach = (tall ? 1.1 : 0.45) * b.scale;
        f.onLand?.(b.x + f.dx * reach, b.z + f.dz * reach, f.dx, f.dz);
      }
      if (f.t >= endT) {
        this.bushSets[b.set].set(b.slot, this.zero);
        this.falling.splice(k, 1);
        continue;
      }
      if (tall) {
        if (f.t < fallT) {
          // Toppling about the base, accelerating like a falling trunk.
          const u = f.t / fallT;
          this.poseBush(f.i, 84 * D * u * u, f.dx, f.dz, 0.12 * b.scale * u * u);
        } else {
          // Lands: a little bounce (84 -> 78 -> 86°) while it shrinks and sinks into the grass.
          const s = (f.t - fallT) / (endT - fallT);
          const ang = s < 0.35 ? 84 - 6 * Math.sin((Math.PI * s) / 0.35) : 84 + 2 * ease((s - 0.35) / 0.65);
          const gone = ease(s);
          this.poseBush(f.i, ang * D, f.dx, f.dz, 0.12 * b.scale, 1 - gone, 1, 0.15 * b.scale * gone);
        }
      } else if (f.t < fallT) {
        // Crushed over fast, flattening as it goes.
        const u = f.t / fallT;
        const e = 1 - (1 - u) * (1 - u);
        this.poseBush(f.i, 72 * D * e, f.dx, f.dz, 0.05 * b.scale * e, 1, 1 - 0.3 * e);
      } else {
        const s = (f.t - fallT) / (endT - fallT);
        const gone = ease(s);
        this.poseBush(f.i, 72 * D, f.dx, f.dz, 0.05 * b.scale, 1 - gone, 0.7, 0.1 * b.scale * gone);
      }
    }
    for (let k = this.shaking.length - 1; k >= 0; k--) {
      const sh = this.shaking[k];
      sh.t += dt;
      if (sh.t >= 0.35 || !this.bushes[sh.i].active) {
        if (this.bushes[sh.i].active) this.poseBush(sh.i, 0, sh.dx, sh.dz);
        this.shaking.splice(k, 1);
        continue;
      }
      // Damped sway: away from the blow (~12°), back past upright, settling to rest.
      const ang = 16 * D * Math.exp(-6 * sh.t) * Math.sin((2 * Math.PI * sh.t) / 0.2) * (1 - sh.t / 0.35);
      this.poseBush(sh.i, ang, sh.dx, sh.dz);
    }
  }

  hideSmallStick(i: number): void {
    this.smallSticks[i].active = false;
    this.stickMesh.setMatrixAt(i, this.zero);
    this.stickMesh.instanceMatrix.needsUpdate = true;
  }

  hideSmallRock(i: number): void {
    this.smallRocks[i].active = false;
    this.pebbles.set(i, this.zero);
  }

  private buildGrassTuft(): THREE.BufferGeometry {
    const blades = 5;
    const pos: number[] = [];
    const col: number[] = [];
    const nor: number[] = [];
    const base = new THREE.Color(0x355d22);
    const tip = new THREE.Color(0x9cc45a);
    for (let i = 0; i < blades; i++) {
      const a = (i / blades) * Math.PI * 2 + Math.random() * 0.6;
      const r = 0.08 + Math.random() * 0.1;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const w = 0.06;
      const px = -Math.sin(a) * w;
      const pz = Math.cos(a) * w;
      const hgt = 0.38 + Math.random() * 0.3;
      const lean = 0.12 + Math.random() * 0.12;
      pos.push(cx - px, 0, cz - pz, cx + px, 0, cz + pz, cx + Math.cos(a) * lean, hgt, cz + Math.sin(a) * lean);
      col.push(base.r, base.g, base.b, base.r, base.g, base.b, tip.r, tip.g, tip.b);
      nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return g;
  }
}
