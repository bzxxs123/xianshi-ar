import * as THREE from 'three';
import type { AspectRatioId, RenderStyle } from '../types';

export type FacingMode = 'environment' | 'user';

export interface AmbientSample {
  luminance: number; // clamped light multiplier ~0.72 .. 1.12
  rawLuminance: number; // true 0..1 scene brightness for low-light warnings
  isLowLight: boolean;
  tint: THREE.Color;
  skyTint: THREE.Color;
  groundTint: THREE.Color;
  lightAngleDeg: number; // estimated incoming horizontal light direction (-75..+75 deg)
  lightElevation: number; // 1.6 .. 3.8
  hasDirection: boolean;
}

export interface CompositeOptions {
  occlusionCanvas?: HTMLCanvasElement | null;
  aspectRatio?: AspectRatioId;
  renderStyle?: RenderStyle;
  maxLongSide?: number;
}

export function computeCropRect(
  srcW: number,
  srcH: number,
  aspectRatio: AspectRatioId
): { sx: number; sy: number; sw: number; sh: number } {
  if (aspectRatio === 'full' || srcW <= 0 || srcH <= 0) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH };
  }
  const targetRatio =
    aspectRatio === '9:16' ? 9 / 16 : aspectRatio === '16:9' ? 16 / 9 : 1;
  const srcRatio = srcW / srcH;
  if (srcRatio > targetRatio) {
    const sw = Math.round(srcH * targetRatio);
    return { sx: Math.round((srcW - sw) * 0.5), sy: 0, sw, sh: srcH };
  }
  const sh = Math.round(srcW / targetRatio);
  return { sx: 0, sy: Math.round((srcH - sh) * 0.5), sw: srcW, sh };
}

export class CameraManager {
  private video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private facing: FacingMode = 'environment';
  private active = false;

  // Tiny offscreen canvas for fast directional ambient lighting & color temperature sampling
  private sampleCanvas: HTMLCanvasElement;
  private sampleCtx: CanvasRenderingContext2D;
  private sampleTimer = 0;
  private currentTint = new THREE.Color(1, 1, 1);
  private currentSkyTint = new THREE.Color(0xf6f9ff);
  private currentGroundTint = new THREE.Color(0xbfd0ea);
  private readonly defaultTint = new THREE.Color(1, 1, 1);
  private readonly defaultSkyTint = new THREE.Color(0xf6f9ff);
  private readonly defaultGroundTint = new THREE.Color(0xbfd0ea);
  private readonly tmpTint = new THREE.Color(1, 1, 1);
  private readonly tmpSkyTint = new THREE.Color(1, 1, 1);
  private readonly tmpGroundTint = new THREE.Color(1, 1, 1);
  private currentLum = 0.88;
  private currentRawLum = 0.6;
  private currentAngleDeg = 28;
  private currentElevation = 3.0;
  private hasDirection = false;

  // Optional custom photo backdrop (from user's gallery) composited into both photos & videos!
  private customBgImg: HTMLImageElement | null = null;
  private customBgUrl: string | null = null;

  constructor(video: HTMLVideoElement) {
    this.video = video;
    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = 18;
    this.sampleCanvas.height = 18;
    this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true })!;
  }

  isActive(): boolean {
    return this.active;
  }

  getFacing(): FacingMode {
    return this.facing;
  }

  hasCustomBackdrop(): boolean {
    return this.customBgImg !== null;
  }

  async setCustomBackdrop(file: File): Promise<string> {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('背景图加载失败，请选择有效的图片文件'));
      };
      img.src = url;
    });
    this.clearCustomBackdrop();
    this.customBgImg = img;
    this.customBgUrl = url;
    return url;
  }

  clearCustomBackdrop(): void {
    if (this.customBgUrl) {
      URL.revokeObjectURL(this.customBgUrl);
      this.customBgUrl = null;
    }
    this.customBgImg = null;
  }

  async start(facing: FacingMode = this.facing): Promise<boolean> {
    if (new URLSearchParams(window.location.search).get('testCard') === '1') {
      return this.startSyntheticCardStream();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      return false;
    }

    this.stop();
    this.facing = facing;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 2560 },
          height: { ideal: 1440 },
          frameRate: { ideal: 30, max: 60 },
        },
      });
      // Request continuous autofocus on mobile lenses for sharper real-world backdrop!
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack && typeof vTrack.applyConstraints === 'function') {
        void vTrack
          .applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          })
          .catch(() => {});
      }
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.classList.toggle('mirrored', facing === 'user');
      await this.video.play();
      if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
        this.video.setAttribute('width', String(this.video.videoWidth));
        this.video.setAttribute('height', String(this.video.videoHeight));
      }
      this.active = true;
      return true;
    } catch {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: true,
        });
        this.stream = stream;
        this.video.srcObject = stream;
        this.video.classList.remove('mirrored');
        await this.video.play();
        if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
          this.video.setAttribute('width', String(this.video.videoWidth));
          this.video.setAttribute('height', String(this.video.videoHeight));
        }
        this.active = true;
        return true;
      } catch {
        this.active = false;
        return false;
      }
    }
  }

  private async startSyntheticCardStream(): Promise<boolean> {
    try {
      const img = new Image();
      img.src = './targets/summon-card.png';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('card load failed'));
      });
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 480;
      const ctx = c.getContext('2d')!;
      const draw = () => {
        if (!this.active) return;
        ctx.fillStyle = '#1b2030';
        ctx.fillRect(0, 0, 640, 480);
        ctx.drawImage(img, 160, 80, 320, 320);
        requestAnimationFrame(draw);
      };
      this.active = true;
      draw();
      const stream = c.captureStream(30);
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.setAttribute('width', '640');
      this.video.setAttribute('height', '480');
      this.video.classList.remove('mirrored');
      await this.video.play();
      return true;
    } catch {
      this.active = false;
      return false;
    }
  }

  stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.active = false;
    this.hasDirection = false;
  }

  async flip(): Promise<boolean> {
    const next: FacingMode = this.facing === 'environment' ? 'user' : 'environment';
    return this.start(next);
  }

  /**
   * 3x3 directional environment light probe: estimates incoming light azimuth, elevation,
   * top/bottom color temperature, and low-light status every ~380ms.
   */
  updateAmbientSample(dt: number, enabled: boolean, tintWeight = 0.28): AmbientSample {
    const canSampleVideo = this.active && this.video.readyState >= 2;
    const canSampleBg = !canSampleVideo && Boolean(this.customBgImg && this.customBgImg.naturalWidth > 0);

    if (!enabled || (!canSampleVideo && !canSampleBg)) {
      const k = Math.min(1, dt * 4);
      this.currentTint.lerp(this.defaultTint, k);
      this.currentSkyTint.lerp(this.defaultSkyTint, k);
      this.currentGroundTint.lerp(this.defaultGroundTint, k);
      this.currentLum += (0.92 - this.currentLum) * k;
      this.currentRawLum += (0.6 - this.currentRawLum) * k;
      this.hasDirection = false;
      return {
        luminance: this.currentLum,
        rawLuminance: this.currentRawLum,
        isLowLight: false,
        tint: this.currentTint,
        skyTint: this.currentSkyTint,
        groundTint: this.currentGroundTint,
        lightAngleDeg: this.currentAngleDeg,
        lightElevation: this.currentElevation,
        hasDirection: false,
      };
    }

    this.sampleTimer += dt;
    if (this.sampleTimer >= 0.38) {
      this.sampleTimer = 0;
      try {
        const src = canSampleVideo ? this.video : this.customBgImg!;
        this.sampleCtx.drawImage(src, 0, 0, 18, 18);
        const pixels = this.sampleCtx.getImageData(0, 0, 18, 18).data;

        let totalR = 0;
        let totalG = 0;
        let totalB = 0;
        let topR = 0;
        let topG = 0;
        let topB = 0;
        let botR = 0;
        let botG = 0;
        let botB = 0;
        let leftLum = 0;
        let rightLum = 0;
        let topLum = 0;
        let botLum = 0;

        for (let y = 0; y < 18; y++) {
          for (let x = 0; x < 18; x++) {
            const idx = (y * 18 + x) * 4;
            const r = pixels[idx] / 255;
            const g = pixels[idx + 1] / 255;
            const b = pixels[idx + 2] / 255;
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            totalR += r;
            totalG += g;
            totalB += b;

            const effX = this.facing === 'user' && canSampleVideo ? 17 - x : x;
            if (effX < 6) leftLum += l;
            else if (effX >= 12) rightLum += l;

            if (y < 6) {
              topLum += l;
              topR += r;
              topG += g;
              topB += b;
            } else if (y >= 12) {
              botLum += l;
              botR += r;
              botG += g;
              botB += b;
            }
          }
        }

        const n = 18 * 18;
        const bandN = 18 * 6;
        totalR /= n;
        totalG /= n;
        totalB /= n;
        topR /= bandN;
        topG /= bandN;
        topB /= bandN;
        botR /= bandN;
        botG /= bandN;
        botB /= bandN;
        leftLum /= bandN;
        rightLum /= bandN;
        topLum /= bandN;
        botLum /= bandN;

        const rawLum = 0.299 * totalR + 0.587 * totalG + 0.114 * totalB;
        this.currentRawLum = THREE.MathUtils.lerp(this.currentRawLum, rawLum, 0.35);

        const targetLum = THREE.MathUtils.clamp(0.72 + rawLum * 0.4, 0.72, 1.12);
        const maxCh = Math.max(totalR, totalG, totalB, 0.06);
        this.tmpTint.setRGB(
          THREE.MathUtils.lerp(1.0, THREE.MathUtils.clamp(totalR / maxCh, 0.8, 1.1), tintWeight),
          THREE.MathUtils.lerp(1.0, THREE.MathUtils.clamp(totalG / maxCh, 0.8, 1.1), tintWeight),
          THREE.MathUtils.lerp(1.0, THREE.MathUtils.clamp(totalB / maxCh, 0.8, 1.1), tintWeight)
        );

        const maxTop = Math.max(topR, topG, topB, 0.06);
        this.tmpSkyTint.setRGB(
          THREE.MathUtils.lerp(0.96, THREE.MathUtils.clamp(topR / maxTop, 0.78, 1.08), 0.35),
          THREE.MathUtils.lerp(0.97, THREE.MathUtils.clamp(topG / maxTop, 0.78, 1.08), 0.35),
          THREE.MathUtils.lerp(1.0, THREE.MathUtils.clamp(topB / maxTop, 0.78, 1.08), 0.35)
        );

        const maxBot = Math.max(botR, botG, botB, 0.06);
        this.tmpGroundTint.setRGB(
          THREE.MathUtils.lerp(0.75, THREE.MathUtils.clamp(botR / maxBot, 0.58, 0.95), 0.4),
          THREE.MathUtils.lerp(0.8, THREE.MathUtils.clamp(botG / maxBot, 0.58, 0.95), 0.4),
          THREE.MathUtils.lerp(0.9, THREE.MathUtils.clamp(botB / maxBot, 0.58, 0.95), 0.4)
        );

        // Directional light estimation from horizontal & vertical luminance gradients
        const horizDiff = rightLum - leftLum; // >0 means right side brighter -> light from +X
        const vertDiff = topLum - botLum;
        const targetAngle = THREE.MathUtils.clamp(horizDiff * 240, -72, 72);
        const targetElev = THREE.MathUtils.clamp(2.6 + vertDiff * 2.4, 1.7, 3.8);

        this.currentLum = THREE.MathUtils.lerp(this.currentLum, targetLum, 0.32);
        this.currentTint.lerp(this.tmpTint, 0.32);
        this.currentSkyTint.lerp(this.tmpSkyTint, 0.28);
        this.currentGroundTint.lerp(this.tmpGroundTint, 0.28);
        this.currentAngleDeg = THREE.MathUtils.lerp(this.currentAngleDeg, targetAngle, 0.22);
        this.currentElevation = THREE.MathUtils.lerp(this.currentElevation, targetElev, 0.22);
        this.hasDirection = Math.abs(horizDiff) > 0.035;
      } catch {
        // Ignore transient video decode errors
      }
    }

    return {
      luminance: this.currentLum,
      rawLuminance: this.currentRawLum,
      isLowLight: canSampleVideo && this.currentRawLum < 0.22,
      tint: this.currentTint,
      skyTint: this.currentSkyTint,
      groundTint: this.currentGroundTint,
      lightAngleDeg: this.currentAngleDeg,
      lightElevation: this.currentElevation,
      hasDirection: this.hasDirection,
    };
  }

  /**
   * Draws live camera (with object-fit: cover + aspect-ratio crop) + WebGL canvas +
   * optional foreground occlusion layer + optional cinema post-grade + optional watermark.
   */
  drawCompositeFrame(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    glCanvas: HTMLCanvasElement,
    watermarkText: string,
    opts?: CompositeOptions
  ): void {
    const aspect = opts?.aspectRatio ?? 'full';
    const glCrop = computeCropRect(glCanvas.width, glCanvas.height, aspect);

    // 1. Background: live camera OR custom photo backdrop OR studio dark gradient
    if (this.active && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      const vw = this.video.videoWidth;
      const vh = this.video.videoHeight;
      // Match viewport cover mapping first, then apply aspect crop consistently with glCanvas
      const viewAspect = glCanvas.width / Math.max(1, glCanvas.height);
      const videoAspect = vw / vh;
      let covX = 0;
      let covY = 0;
      let covW = vw;
      let covH = vh;
      if (videoAspect > viewAspect) {
        covW = vh * viewAspect;
        covX = (vw - covW) * 0.5;
      } else {
        covH = vw / viewAspect;
        covY = (vh - covH) * 0.5;
      }
      const rx = glCrop.sx / Math.max(1, glCanvas.width);
      const ry = glCrop.sy / Math.max(1, glCanvas.height);
      const rw = glCrop.sw / Math.max(1, glCanvas.width);
      const rh = glCrop.sh / Math.max(1, glCanvas.height);
      const sx = covX + rx * covW;
      const sy = covY + ry * covH;
      const sw = rw * covW;
      const sh = rh * covH;

      ctx.save();
      if (this.facing === 'user') {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, w, h);
      ctx.restore();
    } else if (this.customBgImg && this.customBgImg.naturalWidth > 0 && this.customBgImg.naturalHeight > 0) {
      const iw = this.customBgImg.naturalWidth;
      const ih = this.customBgImg.naturalHeight;
      const viewAspect = glCanvas.width / Math.max(1, glCanvas.height);
      const imgAspect = iw / ih;
      let covX = 0;
      let covY = 0;
      let covW = iw;
      let covH = ih;
      if (imgAspect > viewAspect) {
        covW = ih * viewAspect;
        covX = (iw - covW) * 0.5;
      } else {
        covH = iw / viewAspect;
        covY = (ih - covH) * 0.5;
      }
      const rx = glCrop.sx / Math.max(1, glCanvas.width);
      const ry = glCrop.sy / Math.max(1, glCanvas.height);
      const rw = glCrop.sw / Math.max(1, glCanvas.width);
      const rh = glCrop.sh / Math.max(1, glCanvas.height);
      ctx.drawImage(this.customBgImg, covX + rx * covW, covY + ry * covH, rw * covW, rh * covH, 0, 0, w, h);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#101526');
      grad.addColorStop(0.6, '#171d33');
      grad.addColorStop(1, '#0b0e18');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. 3D AR character layer
    ctx.drawImage(glCanvas, glCrop.sx, glCrop.sy, glCrop.sw, glCrop.sh, 0, 0, w, h);

    // 3. Real-world foreground occlusion layer (hands / painted desk & cup mask in front of character!)
    const occ = opts?.occlusionCanvas;
    if (occ && occ.width > 0 && occ.height > 0) {
      const occCrop = computeCropRect(occ.width, occ.height, aspect);
      ctx.drawImage(occ, occCrop.sx, occCrop.sy, occCrop.sw, occCrop.sh, 0, 0, w, h);
    }

    // 4. Cinematic filmic vignette & soft atmospheric polish when RenderStyle === 'cinema'
    if (opts?.renderStyle === 'cinema') {
      const vg = ctx.createRadialGradient(
        w * 0.5,
        h * 0.46,
        Math.min(w, h) * 0.28,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.72
      );
      vg.addColorStop(0, 'rgba(255, 245, 232, 0.04)');
      vg.addColorStop(0.7, 'rgba(10, 16, 30, 0.08)');
      vg.addColorStop(1, 'rgba(6, 10, 22, 0.44)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, w, h);
    }

    // 5. Optional custom watermark
    if (watermarkText) {
      const pad = Math.round(Math.min(w, h) * 0.032);
      const fontSize = Math.max(16, Math.round(Math.min(w, h) * 0.025));
      ctx.save();
      ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.62)';
      ctx.shadowBlur = 10;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(watermarkText, w - pad, h - pad);
      ctx.restore();
    }
  }

  /**
   * Composites live camera background + 3D WebGL canvas + foreground occlusion into a crisp PNG data URL.
   */
  capturePhoto(glCanvas: HTMLCanvasElement, watermarkText: string, opts?: CompositeOptions): string {
    const aspect = opts?.aspectRatio ?? 'full';
    const crop = computeCropRect(glCanvas.width, glCanvas.height, aspect);
    const maxLong = opts?.maxLongSide ?? 1920;
    const scale = Math.min(1, maxLong / Math.max(1, crop.sw, crop.sh));
    const out = document.createElement('canvas');
    out.width = Math.max(2, Math.round(crop.sw * scale));
    out.height = Math.max(2, Math.round(crop.sh * scale));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    this.drawCompositeFrame(ctx, out.width, out.height, glCanvas, watermarkText, opts);
    return out.toDataURL('image/png');
  }
}
