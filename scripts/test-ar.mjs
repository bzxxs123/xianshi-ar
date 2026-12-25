import { NativeTable } from '../src/engine/nativeTable.ts';
import * as THREE from 'three';
import { AlvaTracker } from '../src/engine/alvaTracker.ts';
import assert from 'node:assert/strict';
import { CardRegistration, captureRect, focalPixels, projectVideo } from '../src/engine/arGeometry.ts';
global.window = { innerWidth: 390, innerHeight: 844 };
global.location = { href: new URL('../public/index.html', import.meta.url).href };
let frame;
global.document = {
  createElement: () => ({
    getContext: () => ({
      drawImage() {},
      getImageData() {
        return frame;
      },
    }),
  }),
};
const camera = new THREE.PerspectiveCamera(48, 390 / 844, 0.05, 60),
  stage = new THREE.Group();
new THREE.Scene().add(stage);
const v = { currentTime: 0, readyState: 4, videoWidth: 1080, videoHeight: 1920 };
const t = new AlvaTracker(v, camera, stage, () => {});
await t.start();
const { width, height, focal } = t.map;
assert.ok(Math.abs(focal - focalPixels(width, height)) < 1e-5);
for (const [w, h] of [
  [324, 576],
  [576, 324],
  [480, 480],
]) {
  const f = focalPixels(w, h);
  projectVideo(camera, w, h, f);
  const cover = Math.max(window.innerWidth / w, window.innerHeight / h);
  assert.ok(Math.abs((camera.projectionMatrix.elements[5] * window.innerHeight) / 2 - cover * f) < 1e-4);
}
t.syncCameraProjection();
const [x, y, w, h] = captureRect(1080, 1920, { left: 70, top: 297, width: 250, height: 250 });
assert.ok(Math.abs(x + w / 2 - 540) < 1e-5 && Math.abs(y + h / 2 - 960) < 1e-5 && w === h && w < 600);
const data = new Uint8ClampedArray(width * height * 4);
frame = { data, width, height };
let seed = 43;
function rand() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed >>> 24;
}
const background = new Uint8ClampedArray(height * 800);
for (let y = 0; y < height; y++)
  for (let x = 0; x < 800; x++)
    background[y * 800 + x] =
      x % 6 == 0 && y % 6 == 0 ? rand() : background[Math.floor(y / 6) * 6 * 800 + Math.floor(x / 6) * 6];
function draw(i) {
  for (let y = 0; y < height; y++) {
    const offset = i * (0.6 + 0.0035 * y);
    for (let x = 0; x < width; x++) {
      const h = y * 800 + x + Math.floor(offset);
      const k = 4 * (y * width + x);
      const f = offset % 1;
      data[k] =
        data[k + 1] =
        data[k + 2] =
          (background[h] * (1 - f) + background[h + 1] + background[h + 2] * f) / 2;
      data[k + 3] = 255;
    }
  }
}
let now = 0;
global.performance = { now: () => now };
function step() {
  v.currentTime += 1 / 30;
  now += 33;
  frame = { data: data.slice(), width, height };
  t.update();
}
step();
assert.equal(stage.visible, false);
assert.equal(t.place(), false);
let lock;
for (let i = 0; i < 95; i++) {
  draw(i);
  step();
  if (t.ring.visible && !lock) {
    assert.equal(t.place(-0.15, 0), true);
    const first = stage.position.clone();
    assert.equal(t.place(0.15, 0), true);
    assert.ok(stage.position.x > first.x);
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(stage.quaternion);
    assert.ok(normal.y > 0.58 && normal.z > 0.58, 'feet aligned with inclined plane');
    stage.updateMatrix();
    lock = stage.matrix.clone();
  }
  if (lock) {
    stage.updateMatrix();
    assert.ok(stage.matrix.equals(lock), 'camera motion must not move or rotate the model');
  }
}
assert.ok(lock, 'textured plane should be placeable');
data.fill(0);
for (let i = 0; i < 15; i++) step();
assert.equal(stage.visible, false);
assert.equal(t.place(), false);
t.stop();

// Analytic pinhole views of one random textured table. Move laterally to
// initialise, then orbit with a varying radius, looking at the placement point.
await t.start();
seed = 43;
const tex = new Uint8Array(1024 * 1024);
for (let i = 0; i < tex.length; i++) tex[i] = rand();
function renderTable(angle, mov, rad) {
  const co = Math.cos(angle),
    si = Math.sin(angle);
  const cosPitch = 0.72,
    sinPitch = Math.sqrt(1 - cosPitch * cosPitch);
  for (let y = 0; y < height; y++) {
    let v = (height / 2 - y) / focal;
    let depth = (rad * sinPitch) / (sinPitch - v * cosPitch);
    let z = rad * cosPitch - depth * (cosPitch + v * sinPitch);
    for (let x = 0; x < width; x++) {
      let X = (depth * (x - width / 2)) / focal + mov;
      let a = (co * X + si * z) * 75 + 500,
        b = (co * z - si * X) * 75 + 500;
      let i = Math.floor(a),
        j = Math.floor(b),
        u = a - i,
        r = b - j;
      let k = 4 * (y * width + x);
      data[k] =
        data[k + 1] =
        data[k + 2] =
          (1 - u) * (1 - r) * tex[i + j * 1024] +
          u * (1 - r) * tex[i + 1 + j * 1024] +
          (1 - u) * r * tex[i + (j + 1) * 1024] +
          u * r * tex[i + 1 + (j + 1) * 1024];
      data[k + 3] = 255;
    }
  }
}
for (let i = 0; i < 70; i++) {
  renderTable(0, (i - 69) * 0.005, 1);
  step();
}
assert.ok(t.place(), 'orbit starting point must be placeable');
const startFacing = stage.quaternion.clone();
const startScale = stage.scale.x;
const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(startFacing);
let n = 0;
for (let i = 0; i <= 540; i++) {
  let ang = (i * Math.PI) / 270;
  renderTable(ang, 0, 1 - 0.14 * Math.sin(ang * 2));
  step();
  assert.ok(stage.visible, 'continuous tracking during orbit');
  assert.ok(stage.quaternion.angleTo(startFacing) < 1e-6);
  assert.equal(stage.scale.x, startScale);
  const toEye = camera.position.clone().sub(stage.position);
  if (i === 0) assert.ok(toEye.dot(forward) > 0, 'front visible at start');
  if (i === 270) assert.ok(toEye.dot(forward) < 0, 'back visible at half turn');
  const landed = stage.position.clone().project(camera);

  n = Math.max(n, Math.hypot(landed.x * 195, landed.y * 422));
}
assert.ok(n < 20, 'table center reprojection error should stay below 20 CSS pixels');
console.log('Synthetic WASM orbit 360 degrees, max reprojection error (CSS px):', n.toFixed(2));
t.stop();

// Simultaneous image and map observations. Card width = 2 map units.
const registration = new CardRegistration();
const card = new THREE.Matrix4().makeRotationX(-0.8).setPosition(0, 0, -5);
let fixed;
for (let i = 0; i < 10; i++) {
  const pose = new THREE.Matrix4().makeRotationY(i * 0.01).setPosition(i * 0.12, 0, 0);
  const relative = pose.clone().invert().multiply(card);
  relative.setPosition(new THREE.Vector3().setFromMatrixPosition(relative).multiplyScalar(0.5));
  fixed = registration.observe(pose, relative);
}
assert.ok(fixed);
assert.ok(fixed.position.distanceTo(new THREE.Vector3(0, 0, -5)) < 1e-5);
assert.ok(Math.abs(fixed.scale - 2) < 1e-5);
assert.ok(fixed.rotation.angleTo(new THREE.Quaternion().setFromRotationMatrix(card)) < 1e-5);
registration.reset();
for (let i = 0; i < 12; i++) {
  const pose = new THREE.Matrix4().makeRotationY(i * 0.05);
  assert.equal(registration.observe(pose, pose.clone().invert().multiply(card)), null);
}
console.log('AR projection, blank frames, plane, placement, loss and card registration passed.');
// Exercise the native XR state machine with scripted WebXR poses.
// No phone or actual XR runtime is required by this test.
const buttons = new Map();
document.getElementById = (id) => {
  if (!buttons.has(id)) buttons.set(id, { classList: { add() {}, remove() {} } });
  return buttons.get(id);
};
const session = new EventTarget();
session.requestReferenceSpace = async () => ({});
session.requestHitTestSource = async () => ({});
session.end = async () => session.dispatchEvent(new Event('end'));
Object.defineProperty(navigator, 'xr', {
  configurable: true,
  value: {
    requestSession: async (mode, options) => {
      assert.equal(mode, 'immersive-ar');
      assert.equal(options.domOverlay.root, buttons.get('app'), 'all controls must be inside the XR overlay');
      assert.ok(options.optionalFeatures.includes('camera-access'));
      return session;
    },
  },
});
const ref = new EventTarget();
let viewer = new THREE.Vector3(0, 0.5, 0.6);
const matrixPose = (matrix) => ({ transform: { matrix: matrix.elements } });
const base = new THREE.Matrix4().makeTranslation(0, 0, -0.2);
let surface = base.clone().multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
let haveAnchor = true;
const xrFrame = {
  session,
  getViewerPose: () => viewer && matrixPose(new THREE.Matrix4().setPosition(viewer)),
  getPose: () => (haveAnchor ? matrixPose(base) : null),
  getHitTestResults: () => [
    {
      getPose: () => matrixPose(surface),
      createAnchor: async () => ({ anchorSpace: {}, delete() {} }),
    },
  ],
};
const xr = {
  getReferenceSpace: () => ref,
  getFrame: () => xrFrame,
  setSession: async () => {},
  setReferenceSpaceType() {},
  setFramebufferScaleFactor() {},
};
const native = new NativeTable({ xr }, stage);
const run = native.run(1, 0);
await new Promise((r) => setImmediate(r));
for (let i = 0; i < 7; i++) native.update();
const place = buttons.get('xr-place');
assert.equal(place.disabled, true, 'vertical surfaces must not enable table placement');
surface = base.clone();
for (let i = 0; i < 6; i++) native.update();
assert.equal(place.disabled, false);
place.onclick();
native.update();
await Promise.resolve();
native.update();
assert.equal(stage.visible, true);
stage.updateMatrix();
const initial = stage.matrix.clone();
for (let angle = 0; angle < 2 * Math.PI; angle += 0.07) {
  viewer.set(Math.sin(angle) * 0.7, 0.5, Math.cos(angle) * 0.7 - 0.2);
  native.update();
  stage.updateMatrix();
  assert.ok(stage.matrix.equals(initial), 'walking around must preserve the stance and position');
}
assert.equal(native.canCapture, false, 'do not save a blank background when raw camera access is missing');
const beforeTurn = stage.quaternion.clone();
native.update(1.5, 60);
assert.equal(stage.scale.x, 0.18);
assert.ok(Math.abs(stage.quaternion.angleTo(beforeTurn) - Math.PI / 3) < 1e-5);
assert.ok(stage.position.distanceTo(new THREE.Vector3().setFromMatrixPosition(initial)) < 1e-6);
haveAnchor = false;
native.update();
assert.equal(stage.visible, false);
haveAnchor = true;
native.update();
assert.equal(stage.visible, true);
viewer = null;
native.update();
assert.equal(stage.visible, false);
ref.dispatchEvent(new Event('reset'));
assert.equal(place.disabled, true);
await session.end();
await run;
assert.equal(native.active, false);
console.log('Mock XR wall rejection, 360-degree walk, anchor loss, recovery and exit passed.');
