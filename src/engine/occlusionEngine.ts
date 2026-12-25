import type { OcclusionMode } from '../types';
import type { CameraManager } from './cameraManager';

/**
 * Lightweight tiered real-world foreground occlusion engine (zero heavy downloads, 60fps mobile safe).
 * - 'hand': Real-time YCbCr skin/hand foreground segmentation drawn over the 3D character so reaching
 *   your hand in front of her genuinely covers her live.
 * - 'desk': Interactive soft-feathered foreground brush mask — swipe over a keyboard, cup, or desk edge
 *   once and live camera pixels of that object always draw IN FRONT of the character's legs/body!
 */
export class OcclusionEngine {
  private outputCanvas: HTMLCanvasElement;
  private outputCtx: CanvasRenderingContext2D;
  private video: HTMLVideoElement;

  // Hand segmentation work buffers (small 160x160 for fast 22fps mobile execution)
  private workCanvas = document.createElement('canvas');
  private workCtx: CanvasRenderingContext2D;
  private maskCanvas = document.createElement('canvas');
  private maskCtx: CanvasRenderingContext2D;

  // Interactive painted desk/object occlusion mask (normalized to viewport size)
  private deskMaskCanvas = document.createElement('canvas');
  private deskMaskCtx: CanvasRenderingContext2D;
  private undoStack: ImageData[] = [];
  private hasDeskPaint = false;

  private mode: OcclusionMode = 'off';
  private paintActive = false;
  private eraserMode = false;
  private brushRadius = 28;
  private paintingPointerId: number | null = null;
  private lastPt = { x: 0, y: 0 };
  private sampleAccum = 0;
  private lastCssW = window.innerWidth;
  private lastCssH = window.innerHeight;

  constructor(outputCanvas: HTMLCanvasElement, video: HTMLVideoElement) {
    this.outputCanvas = outputCanvas;
    this.outputCtx = outputCanvas.getContext('2d')!;
    this.video = video;

    this.workCanvas.width = 160;
    this.workCanvas.height = 160;
    this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true })!;

    this.maskCanvas.width = 160;
    this.maskCanvas.height = 160;
    this.maskCtx = this.maskCanvas.getContext('2d', { willReadFrequently: true })!;

    this.deskMaskCtx = this.deskMaskCanvas.getContext('2d', { willReadFrequently: true })!;
    // Keep occlusion canvas hidden & minimal (2x2) until enabled so idle GPU compositor pays ZERO cost!
    this.outputCanvas.width = 2;
    this.outputCanvas.height = 2;
    this.outputCanvas.classList.add('hidden');
    this.bindPaintEvents();
  }

  getMode(): OcclusionMode {
    return this.mode;
  }

  setMode(mode: OcclusionMode): void {
    this.mode = mode;
    if (mode === 'off') {
      this.setPaintActive(false);
      this.clearOutput();
      this.outputCanvas.classList.add('hidden');
      this.outputCanvas.width = 2;
      this.outputCanvas.height = 2;
    } else {
      this.outputCanvas.classList.remove('hidden');
      this.resize(this.lastCssW, this.lastCssH);
      if (mode === 'hand') {
        this.setPaintActive(false);
      }
    }
  }

  setPaintActive(active: boolean): void {
    this.paintActive = active && this.mode === 'desk';
    this.outputCanvas.classList.toggle('paint-active', this.paintActive);
    this.paintingPointerId = null;
  }

  isPaintActive(): boolean {
    return this.paintActive;
  }

  setEraser(eraser: boolean): void {
    this.eraserMode = eraser;
  }

  setBrushRadius(radius: number): void {
    this.brushRadius = Math.max(10, Math.min(72, radius));
  }

  undoDeskStroke(): void {
    if (this.undoStack.length === 0) return;
    const prev = this.undoStack.pop()!;
    if (prev.width === this.deskMaskCanvas.width && prev.height === this.deskMaskCanvas.height) {
      this.deskMaskCtx.putImageData(prev, 0, 0);
      this.hasDeskPaint = this.undoStack.length > 0 || this.checkDeskMaskNonEmpty();
    }
  }

  clearDeskMask(): void {
    this.deskMaskCtx.clearRect(0, 0, this.deskMaskCanvas.width, this.deskMaskCanvas.height);
    this.undoStack = [];
    this.hasDeskPaint = false;
    this.clearOutput();
  }

  private checkDeskMaskNonEmpty(): boolean {
    const data = this.deskMaskCtx.getImageData(
      0,
      0,
      this.deskMaskCanvas.width,
      this.deskMaskCanvas.height
    ).data;
    for (let i = 3; i < data.length; i += 64) {
      if (data[i] > 10) return true;
    }
    return false;
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.lastCssW = cssWidth;
    this.lastCssH = cssHeight;
    if (this.mode === 'off') return;
    // Render active occlusion mask at crisp HiDPI (up to 1.75x) so real foreground edges match sharp 3D characters!
    const scale = Math.min(window.devicePixelRatio || 1, 1.75);
    const w = Math.max(2, Math.round(cssWidth * scale));
    const h = Math.max(2, Math.round(cssHeight * scale));
    if (this.outputCanvas.width === w && this.outputCanvas.height === h) return;

    // Preserve existing desk mask across resizes
    let prevDesk: HTMLCanvasElement | null = null;
    if (this.hasDeskPaint && this.deskMaskCanvas.width > 0 && this.deskMaskCanvas.height > 0) {
      prevDesk = document.createElement('canvas');
      prevDesk.width = this.deskMaskCanvas.width;
      prevDesk.height = this.deskMaskCanvas.height;
      prevDesk.getContext('2d')!.drawImage(this.deskMaskCanvas, 0, 0);
    }

    this.outputCanvas.width = w;
    this.outputCanvas.height = h;
    this.deskMaskCanvas.width = w;
    this.deskMaskCanvas.height = h;
    this.undoStack = [];
    if (prevDesk) {
      this.deskMaskCtx.drawImage(prevDesk, 0, 0, w, h);
    }
  }

  /**
   * Returns the live occlusion overlay canvas when active (for compositing into photos & videos).
   */
  getActiveCanvas(): HTMLCanvasElement | null {
    if (this.mode === 'off') return null;
    if (this.mode === 'desk' && !this.hasDeskPaint) return null;
    return this.outputCanvas;
  }

  private clearOutput(): void {
    this.outputCtx.clearRect(0, 0, this.outputCanvas.width, this.outputCanvas.height);
  }

  private bindPaintEvents(): void {
    const getPos = (e: PointerEvent) => {
      const rect = this.outputCanvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * this.deskMaskCanvas.width,
        y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * this.deskMaskCanvas.height,
      };
    };

    const drawSegment = (x0: number, y0: number, x1: number, y1: number) => {
      const ctx = this.deskMaskCtx;
      const dprScale = this.deskMaskCanvas.width / Math.max(1, this.lastCssW);
      const r = this.brushRadius * dprScale;
      ctx.save();
      ctx.globalCompositeOperation = this.eraserMode ? 'destination-out' : 'source-over';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = r * 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 1)';
      ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
      ctx.shadowBlur = Math.round(r * 0.35);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.restore();
      this.hasDeskPaint = true;
    };

    this.outputCanvas.addEventListener('pointerdown', (e) => {
      if (!this.paintActive) return;
      e.preventDefault();
      e.stopPropagation();
      this.outputCanvas.setPointerCapture(e.pointerId);
      this.paintingPointerId = e.pointerId;
      // Save undo snapshot
      if (this.undoStack.length >= 10) this.undoStack.shift();
      this.undoStack.push(
        this.deskMaskCtx.getImageData(0, 0, this.deskMaskCanvas.width, this.deskMaskCanvas.height)
      );
      const pt = getPos(e);
      this.lastPt = pt;
      drawSegment(pt.x, pt.y, pt.x + 0.1, pt.y + 0.1);
    });

    this.outputCanvas.addEventListener('pointermove', (e) => {
      if (!this.paintActive || this.paintingPointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const pt = getPos(e);
      drawSegment(this.lastPt.x, this.lastPt.y, pt.x, pt.y);
      this.lastPt = pt;
    });

    const endStroke = (e: PointerEvent) => {
      if (this.paintingPointerId !== e.pointerId) return;
      this.paintingPointerId = null;
      if (this.eraserMode) this.hasDeskPaint = this.checkDeskMaskNonEmpty();
    };
    this.outputCanvas.addEventListener('pointerup', endStroke);
    this.outputCanvas.addEventListener('pointercancel', endStroke);
  }

  private drawCoverVideo(ctx: CanvasRenderingContext2D, w: number, h: number, mirrored: boolean): boolean {
    const v = this.video;
    if (v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return false;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const videoAspect = vw / vh;
    const dstAspect = w / h;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (videoAspect > dstAspect) {
      sw = vh * dstAspect;
      sx = (vw - sw) * 0.5;
    } else {
      sh = vw / dstAspect;
      sy = (vh - sh) * 0.5;
    }
    ctx.save();
    if (mirrored) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
    ctx.restore();
    return true;
  }

  update(dt: number, cameraManager: CameraManager): void {
    if (this.mode === 'off') return;
    const w = this.outputCanvas.width;
    const h = this.outputCanvas.height;
    const camActive = cameraManager.isActive();
    const mirrored = cameraManager.getFacing() === 'user';

    if (this.mode === 'desk') {
      this.outputCtx.clearRect(0, 0, w, h);
      if (!this.hasDeskPaint) return;

      if (camActive) {
        this.outputCtx.save();
        this.drawCoverVideo(this.outputCtx, w, h, mirrored);
        this.outputCtx.globalCompositeOperation = 'destination-in';
        this.outputCtx.drawImage(this.deskMaskCanvas, 0, 0, w, h);
        this.outputCtx.restore();
      }

      // While user is actively painting, draw a subtle translucent cyan tint over painted mask so strokes are visible
      if (this.paintActive) {
        this.outputCtx.save();
        this.outputCtx.globalAlpha = 0.28;
        this.outputCtx.drawImage(this.deskMaskCanvas, 0, 0, w, h);
        this.outputCtx.globalCompositeOperation = 'source-atop';
        this.outputCtx.fillStyle = '#58c8ff';
        this.outputCtx.fillRect(0, 0, w, h);
        this.outputCtx.restore();
      }
      return;
    }

    // mode === 'hand': Real-time foreground hand/skin occlusion (~22fps throttled for silky mobile FPS)
    if (!camActive) {
      this.clearOutput();
      return;
    }

    this.sampleAccum += dt;
    if (this.sampleAccum < 0.045) return;
    this.sampleAccum = 0;

    const sw = this.workCanvas.width;
    const sh = this.workCanvas.height;
    if (!this.drawCoverVideo(this.workCtx, sw, sh, mirrored)) return;

    const srcData = this.workCtx.getImageData(0, 0, sw, sh).data;
    const maskImg = this.maskCtx.createImageData(sw, sh);
    const dst = maskImg.data;
    const raw = new Uint8Array(sw * sh);
    let skinPixels = 0;

    // Fast YCbCr skin-likelihood detection (robust across warm/cool indoor lighting)
    for (let i = 0, p = 0; i < srcData.length; i += 4, p++) {
      const r = srcData[i];
      const g = srcData[i + 1];
      const b = srcData[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (y > 58 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 175 && r > g && r > b && r - Math.min(g, b) > 14) {
        raw[p] = 1;
        skinPixels++;
      }
    }

    // Ignore tiny scattered noise (<1.2% of frame) and ignore full-screen skin walls (>70%)
    const ratio = skinPixels / (sw * sh);
    if (ratio < 0.012 || ratio > 0.72) {
      this.clearOutput();
      return;
    }

    // 3x3 morphological majority filter + soft feathered alpha edge
    for (let y = 1; y < sh - 1; y++) {
      const row = y * sw;
      for (let x = 1; x < sw - 1; x++) {
        const idx = row + x;
        const sum =
          raw[idx - sw - 1] + raw[idx - sw] + raw[idx - sw + 1] +
          raw[idx - 1] + raw[idx] * 2 + raw[idx + 1] +
          raw[idx + sw - 1] + raw[idx + sw] + raw[idx + sw + 1];
        const alpha = sum >= 6 ? 255 : sum >= 4 ? 130 : 0;
        const di = idx * 4;
        dst[di] = 255;
        dst[di + 1] = 255;
        dst[di + 2] = 255;
        dst[di + 3] = alpha;
      }
    }
    this.maskCtx.putImageData(maskImg, 0, 0);

    this.outputCtx.clearRect(0, 0, w, h);
    this.outputCtx.save();
    this.drawCoverVideo(this.outputCtx, w, h, mirrored);
    this.outputCtx.globalCompositeOperation = 'destination-in';
    this.outputCtx.imageSmoothingEnabled = true;
    this.outputCtx.drawImage(this.maskCanvas, 0, 0, w, h);
    this.outputCtx.restore();
  }
}
