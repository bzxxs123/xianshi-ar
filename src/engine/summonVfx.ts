import * as THREE from 'three';
import type { SummonStyle } from '../types';
import type { LoadedCharacter } from './pmxBuilder';

function createMagicCircleTexture(accentHex: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, size * 0.49);
  grad.addColorStop(0, `${accentHex}48`);
  grad.addColorStop(0.55, `${accentHex}24`);
  grad.addColorStop(0.84, `${accentHex}6e`);
  grad.addColorStop(1, `${accentHex}00`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.49, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#ffffff';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 16;

  const rings = [
    { r: 236, w: 3.5, alpha: 0.95 },
    { r: 222, w: 1.5, alpha: 0.7 },
    { r: 186, w: 2.8, alpha: 0.9 },
    { r: 176, w: 1.2, alpha: 0.55 },
    { r: 108, w: 2.2, alpha: 0.8 },
  ];
  for (const ring of rings) {
    ctx.globalAlpha = ring.alpha;
    ctx.lineWidth = ring.w;
    ctx.beginPath();
    ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 2.2;
  for (let s = 0; s < 2; s++) {
    ctx.beginPath();
    const rot = (s * Math.PI) / 4;
    for (let k = 0; k < 4; k++) {
      const a = rot + (k * Math.PI) / 2;
      const x = cx + Math.cos(a) * 184;
      const y = cy + Math.sin(a) * 184;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  ctx.globalAlpha = 0.78;
  ctx.lineWidth = 1.8;
  for (let s = 0; s < 2; s++) {
    ctx.beginPath();
    const rot = (s * Math.PI) / 3;
    for (let k = 0; k < 3; k++) {
      const a = rot + (k * Math.PI * 2) / 3;
      const x = cx + Math.cos(a) * 108;
      const y = cy + Math.sin(a) * 108;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 2;
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const r1 = i % 3 === 0 ? 192 : 200;
    const r2 = i % 3 === 0 ? 218 : 212;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
  }

  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 204, cy + Math.sin(a) * 204, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createOrbitalRingTexture(accentHex: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  ctx.strokeStyle = '#ffffff';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 18;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(c, c, 210, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.setLineDash([14, 10]);
  ctx.beginPath();
  ctx.arc(c, c, 194, 0, Math.PI * 2);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPortalTexture(accentHex: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;
  ctx.clearRect(0, 0, size, size);

  // Swirling vertical dimensional rift
  const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, 240);
  bg.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
  bg.addColorStop(0.28, `${accentHex}cc`);
  bg.addColorStop(0.66, `${accentHex}44`);
  bg.addColorStop(1, `${accentHex}00`);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, 240, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#ffffff';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 22;
  for (let arm = 0; arm < 6; arm++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.lineWidth = 3;
    ctx.globalAlpha = 0.72;
    for (let t = 0; t <= 1; t += 0.05) {
      const r = 20 + t * 200;
      const a = t * 2.2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (t === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createCompassRingTexture(accentHex: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;
  ctx.clearRect(0, 0, size, size);

  ctx.save();
  ctx.strokeStyle = 'rgba(240, 250, 255, 0.88)';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 10;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(cx, cy, 206, 0, Math.PI * 2);
  ctx.stroke();

  ctx.shadowBlur = 4;
  ctx.strokeStyle = 'rgba(220, 244, 255, 0.34)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(cx, cy, 192, 0, Math.PI * 2);
  ctx.stroke();

  const cardinals = [
    { label: 'N', angle: -Math.PI / 2 },
    { label: 'E', angle: 0 },
    { label: 'S', angle: Math.PI / 2 },
    { label: 'W', angle: Math.PI },
  ];
  ctx.font = '600 18px "Inter", "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(245, 252, 255, 0.78)';
  ctx.strokeStyle = 'rgba(240, 250, 255, 0.72)';
  ctx.lineWidth = 1.6;
  for (const c of cardinals) {
    const cos = Math.cos(c.angle);
    const sin = Math.sin(c.angle);
    ctx.beginPath();
    ctx.moveTo(cx + cos * 194, cy + sin * 194);
    ctx.lineTo(cx + cos * 214, cy + sin * 214);
    ctx.stroke();
    ctx.fillText(c.label, cx + cos * 234, cy + sin * 234);
  }

  const drawFourPointStar = (x: number, y: number, rOuter: number, rInner: number) => {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? rOuter : rInner;
      const px = x + Math.cos(a) * r;
      const py = y + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  };

  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = accentHex;
  ctx.shadowBlur = 16;
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const sx = cx + Math.cos(a) * 206;
    const sy = cy + Math.sin(a) * 206;
    drawFourPointStar(sx, sy, 17, 3.2);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createContactShadowTexture(coreAlpha = 0.62): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
  grad.addColorStop(0, `rgba(6, 10, 22, ${coreAlpha})`);
  grad.addColorStop(0.38, `rgba(6, 10, 22, ${coreAlpha * 0.56})`);
  grad.addColorStop(0.72, `rgba(6, 10, 22, ${coreAlpha * 0.16})`);
  grad.addColorStop(1, 'rgba(6, 10, 22, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createSparkleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.3, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.65, 'rgba(255,255,255,0.2)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createPetalTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(32, 32);
  ctx.rotate(-0.35);
  const grad = ctx.createRadialGradient(-4, -6, 2, 0, 0, 26);
  grad.addColorStop(0, 'rgba(255, 245, 250, 0.98)');
  grad.addColorStop(0.55, 'rgba(255, 192, 222, 0.92)');
  grad.addColorStop(1, 'rgba(255, 142, 196, 0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -24);
  ctx.bezierCurveTo(18, -16, 20, 12, 0, 24);
  ctx.bezierCurveTo(-20, 12, -18, -16, 0, -24);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPixelTexture(): THREE.CanvasTexture {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.fillRect(5, 5, 22, 22);
  ctx.strokeStyle = 'rgba(130, 232, 255, 1)';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, 24, 24);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

interface DynamicShadowRig {
  group: THREE.Group;
  body: THREE.Mesh;
  bodyMat: THREE.MeshBasicMaterial;
  leftFoot: THREE.Mesh;
  leftMat: THREE.MeshBasicMaterial;
  rightFoot: THREE.Mesh;
  rightMat: THREE.MeshBasicMaterial;
}

function createShadowRig(softTex: THREE.CanvasTexture, footTex: THREE.CanvasTexture): DynamicShadowRig {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshBasicMaterial({
    map: softTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.45,
  });
  const body = new THREE.Mesh(new THREE.PlaneGeometry(1.18, 1.18), bodyMat);
  body.rotation.x = -Math.PI / 2;
  body.position.y = 0.003;
  group.add(body);

  const leftMat = new THREE.MeshBasicMaterial({
    map: footTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
  });
  const leftFoot = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.46), leftMat);
  leftFoot.rotation.x = -Math.PI / 2;
  leftFoot.position.set(0.11, 0.005, 0);
  group.add(leftFoot);

  const rightMat = new THREE.MeshBasicMaterial({
    map: footTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
  });
  const rightFoot = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.46), rightMat);
  rightFoot.rotation.x = -Math.PI / 2;
  rightFoot.position.set(-0.11, 0.005, 0);
  group.add(rightFoot);

  return { group, body, bodyMat, leftFoot, leftMat, rightFoot, rightMat };
}

const _lFootWorld = new THREE.Vector3();
const _rFootWorld = new THREE.Vector3();
const _invStageMat = new THREE.Matrix4();
const _lightLocal = new THREE.Vector3();
const _centerLocal = new THREE.Vector3();

export class SummonVfx {
  public readonly group = new THREE.Group();
  private circleMesh: THREE.Mesh;
  private circleMat: THREE.MeshBasicMaterial;
  private compassMesh: THREE.Mesh;
  private compassMat: THREE.MeshBasicMaterial;
  private sweepRingMesh: THREE.Mesh;
  private sweepRingMat: THREE.MeshBasicMaterial;
  private portalMesh: THREE.Mesh;
  private portalMat: THREE.MeshBasicMaterial;
  private pillarMesh: THREE.Mesh;
  private pillarMat: THREE.MeshBasicMaterial;

  // Dynamic dual-foot + directional body shadow rigs (primary + optional duo partner!)
  private primaryShadow: DynamicShadowRig;
  private partnerShadow: DynamicShadowRig;

  private particles: THREE.Points;
  private particleMat: THREE.PointsMaterial;
  private sparkleTex: THREE.CanvasTexture;
  private petalTex: THREE.CanvasTexture;
  private pixelTex: THREE.CanvasTexture;
  private particleVelocities: Float32Array;
  private particleCount = 96;

  private accentColor = new THREE.Color('#48a9ff');
  private summonStyle: SummonStyle = 'starlight';
  private animTime = 99;
  private readonly animDuration = 1.9;
  private burstTime = 99;
  private chargeLevel = 0; // 0..1 while long-pressing summon charge
  private shadowVisible = true;
  private persistentRing = true;
  private subtleMode = false;
  private onSummonCompleteCb?: () => void;
  private summonCompleteFired = true;

  private characterWrapper: THREE.Group | null = null;
  private activeCharacterRef: LoadedCharacter | null = null;

  constructor() {
    const softTex = createContactShadowTexture(0.42);
    const footTex = createContactShadowTexture(0.76);

    // 1. Dynamic dual-foot contact shadow rigs
    this.primaryShadow = createShadowRig(softTex, footTex);
    this.group.add(this.primaryShadow.group);

    this.partnerShadow = createShadowRig(softTex, footTex);
    this.partnerShadow.group.visible = false;
    this.group.add(this.partnerShadow.group);

    // 2. Ground glowing magic circle
    const circleGeo = new THREE.PlaneGeometry(1.85, 1.85);
    this.circleMat = new THREE.MeshBasicMaterial({
      map: createMagicCircleTexture('#48a9ff'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.circleMesh = new THREE.Mesh(circleGeo, this.circleMat);
    this.circleMesh.rotation.x = -Math.PI / 2;
    this.circleMesh.position.y = 0.012;
    this.group.add(this.circleMesh);

    // 2b. Delicate celestial compass ground ring (optional persistent ring after summoning)
    const compassGeo = new THREE.PlaneGeometry(1.52, 1.52);
    this.compassMat = new THREE.MeshBasicMaterial({
      map: createCompassRingTexture('#72d1ff'),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.compassMesh = new THREE.Mesh(compassGeo, this.compassMat);
    this.compassMesh.rotation.x = -Math.PI / 2;
    this.compassMesh.position.y = 0.009;
    this.group.add(this.compassMesh);

    // 3. Counter-rotating rising orbital / pixel-scan ring
    const sweepGeo = new THREE.PlaneGeometry(1.45, 1.45);
    this.sweepRingMat = new THREE.MeshBasicMaterial({
      map: createOrbitalRingTexture('#48a9ff'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.sweepRingMesh = new THREE.Mesh(sweepGeo, this.sweepRingMat);
    this.sweepRingMesh.rotation.x = -Math.PI / 2;
    this.sweepRingMesh.position.y = 0.05;
    this.group.add(this.sweepRingMesh);

    // 3b. Vertical dimensional portal mesh (for 'portal' summon style)
    this.portalMat = new THREE.MeshBasicMaterial({
      map: createPortalTexture('#48a9ff'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.portalMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.65, 2.25), this.portalMat);
    this.portalMesh.position.set(0, 0.96, -0.52);
    this.group.add(this.portalMesh);

    // 4. Dimensional light pillar
    const pillarGeo = new THREE.CylinderGeometry(0.6, 0.78, 2.28, 32, 1, true);
    const pillarTex = this.createPillarTexture();
    this.pillarMat = new THREE.MeshBasicMaterial({
      map: pillarTex,
      color: this.accentColor,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      opacity: 0,
    });
    this.pillarMesh = new THREE.Mesh(pillarGeo, this.pillarMat);
    this.pillarMesh.position.y = 1.14;
    this.group.add(this.pillarMesh);

    // 5. Multi-style particle sprites (starlight / petals / pixels)
    this.sparkleTex = createSparkleTexture();
    this.petalTex = createPetalTexture();
    this.pixelTex = createPixelTexture();

    const positions = new Float32Array(this.particleCount * 3);
    this.particleVelocities = new Float32Array(this.particleCount * 3);
    this.resetParticles(positions, 'summon');

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.particleMat = new THREE.PointsMaterial({
      map: this.sparkleTex,
      color: this.accentColor,
      size: 0.14,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0,
      sizeAttenuation: true,
    });
    this.particles = new THREE.Points(pGeo, this.particleMat);
    this.group.add(this.particles);
  }

  private createPillarTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 256, 0, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0.92)');
    grad.addColorStop(0.28, 'rgba(255,255,255,0.42)');
    grad.addColorStop(0.75, 'rgba(255,255,255,0.12)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 256);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  private resetParticles(
    positions: Float32Array,
    kind: 'summon' | 'tap' | 'headpat' | 'petals' | 'pixel' | 'portal'
  ): void {
    for (let i = 0; i < this.particleCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      if (kind === 'petals') {
        const radius = 0.25 + Math.random() * 0.95;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = 0.15 + Math.random() * 2.1;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        this.particleVelocities[i * 3] = -Math.sin(angle) * (0.45 + Math.random() * 0.45);
        this.particleVelocities[i * 3 + 1] = -(0.28 + Math.random() * 0.45);
        this.particleVelocities[i * 3 + 2] = Math.cos(angle) * (0.45 + Math.random() * 0.45);
      } else if (kind === 'pixel') {
        const radius = 0.12 + Math.random() * 0.56;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = Math.random() * 1.4;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        this.particleVelocities[i * 3] = (Math.random() - 0.5) * 0.15;
        this.particleVelocities[i * 3 + 1] = 0.4 + Math.random() * 0.9;
        this.particleVelocities[i * 3 + 2] = (Math.random() - 0.5) * 0.15;
      } else if (kind === 'portal') {
        const r = 0.2 + Math.random() * 0.65;
        positions[i * 3] = Math.cos(angle) * r * 0.8;
        positions[i * 3 + 1] = 0.95 + Math.sin(angle) * r * 1.1;
        positions[i * 3 + 2] = -0.5;
        this.particleVelocities[i * 3] = Math.cos(angle) * 0.22;
        this.particleVelocities[i * 3 + 1] = Math.sin(angle) * 0.18;
        this.particleVelocities[i * 3 + 2] = 0.65 + Math.random() * 0.85;
      } else if (kind === 'summon') {
        const radius = 0.15 + Math.random() * 0.78;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = Math.random() * 0.45;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        this.particleVelocities[i * 3] = Math.cos(angle) * 0.18;
        this.particleVelocities[i * 3 + 1] = 0.72 + Math.random() * 1.15;
        this.particleVelocities[i * 3 + 2] = Math.sin(angle) * 0.18;
      } else if (kind === 'headpat') {
        const radius = 0.06 + Math.random() * 0.28;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = 1.38 + Math.random() * 0.32;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        this.particleVelocities[i * 3] = Math.cos(angle) * (0.28 + Math.random() * 0.35);
        this.particleVelocities[i * 3 + 1] = 0.45 + Math.random() * 0.65;
        this.particleVelocities[i * 3 + 2] = Math.sin(angle) * (0.28 + Math.random() * 0.35);
      } else {
        const radius = 0.1 + Math.random() * 0.42;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = 0.7 + Math.random() * 0.55;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        this.particleVelocities[i * 3] = Math.cos(angle) * 0.46;
        this.particleVelocities[i * 3 + 1] = 0.65 + Math.random() * 0.9;
        this.particleVelocities[i * 3 + 2] = Math.sin(angle) * 0.46;
      }
    }
  }

  attachCharacterWrapper(wrapper: THREE.Group): void {
    this.characterWrapper = wrapper;
  }

  setActiveCharacter(ch: LoadedCharacter | null): void {
    this.activeCharacterRef = ch;
    if (ch) ch.styleUniforms.dissolveProgress.value = 1.05;
  }

  setSummonStyle(style: SummonStyle): void {
    this.summonStyle = style;
  }

  getSummonStyle(): SummonStyle {
    return this.summonStyle;
  }

  setChargeLevel(level: number): void {
    this.chargeLevel = THREE.MathUtils.clamp(level, 0, 1);
  }

  setOnSummonComplete(cb: () => void): void {
    this.onSummonCompleteCb = cb;
  }

  setAccentColor(hex: string): void {
    this.accentColor.set(hex);
    if (this.circleMat.map) this.circleMat.map.dispose();
    this.circleMat.map = createMagicCircleTexture(hex);
    this.circleMat.needsUpdate = true;

    if (this.compassMat.map) this.compassMat.map.dispose();
    this.compassMat.map = createCompassRingTexture(hex);
    this.compassMat.needsUpdate = true;

    if (this.sweepRingMat.map) this.sweepRingMat.map.dispose();
    this.sweepRingMat.map = createOrbitalRingTexture(hex);
    this.sweepRingMat.needsUpdate = true;

    if (this.portalMat.map) this.portalMat.map.dispose();
    this.portalMat.map = createPortalTexture(hex);
    this.portalMat.needsUpdate = true;

    this.pillarMat.color.copy(this.accentColor);
    this.particleMat.color.copy(this.accentColor).lerp(new THREE.Color(0xffffff), 0.35);
  }

  setShadowVisible(visible: boolean): void {
    this.shadowVisible = visible;
    this.primaryShadow.group.visible = visible;
    this.compassMesh.visible = visible && this.persistentRing;
  }

  setPersistentRing(show: boolean): void {
    this.persistentRing = show;
    this.compassMesh.visible = this.shadowVisible && show;
  }

  isPersistentRingEnabled(): boolean {
    return this.persistentRing;
  }

  setSubtleMode(subtle: boolean): void {
    this.subtleMode = subtle;
  }

  /**
   * Updates dynamic dual-foot + directional body contact shadow under both primary and optional duo partner.
   */
  updateDynamicShadow(
    primary: LoadedCharacter | null,
    stageAnchor: THREE.Group,
    keyLightWorldPos: THREE.Vector3,
    shadowStrength = 1.0,
    partner: LoadedCharacter | null = null
  ): void {
    this.primaryShadow.group.visible = this.shadowVisible && Boolean(primary);
    this.partnerShadow.group.visible = this.shadowVisible && Boolean(partner);
    if (!this.shadowVisible) return;

    stageAnchor.updateMatrixWorld(false);
    _invStageMat.copy(stageAnchor.matrixWorld).invert();
    _lightLocal.copy(keyLightWorldPos).applyMatrix4(_invStageMat);
    // Avoid zero division if light is near horizon
    const ly = Math.max(0.85, _lightLocal.y);
    const castX = THREE.MathUtils.clamp(-_lightLocal.x / ly, -0.55, 0.55);
    const castZ = THREE.MathUtils.clamp(-_lightLocal.z / ly, -0.55, 0.55);
    const lightYaw = Math.atan2(castX, castZ);

    const updateOneRig = (rig: DynamicShadowRig, ch: LoadedCharacter | null) => {
      if (!ch) return;
      ch.getFootWorldPositions(_lFootWorld, _rFootWorld);
      _lFootWorld.applyMatrix4(_invStageMat);
      _rFootWorld.applyMatrix4(_invStageMat);

      const lHeight = Math.max(0, _lFootWorld.y - 0.06);
      const rHeight = Math.max(0, _rFootWorld.y - 0.06);

      // Left foot dynamic contact shadow (softens & drifts along light ray as foot lifts)
      const lSpread = 1 + lHeight * 1.45;
      rig.leftFoot.position.set(
        _lFootWorld.x + castX * (lHeight + 0.04),
        0.005,
        _lFootWorld.z + castZ * (lHeight + 0.04)
      );
      rig.leftFoot.scale.set(lSpread, lSpread * (1 + Math.hypot(castX, castZ) * 0.45), 1);
      rig.leftFoot.rotation.z = -lightYaw;
      rig.leftMat.opacity = THREE.MathUtils.clamp(
        (0.76 * shadowStrength) / (1 + lHeight * 2.8),
        0.08,
        0.92
      );

      // Right foot dynamic contact shadow
      const rSpread = 1 + rHeight * 1.45;
      rig.rightFoot.position.set(
        _rFootWorld.x + castX * (rHeight + 0.04),
        0.005,
        _rFootWorld.z + castZ * (rHeight + 0.04)
      );
      rig.rightFoot.scale.set(rSpread, rSpread * (1 + Math.hypot(castX, castZ) * 0.45), 1);
      rig.rightFoot.rotation.z = -lightYaw;
      rig.rightMat.opacity = THREE.MathUtils.clamp(
        (0.76 * shadowStrength) / (1 + rHeight * 2.8),
        0.08,
        0.92
      );

      // Soft directional ambient-occlusion cast shadow from torso/hips
      _centerLocal.copy(_lFootWorld).add(_rFootWorld).multiplyScalar(0.5);
      const avgLift = (lHeight + rHeight) * 0.5;
      const bodyLen = 1 + Math.hypot(castX, castZ) * 0.65;
      rig.body.position.set(
        _centerLocal.x + castX * (0.28 + avgLift * 0.5),
        0.003,
        _centerLocal.z + castZ * (0.28 + avgLift * 0.5)
      );
      rig.body.scale.set(1 + avgLift * 0.6, bodyLen * (1 + avgLift * 0.6), 1);
      rig.body.rotation.z = -lightYaw;
      rig.bodyMat.opacity = THREE.MathUtils.clamp(
        (0.42 * shadowStrength) / (1 + avgLift * 1.6),
        0.06,
        0.72
      );
    };

    updateOneRig(this.primaryShadow, primary);
    if (partner) updateOneRig(this.partnerShadow, partner);

    // Keep compass centered beneath primary character when she walks around on the desk!
    if (primary) {
      this.compassMesh.position.x = _centerLocal.x;
      this.compassMesh.position.z = _centerLocal.z;
    }
  }

  playSummon(): void {
    this.chargeLevel = 0;
    this.burstTime = 99;

    if (this.summonStyle === 'none') {
      this.animTime = 99;
      this.summonCompleteFired = true;
      this.circleMat.opacity = 0;
      this.sweepRingMat.opacity = 0;
      this.portalMat.opacity = 0;
      this.pillarMat.opacity = 0;
      this.particleMat.opacity = 0;
      if (this.activeCharacterRef) this.activeCharacterRef.styleUniforms.dissolveProgress.value = 1.05;
      if (this.characterWrapper) {
        this.characterWrapper.scale.setScalar(1);
        this.characterWrapper.position.set(this.characterWrapper.position.x, 0, this.characterWrapper.position.z);
      }
      this.onSummonCompleteCb?.();
      return;
    }

    this.animTime = 0;
    this.summonCompleteFired = false;
    const posAttr = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;

    if (this.summonStyle === 'petals') {
      this.particleMat.map = this.petalTex;
      this.particleMat.size = 0.16;
      this.particleMat.blending = THREE.NormalBlending;
      this.particleMat.color.set('#ffd4e8').lerp(this.accentColor, 0.25);
      this.resetParticles(posAttr.array as Float32Array, 'petals');
    } else if (this.summonStyle === 'pixel') {
      this.particleMat.map = this.pixelTex;
      this.particleMat.size = 0.11;
      this.particleMat.blending = THREE.AdditiveBlending;
      this.particleMat.color.copy(this.accentColor).lerp(new THREE.Color('#a4f4ff'), 0.45);
      this.resetParticles(posAttr.array as Float32Array, 'pixel');
      if (this.activeCharacterRef) this.activeCharacterRef.styleUniforms.dissolveProgress.value = 0;
    } else if (this.summonStyle === 'portal') {
      this.particleMat.map = this.sparkleTex;
      this.particleMat.size = 0.14;
      this.particleMat.blending = THREE.AdditiveBlending;
      this.particleMat.color.copy(this.accentColor).lerp(new THREE.Color('#ffffff'), 0.35);
      this.resetParticles(posAttr.array as Float32Array, 'portal');
    } else {
      this.particleMat.map = this.sparkleTex;
      this.particleMat.size = 0.14;
      this.particleMat.blending = THREE.AdditiveBlending;
      this.particleMat.color.copy(this.accentColor).lerp(new THREE.Color('#ffffff'), 0.35);
      this.resetParticles(posAttr.array as Float32Array, 'summon');
    }

    this.particleMat.needsUpdate = true;
    posAttr.needsUpdate = true;
  }

  playTapBurst(isHeadpat = false): void {
    this.burstTime = 0;
    this.particleMat.map = this.sparkleTex;
    this.particleMat.size = 0.13;
    this.particleMat.blending = THREE.AdditiveBlending;
    this.particleMat.color.copy(this.accentColor).lerp(new THREE.Color(isHeadpat ? '#ffe2f2' : '#ffffff'), 0.45);
    this.particleMat.needsUpdate = true;
    const posAttr = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.resetParticles(posAttr.array as Float32Array, isHeadpat ? 'headpat' : 'tap');
    posAttr.needsUpdate = true;
  }

  update(dt: number): void {
    const h = Math.min(dt, 0.05);
    this.circleMesh.rotation.z += h * 0.52;
    this.compassMesh.rotation.z += h * 0.08;
    this.sweepRingMesh.rotation.z -= h * 1.65;
    this.portalMesh.rotation.z += h * 1.4;

    // Reset portal / pixel uniforms cleanly when not active
    if (this.animTime >= this.animDuration) {
      this.portalMat.opacity = 0;
      if (this.activeCharacterRef && this.activeCharacterRef.styleUniforms.dissolveProgress.value < 1.04) {
        this.activeCharacterRef.styleUniforms.dissolveProgress.value = 1.05;
      }
      if (!this.summonCompleteFired) {
        this.summonCompleteFired = true;
        this.onSummonCompleteCb?.();
      }
    }

    // Long-press charge-up preview ring
    if (this.chargeLevel > 0.01 && this.animTime >= this.animDuration) {
      const c = this.chargeLevel;
      this.circleMesh.scale.setScalar(1.35 - c * 0.42);
      this.circleMat.opacity = 0.25 + c * 0.72;
      this.sweepRingMesh.scale.setScalar(1.15 - c * 0.3);
      this.sweepRingMesh.position.y = 0.04 + c * 0.35;
      this.sweepRingMat.opacity = c * 0.85;
      this.pillarMat.opacity = c * 0.38;
      this.compassMat.opacity = 0;
      return;
    }

    if (this.animTime < this.animDuration) {
      this.animTime += h;
      const p = Math.min(1, this.animTime / this.animDuration);
      const style = this.summonStyle;

      if (style === 'starlight' || style === 'magic') {
        const ringScale = p < 0.22 ? THREE.MathUtils.lerp(0.15, 1.08, p / 0.22) : 1.0;
        this.circleMesh.scale.setScalar(ringScale);
        this.circleMat.opacity =
          p < 0.16 ? p / 0.16 : p < 0.72 ? 0.92 : THREE.MathUtils.lerp(0.92, 0, (p - 0.72) / 0.28);
        this.compassMat.opacity =
          this.persistentRing && p > 0.65
            ? THREE.MathUtils.lerp(0, this.subtleMode ? 0.24 : 0.72, (p - 0.65) / 0.35)
            : 0;

        this.sweepRingMesh.position.y = 0.06 + Math.pow(p, 0.85) * 1.9;
        this.sweepRingMesh.scale.setScalar(style === 'magic' ? 0.96 + Math.sin(p * Math.PI) * 0.24 : 0.85 + Math.sin(p * Math.PI) * 0.2);
        this.sweepRingMat.opacity = Math.sin(p * Math.PI) * (style === 'magic' ? 0.95 : 0.68);
        this.portalMat.opacity = 0;

        const pillarFade = p < 0.25 ? p / 0.25 : Math.max(0, 1 - (p - 0.25) / 0.58);
        this.pillarMat.opacity = pillarFade * (style === 'starlight' ? 0.62 : 0.44);
        this.pillarMesh.scale.set(1 - p * 0.18, 1, 1 - p * 0.18);

        if (this.characterWrapper) {
          const e = THREE.MathUtils.clamp((p - 0.14) / 0.46, 0, 1);
          const eased = 1 - Math.pow(1 - e, 3);
          const overshoot = e >= 1 ? 1 : eased + Math.sin(e * Math.PI) * 0.04;
          this.characterWrapper.scale.setScalar(Math.max(0.01, overshoot));
          this.characterWrapper.position.y = (1 - eased) * (style === 'starlight' ? 0.32 : -0.18);
        }
      } else if (style === 'petals') {
        this.circleMat.opacity = Math.sin(p * Math.PI) * 0.32;
        this.circleMesh.scale.setScalar(0.85 + p * 0.25);
        this.sweepRingMat.opacity = 0;
        this.portalMat.opacity = 0;
        this.pillarMat.opacity = Math.sin(p * Math.PI) * 0.22;
        this.compassMat.opacity =
          this.persistentRing && p > 0.7
            ? THREE.MathUtils.lerp(0, this.subtleMode ? 0.24 : 0.72, (p - 0.7) / 0.3)
            : 0;
        if (this.characterWrapper) {
          const e = THREE.MathUtils.clamp((p - 0.1) / 0.5, 0, 1);
          const eased = 1 - Math.pow(1 - e, 3);
          this.characterWrapper.scale.setScalar(Math.max(0.01, eased));
          this.characterWrapper.position.y = (1 - eased) * 0.14;
        }
      } else if (style === 'portal') {
        const portalOpen = p < 0.2 ? p / 0.2 : p < 0.76 ? 1 : Math.max(0, 1 - (p - 0.76) / 0.24);
        this.portalMesh.scale.set(0.35 + portalOpen * 0.65, 0.2 + portalOpen * 0.85, 1);
        this.portalMat.opacity = portalOpen * 0.92;
        this.circleMat.opacity = 0;
        this.sweepRingMat.opacity = 0;
        this.pillarMat.opacity = 0;
        this.compassMat.opacity =
          this.persistentRing && p > 0.74
            ? THREE.MathUtils.lerp(0, this.subtleMode ? 0.24 : 0.72, (p - 0.74) / 0.26)
            : 0;
        if (this.characterWrapper) {
          const e = THREE.MathUtils.clamp((p - 0.16) / 0.56, 0, 1);
          const eased = 1 - Math.pow(1 - e, 3);
          this.characterWrapper.scale.setScalar(Math.max(0.01, 0.35 + eased * 0.65));
          this.characterWrapper.position.y = 0;
          // Subtle step forward from dimensional rift
          this.characterWrapper.position.z = (1 - eased) * -0.44;
        }
      } else if (style === 'pixel') {
        const sweep = THREE.MathUtils.clamp(p / 0.78, 0, 1);
        this.sweepRingMesh.position.y = 0.04 + sweep * 1.72;
        this.sweepRingMesh.scale.setScalar(0.88);
        this.sweepRingMat.opacity = sweep < 1 ? 0.92 : Math.max(0, 1 - (p - 0.78) / 0.22);
        this.circleMat.opacity = Math.sin(p * Math.PI) * 0.48;
        this.portalMat.opacity = 0;
        this.pillarMat.opacity = 0;
        this.compassMat.opacity =
          this.persistentRing && p > 0.75
            ? THREE.MathUtils.lerp(0, this.subtleMode ? 0.24 : 0.72, (p - 0.75) / 0.25)
            : 0;
        if (this.characterWrapper) {
          this.characterWrapper.scale.setScalar(1);
          this.characterWrapper.position.y = 0;
        }
        if (this.activeCharacterRef) {
          this.activeCharacterRef.styleUniforms.dissolveProgress.value = sweep < 1 ? sweep * 1.02 : 1.05;
        }
      }

      this.particleMat.opacity = p < 0.78 ? 0.95 : Math.max(0, 1 - (p - 0.78) / 0.22);
      this.stepParticles(h, style === 'petals');
      return;
    }

    // Idle post-summon ground state: clean fade out OR delicate persistent compass ring
    this.circleMat.opacity = 0;
    const targetCompassOpacity = !this.persistentRing ? 0 : this.subtleMode ? 0.24 : 0.72;
    this.compassMat.opacity += (targetCompassOpacity - this.compassMat.opacity) * Math.min(1, h * 5);
    this.sweepRingMat.opacity = 0;
    this.pillarMat.opacity = 0;
    if (this.characterWrapper) {
      this.characterWrapper.scale.setScalar(1);
      this.characterWrapper.position.y = 0;
    }

    // Short sparkle burst on tap / headpat
    if (this.burstTime < 0.85) {
      this.burstTime += h;
      const bp = Math.min(1, this.burstTime / 0.85);
      this.particleMat.opacity = 1 - bp;
      this.stepParticles(h, false);
    } else {
      this.particleMat.opacity = 0;
    }
  }

  private stepParticles(h: number, swirlPetals: boolean): void {
    const posAttr = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    for (let i = 0; i < this.particleCount; i++) {
      if (swirlPetals) {
        const x = arr[i * 3];
        const z = arr[i * 3 + 2];
        const cos = Math.cos(h * 1.4);
        const sin = Math.sin(h * 1.4);
        arr[i * 3] = x * cos - z * sin + this.particleVelocities[i * 3] * h * 0.2;
        arr[i * 3 + 1] += this.particleVelocities[i * 3 + 1] * h;
        arr[i * 3 + 2] = x * sin + z * cos + this.particleVelocities[i * 3 + 2] * h * 0.2;
        if (arr[i * 3 + 1] < 0.02) arr[i * 3 + 1] = 2.05;
      } else {
        arr[i * 3] += this.particleVelocities[i * 3] * h;
        arr[i * 3 + 1] += this.particleVelocities[i * 3 + 1] * h;
        arr[i * 3 + 2] += this.particleVelocities[i * 3 + 2] * h;
      }
    }
    posAttr.needsUpdate = true;
  }
}
