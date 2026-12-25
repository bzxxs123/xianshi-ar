import * as THREE from 'three';
import type { FreeGestureAction, MindArSurface, TrackingMode } from '../types';
import { MindArTracker } from './mindarTracker';
import { AlvaTracker } from './alvaTracker';

export interface TrackingCallbacks {
  onTransformChange: () => void;
  onTapCanvas: (clientX: number, clientY: number) => void;
  onDoubleTapCanvas: (clientX: number, clientY: number) => void;
  onPointerLook: (nx: number, ny: number) => void;
  onToast: (msg: string) => void;
  onStatusText: (text: string) => void;
  onPlacementReady: (ready: boolean) => void;
  onScanFrameVisible: (visible: boolean) => void;
  onModeFallback: (mode: TrackingMode) => void;
}

interface ActivePointer {
  id: number;
  x: number;
  y: number;
}

// W3C DeviceOrientation -> Three.js upright camera quaternion constants
const _zAxis = new THREE.Vector3(0, 0, 1);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _qNegHalfPiX = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
const _gyroEuler = new THREE.Euler();
const _gyroQuat = new THREE.Quaternion();
const _qScreen = new THREE.Quaternion();
const _fwdVec = new THREE.Vector3();

export class TrackingController {
  private canvas: HTMLCanvasElement;
  private camera: THREE.PerspectiveCamera;
  private stageAnchor: THREE.Group;
  private callbacks: TrackingCallbacks;

  public readonly mindar: MindArTracker;
  public readonly alva: AlvaTracker;

  private transition = 0;
  private mode: TrackingMode = 'free';
  private freeAction: FreeGestureAction = 'move';
  private transformLocked = false;

  // User placement state in free/gyro mode
  public posX = 0;
  public posY = -0.68;
  public posZ = -3.32;
  public scale = 1.0;
  public yawDeg = 0;

  // Pointer gesture tracking
  private pointers = new Map<number, ActivePointer>();
  private downPos = { x: 0, y: 0, time: 0 };
  private lastTap = { x: 0, y: 0, time: 0 };
  private isDragging = false;
  private prevPinchDist = 0;
  private prevPinchAngle = 0;

  // W3C Quaternion Gyroscope 3DoF tracking (zero gimbal lock upright!)
  private gyroActive = false;
  private gyroHasOrigin = false;
  private gyroOriginYawInv = new THREE.Quaternion();
  private targetCameraQuat = new THREE.Quaternion();
  private boundOrientationHandler: (e: DeviceOrientationEvent) => void;

  constructor(
    canvas: HTMLCanvasElement,
    video: HTMLVideoElement,
    camera: THREE.PerspectiveCamera,
    stageAnchor: THREE.Group,
    callbacks: TrackingCallbacks
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.stageAnchor = stageAnchor;
    this.callbacks = callbacks;

    this.mindar = new MindArTracker(video, camera, stageAnchor, {
      onStatus: (text) => this.callbacks.onStatusText(text),
      onTargetState: (found) => {
        this.callbacks.onScanFrameVisible(this.mode === 'mindar' && !found);
      },
    });

    this.alva = new AlvaTracker(video, camera, stageAnchor, (message, ready) => {
      this.callbacks.onStatusText(message);
      this.callbacks.onPlacementReady(ready);
    });

    this.boundOrientationHandler = this.handleOrientation.bind(this);
    this.bindPointerEvents();
    this.applyAnchorTransform();
  }

  getMode(): TrackingMode {
    return this.mode;
  }

  getFreeAction(): FreeGestureAction {
    return this.freeAction;
  }

  setFreeAction(action: FreeGestureAction): void {
    this.freeAction = action;
  }

  setTransformLocked(locked: boolean): void {
    this.transformLocked = locked;
  }

  isTransformLocked(): boolean {
    return this.transformLocked;
  }

  setMindArSurface(surface: MindArSurface): void {
    this.mindar.setSurface(surface);
  }

  recenterGyro(): void {
    this.gyroHasOrigin = false;
    this.callbacks.onToast('已重新居中到当前朝向');
  }

  resetPlacement(): void {
    this.posX = 0;
    this.posY = -0.68;
    this.posZ = -3.32;
    this.scale = 1.0;
    this.yawDeg = 0;
    this.gyroHasOrigin = false;
    this.mindar.setUserTransform(this.scale, this.yawDeg);
    this.alva.setUserTransform(this.scale, this.yawDeg);
    if (this.mode === 'free' || this.mode === 'gyro') {
      this.applyAnchorTransform();
    }
    this.callbacks.onTransformChange();
  }

  setYawDeg(deg: number): void {
    this.yawDeg = THREE.MathUtils.clamp(deg, -180, 180);
    this.mindar.setUserTransform(this.scale, this.yawDeg);
    this.alva.setUserTransform(this.scale, this.yawDeg);
    if (this.mode === 'free' || this.mode === 'gyro') {
      this.applyAnchorTransform();
    }
  }

  setScale(scale: number): void {
    this.scale = THREE.MathUtils.clamp(scale, 0.35, 2.2);
    this.mindar.setUserTransform(this.scale, this.yawDeg);
    this.alva.setUserTransform(this.scale, this.yawDeg);
    if (this.mode === 'free' || this.mode === 'gyro') {
      this.applyAnchorTransform();
    }
  }

  onResize(): void {
    if (this.mode === 'mindar') {
      this.mindar.syncCameraProjection();
    } else if (this.mode === 'alva') {
      this.alva.syncCameraProjection();
    }
  }

  async setMode(next: TrackingMode, restart = false): Promise<void> {
    if (!restart && next === this.mode) return;
    const id = ++this.transition;

    // Cleanly stop previous tracker
    if (this.mode === 'gyro') this.stopGyro();
    if (this.mode === 'mindar') this.mindar.stop();
    if (this.mode === 'alva') this.alva.stop();
    this.callbacks.onScanFrameVisible(false);

    // Reset camera cleanly between modes
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.identity();
    this.camera.fov = 48;
    this.camera.near = 0.05;
    this.camera.far = 60;
    this.camera.updateProjectionMatrix();
    this.stageAnchor.visible = next === 'free';
    this.callbacks.onPlacementReady(false);

    if (next === 'free') {
      this.mode = 'free';
      this.applyAnchorTransform();
      this.callbacks.onStatusText('');
      return;
    }

    if (next === 'gyro') {
      this.mode = 'gyro';
      this.applyAnchorTransform();
      const ok = await this.startGyro(id);
      if (id !== this.transition) return;
      if (ok) {
        this.mode = 'gyro';
        this.applyAnchorTransform();
        this.callbacks.onStatusText('陀螺仪已锁定方位：原地转动手机环视，角色将停留在原方向');
      } else {
        this.mode = 'free';
        this.applyAnchorTransform();
        this.callbacks.onModeFallback('free');
        this.callbacks.onToast('当前设备未授权陀螺仪，已切回自由摆拍');
      }
      return;
    }

    if (next === 'mindar') {
      this.mode = 'mindar';
      this.callbacks.onScanFrameVisible(true);
      this.mindar.setUserTransform(this.scale, this.yawDeg);
      try {
        await this.mindar.start(restart);
      } catch (err) {
        if (id !== this.transition) return;
        this.mindar.stop();
        this.callbacks.onScanFrameVisible(false);
        this.mode = 'free';
        this.applyAnchorTransform();
        this.callbacks.onModeFallback('free');
        this.callbacks.onToast(err instanceof Error ? err.message : '扫图 6DoF 启动失败');
      }
      return;
    }

    if (next === 'alva') {
      this.mode = 'alva';
      this.alva.setUserTransform(this.scale, this.yawDeg);
      try {
        await this.alva.start();
      } catch (err) {
        if (id !== this.transition) return;
        this.alva.stop();
        this.mode = 'free';
        this.applyAnchorTransform();
        this.callbacks.onModeFallback('free');
        this.callbacks.onToast(err instanceof Error ? err.message : '无纸 SLAM 启动失败');
      }
    }
  }

  private async startGyro(id: number): Promise<boolean> {
    if (typeof DeviceOrientationEvent === 'undefined') return false;

    const req = (
      DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      }
    ).requestPermission;

    if (typeof req === 'function') {
      try {
        const res = await req();
        if (res !== 'granted') return false;
      } catch {
        return false;
      }
    }

    if (id !== this.transition) return false;
    this.gyroHasOrigin = false;
    this.gyroActive = true;
    window.addEventListener('deviceorientation', this.boundOrientationHandler, true);
    return true;
  }

  private stopGyro(): void {
    this.gyroActive = false;
    this.gyroHasOrigin = false;
    window.removeEventListener('deviceorientation', this.boundOrientationHandler, true);
    this.targetCameraQuat.identity();
  }

  private handleOrientation(e: DeviceOrientationEvent): void {
    if (!this.gyroActive || e.alpha === null || e.beta === null) return;

    const alpha = THREE.MathUtils.degToRad(e.alpha);
    const beta = THREE.MathUtils.degToRad(e.beta);
    const gamma = THREE.MathUtils.degToRad(e.gamma ?? 0);
    const screenAngle =
      screen.orientation?.angle ??
      (window as unknown as { orientation?: number }).orientation ??
      0;
    const orient = THREE.MathUtils.degToRad(screenAngle);

    // Textbook W3C DeviceOrientation -> Three.js camera quaternion (no gimbal lock at beta = 90°)
    _gyroEuler.set(beta, alpha, -gamma, 'YXZ');
    _gyroQuat.setFromEuler(_gyroEuler);
    _gyroQuat.multiply(_qNegHalfPiX);
    _qScreen.setFromAxisAngle(_zAxis, -orient);
    _gyroQuat.multiply(_qScreen);

    if (!this.gyroHasOrigin) {
      // Extract ONLY horizontal azimuth so character spawns directly ahead while horizon stays gravity-level
      _fwdVec.set(0, 0, -1).applyQuaternion(_gyroQuat);
      const yaw0 = Math.atan2(-_fwdVec.x, -_fwdVec.z);
      this.gyroOriginYawInv.setFromAxisAngle(_yAxis, -yaw0);
      this.gyroHasOrigin = true;

      // Also match initial pitch elevation subtly so looking slightly down spawns her right in view
      const pitchY = THREE.MathUtils.clamp(_fwdVec.y * Math.abs(this.posZ), -1.1, 0.8);
      this.posX = 0;
      this.posY = pitchY - 0.72;
      this.applyAnchorTransform();
    }

    this.targetCameraQuat.copy(this.gyroOriginYawInv).multiply(_gyroQuat);
  }

  update(dt: number): void {
    if (this.mode === 'gyro') {
      this.camera.quaternion.slerp(this.targetCameraQuat, 1 - Math.exp(-Math.min(dt, 0.05) * 14));
    } else if (this.mode === 'free') {
      this.camera.quaternion.slerp(new THREE.Quaternion(), 1 - Math.exp(-Math.min(dt, 0.05) * 12));
    } else if (this.mode === 'alva') {
      this.alva.update();
    } else if (this.mode === 'mindar') {
      this.mindar.update();
    }
  }

  placeAtScreenPoint(clientX: number, clientY: number): void {
    if (this.mode !== 'free' || this.transformLocked) return;
    const ndcX = (clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ndcY = -(clientY / Math.max(1, window.innerHeight)) * 2 + 1;
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * Math.abs(this.posZ);
    const halfW = halfH * this.camera.aspect;
    this.posX = THREE.MathUtils.clamp(ndcX * halfW, -1.8, 1.8);
    // Offset down so feet land near the double-tapped point
    this.posY = THREE.MathUtils.clamp(ndcY * halfH - 0.15, -1.75, 0.7);
    this.applyAnchorTransform();
    this.callbacks.onTransformChange();
  }

  applyAnchorTransform(): void {
    if (this.mode === 'mindar' || this.mode === 'alva') return;
    this.stageAnchor.visible = true;
    this.stageAnchor.position.set(this.posX, this.posY, this.posZ);
    this.stageAnchor.rotation.set(0, THREE.MathUtils.degToRad(this.yawDeg), 0);
    this.stageAnchor.scale.setScalar(this.scale);
  }

  private bindPointerEvents(): void {
    const el = this.canvas;

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY });

      if (this.pointers.size === 1) {
        this.downPos = { x: e.clientX, y: e.clientY, time: performance.now() };
        this.isDragging = false;
      } else if (this.pointers.size === 2 && !this.transformLocked) {
        const [a, b] = Array.from(this.pointers.values());
        this.prevPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
        this.prevPinchAngle = Math.atan2(b.y - a.y, b.x - a.x);
        this.isDragging = true;
      }
    });

    el.addEventListener('pointermove', (e) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      this.callbacks.onPointerLook(nx, ny);

      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;

      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (this.pointers.size === 1) {
        const moved = Math.hypot(e.clientX - this.downPos.x, e.clientY - this.downPos.y);
        if (moved > 7) this.isDragging = true;

        if (this.isDragging && !this.transformLocked) {
          const forceSpin =
            this.mode === 'mindar' ||
            this.mode === 'alva' ||
            this.freeAction === 'rotate' ||
            e.buttons === 2 ||
            e.shiftKey;

          if (forceSpin) {
            this.yawDeg = ((this.yawDeg + dx * 0.65 + 540) % 360) - 180;
            this.mindar.setUserTransform(this.scale, this.yawDeg);
            this.alva.setUserTransform(this.scale, this.yawDeg);
            if (this.mode === 'free' || this.mode === 'gyro') {
              this.applyAnchorTransform();
            }
          } else {
            const worldPerPx = (Math.abs(this.posZ) * 0.92) / Math.max(320, window.innerHeight);
            this.posX = THREE.MathUtils.clamp(this.posX + dx * worldPerPx, -1.8, 1.8);
            this.posY = THREE.MathUtils.clamp(this.posY - dy * worldPerPx, -1.75, 0.7);
            this.applyAnchorTransform();
          }
          this.callbacks.onTransformChange();
        }
      } else if (this.pointers.size === 2 && !this.transformLocked) {
        const [a, b] = Array.from(this.pointers.values());
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);

        if (this.prevPinchDist > 10) {
          const factor = dist / this.prevPinchDist;
          this.scale = THREE.MathUtils.clamp(this.scale * factor, 0.35, 2.2);
        }
        let dAngle = angle - this.prevPinchAngle;
        if (dAngle > Math.PI) dAngle -= Math.PI * 2;
        if (dAngle < -Math.PI) dAngle += Math.PI * 2;
        this.yawDeg = ((this.yawDeg + THREE.MathUtils.radToDeg(dAngle) * 1.1 + 540) % 360) - 180;

        this.prevPinchDist = dist;
        this.prevPinchAngle = angle;
        this.mindar.setUserTransform(this.scale, this.yawDeg);
        this.alva.setUserTransform(this.scale, this.yawDeg);
        if (this.mode === 'free' || this.mode === 'gyro') {
          this.applyAnchorTransform();
        }
        this.callbacks.onTransformChange();
      }
    });

    const handleUp = (e: PointerEvent) => {
      const wasSingle = this.pointers.size === 1;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) {
        this.prevPinchDist = 0;
      }

      if (wasSingle && !this.isDragging && performance.now() - this.downPos.time < 320) {
        const now = performance.now();
        const dtTap = now - this.lastTap.time;
        const distTap = Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y);
        if (dtTap < 310 && distTap < 42) {
          this.lastTap.time = 0;
          if (!this.transformLocked) {
            this.callbacks.onDoubleTapCanvas(e.clientX, e.clientY);
          }
        } else {
          this.lastTap = { x: e.clientX, y: e.clientY, time: now };
          this.callbacks.onTapCanvas(e.clientX, e.clientY);
        }
      }
    };

    el.addEventListener('pointerup', handleUp);
    el.addEventListener('pointercancel', e => {
      this.isDragging = true;
      handleUp(e);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.transformLocked) return;
        const factor = e.deltaY > 0 ? 0.93 : 1.07;
        this.scale = THREE.MathUtils.clamp(this.scale * factor, 0.35, 2.2);
        this.mindar.setUserTransform(this.scale, this.yawDeg);
        this.alva.setUserTransform(this.scale, this.yawDeg);
        if (this.mode === 'free' || this.mode === 'gyro') {
          this.applyAnchorTransform();
        }
        this.callbacks.onTransformChange();
      },
      { passive: false }
    );
  }
}
