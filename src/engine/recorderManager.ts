import type { AspectRatioId, RenderStyle, VideoQuality } from '../types';
import { computeCropRect, type CameraManager, type CompositeOptions } from './cameraManager';

export interface RecordedClip {
  blob: Blob;
  url: string;
  ext: string;
  mimeType: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export interface RecordStartOptions {
  aspectRatio?: AspectRatioId;
  quality?: VideoQuality;
  renderStyle?: RenderStyle;
}

type ManualFrameVideoTrack = MediaStreamTrack & {
  requestFrame?: () => void;
};

interface QualityPreset {
  longSide: number;
  fps: number;
  videoBps: number;
  audioBps: number;
}

const QUALITY_PRESETS: Record<VideoQuality, QualityPreset> = {
  '1080p60': {
    longSide: 1920,
    fps: 60,
    videoBps: 12_000_000,
    audioBps: 192_000,
  },
  '1080p': {
    longSide: 1920,
    fps: 30,
    videoBps: 9_000_000,
    audioBps: 192_000,
  },
  '720p': {
    longSide: 1280,
    fps: 30,
    videoBps: 5_000_000,
    audioBps: 160_000,
  },
};

function buildCodecCandidates(hasAudio: boolean): string[] {
  // Prioritize hardware H.264 High Profile (Level 4.2 / 4.0) & Main Profile MP4 first,
  // then VP9 and WebM H.264 — avoiding legacy Baseline Level 3.1 and blurry VP8 unless forced!
  if (hasAudio) {
    return [
      'video/mp4;codecs=avc1.64002A,mp4a.40.2',
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/mp4;codecs=avc1.4D002A,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=h264,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      '',
    ];
  }
  return [
    'video/mp4;codecs=avc1.64002A',
    'video/mp4;codecs=avc1.640028',
    'video/mp4;codecs=avc1.4D002A',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=h264',
    'video/webm;codecs=vp8',
    'video/webm',
    '',
  ];
}

export class RecorderManager {
  private recCanvas = document.createElement('canvas');
  private recCtx = this.recCanvas.getContext('2d', { alpha: false })!;
  private recorder: MediaRecorder | null = null;
  private videoTrack: ManualFrameVideoTrack | null = null;
  private manualFramePush = false;
  private startTs = 0;
  private nextFrame = 0;
  private frameIntervalMs = 1000 / 60;
  private watermarkText = '';
  private activeAspect: AspectRatioId = 'full';
  private activeStyle: RenderStyle = 'anime';
  private finished: Promise<RecordedClip | null> | null = null;
  onFailure?: () => void;

  isSupported(): boolean {
    return typeof MediaRecorder !== 'undefined' && typeof this.recCanvas.captureStream === 'function';
  }

  isRecording(): boolean {
    return this.recorder !== null;
  }

  getElapsedSec(): number {
    return this.recorder ? (performance.now() - this.startTs) / 1000 : 0;
  }

  start(
    glCanvas: HTMLCanvasElement,
    watermarkText: string,
    audioStream: MediaStream | null,
    opts?: RecordStartOptions
  ): boolean {
    if (!this.isSupported() || this.recorder) return false;
    const aspect = opts?.aspectRatio ?? 'full';
    const quality = opts?.quality ?? '1080p60';
    const preset = QUALITY_PRESETS[quality] ?? QUALITY_PRESETS['1080p60'];
    this.activeAspect = aspect;
    this.activeStyle = opts?.renderStyle ?? 'anime';
    this.frameIntervalMs = 1000 / preset.fps;

    const crop = computeCropRect(glCanvas.width, glCanvas.height, aspect);
    const ratio = Math.min(1, preset.longSide / Math.max(2, crop.sw, crop.sh));
    this.recCanvas.width = Math.max(2, Math.round((crop.sw * ratio) / 2) * 2);
    this.recCanvas.height = Math.max(2, Math.round((crop.sh * ratio) / 2) * 2);
    // Resizing a canvas resets 2D context state — always re-apply high-quality resampling!
    this.recCtx.imageSmoothingEnabled = true;
    this.recCtx.imageSmoothingQuality = 'high';
    this.watermarkText = watermarkText;

    // Prefer frame-exact manual push (captureStream(0) + requestFrame) on browsers that support it
    // (Chrome / Edge / Android Chrome) so recorded frames match RAF 1:1 with zero timer drift or judder.
    let stream: MediaStream;
    this.manualFramePush = false;
    this.videoTrack = null;

    const protoHasRequestFrame =
      typeof (
        window as unknown as {
          CanvasCaptureMediaStreamTrack?: { prototype?: { requestFrame?: unknown } };
        }
      ).CanvasCaptureMediaStreamTrack?.prototype?.requestFrame === 'function';

    if (protoHasRequestFrame) {
      const candidateStream = this.recCanvas.captureStream(0);
      const track = candidateStream.getVideoTracks()[0] as ManualFrameVideoTrack | undefined;
      if (track && typeof track.requestFrame === 'function') {
        stream = candidateStream;
        this.videoTrack = track;
        this.manualFramePush = true;
      } else {
        candidateStream.getTracks().forEach((t) => t.stop());
        stream = this.recCanvas.captureStream(preset.fps);
      }
    } else {
      stream = this.recCanvas.captureStream(preset.fps);
    }

    const audio = audioStream?.getAudioTracks().find((t) => t.readyState === 'live');
    if (audio) stream.addTrack(audio.clone());
    const hasAudio = Boolean(audio);

    const release = () => {
      stream.getTracks().forEach((t) => t.stop());
      this.videoTrack = null;
      this.manualFramePush = false;
    };

    const recW = this.recCanvas.width;
    const recH = this.recCanvas.height;
    const recFps = preset.fps;
    const types = buildCodecCandidates(hasAudio);

    for (const mimeType of types) {
      if (mimeType && !MediaRecorder.isTypeSupported(mimeType)) continue;
      try {
        const options: MediaRecorderOptions = {
          videoBitsPerSecond: preset.videoBps,
          ...(hasAudio ? { audioBitsPerSecond: preset.audioBps } : {}),
          ...(mimeType ? { mimeType } : {}),
        };
        const recorder = new MediaRecorder(stream, options);
        const chunks: Blob[] = [];
        let failed = false;
        recorder.ondataavailable = (event) => {
          if (event.data?.size) chunks.push(event.data);
        };
        recorder.onerror = () => {
          failed = true;
        };
        recorder.start(1000);
        this.recorder = recorder;
        this.startTs = performance.now();
        this.nextFrame = 0;
        this.finished = new Promise((resolve) => {
          recorder.onstop = () => {
            const durationSec = this.getElapsedSec();
            this.recorder = null;
            this.finished = null;
            release();
            if (failed || !chunks.length) {
              this.onFailure?.();
              resolve(null);
              return;
            }
            const type = chunks[0].type || recorder.mimeType || mimeType || 'video/webm';
            const blob = new Blob(chunks, { type });
            resolve({
              blob,
              url: URL.createObjectURL(blob),
              mimeType: type,
              ext: type.includes('mp4') ? 'mp4' : 'webm',
              durationSec,
              width: recW,
              height: recH,
              fps: recFps,
            });
          };
        });
        return true;
      } catch {
        /* Some mobile hardware encoders reject a supported MIME at start — fall through cleanly. */
      }
    }
    release();
    return false;
  }

  needsFrame(): boolean {
    if (this.recorder?.state !== 'recording') return false;
    // Allow 2.5ms RAF jitter tolerance so a 60Hz display never skips frames at 60fps target!
    return performance.now() + 2.5 >= this.nextFrame;
  }

  pushFrame(
    cameraManager: CameraManager,
    glCanvas: HTMLCanvasElement,
    occlusionCanvas?: HTMLCanvasElement | null
  ): void {
    if (!this.needsFrame()) return;
    const now = performance.now();
    if (this.nextFrame <= 0 || now - this.nextFrame > this.frameIntervalMs * 2) {
      this.nextFrame = now + this.frameIntervalMs;
    } else {
      this.nextFrame += this.frameIntervalMs;
    }

    const compOpts: CompositeOptions = {
      occlusionCanvas,
      aspectRatio: this.activeAspect,
      renderStyle: this.activeStyle,
    };
    cameraManager.drawCompositeFrame(
      this.recCtx,
      this.recCanvas.width,
      this.recCanvas.height,
      glCanvas,
      this.watermarkText,
      compOpts
    );
    if (this.manualFramePush && this.videoTrack?.requestFrame) {
      this.videoTrack.requestFrame();
    }
  }

  stop(): Promise<RecordedClip | null> {
    if (this.recorder?.state === 'recording') this.recorder.stop();
    return this.finished ?? Promise.resolve(null);
  }
}
