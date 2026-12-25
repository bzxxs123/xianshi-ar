import * as THREE from 'three';
import type { LoadedCharacter } from './pmxBuilder';
import { solveMmdConstraints } from './mmdSolver';
import { maybeGunzip } from './decompress';

interface VmdBoneBinding {
  boneIndex: number;
  canMove: boolean;
  track: BoneTrack;
  lastKeyIdx: number;
}

interface VmdMorphBinding {
  morphIndex: number;
  track: MorphTrack;
  lastKeyIdx: number;
}

interface VmdCharacterBinding {
  fkDisabledIks: Set<string>;
  boneBindings: VmdBoneBinding[];
  morphBindings: VmdMorphBinding[];
}

function findKeyframeFast(frames: Float32Array, frame: number, hint: number): number {
  const n = frames.length;
  if (n <= 1) return 0;
  if (hint >= 0 && hint < n - 1) {
    if (frame >= frames[hint] && frame < frames[hint + 1]) return hint;
    if (hint + 2 < n && frame >= frames[hint + 1] && frame < frames[hint + 2]) return hint + 1;
  }
  return findKeyframeIndex(frames, frame);
}

interface BoneTrack {
  frames: Float32Array;
  positions: Float32Array; // 3 floats per key (RH)
  quaternions: Float32Array; // 4 floats per key (RH)
  interps: Uint8Array; // 16 bytes per key: [X_x1,Y_x1,Z_x1,R_x1, X_y1..R_y1, X_x2..R_x2, X_y2..R_y2]
  hasNonIdentityRot: boolean;
}

interface MorphTrack {
  frames: Float32Array;
  weights: Float32Array;
}

interface ShowIkFrame {
  frame: number;
  iks: Array<{ name: string; enabled: boolean }>;
}

export interface ParsedVmd {
  boneTracks: Map<string, BoneTrack>;
  normBoneTracks: Map<string, BoneTrack>;
  morphTracks: Map<string, MorphTrack>;
  normMorphTracks: Map<string, MorphTrack>;
  showIkFrames: ShowIkFrame[];
  maxFrame: number;
  activeEndFrame: number;
  durationSec: number;
  activeEndSec: number;
}

export interface VmdSummary {
  valid: boolean;
  version: 1 | 2;
  modelName: string;
  boneKeyCount: number;
  bodyBoneKeyCount: number;
  morphKeyCount: number;
  cameraKeyCount: number;
  lightKeyCount: number;
  maxBoneFrame: number;
  maxMorphFrame: number;
  durationSec: number;
  kind: 'body' | 'face' | 'camera' | 'empty';
}

const shiftJisDecoder = new TextDecoder('shift_jis');

// Bones considered facial/eye/helper rather than primary body dance tracks when classifying face-only VMDs
const NON_BODY_BONE_RE = /^(両目|左目|右目|目|視線|操作中心|表情|顔|眉|左眉|右眉|口|舌)$/;

// Canonical bone-name aliases (handles Hiragana/Kanji variants, half/full-width, and common English MMD names)
const BONE_ALIAS_MAP: Record<string, string> = {
  すべての親: '全ての親',
  すべての亲: '全ての親',
  全部的亲: '全ての親',
  motherbone: '全ての親',
  root: '全ての親',
  center: 'センター',
  groove: 'グルーブ',
  waist: '腰',
  upperbody: '上半身',
  upperbody2: '上半身2',
  lowerbody: '下半身',
  neck: '首',
  head: '頭',
  leftshoulder: '左肩',
  rightshoulder: '右肩',
  leftarm: '左腕',
  rightarm: '右腕',
  leftelbow: '左ひじ',
  rightelbow: '右ひじ',
  leftwrist: '左手首',
  rightwrist: '右手首',
  leftleg: '左足',
  rightleg: '右足',
  leftknee: '左ひざ',
  rightknee: '右ひざ',
  leftankle: '左足首',
  rightankle: '右足首',
  leftlegik: '左足IK',
  rightlegik: '右足IK',
  lefttoeik: '左つま先IK',
  righttoeik: '右つま先IK',
};

function normalizeMmdBoneName(raw: string): string {
  const nfkc = raw.normalize('NFKC').trim();
  const compact = nfkc.toLowerCase().replace(/[\s_-]+/g, '');
  return BONE_ALIAS_MAP[nfkc] ?? BONE_ALIAS_MAP[compact] ?? nfkc;
}

function normalizeMmdMorphName(raw: string): string {
  return raw.normalize('NFKC').trim();
}

function decodeNullTerminatedShiftJis(bytes: Uint8Array, start: number, maxLen: number): string {
  let end = start;
  const limit = Math.min(bytes.length, start + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  return shiftJisDecoder.decode(bytes.subarray(start, end));
}

function readVmdHeader(bytes: Uint8Array): { valid: boolean; version: 1 | 2; modelName: string; dataOffset: number } {
  if (bytes.byteLength < 44) {
    return { valid: false, version: 2, modelName: '', dataOffset: 0 };
  }
  const sig = decodeNullTerminatedShiftJis(bytes, 0, 30);
  if (sig.startsWith('Vocaloid Motion Data 0002')) {
    if (bytes.byteLength < 54) return { valid: false, version: 2, modelName: '', dataOffset: 0 };
    return {
      valid: true,
      version: 2,
      modelName: decodeNullTerminatedShiftJis(bytes, 30, 20).trim(),
      dataOffset: 50,
    };
  }
  if (sig.startsWith('Vocaloid Motion Data file')) {
    return {
      valid: true,
      version: 1,
      modelName: decodeNullTerminatedShiftJis(bytes, 30, 10).trim(),
      dataOffset: 40,
    };
  }
  return { valid: false, version: 2, modelName: '', dataOffset: 0 };
}

/**
 * Ultra-fast binary inspector for VMD files inside PlayBox / MMD ZIP archives.
 * Distinguishes real body dance VMDs from facial/lip-sync VMDs and camera/light VMDs accurately!
 */
export function inspectVmdBuffer(buffer: ArrayBuffer): VmdSummary {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const hdr = readVmdHeader(bytes);
  if (!hdr.valid) {
    return {
      valid: false,
      version: 2,
      modelName: '',
      boneKeyCount: 0,
      bodyBoneKeyCount: 0,
      morphKeyCount: 0,
      cameraKeyCount: 0,
      lightKeyCount: 0,
      maxBoneFrame: 0,
      maxMorphFrame: 0,
      durationSec: 0,
      kind: 'empty',
    };
  }

  let off = hdr.dataOffset;
  let boneKeyCount = 0;
  let bodyBoneKeyCount = 0;
  let maxBoneFrame = 0;

  if (off + 4 <= buffer.byteLength) {
    boneKeyCount = view.getUint32(off, true);
    off += 4;
    const availBones = Math.floor((buffer.byteLength - off) / 111);
    if (boneKeyCount > availBones) boneKeyCount = availBones;
    for (let i = 0; i < boneKeyCount; i++) {
      const name = decodeNullTerminatedShiftJis(bytes, off, 15);
      const frame = view.getUint32(off + 15, true);
      if (frame > maxBoneFrame && frame < 1_000_000) maxBoneFrame = frame;
      if (name && !NON_BODY_BONE_RE.test(name)) {
        bodyBoneKeyCount++;
      }
      off += 111;
    }
  }

  let morphKeyCount = 0;
  let maxMorphFrame = 0;
  if (off + 4 <= buffer.byteLength) {
    morphKeyCount = view.getUint32(off, true);
    off += 4;
    const availMorphs = Math.floor((buffer.byteLength - off) / 23);
    if (morphKeyCount > availMorphs) morphKeyCount = availMorphs;
    for (let i = 0; i < morphKeyCount; i++) {
      const frame = view.getUint32(off + 15, true);
      if (frame > maxMorphFrame && frame < 1_000_000) maxMorphFrame = frame;
      off += 23;
    }
  }

  let cameraKeyCount = 0;
  if (off + 4 <= buffer.byteLength) {
    cameraKeyCount = view.getUint32(off, true);
    off += 4;
    const availCam = Math.floor((buffer.byteLength - off) / 61);
    if (cameraKeyCount > availCam) cameraKeyCount = availCam;
    off += cameraKeyCount * 61;
  }

  let lightKeyCount = 0;
  if (off + 4 <= buffer.byteLength) {
    lightKeyCount = view.getUint32(off, true);
  }

  const isCameraModelName = /カメラ|camera|照明|light/i.test(hdr.modelName);
  let kind: VmdSummary['kind'] = 'empty';
  if (isCameraModelName || (cameraKeyCount > 0 && bodyBoneKeyCount <= 10 && morphKeyCount <= 10)) {
    kind = 'camera';
  } else if (morphKeyCount >= 10 && bodyBoneKeyCount <= 5) {
    kind = 'face';
  } else if (bodyBoneKeyCount > 0) {
    kind = 'body';
  } else if (morphKeyCount > 0 || boneKeyCount > 0) {
    kind = 'face';
  } else if (lightKeyCount > 0) {
    kind = 'camera';
  }

  const maxFrame = Math.max(maxBoneFrame, maxMorphFrame);
  return {
    valid: true,
    version: hdr.version,
    modelName: hdr.modelName,
    boneKeyCount,
    bodyBoneKeyCount,
    morphKeyCount,
    cameraKeyCount,
    lightKeyCount,
    maxBoneFrame,
    maxMorphFrame,
    durationSec: maxFrame / 30,
    kind,
  };
}

/**
 * Evaluates an MMD cubic Bezier easing curve from control points (0,0)-(x1,y1)-(x2,y2)-(1,1).
 */
function evalMmdBezier(t: number, x1b: number, y1b: number, x2b: number, y2b: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Fast linear shortcut (standard MMD default is 20, 20, 107, 107)
  if (x1b === y1b && x2b === y2b) return t;

  const x1 = x1b / 127;
  const y1 = y1b / 127;
  const x2 = x2b / 127;
  const y2 = y2b / 127;

  // Binary search for parameter s where Bx(s) == t (8 iterations => < 0.004 precision)
  let lo = 0;
  let hi = 1;
  let s = t;
  for (let i = 0; i < 8; i++) {
    s = 0.5 * (lo + hi);
    const inv = 1 - s;
    const bx = 3 * inv * inv * s * x1 + 3 * inv * s * s * x2 + s * s * s;
    if (bx < t) lo = s;
    else hi = s;
  }
  const inv = 1 - s;
  return 3 * inv * inv * s * y1 + 3 * inv * s * s * y2 + s * s * s;
}

function findKeyframeIndex(frames: Float32Array, frame: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid] <= frame) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(0, hi);
}

export function parseVmd(buffer: ArrayBuffer): ParsedVmd {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const hdr = readVmdHeader(bytes);
  if (!hdr.valid) {
    throw new Error('无效的 VMD 动作文件头');
  }
  let off = hdr.dataOffset;

  let maxFrame = 0;
  let activeEndFrame = 0;

  // 1. Bone keyframes
  const rawBoneKeyCount = off + 4 <= buffer.byteLength ? view.getUint32(off, true) : 0;
  off += 4;
  const boneKeyCount = Math.min(rawBoneKeyCount, Math.floor((buffer.byteLength - off) / 111));

  interface RawBoneKey {
    frame: number;
    order: number;
    px: number;
    py: number;
    pz: number;
    qx: number;
    qy: number;
    qz: number;
    qw: number;
    interpOff: number;
  }
  const rawBones = new Map<string, RawBoneKey[]>();

  for (let i = 0; i < boneKeyCount; i++) {
    const name = decodeNullTerminatedShiftJis(bytes, off, 15);
    off += 15;
    const frame = view.getUint32(off, true);
    off += 4;

    const rpx = view.getFloat32(off, true);
    const rpy = view.getFloat32(off + 4, true);
    const rpz = -view.getFloat32(off + 8, true); // LH -> RH
    const px = Number.isFinite(rpx) ? rpx : 0;
    const py = Number.isFinite(rpy) ? rpy : 0;
    const pz = Number.isFinite(rpz) ? rpz : 0;
    off += 12;

    let qx = -view.getFloat32(off, true);
    let qy = -view.getFloat32(off + 4, true);
    let qz = view.getFloat32(off + 8, true);
    let qw = view.getFloat32(off + 12, true);
    off += 16;

    const len = Number.isFinite(qx) && Number.isFinite(qy) && Number.isFinite(qz) && Number.isFinite(qw)
      ? Math.hypot(qx, qy, qz, qw)
      : 0;
    if (len > 1e-6) {
      qx /= len;
      qy /= len;
      qz /= len;
      qw /= len;
    } else {
      qx = 0;
      qy = 0;
      qz = 0;
      qw = 1;
    }

    const interpOff = off;
    off += 64;

    if (frame > maxFrame && frame < 1_000_000) maxFrame = frame;
    if (!name) continue;
    let list = rawBones.get(name);
    if (!list) {
      list = [];
      rawBones.set(name, list);
    }
    list.push({ frame, order: i, px, py, pz, qx, qy, qz, qw, interpOff });
  }

  const boneTracks = new Map<string, BoneTrack>();
  const normBoneTracks = new Map<string, BoneTrack>();

  for (const [name, list] of rawBones) {
    list.sort((a, b) => (a.frame !== b.frame ? a.frame - b.frame : a.order - b.order));
    // Deduplicate identical frame timestamps (keep last keyframe just like MMD)
    const dedup: RawBoneKey[] = [];
    for (let i = 0; i < list.length; i++) {
      if (dedup.length > 0 && dedup[dedup.length - 1].frame === list[i].frame) {
        dedup[dedup.length - 1] = list[i];
      } else {
        dedup.push(list[i]);
      }
    }

    const n = dedup.length;
    const frames = new Float32Array(n);
    const positions = new Float32Array(n * 3);
    const quaternions = new Float32Array(n * 4);
    const interps = new Uint8Array(n * 16);
    let hasNonIdentityRot = false;

    for (let i = 0; i < n; i++) {
      const k = dedup[i];
      frames[i] = k.frame;
      positions[i * 3] = k.px;
      positions[i * 3 + 1] = k.py;
      positions[i * 3 + 2] = k.pz;
      quaternions[i * 4] = k.qx;
      quaternions[i * 4 + 1] = k.qy;
      quaternions[i * 4 + 2] = k.qz;
      quaternions[i * 4 + 3] = k.qw;
      if (Math.abs(k.qw) < 0.999) hasNonIdentityRot = true;
      if (i > 0) {
        const prev = dedup[i - 1];
        const dp = Math.hypot(k.px - prev.px, k.py - prev.py, k.pz - prev.pz);
        const dot = Math.abs(
          k.qx * prev.qx + k.qy * prev.qy + k.qz * prev.qz + k.qw * prev.qw
        );
        if (dp > 1e-3 || dot < 0.99995) {
          if (k.frame > activeEndFrame) activeEndFrame = k.frame;
        }
      }
      interps.set(bytes.subarray(k.interpOff, k.interpOff + 16), i * 16);
    }
    const track: BoneTrack = { frames, positions, quaternions, interps, hasNonIdentityRot };
    boneTracks.set(name, track);
    const norm = normalizeMmdBoneName(name);
    if (!normBoneTracks.has(norm)) normBoneTracks.set(norm, track);
  }

  // 2. Morph keyframes
  const morphTracks = new Map<string, MorphTrack>();
  const normMorphTracks = new Map<string, MorphTrack>();
  if (off + 4 <= buffer.byteLength) {
    const rawMorphKeyCount = view.getUint32(off, true);
    off += 4;
    const morphKeyCount = Math.min(rawMorphKeyCount, Math.floor((buffer.byteLength - off) / 23));
    const rawMorphs = new Map<string, Array<{ frame: number; order: number; weight: number }>>();
    for (let i = 0; i < morphKeyCount; i++) {
      const name = decodeNullTerminatedShiftJis(bytes, off, 15);
      off += 15;
      const frame = view.getUint32(off, true);
      off += 4;
      const rw = view.getFloat32(off, true);
      const weight = Number.isFinite(rw) ? rw : 0;
      off += 4;
      if (frame > maxFrame && frame < 1_000_000) maxFrame = frame;
      if (!name) continue;
      let list = rawMorphs.get(name);
      if (!list) {
        list = [];
        rawMorphs.set(name, list);
      }
      list.push({ frame, order: i, weight });
    }

    for (const [name, list] of rawMorphs) {
      list.sort((a, b) => (a.frame !== b.frame ? a.frame - b.frame : a.order - b.order));
      const dedup: Array<{ frame: number; weight: number }> = [];
      for (let i = 0; i < list.length; i++) {
        if (dedup.length > 0 && dedup[dedup.length - 1].frame === list[i].frame) {
          dedup[dedup.length - 1] = list[i];
        } else {
          dedup.push(list[i]);
        }
      }
      const n = dedup.length;
      const frames = new Float32Array(n);
      const weights = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        frames[i] = dedup[i].frame;
        weights[i] = dedup[i].weight;
        if (i > 0 && Math.abs(dedup[i].weight - dedup[i - 1].weight) > 1e-3) {
          if (dedup[i].frame > activeEndFrame) activeEndFrame = dedup[i].frame;
        }
      }
      const track: MorphTrack = { frames, weights };
      morphTracks.set(name, track);
      const norm = normalizeMmdMorphName(name);
      if (!normMorphTracks.has(norm)) normMorphTracks.set(norm, track);
    }
  }

  // Skip Camera, Light, SelfShadow to read optional ShowIK frames
  const skipSection = (recordBytes: number) => {
    if (off + 4 > buffer.byteLength) return;
    const cnt = view.getUint32(off, true);
    off += 4 + cnt * recordBytes;
  };
  skipSection(61); // Camera
  skipSection(28); // Light
  skipSection(9); // SelfShadow

  const showIkFrames: ShowIkFrame[] = [];
  if (off + 4 <= buffer.byteLength) {
    const cnt = view.getUint32(off, true);
    off += 4;
    for (let i = 0; i < cnt && off + 9 <= buffer.byteLength; i++) {
      const frame = view.getUint32(off, true);
      off += 5; // frame(4) + show(1)
      const nIk = view.getUint32(off, true);
      off += 4;
      const iks: Array<{ name: string; enabled: boolean }> = [];
      for (let j = 0; j < nIk && off + 21 <= buffer.byteLength; j++) {
        const name = decodeNullTerminatedShiftJis(bytes, off, 20);
        const enabled = bytes[off + 20] !== 0;
        off += 21;
        iks.push({ name, enabled });
      }
      showIkFrames.push({ frame, iks });
    }
    showIkFrames.sort((a, b) => a.frame - b.frame);
  }

  const resolvedActiveEnd = activeEndFrame > 0 ? activeEndFrame : maxFrame;
  return {
    boneTracks,
    normBoneTracks,
    morphTracks,
    normMorphTracks,
    showIkFrames,
    maxFrame,
    activeEndFrame: resolvedActiveEnd,
    durationSec: maxFrame / 30,
    activeEndSec: resolvedActiveEnd / 30,
  };
}

/**
 * Merges companion facial / lip-sync / eye-gaze VMD tracks onto a primary body motion VMD.
 */
export function mergeParsedVmds(primary: ParsedVmd, extras: ParsedVmd[]): ParsedVmd {
  if (extras.length === 0) return primary;
  const boneTracks = new Map(primary.boneTracks);
  const normBoneTracks = new Map(primary.normBoneTracks);
  const morphTracks = new Map(primary.morphTracks);
  const normMorphTracks = new Map(primary.normMorphTracks);
  let maxFrame = primary.maxFrame;
  let activeEndFrame = primary.activeEndFrame;

  for (const extra of extras) {
    if (extra.maxFrame > maxFrame) maxFrame = extra.maxFrame;
    if (extra.activeEndFrame > activeEndFrame) activeEndFrame = extra.activeEndFrame;
    for (const [name, track] of extra.morphTracks) {
      const norm = normalizeMmdMorphName(name);
      if (!morphTracks.has(name) && !normMorphTracks.has(norm)) {
        morphTracks.set(name, track);
        normMorphTracks.set(norm, track);
      }
    }
    for (const [name, track] of extra.boneTracks) {
      const norm = normalizeMmdBoneName(name);
      if (!boneTracks.has(name) && !normBoneTracks.has(norm)) {
        boneTracks.set(name, track);
        normBoneTracks.set(norm, track);
      }
    }
  }

  return {
    boneTracks,
    normBoneTracks,
    morphTracks,
    normMorphTracks,
    showIkFrames: primary.showIkFrames,
    maxFrame,
    activeEndFrame,
    durationSec: maxFrame / 30,
    activeEndSec: activeEndFrame / 30,
  };
}

function getBoneTrack(vmd: ParsedVmd, boneName: string): BoneTrack | undefined {
  return vmd.boneTracks.get(boneName) ?? vmd.normBoneTracks.get(normalizeMmdBoneName(boneName));
}

function getMorphTrack(vmd: ParsedVmd, morphName: string): MorphTrack | undefined {
  return vmd.morphTracks.get(morphName) ?? vmd.normMorphTracks.get(normalizeMmdMorphName(morphName));
}

// Pre-allocated scratch quaternions
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();

export class VmdPlayer {
  private vmd: ParsedVmd | null = null;
  private audio: HTMLAudioElement | null = null;
  private playing = false;
  private muted = false;
  private autoplayBlocked = false;
  private audioFinished = false;
  private currentTime = 0;
  private totalDuration = 0;
  private audioOffsetSec = 0;
  private playSeq = 0;
  private ikEnableMap = new Map<string, boolean>();

  // Cache parsed (and merged) VMDs by composite URL key for instant re-play
  private cache = new Map<string, ParsedVmd>();

  // Optional WebAudio bridge so video recorder can capture dance music cleanly
  private audioCtx: AudioContext | null = null;
  private audioDest: MediaStreamAudioDestinationNode | null = null;
  private source: MediaElementAudioSourceNode | null = null;

  private routeMusic() {
    if (!this.audio || !this.audioCtx || !this.audioDest || this.source) return;
    // CRITICAL: Never hijack <audio> into a suspended AudioContext (it would mute speakers!)
    if (this.audioCtx.state !== 'running') return;
    try {
      this.source = this.audioCtx.createMediaElementSource(this.audio);
      this.source.connect(this.audioCtx.destination);
      this.source.connect(this.audioDest);
    } catch (error) {
      console.warn('音频节点接入失败，保持原生播放', error);
    }
  }

  // Allocate the destination before MediaRecorder starts. Its track stays
  // live across silence, play/pause, mute and the replacement of a song.
  async getAudioStream(): Promise<MediaStream | null> {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
        this.audioDest = this.audioCtx.createMediaStreamDestination();
        // Keep the recording clock advancing through the opening silence
        // and between songs, even when no media element is connected.
        const silence = this.audioCtx.createConstantSource();
        silence.offset.value = 0;
        silence.connect(this.audioDest);
        silence.start();
      }
      if (this.audioCtx.state !== 'running') {
        await Promise.race([
          this.audioCtx.resume(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 500)),
        ]);
      }
      if (this.audioCtx.state === 'running') {
        this.routeMusic();
      }
      return this.audioDest?.stream ?? null;
    } catch (error) {
      console.warn('无法接入舞蹈音轨', error);
      return null;
    }
  }

  hasAudioPlaybackError(): boolean {
    return !!this.audio && ((this.playing && (this.audio.paused || !!this.audio.error)) || !!this.audio.error);
  }

  isAutoplayBlocked(): boolean {
    return this.autoplayBlocked;
  }

  hasAudio(): boolean {
    return this.audio !== null;
  }

  isActive(): boolean {
    return this.vmd !== null;
  }

  isPlaying(): boolean {
    return this.vmd !== null && this.playing;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setAudioOffset(sec: number): void {
    this.audioOffsetSec = Math.round(THREE.MathUtils.clamp(sec, -5, 5) * 10) / 10;
    this.syncDurationFromAudio();
  }

  private syncDurationFromAudio(): void {
    if (!this.vmd) return;
    // Use activeEndSec so trailing static hold frames or 2s+ audio tails never leave the character frozen!
    const baseDur = this.vmd.activeEndSec > 0.5 ? this.vmd.activeEndSec : this.vmd.durationSec;
    const effectiveVmdEnd = Math.max(0.5, baseDur - this.audioOffsetSec);
    const audDur = this.audio && isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : 0;
    if (audDur <= 0) {
      this.totalDuration = effectiveVmdEnd;
    } else if (audDur > effectiveVmdEnd + 0.8) {
      // Audio extends noticeably past the last real dance movement (e.g. 2s tail or 3min full song):
      // hold final pose for a crisp 0.3s beat, then loop BOTH dance and music cleanly back to 0:00!
      this.totalDuration = effectiveVmdEnd + 0.3;
    } else {
      // Audio finishes within 0.8s of the dance: let brief fade-out complete naturally then loop together
      this.totalDuration = Math.max(effectiveVmdEnd, audDur);
    }
  }

  getAudioOffset(): number {
    return this.audioOffsetSec;
  }

  seekTo(ratio: number): void {
    if (!this.vmd || this.totalDuration <= 0) return;
    const t = THREE.MathUtils.clamp(ratio, 0, 1) * this.totalDuration;
    this.currentTime = t;
    this.audioFinished = false;
    if (this.audio) {
      const dur = isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : this.totalDuration;
      if (t < dur) {
        try {
          this.audio.currentTime = t;
          if (this.playing && this.audio.paused) {
            void this.audio.play().catch(() => {});
          }
        } catch {
          // Ignore seek errors before metadata loads
        }
      } else {
        this.audio.pause();
        this.audioFinished = true;
      }
    }
  }

  getProgress(): { current: number; duration: number; ratio: number } {
    const dur = Math.max(0.01, this.totalDuration);
    return {
      current: Math.min(this.currentTime, dur),
      duration: dur,
      ratio: THREE.MathUtils.clamp(this.currentTime / dur, 0, 1),
    };
  }

  private async loadAndParse(url: string): Promise<ParsedVmd> {
    const cached = this.cache.get(url);
    if (cached) return cached;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`动作加载失败 (${resp.status})`);
    const rawBuf = await maybeGunzip(await resp.arrayBuffer());
    const parsed = parseVmd(rawBuf);
    this.cache.set(url, parsed);
    return parsed;
  }

  async start(
    vmdUrl: string,
    audioUrl?: string,
    extraVmdUrls?: string[],
    offsetSec = 0
  ): Promise<void> {
    this.stop();
    const seq = ++this.playSeq;

    const extras = extraVmdUrls?.filter(Boolean) ?? [];
    const cacheKey = extras.length > 0 ? `${vmdUrl}|${extras.join('|')}` : vmdUrl;

    let parsed = this.cache.get(cacheKey);
    if (!parsed) {
      const primary = await this.loadAndParse(vmdUrl);
      if (seq !== this.playSeq) return;
      if (extras.length > 0) {
        const extraParsed = await Promise.all(
          extras.map((u) => this.loadAndParse(u).catch(() => null))
        );
        if (seq !== this.playSeq) return;
        parsed = mergeParsedVmds(
          primary,
          extraParsed.filter((x): x is ParsedVmd => x !== null)
        );
        this.cache.set(cacheKey, parsed);
      } else {
        parsed = primary;
      }
    }

    if (seq !== this.playSeq) return;

    this.vmd = parsed;
    this.bindingCache = new WeakMap<LoadedCharacter, VmdCharacterBinding>();
    this.currentTime = 0;
    this.audioOffsetSec = offsetSec;
    const initBaseDur = parsed.activeEndSec > 0.5 ? parsed.activeEndSec : parsed.durationSec;
    this.totalDuration = Math.max(0.5, initBaseDur - offsetSec);
    this.autoplayBlocked = false;
    this.audioFinished = false;

    if (!audioUrl) {
      this.playing = true;
      return;
    }

    // Hold motion at frame 0 until audio actually starts so dance & music stay tightly locked!
    this.playing = false;

    const audio = new Audio();
    if (!audioUrl.startsWith('blob:') && !audioUrl.startsWith('data:')) {
      audio.crossOrigin = 'anonymous';
    }
    audio.preload = 'auto';
    audio.loop = false;
    audio.muted = this.muted;

    const onMetaUpdate = () => {
      if (seq !== this.playSeq || !this.vmd) return;
      this.syncDurationFromAudio();
    };
    audio.addEventListener('loadedmetadata', onMetaUpdate);
    audio.addEventListener('durationchange', onMetaUpdate);

    audio.addEventListener('ended', () => {
      if (seq !== this.playSeq || !this.vmd || !this.playing) return;
      // Keep audio & motion locked on repeat: restart both together if motion has also finished
      if (this.currentTime + 0.2 >= this.totalDuration || this.currentTime + 0.2 >= Math.max(0.5, this.vmd.durationSec - this.audioOffsetSec)) {
        const consumed = this.onLoopComplete?.();
        if (!consumed) this.restart();
      } else {
        this.audioFinished = true;
      }
    });

    this.audio = audio;
    audio.src = audioUrl;
    this.syncDurationFromAudio();

    // Only route into WebAudio if AudioContext was ALREADY created & running (e.g. during video recording)
    if (this.audioCtx && this.audioCtx.state === 'running') {
      this.routeMusic();
    }

    try {
      await audio.play();
      if (seq !== this.playSeq) {
        audio.pause();
        return;
      }
      this.syncDurationFromAudio();
      this.currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      this.playing = true;
    } catch (error) {
      if (seq !== this.playSeq) return;
      console.warn('舞蹈音乐未能自动播放（等待点击播放）', error);
      this.autoplayBlocked = true;
      this.playing = false;
    }
  }

  togglePlayPause(): boolean {
    if (!this.vmd) return false;
    this.playing = !this.playing;
    this.autoplayBlocked = false;
    if (this.audio) {
      if (this.playing) {
        if (this.audioCtx && this.audioCtx.state !== 'running') {
          void this.audioCtx.resume().then(() => this.routeMusic()).catch(() => {});
        }
        const dur = isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : this.totalDuration;
        if (this.audioFinished || this.currentTime >= dur) {
          this.currentTime = 0;
          this.audioFinished = false;
          this.audio.currentTime = 0;
        } else {
          this.audio.currentTime = this.currentTime;
        }
        void this.audio.play().catch(() => {});
      } else {
        this.audio.pause();
      }
    }
    return this.playing;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.audio) {
      this.audio.muted = this.muted;
    }
    return this.muted;
  }

  restart(): void {
    if (!this.vmd) return;
    this.currentTime = 0;
    this.audioFinished = false;
    this.autoplayBlocked = false;
    this.playing = true;
    if (this.audio) {
      this.audio.currentTime = 0;
      void this.audio.play().catch(() => {});
    }
  }

  pauseForBackground(): void {
    if (this.audio && this.playing) {
      this.audio.pause();
    }
  }

  resumeFromBackground(): void {
    if (this.audio && this.playing && !this.audioFinished) {
      if (this.audioCtx && this.audioCtx.state !== 'running') {
        void this.audioCtx.resume().catch(() => {});
      }
      void this.audio.play().catch(() => {});
    }
  }

  stop(): void {
    this.playSeq++;
    this.source?.disconnect();
    this.source = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio = null;
    }
    this.vmd = null;
    this.bindingCache = new WeakMap<LoadedCharacter, VmdCharacterBinding>();
    this.playing = false;
    this.autoplayBlocked = false;
    this.audioFinished = false;
    this.currentTime = 0;
    this.totalDuration = 0;
  }

  // Optional hook invoked right when a full dance finishes (return true to suppress auto-loop, e.g. one-tap dance record)
  onLoopComplete?: () => boolean | void;
  private bindingCache = new WeakMap<LoadedCharacter, VmdCharacterBinding>();

  private getCharacterBinding(character: LoadedCharacter): VmdCharacterBinding {
    const existing = this.bindingCache.get(character);
    if (existing) return existing;

    const vmd = this.vmd!;
    const { pmxBones, morphIndexByName } = character;

    // 1. Pre-resolve FK-override IK flags
    const fkDisabledIks = new Set<string>();
    if (vmd.showIkFrames.length === 0) {
      for (let i = 0; i < pmxBones.length; i++) {
        const pb = pmxBones[i];
        if (!pb.ik) continue;
        const ikTrack = getBoneTrack(vmd, pb.name);
        const parentName = pb.parentIndex >= 0 ? pmxBones[pb.parentIndex]?.name : '';
        const parentTrack = parentName ? getBoneTrack(vmd, parentName) : undefined;
        if ((ikTrack && ikTrack.frames.length > 0) || (parentTrack && parentTrack.frames.length > 0)) {
          continue;
        }
        let activeFkLinks = 0;
        for (const link of pb.ik.links) {
          const lb = pmxBones[link.boneIndex];
          if (!lb) continue;
          const lt = getBoneTrack(vmd, lb.name);
          if (lt && lt.frames.length >= 10 && lt.hasNonIdentityRot) {
            activeFkLinks++;
          }
        }
        if (activeFkLinks > 0) fkDisabledIks.add(pb.name);
      }
    }

    // 2. Pre-resolve active bone tracks into a flat array (zero per-frame Map/NFKC lookups!)
    const boneBindings: VmdBoneBinding[] = [];
    for (let i = 0; i < pmxBones.length; i++) {
      const pb = pmxBones[i];
      const track = getBoneTrack(vmd, pb.name);
      if (!track || track.frames.length === 0) continue;
      boneBindings.push({
        boneIndex: i,
        canMove: Boolean(pb.flag & 0x0004),
        track,
        lastKeyIdx: 0,
      });
    }

    // 3. Pre-resolve active morph tracks into a flat array
    const morphBindings: VmdMorphBinding[] = [];
    for (const [name, mIdx] of morphIndexByName) {
      const track = getMorphTrack(vmd, name);
      if (!track || track.frames.length === 0) continue;
      morphBindings.push({ morphIndex: mIdx, track, lastKeyIdx: 0 });
    }

    const binding: VmdCharacterBinding = { fkDisabledIks, boneBindings, morphBindings };
    this.bindingCache.set(character, binding);
    return binding;
  }

  update(dt: number, character: LoadedCharacter | null, partnerCharacter: LoadedCharacter | null = null): void {
    if (!this.vmd) return;

    if (this.playing) {
      this.syncDurationFromAudio();
      if (this.audio && !this.audioFinished && !this.audio.paused && !isNaN(this.audio.currentTime)) {
        this.currentTime = this.audio.currentTime;
      } else {
        this.currentTime += Math.min(dt, 0.05);
      }
      // Enforce loop cutoff EVEN WHILE audio is still playing (e.g. 17s short dance + 3min full song)!
      if (this.totalDuration > 0 && this.currentTime >= this.totalDuration) {
        const consumed = this.onLoopComplete?.();
        if (consumed) return;
        this.restart();
      }
    }

    const motionSec = Math.max(0, this.currentTime + this.audioOffsetSec);
    const frame = Math.min(motionSec * 30, this.vmd.maxFrame);

    if (character && character.kind === 'pmx' && character.mesh) {
      this.applyFrame(character, frame, this.getCharacterBinding(character));
    }
    if (partnerCharacter && partnerCharacter.kind === 'pmx' && partnerCharacter.mesh) {
      this.applyFrame(partnerCharacter, frame, this.getCharacterBinding(partnerCharacter));
    }
  }

  private applyFrame(character: LoadedCharacter, frame: number, binding: VmdCharacterBinding): void {
    const vmd = this.vmd!;
    const { bones, boneRestPositions, pmxBones, mesh } = character;
    const { fkDisabledIks, boneBindings, morphBindings } = binding;

    // 1. Reset all bones to rest pose
    for (let i = 0; i < bones.length; i++) {
      bones[i].position.copy(boneRestPositions[i]);
      bones[i].quaternion.identity();
    }

    // 2. Apply pre-bound VMD bone tracks with O(1) sequential keyframe cursor!
    for (let b = 0; b < boneBindings.length; b++) {
      const entry = boneBindings[b];
      const bone = bones[entry.boneIndex];
      const rest = boneRestPositions[entry.boneIndex];
      const track = entry.track;
      const frames = track.frames;
      const n = frames.length;
      const canMove = entry.canMove;

      if (frame <= frames[0]) {
        entry.lastKeyIdx = 0;
        if (canMove) {
          bone.position.set(
            rest.x + track.positions[0],
            rest.y + track.positions[1],
            rest.z + track.positions[2]
          );
        }
        bone.quaternion.set(
          track.quaternions[0],
          track.quaternions[1],
          track.quaternions[2],
          track.quaternions[3]
        );
      } else if (frame >= frames[n - 1]) {
        entry.lastKeyIdx = n - 1;
        const pOff = (n - 1) * 3;
        const qOff = (n - 1) * 4;
        if (canMove) {
          bone.position.set(
            rest.x + track.positions[pOff],
            rest.y + track.positions[pOff + 1],
            rest.z + track.positions[pOff + 2]
          );
        }
        bone.quaternion.set(
          track.quaternions[qOff],
          track.quaternions[qOff + 1],
          track.quaternions[qOff + 2],
          track.quaternions[qOff + 3]
        );
      } else {
        const idx0 = findKeyframeFast(frames, frame, entry.lastKeyIdx);
        entry.lastKeyIdx = idx0;
        const idx1 = Math.min(n - 1, idx0 + 1);
        const f0 = frames[idx0];
        const f1 = frames[idx1];
        const rawT = f1 > f0 ? (frame - f0) / (f1 - f0) : 0;

        const iOff = idx1 * 16;
        const interp = track.interps;
        const tr = evalMmdBezier(rawT, interp[iOff + 3], interp[iOff + 7], interp[iOff + 11], interp[iOff + 15]);

        if (canMove) {
          const tx = evalMmdBezier(rawT, interp[iOff], interp[iOff + 4], interp[iOff + 8], interp[iOff + 12]);
          const ty = evalMmdBezier(rawT, interp[iOff + 1], interp[iOff + 5], interp[iOff + 9], interp[iOff + 13]);
          const tz = evalMmdBezier(rawT, interp[iOff + 2], interp[iOff + 6], interp[iOff + 10], interp[iOff + 14]);
          const p0 = idx0 * 3;
          const p1 = idx1 * 3;
          bone.position.set(
            rest.x + track.positions[p0] + (track.positions[p1] - track.positions[p0]) * tx,
            rest.y + track.positions[p0 + 1] + (track.positions[p1 + 1] - track.positions[p0 + 1]) * ty,
            rest.z + track.positions[p0 + 2] + (track.positions[p1 + 2] - track.positions[p0 + 2]) * tz
          );
        }

        const q0 = idx0 * 4;
        const q1 = idx1 * 4;
        _q0.set(
          track.quaternions[q0],
          track.quaternions[q0 + 1],
          track.quaternions[q0 + 2],
          track.quaternions[q0 + 3]
        );
        _q1.set(
          track.quaternions[q1],
          track.quaternions[q1 + 1],
          track.quaternions[q1 + 2],
          track.quaternions[q1 + 3]
        );
        _qOut.copy(_q0).slerp(_q1, tr);
        bone.quaternion.copy(_qOut);
      }
    }

    // 3. Determine active ShowIK flags
    this.ikEnableMap.clear();
    if (vmd.showIkFrames.length > 0) {
      for (let i = 0; i < vmd.showIkFrames.length; i++) {
        const s = vmd.showIkFrames[i];
        if (s.frame > frame) break;
        for (const ik of s.iks) {
          this.ikEnableMap.set(ik.name, ik.enabled);
          const norm = normalizeMmdBoneName(ik.name);
          if (norm !== ik.name) this.ikEnableMap.set(norm, ik.enabled);
        }
      }
      for (let k = 0; k < character.ikDeformIndices.length; k++) {
        const pb = pmxBones[character.ikDeformIndices[k]];
        if (this.ikEnableMap.has(pb.name)) continue;
        const normVal = this.ikEnableMap.get(normalizeMmdBoneName(pb.name));
        if (normVal !== undefined) this.ikEnableMap.set(pb.name, normVal);
      }
    } else if (fkDisabledIks.size > 0) {
      for (const ikName of fkDisabledIks) {
        this.ikEnableMap.set(ikName, false);
      }
    }

    // 4. Solve MMD CCD IK + Grant-Parent constraints in PMX layer order
    solveMmdConstraints(character, true, this.ikEnableMap);

    // 5. Apply pre-bound VMD facial morph tracks with O(1) cursor
    const influences = mesh?.morphTargetInfluences;
    if (influences) {
      influences.fill(0);
      for (let m = 0; m < morphBindings.length; m++) {
        const entry = morphBindings[m];
        const track = entry.track;
        const frames = track.frames;
        const n = frames.length;
        let weight: number;
        if (frame <= frames[0]) {
          entry.lastKeyIdx = 0;
          weight = track.weights[0];
        } else if (frame >= frames[n - 1]) {
          entry.lastKeyIdx = n - 1;
          weight = track.weights[n - 1];
        } else {
          const i0 = findKeyframeFast(frames, frame, entry.lastKeyIdx);
          entry.lastKeyIdx = i0;
          const i1 = Math.min(n - 1, i0 + 1);
          const t = frames[i1] > frames[i0] ? (frame - frames[i0]) / (frames[i1] - frames[i0]) : 0;
          weight = track.weights[i0] + (track.weights[i1] - track.weights[i0]) * t;
        }
        influences[entry.morphIndex] = THREE.MathUtils.clamp(weight, 0, 1);
      }
    }
  }
}
