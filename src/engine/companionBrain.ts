import * as THREE from 'three';
import type { CatalogEntry } from '../types';
import type { CharacterAnimator, IdleMicroAction } from './characterAnimator';
import type { LoadedCharacter } from './pmxBuilder';

export interface CompanionCallbacks {
  onSurprise: (line: string) => void;
  onBehaviorNote?: (line: string) => void;
}

const _camWorld = new THREE.Vector3();
const _camLocal = new THREE.Vector3();
const _headWorld = new THREE.Vector3();
const _invCharMat = new THREE.Matrix4();
const _scaleVec = new THREE.Vector3();

/**
 * Gives characters genuine autonomous life in AR space:
 * - Eyes track first, head follows smoothly while BODY stays firmly anchored in reality
 * - Close-up: tilts head up to gaze into the camera lens
 * - Behind her: periodically glances back over her shoulder at you
 * - Rapid approach: cute surprised micro-reaction
 * - Idle stillness: autonomous stretching, fixing hair, looking around
 * - Tap desktop / Companion Mode: smoothly walks to target coordinates with footsteps & turns back to smile!
 */
export class CompanionBrain {
  private companionMode = false;
  private idleTimer = 0;
  private nextIdleTrigger = 9.5;
  private nextStrollTimer = 14;
  private lastCamDist = -1;
  private surpriseCooldown = 0;

  // Over-the-shoulder glance-back scheduler when user orbits behind character
  private behindTime = 0;
  private glanceTimer = 0;
  private nextGlanceWait = 3.2;

  // Desktop walking navigation (in stageAnchor local XZ plane!)
  private walkTarget: THREE.Vector2 | null = null;
  private walkBlend = 0;
  private walkPhase = 0;
  private localPos = new THREE.Vector2(0, 0);
  private localYaw = 0;
  private homeX = 0;

  private callbacks: CompanionCallbacks;

  constructor(callbacks: CompanionCallbacks) {
    this.callbacks = callbacks;
  }

  setCompanionMode(enabled: boolean): void {
    this.companionMode = enabled;
    this.nextStrollTimer = 3.5;
    if (!enabled) {
      this.walkTarget = null;
    }
  }

  isCompanionMode(): boolean {
    return this.companionMode;
  }

  setHomeX(x: number): void {
    this.homeX = x;
  }

  resetPosition(homeX = 0): void {
    this.homeX = homeX;
    this.localPos.set(homeX, 0);
    this.localYaw = 0;
    this.walkTarget = null;
    this.walkBlend = 0;
    this.idleTimer = 0;
  }

  notifyUserInteraction(): void {
    this.idleTimer = 0;
  }

  isWalking(): boolean {
    return this.walkTarget !== null || this.walkBlend > 0.06;
  }

  /**
   * Commands the character to stroll smoothly to a target (x, z) point in stageAnchor local space.
   */
  walkTo(localX: number, localZ: number): void {
    const cx = THREE.MathUtils.clamp(localX, -0.85, 0.85);
    const cz = THREE.MathUtils.clamp(localZ, -0.65, 0.65);
    if (Math.hypot(cx - this.localPos.x, cz - this.localPos.y) < 0.08) return;
    this.walkTarget = new THREE.Vector2(cx, cz);
    this.idleTimer = 0;
  }

  getPersonalityHeadpatLine(entry: CatalogEntry | null): string {
    const id = (entry?.id ?? '').toLowerCase();
    const name = entry?.name ?? '';
    if (id.includes('furina') || name.includes('芙宁娜')) {
      const pool = ['哼哼，本水神准你摸一下~', '✦ 哎呀，帽子要歪啦！', '♥ 演出前多夸夸我吧♪'];
      return pool[Math.floor(Math.random() * pool.length)];
    }
    if (id.includes('camellya') || name.includes('椿')) {
      const pool = ['哦呀？主动靠近我吗♡', '♪ 有趣的触碰呢~', '✦ 再多陪我玩一会儿吧'];
      return pool[Math.floor(Math.random() * pool.length)];
    }
    if (id.includes('dania') || name.includes('达妮娅')) {
      const pool = ['♥ 嗯…好温暖呀♪', '✦ 这样摸摸很安心呢~', '♪ 一起拍张好看的合影吧'];
      return pool[Math.floor(Math.random() * pool.length)];
    }
    if (id.includes('fioni') || id.includes('claret') || name.includes('菲欧妮') || name.includes('克拉蕾')) {
      const pool = ['♥ 嘿嘿，好痒呀~', '✦ 贴贴成功！', '♪ 今天心情超好~'];
      return pool[Math.floor(Math.random() * pool.length)];
    }
    const fallback = ['♥ 摸摸头~', '♪ 开心~', '✦ 贴贴~'];
    return fallback[Math.floor(Math.random() * fallback.length)];
  }

  update(
    dt: number,
    character: LoadedCharacter | null,
    wrapper: THREE.Group,
    stageAnchor: THREE.Group,
    camera: THREE.Camera,
    animator: CharacterAnimator,
    isDancing: boolean,
    isArTracking: boolean
  ): void {
    const h = Math.min(dt, 0.05);
    if (this.surpriseCooldown > 0) this.surpriseCooldown = Math.max(0, this.surpriseCooldown - h);

    // Pause autonomous walking & idle behaviors while dancing
    if (!character || !stageAnchor.visible || isDancing) {
      this.walkBlend = Math.max(0, this.walkBlend - h * 6);
      animator.setWalkState(this.walkBlend, this.walkPhase);
      animator.setGlanceBack(0);
      return;
    }

    // 1. Desktop Walking Navigation (body turns ONLY when walking, stays anchored otherwise!)
    if (this.walkTarget) {
      const dx = this.walkTarget.x - this.localPos.x;
      const dz = this.walkTarget.y - this.localPos.y;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.045) {
        this.walkTarget = null;
      } else {
        const desiredYaw = Math.atan2(dx, dz);
        let diff = desiredYaw - this.localYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.localYaw += diff * Math.min(1, h * 7.5);

        const speed = 0.56;
        const step = Math.min(dist, speed * h);
        this.localPos.x += (dx / dist) * step;
        this.localPos.y += (dz / dist) * step;
        this.walkBlend = Math.min(1, this.walkBlend + h * 6.5);
        this.walkPhase += h * 7.4;
      }
    } else {
      this.walkBlend = Math.max(0, this.walkBlend - h * 5.5);
      // Gently face forward (or slightly toward home orientation) when finished walking in free mode
      if (!isArTracking && Math.abs(this.localYaw) > 0.004) {
        this.localYaw *= Math.exp(-h * 4.2);
      }
      // When not walking in free mode, gently hold homeX when duo mode toggles
      if (!this.companionMode && Math.abs(this.localPos.x - this.homeX) > 0.005 && Math.abs(this.localPos.y) < 0.01) {
        this.localPos.x += (this.homeX - this.localPos.x) * Math.min(1, h * 6);
      }
    }

    wrapper.position.x = this.localPos.x;
    wrapper.position.z = this.localPos.y;
    wrapper.rotation.y = this.localYaw;
    animator.setWalkState(this.walkBlend, this.walkPhase);

    // 2. Spatial 3D Camera Gaze, Close-up Tilt, Behind Glance-Back & Rapid Approach Surprise!
    if (animator.isLookAtEnabled()) {
      camera.getWorldPosition(_camWorld);
      character.root.updateMatrixWorld(false);
      _invCharMat.copy(character.root.matrixWorld).invert();
      _camLocal.copy(_camWorld).applyMatrix4(_invCharMat);

      character.root.getWorldScale(_scaleVec);
      const worldScale = Math.max(0.05, _scaleVec.y);
      character.getHeadWorldPosition(_headWorld);
      const distMeters = _camWorld.distanceTo(_headWorld);
      const normDist = distMeters / worldScale; // ~2.8 in default free pose, <1.35 when close-up

      // Rapid approach detection (mainly meaningful in 6DoF AR or rapid zoom-in!)
      if (this.lastCamDist > 0 && isArTracking) {
        const approachSpeed = (this.lastCamDist - normDist) / Math.max(0.008, h);
        if (approachSpeed > 1.35 && normDist < 2.2 && this.surpriseCooldown <= 0) {
          this.surpriseCooldown = 7.0;
          animator.triggerTapReaction('surprised');
          this.callbacks.onSurprise('哇！靠太近吓我一跳~');
        }
      }
      this.lastCamDist = normDist;

      // Azimuth & elevation relative to character's front (+Z) and head height (~1.42)
      const headLocalY = 1.42;
      const dy = _camLocal.y - headLocalY;
      const horiz = Math.hypot(_camLocal.x, _camLocal.z);
      const azimuth = Math.atan2(_camLocal.x, _camLocal.z); // 0 = straight ahead, ±PI = behind
      const elev = Math.atan2(dy, Math.max(0.15, horiz));
      const absAz = Math.abs(azimuth);

      if (absAz < Math.PI * 0.62) {
        // Camera is in front or to the side: eyes track first, head follows naturally (clamped)
        this.behindTime = 0;
        this.glanceTimer = 0;
        animator.setGlanceBack(0);
        const lookX = THREE.MathUtils.clamp(azimuth / 1.15, -1, 1);
        // When close up, gently tilt head UP toward the lens for endearing eye contact!
        const closeUpBias = normDist < 1.55 ? THREE.MathUtils.clamp((1.55 - normDist) * 0.45, 0, 0.35) : 0;
        const lookY = THREE.MathUtils.clamp(-elev * 1.15 - closeUpBias, -0.85, 0.75);
        animator.setLookTarget(lookX, lookY);
      } else {
        // Camera walked BEHIND her: keep body anchored forward, occasionally glance back over shoulder!
        this.behindTime += h;
        animator.setLookTarget(0, 0);
        if (this.glanceTimer > 0) {
          this.glanceTimer = Math.max(0, this.glanceTimer - h);
          const sideSign = azimuth >= 0 ? 1 : -1;
          animator.setGlanceBack(this.glanceTimer > 0.2 ? sideSign : 0);
        } else if (this.behindTime >= this.nextGlanceWait) {
          this.behindTime = 0;
          this.glanceTimer = 1.95;
          this.nextGlanceWait = 4.6 + Math.random() * 3.2;
        } else {
          animator.setGlanceBack(0);
        }
      }
    }

    // 3. Autonomous Idle Micro-Behaviors (after 9-14s of no interaction)
    if (!this.isWalking() && animator.getPose() === 'idle' && !animator.isIdleActionRunning()) {
      this.idleTimer += h;
      if (this.idleTimer >= this.nextIdleTrigger) {
        this.idleTimer = 0;
        this.nextIdleTrigger = 10 + Math.random() * 6;
        const pool: IdleMicroAction[] = ['stretch', 'fixHair', 'lookAround'];
        const chosen = pool[Math.floor(Math.random() * pool.length)];
        animator.triggerIdleAction(chosen, chosen === 'stretch' ? 3.4 : 3.0);
      }
    }

    // 4. Companion Mode Autonomous Desktop Strolling
    if (this.companionMode && !this.isWalking() && animator.getPose() === 'idle') {
      this.nextStrollTimer -= h;
      if (this.nextStrollTimer <= 0) {
        this.nextStrollTimer = 11 + Math.random() * 8;
        const rx = this.homeX + (Math.random() - 0.5) * 0.78;
        const rz = (Math.random() - 0.5) * 0.46;
        this.walkTo(rx, rz);
      }
    }
  }
}
