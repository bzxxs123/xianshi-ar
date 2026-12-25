import { unzip } from 'fflate';
import type { CatalogEntry, ModelFormat, MotionEntry } from '../types';
import { inspectVmdBuffer, type VmdSummary } from './vmdPlayer';

export interface ImportedCharacterAsset {
  entry: CatalogEntry;
  kind: ModelFormat;
  pmxBuffer?: ArrayBuffer;
  modelUrl?: string;
  resolveTextureUrl?: (relPath: string) => string | null;
  resolveResourceUrl?: (reqUrl: string) => string;
  revokeAll: () => void;
}

export interface ImportedMotionAsset {
  entry: MotionEntry;
  revokeAll: () => void;
}

export interface LocalImportResult {
  characters: ImportedCharacterAsset[];
  motions: ImportedMotionAsset[];
  standaloneAudio?: { name: string; url: string; revoke: () => void };
  summary: {
    ignoredCameraVmds: number;
    mergedFaceVmds: number;
    audioCount: number;
  };
}

interface VirtualFile {
  name: string;
  relPath: string;
  altRelPaths: string[]; // Handles GBK & Shift-JIS ZIP filenames without garbled textures!
  sourceLabel?: string; // Outer archive display stem for naming generic files like "动作.vmd"
  size: number;
  getBlob: () => Blob;
  getArrayBuffer: () => Promise<ArrayBuffer>;
}

const ACCENT_PALETTE = ['#58b4ff', '#f26b8a', '#b685ff', '#4fd1c5', '#f6ad55', '#fb7185'];
const TEX_RE = /\.(png|jpg|jpeg|webp|bmp|gif|tga)$/i;
const AUDIO_RE = /\.(wav|mp3|ogg|m4a|flac|aac)$/i;
const SUB_PROP_RE = /(武器|weapon|stage|场景|背景|附件|道具|prop)/i;
const GENERIC_VMD_NAME_RE = /^(动作|動作|motion|dance|vmd|本体|主动作|动作数据|動作データ|motiondata|1|main)$/i;
const PRIMARY_VMD_HINT_RE = /(1p|本体|主动作|动作|動作|dance|motion|main|标准|標準|完整|full)/i;
const SECONDARY_VMD_HINT_RE =
  /(2p|3p|4p|sub|副|备用|仅手|手部|手指|hand|finger|脚部|高跟|道具|prop|weapon|武器|辅助|表情|口型|face|lip|camera|cam|镜头|カメラ|视角|視点)/i;
const LIP_HINT_RE = /(口型|口パク|lip|リップ)/i;
const NON_MAIN_AUDIO_RE = /(sfx|se\b|音效|试听|preview|声效|voice|提示音)/i;
const INST_AUDIO_RE = /(off[\s_-]?vocal|inst\b|instrumental|伴奏|纯音乐|カラオケ)/i;
const MMD_KEYWORD_RE =
  /(モーション|カメラ|表情|リップ|動作|动作|镜头|音频|音源|音乐|伴奏|高跟|修脚|口型|模型|贴图|武器|人物|原曲|配布|利用規約|説明)/;

let importCounter = 0;

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
let gbkStrict: TextDecoder | null = null;
let gbkLoose: TextDecoder | null = null;
let sjisStrict: TextDecoder | null = null;
let sjisLoose: TextDecoder | null = null;
try {
  gbkStrict = new TextDecoder('gb18030', { fatal: true });
  gbkLoose = new TextDecoder('gb18030');
} catch {
  gbkStrict = null;
  gbkLoose = null;
}
try {
  sjisStrict = new TextDecoder('shift_jis', { fatal: true });
  sjisLoose = new TextDecoder('shift_jis');
} catch {
  sjisStrict = null;
  sjisLoose = null;
}

function mimeFromFilename(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}

function getDir(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(0, idx) : '';
}

function getStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).trim();
}

function extractSlotTag(name: string): string | null {
  const m = name.match(/(?:^|[\s_\-([{（【])([1-4]p|[ab]人|男|女)(?:$|[\s_\-)\]}）】.])/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Scores a decoded string candidate to distinguish Shift-JIS (Japanese MMD zips) vs GBK (Chinese zips).
 */
function scoreDecodedName(rawBytes: Uint8Array, strictDec: TextDecoder | null, looseDec: TextDecoder | null): number {
  if (!looseDec) return -1e6;
  let score = 0;
  let text = '';
  if (strictDec) {
    try {
      text = strictDec.decode(rawBytes);
      score += 40;
    } catch {
      text = looseDec.decode(rawBytes);
      score -= 180;
    }
  } else {
    text = looseDec.decode(rawBytes);
  }

  if (MMD_KEYWORD_RE.test(text)) score += 60;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0xfffd) {
      score -= 120;
    } else if ((c >= 0x3040 && c <= 0x309f) || (c >= 0x30a0 && c <= 0x30ff)) {
      // Hiragana / full-width Katakana: very strong indicator of genuine Japanese Shift-JIS!
      score += 18;
    } else if (c >= 0xff61 && c <= 0xff9f) {
      // Half-width Katakana (often appears when GBK bytes are misread as Shift-JIS)
      score -= 10;
    } else if (c >= 0x4e00 && c <= 0x9fff) {
      // Common CJK Unified Ideographs
      score += 3;
      // Penalize frequent Shift-JIS-Katakana-read-as-GBK mojibake block (U+50C0..U+513F, e.g. 僇儊儔 儌乕僔儑儞)
      if (c >= 0x50c0 && c <= 0x513f) score -= 9;
    } else if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) {
      score -= 40;
    }
  }
  return score;
}

interface CentralDirInfo {
  rawNameMap: Map<string, { bytes: Uint8Array; isUtf8: boolean }>;
  hasEncryptedFiles: boolean;
}

/**
 * Properly locates the ZIP End of Central Directory (EOCD) from the end of the buffer and reads
 * only real Central Directory headers — avoiding false magic matches inside compressed payloads!
 */
function parseZipCentralDirectory(raw: Uint8Array): CentralDirInfo {
  const rawNameMap = new Map<string, { bytes: Uint8Array; isUtf8: boolean }>();
  let hasEncryptedFiles = false;
  if (raw.length < 22) return { rawNameMap, hasEncryptedFiles };

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  // Locate EOCD signature PK\x05\x06 scanning backwards (max comment length = 65535)
  const minPos = Math.max(0, raw.length - 65557);
  let eocdPos = -1;
  for (let i = raw.length - 22; i >= minPos; i--) {
    if (
      raw[i] === 0x50 &&
      raw[i + 1] === 0x4b &&
      raw[i + 2] === 0x05 &&
      raw[i + 3] === 0x06
    ) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= raw.length) {
        eocdPos = i;
        break;
      }
    }
  }

  if (eocdPos < 0) return { rawNameMap, hasEncryptedFiles };

  let cdSize = view.getUint32(eocdPos + 12, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);

  // Basic ZIP64 EOCD handling if standard fields are saturated
  if ((cdOffset === 0xffffffff || cdSize === 0xffffffff) && eocdPos >= 20) {
    const locPos = eocdPos - 20;
    if (
      raw[locPos] === 0x50 &&
      raw[locPos + 1] === 0x4b &&
      raw[locPos + 2] === 0x06 &&
      raw[locPos + 3] === 0x07
    ) {
      const z64Off = Number(view.getBigUint64(locPos + 8, true));
      if (
        z64Off >= 0 &&
        z64Off + 56 <= raw.length &&
        raw[z64Off] === 0x50 &&
        raw[z64Off + 1] === 0x4b &&
        raw[z64Off + 2] === 0x06 &&
        raw[z64Off + 3] === 0x06
      ) {
        cdSize = Number(view.getBigUint64(z64Off + 40, true));
        cdOffset = Number(view.getBigUint64(z64Off + 48, true));
      }
    }
  }

  if (cdOffset < 0 || cdOffset >= raw.length) return { rawNameMap, hasEncryptedFiles };
  const cdEnd = Math.min(raw.length, cdOffset + cdSize);

  let pos = cdOffset;
  while (pos + 46 <= cdEnd) {
    if (
      raw[pos] !== 0x50 ||
      raw[pos + 1] !== 0x4b ||
      raw[pos + 2] !== 0x01 ||
      raw[pos + 3] !== 0x02
    ) {
      break;
    }
    const flags = view.getUint16(pos + 8, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const start = pos + 46;
    if (start + nameLen > raw.length) break;

    const nameBytes = raw.subarray(start, start + nameLen);
    const isUtf8 = Boolean(flags & 0x0800);

    let latinKey = '';
    for (let k = 0; k < nameBytes.length; k++) latinKey += String.fromCharCode(nameBytes[k]);
    const isDir = latinKey.endsWith('/');
    if (!isDir && (flags & 0x0001) && compSize > 0) {
      hasEncryptedFiles = true;
    }

    const info = { bytes: nameBytes, isUtf8 };
    rawNameMap.set(latinKey, info);
    if (isUtf8) {
      try {
        rawNameMap.set(utf8Strict.decode(nameBytes), info);
      } catch {
        // Ignore malformed UTF-8
      }
    }

    pos = start + nameLen + extraLen + commentLen;
  }

  return { rawNameMap, hasEncryptedFiles };
}

function assertSupportedZipBytes(raw: Uint8Array): void {
  if (raw.length >= 4 && raw[0] === 0x52 && raw[1] === 0x61 && raw[2] === 0x72 && raw[3] === 0x21) {
    throw new Error('该文件实际为 RAR 压缩包，浏览器无法直接解压，请先解压后再选择文件导入');
  }
  if (
    raw.length >= 6 &&
    raw[0] === 0x37 &&
    raw[1] === 0x7a &&
    raw[2] === 0xbc &&
    raw[3] === 0xaf &&
    raw[4] === 0x27 &&
    raw[5] === 0x1c
  ) {
    throw new Error('该文件为 7z 压缩包，浏览器无法直接解压，请先解压后再导入');
  }
}

/**
 * Extracts raw ZIP bytes into VirtualFiles, automatically choosing between UTF-8, GB18030 (Chinese),
 * and Shift-JIS (Japanese) across the archive, and recursively unpacking nested .zip files (depth <= 2).
 */
async function extractZipBytesToVirtualFiles(
  raw: Uint8Array,
  outerLabel: string,
  prefixDir = '',
  depth = 0
): Promise<VirtualFile[]> {
  assertSupportedZipBytes(raw);

  const cdInfo = parseZipCentralDirectory(raw);
  if (cdInfo.hasEncryptedFiles) {
    throw new Error('该压缩包带有密码保护，请先输入密码解压后再选择文件导入');
  }

  const unzipped = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(
      raw,
      {
        filter: (file) => !file.name.startsWith('__MACOSX/') && !file.name.endsWith('/'),
      },
      (err, data) => {
        if (err) reject(err);
        else resolve(data);
      }
    );
  });

  // Determine archive-wide best legacy encoding (GBK vs Shift-JIS) across all non-UTF8 entries
  let totalGbkScore = 0;
  let totalSjisScore = 0;
  const entryMeta = new Map<string, { bytes: Uint8Array; isUtf8: boolean }>();

  for (const entryKey of Object.keys(unzipped)) {
    const info = cdInfo.rawNameMap.get(entryKey);
    if (!info) continue;
    entryMeta.set(entryKey, info);
    if (!info.isUtf8) {
      let validUtf8 = false;
      try {
        utf8Strict.decode(info.bytes);
        validUtf8 = true;
      } catch {
        validUtf8 = false;
      }
      if (!validUtf8) {
        totalGbkScore += scoreDecodedName(info.bytes, gbkStrict, gbkLoose);
        totalSjisScore += scoreDecodedName(info.bytes, sjisStrict, sjisLoose);
      }
    }
  }

  const preferSjis = totalSjisScore > totalGbkScore;
  const out: VirtualFile[] = [];

  for (const [entryKey, bytes] of Object.entries(unzipped)) {
    if (!bytes || bytes.length === 0) continue;
    const info = entryMeta.get(entryKey);

    let bestPath = entryKey.replace(/\\/g, '/');
    const altPaths: string[] = [bestPath];

    if (info) {
      let decodedUtf8: string | null = null;
      try {
        decodedUtf8 = utf8Strict.decode(info.bytes).replace(/\\/g, '/');
      } catch {
        decodedUtf8 = null;
      }

      if (info.isUtf8 || decodedUtf8 !== null) {
        bestPath = decodedUtf8 ?? bestPath;
        altPaths.push(bestPath);
      } else {
        const gbk = gbkLoose?.decode(info.bytes).replace(/\\/g, '/');
        const sjis = sjisLoose?.decode(info.bytes).replace(/\\/g, '/');
        if (preferSjis && sjis) {
          bestPath = sjis;
        } else if (gbk) {
          bestPath = gbk;
        } else if (sjis) {
          bestPath = sjis;
        }
        if (gbk) altPaths.push(gbk);
        if (sjis && sjis !== gbk) altPaths.push(sjis);
      }
    }

    const fullPath = prefixDir ? `${prefixDir}/${bestPath}` : bestPath;
    const baseName = fullPath.includes('/') ? fullPath.slice(fullPath.lastIndexOf('/') + 1) : fullPath;
    if (!baseName || baseName.startsWith('.')) continue;

    // Recursively unpack nested .zip archives inside PlayBox packs (up to depth 2)
    if (
      depth < 2 &&
      baseName.toLowerCase().endsWith('.zip') &&
      bytes.length >= 22 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b
    ) {
      try {
        const nestedPrefix = `${getDir(fullPath) ? `${getDir(fullPath)}/` : ''}${getStem(baseName)}`;
        const nested = await extractZipBytesToVirtualFiles(
          bytes,
          getStem(baseName) || outerLabel,
          nestedPrefix,
          depth + 1
        );
        out.push(...nested);
        continue;
      } catch {
        // Fall through if nested zip is encrypted or corrupted
      }
    }

    const mime = mimeFromFilename(baseName);
    const fullAlts = Array.from(
      new Set(altPaths.map((p) => (prefixDir ? `${prefixDir}/${p}` : p)))
    );

    out.push({
      name: baseName,
      relPath: fullPath,
      altRelPaths: fullAlts,
      sourceLabel: outerLabel,
      size: bytes.byteLength,
      getBlob: () => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return new Blob([copy], { type: mime });
      },
      getArrayBuffer: async () => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy.buffer;
      },
    });
  }

  return out;
}

async function extractZipToVirtualFiles(zipFile: File): Promise<VirtualFile[]> {
  const raw = new Uint8Array(await zipFile.arrayBuffer());
  return extractZipBytesToVirtualFiles(raw, getStem(zipFile.name));
}

function wrapNativeFiles(files: File[]): VirtualFile[] {
  return files.map((f) => {
    const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    const mime = f.type || mimeFromFilename(f.name);
    return {
      name: f.name,
      relPath: rel,
      altRelPaths: [rel],
      size: f.size,
      getBlob: () => (f.type ? f : new Blob([f], { type: mime })),
      getArrayBuffer: () => f.arrayBuffer(),
    };
  });
}

function pickBestPmx(pmxFiles: VirtualFile[]): VirtualFile {
  const nonProp = pmxFiles.filter((f) => !SUB_PROP_RE.test(f.name));
  const pool = nonProp.length > 0 ? nonProp : pmxFiles;
  return [...pool].sort((a, b) => b.size - a.size)[0];
}

function createAccent(): string {
  return ACCENT_PALETTE[importCounter % ACCENT_PALETTE.length];
}

interface AnalyzedVmd {
  file: VirtualFile;
  summary: VmdSummary;
  dir: string;
  stem: string;
  slot: string | null;
}

function scoreBodyVmdPriority(item: AnalyzedVmd): number {
  let score = Math.min(item.summary.bodyBoneKeyCount, 50000) / 100;
  score += Math.min(item.summary.durationSec, 300) * 0.5;
  if (PRIMARY_VMD_HINT_RE.test(item.stem)) score += 120;
  if (SECONDARY_VMD_HINT_RE.test(item.stem)) score -= 140;
  if (item.slot === '1p') score += 60;
  else if (item.slot && item.slot !== '1p') score -= 40;
  return score;
}

function rankAudiosForMotion(body: AnalyzedVmd, audioFiles: VirtualFile[]): VirtualFile[] {
  if (audioFiles.length <= 1) return [...audioFiles];

  const bodyStemLower = body.stem.toLowerCase();
  const bodyDir = body.dir.toLowerCase();
  const bodyRoot = bodyDir.split('/')[0] ?? '';

  return audioFiles
    .map((af) => {
      let score = 0;
      const afDir = getDir(af.relPath).toLowerCase();
      const afStemLower = getStem(af.name).toLowerCase();

      if (afDir === bodyDir) score += 120;
      else if (bodyDir && afDir && (bodyDir.startsWith(afDir) || afDir.startsWith(bodyDir))) score += 55;
      else if (bodyRoot && afDir.split('/')[0] === bodyRoot) score += 25;

      if (afStemLower === bodyStemLower) score += 140;
      else if (
        bodyStemLower.length >= 2 &&
        afStemLower.length >= 2 &&
        (afStemLower.includes(bodyStemLower) || bodyStemLower.includes(afStemLower))
      ) {
        score += 65;
      }

      const afSlot = extractSlotTag(af.name);
      if (body.slot && afSlot) {
        score += body.slot === afSlot ? 50 : -50;
      }

      if (NON_MAIN_AUDIO_RE.test(af.name)) score -= 80;
      if (INST_AUDIO_RE.test(af.name)) score -= 20;
      if (af.size < 80 * 1024) score -= 60; // Likely short click/SFX rather than dance music

      // Slight tie-breaker toward larger (full-length / lossless) audio track
      score += Math.min(af.size / (1024 * 1024), 40) * 0.4;
      return { af, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.af);
}

function pickCompanionFaceVmds(body: AnalyzedVmd, faceItems: AnalyzedVmd[]): AnalyzedVmd[] {
  if (faceItems.length === 0) return [];
  const bodyDir = body.dir.toLowerCase();

  // Filter out face VMDs that explicitly belong to a different dancer slot (e.g. 2P face on 1P body)
  const compatible = faceItems.filter((f) => {
    if (body.slot && f.slot && body.slot !== f.slot) return false;
    return true;
  });
  if (compatible.length === 0) return [];

  const scored = compatible
    .map((f) => {
      let score = 0;
      const fDir = f.dir.toLowerCase();
      if (fDir === bodyDir) score += 100;
      else if (bodyDir && fDir && (bodyDir.startsWith(fDir) || fDir.startsWith(bodyDir))) score += 45;
      if (body.slot && f.slot && body.slot === f.slot) score += 80;
      const bLower = body.stem.toLowerCase();
      const fLower = f.stem.toLowerCase();
      if (bLower.length >= 2 && fLower.includes(bLower)) score += 60;
      if (LIP_HINT_RE.test(f.stem)) score += 15;
      score += Math.min(f.summary.morphKeyCount, 5000) / 500;
      return { item: f, score };
    })
    .sort((a, b) => b.score - a.score);

  // If body already has rich facial morphs, only merge explicit lip-sync or same-folder companion tracks
  if (body.summary.morphKeyCount >= 30) {
    return scored
      .filter((s) => s.score >= 100 && LIP_HINT_RE.test(s.item.stem))
      .slice(0, 2)
      .map((s) => s.item);
  }

  // Otherwise merge up to 3 companion face/lip/eye tracks (e.g. 表情.vmd + 口型.vmd + 目线.vmd)
  return scored.slice(0, 3).map((s) => s.item);
}

function buildMotionDisplayName(vf: VirtualFile, stem: string): string {
  const cleanStem = stem.replace(/^[\s_\-]+|[\s_\-]+$/g, '');
  if (cleanStem && !GENERIC_VMD_NAME_RE.test(cleanStem)) {
    return cleanStem.slice(0, 48);
  }
  const dirParts = getDir(vf.relPath)
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && !GENERIC_VMD_NAME_RE.test(s));
  const hint = dirParts[dirParts.length - 1] || vf.sourceLabel || '';
  if (hint && cleanStem) {
    return `${hint.slice(0, 24)} · ${cleanStem}`.slice(0, 48);
  }
  return (hint || cleanStem || '本地动作').slice(0, 48);
}

/**
 * Universally parses user-selected files (ZIP archives, VRM, GLB/GLTF, PMX+textures, folder picks,
 * VMD dances, and audio tracks) 100% locally in the browser!
 */
export async function parseLocalSelection(files: FileList | File[]): Promise<LocalImportResult> {
  const rawList = Array.from(files);
  const vfiles: VirtualFile[] = [];

  for (const f of rawList) {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.rar')) {
      throw new Error('浏览器无法直接解压 .rar 文件，请先解压后再选择里面的文件或文件夹导入');
    }
    if (lower.endsWith('.7z')) {
      throw new Error('浏览器无法直接解压 .7z 文件，请先解压后再选择里面的文件或文件夹导入');
    }
    if (lower.endsWith('.zip')) {
      const extracted = await extractZipToVirtualFiles(f);
      vfiles.push(...extracted);
    } else {
      vfiles.push(...wrapNativeFiles([f]));
    }
  }

  const result: LocalImportResult = {
    characters: [],
    motions: [],
    summary: {
      ignoredCameraVmds: 0,
      mergedFaceVmds: 0,
      audioCount: 0,
    },
  };

  // 1. Single-file VRM models
  const vrmFiles = vfiles.filter((f) => f.name.toLowerCase().endsWith('.vrm'));
  for (const vf of vrmFiles) {
    const url = URL.createObjectURL(vf.getBlob());
    const id = `local-vrm-${++importCounter}`;
    const name = vf.name.replace(/\.vrm$/i, '').slice(0, 14) || '本地 VRM';
    result.characters.push({
      kind: 'vrm',
      modelUrl: url,
      entry: {
        id,
        name,
        subtitle: '本地 VRM',
        category: '我的本地',
        accent: createAccent(),
        format: 'vrm',
        isLocal: true,
        sourceKey: vf.relPath,
        pmxUrl: '',
        metaUrl: '',
        tris: 0,
        sizeMB: Number((vf.size / (1024 * 1024)).toFixed(2)),
      },
      revokeAll: () => URL.revokeObjectURL(url),
    });
  }

  // 2. Single-file GLB (or GLTF + companion resources)
  const glbFiles = vfiles.filter((f) => /\.(glb|gltf)$/i.test(f.name));
  for (const gf of glbFiles) {
    const urls: string[] = [];
    const mainUrl = URL.createObjectURL(gf.getBlob());
    urls.push(mainUrl);

    const byName = new Map<string, string>();
    if (gf.name.toLowerCase().endsWith('.gltf')) {
      for (const other of vfiles) {
        if (other === gf) continue;
        const u = URL.createObjectURL(other.getBlob());
        urls.push(u);
        byName.set(other.name.toLowerCase(), u);
      }
    }

    const id = `local-glb-${++importCounter}`;
    const name = gf.name.replace(/\.(glb|gltf)$/i, '').slice(0, 14) || '本地 3D';
    result.characters.push({
      kind: 'glb',
      modelUrl: mainUrl,
      resolveResourceUrl:
        byName.size > 0
          ? (reqUrl: string) => {
              const clean = reqUrl.split('?')[0];
              const base = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
              return byName.get(base.toLowerCase()) ?? reqUrl;
            }
          : undefined,
      entry: {
        id,
        name,
        subtitle: '本地 GLB',
        category: '我的本地',
        accent: createAccent(),
        format: 'glb',
        isLocal: true,
        sourceKey: gf.relPath,
        pmxUrl: '',
        metaUrl: '',
        tris: 0,
        sizeMB: Number((gf.size / (1024 * 1024)).toFixed(2)),
      },
      revokeAll: () => {
        for (const u of urls) URL.revokeObjectURL(u);
      },
    });
  }

  // 3. PMX + companion textures (from ZIP, folder upload, or multi-file pick)
  const pmxFiles = vfiles.filter((f) => f.name.toLowerCase().endsWith('.pmx'));
  if (pmxFiles.length > 0) {
    const chosen = pickBestPmx(pmxFiles);
    const pmxBuffer = await chosen.getArrayBuffer();

    const urls: string[] = [];
    const byRelLower = new Map<string, string>();
    const byBaseLower = new Map<string, string>();

    const pmxDirCandidates = chosen.altRelPaths.map((p) =>
      p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : ''
    );

    for (const f of vfiles) {
      if (f === chosen) continue;
      if (!TEX_RE.test(f.name)) continue;
      const objUrl = URL.createObjectURL(f.getBlob());
      urls.push(objUrl);

      for (const alt of f.altRelPaths) {
        const lower = alt.toLowerCase();
        byRelLower.set(lower, objUrl);
        for (const dir of pmxDirCandidates) {
          if (dir && lower.startsWith(dir.toLowerCase())) {
            byRelLower.set(lower.slice(dir.length), objUrl);
          }
        }
        const base = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
        byBaseLower.set(base, objUrl);
      }
      byBaseLower.set(f.name.toLowerCase(), objUrl);
    }

    const baseName = chosen.name.replace(/\.pmx$/i, '').slice(0, 14) || '本地角色';
    const id = `local-pmx-${++importCounter}`;
    result.characters.push({
      kind: 'pmx',
      pmxBuffer,
      resolveTextureUrl: (relPath: string) => {
        const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
        if (byRelLower.has(norm)) return byRelLower.get(norm)!;
        const base = norm.includes('/') ? norm.slice(norm.lastIndexOf('/') + 1) : norm;
        return byBaseLower.get(base) ?? null;
      },
      entry: {
        id,
        name: baseName,
        subtitle: '本地 PMX',
        category: '我的本地',
        accent: createAccent(),
        format: 'pmx',
        isLocal: true,
        sourceKey: chosen.relPath,
        pmxUrl: '',
        metaUrl: '',
        tris: 0,
        sizeMB: Number((chosen.size / (1024 * 1024)).toFixed(2)),
      },
      revokeAll: () => {
        for (const u of urls) URL.revokeObjectURL(u);
      },
    });
  }

  // 4. VMD motions + smart binary classification (body vs face/lip vs camera) + per-motion audio pairing
  const vmdFiles = vfiles.filter((f) => f.name.toLowerCase().endsWith('.vmd'));
  const audioFiles = vfiles.filter((f) => AUDIO_RE.test(f.name));
  result.summary.audioCount = audioFiles.length;

  if (vmdFiles.length > 0) {
    const bodyItems: AnalyzedVmd[] = [];
    const faceItems: AnalyzedVmd[] = [];

    for (const vf of vmdFiles) {
      const buf = await vf.getArrayBuffer();
      const summary = inspectVmdBuffer(buf);
      if (!summary.valid || summary.kind === 'empty') continue;
      if (summary.kind === 'camera') {
        result.summary.ignoredCameraVmds++;
        continue;
      }
      const item: AnalyzedVmd = {
        file: vf,
        summary,
        dir: getDir(vf.relPath),
        stem: getStem(vf.name),
        slot: extractSlotTag(vf.name),
      };
      if (summary.kind === 'body') bodyItems.push(item);
      else faceItems.push(item);
    }

    // Sort primary dance motions first so the main dance auto-plays with music
    bodyItems.sort((a, b) => scoreBodyVmdPriority(b) - scoreBodyVmdPriority(a));

    const primaryList = bodyItems.length > 0 ? bodyItems : faceItems;
    const mergedFaceSet = new Set<VirtualFile>();

    for (const item of primaryList) {
      const urlsToRevoke: string[] = [];
      const vmdUrl = URL.createObjectURL(item.file.getBlob());
      urlsToRevoke.push(vmdUrl);

      const companionFaces = bodyItems.length > 0 ? pickCompanionFaceVmds(item, faceItems) : [];
      const extraVmdUrls: string[] = [];
      for (const cf of companionFaces) {
        const extraUrl = URL.createObjectURL(cf.file.getBlob());
        extraVmdUrls.push(extraUrl);
        urlsToRevoke.push(extraUrl);
        mergedFaceSet.add(cf.file);
      }

      const rankedAudios = rankAudiosForMotion(item, audioFiles);
      const audioChoices: Array<{ name: string; url: string }> = [];
      for (const af of rankedAudios) {
        const u = URL.createObjectURL(af.getBlob());
        urlsToRevoke.push(u);
        audioChoices.push({ name: getStem(af.name).slice(0, 24) || af.name, url: u });
      }
      const matchedAudio = rankedAudios[0] ?? null;
      const audioUrl = audioChoices[0]?.url;

      const displayName = buildMotionDisplayName(item.file, item.stem);
      const parts: string[] = [];
      if (bodyItems.length === 0) {
        parts.push('面部/口型 VMD');
      } else if (extraVmdUrls.length > 0) {
        parts.push(`已合入 ${extraVmdUrls.length} 个表情/口型`);
      } else {
        parts.push('本地动作');
      }
      if (matchedAudio) {
        parts.push(`音乐：${getStem(matchedAudio.name).slice(0, 20)}`);
      }

      result.motions.push({
        entry: {
          id: `local-vmd-${++importCounter}`,
          name: displayName,
          credit: parts.join(' · '),
          isLocal: true,
          sourceKey: item.file.relPath,
          vmdUrl,
          extraVmdUrls: extraVmdUrls.length > 0 ? extraVmdUrls : undefined,
          audioUrl,
          audioChoices: audioChoices.length > 1 ? audioChoices : undefined,
          activeAudioIdx: audioChoices.length > 1 ? 0 : undefined,
          audioOffsetSec: 0,
          duration: item.summary.durationSec,
        },
        revokeAll: () => {
          for (const u of urlsToRevoke) URL.revokeObjectURL(u);
        },
      });
    }

    result.summary.mergedFaceVmds = mergedFaceSet.size;
  } else if (audioFiles.length > 0 && result.characters.length === 0) {
    // Standalone audio file selected to attach BGM to current motion!
    const af = [...audioFiles].sort((a, b) => b.size - a.size)[0];
    const url = URL.createObjectURL(af.getBlob());
    result.standaloneAudio = {
      name: getStem(af.name).slice(0, 18),
      url,
      revoke: () => URL.revokeObjectURL(url),
    };
  }

  return result;
}

/**
 * Fetches a publicly accessible CORS-enabled direct model/motion URL (.vrm / .glb / .zip / .vmd)
 * and wraps it as a native File for our unified import pipeline.
 */
export async function fetchFileFromDirectUrl(rawUrl: string): Promise<File> {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('请输入以 http:// 或 https:// 开头的直链地址');
  }
  const resp = await fetch(trimmed);
  if (!resp.ok) {
    throw new Error(`直链下载失败 (HTTP ${resp.status})，请确认链接公开有效且允许跨域访问`);
  }
  const blob = await resp.blob();
  const urlObj = new URL(trimmed);
  const pathPart = decodeURIComponent(urlObj.pathname.split('/').pop() || '');
  let filename =
    pathPart && /\.(zip|vrm|glb|gltf|pmx|vmd|wav|mp3|ogg|m4a)$/i.test(pathPart) ? pathPart : '';

  if (!filename) {
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('zip')) filename = 'remote-pack.zip';
    else if (ct.includes('gltf-binary')) filename = 'remote-model.glb';
    else filename = 'remote-model.vrm';
  }
  return new File([blob], filename, { type: blob.type || 'application/octet-stream' });
}
