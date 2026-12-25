export interface PmxMaterial {
  name: string;
  nameEn: string;
  diffuse: [number, number, number, number];
  specular: [number, number, number];
  shininess: number;
  ambient: [number, number, number];
  bitFlag: number;
  edgeColor: [number, number, number, number];
  edgeSize: number;
  textureIndex: number;
  sphereTextureIndex: number;
  sphereMode: number; // 0: none, 1: mul, 2: add, 3: subTex
  toonFlag: number;
  toonIndex: number;
  faceIndexCount: number;
}

export interface PmxIkLink {
  boneIndex: number;
  hasLimit: boolean;
  minAngle: [number, number, number]; // converted to right-handed Euler limits
  maxAngle: [number, number, number];
}

export interface PmxIkData {
  targetBoneIndex: number;
  loopCount: number;
  angleLimit: number;
  links: PmxIkLink[];
}

export interface PmxBone {
  name: string;
  nameEn: string;
  position: [number, number, number]; // already right-handed (+Z forward)
  parentIndex: number;
  layer: number;
  flag: number;
  grantParentIndex: number;
  grantRatio: number;
  grantRotation: boolean;
  grantTranslation: boolean;
  afterPhysics: boolean;
  ik: PmxIkData | null;
}

export interface PmxVertexMorph {
  name: string;
  indices: Uint32Array;
  deltas: Float32Array; // 3 floats per index, right-handed
}

export interface ParsedPmx {
  name: string;
  vertexCount: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
  indices: Uint32Array;
  textures: string[];
  materials: PmxMaterial[];
  bones: PmxBone[];
  morphs: PmxVertexMorph[];
  dynamicBoneIndices: number[];
  minY: number;
  maxY: number;
}

// Curated morph names to bake into GPU morph targets (keeps mobile VRAM tiny!)
const ACTIVE_MORPH_NAMES = new Set([
  'まばたき',
  '笑い',
  '笑い目',
  'ウィンク',
  'ウィンク右',
  'ウィンク２',
  'ｳｨﾝｸ',
  'びっくり',
  'びっくり左',
  'びっくり右',
  'じと目',
  'にこり',
  'にこり左',
  'にこり右',
  '怒り',
  '怒り左',
  '怒り右',
  '怒り目',
  '困る',
  '困る左',
  '困る右',
  '悲しい',
  '悲い目',
  'あ',
  'あ２',
  'い',
  'う',
  'え',
  'お',
  'ワ',
  '∧',
  '微笑み',
  '照れ',
  '赤面',
  '上',
  '下',
  '前',
  '口角上げ',
  '口角下げ',
  '口横広げ',
  '口横狭げ',
  '口上',
  '口下',
]);

class BinaryReader {
  private view: DataView;
  private bytes: Uint8Array;
  public offset = 0;
  private utf16 = new TextDecoder('utf-16le');
  private utf8 = new TextDecoder('utf-8');

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
  }

  readUint8(): number {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readInt8(): number {
    const v = this.view.getInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readUint16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readInt16(): number {
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readInt32(): number {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat32(): number {
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  skip(n: number): void {
    this.offset += n;
  }

  readIndex(size: number, unsigned = false): number {
    if (size === 1) return unsigned ? this.readUint8() : this.readInt8();
    if (size === 2) return unsigned ? this.readUint16() : this.readInt16();
    return this.readInt32();
  }

  readText(encoding: number): string {
    const len = this.readInt32();
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return encoding === 0 ? this.utf16.decode(slice) : this.utf8.decode(slice);
  }
}

export function parsePmx(buffer: ArrayBuffer): ParsedPmx {
  const r = new BinaryReader(buffer);

  // Signature "PMX "
  const sig =
    String.fromCharCode(r.readUint8(), r.readUint8(), r.readUint8(), r.readUint8());
  if (sig !== 'PMX ') {
    throw new Error(`Invalid PMX header: ${sig}`);
  }
  r.readFloat32(); // version (2.0 or 2.1)

  const globalsCount = r.readUint8();
  const globals: number[] = [];
  for (let i = 0; i < globalsCount; i++) globals.push(r.readUint8());
  const [enc, addUv, vIdxSize, tIdxSize, mIdxSize, bIdxSize, morphIdxSize, rbIdxSize] = globals;

  const modelName = r.readText(enc);
  r.readText(enc); // modelNameEn
  r.readText(enc); // comment
  r.readText(enc); // commentEn

  // 1. Vertices
  const vertexCount = r.readInt32();
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);

  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < vertexCount; i++) {
    const px = r.readFloat32();
    const py = r.readFloat32();
    const pz = -r.readFloat32(); // LH -> RH (+Z forward)
    positions[i * 3] = px;
    positions[i * 3 + 1] = py;
    positions[i * 3 + 2] = pz;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;

    normals[i * 3] = r.readFloat32();
    normals[i * 3 + 1] = r.readFloat32();
    normals[i * 3 + 2] = -r.readFloat32();

    uvs[i * 2] = r.readFloat32();
    uvs[i * 2 + 1] = 1.0 - r.readFloat32();

    if (addUv > 0) r.skip(addUv * 16);

    const wt = r.readUint8();
    const bi = i * 4;
    if (wt === 0) {
      const b0 = r.readIndex(bIdxSize);
      skinIndices[bi] = b0 >= 0 ? b0 : 0;
      skinWeights[bi] = 1.0;
    } else if (wt === 1 || wt === 3) {
      const b0 = r.readIndex(bIdxSize);
      const b1 = r.readIndex(bIdxSize);
      const w0 = r.readFloat32();
      if (wt === 3) r.skip(36); // SDEF C, R0, R1
      const w1 = 1.0 - w0;
      skinIndices[bi] = b0 >= 0 ? b0 : 0;
      skinIndices[bi + 1] = b1 >= 0 ? b1 : 0;
      skinWeights[bi] = b0 >= 0 ? w0 : 0;
      skinWeights[bi + 1] = b1 >= 0 ? w1 : 0;
      const sum = skinWeights[bi] + skinWeights[bi + 1];
      if (sum > 0) {
        skinWeights[bi] /= sum;
        skinWeights[bi + 1] /= sum;
      } else {
        skinWeights[bi] = 1.0;
      }
    } else if (wt === 2 || wt === 4) {
      const b0 = r.readIndex(bIdxSize);
      const b1 = r.readIndex(bIdxSize);
      const b2 = r.readIndex(bIdxSize);
      const b3 = r.readIndex(bIdxSize);
      const w0 = b0 >= 0 ? r.readFloat32() : (r.readFloat32(), 0);
      const w1 = b1 >= 0 ? r.readFloat32() : (r.readFloat32(), 0);
      const w2 = b2 >= 0 ? r.readFloat32() : (r.readFloat32(), 0);
      const w3 = b3 >= 0 ? r.readFloat32() : (r.readFloat32(), 0);
      const sum = w0 + w1 + w2 + w3;
      skinIndices[bi] = b0 >= 0 ? b0 : 0;
      skinIndices[bi + 1] = b1 >= 0 ? b1 : 0;
      skinIndices[bi + 2] = b2 >= 0 ? b2 : 0;
      skinIndices[bi + 3] = b3 >= 0 ? b3 : 0;
      if (sum > 0) {
        skinWeights[bi] = w0 / sum;
        skinWeights[bi + 1] = w1 / sum;
        skinWeights[bi + 2] = w2 / sum;
        skinWeights[bi + 3] = w3 / sum;
      } else {
        skinWeights[bi] = 1.0;
      }
    }
    r.skip(4); // edge scale
  }

  // 2. Faces (reverse triangle winding for Z flip)
  const indexCount = r.readInt32();
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i += 3) {
    const i0 = r.readIndex(vIdxSize, true);
    const i1 = r.readIndex(vIdxSize, true);
    const i2 = r.readIndex(vIdxSize, true);
    indices[i] = i0;
    indices[i + 1] = i2;
    indices[i + 2] = i1;
  }

  // 3. Textures
  const textureCount = r.readInt32();
  const textures: string[] = [];
  for (let i = 0; i < textureCount; i++) {
    textures.push(r.readText(enc).replace(/\\/g, '/'));
  }

  // 4. Materials
  const materialCount = r.readInt32();
  const materials: PmxMaterial[] = [];
  for (let i = 0; i < materialCount; i++) {
    const name = r.readText(enc);
    const nameEn = r.readText(enc);
    const diffuse: [number, number, number, number] = [
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
    ];
    const specular: [number, number, number] = [
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
    ];
    const shininess = r.readFloat32();
    const ambient: [number, number, number] = [
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
    ];
    const bitFlag = r.readUint8();
    const edgeColor: [number, number, number, number] = [
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
      r.readFloat32(),
    ];
    const edgeSize = r.readFloat32();
    const textureIndex = r.readIndex(tIdxSize);
    const sphereTextureIndex = r.readIndex(tIdxSize);
    const sphereMode = r.readUint8();
    const toonFlag = r.readUint8();
    const toonIndex = toonFlag === 1 ? r.readUint8() : r.readIndex(tIdxSize);
    r.readText(enc); // memo
    const faceIndexCount = r.readInt32();

    materials.push({
      name,
      nameEn,
      diffuse,
      specular,
      shininess,
      ambient,
      bitFlag,
      edgeColor,
      edgeSize,
      textureIndex,
      sphereTextureIndex,
      sphereMode,
      toonFlag,
      toonIndex,
      faceIndexCount,
    });
  }

  // 5. Bones (parse full layer, grant-parent, and IK chain definitions)
  const boneCount = r.readInt32();
  const bones: PmxBone[] = [];
  for (let i = 0; i < boneCount; i++) {
    const name = r.readText(enc);
    const nameEn = r.readText(enc);
    const px = r.readFloat32();
    const py = r.readFloat32();
    const pz = -r.readFloat32();
    const parentIndex = r.readIndex(bIdxSize);
    const layer = r.readInt32();
    const flag = r.readUint16();

    if (flag & 0x0001) {
      r.skip(bIdxSize);
    } else {
      r.skip(12);
    }

    const grantRotation = Boolean(flag & 0x0100);
    const grantTranslation = Boolean(flag & 0x0200);
    let grantParentIndex = -1;
    let grantRatio = 0;
    if (grantRotation || grantTranslation) {
      grantParentIndex = r.readIndex(bIdxSize);
      grantRatio = r.readFloat32();
    }

    if (flag & 0x0400) r.skip(12); // fixed axis
    if (flag & 0x0800) r.skip(24); // local axis
    if (flag & 0x2000) r.skip(4); // external parent

    let ik: PmxIkData | null = null;
    if (flag & 0x0020) {
      const targetBoneIndex = r.readIndex(bIdxSize);
      const loopCount = r.readInt32();
      const angleLimit = r.readFloat32();
      const linkCount = r.readInt32();
      const links: PmxIkLink[] = [];
      for (let l = 0; l < linkCount; l++) {
        const boneIndex = r.readIndex(bIdxSize);
        const hasLimit = r.readUint8() !== 0;
        let minAngle: [number, number, number] = [0, 0, 0];
        let maxAngle: [number, number, number] = [0, 0, 0];
        if (hasLimit) {
          const minX = r.readFloat32();
          const minY = r.readFloat32();
          const minZ = r.readFloat32();
          const maxX = r.readFloat32();
          const maxY = r.readFloat32();
          const maxZ = r.readFloat32();
          // LH -> RH reflection across XY plane negates X and Y rotations
          minAngle = [-maxX, -maxY, minZ];
          maxAngle = [-minX, -minY, maxZ];
        }
        links.push({ boneIndex, hasLimit, minAngle, maxAngle });
      }
      ik = { targetBoneIndex, loopCount, angleLimit, links };
    }

    bones.push({
      name,
      nameEn,
      position: [px, py, pz],
      parentIndex,
      layer,
      flag,
      grantParentIndex,
      grantRatio,
      grantRotation,
      grantTranslation,
      afterPhysics: Boolean(flag & 0x1000),
      ik,
    });
  }

  // 6. Morphs (parse vertex & group morphs, retain active facial expressions)
  const morphCount = r.readInt32();
  interface RawMorph {
    name: string;
    type: number;
    group?: Array<{ index: number; ratio: number }>;
    vertex?: { indices: Uint32Array; deltas: Float32Array };
  }
  const rawMorphs: RawMorph[] = [];
  const skipSizes: Record<number, number> = {
    2: bIdxSize + 28,
    3: vIdxSize + 16,
    4: vIdxSize + 16,
    5: vIdxSize + 16,
    6: vIdxSize + 16,
    7: vIdxSize + 16,
    8: mIdxSize + 1 + 16 + 12 + 4 + 12 + 16 + 4 + 16 + 16 + 16,
    9: morphIdxSize + 4,
    10: rbIdxSize + 1 + 24,
  };

  for (let i = 0; i < morphCount; i++) {
    const name = r.readText(enc);
    r.readText(enc); // nameEn
    r.skip(1); // panel
    const type = r.readUint8();
    const count = r.readInt32();

    if (type === 0) {
      const group: Array<{ index: number; ratio: number }> = [];
      for (let k = 0; k < count; k++) {
        group.push({ index: r.readIndex(morphIdxSize), ratio: r.readFloat32() });
      }
      rawMorphs.push({ name, type, group });
    } else if (type === 1) {
      const mIndices = new Uint32Array(count);
      const mDeltas = new Float32Array(count * 3);
      for (let k = 0; k < count; k++) {
        mIndices[k] = r.readIndex(vIdxSize, true);
        mDeltas[k * 3] = r.readFloat32();
        mDeltas[k * 3 + 1] = r.readFloat32();
        mDeltas[k * 3 + 2] = -r.readFloat32();
      }
      rawMorphs.push({ name, type, vertex: { indices: mIndices, deltas: mDeltas } });
    } else {
      const entrySize = skipSizes[type] ?? 0;
      r.skip(count * entrySize);
      rawMorphs.push({ name, type });
    }
  }

  // Resolve curated facial morphs (flattening group morphs if needed)
  const collectVertexDeltas = (
    idx: number,
    weight: number,
    acc: Map<number, [number, number, number]>,
    depth = 0
  ) => {
    if (depth > 3 || idx < 0 || idx >= rawMorphs.length) return;
    const m = rawMorphs[idx];
    if (m.type === 1 && m.vertex) {
      const { indices: mi, deltas: md } = m.vertex;
      for (let k = 0; k < mi.length; k++) {
        const vi = mi[k];
        const dx = md[k * 3] * weight;
        const dy = md[k * 3 + 1] * weight;
        const dz = md[k * 3 + 2] * weight;
        const cur = acc.get(vi);
        if (cur) {
          cur[0] += dx;
          cur[1] += dy;
          cur[2] += dz;
        } else {
          acc.set(vi, [dx, dy, dz]);
        }
      }
    } else if (m.type === 0 && m.group) {
      for (const child of m.group) {
        collectVertexDeltas(child.index, weight * child.ratio, acc, depth + 1);
      }
    }
  };

  const morphs: PmxVertexMorph[] = [];
  const addedNames = new Set<string>();
  for (let i = 0; i < rawMorphs.length; i++) {
    const m = rawMorphs[i];
    if (!ACTIVE_MORPH_NAMES.has(m.name) || addedNames.has(m.name)) continue;
    const acc = new Map<number, [number, number, number]>();
    collectVertexDeltas(i, 1.0, acc);
    if (acc.size === 0) continue;
    const mIndices = new Uint32Array(acc.size);
    const mDeltas = new Float32Array(acc.size * 3);
    let ptr = 0;
    for (const [vi, d] of acc) {
      mIndices[ptr] = vi;
      mDeltas[ptr * 3] = d[0];
      mDeltas[ptr * 3 + 1] = d[1];
      mDeltas[ptr * 3 + 2] = d[2];
      ptr++;
    }
    morphs.push({ name: m.name, indices: mIndices, deltas: mDeltas });
    addedNames.add(m.name);
  }

  // 7. Skip Display Frames and parse Rigid Bodies to identify secondary physics bones (hair/ribbons/skirts)
  const dynamicBoneSet = new Set<number>();
  const EXCLUDE_SPRING_RE =
    /(胸|乳|尻|臀|腰|腹|背|首|頭|头|目|眼|眉|口|舌|歯|齿|肩|腕|ひじ|肘|手|指|足|脚|ひざ|膝|つま先|センター|グルーブ|全ての親|上半身|下半身|操作中心|IK|ＩＫ)/i;

  try {
    if (r.offset + 4 <= buffer.byteLength) {
      const dispCount = r.readInt32();
      for (let i = 0; i < dispCount && r.offset < buffer.byteLength; i++) {
        r.readText(enc);
        r.readText(enc);
        r.skip(1); // special flag
        const elemCount = r.readInt32();
        for (let k = 0; k < elemCount; k++) {
          const elemType = r.readUint8();
          r.skip(elemType === 0 ? bIdxSize : morphIdxSize);
        }
      }
    }

    if (r.offset + 4 <= buffer.byteLength) {
      const rbCount = r.readInt32();
      for (let i = 0; i < rbCount && r.offset < buffer.byteLength; i++) {
        r.readText(enc); // name
        r.readText(enc); // nameEn
        const boneIdx = r.readIndex(bIdxSize);
        // group(1) + mask(2) + shape(1) + size(12) + pos(12) + rot(12) + mass(4) + damp(4+4) + rest(4) + fric(4) = 60 bytes
        r.skip(60);
        const mode = r.readUint8(); // 0=kinematic, 1=dynamic, 2=bone+dynamic
        if ((mode === 1 || mode === 2) && boneIdx >= 0 && boneIdx < bones.length) {
          const b = bones[boneIdx];
          if (!EXCLUDE_SPRING_RE.test(b.name) && !b.ik && b.grantParentIndex < 0) {
            dynamicBoneSet.add(boneIdx);
          }
        }
      }
    }
  } catch {
    // Rigid body section is optional on truncated PMX files
  }

  return {
    name: modelName,
    vertexCount,
    positions,
    normals,
    uvs,
    skinIndices,
    skinWeights,
    indices,
    textures,
    materials,
    bones,
    morphs,
    dynamicBoneIndices: Array.from(dynamicBoneSet),
    minY: isFinite(minY) ? minY : 0,
    maxY: isFinite(maxY) ? maxY : 20,
  };
}
