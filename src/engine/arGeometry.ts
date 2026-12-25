import * as THREE from 'three';

export const up = new THREE.Vector3(0, 1, 0);

// A single pinhole model for both trackers. getUserMedia rarely exposes intrinsics.
// Use the long edge so rotating the phone doesn't change the estimated lens.
export function focalPixels(w: number, h: number) {
  return Math.max(w, h) / (2 * Math.tan(THREE.MathUtils.degToRad(65 / 2)));
}

export function projectVideo(camera: THREE.PerspectiveCamera, w: number, h: number, focal: number) {
  const sw = window.innerWidth,
    sh = Math.max(1, window.innerHeight);
  const cover = Math.max(sw / w, sh / h);
  camera.aspect = sw / sh;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(sh / (2 * focal * cover)));
  camera.near = 0.01;
  camera.far = 500;
  camera.updateProjectionMatrix();
}

export function captureRect(vw: number, vh: number, rect: DOMRect) {
  const cover = Math.max(window.innerWidth / vw, window.innerHeight / vh);
  const x = (rect.left - window.innerWidth / 2) / cover + vw / 2;
  const y = (rect.top - window.innerHeight / 2) / cover + vh / 2;
  return [x, y, rect.width / cover, rect.height / cover] as const;
}

// Local +Y is the table normal, +Z faces the viewer at placement time only.
export function facing(normal: THREE.Vector3, toward: THREE.Vector3) {
  const z = toward.clone().projectOnPlane(normal);
  if (z.lengthSq() < 1e-6) {
    z.set(0, 0, 1).projectOnPlane(normal);
    if (z.lengthSq() < 1e-6) z.set(1, 0, 0).projectOnPlane(normal);
  }
  z.normalize();
  const x = new THREE.Vector3().crossVectors(normal, z);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, normal, z));
}

export interface Placement {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
  scale: number;
}

export function applyPlacement(stage: THREE.Group, base: Placement, scale: number, yaw: number) {
  stage.position.copy(base.position);
  stage.quaternion.copy(base.rotation);
  stage.rotateY(THREE.MathUtils.degToRad(yaw));
  stage.scale.setScalar(base.scale * scale);
  stage.visible = true;
}

export function makeReticle() {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.88, 1, 64).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x60ffcb, side: THREE.DoubleSide })
  );
  ring.visible = false;
  return ring;
}

interface Sample {
  origin: THREE.Vector3;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
}

// MindAR measures in card widths. Monocular SLAM uses arbitrary map units.
// Solve C_i + s * R_i * t_i = P across simultaneous observations.
// Pure rotation or an independently moving card must never establish a lock.
export class CardRegistration {
  private samples: Sample[] = [];

  reset() {
    this.samples.length = 0;
  }

  observe(worldFromCamera: THREE.Matrix4, cameraFromCard: THREE.Matrix4): Placement | null {
    const view = new THREE.Quaternion().setFromRotationMatrix(worldFromCamera);
    const offset = new THREE.Vector3().setFromMatrixPosition(cameraFromCard).applyQuaternion(view);
    const rotation = new THREE.Quaternion()
      .setFromRotationMatrix(cameraFromCard)
      .premultiply(view)
      .normalize();
    const origin = new THREE.Vector3().setFromMatrixPosition(worldFromCamera);
    const samples = this.samples;
    if (samples.length && samples[0].rotation.angleTo(rotation) > 0.24) this.reset();
    samples.push({ origin, offset, rotation });
    if (samples.length > 28) samples.shift();
    if (samples.length < 5) return null;
    const meanC = new THREE.Vector3(),
      meanT = new THREE.Vector3();
    for (const a of samples) {
      meanC.addScaledVector(a.origin, 1 / samples.length);
      meanT.addScaledVector(a.offset, 1 / samples.length);
    }
    let dot = 0,
      sum = 0,
      spread = 0;
    for (const a of samples) {
      const dc = a.origin.clone().sub(meanC),
        dt = a.offset.clone().sub(meanT);
      dot -= dc.dot(dt);
      sum += dt.lengthSq();
      spread += dc.lengthSq();
    }
    const scale = dot / sum;
    if (!(scale > 0 && scale < 100) || spread < 0.0001 || sum / samples.length < 0.0064) return null;
    const position = meanC.addScaledVector(meanT, scale);
    const q = samples[0].rotation.clone();
    let error = 0;
    for (const [i, a] of samples.entries()) {
      error += a.origin.clone().addScaledVector(a.offset, scale).distanceToSquared(position);
      q.slerp(a.rotation, 1 / (i + 1));
    }
    if (error > spread * 0.08 || error > scale * scale * samples.length * 0.004) return null;
    return { position, rotation: q, scale };
  }
}
