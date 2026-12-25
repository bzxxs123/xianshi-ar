import * as THREE from 'three';
import { applyPlacement, facing, makeReticle, projectVideo, up, type Placement } from './arGeometry.ts';
import { intersectTable, type Table } from './tablePlane.ts';
import { SlamSolver, type Estimate, type SolverReply, type SolverRequest } from './slamSolver.ts';

export class VisualMap {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
  private solver: SlamSolver | null = null;
  private worker: Worker | null = null;
  private cancelInit?: () => void;
  private acceptsVideo = false;
  private video: HTMLVideoElement;
  private stamp = -1;
  private lastFrame = 0;
  private videoFrame = 0;
  private callback?: number;
  private id = 0;
  private onResult?: () => void;
  busy = false;
  epoch = 0;
  focal = 0;
  view: { pose: THREE.Matrix4 } | null = null;
  table: Table | null = null;
  width = 0;
  height = 0;

  constructor(video: HTMLVideoElement, onResult?: () => void) {
    this.video = video;
    this.onResult = onResult;
  }

  private startWorker(url: string, w: number, h: number, id: number) {
    const worker = new Worker(new URL('./slamWorker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      this.cancelInit = resolve;
      const fail = (error: Error) => {
        if (this.worker !== worker) return;
        worker.terminate();
        this.worker = null;
        this.busy = false;
        this.cancelInit = undefined;
        if (!ready) return reject(error);
        this.reset();
        this.onResult?.();
        void this.startLocal(url, w, h, id).catch((e) => console.warn('无法恢复 SLAM', e));
      };
      worker.onerror = (e) => fail(new Error(e.message));
      worker.onmessage = ({ data }: MessageEvent<SolverReply>) => {
        if (id !== this.id || this.worker !== worker) return;
        this.busy = false;
        if (data.type === 'error') return fail(new Error(data.message));
        if (data.type === 'ready') {
          this.focal = data.focal;
          this.acceptsVideo = data.acceptsVideo;
          this.cancelInit = undefined;
          ready = true;
          resolve();
        } else if (data.type === 'retry-pixels') {
          this.acceptsVideo = false;
        } else if (data.epoch === this.epoch) {
          this.accept(data.result);
          this.onResult?.();
        }
      };
      worker.postMessage({ type: 'init', url, w, h } satisfies SolverRequest);
    });
  }

  private async startLocal(url: string, w: number, h: number, id: number) {
    const solver = new SlamSolver();
    const focal = await solver.start(url, w, h);
    if (id !== this.id) return;
    this.solver = solver;
    this.focal = focal;
  }

  async start() {
    const id = ++this.id;
    const { video } = this;
    if (!video.videoWidth || video.readyState < 2) throw new Error('请先开启摄像头');
    const ratio = Math.min(1, 576 / Math.max(video.videoWidth, video.videoHeight));
    const w = (this.canvas.width = this.width = Math.round(video.videoWidth * ratio));
    const h = (this.canvas.height = this.height = Math.round(video.videoHeight * ratio));
    const url = new URL('./vendor/alva/alva_ar.js', location.href).href;
    // MindAR needs the map pose of its exact input frame before starting
    // its own asynchronous matcher. Only standalone SLAM runs off-thread.
    if (this.onResult && typeof Worker !== 'undefined') {
      try {
        await this.startWorker(url, w, h, id);
      } catch (error) {
        console.warn('使用主线程兼容模式', error);
      }
    }
    if (id !== this.id) return;
    if (!this.worker) await this.startLocal(url, w, h, id);
    if (id !== this.id) return;
    if (typeof video.requestVideoFrameCallback === 'function') {
      const next = () => {
        if (id !== this.id) return;
        this.videoFrame++;
        this.callback = video.requestVideoFrameCallback(next);
      };
      next();
    }
  }

  reset() {
    this.solver?.reset();
    if (!this.cancelInit) this.worker?.postMessage({ type: 'reset' } satisfies SolverRequest);
    this.epoch++;
    this.view = this.table = null;
    this.stamp = -1;
  }

  stop() {
    this.id++;
    if (this.callback !== undefined) this.video.cancelVideoFrameCallback(this.callback);
    this.callback = undefined;
    this.cancelInit?.();
    this.cancelInit = undefined;
    this.worker?.terminate();
    this.worker = null;
    this.solver = null;
    this.busy = false;
    this.reset();
  }

  private accept(result: Estimate) {
    if (!result.pose) {
      if (this.view) this.epoch++;
      this.view = this.table = null;
      return;
    }
    this.view = { pose: new THREE.Matrix4().fromArray(result.pose) };
    if (result.table) {
      const center = new THREE.Vector3().fromArray(result.table.center);
      const normal = new THREE.Vector3().fromArray(result.table.normal);
      this.table = {
        center,
        radius: result.table.radius,
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, center),
      };
    }
  }

  // One outstanding frame maximum. Skip stale input instead of building up latency.
  poll() {
    const v = this.video;
    if ((!this.worker && !this.solver) || this.busy) return false;
    const now = performance.now();
    const stamp = this.callback === undefined ? v.currentTime : this.videoFrame;
    if (v.readyState < 2 || stamp === this.stamp) {
      if (!this.view || now - this.lastFrame < 350) return false;
      this.reset();
      return true;
    }
    this.lastFrame = now;
    this.stamp = stamp;
    if (
      this.worker &&
      this.acceptsVideo &&
      typeof VideoFrame !== 'undefined' &&
      v instanceof HTMLVideoElement
    ) {
      let buffer: VideoFrame | undefined;
      try {
        buffer = new VideoFrame(v);
        this.worker.postMessage(
          { type: 'frame', epoch: this.epoch, frame: buffer, time: now } satisfies SolverRequest,
          [buffer]
        );
        this.busy = true;
        return false;
      } catch {
        buffer?.close();
        this.acceptsVideo = false;
      }
    }
    this.ctx.drawImage(v, 0, 0, this.width, this.height);
    const frame = this.ctx.getImageData(0, 0, this.width, this.height);
    if (this.worker) {
      this.worker.postMessage(
        { type: 'frame', epoch: this.epoch, frame, time: now } satisfies SolverRequest,
        [frame.data.buffer]
      );
      this.busy = true;
      return false;
    }
    this.accept(this.solver!.solve(frame, now, !!this.onResult));
    return true;
  }
}

export function setCameraPose(camera: THREE.PerspectiveCamera, pose: THREE.Matrix4) {
  camera.position.setFromMatrixPosition(pose);
  camera.quaternion.setFromRotationMatrix(pose);
  camera.updateMatrixWorld();
}

export class AlvaTracker {
  private map: VisualMap;
  private tracking = false;
  private table: Table | null = null;
  private base: Placement | null = null;
  private lastStatus = '';
  private scale = 1;
  private yaw = 0;
  private generation = 0;
  private running = false;
  private camera: THREE.PerspectiveCamera;
  private stage: THREE.Group;
  private status: (text: string, ready: boolean) => void;
  readonly ring = makeReticle();

  constructor(
    video: HTMLVideoElement,
    camera: THREE.PerspectiveCamera,
    stage: THREE.Group,
    status: (text: string, ready: boolean) => void
  ) {
    this.camera = camera;
    this.stage = stage;
    this.status = status;
    this.map = new VisualMap(video, () => this.receive());
    stage.parent!.add(this.ring);
  }

  private report(message: string, ready = false) {
    if (this.lastStatus === message) return;
    this.lastStatus = message;
    this.status(message, ready);
  }

  setUserTransform(scale: number, yaw: number) {
    this.scale = scale;
    this.yaw = yaw;
    if (this.running && this.base && this.map.view) applyPlacement(this.stage, this.base, scale, yaw);
  }

  async start() {
    this.stop();
    const id = this.generation;
    this.stage.visible = false;
    this.report('正在启动桌面追踪…');
    await this.map.start();
    if (id !== this.generation) return;
    this.running = true;
    this.syncCameraProjection();
    this.report('对准有纹理的桌面，保持角度，缓慢左右平移');
  }

  syncCameraProjection() {
    if (this.running) projectVideo(this.camera, this.map.width, this.map.height, this.map.focal);
  }

  private clear() {
    this.table = this.base = null;
    this.tracking = false;
    this.stage.visible = this.ring.visible = false;
  }

  reset() {
    if (!this.running) return;
    this.map.reset();
    this.clear();
    this.report('请沿桌面左右平移，重新扫描');
  }

  place(x = 0, y = 0): boolean {
    if (!this.running || !this.map.view || !this.table) return false;
    const position = intersectTable(this.table, this.camera, x, y);
    if (!position) return false;
    const toward = this.camera.position.clone().sub(position);
    this.base = {
      position,
      rotation: facing(this.table.plane.normal, toward),
      // Only set size on initial placement. The map is non-metric.
      scale: this.base?.scale ?? toward.length() * 0.24,
    };
    this.ring.visible = false;
    applyPlacement(this.stage, this.base, this.scale, this.yaw);
    this.report('已放置 · 可绕看，双击桌面可移位', true);
    return true;
  }

  isTracking(): boolean {
    return this.running && this.tracking;
  }

  hasPlane(): boolean {
    return this.running && this.table !== null;
  }

  isPlaced(): boolean {
    return this.running && this.base !== null;
  }

  update() {
    if (this.running && this.map.poll()) this.receive();
  }

  private receive() {
    if (!this.running) return;
    const view = this.map.view;
    if (!view) {
      if (this.tracking) {
        this.clear();
        this.report('空间追踪丢失 · 缓慢平移，重新扫描桌面');
      }
      return;
    }
    setCameraPose(this.camera, view.pose);
    if (this.base) return;
    if (!this.tracking) {
      this.tracking = true;
      this.report('继续左右平移，保持桌面在画面中央');
    }
    this.table = this.map.table;
    const eye = this.camera.position;
    if (!this.table) return;
    const hit = intersectTable(this.table, this.camera);
    this.ring.visible = !!hit;
    if (!hit) {
      this.report('请对准刚刚扫描的桌面，或重置后重新扫描');
      return;
    }
    this.ring.position.copy(hit);
    this.ring.quaternion.setFromUnitVectors(up, this.table.plane.normal);
    this.ring.scale.setScalar(hit.distanceTo(eye) * 0.09);
    this.report('已找到平面 · 对准桌面放置，或双击落脚点', true);
  }

  stop() {
    this.generation++;
    this.running = false;
    this.map.stop();
    this.lastStatus = '';
    this.clear();
  }
}
