import * as THREE from 'three';

export interface View {
  data: ImageData;
  pose: THREE.Matrix4;
}

export interface Table {
  plane: THREE.Plane;
  center: THREE.Vector3;
  radius: number;
}

// Search the reference image along the epipolar line. Use the two known camera
// poses to triangulate depth in the same map units as the WASM camera.
export function tablePoints(ref: View, cur: View, focal: number) {
  const { width: w, height: h, data: a } = cur.data;
  const b = ref.data.data;
  const relative = ref.pose.clone().invert().multiply(cur.pose);
  const o = new THREE.Vector3().setFromMatrixPosition(relative);
  const q = new THREE.Quaternion().setFromRotationMatrix(relative);
  const points: THREE.Vector3[] = [];
  const step = Math.max(16, Math.round(Math.min(w, h) / 10));
  const errors = new Float32Array(96);
  for (let y = (step / 2) | 0; y < h - 6; y += step) {
    for (let x = (step / 2) | 0; x < w - 6; x += step) {
      const k = (y * w + x) * 4 + 1;
      let lo = 255,
        hi = 0;
      for (let j = -4; j <= 4; j += 2)
        for (let i = -4; i <= 4; i += 2) {
          const v = a[k + 4 * (j * w + i)];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      if (hi - lo < 36) continue;
      const ray = new THREE.Vector3((x - w / 2) / focal, (h / 2 - y) / focal, -1);
      const d = ray.clone().applyQuaternion(q);
      if (d.z >= -0.5) continue;
      const u = -d.x / d.z,
        v = -d.y / d.z;
      const dx = o.x + u * o.z,
        dy = o.y + v * o.z;
      const len = Math.hypot(dx, dy);
      if (len < 0.001) continue;
      let best = Infinity,
        match = 0;
      errors.fill(Infinity);
      for (let s = 0; s < errors.length; s++) {
        const px = Math.round(w / 2 + focal * u + (s * dx) / len);
        const py = Math.round(h / 2 - focal * v - (s * dy) / len);
        if (px < 5 || py < 5 || px >= w - 5 || py >= h - 5) continue;
        const m = (py * w + px) * 4 + 1;
        let cost = 0;
        for (let j = -4; j <= 4; j += 2)
          for (let i = -4; i <= 4; i += 2) {
            const p = 4 * (j * w + i);
            cost += Math.abs(a[k + p] - b[m + p]);
          }
        errors[s] = cost;
        if (cost < best) {
          best = cost;
          match = s;
        }
      }
      if (match < 6 || match >= errors.length - 1 || best > 25 * 22) continue;
      if (errors.some((e, i) => Math.abs(i - match) > 3 && e <= best * 1.25 + 30)) continue;
      const depth = -((focal * len) / match + o.z) / d.z;
      if (depth > 0.05 && depth < 200) points.push(ray.multiplyScalar(depth).applyMatrix4(cur.pose));
    }
  }
  return points;
}

// Fit a dominant plane to spatially distributed features. Alva's findPlane()
// can return a degenerate orientation, so only use measured correspondences.
export function fitTable(points: THREE.Vector3[], eye: THREE.Vector3): Table | null {
  if (points.length < 12) return null;
  const candidate = new THREE.Plane();
  let best: THREE.Vector3[] = [];
  let seed = 13;
  const pick = () => points[((seed = Math.imul(seed, 16807) >>> 0) >>> 8) % points.length];
  for (let i = 0; i < 120; i++) {
    const a = pick(),
      b = pick(),
      c = pick();
    candidate.setFromCoplanarPoints(a, b, c);
    const range = a.distanceTo(eye);
    if (Math.abs(candidate.distanceToPoint(eye)) < range * 0.22) continue;
    const inliers = points.filter((p) => Math.abs(candidate.distanceToPoint(p)) < 0.027 * p.distanceTo(eye));
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < Math.max(10, points.length * 0.45)) return null;
  const center = new THREE.Vector3();
  for (const p of best) center.addScaledVector(p, 1 / best.length);
  // Solve for the normal using the largest principal minor of the covariance.
  const xx = new THREE.Vector3(),
    yy = new THREE.Vector3(),
    zz = new THREE.Vector3();
  for (const p of best) {
    const d = p.clone().sub(center);
    xx.addScaledVector(d, d.x);
    yy.addScaledVector(d, d.y);
    zz.addScaledVector(d, d.z);
  }
  const axes = [xx.clone().cross(yy), yy.clone().cross(zz), zz.clone().cross(xx)];
  const normal = axes.sort((a, b) => b.lengthSq() - a.lengthSq())[0];
  const depth = eye.distanceTo(center);
  if (normal.length() < 0.00004 * best.length ** 2 * depth ** 4) return null;
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), center);
  if (plane.distanceToPoint(eye) < 0) plane.negate();
  if (plane.distanceToPoint(eye) < 0.22 * depth) return null;
  const radius = Math.sqrt((xx.x + yy.y + zz.z) / best.length) * 1.55;
  return { plane, center, radius };
}

export function intersectTable(table: Table, camera: THREE.PerspectiveCamera, x = 0, y = 0) {
  const raycaster = new THREE.Raycaster();
  camera.updateMatrixWorld();
  raycaster.setFromCamera(new THREE.Vector2(x, y), camera);
  const ray = raycaster.ray;
  if (ray.direction.dot(table.plane.normal) >= -0.18) return null;
  const hit = ray.intersectPlane(table.plane, new THREE.Vector3());
  return hit && hit.distanceTo(table.center) < table.radius ? hit : null;
}
