import * as THREE from 'three';
import type { QualityTier, VideoQuality } from '../types';

export interface QualitySpec {
  label: string;
  maxDprCap: number;
  minDpr: number;
  adaptive: boolean;
  mipBias: number;
  maxAnisotropy: number;
  photoMaxSide: number;
  xrScale: number;
  halfRatePhysics: boolean;
}

const TIER_SPECS: Record<QualityTier, QualitySpec> = {
  smooth: {
    label: '流畅省电',
    maxDprCap: 1.5,
    minDpr: 1.0,
    adaptive: true,
    mipBias: -0.18,
    maxAnisotropy: 4,
    photoMaxSide: 1600,
    xrScale: 0.82,
    halfRatePhysics: true,
  },
  balanced: {
    label: '均衡高清',
    maxDprCap: 2.25,
    minDpr: 1.25,
    adaptive: true,
    mipBias: -0.42,
    maxAnisotropy: 8,
    photoMaxSide: 2160,
    xrScale: 0.95,
    halfRatePhysics: false,
  },
  ultra: {
    label: '超清原画',
    maxDprCap: 3.0,
    minDpr: 2.0,
    adaptive: false,
    mipBias: -0.55,
    maxAnisotropy: 16,
    photoMaxSide: 2560,
    xrScale: 1.0,
    halfRatePhysics: false,
  },
};

const STORAGE_KEY = 'xianshi_quality_v1';

/**
 * 3-Tier Clarity & Performance Controller:
 * Balances native Retina sharpness (up to 3.0x DPR, 16x anisotropy, negative mipmap LOD bias)
 * against smooth mobile 60fps with smart adaptive DPR stepping when needed.
 */
export class PerfMonitor {
  private frames = 0;
  private accumSec = 0;
  private currentFps = 60;
  private lowStreak = 0;
  private highStreak = 0;

  private tier: QualityTier = 'balanced';
  private maxDpr = 2;
  private minDpr = 1.25;
  private activeDpr = 2;
  private adaptiveEnabled = true;
  private recordingLocked = false;
  private preRecordDpr: number | null = null;

  constructor() {
    let initial: QualityTier = 'balanced';
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as QualityTier | null;
      if (saved && saved in TIER_SPECS) {
        initial = saved;
      }
    } catch {
      // Ignore storage access errors
    }
    this.applyTierBounds(initial);
  }

  private applyTierBounds(tier: QualityTier): void {
    this.tier = tier;
    const spec = TIER_SPECS[tier];
    const nativeDpr = Math.max(1, window.devicePixelRatio || 1);
    // In 'ultra', allow mild SSAA supersampling (at least 2.25x, up to 3.0x Retina) so even
    // 1x/1.5x/2x screens get visibly crisper hair strands, eyes, and contours.
    this.maxDpr =
      tier === 'ultra'
        ? Math.min(spec.maxDprCap, Math.max(nativeDpr, 2.25))
        : Math.min(nativeDpr, spec.maxDprCap);
    this.minDpr = Math.min(this.maxDpr, spec.minDpr);
    this.activeDpr = this.maxDpr;
    this.adaptiveEnabled = spec.adaptive;
    this.lowStreak = 0;
    this.highStreak = 0;
  }

  getTier(): QualityTier {
    return this.tier;
  }

  getSpec(): QualitySpec {
    return TIER_SPECS[this.tier];
  }

  setTier(tier: QualityTier, renderer: THREE.WebGLRenderer): QualitySpec {
    this.applyTierBounds(tier);
    renderer.setPixelRatio(this.activeDpr);
    try {
      localStorage.setItem(STORAGE_KEY, tier);
    } catch {
      // Ignore private browsing errors
    }
    return TIER_SPECS[tier];
  }

  getFps(): number {
    return Math.round(this.currentFps);
  }

  getDpr(): number {
    return this.activeDpr;
  }

  getEffectiveAnisotropy(hwMax: number): number {
    return Math.max(1, Math.min(hwMax, TIER_SPECS[this.tier].maxAnisotropy));
  }

  getPhotoCaptureDpr(): number {
    const nativeDpr = Math.max(1, window.devicePixelRatio || 1);
    if (this.tier === 'smooth') return Math.max(this.activeDpr, Math.min(2.0, Math.max(nativeDpr, 1.5)));
    if (this.tier === 'ultra') return Math.max(this.activeDpr, Math.min(3.0, Math.max(nativeDpr, 2.5)));
    return Math.max(this.activeDpr, Math.min(2.5, Math.max(nativeDpr, 2.25)));
  }

  onResize(renderer: THREE.WebGLRenderer): void {
    const nativeDpr = Math.max(1, window.devicePixelRatio || 1);
    const spec = TIER_SPECS[this.tier];
    this.maxDpr =
      this.tier === 'ultra'
        ? Math.min(spec.maxDprCap, Math.max(nativeDpr, 2.25))
        : Math.min(nativeDpr, spec.maxDprCap);
    this.minDpr = Math.min(this.maxDpr, spec.minDpr);
    this.activeDpr = THREE.MathUtils.clamp(this.activeDpr, this.minDpr, this.maxDpr);
    renderer.setPixelRatio(this.activeDpr);
  }

  /**
   * Locks adaptive DPR during video recording and boosts WebGL canvas DPR up to true-1080P crispness
   * (when not in WebXR) so recorded video is never upscaled from a low-DPR canvas or downgraded mid-clip.
   */
  beginRecording(renderer: THREE.WebGLRenderer, quality: VideoQuality, immersive: boolean): void {
    this.recordingLocked = true;
    this.preRecordDpr = null;
    if (immersive || quality === '720p') return;
    const cssLong = Math.max(1, window.innerWidth, window.innerHeight);
    const neededDpr = Math.min(2.5, Math.max(this.activeDpr, 1920 / cssLong));
    if (neededDpr > this.activeDpr + 0.05) {
      this.preRecordDpr = this.activeDpr;
      this.activeDpr = Number(neededDpr.toFixed(2));
      renderer.setPixelRatio(this.activeDpr);
    }
  }

  endRecording(renderer: THREE.WebGLRenderer, immersive: boolean): void {
    this.recordingLocked = false;
    if (this.preRecordDpr !== null) {
      this.activeDpr = THREE.MathUtils.clamp(this.preRecordDpr, this.minDpr, this.maxDpr);
      this.preRecordDpr = null;
      if (!immersive) renderer.setPixelRatio(this.activeDpr);
    }
  }

  sample(dt: number, renderer: THREE.WebGLRenderer, immersive = false): boolean {
    if (dt <= 0 || dt > 0.5) return false;
    this.frames++;
    this.accumSec += dt;

    if (this.accumSec < 0.75) return false;

    this.currentFps = this.frames / this.accumSec;
    this.frames = 0;
    this.accumSec = 0;

    if (this.adaptiveEnabled && !immersive && !this.recordingLocked) {
      if (this.currentFps < 38) {
        this.lowStreak++;
        this.highStreak = 0;
        if (this.lowStreak >= 2 && this.activeDpr > this.minDpr) {
          this.activeDpr = Math.max(this.minDpr, Number((this.activeDpr - 0.25).toFixed(2)));
          renderer.setPixelRatio(this.activeDpr);
          this.lowStreak = 0;
        }
      } else if (this.currentFps >= 52) {
        this.highStreak++;
        this.lowStreak = 0;
        if (this.highStreak >= 3 && this.activeDpr < this.maxDpr) {
          this.activeDpr = Math.min(this.maxDpr, Number((this.activeDpr + 0.25).toFixed(2)));
          renderer.setPixelRatio(this.activeDpr);
          this.highStreak = 0;
        }
      } else {
        this.lowStreak = 0;
        this.highStreak = 0;
      }
    }

    return true;
  }
}
