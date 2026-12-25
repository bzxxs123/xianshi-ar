import * as THREE from 'three';
import { focalPixels } from './arGeometry.ts';
import { fitTable, tablePoints, type Table, type View } from './tablePlane.ts';

interface Engine {
  intrinsics: { fy: number };
  findCameraPose(frame: ImageData): Float32Array | null;
  reset(): void;
}

export interface Estimate {
  pose: number[] | null;
  table?: { center: number[]; normal: number[]; radius: number };
}

export type SolverRequest =
  | { type: 'init'; url: string; w: number; h: number }
  | { type: 'reset' }
  | { type: 'frame'; epoch: number; frame: ImageData | VideoFrame; time: number };

export type SolverReply =
  | { type: 'ready'; focal: number; acceptsVideo: boolean }
  | { type: 'error'; message: string }
  | { type: 'retry-pixels' }
  | { type: 'result'; epoch: number; result: Estimate };

// Shared implementation for the worker, the synchronous fallback, and the
// camera-only map paired with MindAR. Never move WASM heap views across frames.
export class SlamSolver {
  private engine!: Engine;
  private reference: View | null = null;
  private candidate: Table | null = null;
  private lastFit = 0;
  private fitted = false;

  async start(url: string, w: number, h: number) {
    const { AlvaAR } = await import(/* @vite-ignore */ url);
    const lens = w > h ? (65 * h) / w : THREE.MathUtils.radToDeg(2 * Math.atan(w / 2 / focalPixels(w, h)));
    this.engine = await AlvaAR.Initialize(w, h, lens);
    return this.engine.intrinsics.fy;
  }

  private clearTable() {
    this.reference = this.candidate = null;
    this.lastFit = 0;
    this.fitted = false;
  }

  reset() {
    this.engine.reset();
    this.clearTable();
  }

  solve(data: ImageData, now: number, scan: boolean): Estimate {
    const raw = this.engine.findCameraPose(data);
    if (!raw || !raw.every(Number.isFinite)) {
      this.clearTable();
      return { pose: null };
    }
    const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(raw));
    rotation.x *= -1;
    const pose = new THREE.Matrix4().makeRotationFromQuaternion(rotation.normalize());
    pose.setPosition(raw[12], -raw[13], -raw[14]);
    const estimate: Estimate = { pose: pose.elements };
    if (!scan || this.fitted) return estimate;
    const view = { data, pose };
    if (!this.reference) {
      this.reference = view;
      return estimate;
    }
    const eye = new THREE.Vector3().setFromMatrixPosition(pose);
    const baseline = new THREE.Vector3().setFromMatrixPosition(this.reference.pose).distanceTo(eye);
    if (baseline <= 0.22 || now - this.lastFit <= 90) return estimate;
    this.lastFit = now;
    const table = fitTable(tablePoints(this.reference, view, this.engine.intrinsics.fy), eye);
    this.reference = view;
    if (!table) return estimate;
    const old = this.candidate;
    this.candidate = table;
    if (
      old &&
      old.plane.normal.dot(table.plane.normal) > 0.97 &&
      Math.abs(old.plane.distanceToPoint(table.center)) < 0.06 * eye.distanceTo(table.center)
    ) {
      this.fitted = true;
      estimate.table = {
        center: table.center.lerp(old.center, 0.5).toArray(),
        normal: table.plane.normal.add(old.plane.normal).normalize().toArray(),
        radius: table.radius,
      };
    }
    return estimate;
  }
}
