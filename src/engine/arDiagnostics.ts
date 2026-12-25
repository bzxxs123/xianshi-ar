import type { TrackingQuality } from '../types';

/**
 * Lightweight AR scanning visualizer: detects real high-contrast texture corners on the live
 * camera stream and draws subtle glowing feature sparkles during scanning so users immediately
 * see where the phone finds stable desktop features (and evaluates tracking texture richness).
 */
export class ArDiagnostics {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private video: HTMLVideoElement;
  private work = document.createElement('canvas');
  private workCtx: CanvasRenderingContext2D;
  private accum = 0;
  private active = false;
  private lastFeatureCount = 0;

  constructor(canvas: HTMLCanvasElement, video: HTMLVideoElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.video = video;
    this.work.width = 120;
    this.work.height = 68;
    this.workCtx = this.work.getContext('2d', { willReadFrequently: true })!;
    this.canvas.width = 2;
    this.canvas.height = 2;
    this.canvas.classList.add('hidden');
  }

  private lastCssW = window.innerWidth;
  private lastCssH = window.innerHeight;

  resize(cssWidth: number, cssHeight: number): void {
    this.lastCssW = cssWidth;
    this.lastCssH = cssHeight;
    if (!this.active) return;
    const w = Math.max(2, Math.round(cssWidth));
    const h = Math.max(2, Math.round(cssHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.canvas.classList.add('hidden');
      this.canvas.width = 2;
      this.canvas.height = 2;
    } else {
      this.canvas.classList.remove('hidden');
      this.resize(this.lastCssW, this.lastCssH);
    }
  }

  getFeatureQuality(): TrackingQuality {
    if (this.lastFeatureCount >= 18) return 'good';
    if (this.lastFeatureCount >= 8) return 'fair';
    return 'poor';
  }

  update(dt: number, showScanningPoints: boolean, hasPlane: boolean): void {
    if (!showScanningPoints || this.video.readyState < 2 || this.video.videoWidth <= 0) {
      if (this.active) this.setActive(false);
      return;
    }
    if (!this.active) this.setActive(true);
    this.accum += dt;
    if (this.accum < 0.075) return; // ~13fps keeps CPU impact near zero
    this.accum = 0;

    const sw = this.work.width;
    const sh = this.work.height;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const viewAspect = w / Math.max(1, h);
    const vidAspect = vw / Math.max(1, vh);

    let sx = 0;
    let sy = 0;
    let cw = vw;
    let ch = vh;
    if (vidAspect > viewAspect) {
      cw = vh * viewAspect;
      sx = (vw - cw) * 0.5;
    } else {
      ch = vw / viewAspect;
      sy = (vh - ch) * 0.5;
    }

    this.workCtx.drawImage(this.video, sx, sy, cw, ch, 0, 0, sw, sh);
    const data = this.workCtx.getImageData(0, 0, sw, sh).data;

    // Fast grayscale grid
    const gray = new Uint8Array(sw * sh);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      gray[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    }

    // Detect strong corner-like features inside the central scanning region (avoid HUD edges)
    const candidates: Array<{ x: number; y: number; score: number }> = [];
    for (let y = 10; y < sh - 12; y += 3) {
      for (let x = 8; x < sw - 8; x += 3) {
        const idx = y * sw + x;
        const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
        const gy = Math.abs(gray[idx + sw] - gray[idx - sw]);
        const score = Math.min(gx, gy) + ((gx + gy) >> 2);
        if (score > 26) {
          candidates.push({ x, y, score });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const top = candidates.slice(0, 30);
    this.lastFeatureCount = top.length;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    // Subtle plane-scanning ellipse grid at lower-center while searching for desktop
    if (!hasPlane) {
      const cx = w * 0.5;
      const cy = h * 0.54;
      const rx = Math.min(w, h) * 0.28;
      const ry = rx * 0.34;
      ctx.save();
      ctx.strokeStyle = 'rgba(130, 224, 255, 0.36)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw delicate glowing cyan/mint AR feature dots on real desk textures
    ctx.save();
    for (const pt of top) {
      const px = (pt.x / sw) * w;
      const py = (pt.y / sh) * h;
      const norm = Math.min(1, (pt.score - 26) / 60);
      ctx.fillStyle = hasPlane
        ? `rgba(86, 238, 192, ${0.42 + norm * 0.5})`
        : `rgba(126, 222, 255, ${0.38 + norm * 0.5})`;
      ctx.beginPath();
      ctx.arc(px, py, 2.1 + norm * 1.4, 0, Math.PI * 2);
      ctx.fill();

      if (norm > 0.45) {
        ctx.strokeStyle = hasPlane ? 'rgba(110, 245, 200, 0.48)' : 'rgba(148, 228, 255, 0.44)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px - 5, py);
        ctx.lineTo(px + 5, py);
        ctx.moveTo(px, py - 5);
        ctx.lineTo(px, py + 5);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
