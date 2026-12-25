import * as THREE from 'three';
import type { ModelFormat, ModelMeta } from '../types';
import { parsePmx, type ParsedPmx, type PmxBone } from './pmxParser';
import { maybeGunzip } from './decompress';

export interface CharacterStyleUniforms {
  styleMode: { value: number }; // 0=anime, 1=blend, 2=figure, 3=cinema
  specStrength: { value: number };
  contrast: { value: number };
  dissolveProgress: { value: number }; // 1 = fully visible, 0..1 = pixel materialize sweep
  mipBias: { value: number }; // negative mipmap LOD bias for crisp eyes/linework (-0.55 .. 0)
}

export interface LoadedCharacter {
  kind: ModelFormat;
  root: THREE.Group;
  mesh?: THREE.SkinnedMesh;
  bones: THREE.Bone[];
  boneRestPositions: THREE.Vector3[];
  pmxBones: PmxBone[];
  deformOrder: number[];
  ikDeformIndices: number[];
  grantDeformIndices: number[];
  dynamicBoneIndices: number[];
  bonesByName: Map<string, THREE.Bone>;
  morphIndexByName: Map<string, number>;
  envTintUniform: { value: THREE.Color };
  rimColorUniform: { value: THREE.Color };
  outlineStrengthUniform: { value: number };
  styleUniforms: CharacterStyleUniforms;
  setTextureAnisotropy: (anisotropy: number) => void;
  height: number;
  tris: number;
  getHeadWorldPosition: (out: THREE.Vector3) => boolean;
  getFootWorldPositions: (leftOut: THREE.Vector3, rightOut: THREE.Vector3) => boolean;
  updateCustom?: (
    dt: number,
    state: {
      pose: string;
      expression: string;
      lookX: number;
      lookY: number;
      lookAtEnabled: boolean;
      physicsEnabled: boolean;
      reactTimer: number;
      reactKind: 'poke' | 'headpat' | 'surprised' | 'greeting' | 'photo';
      walkBlend?: number;
      walkPhase?: number;
    }
  ) => void;
  dispose: () => void;
}

const TARGET_MODEL_HEIGHT = 1.68;

const FACE_MAT_RE = /(颜|顔|face|eye|目|白目|眉|睫|口|齿|歯|tongue|brow|lash)/i;
const SKIN_MAT_RE = /(肌|skin|body_s|腿|手)/i;
const OVERLAY_MAT_RE = /(\+|_hi|hi$|表情|star|fx|spark|blush|glow|eyehi)/i;

function createAnimeGradientTexture(kind: 'face' | 'skin' | 'body'): THREE.DataTexture {
  // Chromatic cel-shading ramp: warm peach shadow tint on skin/face, soft cool tint on outfits
  const width = 64;
  const data = new Uint8Array(width * 4);
  for (let i = 0; i < width; i++) {
    const t = i / (width - 1);
    let r: number;
    let g: number;
    let b: number;
    if (kind === 'face') {
      const k = t < 0.36 ? 0 : t < 0.56 ? (t - 0.36) / 0.2 : 1;
      r = 244 + k * 11;
      g = 232 + k * 23;
      b = 230 + k * 25;
    } else if (kind === 'skin') {
      const k = t < 0.4 ? 0 : t < 0.55 ? (t - 0.4) / 0.15 : 1;
      r = 228 + k * 27;
      g = 204 + k * 51;
      b = 200 + k * 55;
    } else {
      const k = t < 0.42 ? 0 : t < 0.54 ? (t - 0.42) / 0.12 : 1;
      r = 192 + k * 63;
      g = 196 + k * 59;
      b = 212 + k * 43;
    }
    data[i * 4] = Math.round(r);
    data[i * 4 + 1] = Math.round(g);
    data[i * 4 + 2] = Math.round(b);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const sharedGradients: Partial<Record<'face' | 'skin' | 'body', THREE.DataTexture>> = {};

function getGradient(kind: 'face' | 'skin' | 'body'): THREE.DataTexture {
  if (!sharedGradients[kind]) {
    sharedGradients[kind] = createAnimeGradientTexture(kind);
  }
  return sharedGradients[kind]!;
}

export async function loadPmxCharacter(
  pmxUrl: string,
  metaUrl: string | null,
  accentHex: string,
  onProgress?: (ratio: number) => void,
  customLoader?: {
    pmxBuffer?: ArrayBuffer;
    resolveTextureUrl?: (relPath: string) => string | null;
  },
  maxAnisotropy = 8
): Promise<LoadedCharacter> {
  onProgress?.(0.1);
  let buffer: ArrayBuffer;
  let meta: ModelMeta | null = null;

  if (customLoader?.pmxBuffer) {
    buffer = await maybeGunzip(customLoader.pmxBuffer);
  } else {
    const [pmxResp, metaResp] = await Promise.all([
      fetch(pmxUrl),
      metaUrl ? fetch(metaUrl).catch(() => null) : Promise.resolve(null),
    ]);
    if (!pmxResp.ok) throw new Error(`模型下载失败 (${pmxResp.status})`);
    meta = metaResp && metaResp.ok ? ((await metaResp.json()) as ModelMeta) : null;
    buffer = await maybeGunzip(await pmxResp.arrayBuffer());
  }

  onProgress?.(0.45);
  const pmx = parsePmx(buffer);
  onProgress?.(0.6);

  const baseDir = pmxUrl ? pmxUrl.slice(0, pmxUrl.lastIndexOf('/') + 1) : '';
  const texLoader = new THREE.TextureLoader();

  // Load only textures actually referenced by materials
  const neededTexIndices = new Set<number>();
  for (const mat of pmx.materials) {
    if (mat.textureIndex >= 0 && mat.textureIndex < pmx.textures.length) {
      neededTexIndices.add(mat.textureIndex);
    }
    if (
      (mat.sphereMode === 1 || mat.sphereMode === 2) &&
      mat.sphereTextureIndex >= 0 &&
      mat.sphereTextureIndex < pmx.textures.length
    ) {
      neededTexIndices.add(mat.sphereTextureIndex);
    }
  }

  const loadedTextures = new Map<number, THREE.Texture>();
  const texEntries = Array.from(neededTexIndices);
  let loadedCount = 0;

  // Lazy-load TGALoader ONLY if any PMX texture ends with .tga (keeps initial bundle ultra-small)
  const hasTga = texEntries.some((idx) => pmx.textures[idx]?.toLowerCase().endsWith('.tga'));
  let tgaLoader: { loadAsync: (url: string) => Promise<THREE.DataTexture> } | null = null;
  if (hasTga) {
    const { TGALoader } = await import('three/examples/jsm/loaders/TGALoader.js');
    tgaLoader = new TGALoader();
  }

  await Promise.all(
    texEntries.map(async (idx) => {
      const relPath = pmx.textures[idx];
      const url = customLoader?.resolveTextureUrl
        ? customLoader.resolveTextureUrl(relPath)
        : `${baseDir}${relPath}?v=2k`;
      if (!url) {
        loadedCount++;
        onProgress?.(0.6 + 0.35 * (loadedCount / Math.max(1, texEntries.length)));
        return;
      }
      try {
        const isTga = relPath.toLowerCase().endsWith('.tga');
        const tex =
          isTga && tgaLoader ? await tgaLoader.loadAsync(url) : await texLoader.loadAsync(url);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = Math.max(1, maxAnisotropy);
        tex.needsUpdate = true;
        loadedTextures.set(idx, tex);
      } catch {
        // Ignore broken optional texture
      } finally {
        loadedCount++;
        onProgress?.(0.6 + 0.35 * (loadedCount / Math.max(1, texEntries.length)));
      }
    })
  );

  const built = buildSkinnedCharacter(pmx, meta, loadedTextures, accentHex);
  onProgress?.(1.0);
  return built;
}

function buildSkinnedCharacter(
  pmx: ParsedPmx,
  meta: ModelMeta | null,
  loadedTextures: Map<number, THREE.Texture>,
  accentHex: string
): LoadedCharacter {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pmx.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(pmx.normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(pmx.uvs, 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(pmx.skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(pmx.skinWeights, 4));
  // Use 16-bit index buffers whenever vertexCount fits (halves GPU index memory & vertex fetch bandwidth!)
  if (pmx.vertexCount <= 65535) {
    geometry.setIndex(new THREE.Uint16BufferAttribute(new Uint16Array(pmx.indices), 1));
  } else {
    geometry.setIndex(new THREE.Uint32BufferAttribute(pmx.indices, 1));
  }

  // Build GPU morph targets for curated facial expressions (skip empty morphs to conserve mobile VRAM!)
  const morphIndexByName = new Map<string, number>();
  if (pmx.morphs.length > 0) {
    const morphPositions: THREE.Float32BufferAttribute[] = [];
    for (let i = 0; i < pmx.morphs.length; i++) {
      const m = pmx.morphs[i];
      if (m.indices.length === 0) continue;
      let maxAbs = 0;
      for (let k = 0; k < m.deltas.length; k++) {
        const a = Math.abs(m.deltas[k]);
        if (a > maxAbs) maxAbs = a;
      }
      if (maxAbs < 1e-5) continue;
      const arr = new Float32Array(pmx.vertexCount * 3);
      for (let k = 0; k < m.indices.length; k++) {
        const vi = m.indices[k];
        arr[vi * 3] = m.deltas[k * 3];
        arr[vi * 3 + 1] = m.deltas[k * 3 + 1];
        arr[vi * 3 + 2] = m.deltas[k * 3 + 2];
      }
      const attr = new THREE.Float32BufferAttribute(arr, 3);
      attr.name = m.name;
      morphIndexByName.set(m.name, morphPositions.length);
      morphPositions.push(attr);
    }
    if (morphPositions.length > 0) {
      geometry.morphAttributes.position = morphPositions;
      geometry.morphTargetsRelative = true;
    }
  }

  // Shared reactive uniforms across all materials of this character
  const envTintUniform = { value: new THREE.Color(1, 1, 1) };
  const rimColorUniform = { value: new THREE.Color(accentHex).lerp(new THREE.Color(0xffffff), 0.55) };
  const outlineStrengthUniform = { value: 0.42 };
  const styleUniforms: CharacterStyleUniforms = {
    styleMode: { value: 0 },
    specStrength: { value: 0 },
    contrast: { value: 1 },
    dissolveProgress: { value: 1.05 },
    mipBias: { value: -0.42 },
  };
  const minRawY = pmx.minY;
  const invRawH = 1 / Math.max(1.0, pmx.maxY - pmx.minY);

  const materials: THREE.MeshToonMaterial[] = [];
  let indexOffset = 0;

  for (let i = 0; i < pmx.materials.length; i++) {
    const pm = pmx.materials[i];
    geometry.addGroup(indexOffset, pm.faceIndexCount, i);
    indexOffset += pm.faceIndexCount;

    const tex = pm.textureIndex >= 0 ? loadedTextures.get(pm.textureIndex) ?? null : null;
    const texRel = pm.textureIndex >= 0 ? pmx.textures[pm.textureIndex] : '';
    const texInfo = meta?.textures?.[texRel];
    const sphereTex =
      (pm.sphereMode === 1 || pm.sphereMode === 2) && pm.sphereTextureIndex >= 0
        ? loadedTextures.get(pm.sphereTextureIndex) ?? null
        : null;

    const isFace = FACE_MAT_RE.test(pm.name) || FACE_MAT_RE.test(pm.nameEn);
    const isSkin = !isFace && (SKIN_MAT_RE.test(pm.name) || SKIN_MAT_RE.test(pm.nameEn));
    const isOverlay = OVERLAY_MAT_RE.test(pm.name) || OVERLAY_MAT_RE.test(pm.nameEn);
    const isDoubleSide = Boolean(pm.bitFlag & 0x01);

    const hasDiffuseAlpha = pm.diffuse[3] < 0.99;
    const hasTexAlpha = texInfo ? texInfo.hasAlpha : Boolean(tex && !meta);
    const hasPartialAlpha = Boolean(texInfo?.hasPartialAlpha);

    // Keep anime colors vibrant: avoid multiplying overly dark PMX diffuse colors against already-shaded textures
    const baseColor = new THREE.Color(
      Math.max(0.75, pm.diffuse[0]),
      Math.max(0.75, pm.diffuse[1]),
      Math.max(0.75, pm.diffuse[2])
    );

    const useTransparent = hasDiffuseAlpha || isOverlay || hasPartialAlpha;
    const useAlphaCutout = !useTransparent && hasTexAlpha;
    const gradientKind: 'face' | 'skin' | 'body' = isFace ? 'face' : isSkin ? 'skin' : 'body';

    const mat = new THREE.MeshToonMaterial({
      name: pm.name,
      color: baseColor,
      map: tex,
      gradientMap: getGradient(gradientKind),
      side: isDoubleSide ? THREE.DoubleSide : THREE.FrontSide,
      transparent: useTransparent,
      opacity: pm.diffuse[3],
      alphaTest: useAlphaCutout ? 0.36 : useTransparent ? 0.01 : 0,
      alphaToCoverage: useAlphaCutout,
      depthWrite: useTransparent ? !hasDiffuseAlpha && !isOverlay : true,
      polygonOffset: isOverlay,
      polygonOffsetFactor: isOverlay ? -1 : 0,
      polygonOffsetUnits: isOverlay ? -1 : 0,
    });

    // Inject MMD sphere map (spa/sph) + subtle anime rim light + single-pass ink contour + live camera tint
    const sphereMode = sphereTex ? pm.sphereMode : 0;
    const sphereStrength = sphereMode === 2 ? (isFace ? 0.2 : 0.34) : 0.45;
    const rimStrength = isFace ? 0.08 : isOverlay ? 0.0 : 0.24;
    const allowOutline = !isFace && !isOverlay && !hasDiffuseAlpha ? 1.0 : 0.0;

    mat.customProgramCacheKey = () => `anime-mmd-v4-${sphereMode}-${isFace ? 1 : 0}-${allowOutline}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uEnvTint = envTintUniform;
      shader.uniforms.uRimColor = rimColorUniform;
      shader.uniforms.uRimStrength = { value: rimStrength };
      shader.uniforms.uOutlineStrength = outlineStrengthUniform;
      shader.uniforms.uAllowOutline = { value: allowOutline };
      shader.uniforms.uStyleMode = styleUniforms.styleMode;
      shader.uniforms.uSpecStrength = styleUniforms.specStrength;
      shader.uniforms.uContrast = styleUniforms.contrast;
      shader.uniforms.uDissolve = styleUniforms.dissolveProgress;
      shader.uniforms.uMipBias = styleUniforms.mipBias;
      shader.uniforms.uMinRawY = { value: minRawY };
      shader.uniforms.uInvRawH = { value: invRawH };
      if (sphereTex && sphereMode > 0) {
        shader.uniforms.uSphereMap = { value: sphereTex };
        shader.uniforms.uSphereStrength = { value: sphereStrength };
      }

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nuniform float uMinRawY;\nuniform float uInvRawH;\nvarying float vNormHeight;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\nvNormHeight = clamp((position.y - uMinRawY) * uInvRawH, 0.0, 1.0);`
        );

      const extraUniforms = `
        uniform vec3 uEnvTint;
        uniform vec3 uRimColor;
        uniform float uRimStrength;
        uniform float uOutlineStrength;
        uniform float uAllowOutline;
        uniform float uStyleMode;
        uniform float uSpecStrength;
        uniform float uContrast;
        uniform float uDissolve;
        uniform float uMipBias;
        varying float vNormHeight;
        ${sphereTex && sphereMode > 0 ? 'uniform sampler2D uSphereMap;\nuniform float uSphereStrength;' : ''}
      `;

      const crispMapChunk = `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D( map, vMapUv, uMipBias );
          diffuseColor *= sampledDiffuseColor;
        #endif
      `;

      const extraEffect = `
        {
          // Pixel / holographic bottom-to-top materialize sweep
          if (uDissolve < 1.02) {
            float cellNoise = fract(sin(dot(floor(gl_FragCoord.xy * 0.22), vec2(12.9898, 78.233))) * 43758.5453) * 0.06;
            float cutoff = uDissolve + cellNoise;
            if (vNormHeight > cutoff) discard;
            float scanBand = smoothstep(0.08, 0.0, abs(vNormHeight - cutoff));
            outgoingLight += uRimColor * scanBand * 1.45;
          }

          vec3 mmdN = normalize(normal);
          vec3 mmdV = normalize(vViewPosition);
          float ndv = max(dot(mmdN, mmdV), 0.0);
          ${
            sphereTex && sphereMode === 2
              ? `vec2 spUv = mmdN.xy * 0.5 + 0.5;
                 vec3 spCol = texture2D(uSphereMap, spUv).rgb;
                 outgoingLight += spCol * uSphereStrength;`
              : sphereTex && sphereMode === 1
                ? `vec2 spUv = mmdN.xy * 0.5 + 0.5;
                   vec3 spCol = texture2D(uSphereMap, spUv).rgb;
                   outgoingLight *= mix(vec3(1.0), spCol, uSphereStrength);`
                : ''
          }
          // Screen-space derivative-sharpened anime ink contour (crisp thin edges, zero muddy halos!)
          float fw = clamp(fwidth(ndv) * 1.35, 0.025, 0.14);
          float inkEdge = (1.0 - smoothstep(0.11 - fw * 0.4, 0.17 + fw, ndv)) * uAllowOutline * uOutlineStrength;
          vec3 inkColor = outgoingLight * vec3(0.30, 0.27, 0.37);
          outgoingLight = mix(outgoingLight, inkColor, inkEdge);

          // PVC Figure Satin Specular & Sculpted Depth (uStyleMode == 2)
          if (uSpecStrength > 0.001) {
            vec3 figL = normalize(vec3(0.35, 0.72, 0.6));
            vec3 figH = normalize(figL + mmdV);
            float spec = pow(max(dot(mmdN, figH), 0.0), 26.0) * uSpecStrength * (0.35 + 0.65 * uAllowOutline);
            float crease = smoothstep(0.0, 0.55, ndv);
            outgoingLight *= mix(0.86, 1.03, crease);
            outgoingLight += vec3(1.0, 0.98, 0.96) * spec;
          }

          // Soft anime / cinematic rim highlight
          float rimPow = uStyleMode > 2.5 ? 2.5 : 3.4;
          float rimBoost = uStyleMode > 2.5 ? 1.55 : (uStyleMode > 0.5 && uStyleMode < 1.5 ? 0.55 : 1.0);
          float rimFactor = pow(1.0 - ndv, rimPow);
          outgoingLight += uRimColor * rimFactor * uRimStrength * rimBoost * (1.0 - inkEdge * 0.7);
          outgoingLight *= uEnvTint;

          // Filmic split-tone & S-curve contrast (uStyleMode == 3: cinema, or figure contrast boost)
          if (abs(uContrast - 1.0) > 0.005) {
            outgoingLight = clamp((outgoingLight - 0.5) * uContrast + 0.5, 0.0, 1.35);
          }
          if (uStyleMode > 2.5) {
            float luma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
            vec3 coolShadow = vec3(0.92, 0.96, 1.08);
            vec3 warmHi = vec3(1.06, 1.01, 0.94);
            outgoingLight *= mix(coolShadow, warmHi, smoothstep(0.2, 0.8, luma));
          }
        }
      `;

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${extraUniforms}`)
        .replace('#include <map_fragment>', crispMapChunk)
        .replace('#include <opaque_fragment>', `${extraEffect}\n#include <opaque_fragment>`);
    };

    materials.push(mat);
  }

  // Build Skeleton from PMX absolute bone coordinates
  const bones: THREE.Bone[] = [];
  const bonesByName = new Map<string, THREE.Bone>();

  for (let i = 0; i < pmx.bones.length; i++) {
    const b = new THREE.Bone();
    b.name = pmx.bones[i].name;
    bones.push(b);
    if (!bonesByName.has(b.name)) {
      bonesByName.set(b.name, b);
    }
  }

  const rootBone = new THREE.Bone();
  rootBone.name = '__pmx_root__';

  const boneRestPositions: THREE.Vector3[] = new Array(pmx.bones.length);
  for (let i = 0; i < pmx.bones.length; i++) {
    const pb = pmx.bones[i];
    const bone = bones[i];
    const pi = pb.parentIndex;
    if (pi >= 0 && pi < bones.length && pi !== i) {
      const parentPos = pmx.bones[pi].position;
      bone.position.set(
        pb.position[0] - parentPos[0],
        pb.position[1] - parentPos[1],
        pb.position[2] - parentPos[2]
      );
      bones[pi].add(bone);
    } else {
      bone.position.set(pb.position[0], pb.position[1], pb.position[2]);
      rootBone.add(bone);
    }
    boneRestPositions[i] = bone.position.clone();
  }

  // MMD deformation evaluation order: (afterPhysics, layer, boneIndex)
  const deformOrder = pmx.bones.map((_, idx) => idx);
  deformOrder.sort((a, b) => {
    const ba = pmx.bones[a];
    const bb = pmx.bones[b];
    const pa = ba.afterPhysics ? 1 : 0;
    const pb = bb.afterPhysics ? 1 : 0;
    if (pa !== pb) return pa - pb;
    if (ba.layer !== bb.layer) return ba.layer - bb.layer;
    return a - b;
  });

  // Pre-filter IK and Grant-Parent bone indices in exact PMX evaluation order (~30 bones vs 500+!)
  const ikDeformIndices: number[] = [];
  const grantDeformIndices: number[] = [];
  for (let k = 0; k < deformOrder.length; k++) {
    const idx = deformOrder[k];
    const pb = pmx.bones[idx];
    if (pb.ik) ikDeformIndices.push(idx);
    if (pb.grantParentIndex >= 0 && pb.grantParentIndex < bones.length && pb.grantParentIndex !== idx && Math.abs(pb.grantRatio) > 1e-5) {
      grantDeformIndices.push(idx);
    }
  }

  const mesh = new THREE.SkinnedMesh(geometry, materials);
  mesh.frustumCulled = false; // prevents popping during pose / morph updates
  mesh.add(rootBone);

  const skeleton = new THREE.Skeleton(bones);
  mesh.updateMatrixWorld(true);
  mesh.bind(skeleton);

  // Normalize height to TARGET_MODEL_HEIGHT with feet resting cleanly on y = 0
  const rawHeight = Math.max(1.0, pmx.maxY - pmx.minY);
  const scale = TARGET_MODEL_HEIGHT / rawHeight;

  const root = new THREE.Group();
  mesh.scale.setScalar(scale);
  mesh.position.y = -pmx.minY * scale;
  root.add(mesh);

  const setTextureAnisotropy = (anisotropy: number) => {
    const val = Math.max(1, anisotropy);
    for (const t of loadedTextures.values()) {
      if (t.anisotropy !== val) {
        t.anisotropy = val;
        t.needsUpdate = true;
      }
    }
  };

  const dispose = () => {
    geometry.dispose();
    for (const m of materials) m.dispose();
    for (const t of loadedTextures.values()) t.dispose();
    skeleton.dispose();
  };

  const headBone = bonesByName.get('頭');
  const leftFootBone = bonesByName.get('左足首') ?? bonesByName.get('左足先EX') ?? bonesByName.get('左足ＩＫ');
  const rightFootBone = bonesByName.get('右足首') ?? bonesByName.get('右足先EX') ?? bonesByName.get('右足ＩＫ');

  const getHeadWorldPosition = (out: THREE.Vector3): boolean => {
    if (headBone) {
      headBone.getWorldPosition(out);
      return true;
    }
    root.getWorldPosition(out);
    out.y += TARGET_MODEL_HEIGHT * 0.86;
    return true;
  };

  const getFootWorldPositions = (leftOut: THREE.Vector3, rightOut: THREE.Vector3): boolean => {
    if (leftFootBone && rightFootBone) {
      leftFootBone.getWorldPosition(leftOut);
      rightFootBone.getWorldPosition(rightOut);
      return true;
    }
    root.getWorldPosition(leftOut);
    rightOut.copy(leftOut);
    leftOut.x += 0.11;
    rightOut.x -= 0.11;
    return false;
  };

  return {
    kind: 'pmx',
    root,
    mesh,
    bones,
    boneRestPositions,
    pmxBones: pmx.bones,
    deformOrder,
    ikDeformIndices,
    grantDeformIndices,
    dynamicBoneIndices: pmx.dynamicBoneIndices,
    bonesByName,
    morphIndexByName,
    envTintUniform,
    rimColorUniform,
    outlineStrengthUniform,
    styleUniforms,
    setTextureAnisotropy,
    height: TARGET_MODEL_HEIGHT,
    tris: Math.round(pmx.indices.length / 3),
    getHeadWorldPosition,
    getFootWorldPositions,
    dispose,
  };
}
