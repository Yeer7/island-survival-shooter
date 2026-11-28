import * as THREE from 'three';
import { AssetLibrary } from '../assets/assets';
import { PuffEmitter } from '../fx/particles';

/**
 * The Alpha Wolf, the island's final beast: the project author's black wolf model
 * (`enemyWolf`, a Tripo AI mesh skinned to a 21-bone skeleton with no clips), scaled to
 * ~2 m tall and ~3.1 m long, facing +Z with its feet on y = 0, with a faint red glow in
 * its eyes and a wisp of embers and dark smoke round its chest.
 *
 * There are no animation clips, so `updateAnim` animates it procedurally: the whole body
 * (bounce, pitch about the hind hips, roll, lunge, the fall) plus small turns of the safe
 * bones of the skeleton (the two spine bones, head, tail and the front legs; the
 * auto-rig left the right hind leg incomplete, so the hind legs are never posed). Each
 * bone turn is applied about a model axis (X pitch, Y yaw, Z roll) on top of its bind
 * pose, so small angles never twist the mesh.
 */

export type WolfMode = 'idle' | 'walk' | 'run' | 'attack' | 'roar' | 'pounce' | 'stagger' | 'death';

export interface AlphaWolf {
  root: THREE.Group;
  /** Body materials that take the hit flash (not the glowing eyes). */
  mats: THREE.MeshStandardMaterial[];
  /** Red embers and dark smoke round the chest (add `points` to the scene). */
  fx: PuffEmitter[];
  /** Bones by short name (Spine_0, Head_1, Tail_0, 0_Left_Limb_0...). */
  rig: Record<string, THREE.Bone>;
  /** The eye glow (two small emissive almonds riding the head bone). */
  eyes: THREE.Group;
  mode: WolfMode;
  /**
   * `speed` in m/s picks walk or gallop and the stride rate; `attack` is the attack's
   * progress 0..1 and `bite` the fraction of it where the jaws close; `look` turns the
   * head toward the player (radians, relative to the body); `enraged` (phase 2) burns
   * the eyes and embers brighter. For 'pounce', `phase` is crouch / air / recover and
   * `phaseT` its progress 0..1; for 'stagger', `phaseT` is the stun's progress.
   */
  updateAnim(
    dt: number,
    p: { mode: WolfMode; speed: number; attack?: number; bite?: number; look?: number; enraged?: boolean; phase?: 'crouch' | 'air' | 'recover'; phaseT?: number },
  ): void;
}

/** Height of the model in metres: ~4.8 m nose to tail, shoulders ~2 m, above the player's eyes. */
export const ALPHA_HEIGHT = 3.1;
/**
 * Scale against the 2 m wolf the eyes and the motions were measured on: every offset
 * in metres (eye position and size, bob, lunge, the fall) is multiplied by it.
 */
const K = ALPHA_HEIGHT / 2.0;

/**
 * Centre of each eye in the model's bind pose (metres; +X is the wolf's left, it faces
 * +Z), measured by ray-casting the painted eyes of the texture, sunk a few mm into the
 * skin so the glow sits in the eye and never floats in front of it.
 */
const EYE = { x: 0.114 * K, y: 1.505 * K, z: 1.262 * K };

const ss = (e0: number, e1: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/** A bone that can be turned about the model's X/Y/Z axes on top of its bind pose. */
class Joint {
  private bind: THREE.Quaternion;
  private axes: THREE.Vector3[];
  private q = new THREE.Quaternion();
  constructor(readonly bone: THREE.Bone, rootInv: THREE.Quaternion) {
    this.bind = bone.quaternion.clone();
    const world = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(rootInv);
    const inv = world.clone().invert();
    // Turning about v in the bone's own frame equals turning about (world * v) in the model.
    this.axes = AXES.map((a) => a.clone().applyQuaternion(inv).normalize());
  }
  set(x: number, y = 0, z = 0): void {
    const b = this.bone.quaternion.copy(this.bind);
    if (x) b.multiply(this.q.setFromAxisAngle(this.axes[0], x));
    if (y) b.multiply(this.q.setFromAxisAngle(this.axes[1], y));
    if (z) b.multiply(this.q.setFromAxisAngle(this.axes[2], z));
  }
}

export function buildAlphaWolf(lib: AssetLibrary): AlphaWolf {
  const root = new THREE.Group();
  root.name = 'alphaWolf';
  // body: the whole-body motion (bounce, pitch, roll, lunge) under the root.
  const body = new THREE.Group();
  root.add(body);
  const model = lib.instance('enemyWolf', { by: 'height', value: ALPHA_HEIGHT });
  body.add(model);

  // Own materials (per wolf, for the hit flash): keep the black fur texture, a little
  // rougher so the fur catches the light instead of turning into a black hole.
  const mats: THREE.MeshStandardMaterial[] = [];
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.receiveShadow = true;
    // Skinned: the bind-pose bounds do not follow the bones.
    m.frustumCulled = false;
    const src = m.material as THREE.MeshStandardMaterial;
    const mat = new THREE.MeshStandardMaterial({ map: src.map ?? null, color: 0xffffff, roughness: 0.82, metalness: 0 });
    if (mat.map) mat.map.anisotropy = 4;
    m.material = mat;
    mats.push(mat);
  });

  // Bones by their short name (GLTFLoader strips the ':' of "tripo::Spine_0").
  root.updateMatrixWorld(true);
  const rootInv = root.getWorldQuaternion(new THREE.Quaternion()).invert();
  const rig: Record<string, THREE.Bone> = {};
  model.traverse((o) => {
    if ((o as THREE.Bone).isBone) rig[o.name.replace(/^tripo:*/, '')] = o as THREE.Bone;
  });
  const joint = (name: string) => (rig[name] ? new Joint(rig[name], rootInv) : null);
  const spine0 = joint('Spine_0');
  const spine1 = joint('Spine_1');
  const head1 = joint('Head_1');
  const head2 = joint('Head_2');
  const tail0 = joint('Tail_0');
  const tail1 = joint('Tail_1');
  // Front legs: shoulder (whole leg), forearm and paw; left (+X) then right.
  const shoulder = [joint('bone_12'), joint('bone_15')];
  const fore = [joint('0_Left_Limb_0'), joint('0_Right_Limb_0')];
  const paw = [joint('0_Left_Limb_1'), joint('0_Right_Limb_1')];

  // Eyes: a faint red glow set into the model's own eyes, riding the head bone.
  const EYE_GLOW = 1.6;
  const EYE_RAGE = 3.2;
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x300000, emissive: 0xff1e12, emissiveIntensity: EYE_GLOW, toneMapped: false });
  const eyes = new THREE.Group();
  for (const sx of [-1, 1]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), eyeMat);
    e.scale.set(0.03 * K, 0.011 * K, 0.012 * K);
    e.position.set(sx * EYE.x, EYE.y, EYE.z);
    // Turned out to the side of the face, outer corner raised like the painted eye.
    e.rotation.set(0, sx * 0.45, sx * 0.35);
    eyes.add(e);
  }
  const headBone = rig.Head_1 ?? rig.Head_0;
  if (headBone) {
    // Built in model space; re-expressed under the head bone so it follows the head.
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(headBone.matrixWorld).invert();
    eyes.applyMatrix4(inv);
    headBone.add(eyes);
  } else body.add(eyes);

  // Embers and dark wisps round the chest (world space).
  const embers = new PuffEmitter(20, { life: 1.8, rise: 0.55 * K, spread: 0.8 * K, size0: 0.12 * K, size1: 0.03 * K, alpha: 0.85, color: 0xff3a10, color2: 0x7a0a04, additive: true });
  const smoke = new PuffEmitter(12, { life: 2.4, rise: 0.3 * K, spread: 0.7 * K, size0: 0.3 * K, size1: 0.8 * K, alpha: 0.18, color: 0x161010, color2: 0x0a0606, additive: false });
  // Phase 2 (Alpha Fury): a denser, hotter shower of embers on top.
  const rage = new PuffEmitter(26, { life: 1.4, rise: 1.1 * K, spread: 1.1 * K, size0: 0.16 * K, size1: 0.04 * K, alpha: 0.95, color: 0xff5a18, color2: 0xb01006, additive: true });
  embers.wind.set(0.2, 0, -0.1);
  smoke.wind.set(0.3, 0, -0.1);
  rage.wind.set(0.15, 0, -0.1);
  // Shown only in phase 2 (the tribe's visibility pass checks this flag).
  rage.points.userData.rage = true;
  const fx = [embers, smoke, rage];

  // ------------------------------------------------------------ animation
  const st = { t: 0, gait: 0, moveW: 0, runW: 0, atkW: 0, atk: 1, bite: 0.5, roarT: -1, deadT: -1, look: 0, rage: 0, side: Math.random() < 0.5 ? 1 : -1 };
  const hip = new THREE.Vector3(0, ALPHA_HEIGHT * 0.52, -ALPHA_HEIGHT * 0.38);
  const chestAt = new THREE.Vector3(0, ALPHA_HEIGHT * 0.5, ALPHA_HEIGHT * 0.32);
  const tmp = new THREE.Vector3();

  const wolf: AlphaWolf = {
    root,
    mats,
    fx,
    rig,
    eyes,
    mode: 'idle',
    updateAnim(dt, p) {
      st.t += dt;
      wolf.mode = p.mode;
      const t = st.t;
      const k = (rate: number) => 1 - Math.exp(-rate * dt);
      let bodyY = 0;
      let bodyZ = 0;
      let pitch = 0;
      let roll = 0;
      let yawB = 0;
      let sp1 = 0;
      let sp0 = 0;
      let hp = 0;
      let hy = 0;
      let hr = 0;
      let tailY = 0;
      let tailX = 0;
      const legS = [0, 0];
      const legF = [0, 0];
      let glow = 1;
      let fall = 0;

      if (p.mode === 'death') {
        st.deadT = st.deadT < 0 ? 0 : st.deadT + dt;
        const d = st.deadT;
        // Legs give, it sags, then rolls onto its side; the head drops, the glow dies.
        const buckle = ss(0, 0.5, d);
        fall = ss(0.25, 1.25, d);
        bodyY -= 0.18 * buckle;
        pitch += 0.06 * buckle;
        legS[0] = legS[1] = -0.25 * buckle;
        legF[0] = legF[1] = 0.5 * buckle;
        hp += 0.25 * buckle + 0.2 * fall;
        tailX += 0.25 * fall;
        glow = 1 - ss(0.3, 2.0, d);
      } else {
        st.deadT = -1;
        const moving = p.mode === 'walk' || p.mode === 'run' || p.speed > 0.3;
        st.moveW += ((moving ? 1 : 0) - st.moveW) * k(5);
        st.runW += ((p.mode === 'run' || p.speed > 3 ? 1 : 0) - st.runW) * k(4);
        const mw = st.moveW;
        const rw = st.runW;
        const strideLen = THREE.MathUtils.lerp(1.6, 3.2, rw);
        st.gait += (dt * Math.max(0.35, p.speed)) / strideLen;
        const g = st.gait * Math.PI * 2;

        // Idle: slow heavy breaths lifting the chest, head low and watchful, tail swaying.
        const iw = 1 - mw;
        const br = Math.sin(t * 1.5);
        sp1 += -0.025 * br * iw;
        bodyY += 0.012 * br * iw;
        hp += (0.12 + 0.03 * Math.sin(t * 0.6)) * iw;
        roll += 0.012 * Math.sin(t * 0.7) * iw;
        tailY += 0.18 * Math.sin(t * 0.9) * iw;

        // Walk: the front legs step alternately, a bob and a sway, the head nodding.
        const ww = mw * (1 - rw);
        if (ww > 0.001) {
          for (let i = 0; i < 2; i++) {
            const th = g + i * Math.PI;
            legS[i] += -0.3 * Math.sin(th) * ww;
            legF[i] += 0.45 * Math.max(0, Math.cos(th)) * ww;
          }
          bodyY += 0.03 * Math.cos(g * 2) * ww;
          roll += 0.03 * Math.sin(g) * ww;
          hp += (0.08 + 0.05 * Math.sin(g * 2)) * ww;
          yawB += 0.03 * Math.sin(g) * ww;
          tailY += 0.15 * Math.sin(g) * ww;
        }
        // Gallop: fronts reach together, the body rocks about the hips in each bound,
        // the head drives low and forward, the tail streams.
        if (rw > 0.001) {
          const w = mw * rw;
          for (let i = 0; i < 2; i++) {
            const th = g + i * 0.5;
            legS[i] += -0.5 * Math.sin(th) * w;
            legF[i] += 0.7 * Math.max(0, Math.cos(th)) * w;
          }
          bodyY += (0.09 * Math.max(0, Math.sin(g + 0.9)) - 0.03) * w;
          pitch += 0.07 * Math.sin(g) * w;
          sp1 += 0.06 * Math.sin(g + 0.6) * w;
          sp0 += -0.04 * Math.sin(g) * w;
          hp += (0.15 - 0.06 * Math.sin(g)) * w;
          tailX += -0.35 * w;
          tailY += 0.08 * Math.sin(g * 2) * w;
        }

        // Attack: crouch and draw back, lunge forward with the head shooting out, bite, recover.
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
          const lunge = ss(b * 0.75, b, a) * (1 - ss(b + 0.1, 1, a));
          const snap = ss(b * 0.9, b, a) * (1 - ss(b, b + 0.08, a));
          bodyY -= 0.16 * crouch * w;
          bodyZ += (-0.3 * crouch + 0.55 * lunge) * w;
          pitch += (0.05 * crouch + 0.06 * lunge) * w;
          hp += (0.2 * crouch - 0.25 * lunge + 0.12 * snap) * w;
          sp1 += 0.06 * crouch * w;
          legS[0] += (0.15 * crouch - 0.3 * lunge) * w;
          legS[1] += (0.15 * crouch - 0.3 * lunge) * w;
          legF[0] += 0.3 * crouch * w;
          legF[1] += 0.3 * crouch * w;
        }

        // Pounce: crouch low and coiled with the head down on the player, an arcing leap
        // stretched out (nose up at take-off, down for the landing), then winded panting.
        if (p.mode === 'pounce') {
          const q = THREE.MathUtils.clamp(p.phaseT ?? 0, 0, 1);
          if (p.phase === 'crouch') {
            const e = ss(0, 0.6, q);
            bodyY -= 0.24 * e;
            bodyZ -= 0.12 * e;
            pitch += 0.05 * e;
            hp += 0.22 * e;
            sp1 += 0.05 * e + 0.015 * Math.sin(t * 30) * e;
            legS[0] += 0.22 * e;
            legS[1] += 0.22 * e;
            legF[0] += 0.45 * e;
            legF[1] += 0.45 * e;
            tailX += 0.25 * e;
          } else if (p.phase === 'air') {
            bodyY += 0.75 * 4 * q * (1 - q);
            pitch += THREE.MathUtils.lerp(-0.14, 0.12, q);
            hp += THREE.MathUtils.lerp(-0.25, 0.1, q);
            legS[0] += -0.55 + 0.35 * q;
            legS[1] += -0.5 + 0.35 * q;
            legF[0] += 0.15;
            legF[1] += 0.15;
            tailX -= 0.4;
          } else {
            const e = 1 - ss(0.6, 1, q);
            bodyY -= (0.14 + 0.03 * Math.sin(t * 9)) * e;
            pitch += 0.04 * e;
            hp += 0.32 * e;
            sp1 += 0.04 * Math.sin(t * 9) * e;
            legF[0] += 0.25 * e;
            legF[1] += 0.25 * e;
            tailX += 0.2 * e;
          }
        }
        // Stagger: dazed on the stakes, head hanging, panting and swaying.
        if (p.mode === 'stagger') {
          const e = ss(0, 0.15, p.phaseT ?? 0) * (1 - ss(0.85, 1, p.phaseT ?? 0));
          bodyY -= 0.14 * e;
          roll += 0.06 * Math.sin(t * 5) * e;
          yawB += 0.05 * Math.sin(t * 3.1) * e;
          hp += 0.45 * e;
          hr += 0.12 * Math.sin(t * 4) * e;
          sp1 += 0.04 * Math.sin(t * 10) * e;
          legF[0] += 0.35 * e;
          legF[1] += 0.2 * e;
          tailX += 0.35 * e;
        }

        // Roar: chest raised, head thrown up, a shudder through the body.
        st.roarT = p.mode === 'roar' ? (st.roarT < 0 ? 0 : st.roarT + dt) : -1;
        if (st.roarT >= 0) {
          const e = ss(0, 0.25, st.roarT) * (1 - ss(1.15, 1.4, st.roarT));
          pitch -= 0.05 * e;
          sp1 -= 0.07 * e;
          hp -= 0.6 * e;
          bodyY += 0.03 * e;
          roll += 0.012 * Math.sin(t * 40) * e;
          hr += 0.04 * Math.sin(t * 33) * e;
          // The chest rises but the front paws stay planted (the legs turn back under it).
          legS[0] += 0.12 * e;
          legS[1] += 0.12 * e;
          tailX -= 0.2 * e;
        }
      }

      // Look toward the player, shared between the chest and the head.
      st.look += (THREE.MathUtils.clamp(p.mode === 'death' ? 0 : (p.look ?? 0), -0.8, 0.8) - st.look) * k(4);
      hy += st.look;

      // Apply: the body pitches about the hind hips so the hind paws stay put.
      const cp = Math.cos(pitch);
      const sn = Math.sin(pitch);
      body.rotation.set(pitch, yawB, roll);
      body.position.set(0, hip.y - (hip.y * cp - hip.z * sn) + bodyY * K, hip.z - (hip.y * sn + hip.z * cp) + bodyZ * K);
      spine0?.set(sp0);
      spine1?.set(sp1, hy * 0.35);
      head1?.set(hp * 0.6, hy * 0.4, hr);
      head2?.set(hp * 0.4, hy * 0.25);
      tail0?.set(tailX, tailY);
      tail1?.set(tailX * 0.6, tailY * 1.2);
      for (let i = 0; i < 2; i++) {
        shoulder[i]?.set(legS[i]);
        fore[i]?.set(-legF[i] * 0.6);
        paw[i]?.set(legF[i]);
      }
      // Death: roll onto the side, lifted so the flank rests on the ground.
      root.rotation.z = st.side * 1.4 * fall;
      root.position.y = 0.42 * K * fall;
      st.rage += ((p.enraged ? 1 : 0) - st.rage) * k(2);
      eyeMat.emissiveIntensity = THREE.MathUtils.lerp(EYE_GLOW, EYE_RAGE, st.rage) * glow;

      root.localToWorld(tmp.copy(chestAt));
      for (const f of fx) {
        f.origin.copy(tmp);
        f.points.visible = glow > 0.5 && f.points.visible && (f !== rage || st.rage > 0.3);
        f.update(dt);
      }
    },
  };
  return wolf;
}
