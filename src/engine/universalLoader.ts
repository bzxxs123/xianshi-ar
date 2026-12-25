import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import type { LoadedCharacter } from './pmxBuilder';

const TARGET_MODEL_HEIGHT = 1.68;

function countSceneTriangles(obj: THREE.Object3D): number {
  let tris = 0;
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const geo = (child as THREE.Mesh).geometry;
      if (geo.index) tris += geo.index.count / 3;
      else if (geo.attributes.position) tris += geo.attributes.position.count / 3;
    }
  });
  return Math.round(tris);
}

function disposeObjectTree(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        for (const val of Object.values(m)) {
          if (val && typeof val === 'object' && 'isTexture' in val) {
            (val as THREE.Texture).dispose();
          }
        }
        m.dispose();
      }
    }
  });
}

/**
 * Loads a local or remote .vrm (VRM 0.x / 1.0) or .glb/.gltf model and adapts it to our unified
 * LoadedCharacter interface (normalized height, feet grounded at y=0, facing +Z, poses, expressions & SpringBones!).
 */
export async function loadUniversalModel(
  url: string,
  kind: 'vrm' | 'glb',
  accentHex: string,
  onProgress?: (ratio: number) => void,
  resolveResourceUrl?: (reqUrl: string) => string,
  maxAnisotropy = 8
): Promise<LoadedCharacter> {
  onProgress?.(0.15);

  const manager = new THREE.LoadingManager();
  if (resolveResourceUrl) {
    manager.setURLModifier(resolveResourceUrl);
  }

  const loader = new GLTFLoader(manager);
  if (kind === 'vrm') {
    loader.register((parser) => new VRMLoaderPlugin(parser));
  }

  const gltf = await loader.loadAsync(url, (ev) => {
    if (ev.total > 0) {
      onProgress?.(0.15 + 0.75 * Math.min(1, ev.loaded / ev.total));
    }
  });

  const vrm = (gltf.userData?.vrm as VRM | undefined) ?? null;
  const content: THREE.Object3D = vrm ? vrm.scene : gltf.scene;

  if (vrm) {
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.removeUnnecessaryJoints(gltf.scene);
    // Normalize VRM 0.x (-Z forward) to +Z forward to match our camera & PMX characters
    VRMUtils.rotateVRM0(vrm);
  }

  // Disable frustum culling on skinned meshes & upgrade texture anisotropy for razor-sharp viewing
  const collectedTextures = new Set<THREE.Texture>();
  content.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
      child.frustumCulled = false;
    }
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        for (const val of Object.values(m)) {
          if (val && typeof val === 'object' && 'isTexture' in val) {
            const tex = val as THREE.Texture;
            tex.anisotropy = Math.max(1, maxAnisotropy);
            tex.needsUpdate = true;
            collectedTextures.add(tex);
          }
        }
      }
    }
  });

  // Compute bounding box & normalize height to TARGET_MODEL_HEIGHT with feet resting on y = 0
  content.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(content);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const rawHeight = Math.max(0.05, size.y);
  const scale = TARGET_MODEL_HEIGHT / rawHeight;

  const root = new THREE.Group();
  content.scale.setScalar(scale);
  content.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  root.add(content);

  const tris = countSceneTriangles(content);
  const envTintUniform = { value: new THREE.Color(1, 1, 1) };
  const rimColorUniform = { value: new THREE.Color(accentHex) };
  const outlineStrengthUniform = { value: 0.42 };
  const styleUniforms = {
    styleMode: { value: 0 },
    specStrength: { value: 0 },
    contrast: { value: 1 },
    dissolveProgress: { value: 1.05 },
    mipBias: { value: -0.42 },
  };
  const setTextureAnisotropy = (anisotropy: number) => {
    const val = Math.max(1, anisotropy);
    for (const tex of collectedTextures) {
      if (tex.anisotropy !== val) {
        tex.anisotropy = val;
        tex.needsUpdate = true;
      }
    }
  };

  // Build VRM animator hook OR GLB animation mixer
  let elapsed = 0;
  let blinkTimer = 2.2;
  let lookCurX = 0;
  let lookCurY = 0;

  let mixer: THREE.AnimationMixer | null = null;
  if (!vrm && gltf.animations && gltf.animations.length > 0) {
    mixer = new THREE.AnimationMixer(content);
    const action = mixer.clipAction(gltf.animations[0]);
    action.play();
  }

  const baseContentY = content.position.y;

  const getHeadWorldPosition = (out: THREE.Vector3): boolean => {
    if (vrm) {
      const headNode = vrm.humanoid?.getNormalizedBoneNode('head');
      if (headNode) {
        headNode.getWorldPosition(out);
        return true;
      }
    }
    root.getWorldPosition(out);
    out.y += TARGET_MODEL_HEIGHT * 0.86;
    return true;
  };

  const getFootWorldPositions = (leftOut: THREE.Vector3, rightOut: THREE.Vector3): boolean => {
    if (vrm) {
      const lf = vrm.humanoid?.getNormalizedBoneNode('leftFoot');
      const rf = vrm.humanoid?.getNormalizedBoneNode('rightFoot');
      if (lf && rf) {
        lf.getWorldPosition(leftOut);
        rf.getWorldPosition(rightOut);
        return true;
      }
    }
    root.getWorldPosition(leftOut);
    rightOut.copy(leftOut);
    leftOut.x += 0.11;
    rightOut.x -= 0.11;
    return false;
  };

  const updateCustom: LoadedCharacter['updateCustom'] = (dt, state) => {
    const h = Math.min(dt, 0.05);
    elapsed += h;
    const t = elapsed;

    if (vrm) {
      const damp = 1 - Math.exp(-h * 8.5);
      const breath = Math.sin(t * 2.1);
      const sway = Math.sin(t * 1.05);

      lookCurX += ((state.lookAtEnabled ? state.lookX : 0) - lookCurX) * (1 - Math.exp(-h * 5.5));
      lookCurY += ((state.lookAtEnabled ? state.lookY : 0) - lookCurY) * (1 - Math.exp(-h * 5.5));

      const setRot = (boneName: VRMHumanBoneName, tx: number, ty: number, tz: number) => {
        const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
        if (!node) return;
        node.rotation.x += (tx - node.rotation.x) * damp;
        node.rotation.y += (ty - node.rotation.y) * damp;
        node.rotation.z += (tz - node.rotation.z) * damp;
      };

      // Default relaxed VRM normalized humanoid pose (VRM normalized T-pose -> lower arms ~1.15 rad)
      let liftY = 0;
      let lArm: [number, number, number] = [0.06, 0, -1.16 + breath * 0.02];
      let rArm: [number, number, number] = [0.06, 0, 1.16 - breath * 0.02];
      let lFore: [number, number, number] = [0, -0.2, -0.06];
      let rFore: [number, number, number] = [0, 0.2, 0.06];
      let spine: [number, number, number] = [breath * 0.015, sway * 0.03, sway * 0.012];
      let head: [number, number, number] = [-breath * 0.015, sway * 0.04, Math.sin(t * 0.7) * 0.03];
      let lLeg: [number, number, number] = [0, 0, 0.02];
      let rLeg: [number, number, number] = [0, 0, -0.02];
      let lKnee: [number, number, number] = [0, 0, 0];
      let rKnee: [number, number, number] = [0, 0, 0];

      if (state.pose === 'wave') {
        const wave = Math.sin(t * 7.2) * 0.24;
        rArm = [-0.24, 0.2, -0.35 + wave * 0.15];
        rFore = [0.15, 0.45, -1.25 + wave];
        head = [-0.04, 0.08, -0.09];
      } else if (state.pose === 'grace') {
        spine = [0.03, 0.09, 0.03];
        lArm = [0.22, 0.3, -1.1];
        rArm = [0.22, -0.3, 1.1];
        lFore = [-0.15, 0.7, -0.1];
        rFore = [-0.15, -0.7, 0.1];
        head = [0.04, -0.08, 0.06];
      } else if (state.pose === 'hover') {
        const bob = Math.sin(t * 2.4);
        liftY = 0.14 + bob * 0.04;
        lArm = [0.1, -0.2, -0.78 + bob * 0.05];
        rArm = [0.1, 0.2, 0.78 - bob * 0.05];
        lLeg = [-0.22, 0, 0.06];
        lKnee = [-0.48, 0, 0];
        rLeg = [-0.42, 0, -0.06];
        rKnee = [-0.72, 0, 0];
      } else if (state.pose === 'salute') {
        lArm = [0.05, -0.1, -0.82];
        lFore = [0, 0.65, -0.9];
        rArm = [-0.32, 0.22, -0.58];
        rFore = [0.22, 0.8, -1.2];
        head = [-0.05, -0.1, -0.12];
      }

      if (state.reactTimer > 0) {
        if (state.reactKind === 'headpat') {
          const p = 1 - state.reactTimer / 1.8;
          head[2] += Math.sin(p * Math.PI * 3) * 0.14;
          head[0] -= Math.sin(p * Math.PI) * 0.08;
        } else {
          const p = 1 - state.reactTimer / 1.45;
          liftY += Math.sin(p * Math.PI) * 0.05;
        }
      }

      head[1] += lookCurX * 0.28;
      head[0] += lookCurY * 0.16;

      setRot('spine', spine[0], spine[1], spine[2]);
      setRot('head', head[0], head[1], head[2]);
      setRot('leftUpperArm', lArm[0], lArm[1], lArm[2]);
      setRot('rightUpperArm', rArm[0], rArm[1], rArm[2]);
      setRot('leftLowerArm', lFore[0], lFore[1], lFore[2]);
      setRot('rightLowerArm', rFore[0], rFore[1], rFore[2]);
      setRot('leftUpperLeg', lLeg[0], lLeg[1], lLeg[2]);
      setRot('rightUpperLeg', rLeg[0], rLeg[1], rLeg[2]);
      setRot('leftLowerLeg', lKnee[0], lKnee[1], lKnee[2]);
      setRot('rightLowerLeg', rKnee[0], rKnee[1], rKnee[2]);

      content.position.y += (baseContentY + liftY - content.position.y) * damp;

      // VRM Expression Manager (blinking + mood expressions)
      blinkTimer -= h;
      if (blinkTimer <= 0) blinkTimer = 2.6 + Math.random() * 3.0;
      const blink = blinkTimer < 0.16 ? Math.sin((blinkTimer / 0.16) * Math.PI) : 0;

      const em = vrm.expressionManager;
      if (em) {
        const activeExpr =
          state.reactTimer > 0
            ? state.reactKind === 'headpat'
              ? 'smile'
              : 'wink'
            : state.expression;
        em.setValue('happy', activeExpr === 'smile' ? 0.85 : activeExpr === 'auto' ? 0.22 : 0);
        em.setValue('blink', activeExpr === 'auto' || activeExpr === 'angry' ? blink : 0);
        em.setValue('blinkLeft', activeExpr === 'wink' ? 1.0 : 0);
        em.setValue('surprised', activeExpr === 'surprised' ? 0.85 : 0);
        em.setValue('relaxed', activeExpr === 'shy' ? 0.75 : 0);
        em.setValue('angry', activeExpr === 'angry' ? 0.85 : 0);
      }

      // Drive VRM SpringBone physics + expression update
      vrm.update(state.physicsEnabled ? h : 0);
    } else {
      // GLB / GLTF animation mixer or gentle idle breathing + tap bounce
      if (mixer) {
        mixer.update(h);
      } else {
        const bob = Math.sin(t * 2.0) * 0.015;
        const reactBounce =
          state.reactTimer > 0 ? Math.sin((1 - state.reactTimer / 1.5) * Math.PI) * 0.08 : 0;
        content.position.y = baseContentY + bob + reactBounce;
      }
    }
  };

  onProgress?.(1.0);

  return {
    kind,
    root,
    bones: [],
    boneRestPositions: [],
    pmxBones: [],
    deformOrder: [],
    ikDeformIndices: [],
    grantDeformIndices: [],
    dynamicBoneIndices: [],
    bonesByName: new Map(),
    morphIndexByName: new Map(),
    envTintUniform,
    rimColorUniform,
    outlineStrengthUniform,
    styleUniforms,
    setTextureAnisotropy,
    height: TARGET_MODEL_HEIGHT,
    tris,
    getHeadWorldPosition,
    getFootWorldPositions,
    updateCustom,
    dispose: () => {
      mixer?.stopAllAction();
      disposeObjectTree(content);
    },
  };
}
