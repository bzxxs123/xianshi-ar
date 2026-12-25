import * as THREE from 'three';
import type { MindArSurface } from '../types';
import { VisualMap, setCameraPose } from './alvaTracker.ts';
import {
  applyPlacement,
  captureRect,
  CardRegistration,
  focalPixels,
  projectVideo,
  type Placement,
} from './arGeometry.ts';

type Transform = number[][];
interface MindArControllerInstance {
  projectionTransform: number[][];
  cropDetector: { detect: (input: unknown) => unknown; detectMoving: (input: unknown) => unknown };
  addImageTargetsFromBuffer(buffer: ArrayBuffer): { dimensions: Array<[number, number]> };
  dummyRun(frame: HTMLCanvasElement): void;
  detect(frame: HTMLCanvasElement): Promise<{ featurePoints: unknown }>;
  match(points: unknown, index: number): Promise<{ modelViewTransform: Transform | null }>;
  track(frame: HTMLCanvasElement, pose: Transform, index: number): Promise<unknown>;
  trackUpdate(pose: Transform, points: unknown): Promise<Transform | null>;
  getWorldMatrix(pose: Transform, index: number): number[];
  dispose(): void;
  worker: Worker;
}

interface MindArCompilerInstance {
  compileImageTargets: (
    images: HTMLImageElement[],
    progressCallback?: (progress: number) => void
  ) => Promise<unknown>;
  exportData: () => Promise<ArrayBuffer>;
}

interface MindArModule {
  Controller: new (opts: Record<string, unknown>) => MindArControllerInstance;
  Compiler: new () => MindArCompilerInstance;
}

export interface MindArCallbacks {
  onStatus: (text: string) => void;
  onTargetState: (found: boolean) => void;
}

/**
 * Estimates visual corner/edge richness of an ImageData patch (0..100).
 * Solid desks/mousepads score < 6; patterned cards/books/summon-card score > 20.
 */
function measureVisualRichness(ctx: CanvasRenderingContext2D, w: number, h: number): number {
  const data = ctx.getImageData(0, 0, w, h).data;
  let edgeSum = 0;
  let count = 0;
  for (let y = 2; y < h - 2; y += 4) {
    for (let x = 2; x < w - 2; x += 4) {
      const i = (y * w + x) * 4;
      const ir = (y * w + (x + 2)) * 4;
      const id = ((y + 2) * w + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const lumR = 0.299 * data[ir] + 0.587 * data[ir + 1] + 0.114 * data[ir + 2];
      const lumD = 0.299 * data[id] + 0.587 * data[id + 1] + 0.114 * data[id + 2];
      edgeSum += Math.abs(lum - lumR) + Math.abs(lum - lumD);
      count++;
    }
  }
  return count > 0 ? edgeSum / count : 0;
}

export class MindArTracker {
  private modulePromise: Promise<MindArModule> | null = null;
  private controller: MindArControllerInstance | null = null;
  private defaultTarget: ArrayBuffer | null = null;
  private customTarget: ArrayBuffer | null = null;
  private surface: MindArSurface = 'flat';
  private scale = 1;
  private yaw = 0;
  private camera: THREE.PerspectiveCamera;
  private stage: THREE.Group;
  private video: HTMLVideoElement;
  private callbacks: MindArCallbacks;
  private map: VisualMap;
  private registration = new CardRegistration();
  private fixed: Placement | null = null;
  private direct: Placement | null = null;
  private frame = document.createElement('canvas');
  private ctx = this.frame.getContext('2d')!;
  private generation = 0;
  private busy = false;
  private stamp = -1;
  private lastSeen = 0;
  private lastMessage = '';
  private previous: Transform | null = null;
  private width = 420;
  private matches = 0;
  private mapping = false;

  constructor(
    video: HTMLVideoElement,
    camera: THREE.PerspectiveCamera,
    stage: THREE.Group,
    callbacks: MindArCallbacks
  ) {
    this.video = video;
    this.camera = camera;
    this.stage = stage;
    this.callbacks = callbacks;
    this.map = new VisualMap(video);
  }

  private report(message: string) {
    if (message === this.lastMessage) return;
    this.lastMessage = message;
    this.callbacks.onStatus(message);
  }

  setSurface(surface: MindArSurface) {
    this.surface = surface;
    this.renderCard();
  }

  setUserTransform(scale: number, yaw: number) {
    this.scale = scale;
    this.yaw = yaw;
    this.renderCard();
  }

  private renderCard() {
    const card = this.fixed ?? this.direct;
    if (!card) return;
    const position = card.position.clone(),
      rotation = card.rotation.clone();
    if (this.surface === 'flat') {
      rotation.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
    } else {
      position.add(new THREE.Vector3(0, -0.44, 0.04).multiplyScalar(card.scale).applyQuaternion(rotation));
    }
    applyPlacement(this.stage, { position, rotation, scale: card.scale * 0.52 }, this.scale, this.yaw);
  }

  private async loadModule(): Promise<MindArModule> {
    if (!this.modulePromise) {
      const url = new URL('./vendor/mindar/mindar-image.prod.js', window.location.href).href;
      this.modulePromise = import(/* @vite-ignore */ url) as Promise<MindArModule>;
    }
    return this.modulePromise;
  }

  private async compile(img: HTMLImageElement, id: number) {
    const mod = await this.loadModule();
    const compiler = new mod.Compiler();
    await compiler.compileImageTargets([img], (progress) => {
      if (id === this.generation) this.report('正在编译锚点 ' + Math.round(progress) + '%');
    });
    return compiler.exportData();
  }

  private async target(id: number) {
    if (this.customTarget) return this.customTarget;
    if (this.defaultTarget) return this.defaultTarget;
    try {
      const response = await fetch('./targets/summon-card.mind');
      if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
        return (this.defaultTarget = await response.arrayBuffer());
      }
    } catch {
      /* allow deployments containing only the PNG */
    }
    const source = new Image();
    source.src = './targets/summon-card.png';
    await source.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 420;
    canvas.getContext('2d')!.drawImage(source, 0, 0, 420, 420);
    const img = new Image();
    img.src = canvas.toDataURL();
    await img.decode();
    if (id !== this.generation) return null;
    return (this.defaultTarget = await this.compile(img, id));
  }

  async start(keepTarget = false) {
    this.stop();
    const id = this.generation;
    if (!keepTarget) this.customTarget = null;
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2) throw new Error('请先开启摄像头');
    this.stage.visible = false;
    this.callbacks.onTargetState(false);
    this.report('正在准备图像追踪…');
    const [mod, buffer, mapping] = await Promise.all([
      this.loadModule(),
      this.target(id),
      this.map.start().then(
        () => true,
        () => false
      ),
    ]);
    if (id !== this.generation || !buffer) return;
    this.mapping = mapping;
    const ratio = Math.min(1, 768 / Math.max(v.videoWidth, v.videoHeight));
    const w = (this.frame.width = Math.round(v.videoWidth * ratio));
    const h = (this.frame.height = Math.round(v.videoHeight * ratio));
    const controller = new mod.Controller({ inputWidth: w, inputHeight: h, maxTrack: 1 });
    this.controller = controller;
    // Match MindAR's processVideo search pattern. detect() alone only scans
    // the central crop, missing distinctive features near the card edges.
    const detector = controller.cropDetector;
    detector.detect = detector.detectMoving.bind(detector);
    // Both the matching worker and tracker take the intrinsics at target setup.
    const f = focalPixels(w, h);
    controller.projectionTransform = [
      [f, 0, w / 2],
      [0, f, h / 2],
      [0, 0, 1],
    ];
    const { dimensions } = controller.addImageTargetsFromBuffer(buffer);
    this.width = dimensions[0][0];
    this.syncCameraProjection();
    this.ctx.drawImage(v, 0, 0, w, h);
    controller.dummyRun(this.frame);
    this.report(this.customTarget ? '对准刚拍下的平面图案' : '将召唤阵放在桌上，对准卡片');
  }

  async captureCurrentViewAsTarget(rect: DOMRect) {
    const v = this.video;
    if (!this.controller || v.readyState < 2) throw new Error('请等待追踪器启动');
    const snap = document.createElement('canvas');
    snap.width = snap.height = 420;
    const ctx = snap.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(v, ...captureRect(v.videoWidth, v.videoHeight, rect), 0, 0, 420, 420);
    if (measureVisualRichness(ctx, 420, 420) < 7.5) throw new Error('图案太单调，请选有清晰纹理的平面卡片');
    const id = this.generation;
    const img = new Image();
    img.src = snap.toDataURL();
    await img.decode();
    if (id !== this.generation) return;
    const data = await this.compile(img, id);
    if (id !== this.generation) return;
    this.customTarget = data;
    await this.start(true);
  }

  syncCameraProjection() {
    if (!this.controller) return;
    const { width, height } = this.frame;
    projectVideo(this.camera, width, height, focalPixels(width, height));
  }

  private search() {
    this.direct = this.fixed = this.previous = null;
    this.registration.reset();
    this.matches = 0;
    this.stage.visible = false;
    this.callbacks.onTargetState(false);
    this.report('请重新对准原图案，缓慢左右平移');
  }

  update() {
    const controller = this.controller;
    if (!controller) return;
    const epoch = this.map.epoch;
    const newFrame = !this.mapping || this.map.poll();
    if (epoch !== this.map.epoch) this.search();
    const pose = this.map.view?.pose;
    if (pose && this.fixed) setCameraPose(this.camera, pose);
    else {
      this.camera.position.set(0, 0, 0);
      this.camera.quaternion.identity();
    }
    if (this.fixed) return;
    if (this.direct && performance.now() - this.lastSeen > 350) this.search();
    if (!newFrame || this.busy || this.video.readyState < 2 || this.video.currentTime === this.stamp) return;
    this.stamp = this.video.currentTime;
    this.ctx.drawImage(this.video, 0, 0, this.frame.width, this.frame.height);
    // Pair this exact video sample with its map pose, before the async worker runs.
    this.busy = true;
    const id = this.generation;
    void this.track(controller, pose, id, this.map.epoch)
      .catch(() => {
        if (id !== this.generation) return;
        this.search();
        this.report('图像追踪失败，请重扫');
      })
      .finally(() => {
        if (id === this.generation) this.busy = false;
      });
  }

  private async track(
    controller: MindArControllerInstance,
    pose: THREE.Matrix4 | undefined,
    id: number,
    epoch: number
  ) {
    let transform = this.previous;
    if (transform) {
      const points = await controller.track(this.frame, transform, 0);
      if (id !== this.generation) return;
      transform = await controller.trackUpdate(transform, points);
    } else {
      const { featurePoints } = await controller.detect(this.frame);
      if (id !== this.generation) return;
      transform = (await controller.match(featurePoints, 0)).modelViewTransform;
    }
    if (id !== this.generation || epoch !== this.map.epoch) return;
    this.previous = transform;
    if (!transform) {
      this.matches = 0;
      if (this.direct && performance.now() - this.lastSeen > 130) this.search();
      return;
    }
    const matrix = new THREE.Matrix4().fromArray(controller.getWorldMatrix(transform, 0));
    matrix.multiply(new THREE.Matrix4().makeTranslation(this.width / 2, this.width / 2, 0));
    const t = new THREE.Vector3().setFromMatrixPosition(matrix).divideScalar(this.width);
    if (!matrix.elements.every(Number.isFinite) || t.z >= 0 || ++this.matches < 2) return;
    matrix.setPosition(t);
    const q = new THREE.Quaternion().setFromRotationMatrix(matrix).normalize();
    this.lastSeen = performance.now();
    // Before registration render in card units relative to the current camera.
    this.direct = { position: t, rotation: q, scale: 1 };
    if (pose) {
      this.fixed = this.registration.observe(pose, matrix);
      if (this.fixed) setCameraPose(this.camera, this.map.view!.pose);
    }
    this.renderCard();
    this.callbacks.onTargetState(true);
    this.report(
      this.fixed
        ? '已固定在桌面 · 保持环境可见，可移开镜头绕看'
        : this.mapping
          ? '已识别 · 保持卡片不动，缓慢左右平移建立空间位置'
          : '仅图像追踪 · 请保持卡片可见'
    );
  }

  stop() {
    this.generation++;
    this.controller?.dispose();
    this.controller?.worker.terminate();
    this.controller = null;
    this.map.stop();
    this.registration.reset();
    this.fixed = this.direct = this.previous = null;
    this.matches = 0;
    this.lastMessage = '';
    this.stamp = -1;
    this.busy = false;
    this.stage.visible = false;
  }
}
