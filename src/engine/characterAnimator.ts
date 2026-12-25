import * as THREE from 'three';
import type { ExpressionId, ExpressionOption, PoseId, PoseOption } from '../types';
import type { LoadedCharacter } from './pmxBuilder';
import { solveMmdConstraints } from './mmdSolver';

export const POSE_OPTIONS: PoseOption[] = [
  { id: 'idle', label: '自然待机' },
  { id: 'wave', label: '打招呼' },
  { id: 'grace', label: '优雅站姿' },
  { id: 'hover', label: '凌空悬浮' },
  { id: 'salute', label: '俏皮摆拍' },
];

export const EXPRESSION_OPTIONS: ExpressionOption[] = [
  { id: 'auto', label: '灵动' },
  { id: 'smile', label: '微笑' },
  { id: 'wink', label: '眨眼' },
  { id: 'surprised', label: '惊讶' },
  { id: 'shy', label: '淡定' },
  { id: 'angry', label: '傲娇' },
];

export type ReactionKind = 'poke' | 'headpat' | 'surprised' | 'greeting' | 'photo';
export type IdleMicroAction = 'none' | 'stretch' | 'fixHair' | 'lookAround';

interface BoneTargets {
  [boneName: string]: [number, number, number];
}

export class CharacterAnimator {
  private character: LoadedCharacter | null = null;
  private pose: PoseId = 'idle';
  private expression: ExpressionId = 'auto';
  private lookAtEnabled = true;

  private elapsed = 0;
  private blinkTimer = 2.4;
  private blinkAmount = 0;

  // Temporary joyful tap / headpat / surprised / greeting / photo-ready reactions
  private reactTimer = 0;
  private reactDuration = 1.5;
  private reactKind: ReactionKind = 'poke';

  // Eyes lead first (fast saccade), head & neck follow naturally!
  private lookTarget = new THREE.Vector2(0, 0);
  private currentEyeLook = new THREE.Vector2(0, 0);
  private currentHeadLook = new THREE.Vector2(0, 0);

  // Over-the-shoulder glance back when user orbits behind character (-1 left .. +1 right)
  private glanceBackTarget = 0;
  private currentGlanceBack = 0;

  // Autonomous idle micro-action overlay (stretch / fixHair / lookAround)
  private idleAction: IdleMicroAction = 'none';
  private idleActionTime = 0;
  private idleActionDuration = 0;

  // Procedural walking cycle overlay (0 = standing, 1 = full stride)
  private walkBlend = 0;
  private walkPhase = 0;

  // Rest bone positions for subtle breathing/hover offset
  private centerRestY = 0;

  private readonly managedBones = [
    'センター',
    '上半身',
    '上半身2',
    '首',
    '頭',
    '左肩',
    '右肩',
    '左腕',
    '右腕',
    '左ひじ',
    '右ひじ',
    '左手首',
    '右手首',
    '左足',
    '右足',
    '左ひざ',
    '右ひざ',
    '左足首',
    '右足首',
    '左目',
    '右目',
  ];

  private readonly managedBoneSet = new Set(this.managedBones);

  // Pre-allocated zero-GC scratch tables (eliminates ~2,500 array/Map allocations/sec!)
  private readonly targets: BoneTargets = {};
  private managedBoneRefs: Array<THREE.Bone | null> = [];
  private centerBoneRef: THREE.Bone | null = null;
  private resettableGrantIndices: number[] = [];
  private morphDesired = new Float32Array(0);
  private mBlink = -1;
  private mNikori = -1;
  private mSmile = -1;
  private mWink = -1;
  private mWinkHalf = -1;
  private mSurprised = -1;
  private mShy = -1;
  private mAngry = -1;
  private mMouthA = -1;
  private mMouthO = -1;

  constructor() {
    for (const name of this.managedBones) {
      this.targets[name] = [0, 0, 0];
    }
  }

  setCharacter(character: LoadedCharacter | null): void {
    this.character = character;
    this.elapsed = 0;
    this.reactTimer = 0;
    this.idleAction = 'none';
    this.idleActionTime = 0;
    this.walkBlend = 0;
    this.blinkTimer = 1.6;
    this.managedBoneRefs = [];
    this.centerBoneRef = null;
    this.resettableGrantIndices = [];
    this.mBlink = this.mNikori = this.mSmile = this.mWink = this.mWinkHalf = -1;
    this.mSurprised = this.mShy = this.mAngry = this.mMouthA = this.mMouthO = -1;

    if (character) {
      this.managedBoneRefs = this.managedBones.map((n) => character.bonesByName.get(n) ?? null);
      this.centerBoneRef = character.bonesByName.get('センター') ?? null;
      this.centerRestY = this.centerBoneRef ? this.centerBoneRef.position.y : 0;

      for (let k = 0; k < character.grantDeformIndices.length; k++) {
        const idx = character.grantDeformIndices[k];
        if (!this.managedBoneSet.has(character.pmxBones[idx].name)) {
          this.resettableGrantIndices.push(idx);
        }
      }

      const map = character.morphIndexByName;
      const inflLen = character.mesh?.morphTargetInfluences?.length ?? 0;
      this.morphDesired = new Float32Array(inflLen);
      this.mBlink = map.get('まばたき') ?? -1;
      this.mNikori = map.get('にこり') ?? -1;
      this.mSmile = map.get('笑い') ?? -1;
      this.mWink = map.get('ウィンク') ?? -1;
      this.mWinkHalf = map.get('ｳｨﾝｸ') ?? -1;
      this.mSurprised = map.get('びっくり') ?? -1;
      this.mShy = map.get('じと目') ?? -1;
      this.mAngry = map.get('怒り') ?? -1;
      this.mMouthA = map.get('あ') ?? -1;
      this.mMouthO = map.get('お') ?? -1;
    }
  }

  resetAllBones(): void {
    if (!this.character) return;
    const { bones, boneRestPositions } = this.character;
    for (let i = 0; i < bones.length; i++) {
      bones[i].position.copy(boneRestPositions[i]);
      bones[i].quaternion.identity();
    }
  }

  setPose(pose: PoseId): void {
    this.pose = pose;
    if (pose !== 'idle') this.idleAction = 'none';
  }

  getPose(): PoseId {
    return this.pose;
  }

  setExpression(expr: ExpressionId): void {
    this.expression = expr;
  }

  getExpression(): ExpressionId {
    return this.expression;
  }

  setLookAtEnabled(enabled: boolean): void {
    this.lookAtEnabled = enabled;
  }

  isLookAtEnabled(): boolean {
    return this.lookAtEnabled;
  }

  setLookTarget(nx: number, ny: number): void {
    this.lookTarget.set(
      THREE.MathUtils.clamp(nx, -1, 1),
      THREE.MathUtils.clamp(ny, -1, 1)
    );
  }

  setGlanceBack(dir: number): void {
    this.glanceBackTarget = THREE.MathUtils.clamp(dir, -1, 1);
  }

  setWalkState(blend: number, phase: number): void {
    this.walkBlend = THREE.MathUtils.clamp(blend, 0, 1);
    this.walkPhase = phase;
  }

  triggerIdleAction(action: IdleMicroAction, durationSec = 3.2): void {
    if (this.pose !== 'idle' || this.walkBlend > 0.1) return;
    this.idleAction = action;
    this.idleActionTime = 0;
    this.idleActionDuration = durationSec;
  }

  isIdleActionRunning(): boolean {
    return this.idleAction !== 'none';
  }

  triggerTapReaction(kind: ReactionKind = 'poke'): void {
    this.reactKind = kind;
    this.idleAction = 'none';
    this.reactDuration =
      kind === 'headpat'
        ? 1.9
        : kind === 'greeting'
          ? 2.1
          : kind === 'photo'
            ? 2.8
            : kind === 'surprised'
              ? 1.35
              : 1.45;
    this.reactTimer = this.reactDuration;
  }

  update(dt: number, physicsEnabled = true): void {
    if (!this.character) return;
    const clampedDt = Math.min(dt, 0.05);
    this.elapsed += clampedDt;
    if (this.reactTimer > 0) {
      this.reactTimer = Math.max(0, this.reactTimer - clampedDt);
    }

    if (this.idleAction !== 'none') {
      this.idleActionTime += clampedDt;
      if (this.idleActionTime >= this.idleActionDuration) {
        this.idleAction = 'none';
      }
    }

    // Natural two-stage gaze tracking: eyes dart first, head & neck follow smoothly!
    const targetX = this.lookAtEnabled ? this.lookTarget.x : 0;
    const targetY = this.lookAtEnabled ? this.lookTarget.y : 0;
    const eyeLerp = 1 - Math.exp(-clampedDt * 14.5);
    const headLerp = 1 - Math.exp(-clampedDt * 5.2);
    this.currentEyeLook.x += (targetX - this.currentEyeLook.x) * eyeLerp;
    this.currentEyeLook.y += (targetY - this.currentEyeLook.y) * eyeLerp;
    this.currentHeadLook.x += (targetX - this.currentHeadLook.x) * headLerp;
    this.currentHeadLook.y += (targetY - this.currentHeadLook.y) * headLerp;

    const glanceLerp = 1 - Math.exp(-clampedDt * 4.5);
    this.currentGlanceBack += ((this.lookAtEnabled ? this.glanceBackTarget : 0) - this.currentGlanceBack) * glanceLerp;

    // Delegate VRM / GLB models to their dedicated humanoid / mixer updater
    if (this.character.kind !== 'pmx' && this.character.updateCustom) {
      this.character.updateCustom(clampedDt, {
        pose: this.pose,
        expression: this.expression,
        lookX: this.currentHeadLook.x + this.currentGlanceBack * 0.9,
        lookY: this.currentHeadLook.y,
        lookAtEnabled: this.lookAtEnabled,
        physicsEnabled,
        reactTimer: this.reactTimer,
        reactKind: this.reactKind,
        walkBlend: this.walkBlend,
        walkPhase: this.walkPhase,
      });
      return;
    }

    const t = this.elapsed;
    const breath = Math.sin(t * 2.1);
    const sway = Math.sin(t * 1.05);

    const targets = this.targets;
    for (let i = 0; i < this.managedBones.length; i++) {
      const tArr = targets[this.managedBones[i]];
      tArr[0] = 0;
      tArr[1] = 0;
      tArr[2] = 0;
    }

    let centerDeltaY = 0;

    if (this.pose === 'idle') {
      targets['上半身'] = [0.02 + breath * 0.015, sway * 0.035, sway * 0.015];
      targets['上半身2'] = [breath * 0.018, 0, -sway * 0.01];
      targets['左肩'] = [0, 0, -0.06];
      targets['右肩'] = [0, 0, 0.06];
      targets['左腕'] = [0.06, -0.06, -0.66 + breath * 0.02];
      targets['右腕'] = [0.06, 0.06, 0.66 - breath * 0.02];
      targets['左ひじ'] = [0, -0.18, -0.08];
      targets['右ひじ'] = [0, 0.18, 0.08];
      targets['左足'] = [0, -0.05, 0.03];
      targets['右足'] = [0, 0.05, -0.03];
      targets['頭'] = [0.02 - breath * 0.015, sway * 0.05, Math.sin(t * 0.7) * 0.04];
    } else if (this.pose === 'wave') {
      const waveSwing = Math.sin(t * 7.2) * 0.24;
      targets['上半身'] = [-0.03 + breath * 0.015, -0.08, -0.04];
      targets['上半身2'] = [breath * 0.015, -0.06, -0.03];
      targets['左肩'] = [0, 0, -0.05];
      targets['左腕'] = [0.08, -0.1, -0.5];
      targets['左ひじ'] = [0, -0.28, -0.05];
      targets['右肩'] = [0, 0, -0.08];
      targets['右腕'] = [-0.22, 0.24, -0.24 + waveSwing * 0.18];
      targets['右ひじ'] = [0.18, 0.52, -1.28 + waveSwing];
      targets['右手首'] = [0, 0, waveSwing * 0.55];
      targets['頭'] = [-0.04, 0.08, -0.1 + Math.sin(t * 3.6) * 0.03];
    } else if (this.pose === 'grace') {
      targets['上半身'] = [0.03 + breath * 0.012, 0.1, 0.04];
      targets['上半身2'] = [0.02, 0.06, -0.03];
      targets['左肩'] = [0, 0, -0.08];
      targets['右肩'] = [0, 0, 0.08];
      targets['左腕'] = [0.24, 0.34, -0.58];
      targets['右腕'] = [0.24, -0.34, 0.58];
      targets['左ひじ'] = [-0.2, 0.75, -0.12];
      targets['右ひじ'] = [-0.2, -0.75, 0.12];
      targets['左足'] = [-0.04, -0.1, 0.04];
      targets['右足'] = [0.05, 0.08, -0.02];
      targets['頭'] = [0.04, -0.1, 0.07 + sway * 0.025];
    } else if (this.pose === 'hover') {
      const bob = Math.sin(t * 2.4);
      centerDeltaY = 1.65 + bob * 0.42;
      targets['上半身'] = [-0.08 + bob * 0.03, sway * 0.06, sway * 0.03];
      targets['上半身2'] = [-0.05, 0, 0];
      targets['左腕'] = [0.12, -0.22, -0.24 + bob * 0.06];
      targets['右腕'] = [0.12, 0.22, 0.24 - bob * 0.06];
      targets['左ひじ'] = [0, -0.42, -0.18];
      targets['右ひじ'] = [0, 0.42, 0.18];
      targets['左足'] = [-0.22 + bob * 0.04, -0.08, 0.08];
      targets['左ひざ'] = [0.46, 0, 0];
      targets['左足首'] = [0.28, 0, 0];
      targets['右足'] = [-0.42 - bob * 0.04, 0.08, -0.08];
      targets['右ひざ'] = [0.76, 0, 0];
      targets['右足首'] = [0.34, 0, 0];
      targets['頭'] = [0.06, sway * 0.06, 0.05];
    } else if (this.pose === 'salute') {
      targets['上半身'] = [-0.04 + breath * 0.015, 0.12, -0.05];
      targets['上半身2'] = [0, 0.06, -0.03];
      targets['左腕'] = [0.05, -0.12, -0.26];
      targets['左ひじ'] = [0, 0.72, -0.95];
      targets['右肩'] = [0, 0, -0.08];
      targets['右腕'] = [-0.35, 0.26, -0.58];
      targets['右ひじ'] = [0.25, 0.85, -1.25];
      targets['頭'] = [-0.05, -0.12, -0.14 + Math.sin(t * 2.2) * 0.03];
    }

    // Autonomous idle micro-behaviors (stretch / fixHair / lookAround)
    if (this.idleAction !== 'none' && this.pose === 'idle' && this.walkBlend < 0.08) {
      const p = THREE.MathUtils.clamp(this.idleActionTime / Math.max(0.1, this.idleActionDuration), 0, 1);
      const env = Math.sin(p * Math.PI); // smooth 0 -> 1 -> 0 envelope
      if (this.idleAction === 'stretch') {
        targets['上半身'][0] -= env * 0.14;
        targets['上半身2'][0] -= env * 0.1;
        targets['左腕'][2] += env * 1.45;
        targets['右腕'][2] -= env * 1.45;
        targets['左腕'][0] -= env * 0.22;
        targets['右腕'][0] -= env * 0.22;
        targets['左ひじ'][2] += env * 0.35;
        targets['右ひじ'][2] -= env * 0.35;
        targets['頭'][0] -= env * 0.16;
        centerDeltaY += env * 0.24;
      } else if (this.idleAction === 'fixHair') {
        const stroke = Math.sin(p * Math.PI * 3) * 0.12;
        targets['右肩'][2] -= env * 0.08;
        targets['右腕'][0] = THREE.MathUtils.lerp(targets['右腕'][0], -0.32, env);
        targets['右腕'][1] = THREE.MathUtils.lerp(targets['右腕'][1], 0.26, env);
        targets['右腕'][2] = THREE.MathUtils.lerp(targets['右腕'][2], -0.38, env);
        targets['右ひじ'][0] = THREE.MathUtils.lerp(targets['右ひじ'][0], 0.22, env);
        targets['右ひじ'][1] = THREE.MathUtils.lerp(targets['右ひじ'][1], 0.78, env);
        targets['右ひじ'][2] = THREE.MathUtils.lerp(targets['右ひじ'][2], -1.32 + stroke, env);
        targets['頭'][2] += env * 0.14;
        targets['頭'][1] -= env * 0.12;
      } else if (this.idleAction === 'lookAround') {
        const scan = Math.sin(p * Math.PI * 2);
        targets['首'][1] += scan * 0.18 * env;
        targets['頭'][1] += scan * 0.32 * env;
        targets['頭'][2] += scan * 0.06 * env;
        targets['左目'][1] += scan * 0.16 * env;
        targets['右目'][1] += scan * 0.16 * env;
      }
    }

    // Procedural walking cycle overlay (smooth desktop strolling!)
    if (this.walkBlend > 0.005) {
      const wb = this.walkBlend;
      const wp = this.walkPhase;
      const s = Math.sin(wp);
      const c = Math.cos(wp);

      const lHipX = s * 0.44;
      const rHipX = -s * 0.44;
      const lKneeX = Math.max(0, -c) * 0.62 + 0.08;
      const rKneeX = Math.max(0, c) * 0.62 + 0.08;
      const lAnkleX = -lKneeX * 0.32;
      const rAnkleX = -rKneeX * 0.32;

      targets['左足'][0] = THREE.MathUtils.lerp(targets['左足'][0], lHipX, wb);
      targets['右足'][0] = THREE.MathUtils.lerp(targets['右足'][0], rHipX, wb);
      targets['左ひざ'][0] = THREE.MathUtils.lerp(targets['左ひざ'][0], lKneeX, wb);
      targets['右ひざ'][0] = THREE.MathUtils.lerp(targets['右ひざ'][0], rKneeX, wb);
      targets['左足首'][0] = THREE.MathUtils.lerp(targets['左足首'][0], lAnkleX, wb);
      targets['右足首'][0] = THREE.MathUtils.lerp(targets['右足首'][0], rAnkleX, wb);

      // Opposite arm swing + lively torso bob
      targets['左腕'][0] = THREE.MathUtils.lerp(targets['左腕'][0], -s * 0.34, wb);
      targets['右腕'][0] = THREE.MathUtils.lerp(targets['右腕'][0], s * 0.34, wb);
      targets['左腕'][2] = THREE.MathUtils.lerp(targets['左腕'][2], -0.62, wb);
      targets['右腕'][2] = THREE.MathUtils.lerp(targets['右腕'][2], 0.62, wb);
      targets['左ひじ'][0] = THREE.MathUtils.lerp(targets['左ひじ'][0], -0.18 - Math.max(0, -s) * 0.18, wb);
      targets['右ひじ'][0] = THREE.MathUtils.lerp(targets['右ひじ'][0], -0.18 - Math.max(0, s) * 0.18, wb);

      targets['上半身'][1] += -s * 0.08 * wb;
      targets['上半身'][2] += c * 0.03 * wb;
      centerDeltaY += (Math.abs(c) * 0.36 - 0.12) * wb;
    }

    // Interactive Reactions (headpat / poke / surprised / greeting / photo-ready)
    if (this.reactTimer > 0) {
      const p = 1 - this.reactTimer / Math.max(0.1, this.reactDuration);
      if (this.reactKind === 'headpat') {
        const nuzzle = Math.sin(p * Math.PI * 3) * 0.14;
        const gentleBob = Math.sin(p * Math.PI) * 0.25;
        centerDeltaY -= gentleBob * 0.5;
        targets['頭'][0] -= Math.sin(p * Math.PI) * 0.1;
        targets['頭'][2] += nuzzle;
        targets['首'][2] += nuzzle * 0.35;
      } else if (this.reactKind === 'surprised') {
        const env = Math.sin(p * Math.PI);
        targets['上半身'][0] -= env * 0.12;
        targets['頭'][0] -= env * 0.08;
        targets['左腕'][0] -= env * 0.28;
        targets['右腕'][0] -= env * 0.28;
        targets['左腕'][2] += env * 0.22;
        targets['右腕'][2] -= env * 0.22;
        centerDeltaY += env * 0.25;
      } else if (this.reactKind === 'greeting') {
        const env = Math.sin(p * Math.PI);
        const wave = Math.sin(p * Math.PI * 5) * 0.24;
        targets['右肩'][2] -= env * 0.08;
        targets['右腕'] = [
          THREE.MathUtils.lerp(targets['右腕'][0], -0.24, env),
          THREE.MathUtils.lerp(targets['右腕'][1], 0.25, env),
          THREE.MathUtils.lerp(targets['右腕'][2], -0.26, env),
        ];
        targets['右ひじ'] = [
          THREE.MathUtils.lerp(targets['右ひじ'][0], 0.18, env),
          THREE.MathUtils.lerp(targets['右ひじ'][1], 0.54, env),
          THREE.MathUtils.lerp(targets['右ひじ'][2], -1.26 + wave, env),
        ];
        targets['頭'][0] -= env * 0.06;
        targets['頭'][2] -= env * 0.1;
      } else if (this.reactKind === 'photo') {
        const env = Math.min(1, p * 4) * Math.min(1, (1 - p) * 4);
        targets['上半身'][1] += env * 0.12;
        targets['右肩'][2] -= env * 0.08;
        targets['右腕'] = [
          THREE.MathUtils.lerp(targets['右腕'][0], -0.35, env),
          THREE.MathUtils.lerp(targets['右腕'][1], 0.28, env),
          THREE.MathUtils.lerp(targets['右腕'][2], -0.52, env),
        ];
        targets['右ひじ'] = [
          THREE.MathUtils.lerp(targets['右ひじ'][0], 0.24, env),
          THREE.MathUtils.lerp(targets['右ひじ'][1], 0.85, env),
          THREE.MathUtils.lerp(targets['右ひじ'][2], -1.26, env),
        ];
        targets['頭'][2] -= env * 0.14;
      } else {
        const bounce = Math.sin(p * Math.PI) * 0.55;
        centerDeltaY += bounce;
        targets['頭'][2] -= Math.sin(p * Math.PI * 2) * 0.12;
        if (this.pose === 'idle' || this.pose === 'grace') {
          const w = Math.sin(p * Math.PI * 6) * 0.2;
          targets['右腕'] = [-0.22, 0.22, -0.24];
          targets['右ひじ'] = [0.16, 0.5, -1.25 + w];
        }
      }
    }

    // Two-stage gaze + over-the-shoulder glance back (body stays anchored in AR space!)
    const headYaw = this.currentHeadLook.x * 0.42;
    const headPitch = this.currentHeadLook.y * 0.24;
    const eyeYaw = this.currentEyeLook.x * 0.24;
    const eyePitch = this.currentEyeLook.y * 0.16;

    // Over-the-shoulder look-back when camera walks behind her
    const gb = this.currentGlanceBack;
    if (Math.abs(gb) > 0.005) {
      targets['上半身2'][1] += gb * 0.36;
      targets['首'][1] += gb * 0.34;
      targets['頭'][1] += gb * 0.52;
      targets['頭'][2] -= gb * 0.08;
      targets['左目'][1] += gb * 0.22;
      targets['右目'][1] += gb * 0.22;
    }

    targets['首'][1] += headYaw * 0.36;
    targets['首'][0] += headPitch * 0.36;
    targets['頭'][1] += headYaw * 0.64;
    targets['頭'][0] += headPitch * 0.64;
    targets['左目'][1] += eyeYaw;
    targets['右目'][1] += eyeYaw;
    targets['左目'][0] += eyePitch;
    targets['右目'][0] += eyePitch;

    // Smooth exponential damping onto actual Three.js bones (cached refs, zero Map lookups!)
    const damp = 1 - Math.exp(-clampedDt * 8.5);
    for (let i = 0; i < this.managedBones.length; i++) {
      const bone = this.managedBoneRefs[i];
      if (!bone) continue;
      const tArr = targets[this.managedBones[i]];
      bone.rotation.x += (tArr[0] - bone.rotation.x) * damp;
      bone.rotation.y += (tArr[1] - bone.rotation.y) * damp;
      bone.rotation.z += (tArr[2] - bone.rotation.z) * damp;
    }

    if (this.centerBoneRef) {
      const targetCenterY = this.centerRestY + centerDeltaY;
      this.centerBoneRef.position.y += (targetCenterY - this.centerBoneRef.position.y) * damp;
    }

    // Reset ONLY non-managed grant-child bones (~20 bones instead of all 500!)
    const { bones: allBones, boneRestPositions } = this.character;
    for (let k = 0; k < this.resettableGrantIndices.length; k++) {
      const idx = this.resettableGrantIndices[k];
      allBones[idx].position.copy(boneRestPositions[idx]);
      allBones[idx].quaternion.identity();
    }
    solveMmdConstraints(this.character, false);

    this.updateMorphs(clampedDt);
  }

  private updateMorphs(dt: number): void {
    const ch = this.character;
    if (!ch || !ch.mesh || !ch.mesh.morphTargetInfluences) return;
    const influences = ch.mesh.morphTargetInfluences;
    const desired = this.morphDesired;
    if (desired.length !== influences.length) return;

    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkTimer = 2.6 + Math.random() * 3.0;
    }
    const blinkPhase = this.blinkTimer < 0.16 ? Math.sin((this.blinkTimer / 0.16) * Math.PI) : 0;
    this.blinkAmount = blinkPhase;

    desired.fill(0);

    const activeExpr: ExpressionId =
      this.reactTimer > 0
        ? this.reactKind === 'surprised'
          ? 'surprised'
          : this.reactKind === 'photo'
            ? 'wink'
            : this.reactKind === 'headpat' || this.reactKind === 'greeting'
              ? 'smile'
              : this.pose === 'salute'
                ? 'wink'
                : 'smile'
        : this.expression;

    if (activeExpr === 'auto') {
      if (this.mBlink >= 0) desired[this.mBlink] = this.blinkAmount;
      if (this.mNikori >= 0) desired[this.mNikori] = Math.abs(this.currentGlanceBack) > 0.25 ? 0.5 : 0.25;
    } else if (activeExpr === 'smile') {
      if (this.mSmile >= 0) desired[this.mSmile] = 0.85;
      if (this.mNikori >= 0) desired[this.mNikori] = 0.55;
      if (this.mMouthA >= 0) desired[this.mMouthA] = this.reactTimer > 0 ? 0.35 : 0.15;
    } else if (activeExpr === 'wink') {
      if (this.mWink >= 0) desired[this.mWink] = 1.0;
      if (this.mWinkHalf >= 0) desired[this.mWinkHalf] = 1.0;
      if (this.mNikori >= 0) desired[this.mNikori] = 0.45;
      if (this.mMouthA >= 0) desired[this.mMouthA] = 0.12;
    } else if (activeExpr === 'surprised') {
      if (this.mSurprised >= 0) desired[this.mSurprised] = 0.9;
      if (this.mMouthO >= 0) desired[this.mMouthO] = 0.55;
    } else if (activeExpr === 'shy') {
      if (this.mShy >= 0) desired[this.mShy] = 0.65;
      if (this.mBlink >= 0) desired[this.mBlink] = this.blinkAmount * 0.4;
    } else if (activeExpr === 'angry') {
      if (this.mAngry >= 0) desired[this.mAngry] = 0.85;
      if (this.mBlink >= 0) desired[this.mBlink] = this.blinkAmount;
    }

    const morphDamp = 1 - Math.exp(-dt * 14);
    for (let i = 0; i < influences.length; i++) {
      const diff = desired[i] - influences[i];
      if (Math.abs(diff) > 1e-4) {
        influences[i] += diff * morphDamp;
      } else {
        influences[i] = desired[i];
      }
    }
  }
}
