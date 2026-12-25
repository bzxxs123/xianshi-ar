export type ModelFormat = 'pmx' | 'vrm' | 'glb';

export interface CatalogEntry {
  id: string;
  name: string;
  subtitle: string;
  category?: string;
  accent: string;
  format?: ModelFormat;
  isLocal?: boolean;
  sourceKey?: string;
  pmxUrl: string;
  metaUrl: string;
  tris: number;
  sizeMB: number;
}

export interface TextureMeta {
  hasAlpha: boolean;
  hasPartialAlpha: boolean;
  missing: boolean;
  w: number;
  h: number;
  orig: string;
}

export interface ModelMeta {
  id: string;
  name: string;
  subtitle: string;
  accent: string;
  verts: number;
  tris: number;
  textures: Record<string, TextureMeta>;
}

export type TrackingMode = 'free' | 'gyro' | 'mindar' | 'alva' | 'webxr';

export type TrackingQuality = 'good' | 'fair' | 'poor' | 'lost';

export type FreeGestureAction = 'move' | 'rotate';

export type MindArSurface = 'flat' | 'vertical';

export type PoseId = 'idle' | 'wave' | 'grace' | 'hover' | 'salute';

export type ExpressionId = 'auto' | 'smile' | 'wink' | 'surprised' | 'shy' | 'angry';

export type RenderStyle = 'anime' | 'blend' | 'figure' | 'cinema';

export type QualityTier = 'smooth' | 'balanced' | 'ultra';

export type SummonStyle = 'starlight' | 'petals' | 'magic' | 'portal' | 'pixel' | 'none';

export type ScalePresetId = 'figure' | 'desk' | 'mini' | 'life';

export type OcclusionMode = 'off' | 'hand' | 'desk';

export type AspectRatioId = 'full' | '9:16' | '16:9' | '1:1';

export type VideoQuality = '1080p60' | '1080p' | '720p';

export type CameraRigMode = 'off' | 'orbit' | 'dolly-in' | 'dolly-out' | 'tilt-up';

export interface PoseOption {
  id: PoseId;
  label: string;
}

export interface ExpressionOption {
  id: ExpressionId;
  label: string;
}

export interface MotionAudioChoice {
  name: string;
  url: string;
}

export interface MotionEntry {
  id: string;
  name: string;
  credit: string;
  isLocal?: boolean;
  sourceKey?: string;
  vmdUrl: string;
  extraVmdUrls?: string[];
  audioUrl?: string;
  audioChoices?: MotionAudioChoice[];
  activeAudioIdx?: number;
  audioOffsetSec?: number;
  duration: number;
}
