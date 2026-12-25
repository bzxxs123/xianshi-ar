import * as THREE from 'three';
import './style.css';
import type {
  AspectRatioId,
  CameraRigMode,
  CatalogEntry,
  MotionEntry,
  OcclusionMode,
  QualityTier,
  RenderStyle,
  ScalePresetId,
  SummonStyle,
  TrackingMode,
  TrackingQuality,
  VideoQuality,
} from './types';
import { loadPmxCharacter, type LoadedCharacter } from './engine/pmxBuilder';
import {
  CharacterAnimator,
  EXPRESSION_OPTIONS,
  POSE_OPTIONS,
} from './engine/characterAnimator';
import { SummonVfx } from './engine/summonVfx';
import { CameraManager, computeCropRect } from './engine/cameraManager';
import { TrackingController } from './engine/trackingController';
import { NativeTable } from './engine/nativeTable';
import { VmdPlayer } from './engine/vmdPlayer';
import { SpringPhysics } from './engine/springPhysics';
import { SoundFx } from './engine/soundFx';
import { RecorderManager, type RecordedClip } from './engine/recorderManager';
import { PerfMonitor } from './engine/perfMonitor';
import { OcclusionEngine } from './engine/occlusionEngine';
import { CompanionBrain } from './engine/companionBrain';
import { ArDiagnostics } from './engine/arDiagnostics';
import type { ImportedCharacterAsset, ImportedMotionAsset } from './engine/localImporter';
import {
  deleteImportRecord,
  excludeItemInVaultRecord,
  hydrateRecordFiles,
  listImportRecords,
  saveImportRecord,
} from './engine/localVault';

const MAX_GPU_CACHE = 3; // Protects primary + duo partner + 1 instant swap while keeping mobile VRAM lean
const _projVec = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _ndcVec = new THREE.Vector2();
const _floorPlane = new THREE.Plane();
const _floorNormal = new THREE.Vector3();
const _floorPoint = new THREE.Vector3();
const _floorHit = new THREE.Vector3();
const _invAnchor = new THREE.Matrix4();

const SCALE_PRESET_MAP: Record<ScalePresetId, { scale: number; label: string }> = {
  figure: { scale: 0.42, label: '手办 25cm' },
  desk: { scale: 0.68, label: '桌宠 50cm' },
  mini: { scale: 1.0, label: '迷你 1m' },
  life: { scale: 1.55, label: '等身 1.6m' },
};

const RENDER_STYLE_CONFIG: Record<
  RenderStyle,
  {
    styleMode: number;
    spec: number;
    contrast: number;
    outline: number;
    shadowBoost: number;
    tintWeight: number;
    persistRingDefault: boolean;
    label: string;
  }
> = {
  anime: {
    styleMode: 0,
    spec: 0,
    contrast: 1.0,
    outline: 0.42,
    shadowBoost: 0.95,
    tintWeight: 0.16,
    persistRingDefault: true,
    label: '原画风',
  },
  blend: {
    styleMode: 1,
    spec: 0.04,
    contrast: 1.02,
    outline: 0.24,
    shadowBoost: 1.2,
    tintWeight: 0.46,
    persistRingDefault: false,
    label: '环境融合',
  },
  figure: {
    styleMode: 2,
    spec: 0.5,
    contrast: 1.12,
    outline: 0.18,
    shadowBoost: 1.42,
    tintWeight: 0.34,
    persistRingDefault: false,
    label: '手办风',
  },
  cinema: {
    styleMode: 3,
    spec: 0.12,
    contrast: 1.09,
    outline: 0.22,
    shadowBoost: 1.28,
    tintWeight: 0.38,
    persistRingDefault: false,
    label: '电影风',
  },
};

class XianshiApp {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private clock = new THREE.Clock();

  private stageAnchor = new THREE.Group();
  private characterWrapper = new THREE.Group();
  private partnerWrapper = new THREE.Group();

  private hemiLight: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;

  private animator = new CharacterAnimator();
  private partnerAnimator = new CharacterAnimator();
  private vmdPlayer = new VmdPlayer();
  private springPhysics = new SpringPhysics();
  private partnerPhysics = new SpringPhysics();
  private sfx = new SoundFx();
  private vfx = new SummonVfx();
  private cameraManager: CameraManager;
  private tracking: TrackingController;
  private nativeTable: NativeTable;
  private occlusion: OcclusionEngine;
  private arDiag: ArDiagnostics;
  private companion: CompanionBrain;
  private modeRequest = 0;
  private recorder = new RecorderManager();
  private perfMonitor = new PerfMonitor();

  private catalog: CatalogEntry[] = [];
  private localCharacters = new Map<string, ImportedCharacterAsset>();
  private localMotions = new Map<string, ImportedMotionAsset>();
  private gpuCache = new Map<string, LoadedCharacter>();

  private motions: MotionEntry[] = [];
  private activeMotion: MotionEntry | null = null;
  private activeEntry: CatalogEntry | null = null;
  private activeCharacter: LoadedCharacter | null = null;
  private partnerEntry: CatalogEntry | null = null;
  private partnerCharacter: LoadedCharacter | null = null;
  private loadSeq = 0;
  private partnerLoadSeq = 0;
  private portraitCache = new Map<string, string>();
  private portraitRT: THREE.WebGLRenderTarget | null = null;
  private portraitCam = new THREE.PerspectiveCamera(27, 1, 0.05, 12);
  private arStatusText = '';

  private userLightMultiplier = 1.0;
  private lightAngleDeg = 30;
  private userOverrodeLightAngle = false;
  private autoLightEnabled = true;
  private outlineEnabled = true;
  private renderStyle: RenderStyle = 'anime';
  private aspectRatio: AspectRatioId = 'full';
  private videoQuality: VideoQuality = '1080p60';
  private cameraRigMode: CameraRigMode = 'off';
  private cameraRigTime = 0;
  private rigBaseYaw = 0;
  private rigBaseScale = 1;
  private recMinimalEnabled = true;
  private autoStopDanceRecord = false;
  private watermarkEnabled = false;
  private videoWatermarkEnabled = false;
  private customWatermarkText = '';
  private captureMode: 'photo' | 'video' = 'photo';
  private timerEnabled = false;
  private countdownTimerId = 0;
  // Smart consumer AR default: Desktop SLAM (桌面召唤) instead of Gyroscope!
  private lastArMode: TrackingMode = 'alva';
  private photoQueued = false;
  private resumeAfterPreview = false;
  private pausedInBg = false;
  private toastTimer = 0;
  private bubbleTimer = 0;

  // Long-press summon ceremony charge state
  private chargeActive = false;
  private chargeProgress = 0;
  private chargeTickTimer = 0;
  private chargeOnRelease: (() => void) | null = null;

  // Last captured media for native Web Share & cleanup
  private lastMediaBlob: Blob | null = null;
  private lastMediaName = 'xianshizhaohuan.png';
  private lastVideoUrl: string | null = null;

  // DOM refs
  private videoEl = document.getElementById('camera-video') as HTMLVideoElement;
  private studioBackdrop = document.getElementById('studio-backdrop') as HTMLDivElement;
  private canvasEl = document.getElementById('ar-canvas') as HTMLCanvasElement;
  private occlusionCanvas = document.getElementById('occlusion-canvas') as HTMLCanvasElement;
  private cinemaVignette = document.getElementById('cinema-vignette') as HTMLDivElement;
  private arDiagCanvas = document.getElementById('ar-diag-canvas') as HTMLCanvasElement;
  private aspectMask = document.getElementById('aspect-mask') as HTMLDivElement;
  private aspectFrame = document.getElementById('aspect-frame') as HTMLDivElement;
  private gridOverlay = document.getElementById('grid-overlay') as HTMLDivElement;
  private scanFrameEl = document.getElementById('scan-frame') as HTMLDivElement;
  private reactionBubble = document.getElementById('reaction-bubble') as HTMLDivElement;
  private flashEl = document.getElementById('shutter-flash') as HTMLDivElement;
  private dropOverlay = document.getElementById('drop-overlay') as HTMLDivElement;
  private localFileInput = document.getElementById('local-file-input') as HTMLInputElement;
  private localFolderInput = document.getElementById('local-folder-input') as HTMLInputElement;
  private localMotionInput = document.getElementById('local-motion-input') as HTMLInputElement;
  private localAudioInput = document.getElementById('local-audio-input') as HTMLInputElement;
  private localBgInput = document.getElementById('local-bg-input') as HTMLInputElement;
  private countdownOverlay = document.getElementById('countdown-overlay') as HTMLDivElement;
  private countdownNum = document.getElementById('countdown-num') as HTMLSpanElement;
  private onboardCard = document.getElementById('onboard-card') as HTMLDivElement;
  private btnDismissOnboard = document.getElementById('btn-dismiss-onboard') as HTMLButtonElement;
  private loadingPill = document.getElementById('loading-pill') as HTMLDivElement;
  private loadingText = document.getElementById('loading-text') as HTMLSpanElement;
  private toastEl = document.getElementById('toast') as HTMLDivElement;
  private recBadge = document.getElementById('rec-badge') as HTMLDivElement;
  private recTimerEl = document.getElementById('rec-timer') as HTMLSpanElement;
  private btnRecLock = document.getElementById('btn-rec-lock') as HTMLButtonElement;
  private btnRecMinimalStop = document.getElementById('btn-rec-minimal-stop') as HTMLButtonElement;
  private occlusionBar = document.getElementById('occlusion-bar') as HTMLDivElement;
  private btnOccBrush = document.getElementById('btn-occ-brush') as HTMLButtonElement;
  private btnOccEraser = document.getElementById('btn-occ-eraser') as HTMLButtonElement;
  private btnOccUndo = document.getElementById('btn-occ-undo') as HTMLButtonElement;
  private btnOccClear = document.getElementById('btn-occ-clear') as HTMLButtonElement;
  private btnOccDone = document.getElementById('btn-occ-done') as HTMLButtonElement;
  private perfPill = document.getElementById('perf-pill') as HTMLDivElement;

  private gestureHint = document.getElementById('gesture-hint') as HTMLDivElement;
  private cameraBanner = document.getElementById('camera-banner') as HTMLDivElement;
  private cameraBannerText = document.getElementById('camera-banner-text') as HTMLSpanElement;

  private btnSettings = document.getElementById('btn-settings') as HTMLButtonElement;
  private settingsPopover = document.getElementById('settings-popover') as HTMLDivElement;
  private settingsCamState = document.getElementById('settings-cam-state') as HTMLSpanElement;
  private settingsLockState = document.getElementById('settings-lock-state') as HTMLSpanElement;
  private btnSettingsClarity = document.getElementById('btn-settings-clarity') as HTMLButtonElement;
  private settingsClarityState = document.getElementById('settings-clarity-state') as HTMLSpanElement;
  private btnSettingsImport = document.getElementById('btn-settings-import') as HTMLButtonElement;
  private btnSettingsGuide = document.getElementById('btn-settings-guide') as HTMLButtonElement;

  private tuneDrawer = document.getElementById('tune-drawer') as HTMLElement;
  private tabPose = document.getElementById('tab-pose') as HTMLButtonElement;
  private tabVisual = document.getElementById('tab-visual') as HTMLButtonElement;
  private tabStudio = document.getElementById('tab-studio') as HTMLButtonElement;
  private panelPose = document.getElementById('panel-pose') as HTMLDivElement;
  private panelVisual = document.getElementById('panel-visual') as HTMLDivElement;
  private panelStudio = document.getElementById('panel-studio') as HTMLDivElement;

  private btnOpenPlaza = document.getElementById('btn-open-plaza') as HTMLButtonElement;
  private dockCharAvatar = document.getElementById('dock-char-avatar') as HTMLImageElement;
  private dockCharInitial = document.getElementById('dock-char-initial') as HTMLSpanElement;
  private btnTune = document.getElementById('btn-tune') as HTMLButtonElement;
  private btnShutter = document.getElementById('btn-shutter') as HTMLButtonElement;
  private btnCapPhoto = document.getElementById('btn-cap-photo') as HTMLButtonElement;
  private btnCapVideo = document.getElementById('btn-cap-video') as HTMLButtonElement;
  private btnTimerToggle = document.getElementById('btn-timer-toggle') as HTMLButtonElement;
  private btnResummon = document.getElementById('btn-resummon') as HTMLButtonElement;
  private btnCameraToggle = document.getElementById('btn-camera-toggle') as HTMLButtonElement;
  private btnFlipCamera = document.getElementById('btn-flip-camera') as HTMLButtonElement;
  private btnStartCamera = document.getElementById('btn-start-camera') as HTMLButtonElement;
  private btnBannerBg = document.getElementById('btn-banner-bg') as HTMLButtonElement;
  private btnCleanMode = document.getElementById('btn-clean-mode') as HTMLButtonElement;
  private btnExitClean = document.getElementById('exit-clean-btn') as HTMLButtonElement;

  // Mode top group, status dot & expandable AR subbar refs
  private btnGroupFree = document.getElementById('btn-group-free') as HTMLButtonElement;
  private btnGroupAr = document.getElementById('btn-group-ar') as HTMLButtonElement;
  private statusIndicator = document.getElementById('status-indicator') as HTMLButtonElement;
  private statusDot = document.getElementById('status-dot') as HTMLSpanElement;
  private statusLabel = document.getElementById('status-label') as HTMLSpanElement;
  private trackingBars = document.getElementById('tracking-bars') as HTMLSpanElement;
  private lowLightPill = document.getElementById('low-light-pill') as HTMLDivElement;
  private modeSubbar = document.getElementById('mode-subbar') as HTMLDivElement;
  private arSubmodeRow = document.getElementById('ar-submode-row') as HTMLDivElement;
  private subbarGyro = document.getElementById('subbar-gyro') as HTMLDivElement;
  private subbarMindar = document.getElementById('subbar-mindar') as HTMLDivElement;
  private subbarAlva = document.getElementById('subbar-alva') as HTMLDivElement;
  private btnFreeMove = document.getElementById('btn-free-move') as HTMLButtonElement;
  private btnFreeRotate = document.getElementById('btn-free-rotate') as HTMLButtonElement;
  private btnLockPos = document.getElementById('btn-lock-pos') as HTMLButtonElement;
  private btnDrawerLock = document.getElementById('btn-drawer-lock') as HTMLButtonElement;
  private btnCustomBg = document.getElementById('btn-custom-bg') as HTMLButtonElement;
  private btnClearBg = document.getElementById('btn-clear-bg') as HTMLButtonElement;
  private btnGyroRecenter = document.getElementById('btn-gyro-recenter') as HTMLButtonElement;
  private btnMindarFlat = document.getElementById('btn-mindar-flat') as HTMLButtonElement;
  private btnMindarVertical = document.getElementById('btn-mindar-vertical') as HTMLButtonElement;
  private btnMindarSnap = document.getElementById('btn-mindar-snap') as HTMLButtonElement;
  private btnAlvaPlace = document.getElementById('btn-alva-place') as HTMLButtonElement;
  private btnAlvaReset = document.getElementById('btn-alva-reset') as HTMLButtonElement;

  // Tune sliders & checkboxes
  private sliderRotate = document.getElementById('slider-rotate') as HTMLInputElement;
  private valRotate = document.getElementById('val-rotate') as HTMLSpanElement;
  private sliderScale = document.getElementById('slider-scale') as HTMLInputElement;
  private valScale = document.getElementById('val-scale') as HTMLSpanElement;
  private sliderLight = document.getElementById('slider-light') as HTMLInputElement;
  private valLight = document.getElementById('val-light') as HTMLSpanElement;
  private sliderLightAngle = document.getElementById('slider-light-angle') as HTMLInputElement;
  private valLightAngle = document.getElementById('val-light-angle') as HTMLSpanElement;
  private chkPhysics = document.getElementById('chk-physics') as HTMLInputElement;
  private chkOutline = document.getElementById('chk-outline') as HTMLInputElement;
  private chkAutoLight = document.getElementById('chk-auto-light') as HTMLInputElement;
  private chkShadow = document.getElementById('chk-shadow') as HTMLInputElement;
  private chkPersistRing = document.getElementById('chk-persist-ring') as HTMLInputElement;
  private chkLookAt = document.getElementById('chk-lookat') as HTMLInputElement;
  private chkSfx = document.getElementById('chk-sfx') as HTMLInputElement;
  private chkCompanion = document.getElementById('chk-companion') as HTMLInputElement;
  private chkGrid = document.getElementById('chk-grid') as HTMLInputElement;
  private chkRecMinimal = document.getElementById('chk-rec-minimal') as HTMLInputElement;
  private chkWatermark = document.getElementById('chk-watermark') as HTMLInputElement;
  private chkVideoWatermark = document.getElementById('chk-video-watermark') as HTMLInputElement;
  private inputWatermark = document.getElementById('input-watermark') as HTMLInputElement;
  private chkPerf = document.getElementById('chk-perf') as HTMLInputElement;
  private btnReopenPaint = document.getElementById('btn-reopen-paint') as HTMLButtonElement;
  private btnChargeSummon = document.getElementById('btn-charge-summon') as HTMLButtonElement;
  private chargeFill = document.getElementById('charge-fill') as HTMLSpanElement;
  private chargeLabel = document.getElementById('charge-label') as HTMLSpanElement;
  private btnStudioDanceRec = document.getElementById('btn-studio-dance-rec') as HTMLButtonElement;
  private btnQuickDanceRec = document.getElementById('btn-quick-dance-rec') as HTMLButtonElement;
  private btnResetPos = document.getElementById('btn-reset-pos') as HTMLButtonElement;

  // Preview modal refs
  private photoModal = document.getElementById('photo-modal') as HTMLDivElement;
  private photoPreview = document.getElementById('photo-preview') as HTMLImageElement;
  private videoPreview = document.getElementById('video-preview') as HTMLVideoElement;
  private btnClosePhoto = document.getElementById('btn-close-photo') as HTMLButtonElement;
  private btnShareMedia = document.getElementById('btn-share-media') as HTMLButtonElement;
  private btnSavePhoto = document.getElementById('btn-save-photo') as HTMLAnchorElement;

  // Dance bar refs
  private danceActiveTools = document.getElementById('dance-active-tools') as HTMLDivElement;
  private danceBar = document.getElementById('dance-bar') as HTMLDivElement;
  private danceWaveform = document.getElementById('dance-waveform') as HTMLDivElement;
  private btnMotionLib = document.getElementById('btn-motion-lib') as HTMLButtonElement;
  private btnDanceToggle = document.getElementById('btn-dance-toggle') as HTMLButtonElement;
  private iconPause = document.getElementById('icon-pause') as HTMLElement;
  private iconPlay = document.getElementById('icon-play') as HTMLElement;
  private danceNameEl = document.getElementById('dance-name') as HTMLSpanElement;
  private danceTimeEl = document.getElementById('dance-time') as HTMLSpanElement;
  private danceProgressTrack = document.getElementById('dance-progress-track') as HTMLDivElement;
  private danceProgressFill = document.getElementById('dance-progress-fill') as HTMLDivElement;
  private btnDanceAudioSwitch = document.getElementById('btn-dance-audio-switch') as HTMLButtonElement;
  private danceSyncGroup = document.getElementById('dance-sync-group') as HTMLDivElement;
  private btnSyncMinus = document.getElementById('btn-sync-minus') as HTMLButtonElement;
  private btnSyncReset = document.getElementById('btn-sync-reset') as HTMLButtonElement;
  private btnSyncPlus = document.getElementById('btn-sync-plus') as HTMLButtonElement;
  private btnDanceMute = document.getElementById('btn-dance-mute') as HTMLButtonElement;
  private iconVolOn = document.getElementById('icon-vol-on') as HTMLElement;
  private iconVolOff = document.getElementById('icon-vol-off') as HTMLElement;
  private btnDanceStop = document.getElementById('btn-dance-stop') as HTMLButtonElement;

  // Import Center modal refs
  private importModal = document.getElementById('import-modal') as HTMLDivElement;
  private impTabModel = document.getElementById('imp-tab-model') as HTMLButtonElement;
  private impTabMotion = document.getElementById('imp-tab-motion') as HTMLButtonElement;
  private impTabGuide = document.getElementById('imp-tab-guide') as HTMLButtonElement;
  private impPanelModel = document.getElementById('imp-panel-model') as HTMLDivElement;
  private impPanelMotion = document.getElementById('imp-panel-motion') as HTMLDivElement;
  private impPanelGuide = document.getElementById('imp-panel-guide') as HTMLDivElement;
  private btnCloseImport = document.getElementById('btn-close-import') as HTMLButtonElement;
  private btnPickModelFiles = document.getElementById('btn-pick-model-files') as HTMLButtonElement;
  private btnPickModelFolder = document.getElementById('btn-pick-model-folder') as HTMLButtonElement;
  private btnPickMotionFiles = document.getElementById('btn-pick-motion-files') as HTMLButtonElement;
  private btnPickBgmFile = document.getElementById('btn-pick-bgm-file') as HTMLButtonElement;
  private btnGuideToImport = document.getElementById('btn-guide-to-import') as HTMLButtonElement;
  private directUrlForm = document.getElementById('direct-url-form') as HTMLFormElement;
  private directUrlInput = document.getElementById('direct-url-input') as HTMLInputElement;
  private importedModelList = document.getElementById('imported-model-list') as HTMLDivElement;
  private motionLibraryList = document.getElementById('motion-library-list') as HTMLDivElement;

  // Character Plaza modal refs
  private plazaModal = document.getElementById('plaza-modal') as HTMLDivElement;
  private plazaCount = document.getElementById('plaza-count') as HTMLSpanElement;
  private plazaDuoBar = document.getElementById('plaza-duo-bar') as HTMLDivElement;
  private plazaDuoLabel = document.getElementById('plaza-duo-label') as HTMLSpanElement;
  private btnClearDuo = document.getElementById('btn-clear-duo') as HTMLButtonElement;
  private btnPlazaImport = document.getElementById('btn-plaza-import') as HTMLButtonElement;
  private btnClosePlaza = document.getElementById('btn-close-plaza') as HTMLButtonElement;
  private plazaSearch = document.getElementById('plaza-search') as HTMLInputElement;
  private plazaCategories = document.getElementById('plaza-categories') as HTMLDivElement;
  private plazaGrid = document.getElementById('plaza-grid') as HTMLDivElement;
  private btnPlazaPlaybox = document.getElementById('btn-plaza-playbox') as HTMLButtonElement;
  private activePlazaCategory = '全部';
  private localVaultIdByItemId = new Map<string, string>();

  constructor() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvasEl,
      alpha: true,
      antialias: true,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.perfMonitor.getDpr());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    const initSpec = this.perfMonitor.getSpec();
    this.springPhysics.setHalfRate(initSpec.halfRatePhysics);
    this.partnerPhysics.setHalfRate(initSpec.halfRatePhysics);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      48,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.05,
      60
    );

    this.hemiLight = new THREE.HemisphereLight(0xf6f9ff, 0xbfd0ea, 1.18);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.02);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xdcebff, 0.38);
    this.scene.add(this.fillLight);
    this.applyLightDirection();

    this.stageAnchor.add(this.vfx.group);
    this.stageAnchor.add(this.characterWrapper);
    this.partnerWrapper.position.set(0.54, 0, 0.04);
    this.partnerWrapper.rotation.y = -0.14;
    this.stageAnchor.add(this.partnerWrapper);
    this.vfx.attachCharacterWrapper(this.characterWrapper);
    this.vfx.setOnSummonComplete(() => {
      if (!this.vmdPlayer.isActive() && this.stageAnchor.visible) {
        this.animator.triggerTapReaction('greeting');
      }
    });
    this.scene.add(this.stageAnchor);
    this.nativeTable = new NativeTable(this.renderer, this.stageAnchor);
    this.nativeTable.onPlaced = () => {
      this.springPhysics.resetNodes();
      this.vfx.playSummon();
      this.sfx.playSummon();
    };

    this.cameraManager = new CameraManager(this.videoEl);
    this.occlusion = new OcclusionEngine(this.occlusionCanvas, this.videoEl);
    this.arDiag = new ArDiagnostics(this.arDiagCanvas, this.videoEl);
    this.companion = new CompanionBrain({
      onSurprise: (line) => {
        this.sfx.playSurprise();
        if (this.activeCharacter?.getHeadWorldPosition(_projVec)) {
          _projVec.project(this.camera);
          const sx = (_projVec.x * 0.5 + 0.5) * window.innerWidth;
          const sy = (-_projVec.y * 0.5 + 0.5) * window.innerHeight;
          this.showReactionBubble(sx, sy - 24, line);
        }
      },
    });
    this.vmdPlayer.onLoopComplete = () => {
      if (this.autoStopDanceRecord && this.recorder.isRecording()) {
        this.autoStopDanceRecord = false;
        this.vmdPlayer.togglePlayPause();
        this.syncDanceIcons(false);
        void this.toggleVideoRecording();
        this.showToast('舞蹈已完整录制完成！');
        return true;
      }
      return false;
    };
    this.tracking = new TrackingController(
      this.canvasEl,
      this.videoEl,
      this.camera,
      this.stageAnchor,
      {
        onTransformChange: () => {
          this.syncSlidersFromTracking();
          this.gestureHint.classList.add('faded');
        },
        onTapCanvas: (x, y) => this.handleCanvasTap(x, y),
        onDoubleTapCanvas: (x, y) => this.handleCanvasDoubleTap(x, y),
        onPointerLook: (nx, ny) => {
          if (this.tracking.getMode() === 'free') {
            this.animator.setLookTarget(nx, ny);
            this.partnerAnimator.setLookTarget(nx, ny);
          }
        },
        onToast: (msg) => this.showToast(msg),
        onStatusText: (text) => this.updateModeStatusText(text),
        onPlacementReady: (ready) => {
          this.btnAlvaPlace.disabled = !ready;
          this.btnAlvaPlace.textContent = ready && this.stageAnchor.visible ? '重新放置' : '点击 / 长按召唤';
        },
        onScanFrameVisible: (visible) => this.scanFrameEl.classList.toggle('hidden', !visible),
        onModeFallback: (mode) => this.updateModeButtons(mode),
      }
    );

    this.setupUI();
    this.setupDragAndDrop();
    window.addEventListener('resize', this.onResize);
    this.videoEl.addEventListener('resize', () => {
      const mode = this.tracking.getMode();
      if (!this.nativeTable.active && this.videoEl.readyState >= 2 &&
          (mode === 'mindar' || mode === 'alva')) void this.tracking.setMode(mode, true);
    });
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.renderer.setAnimationLoop(this.tick);
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const catalogUrl =
      params.get('catalog') ||
      (import.meta.env.VITE_CATALOG_URL as string | undefined) ||
      './models/catalog.json';

    try {
      const resp = await fetch(catalogUrl);
      if (resp.ok) {
        this.catalog = (await resp.json()) as CatalogEntry[];
      }
    } catch {
      // Built-in catalog is optional (e.g. source-only GitHub clone); local import still works!
    }

    try {
      const mResp = await fetch('./motions/catalog.json');
      if (mResp.ok) {
        this.motions = (await mResp.json()) as MotionEntry[];
        if (this.motions.length > 0) {
          this.setActiveMotionMeta(this.motions[0]);
        }
      }
    } catch {
      // Optional motions catalog
    }

    // Hydrate previously saved user-imported characters & motions from IndexedDB vault!
    await this.hydrateLocalVault();

    const camOk = await this.tryStartCamera(true);
    if (!camOk) {
      this.cameraBanner.classList.remove('hidden');
      this.gestureHint.classList.add('hidden');
      if (!window.isSecureContext) {
        this.cameraBannerText.textContent = '局域网手机开启相机需 HTTPS';
      }
    }

    // Support direct ?model=<url> or ?char=<id> deep-links!
    const directModelUrl = params.get('model');
    if (directModelUrl) {
      await this.handleDirectUrlImport(directModelUrl);
      return;
    }

    const reqCharId = params.get('char');
    const initial =
      (reqCharId && this.catalog.find((c) => c.id === reqCharId)) || this.catalog[0];
    if (initial) {
      await this.selectCharacter(initial, false);
    } else {
      this.loadingPill.classList.add('hidden');
      this.renderPlaza();
      this.renderImportLists();
      this.importModal.classList.remove('hidden');
      this.showToast('未配置内置角色，请导入本地 .zip / .pmx / .vrm / .glb 模型');
    }
    this.maybeShowOnboarding();
  }

  private maybeShowOnboarding(): void {
    try {
      if (localStorage.getItem('xianshi_onboard_v1')) return;
    } catch {
      return;
    }
    this.onboardCard.classList.remove('hidden');
    const dismiss = () => {
      this.onboardCard.classList.add('hidden');
      try {
        localStorage.setItem('xianshi_onboard_v1', '1');
      } catch {
        // Ignore storage errors in private browsing
      }
    };
    this.btnDismissOnboard.addEventListener('click', dismiss, { once: true });
    this.onboardCard.addEventListener('click', dismiss, { once: true });
    window.setTimeout(dismiss, 4000);
  }

  private async hydrateLocalVault(): Promise<void> {
    const records = await listImportRecords();
    if (records.length === 0) return;

    const { parseLocalSelection } = await import('./engine/localImporter');
    for (const rec of records) {
      try {
        const excluded = new Set(rec.excludedKeys ?? []);
        const files = hydrateRecordFiles(rec);
        const parsed = await parseLocalSelection(files);
        for (const ch of parsed.characters) {
          if (ch.entry.sourceKey && excluded.has(ch.entry.sourceKey)) {
            ch.revokeAll();
            continue;
          }
          this.localCharacters.set(ch.entry.id, ch);
          this.localVaultIdByItemId.set(ch.entry.id, rec.id);
          this.catalog.push(ch.entry);
        }
        for (const mo of parsed.motions) {
          if (mo.entry.sourceKey && excluded.has(mo.entry.sourceKey)) {
            mo.revokeAll();
            continue;
          }
          this.localMotions.set(mo.entry.id, mo);
          this.localVaultIdByItemId.set(mo.entry.id, rec.id);
          this.motions.push(mo.entry);
        }
      } catch {
        // Skip corrupted record gracefully
      }
    }
  }

  private setActiveMotionMeta(m: MotionEntry): void {
    this.activeMotion = m;
    this.danceNameEl.textContent = m.name;
    this.danceNameEl.title = `${m.name} · ${m.credit}`;
    const hasMultiAudio = Boolean(m.audioChoices && m.audioChoices.length > 1);
    this.btnDanceAudioSwitch.classList.toggle('hidden', !hasMultiAudio);
    if (hasMultiAudio && m.audioChoices) {
      const idx = (m.activeAudioIdx ?? 0) + 1;
      this.btnDanceAudioSwitch.textContent = `音轨 ${idx}/${m.audioChoices.length}`;
    }
    this.danceBar.classList.remove('hidden');
  }

  private async tryStartCamera(silent = false): Promise<boolean> {
    const ok = await this.cameraManager.start();
    this.syncCameraUI(ok);
    if (!ok && !silent) {
      this.showToast(
        window.isSecureContext
          ? '无法开启摄像头，请检查浏览器相机权限'
          : '当前非 HTTPS 环境，手机浏览器会拦截摄像头权限'
      );
    }
    return ok;
  }

  private syncCameraUI(active: boolean): void {
    this.videoEl.classList.toggle('active', active);
    this.studioBackdrop.classList.toggle('hidden', active);
    this.settingsCamState.textContent = active ? '已开启' : '未开启';
    this.settingsCamState.classList.toggle('on', active);
    const mode = this.tracking.getMode();
    this.btnFlipCamera.classList.toggle('hidden', !active || mode === 'alva' || mode === 'mindar');
    if (active) {
      this.cameraBanner.classList.add('hidden');
    }
  }

  private updateDockAvatar(entry: CatalogEntry): void {
    const cached = this.portraitCache.get(entry.id);
    if (cached) {
      this.dockCharAvatar.src = cached;
      this.dockCharAvatar.alt = entry.name;
      this.dockCharAvatar.classList.remove('hidden');
      this.dockCharInitial.classList.add('hidden');
    } else {
      this.dockCharAvatar.classList.add('hidden');
      this.dockCharInitial.textContent = entry.name.slice(0, 1);
      this.dockCharInitial.classList.remove('hidden');
    }
  }

  private captureCharacterPortrait(entry: CatalogEntry, loaded: LoadedCharacter): void {
    if (this.portraitCache.has(entry.id)) {
      this.updateDockAvatar(entry);
      return;
    }

    const size = 160;
    if (!this.portraitRT) {
      this.portraitRT = new THREE.WebGLRenderTarget(size, size, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
      });
    }

    const wasAnchorVis = this.stageAnchor.visible;
    const wasVfxVis = this.vfx.group.visible;
    const savedWrapScale = this.characterWrapper.scale.clone();
    const savedWrapPos = this.characterWrapper.position.clone();
    const savedWrapRot = this.characterWrapper.rotation.clone();
    const savedKeyPos = this.keyLight.position.clone();

    // Neutralize any active summon emerge animation (scale=0.01 / y-offset) during offscreen headshot render
    this.stageAnchor.visible = true;
    this.vfx.group.visible = false;
    this.characterWrapper.scale.set(1, 1, 1);
    this.characterWrapper.position.set(0, 0, 0);
    this.characterWrapper.rotation.set(0, 0, 0);
    this.stageAnchor.updateMatrixWorld(true);
    loaded.root.updateMatrixWorld(true);

    const headWorld = new THREE.Vector3();
    loaded.getHeadWorldPosition(headWorld);
    const worldQuat = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();
    loaded.root.getWorldQuaternion(worldQuat);
    loaded.root.getWorldScale(worldScale);
    const s = Math.max(0.25, worldScale.y);

    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(worldQuat).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(worldQuat).normalize();
    const right = new THREE.Vector3().crossVectors(up, fwd).normalize();

    // Front studio lighting relative to character's face so headshot is always bright & crisp
    this.keyLight.position
      .copy(headWorld)
      .addScaledVector(fwd, 2.6 * s)
      .addScaledVector(up, 1.1 * s)
      .addScaledVector(right, 0.7 * s);

    // Tight headshot framing from chin through eyes, hair & hat silhouette
    const lookTarget = headWorld.clone().addScaledVector(up, 0.095 * s);
    this.portraitCam.fov = 27;
    this.portraitCam.aspect = 1;
    this.portraitCam.near = Math.max(0.01, 0.04 * s);
    this.portraitCam.far = Math.max(8, 12 * s);
    this.portraitCam.up.copy(up);
    this.portraitCam.position
      .copy(lookTarget)
      .addScaledVector(fwd, 0.68 * s)
      .addScaledVector(up, 0.01 * s);
    this.portraitCam.lookAt(lookTarget);
    this.portraitCam.updateProjectionMatrix();

    const prevTarget = this.renderer.getRenderTarget();
    const prevColor = new THREE.Color();
    this.renderer.getClearColor(prevColor);
    const prevAlpha = this.renderer.getClearAlpha();

    this.renderer.setRenderTarget(this.portraitRT);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.scene, this.portraitCam);

    const pixels = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(this.portraitRT, 0, 0, size, size, pixels);

    this.renderer.setRenderTarget(prevTarget);
    this.renderer.setClearColor(prevColor, prevAlpha);
    this.keyLight.position.copy(savedKeyPos);
    this.characterWrapper.scale.copy(savedWrapScale);
    this.characterWrapper.position.copy(savedWrapPos);
    this.characterWrapper.rotation.copy(savedWrapRot);
    this.stageAnchor.visible = wasAnchorVis;
    this.vfx.group.visible = wasVfxVis;
    this.stageAnchor.updateMatrixWorld(true);

    // Linear -> sRGB LUT + vertical flip (WebGL render target origin is bottom-left)
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const c = i / 255;
      const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      lut[i] = Math.min(255, Math.max(0, Math.round(srgb * 255)));
    }

    const fgCanvas = document.createElement('canvas');
    fgCanvas.width = size;
    fgCanvas.height = size;
    const fgCtx = fgCanvas.getContext('2d');
    if (!fgCtx) return;

    const imgData = fgCtx.createImageData(size, size);
    const dst = imgData.data;
    for (let y = 0; y < size; y++) {
      const srcRow = (size - 1 - y) * size * 4;
      const dstRow = y * size * 4;
      for (let x = 0; x < size; x++) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        const a = pixels[si + 3];
        if (a === 0) {
          dst[di] = 0;
          dst[di + 1] = 0;
          dst[di + 2] = 0;
          dst[di + 3] = 0;
        } else if (a < 255) {
          const invA = 255 / a;
          dst[di] = lut[Math.min(255, Math.round(pixels[si] * invA))];
          dst[di + 1] = lut[Math.min(255, Math.round(pixels[si + 1] * invA))];
          dst[di + 2] = lut[Math.min(255, Math.round(pixels[si + 2] * invA))];
          dst[di + 3] = a;
        } else {
          dst[di] = lut[pixels[si]];
          dst[di + 1] = lut[pixels[si + 1]];
          dst[di + 2] = lut[pixels[si + 2]];
          dst[di + 3] = 255;
        }
      }
    }
    fgCtx.putImageData(imgData, 0, 0);

    // Composite over a soft luminous anime backdrop matching the character's accent color
    const outCanvas = document.createElement('canvas');
    outCanvas.width = size;
    outCanvas.height = size;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;

    const grad = ctx.createRadialGradient(size * 0.5, size * 0.38, size * 0.08, size * 0.5, size * 0.5, size * 0.56);
    grad.addColorStop(0, '#e8f5ff');
    grad.addColorStop(0.55, entry.accent || '#6cc8ff');
    grad.addColorStop(1, '#1a2744');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(fgCanvas, 0, 0);

    const dataUrl = outCanvas.toDataURL('image/png');
    this.portraitCache.set(entry.id, dataUrl);
    if (this.activeEntry?.id === entry.id) {
      this.updateDockAvatar(entry);
    }
    if (!this.plazaModal.classList.contains('hidden')) {
      this.renderPlaza();
    }
  }

  private async selectCharacter(entry: CatalogEntry, playSound = true): Promise<void> {
    const seq = ++this.loadSeq;
    this.activeEntry = entry;
    this.applyAccent(entry.accent);
    this.updateDockAvatar(entry);

    // Fast path: LRU GPU cache hit => instant swap!
    const cached = this.gpuCache.get(entry.id);
    if (cached) {
      // Refresh LRU order
      this.gpuCache.delete(entry.id);
      this.gpuCache.set(entry.id, cached);
      this.mountCharacter(cached, entry, playSound);
      return;
    }

    this.loadingPill.classList.remove('hidden');
    this.loadingText.textContent = `正在召唤 ${entry.name}...`;

    try {
      const localAsset = this.localCharacters.get(entry.id);
      let loaded: LoadedCharacter;
      const aniso = this.perfMonitor.getEffectiveAnisotropy(this.renderer.capabilities.getMaxAnisotropy());

      if (localAsset && (localAsset.kind === 'vrm' || localAsset.kind === 'glb') && localAsset.modelUrl) {
        const { loadUniversalModel } = await import('./engine/universalLoader');
        loaded = await loadUniversalModel(
          localAsset.modelUrl,
          localAsset.kind,
          entry.accent,
          (p) => {
            if (seq !== this.loadSeq) return;
            this.loadingText.textContent = `正在召唤 ${entry.name} ${Math.round(p * 100)}%`;
          },
          localAsset.resolveResourceUrl,
          aniso
        );
      } else {
        loaded = await loadPmxCharacter(
          entry.pmxUrl,
          entry.metaUrl || null,
          entry.accent,
          (p) => {
            if (seq !== this.loadSeq) return;
            this.loadingText.textContent = `正在召唤 ${entry.name} ${Math.round(p * 100)}%`;
          },
          localAsset && localAsset.kind === 'pmx'
            ? {
                pmxBuffer: localAsset.pmxBuffer,
                resolveTextureUrl: localAsset.resolveTextureUrl,
              }
            : undefined,
          aniso
        );
      }

      if (seq !== this.loadSeq) {
        loaded.dispose();
        return;
      }

      if (!entry.tris && loaded.tris > 0) {
        entry.tris = loaded.tris;
      }

      // Store in bounded LRU GPU cache (never evict active primary OR active duo partner!)
      this.gpuCache.set(entry.id, loaded);
      while (this.gpuCache.size > MAX_GPU_CACHE) {
        let evictedKey: string | null = null;
        for (const k of this.gpuCache.keys()) {
          const ch = this.gpuCache.get(k);
          if (k !== entry.id && ch !== this.activeCharacter && ch !== this.partnerCharacter) {
            evictedKey = k;
            break;
          }
        }
        if (!evictedKey) break;
        const evicted = this.gpuCache.get(evictedKey);
        this.gpuCache.delete(evictedKey);
        evicted?.dispose();
      }

      this.mountCharacter(loaded, entry, playSound);
      this.loadingPill.classList.add('hidden');
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.loadingPill.classList.add('hidden');
      this.showToast(`召唤失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  }

  private async selectPartnerCharacter(entry: CatalogEntry): Promise<void> {
    if (this.activeEntry?.id === entry.id) {
      this.showToast('请选择与当前主角色不同的另一位角色进行双人同框');
      return;
    }
    const seq = ++this.partnerLoadSeq;
    const cached = this.gpuCache.get(entry.id);
    if (cached && cached !== this.activeCharacter) {
      this.mountPartnerCharacter(cached, entry);
      return;
    }

    this.loadingPill.classList.remove('hidden');
    this.loadingText.textContent = `正在邀请 ${entry.name} 同框...`;
    try {
      const localAsset = this.localCharacters.get(entry.id);
      let loaded: LoadedCharacter;
      const aniso = this.perfMonitor.getEffectiveAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
      if (localAsset && (localAsset.kind === 'vrm' || localAsset.kind === 'glb') && localAsset.modelUrl) {
        const { loadUniversalModel } = await import('./engine/universalLoader');
        loaded = await loadUniversalModel(
          localAsset.modelUrl,
          localAsset.kind,
          entry.accent,
          undefined,
          localAsset.resolveResourceUrl,
          aniso
        );
      } else {
        loaded = await loadPmxCharacter(
          entry.pmxUrl,
          entry.metaUrl || null,
          entry.accent,
          undefined,
          localAsset && localAsset.kind === 'pmx'
            ? {
                pmxBuffer: localAsset.pmxBuffer,
                resolveTextureUrl: localAsset.resolveTextureUrl,
              }
            : undefined,
          aniso
        );
      }
      if (seq !== this.partnerLoadSeq) {
        loaded.dispose();
        return;
      }
      this.gpuCache.set(entry.id, loaded);
      this.mountPartnerCharacter(loaded, entry);
      this.loadingPill.classList.add('hidden');
    } catch (err) {
      if (seq !== this.partnerLoadSeq) return;
      this.loadingPill.classList.add('hidden');
      this.showToast(`同框加载失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  }

  private mountPartnerCharacter(loaded: LoadedCharacter, entry: CatalogEntry): void {
    if (this.partnerCharacter && this.partnerCharacter !== loaded) {
      this.partnerWrapper.remove(this.partnerCharacter.root);
      const stillCached = Array.from(this.gpuCache.values()).includes(this.partnerCharacter);
      if (!stillCached && this.partnerCharacter !== this.activeCharacter) {
        this.partnerCharacter.dispose();
      }
    }
    this.partnerEntry = entry;
    this.partnerCharacter = loaded;
    this.applyStyleUniformsToCharacter(loaded);
    this.partnerWrapper.add(loaded.root);
    this.partnerAnimator.setCharacter(loaded);
    this.partnerAnimator.setPose(this.animator.getPose());
    this.partnerAnimator.setExpression(this.animator.getExpression());
    this.partnerPhysics.setCharacter(loaded);
    this.partnerPhysics.setEnabled(this.springPhysics.isEnabled());

    // Center both characters gracefully side-by-side!
    this.companion.setHomeX(-0.42);
    this.partnerWrapper.position.set(0.46, 0, 0.04);
    this.partnerWrapper.rotation.y = -0.14;
    this.sfx.playSummon();
    this.vfx.playTapBurst(false);
    this.updateDuoBarUI();
    this.showToast(`「${this.activeEntry?.name ?? ''}」与「${entry.name}」双人同框就绪！支持双人合影与共舞`);
  }

  private clearPartnerCharacter(): void {
    if (this.partnerCharacter) {
      this.partnerWrapper.remove(this.partnerCharacter.root);
      const stillCached = Array.from(this.gpuCache.values()).includes(this.partnerCharacter);
      if (!stillCached && this.partnerCharacter !== this.activeCharacter) {
        this.partnerCharacter.dispose();
      }
    }
    this.partnerCharacter = null;
    this.partnerEntry = null;
    this.partnerAnimator.setCharacter(null);
    this.partnerPhysics.setCharacter(null);
    this.companion.setHomeX(0);
    this.updateDuoBarUI();
  }

  private updateDuoBarUI(): void {
    const hasDuo = Boolean(this.partnerEntry && this.partnerCharacter);
    this.plazaDuoBar.classList.toggle('hidden', !hasDuo);
    if (hasDuo && this.partnerEntry) {
      this.plazaDuoLabel.textContent = `双人同框：${this.activeEntry?.name ?? ''} & ${this.partnerEntry.name}`;
    }
  }

  private applyStyleUniformsToCharacter(ch: LoadedCharacter | null): void {
    if (!ch) return;
    const cfg = RENDER_STYLE_CONFIG[this.renderStyle];
    const qSpec = this.perfMonitor.getSpec();
    ch.outlineStrengthUniform.value = this.outlineEnabled ? cfg.outline : 0;
    ch.styleUniforms.styleMode.value = cfg.styleMode;
    ch.styleUniforms.specStrength.value = cfg.spec;
    ch.styleUniforms.contrast.value = cfg.contrast;
    ch.styleUniforms.mipBias.value = qSpec.mipBias;
    ch.setTextureAnisotropy(
      this.perfMonitor.getEffectiveAnisotropy(this.renderer.capabilities.getMaxAnisotropy())
    );
  }

  private applyQualityTier(tier: QualityTier, announce = true): void {
    const spec = this.perfMonitor.setTier(tier, this.renderer);
    this.springPhysics.setHalfRate(spec.halfRatePhysics);
    this.partnerPhysics.setHalfRate(spec.halfRatePhysics);
    this.applyStyleUniformsToCharacter(this.activeCharacter);
    this.applyStyleUniformsToCharacter(this.partnerCharacter);
    for (const ch of this.gpuCache.values()) {
      this.applyStyleUniformsToCharacter(ch);
    }
    this.settingsClarityState.textContent = spec.label;
    for (const btn of document.querySelectorAll<HTMLButtonElement>('#clarity-tabs [data-clarity]')) {
      btn.classList.toggle('active', btn.dataset.clarity === tier);
    }
    if (announce) {
      const dprText = `${this.perfMonitor.getDpr().toFixed(2)}x`;
      this.showToast(`清晰度已切换为「${spec.label}」（${dprText} 渲染）`);
    }
  }

  private applyRenderStyle(style: RenderStyle, syncRingDefault = true): void {
    this.renderStyle = style;
    const cfg = RENDER_STYLE_CONFIG[style];
    this.cinemaVignette.classList.toggle('hidden', style !== 'cinema');
    if (syncRingDefault) {
      this.vfx.setPersistentRing(cfg.persistRingDefault);
      this.chkPersistRing.checked = cfg.persistRingDefault;
    }
    this.applyStyleUniformsToCharacter(this.activeCharacter);
    this.applyStyleUniformsToCharacter(this.partnerCharacter);
    for (const ch of this.gpuCache.values()) {
      this.applyStyleUniformsToCharacter(ch);
    }
    for (const btn of document.querySelectorAll<HTMLButtonElement>('#style-tabs [data-style]')) {
      btn.classList.toggle('active', btn.dataset.style === style);
    }
  }

  private mountCharacter(loaded: LoadedCharacter, entry: CatalogEntry, playSound: boolean): void {
    // If the newly selected primary was currently the partner, clear partner slot first
    if (this.partnerCharacter === loaded) {
      this.clearPartnerCharacter();
    }
    if (this.activeCharacter && this.activeCharacter !== loaded) {
      this.characterWrapper.remove(this.activeCharacter.root);
      const stillCached = Array.from(this.gpuCache.values()).includes(this.activeCharacter);
      if (!stillCached && this.activeCharacter !== this.partnerCharacter) {
        this.activeCharacter.dispose();
      }
    }

    this.activeCharacter = loaded;
    this.applyStyleUniformsToCharacter(loaded);
    this.characterWrapper.add(loaded.root);
    // Pre-compile GPU shader programs while loading pill is still shown => zero first-frame summon stutter!
    try {
      this.renderer.compile(this.scene, this.camera);
    } catch {
      // Ignore optional precompile edge cases
    }
    this.animator.setCharacter(loaded);
    this.springPhysics.setCharacter(loaded);
    this.vfx.setActiveCharacter(loaded);
    this.vfx.setAccentColor(entry.accent);
    this.vfx.playSummon();
    if (playSound) this.sfx.playSummon();
    this.updateDuoBarUI();

    // Capture a crisp 3D front portrait once 1 pose frame settles so the circular dock avatar shows her real face!
    if (!this.portraitCache.has(entry.id)) {
      window.requestAnimationFrame(() => {
        if (this.activeCharacter !== loaded || this.activeEntry?.id !== entry.id) return;
        this.animator.update(0.016, false);
        this.captureCharacterPortrait(entry, loaded);
      });
    } else {
      this.updateDockAvatar(entry);
    }
  }

  private handleCanvasTap(clientX: number, clientY: number): void {
    if (!this.stageAnchor.visible) return;
    this.gestureHint.classList.add('faded');
    this.companion.notifyUserInteraction();
    if (!this.activeCharacter) return;

    // 1. Detect if tap landed near character's head for a personality-aware headpat!
    let isHeadpat = false;
    if (this.activeCharacter.getHeadWorldPosition(_projVec)) {
      _projVec.project(this.camera);
      const sx = (_projVec.x * 0.5 + 0.5) * window.innerWidth;
      const sy = (-_projVec.y * 0.5 + 0.5) * window.innerHeight;
      const dist = Math.hypot(clientX - sx, clientY - sy);
      if (dist < Math.min(window.innerWidth, window.innerHeight) * 0.16) {
        isHeadpat = true;
      }
    }

    // 2. If NOT headpat & Companion Mode is ON (and not dancing), tap open desk spot -> walk there!
    if (!isHeadpat && this.companion.isCompanionMode() && !this.vmdPlayer.isActive()) {
      this.stageAnchor.updateMatrixWorld(true);
      _floorNormal.set(0, 1, 0).transformDirection(this.stageAnchor.matrixWorld).normalize();
      _floorPoint.setFromMatrixPosition(this.stageAnchor.matrixWorld);
      _floorPlane.setFromNormalAndCoplanarPoint(_floorNormal, _floorPoint);
      _ndcVec.set(
        (clientX / Math.max(1, window.innerWidth)) * 2 - 1,
        -(clientY / Math.max(1, window.innerHeight)) * 2 + 1
      );
      _raycaster.setFromCamera(_ndcVec, this.camera);
      if (_raycaster.ray.intersectPlane(_floorPlane, _floorHit)) {
        _invAnchor.copy(this.stageAnchor.matrixWorld).invert();
        _floorHit.applyMatrix4(_invAnchor);
        const distFromSelf = Math.hypot(
          _floorHit.x - this.characterWrapper.position.x,
          _floorHit.z - this.characterWrapper.position.z
        );
        if (distFromSelf > 0.22 && Math.hypot(_floorHit.x, _floorHit.z) < 1.15) {
          this.companion.walkTo(_floorHit.x, _floorHit.z);
          this.sfx.playPoke();
          this.showReactionBubble(clientX, clientY - 12, '♪ 过去看看~');
          return;
        }
      }
    }

    if (!this.vmdPlayer.isActive()) {
      this.animator.triggerTapReaction(isHeadpat ? 'headpat' : 'poke');
    }
    this.vfx.playTapBurst(isHeadpat);
    if (isHeadpat) {
      this.sfx.playHeadpat();
      this.showReactionBubble(
        clientX,
        clientY - 12,
        this.companion.getPersonalityHeadpatLine(this.activeEntry)
      );
    } else {
      this.sfx.playPoke();
    }
  }

  private handleCanvasDoubleTap(clientX: number, clientY: number): void {
    if (this.nativeTable.active) return;
    this.gestureHint.classList.add('faded');
    if (this.tracking.getMode() === 'free') {
      this.tracking.placeAtScreenPoint(clientX, clientY);
      this.springPhysics.resetNodes();
      this.vfx.playSummon();
      this.sfx.playSummon();
      if (!this.vmdPlayer.isActive()) {
        this.animator.triggerTapReaction('poke');
      }
    } else if (this.tracking.getMode() === 'alva') {
      if (!this.tracking.alva.place(2 * clientX / window.innerWidth - 1, 1 - 2 * clientY / window.innerHeight)) {
        this.showToast('请在已扫描的桌面范围内双击');
        return;
      }
      this.springPhysics.resetNodes();
      this.vfx.playSummon();
      this.sfx.playSummon();
    }
  }

  private showReactionBubble(x: number, y: number, text: string): void {
    this.reactionBubble.textContent = text;
    this.reactionBubble.style.left = `${THREE.MathUtils.clamp(x, 60, window.innerWidth - 60)}px`;
    this.reactionBubble.style.top = `${THREE.MathUtils.clamp(y, 90, window.innerHeight - 160)}px`;
    this.reactionBubble.classList.remove('hidden');
    // Restart animation cleanly
    this.reactionBubble.style.animation = 'none';
    void this.reactionBubble.offsetHeight;
    this.reactionBubble.style.animation = '';
    window.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = window.setTimeout(() => {
      this.reactionBubble.classList.add('hidden');
    }, 1300);
  }

  private applyAccent(hex: string): void {
    document.documentElement.style.setProperty('--accent', hex);
    document.documentElement.style.setProperty('--accent-soft', `${hex}36`);
  }

  private applyLightDirection(): void {
    const rad = THREE.MathUtils.degToRad(this.lightAngleDeg);
    const r = 3.2;
    this.keyLight.position.set(Math.sin(rad) * r, 3.1, Math.cos(rad) * r);
    this.fillLight.position.set(-Math.sin(rad) * 2.2, 1.4, -Math.cos(rad) * 2.2);
  }

  private setupDragAndDrop(): void {
    const appEl = document.getElementById('app')!;
    let dragDepth = 0;

    appEl.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      this.dropOverlay.classList.remove('hidden');
    });
    appEl.addEventListener('dragover', (e) => e.preventDefault());
    appEl.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.dropOverlay.classList.add('hidden');
    });
    appEl.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dropOverlay.classList.add('hidden');
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        const dropped = Array.from(e.dataTransfer.files);
        void this.handleLocalImport(dropped);
      }
    });

    const bindInput = (input: HTMLInputElement) => {
      input.addEventListener('change', () => {
        if (input.files && input.files.length > 0) {
          // Snapshot live FileList synchronously BEFORE clearing input.value or awaiting lazy import!
          const picked = Array.from(input.files);
          input.value = '';
          void this.handleLocalImport(picked);
        }
      });
    };
    bindInput(this.localFileInput);
    bindInput(this.localFolderInput);
    bindInput(this.localMotionInput);
    bindInput(this.localAudioInput);
    this.localBgInput.addEventListener('change', () => {
      const file = this.localBgInput.files?.[0];
      this.localBgInput.value = '';
      if (file) void this.handleCustomBackdropPick(file);
    });
  }

  private async handleCustomBackdropPick(file: File): Promise<void> {
    try {
      const url = await this.cameraManager.setCustomBackdrop(file);
      if (this.cameraManager.isActive()) {
        if (this.tracking.getMode() === 'mindar' || this.tracking.getMode() === 'alva') {
          this.updateModeButtons('free');
          void this.tracking.setMode('free');
        }
        this.cameraManager.stop();
        this.syncCameraUI(false);
      }
      this.studioBackdrop.style.backgroundImage = `url("${url}")`;
      this.studioBackdrop.classList.add('has-custom-bg');
      this.cameraBanner.classList.add('hidden');
      this.btnClearBg.classList.remove('hidden');
      this.showToast('已切换自定义背景图，拍照与录屏均会完整保留背景');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '背景图加载失败');
    }
  }

  private clearCustomBackdrop(): void {
    this.cameraManager.clearCustomBackdrop();
    this.studioBackdrop.style.backgroundImage = '';
    this.studioBackdrop.classList.remove('has-custom-bg');
    this.btnClearBg.classList.add('hidden');
    this.showToast('已恢复默认背景');
  }

  private openImportModal(tab: 'model' | 'motion' | 'guide'): void {
    this.switchImportTab(tab);
    this.renderImportLists();
    this.importModal.classList.remove('hidden');
  }

  private switchImportTab(tab: 'model' | 'motion' | 'guide'): void {
    this.impTabModel.classList.toggle('active', tab === 'model');
    this.impTabMotion.classList.toggle('active', tab === 'motion');
    this.impTabGuide.classList.toggle('active', tab === 'guide');
    this.impTabModel.setAttribute('aria-selected', String(tab === 'model'));
    this.impTabMotion.setAttribute('aria-selected', String(tab === 'motion'));
    this.impTabGuide.setAttribute('aria-selected', String(tab === 'guide'));
    this.impPanelModel.classList.toggle('hidden', tab !== 'model');
    this.impPanelMotion.classList.toggle('hidden', tab !== 'motion');
    this.impPanelGuide.classList.toggle('hidden', tab !== 'guide');
  }

  private openPlazaModal(): void {
    this.renderPlaza();
    this.plazaModal.classList.remove('hidden');
  }

  private renderPlaza(): void {
    const query = this.plazaSearch.value.trim().toLowerCase();
    const cats = ['全部'];
    for (const c of this.catalog) {
      const cat = c.category || (c.isLocal ? '我的本地' : '精选角色');
      if (!cats.includes(cat)) cats.push(cat);
    }
    if (!cats.includes(this.activePlazaCategory)) {
      this.activePlazaCategory = '全部';
    }

    // Category tabs
    this.plazaCategories.innerHTML = '';
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `choice-pill${cat === this.activePlazaCategory ? ' active' : ''}`;
      btn.textContent = cat;
      btn.addEventListener('click', () => {
        this.activePlazaCategory = cat;
        this.renderPlaza();
      });
      this.plazaCategories.appendChild(btn);
    }

    const filtered = this.catalog.filter((c) => {
      const cat = c.category || (c.isLocal ? '我的本地' : '精选角色');
      if (this.activePlazaCategory !== '全部' && cat !== this.activePlazaCategory) return false;
      if (query) {
        const hay = `${c.name} ${c.subtitle} ${cat}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    this.plazaCount.textContent = `共 ${filtered.length} 位角色`;
    this.plazaGrid.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'import-empty';
      empty.style.gridColumn = '1 / -1';
      empty.textContent = '没有匹配的角色，试试去「模之屋指引」导入你喜欢的角色吧';
      this.plazaGrid.appendChild(empty);
      return;
    }

    for (const entry of filtered) {
      const card = document.createElement('div');
      card.className = `plaza-card${this.activeEntry?.id === entry.id ? ' active' : ''}`;
      const cat = entry.category || (entry.isLocal ? '我的本地' : '精选角色');
      const initial = entry.name.slice(0, 1);
      const portrait = this.portraitCache.get(entry.id);
      const avatarHtml = portrait
        ? `<div class="plaza-avatar" style="background:${entry.accent}"><img src="${portrait}" alt="${entry.name}" /></div>`
        : `<div class="plaza-avatar" style="background:${entry.accent}">${initial}</div>`;
      card.innerHTML = `
        <div class="plaza-card-top">
          ${avatarHtml}
          <div class="plaza-card-info">
            <span class="plaza-card-name">${entry.name}</span>
            <span class="plaza-card-meta">${cat} · ${entry.subtitle} · ${entry.sizeMB}MB</span>
          </div>
        </div>
        <div class="plaza-card-actions">
          <button class="row-btn primary" data-act="summon" type="button">召唤</button>
          <button class="row-btn" data-act="duo" type="button">${this.partnerEntry?.id === entry.id ? '取消同框' : '同框'}</button>
          ${!entry.isLocal ? '<button class="row-btn" data-act="share" type="button">分享</button>' : ''}
        </div>
      `;
      card.querySelector('[data-act="summon"]')?.addEventListener('click', () => {
        this.plazaModal.classList.add('hidden');
        void this.selectCharacter(entry, true);
      });
      card.querySelector('[data-act="duo"]')?.addEventListener('click', () => {
        this.plazaModal.classList.add('hidden');
        if (this.partnerEntry?.id === entry.id) {
          this.clearPartnerCharacter();
          this.showToast('已恢复单人展示');
        } else {
          void this.selectPartnerCharacter(entry);
        }
      });
      card.querySelector('[data-act="share"]')?.addEventListener('click', () => {
        void this.copyCharacterShareLink(entry);
      });
      this.plazaGrid.appendChild(card);
    }
  }

  private async copyCharacterShareLink(entry: CatalogEntry): Promise<void> {
    const shareUrl = new URL(window.location.href);
    shareUrl.search = '';
    shareUrl.searchParams.set('char', entry.id);
    const urlStr = shareUrl.toString();
    try {
      await navigator.clipboard.writeText(urlStr);
      this.showToast(`已复制「${entry.name}」专属召唤链接，发给好友点开即出！`);
    } catch {
      this.showToast(`专属链接：${urlStr}`);
    }
  }

  private renderImportLists(): void {
    // 1. Imported local characters
    this.importedModelList.innerHTML = '';
    const locals = this.catalog.filter((c) => c.isLocal);
    if (locals.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'import-empty';
      empty.textContent = '暂未导入本地角色，点上方按钮或直接把文件/压缩包拖进页面即可';
      this.importedModelList.appendChild(empty);
    } else {
      for (const entry of locals) {
        const row = document.createElement('div');
        row.className = `import-row${this.activeEntry?.id === entry.id ? ' active' : ''}`;
        const fmt = (entry.format ?? 'pmx').toUpperCase();
        row.innerHTML = `
          <div class="import-row-info">
            <span class="import-row-name">${entry.name}</span>
            <span class="import-row-meta">${fmt} · ${entry.sizeMB} MB</span>
          </div>
          <div class="import-row-actions">
            <button class="row-btn primary" data-act="use" type="button">召唤</button>
            <button class="row-btn danger" data-act="del" type="button">删除</button>
          </div>
        `;
        row.querySelector('[data-act="use"]')?.addEventListener('click', () => {
          this.importModal.classList.add('hidden');
          void this.selectCharacter(entry, true);
        });
        row.querySelector('[data-act="del"]')?.addEventListener('click', () => {
          this.removeLocalCharacter(entry.id);
        });
        this.importedModelList.appendChild(row);
      }
    }

    // 2. Motion library (built-in IRIS OUT + user imported VMD motions)
    this.motionLibraryList.innerHTML = '';
    if (this.motions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'import-empty';
      empty.textContent = '暂无动作，点击上方导入 .vmd 或动作压缩包';
      this.motionLibraryList.appendChild(empty);
    } else {
      for (const m of this.motions) {
        const isCurrent = this.activeMotion?.id === m.id;
        const row = document.createElement('div');
        row.className = `import-row${isCurrent ? ' active' : ''}`;
        const hasMusicInCredit = m.credit.includes('音乐') || m.credit.includes('配乐');
        const audioTag = m.audioUrl ? (hasMusicInCredit ? '' : ' · 含音乐') : ' · 无配乐';
        const durTag = m.duration > 0 ? ` · ${this.formatTime(m.duration)}` : '';
        const hasMultiAudio = Boolean(m.audioChoices && m.audioChoices.length > 1);
        const trackLabel = hasMultiAudio && m.audioChoices
          ? `换音轨 ${(m.activeAudioIdx ?? 0) + 1}/${m.audioChoices.length}`
          : '';
        row.innerHTML = `
          <div class="import-row-info">
            <span class="import-row-name" title="${m.name}">${m.name}</span>
            <span class="import-row-meta">${m.credit}${durTag}${audioTag}</span>
          </div>
          <div class="import-row-actions">
            ${hasMultiAudio ? `<button class="row-btn" data-act="track" type="button">${trackLabel}</button>` : ''}
            <button class="row-btn primary" data-act="play" type="button">起舞</button>
            ${m.isLocal ? '<button class="row-btn danger" data-act="del" type="button">删除</button>' : ''}
          </div>
        `;
        row.querySelector('[data-act="track"]')?.addEventListener('click', () => {
          void this.cycleMotionAudio(m, true);
        });
        row.querySelector('[data-act="play"]')?.addEventListener('click', () => {
          this.setActiveMotionMeta(m);
          this.importModal.classList.add('hidden');
          void this.startDance();
        });
        row.querySelector('[data-act="del"]')?.addEventListener('click', () => {
          this.removeLocalMotion(m.id);
        });
        this.motionLibraryList.appendChild(row);
      }
    }
  }

  private async cycleMotionAudio(m: MotionEntry, restartIfPlaying = true): Promise<void> {
    if (!m.audioChoices || m.audioChoices.length <= 1) return;
    const nextIdx = ((m.activeAudioIdx ?? 0) + 1) % m.audioChoices.length;
    const choice = m.audioChoices[nextIdx];
    m.activeAudioIdx = nextIdx;
    m.audioUrl = choice.url;
    if (/音乐：[^·]+/.test(m.credit)) {
      m.credit = m.credit.replace(/音乐：[^·]+/, `音乐：${choice.name.slice(0, 20)}`);
    } else {
      m.credit = `${m.credit} · 音乐：${choice.name.slice(0, 20)}`;
    }
    if (this.activeMotion?.id === m.id) {
      this.setActiveMotionMeta(m);
      if (restartIfPlaying && this.vmdPlayer.isActive()) {
        await this.startDance();
      }
    }
    this.renderImportLists();
    this.showToast(`已切换音轨 (${nextIdx + 1}/${m.audioChoices.length})：${choice.name}`);
  }

  private persistVaultRemoval(vaultId: string | undefined, sourceKey: string | undefined): void {
    if (!vaultId) return;
    for (const remaining of this.localVaultIdByItemId.values()) {
      if (remaining === vaultId) {
        // Other sub-items from the same ZIP still exist: record this item's sourceKey in excludedKeys!
        if (sourceKey) void excludeItemInVaultRecord(vaultId, sourceKey);
        return;
      }
    }
    void deleteImportRecord(vaultId);
  }

  private removeLocalCharacter(id: string): void {
    const entry = this.catalog.find((c) => c.id === id);
    const vaultId = this.localVaultIdByItemId.get(id);
    if (vaultId) {
      this.localVaultIdByItemId.delete(id);
      this.persistVaultRemoval(vaultId, entry?.sourceKey);
    }
    const asset = this.localCharacters.get(id);
    if (asset) {
      asset.revokeAll();
      this.localCharacters.delete(id);
    }
    if (this.partnerEntry?.id === id) {
      this.clearPartnerCharacter();
    }
    const cached = this.gpuCache.get(id);
    if (cached && cached !== this.activeCharacter && cached !== this.partnerCharacter) {
      cached.dispose();
    }
    this.gpuCache.delete(id);
    this.portraitCache.delete(id);
    this.catalog = this.catalog.filter((c) => c.id !== id);
    if (this.activeEntry?.id === id && this.catalog.length > 0) {
      void this.selectCharacter(this.catalog[0], false);
    }
    this.renderImportLists();
    this.showToast('已移除本地角色并清除缓存');
  }

  private removeLocalMotion(id: string): void {
    const entry = this.motions.find((m) => m.id === id);
    const vaultId = this.localVaultIdByItemId.get(id);
    if (vaultId) {
      this.localVaultIdByItemId.delete(id);
      this.persistVaultRemoval(vaultId, entry?.sourceKey);
    }
    if (this.activeMotion?.id === id && this.vmdPlayer.isActive()) {
      this.stopDance();
    }
    const asset = this.localMotions.get(id);
    if (asset) {
      asset.revokeAll();
      this.localMotions.delete(id);
    }
    this.motions = this.motions.filter((m) => m.id !== id);
    if (this.activeMotion?.id === id) {
      if (this.motions.length > 0) {
        this.setActiveMotionMeta(this.motions[0]);
      } else {
        this.activeMotion = null;
        this.danceBar.classList.add('hidden');
      }
    }
    this.renderImportLists();
    this.showToast('已移除本地动作');
  }

  private async handleDirectUrlImport(rawUrl: string): Promise<void> {
    this.loadingPill.classList.remove('hidden');
    this.loadingText.textContent = '正在从直链拉取模型/动作...';
    try {
      const { fetchFileFromDirectUrl } = await import('./engine/localImporter');
      const file = await fetchFileFromDirectUrl(rawUrl);
      this.directUrlInput.value = '';
      await this.handleLocalImport([file]);
    } catch (err) {
      this.loadingPill.classList.add('hidden');
      this.showToast(err instanceof Error ? err.message : '直链加载失败');
    }
  }

  private async handleLocalImport(files: File[]): Promise<void> {
    this.loadingPill.classList.remove('hidden');
    this.loadingText.textContent = '正在解析本地文件...';
    try {
      const { parseLocalSelection } = await import('./engine/localImporter');
      const parsed = await parseLocalSelection(files);
      this.loadingPill.classList.add('hidden');

      if (
        parsed.characters.length === 0 &&
        parsed.motions.length === 0 &&
        !parsed.standaloneAudio
      ) {
        if (parsed.summary.ignoredCameraVmds > 0) {
          this.showToast('该压缩包仅含镜头/灯光 VMD，未找到角色骨骼动作文件');
        } else {
          this.showToast('未识别到 .zip / .vrm / .glb / .pmx / .vmd / 音频文件');
        }
        return;
      }

      // Persist ONE IndexedDB vault record per import batch so mixed model+motion ZIPs never duplicate on reload!
      let sharedVaultId: string | null = null;
      let vaultSaved = false;
      if (parsed.characters.length > 0 || parsed.motions.length > 0) {
        const isChar = parsed.characters.length > 0;
        sharedVaultId = `vault-${isChar ? 'char' : 'motion'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const label = isChar ? parsed.characters[0].entry.name : parsed.motions[0].entry.name;
        vaultSaved = await saveImportRecord(sharedVaultId, isChar ? 'character' : 'motion', label, files);
      }

      if (parsed.characters.length > 0) {
        const first = parsed.characters[0].entry;
        for (const ch of parsed.characters) {
          this.localCharacters.set(ch.entry.id, ch);
          if (vaultSaved && sharedVaultId) this.localVaultIdByItemId.set(ch.entry.id, sharedVaultId);
          this.catalog.push(ch.entry);
        }
        this.importModal.classList.add('hidden');
        await this.selectCharacter(first, true);
        if (parsed.motions.length === 0) {
          this.showToast(
            vaultSaved
              ? `已导入「${first.name}」并永久保存在本机浏览器！`
              : `已导入本地角色：${first.name}`
          );
        }
      }

      if (parsed.motions.length > 0) {
        const firstMotion = parsed.motions[0].entry;
        for (const mo of parsed.motions) {
          this.localMotions.set(mo.entry.id, mo);
          if (vaultSaved && sharedVaultId) this.localVaultIdByItemId.set(mo.entry.id, sharedVaultId);
          this.motions.push(mo.entry);
        }
        this.setActiveMotionMeta(firstMotion);
        this.importModal.classList.add('hidden');
        await this.startDance();

        if (!this.vmdPlayer.isAutoplayBlocked()) {
          const notes: string[] = [];
          if (parsed.motions.length > 1) notes.push(`共 ${parsed.motions.length} 个动作`);
          if (parsed.summary.mergedFaceVmds > 0) notes.push(`合入 ${parsed.summary.mergedFaceVmds} 个表情`);
          if (parsed.summary.ignoredCameraVmds > 0) notes.push(`忽略 ${parsed.summary.ignoredCameraVmds} 个镜头`);
          if (firstMotion.audioUrl) notes.push('已配乐');
          const detail = notes.length > 0 ? `（${notes.join('，')}）` : '';
          this.showToast(`已导入动作「${firstMotion.name}」${detail}`);
        }
      }

      if (parsed.standaloneAudio && this.activeMotion) {
        this.activeMotion.audioUrl = parsed.standaloneAudio.url;
        this.activeMotion.credit = `自定义配乐：${parsed.standaloneAudio.name}`;
        this.setActiveMotionMeta(this.activeMotion);
        this.importModal.classList.add('hidden');
        await this.startDance();
        this.showToast(`已为「${this.activeMotion.name}」配上音乐：${parsed.standaloneAudio.name}`);
      }

      this.renderImportLists();
    } catch (err) {
      this.loadingPill.classList.add('hidden');
      this.showToast(`导入失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  }

  private setupUI(): void {
    // Keep the guide inside the WebXR overlay, including in immersive sessions.
    const help = document.getElementById('mode-help')!;
    const openHelp = document.getElementById('btn-mode-help')!;
    const closeHelp = document.getElementById('btn-close-mode-help')!;
    const guideList = help.querySelector('dl')!;
    const dismiss = () => {
      help.classList.add('hidden');
      openHelp.focus({ preventScroll: true });
    };
    openHelp.addEventListener('click', () => {
      const mode = this.nativeTable.active ? 'native' : this.tracking.getMode();
      for (const item of help.querySelectorAll<HTMLElement>('[data-guide]')) {
        item.setAttribute('aria-current', String(item.dataset.guide === mode));
      }
      help.classList.remove('hidden');
      guideList.scrollTop = 0;
      help.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
      closeHelp.focus({ preventScroll: true });
    });
    closeHelp.addEventListener('click', dismiss);
    help.addEventListener('click', (event) => {
      if (event.target === help) dismiss();
    });
    help.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') dismiss();
      if (event.key === 'Tab') {
        event.preventDefault();
        (document.activeElement === closeHelp ? guideList : closeHelp).focus({ preventScroll: true });
      }
    });

    // Top simplified 2-tab switch (摆拍 vs 实景AR) + expandable AR sub-modes (陀螺仪 / 扫图6DoF / 无纸SLAM)
    const activateMode = async (mode: TrackingMode) => {
      const request = ++this.modeRequest;
      if (mode !== 'free') this.lastArMode = mode;
      if (mode === 'mindar' || mode === 'alva') {
        if (!this.cameraManager.isActive() || this.cameraManager.getFacing() !== 'environment') {
          const ok = await this.cameraManager.start('environment');
          this.syncCameraUI(ok);
          if (request !== this.modeRequest) return;
          if (!ok) {
            this.showToast('请使用 HTTPS 并允许访问后置摄像头');
            return;
          }
        }
      }
      this.updateModeButtons(mode);
      await this.tracking.setMode(mode);
    };

    this.btnGroupFree.addEventListener('click', () => void activateMode('free'));
    this.btnGroupAr.addEventListener('click', () => {
      if (this.tracking.getMode() !== 'free') return;
      void activateMode(this.lastArMode);
    });

    const arModeBtns = document.querySelectorAll<HTMLButtonElement>('.ar-mode-btn');
    arModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as TrackingMode;
        void activateMode(mode);
      });
    });

    // Top-right gear settings popover
    const setSettingsOpen = (open: boolean) => {
      this.settingsPopover.classList.toggle('hidden', !open);
      this.btnSettings.classList.toggle('active', open);
      this.btnSettings.setAttribute('aria-expanded', String(open));
    };
    this.btnSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = !this.settingsPopover.classList.contains('hidden');
      setSettingsOpen(!isOpen);
    });
    document.addEventListener('click', (e) => {
      if (this.settingsPopover.classList.contains('hidden')) return;
      const target = e.target as Node;
      if (!this.settingsPopover.contains(target) && !this.btnSettings.contains(target)) {
        setSettingsOpen(false);
      }
    });
    this.btnSettingsImport.addEventListener('click', () => {
      setSettingsOpen(false);
      this.openImportModal('model');
    });
    this.btnSettingsGuide.addEventListener('click', () => {
      setSettingsOpen(false);
      this.openImportModal('guide');
    });

    // Bottom-left circular avatar dock button opens Character Plaza
    this.btnOpenPlaza.addEventListener('click', () => {
      setSettingsOpen(false);
      this.openPlazaModal();
    });
    this.btnPlazaImport.addEventListener('click', () => {
      this.plazaModal.classList.add('hidden');
      this.openImportModal('model');
    });

    // Mode subbar actions (drag/spin, anti-misclick lock, custom backdrop photo)
    this.btnFreeMove.addEventListener('click', () => {
      this.tracking.setFreeAction('move');
      this.btnFreeMove.classList.add('active');
      this.btnFreeRotate.classList.remove('active');
    });
    this.btnFreeRotate.addEventListener('click', () => {
      this.tracking.setFreeAction('rotate');
      this.btnFreeRotate.classList.add('active');
      this.btnFreeMove.classList.remove('active');
      this.showToast('单指左右滑动即可 360° 旋转角色看背面');
    });

    const togglePositionLock = () => {
      const next = !this.tracking.isTransformLocked();
      this.tracking.setTransformLocked(next);
      this.btnLockPos.setAttribute('aria-pressed', String(next));
      this.settingsLockState.textContent = next ? '已锁定' : '关闭';
      this.settingsLockState.classList.toggle('on', next);
      this.btnDrawerLock.classList.toggle('active', next);
      this.btnDrawerLock.setAttribute('aria-pressed', String(next));
      this.btnDrawerLock.textContent = next ? '已锁定' : '锁定位置';
      this.btnRecLock.classList.toggle('active', next);
      this.btnRecLock.setAttribute('aria-pressed', String(next));
      this.btnRecLock.textContent = next ? '已锁定' : '防误触';
      this.refreshStatusIndicator();
      this.showToast(next ? '已锁定角色位置（防误触，仍可轻点摸头互动）' : '已解锁角色拖动与缩放');
    };
    this.btnLockPos.addEventListener('click', () => {
      setSettingsOpen(false);
      togglePositionLock();
    });
    this.btnDrawerLock.addEventListener('click', togglePositionLock);
    this.btnRecLock.addEventListener('click', togglePositionLock);
    this.statusIndicator.addEventListener('click', () => {
      if (this.tracking.getMode() === 'free') {
        togglePositionLock();
      } else if (this.tracking.getMode() === 'gyro') {
        this.tracking.recenterGyro();
      }
    });

    this.btnCustomBg.addEventListener('click', () => {
      setSettingsOpen(false);
      this.localBgInput.click();
    });
    this.btnBannerBg.addEventListener('click', () => this.localBgInput.click());
    this.btnClearBg.addEventListener('click', () => {
      setSettingsOpen(false);
      this.clearCustomBackdrop();
    });

    this.btnGyroRecenter.addEventListener('click', () => this.tracking.recenterGyro());

    this.btnMindarFlat.addEventListener('click', () => {
      this.tracking.setMindArSurface('flat');
      this.btnMindarFlat.classList.add('active');
      this.btnMindarVertical.classList.remove('active');
    });
    this.btnMindarVertical.addEventListener('click', () => {
      this.tracking.setMindArSurface('vertical');
      this.btnMindarVertical.classList.add('active');
      this.btnMindarFlat.classList.remove('active');
    });
    this.btnMindarSnap.addEventListener('click', async () => {
      this.btnMindarSnap.disabled = true;
      try {
        this.scanFrameEl.classList.remove('hidden');
        await this.tracking.mindar.captureCurrentViewAsTarget(this.scanFrameEl.getBoundingClientRect());
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : '抓拍锚点失败');
      } finally {
        this.btnMindarSnap.disabled = false;
        if (this.stageAnchor.visible) this.scanFrameEl.classList.add('hidden');
      }
    });

    document.getElementById('btn-mindar-rescan')!.onclick = () => void this.tracking.setMode('mindar', true);

    // Press-and-hold summon charge helper (shared by desktop AR placement & summon ritual button)
    const bindChargeSummon = (btn: HTMLButtonElement, onTrigger: () => void) => {
      let pressStart = 0;
      const startCharge = (e: PointerEvent) => {
        if (btn.disabled) return;
        e.preventDefault();
        pressStart = performance.now();
        this.chargeActive = true;
        this.chargeProgress = 0.08;
        this.chargeTickTimer = 0;
        this.chargeOnRelease = onTrigger;
        this.sfx.playChargeTick(0.1);
      };
      const releaseCharge = () => {
        if (!this.chargeActive || !this.chargeOnRelease) return;
        const heldMs = performance.now() - pressStart;
        const cb = this.chargeOnRelease;
        this.chargeActive = false;
        this.chargeProgress = 0;
        this.chargeOnRelease = null;
        this.vfx.setChargeLevel(0);
        this.chargeFill.style.width = '0%';
        this.chargeLabel.textContent = '✦ 长按蓄力召唤（松开触发仪式）';
        if (heldMs >= 40) cb();
      };
      btn.addEventListener('pointerdown', startCharge);
      btn.addEventListener('pointerup', releaseCharge);
      btn.addEventListener('pointercancel', releaseCharge);
      btn.addEventListener('pointerleave', () => {
        if (this.chargeActive && this.chargeProgress >= 0.7) releaseCharge();
      });
    };

    bindChargeSummon(this.btnAlvaPlace, () => {
      if (this.stageAnchor.visible) {
        this.tracking.alva.reset();
      } else if (this.tracking.alva.place()) {
        this.springPhysics.resetNodes();
        this.vfx.playSummon();
        this.sfx.playSummon();
      }
    });
    bindChargeSummon(this.btnChargeSummon, () => {
      this.tuneDrawer.classList.add('hidden');
      this.btnTune.classList.remove('active');
      this.btnTune.setAttribute('aria-expanded', 'false');
      this.vfx.playSummon();
      this.sfx.playSummon();
    });
    this.btnAlvaReset.addEventListener('click', () => this.tracking.alva.reset());
    const nativeButton = document.getElementById('btn-native-ar') as HTMLButtonElement;
    void navigator.xr?.isSessionSupported('immersive-ar').then(supported => {
      nativeButton.classList.toggle('hidden', !supported);
    }).catch(() => {});
    nativeButton.onclick = async () => {
      if (this.nativeTable.active || this.recorder.isRecording()) {
        this.showToast('请先结束录制');
        return;
      }
      nativeButton.disabled = true;
      this.tracking.alva.stop();
      this.cameraManager.stop();
      this.camera.near = 0.01;
      this.camera.far = 50;
      try {
        await this.nativeTable.run(
          this.tracking.scale,
          this.tracking.yawDeg,
          this.perfMonitor.getSpec().xrScale
        );
      } catch {
        this.showToast('原生 AR 未启动，已返回摄像头模式');
      } finally {
        nativeButton.disabled = false;
        if (!help.classList.contains('hidden')) dismiss();
        this.photoQueued = false;
        if (this.recorder.isRecording() && !this.btnShutter.disabled) void this.toggleVideoRecording();
        this.onResize();
        const ok = await this.tryStartCamera(false);
        if (this.tracking.getMode() === 'alva') {
          this.updateModeButtons(ok ? 'alva' : 'free');
          await this.tracking.setMode(ok ? 'alva' : 'free', true);
        }
      }
    };

    // Camera controls
    this.btnCameraToggle.addEventListener('click', () => {
      setSettingsOpen(false);
      if (this.cameraManager.isActive()) {
        if (this.tracking.getMode() === 'mindar' || this.tracking.getMode() === 'alva') {
          this.updateModeButtons('free');
          void this.tracking.setMode('free');
        }
        this.cameraManager.stop();
        this.syncCameraUI(false);
        this.showToast('已切换为暗室预览背景');
      } else {
        void this.tryStartCamera(false);
      }
    });

    this.btnStartCamera.addEventListener('click', () => void this.tryStartCamera(false));

    this.btnFlipCamera.addEventListener('click', async () => {
      setSettingsOpen(false);
      const ok = await this.cameraManager.flip();
      this.syncCameraUI(ok);
      if (ok) {
        this.showToast(
          this.cameraManager.getFacing() === 'user' ? '已切换至前置镜头' : '已切换至后置镜头'
        );
      }
    });

    // Clean / Pure mode
    this.btnCleanMode.addEventListener('click', () => {
      setSettingsOpen(false);
      document.body.classList.add('clean-mode');
      this.btnExitClean.classList.remove('hidden');
    });
    this.btnExitClean.addEventListener('click', () => {
      document.body.classList.remove('clean-mode');
      this.btnExitClean.classList.add('hidden');
    });

    // Tune drawer & 3 tabs (姿态互动 / 真实光影 / 创作录舞)
    this.btnTune.addEventListener('click', () => {
      const isOpen = !this.tuneDrawer.classList.contains('hidden');
      this.tuneDrawer.classList.toggle('hidden', isOpen);
      this.btnTune.classList.toggle('active', !isOpen);
      this.btnTune.setAttribute('aria-expanded', String(!isOpen));
      if (!isOpen) this.gestureHint.classList.add('faded');
    });

    const switchDrawerTab = (which: 'pose' | 'visual' | 'studio') => {
      this.tabPose.classList.toggle('active', which === 'pose');
      this.tabVisual.classList.toggle('active', which === 'visual');
      this.tabStudio.classList.toggle('active', which === 'studio');
      this.tabPose.setAttribute('aria-selected', String(which === 'pose'));
      this.tabVisual.setAttribute('aria-selected', String(which === 'visual'));
      this.tabStudio.setAttribute('aria-selected', String(which === 'studio'));
      this.panelPose.classList.toggle('hidden', which !== 'pose');
      this.panelVisual.classList.toggle('hidden', which !== 'visual');
      this.panelStudio.classList.toggle('hidden', which !== 'studio');
    };
    this.tabPose.addEventListener('click', () => switchDrawerTab('pose'));
    this.tabVisual.addEventListener('click', () => switchDrawerTab('visual'));
    this.tabStudio.addEventListener('click', () => switchDrawerTab('studio'));

    // Scale presets (手办 25cm / 桌宠 50cm / 迷你 1m / 等身 1.6m)
    const scalePresetBtns = document.querySelectorAll<HTMLButtonElement>('#scale-preset-tabs [data-scale-preset]');
    scalePresetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.scalePreset as ScalePresetId;
        const preset = SCALE_PRESET_MAP[id];
        if (!preset) return;
        scalePresetBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.tracking.setScale(preset.scale);
        this.syncSlidersFromTracking();
        this.showToast(`已切换为「${preset.label}」比例`);
      });
    });

    // Living Companion Mode toggle
    this.chkCompanion.addEventListener('change', () => {
      const on = this.chkCompanion.checked;
      this.companion.setCompanionMode(on);
      this.refreshStatusIndicator();
      this.showToast(on ? '陪伴模式已开启：角色会在桌面自主漫步，轻点桌面空处她会走过去' : '已关闭陪伴模式');
    });

    // 3-Tier Clarity & Performance selector (流畅省电 / 均衡高清 / 超清原画)
    this.applyQualityTier(this.perfMonitor.getTier(), false);
    document.querySelectorAll<HTMLButtonElement>('#clarity-tabs [data-clarity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.applyQualityTier(btn.dataset.clarity as QualityTier, true);
      });
    });
    const tierCycle: QualityTier[] = ['smooth', 'balanced', 'ultra'];
    this.btnSettingsClarity.addEventListener('click', () => {
      const curIdx = tierCycle.indexOf(this.perfMonitor.getTier());
      const nextTier = tierCycle[(curIdx + 1) % tierCycle.length];
      this.applyQualityTier(nextTier, true);
    });

    // 4 Rendering Styles (原画风 / 环境融合 / 手办风 / 电影风)
    document.querySelectorAll<HTMLButtonElement>('#style-tabs [data-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const style = btn.dataset.style as RenderStyle;
        this.applyRenderStyle(style, true);
        this.showToast(`已切换渲染风格：${RENDER_STYLE_CONFIG[style].label}`);
      });
    });

    // Real-World Occlusion Mode (关闭 / 手部遮挡 / 桌面涂抹)
    const occBtns = document.querySelectorAll<HTMLButtonElement>('#occlusion-tabs [data-occ]');
    const setOcclusionMode = (mode: OcclusionMode) => {
      this.occlusion.setMode(mode);
      occBtns.forEach((b) => b.classList.toggle('active', b.dataset.occ === mode));
      this.btnReopenPaint.classList.toggle('hidden', mode !== 'desk');
      if (mode === 'hand') {
        this.occlusionBar.classList.add('hidden');
        if (!this.cameraManager.isActive()) {
          this.showToast('手部遮挡需开启实景相机，正在尝试开启...');
          void this.tryStartCamera(false);
        } else {
          this.showToast('已开启手部实时遮挡：把手伸到角色前方即可真实遮住她');
        }
      } else if (mode === 'desk') {
        this.occlusion.setPaintActive(true);
        this.occlusionBar.classList.remove('hidden');
        this.tuneDrawer.classList.add('hidden');
        this.btnTune.classList.remove('active');
        this.btnTune.setAttribute('aria-expanded', 'false');
        this.showToast('请直接涂抹键盘、杯子等前景物体，点「完成」即可让物体遮住角色');
      } else {
        this.occlusionBar.classList.add('hidden');
      }
    };
    occBtns.forEach((btn) => {
      btn.addEventListener('click', () => setOcclusionMode(btn.dataset.occ as OcclusionMode));
    });
    this.btnReopenPaint.addEventListener('click', () => setOcclusionMode('desk'));
    this.btnOccBrush.addEventListener('click', () => {
      this.occlusion.setEraser(false);
      this.btnOccBrush.classList.add('active');
      this.btnOccEraser.classList.remove('active');
    });
    this.btnOccEraser.addEventListener('click', () => {
      this.occlusion.setEraser(true);
      this.btnOccEraser.classList.add('active');
      this.btnOccBrush.classList.remove('active');
    });
    this.btnOccUndo.addEventListener('click', () => this.occlusion.undoDeskStroke());
    this.btnOccClear.addEventListener('click', () => {
      this.occlusion.clearDeskMask();
      this.showToast('已清空前景遮挡区域');
    });
    this.btnOccDone.addEventListener('click', () => {
      this.occlusion.setPaintActive(false);
      this.occlusionBar.classList.add('hidden');
      this.showToast('前景遮挡已生效！键盘/杯子等物体会保持在角色前方');
    });

    // 6 Summon Ceremony Styles (星光 / 花瓣 / 魔法阵 / 传送门 / 像素 / 无特效)
    const summonBtns = document.querySelectorAll<HTMLButtonElement>('#summon-style-tabs [data-summon]');
    summonBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const style = btn.dataset.summon as SummonStyle;
        this.vfx.setSummonStyle(style);
        summonBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.vfx.playSummon();
        if (style !== 'none') this.sfx.playSummon();
      });
    });

    // Creator Studio: Aspect Ratio, Video Quality, Virtual Camera Rig, Rule-of-Thirds Grid, Custom Watermark
    const aspectBtns = document.querySelectorAll<HTMLButtonElement>('#aspect-tabs [data-aspect]');
    aspectBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.aspectRatio = btn.dataset.aspect as AspectRatioId;
        aspectBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.updateAspectMaskUI();
      });
    });
    const qualityBtns = document.querySelectorAll<HTMLButtonElement>('#quality-tabs [data-quality]');
    const qualityLabels: Record<VideoQuality, string> = {
      '1080p60': '1080P 60帧（高码率原画）',
      '1080p': '1080P 30帧（高清省体积）',
      '720p': '720P 30帧（流畅）',
    };
    qualityBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.videoQuality = btn.dataset.quality as VideoQuality;
        qualityBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.showToast(`录屏画质已设为 ${qualityLabels[this.videoQuality]}`);
      });
    });
    const rigBtns = document.querySelectorAll<HTMLButtonElement>('#rig-tabs [data-rig]');
    rigBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.rig as CameraRigMode;
        this.cameraRigMode = mode;
        this.cameraRigTime = 0;
        this.rigBaseYaw = this.tracking.yawDeg;
        this.rigBaseScale = this.tracking.scale;
        rigBtns.forEach((b) => b.classList.toggle('active', b === btn));
        if (mode !== 'off' && this.tracking.getMode() !== 'free') {
          this.showToast('虚拟运镜适用于「摆拍」模式，切回摆拍即可生效');
        }
      });
    });
    this.chkGrid.addEventListener('change', () => this.updateAspectMaskUI());
    this.chkRecMinimal.addEventListener('change', () => {
      this.recMinimalEnabled = this.chkRecMinimal.checked;
    });
    this.chkVideoWatermark.addEventListener('change', () => {
      this.videoWatermarkEnabled = this.chkVideoWatermark.checked;
    });
    this.inputWatermark.addEventListener('input', () => {
      this.customWatermarkText = this.inputWatermark.value.trim();
    });
    this.chkPersistRing.addEventListener('change', () => {
      this.vfx.setPersistentRing(this.chkPersistRing.checked);
    });
    this.btnStudioDanceRec.addEventListener('click', () => void this.startOneTapDanceRecord());
    this.btnQuickDanceRec.addEventListener('click', () => void this.startOneTapDanceRecord());
    this.btnRecMinimalStop.addEventListener('click', () => void this.toggleVideoRecording());
    this.btnClearDuo.addEventListener('click', () => {
      this.clearPartnerCharacter();
      this.renderPlaza();
      this.showToast('已取消双人同框');
    });

    // Populate pose choices
    const poseTabs = document.getElementById('pose-tabs') as HTMLDivElement;
    for (const opt of POSE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `choice-pill${opt.id === this.animator.getPose() ? ' active' : ''}`;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.vmdPlayer.isActive()) this.stopDance();
        this.animator.setPose(opt.id);
        this.partnerAnimator.setPose(opt.id);
        for (const el of poseTabs.querySelectorAll('.choice-pill')) el.classList.remove('active');
        btn.classList.add('active');
      });
      poseTabs.appendChild(btn);
    }

    // Populate expression choices
    const exprTabs = document.getElementById('expr-tabs') as HTMLDivElement;
    for (const opt of EXPRESSION_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `choice-pill${opt.id === this.animator.getExpression() ? ' active' : ''}`;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.animator.setExpression(opt.id);
        this.partnerAnimator.setExpression(opt.id);
        for (const el of exprTabs.querySelectorAll('.choice-pill')) el.classList.remove('active');
        btn.classList.add('active');
      });
      exprTabs.appendChild(btn);
    }

    // Sliders & toggles
    this.sliderRotate.addEventListener('input', () => {
      const v = Number(this.sliderRotate.value);
      this.tracking.setYawDeg(v);
      this.valRotate.textContent = `${v}°`;
    });
    this.sliderScale.addEventListener('input', () => {
      const pct = Number(this.sliderScale.value);
      this.tracking.setScale(pct / 100);
      this.valScale.textContent = `${pct}%`;
    });
    this.sliderLight.addEventListener('input', () => {
      const pct = Number(this.sliderLight.value);
      this.userLightMultiplier = pct / 100;
      this.valLight.textContent = `${pct}%`;
    });
    this.sliderLightAngle.addEventListener('input', () => {
      this.userOverrodeLightAngle = true;
      this.lightAngleDeg = Number(this.sliderLightAngle.value);
      this.valLightAngle.textContent = `${this.lightAngleDeg}°`;
      this.applyLightDirection();
    });

    this.chkPhysics.addEventListener('change', () => {
      this.springPhysics.setEnabled(this.chkPhysics.checked);
      this.partnerPhysics.setEnabled(this.chkPhysics.checked);
    });
    this.chkOutline.addEventListener('change', () => {
      this.outlineEnabled = this.chkOutline.checked;
      this.applyRenderStyle(this.renderStyle, false);
    });
    this.chkAutoLight.addEventListener('change', () => {
      this.autoLightEnabled = this.chkAutoLight.checked;
      if (this.autoLightEnabled) this.userOverrodeLightAngle = false;
    });
    this.chkShadow.addEventListener('change', () => {
      this.vfx.setShadowVisible(this.chkShadow.checked);
    });
    this.chkLookAt.addEventListener('change', () => {
      this.animator.setLookAtEnabled(this.chkLookAt.checked);
      this.partnerAnimator.setLookAtEnabled(this.chkLookAt.checked);
    });
    this.chkSfx.addEventListener('change', () => {
      this.sfx.setEnabled(this.chkSfx.checked);
    });
    this.chkWatermark.addEventListener('change', () => {
      this.watermarkEnabled = this.chkWatermark.checked;
    });
    this.chkPerf.addEventListener('change', () => {
      this.perfPill.classList.toggle('hidden', !this.chkPerf.checked);
    });

    this.btnResetPos.addEventListener('click', () => {
      this.userOverrodeLightAngle = false;
      this.cameraRigMode = 'off';
      rigBtns.forEach((b) => b.classList.toggle('active', b.dataset.rig === 'off'));
      this.companion.resetPosition(this.partnerCharacter ? -0.42 : 0);
      this.tracking.resetPlacement();
      const mode = this.tracking.getMode();
      this.showToast(mode === 'alva' || mode === 'mindar' ? '已重置大小和朝向，保留落脚点' : '角色位置与大小已重置');
    });

    // Re-summon animation
    this.btnResummon.addEventListener('click', () => {
      setSettingsOpen(false);
      this.vfx.playSummon();
      this.sfx.playSummon();
    });

    // Capture mode switch (Photo vs HD Video)
    const setCapMode = (mode: 'photo' | 'video') => {
      if (this.recorder.isRecording()) return;
      this.captureMode = mode;
      this.btnCapPhoto.classList.toggle('active', mode === 'photo');
      this.btnCapVideo.classList.toggle('active', mode === 'video');
      this.btnShutter.classList.toggle('video-mode', mode === 'video');
      this.btnShutter.setAttribute('aria-label', mode === 'photo' ? '拍摄合影' : '录制视频');
      this.refreshQuickDanceRecVisibility();
    };
    this.btnCapPhoto.addEventListener('click', () => setCapMode('photo'));
    this.btnCapVideo.addEventListener('click', () => setCapMode('video'));
    this.btnTimerToggle.addEventListener('click', () => {
      this.timerEnabled = !this.timerEnabled;
      this.btnTimerToggle.classList.toggle('active', this.timerEnabled);
      this.btnTimerToggle.setAttribute('aria-pressed', String(this.timerEnabled));
      this.showToast(this.timerEnabled ? '已开启 3 秒倒计时，点快门开始倒数' : '已关闭定时拍照/录屏');
    });

    // Shutter button: Photo OR Start/Stop HD Video Recording (supports 3s self-timer!)
    this.recorder.onFailure = () => {
      this.exitRecordingUI();
      this.showToast('视频编码失败，请重试或使用系统录屏');
    };
    const executeShutterNow = () => {
      if (this.captureMode === 'photo') {
        if (this.nativeTable.active) this.photoQueued = true;
        else this.capturePhoto();
      } else {
        void this.toggleVideoRecording();
      }
    };
    this.btnShutter.addEventListener('click', () => {
      if (this.countdownTimerId) {
        this.cancelCountdown();
        this.showToast('已取消倒计时');
        return;
      }
      if (this.nativeTable.active && !this.nativeTable.canCapture && !this.recorder.isRecording()) {
        this.showToast('当前原生 AR 无法读取相机画面，请使用系统录屏，或退出 AR 后拍摄');
        return;
      }
      // Stopping an active recording happens immediately without countdown
      if (this.captureMode === 'video' && this.recorder.isRecording()) {
        void this.toggleVideoRecording();
        return;
      }
      if (this.timerEnabled) {
        this.startCountdown(3, executeShutterNow);
      } else {
        executeShutterNow();
      }
    });

    this.btnClosePhoto.addEventListener('click', () => {
      this.photoModal.classList.add('hidden');
      this.videoPreview.pause();
      if (this.resumeAfterPreview) {
        this.resumeAfterPreview = false;
        this.vmdPlayer.resumeFromBackground();
      }
    });

    this.btnShareMedia.addEventListener('click', () => void this.shareLastMedia());

    // Unified Slim Dance Bar & Motion Library
    this.btnMotionLib.addEventListener('click', () => this.openImportModal('motion'));
    this.btnDanceToggle.addEventListener('click', () => {
      if (!this.vmdPlayer.isActive()) {
        void this.startDance();
        return;
      }
      const playing = this.vmdPlayer.togglePlayPause();
      this.syncDanceIcons(playing);
    });
    this.btnDanceMute.addEventListener('click', () => {
      const muted = this.vmdPlayer.toggleMute();
      this.iconVolOn.classList.toggle('hidden', muted);
      this.iconVolOff.classList.toggle('hidden', !muted);
    });
    this.btnDanceStop.addEventListener('click', () => this.stopDance());
    this.danceProgressTrack.addEventListener('click', (e) => {
      if (!this.vmdPlayer.isActive()) {
        void this.startDance();
        return;
      }
      const rect = this.danceProgressTrack.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = THREE.MathUtils.clamp((e.clientX - rect.left) / rect.width, 0, 1);
      this.vmdPlayer.seekTo(ratio);
    });
    const nudgeOffset = (delta: number, reset = false) => {
      const next = reset ? 0 : this.vmdPlayer.getAudioOffset() + delta;
      this.vmdPlayer.setAudioOffset(next);
      const val = this.vmdPlayer.getAudioOffset();
      if (this.activeMotion) this.activeMotion.audioOffsetSec = val;
      this.updateSyncOffsetLabel(val);
    };
    this.btnSyncMinus.addEventListener('click', () => nudgeOffset(-0.1));
    this.btnSyncPlus.addEventListener('click', () => nudgeOffset(0.1));
    this.btnSyncReset.addEventListener('click', () => nudgeOffset(0, true));
    this.btnDanceAudioSwitch.addEventListener('click', () => {
      if (this.activeMotion) void this.cycleMotionAudio(this.activeMotion, true);
    });

    // Import Center modal events
    this.impTabModel.addEventListener('click', () => this.switchImportTab('model'));
    this.impTabMotion.addEventListener('click', () => this.switchImportTab('motion'));
    this.impTabGuide.addEventListener('click', () => this.switchImportTab('guide'));
    this.btnCloseImport.addEventListener('click', () => this.importModal.classList.add('hidden'));
    this.importModal.addEventListener('click', (e) => {
      if (e.target === this.importModal) this.importModal.classList.add('hidden');
    });
    this.btnPickModelFiles.addEventListener('click', () => this.localFileInput.click());
    this.btnPickModelFolder.addEventListener('click', () => this.localFolderInput.click());
    this.btnPickMotionFiles.addEventListener('click', () => this.localMotionInput.click());
    this.btnPickBgmFile.addEventListener('click', () => this.localAudioInput.click());
    this.btnGuideToImport.addEventListener('click', () => this.switchImportTab('model'));
    this.directUrlForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const url = this.directUrlInput.value.trim();
      if (url) void this.handleDirectUrlImport(url);
    });

    // Character Plaza modal events
    this.btnClosePlaza.addEventListener('click', () => this.plazaModal.classList.add('hidden'));
    this.plazaModal.addEventListener('click', (e) => {
      if (e.target === this.plazaModal) this.plazaModal.classList.add('hidden');
    });
    this.plazaSearch.addEventListener('input', () => this.renderPlaza());
    this.btnPlazaPlaybox.addEventListener('click', () => {
      this.plazaModal.classList.add('hidden');
      this.openImportModal('guide');
    });
  }

  private refreshQuickDanceRecVisibility(): void {
    const show =
      this.captureMode === 'video' &&
      Boolean(this.activeMotion) &&
      !this.vmdPlayer.isActive() &&
      !this.recorder.isRecording();
    this.btnQuickDanceRec.classList.toggle('hidden', !show);
  }

  private updateAspectMaskUI(): void {
    const showGrid = this.chkGrid.checked;
    const isFull = this.aspectRatio === 'full';
    this.aspectMask.classList.toggle('hidden', isFull && !showGrid);
    this.gridOverlay.classList.toggle('hidden', !showGrid);
    this.aspectFrame.classList.toggle('is-full', isFull);
    if (isFull) {
      this.aspectFrame.style.width = '100%';
      this.aspectFrame.style.height = '100%';
    } else {
      const crop = computeCropRect(window.innerWidth, window.innerHeight, this.aspectRatio);
      this.aspectFrame.style.width = `${crop.sw}px`;
      this.aspectFrame.style.height = `${crop.sh}px`;
    }
  }

  private async startOneTapDanceRecord(): Promise<void> {
    if (!this.activeMotion) {
      this.showToast('当前没有可录制的舞蹈动作，请先导入动作');
      return;
    }
    if (this.activeCharacter && this.activeCharacter.kind !== 'pmx') {
      this.showToast('一键录舞适用于 PMX 角色，请先切换为 PMX 模型');
      return;
    }
    if (this.recorder.isRecording()) {
      this.showToast('正在录制中，请先停止当前录像');
      return;
    }
    if (!this.recorder.isSupported()) {
      this.showToast('当前浏览器不支持网页录屏，可使用系统录屏+隐藏界面');
      return;
    }

    // Switch cleanly into video mode & close drawers
    this.captureMode = 'video';
    this.btnCapPhoto.classList.remove('active');
    this.btnCapVideo.classList.add('active');
    this.btnShutter.classList.add('video-mode');
    this.tuneDrawer.classList.add('hidden');
    this.btnTune.classList.remove('active');
    this.btnTune.setAttribute('aria-expanded', 'false');
    this.refreshQuickDanceRecVisibility();

    // Pre-unlock audio capture stream inside direct user tap gesture!
    const audioStream = await this.vmdPlayer.getAudioStream();
    this.showToast(`准备一键录舞《${this.activeMotion.name}》：3秒后同步开跳并自动录完`);

    this.startCountdown(3, async () => {
      this.autoStopDanceRecord = true;
      await this.startDance();
      if (!this.vmdPlayer.isActive()) {
        this.autoStopDanceRecord = false;
        return;
      }
      if (!this.vmdPlayer.isPlaying()) {
        this.vmdPlayer.togglePlayPause();
        this.syncDanceIcons(true);
      }
      await this.beginRecordingWithStream(audioStream);
    });
  }

  private updateModeButtons(activeMode: TrackingMode): void {
    const isArGroup = activeMode !== 'free';
    const ar = activeMode === 'mindar' || activeMode === 'alva';
    this.btnFlipCamera.classList.toggle('hidden', ar || !this.cameraManager.isActive());
    this.gestureHint.classList.toggle('hidden', ar || !this.cameraBanner.classList.contains('hidden'));
    this.trackingBars.classList.toggle('hidden', !isArGroup);
    if (!isArGroup) {
      this.lowLightPill.classList.add('hidden');
      this.arDiag.setActive(false);
    }

    this.btnGroupFree.classList.toggle('active', !isArGroup);
    this.btnGroupFree.setAttribute('aria-selected', String(!isArGroup));
    this.btnGroupAr.classList.toggle('active', isArGroup);
    this.btnGroupAr.setAttribute('aria-selected', String(isArGroup));
    this.modeSubbar.classList.toggle('hidden', !isArGroup);
    this.arSubmodeRow.classList.toggle('hidden', !isArGroup);

    const arBtns = document.querySelectorAll<HTMLButtonElement>('.ar-mode-btn');
    arBtns.forEach((btn) => {
      const isMatch = btn.dataset.mode === activeMode;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });

    this.subbarGyro.classList.toggle('hidden', activeMode !== 'gyro');
    this.subbarMindar.classList.toggle('hidden', activeMode !== 'mindar');
    this.subbarAlva.classList.toggle('hidden', activeMode !== 'alva');

    if (activeMode === 'mindar') this.arStatusText = '对准召唤阵或抓拍桌面物体';
    else if (activeMode === 'alva') this.arStatusText = '对准桌面缓慢平移扫描';
    else this.arStatusText = '';
    this.refreshStatusIndicator(activeMode);
  }

  private setTrackingQualityVisual(q: TrackingQuality): void {
    this.trackingBars.classList.remove('q-good', 'q-fair', 'q-poor', 'q-lost');
    this.trackingBars.classList.add(`q-${q}`);
  }

  private refreshStatusIndicator(modeOverride?: TrackingMode): void {
    const mode = modeOverride ?? this.tracking.getMode();
    const locked = this.tracking.isTransformLocked();
    this.statusDot.classList.remove('ready', 'locked', 'scanning');

    if (mode === 'free') {
      if (locked) {
        this.statusDot.classList.add('locked');
        this.statusLabel.textContent = '已锁定';
      } else {
        this.statusDot.classList.add('ready');
        this.statusLabel.textContent = this.companion.isCompanionMode() ? '陪伴中' : '摆拍中';
      }
      return;
    }

    if (mode === 'gyro') {
      this.statusDot.classList.add('locked');
      this.statusLabel.textContent = locked ? '已锁定 · 方位锁定' : '方位锁定已就绪';
      this.setTrackingQualityVisual('good');
      return;
    }

    // Desktop SLAM (alva) or Card 6DoF (mindar) live status & recovery guidance
    const txt = this.arStatusText || (mode === 'mindar' ? '扫描卡片中' : '扫描桌面中');
    const isLost = txt.includes('丢失') || txt.includes('暂停');
    const isLockedState =
      !isLost &&
      (this.stageAnchor.visible ||
        txt.includes('已锁定') ||
        txt.includes('已固定') ||
        txt.includes('已放置') ||
        txt.includes('建立 6DoF'));
    this.statusDot.classList.add(isLockedState ? 'locked' : 'scanning');
    this.statusLabel.textContent = txt;
    this.setTrackingQualityVisual(
      isLost ? 'lost' : isLockedState ? 'good' : this.arDiag.getFeatureQuality()
    );
  }

  private startCountdown(seconds: number, onComplete: () => void): void {
    this.cancelCountdown();
    // Photo-ready reaction: character looks straight at the lens and strikes a cute pose!
    if (!this.vmdPlayer.isActive()) {
      this.animator.triggerTapReaction('photo');
      this.partnerAnimator.triggerTapReaction('photo');
    }
    let remaining = seconds;
    const renderTick = () => {
      this.countdownNum.textContent = String(remaining);
      this.countdownNum.style.animation = 'none';
      void this.countdownNum.offsetHeight;
      this.countdownNum.style.animation = '';
      this.countdownOverlay.classList.remove('hidden');
      this.sfx.playCountdownTick(remaining === 1);
    };
    renderTick();
    this.countdownTimerId = window.setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        this.cancelCountdown();
        onComplete();
      } else {
        renderTick();
      }
    }, 1000);
  }

  private cancelCountdown(): void {
    if (this.countdownTimerId) {
      window.clearInterval(this.countdownTimerId);
      this.countdownTimerId = 0;
    }
    this.countdownOverlay.classList.add('hidden');
  }

  private updateModeStatusText(text: string): void {
    if (text) this.arStatusText = text;
    this.refreshStatusIndicator();
  }

  private syncSlidersFromTracking(): void {
    const yaw = Math.round(this.tracking.yawDeg);
    this.sliderRotate.value = String(yaw);
    this.valRotate.textContent = `${yaw}°`;

    const pct = Math.round(this.tracking.scale * 100);
    this.sliderScale.value = String(pct);
    this.valScale.textContent = `${pct}%`;
  }

  private getWatermarkText(forVideo = false): string {
    if (forVideo ? !this.videoWatermarkEnabled : !this.watermarkEnabled) return '';
    if (this.customWatermarkText) return this.customWatermarkText;
    const charName = this.partnerEntry
      ? `${this.activeEntry?.name ?? '角色'} & ${this.partnerEntry.name}`
      : (this.activeEntry?.name ?? '角色');
    return `现世召唤 · ${charName}`;
  }

  private capturePhoto(): void {
    this.sfx.playShutter();
    this.flashEl.classList.add('flash');
    window.setTimeout(() => this.flashEl.classList.remove('flash'), 160);

    // Temporarily boost WebGL DPR to native crispness for the captured frame so exported photos are always razor-sharp!
    const prevDpr = this.renderer.getPixelRatio();
    const photoDpr = this.perfMonitor.getPhotoCaptureDpr();
    const boosted = !this.nativeTable.active && photoDpr > prevDpr + 0.05;
    if (boosted) {
      this.renderer.setPixelRatio(photoDpr);
    }
    if (!this.nativeTable.active) this.renderer.render(this.scene, this.camera);

    const charName = this.activeEntry?.name ?? '角色';
    const maxLongSide =
      this.videoQuality === '720p'
        ? Math.min(1600, this.perfMonitor.getSpec().photoMaxSide)
        : this.perfMonitor.getSpec().photoMaxSide;
    const dataUrl = this.cameraManager.capturePhoto(this.renderer.domElement, this.getWatermarkText(false), {
      occlusionCanvas: this.occlusion.getActiveCanvas(),
      aspectRatio: this.aspectRatio,
      renderStyle: this.renderStyle,
      maxLongSide,
    });

    if (boosted) {
      this.renderer.setPixelRatio(prevDpr);
    }

    this.videoPreview.classList.add('hidden');
    this.videoPreview.pause();
    this.photoPreview.classList.remove('hidden');
    this.photoPreview.src = dataUrl;

    const fname = `现世召唤-${charName}-${Date.now()}.png`;
    this.btnSavePhoto.href = dataUrl;
    this.btnSavePhoto.download = fname;
    this.btnSavePhoto.textContent = '保存照片';
    this.lastMediaName = fname;

    void fetch(dataUrl)
      .then((r) => r.blob())
      .then((b) => {
        this.lastMediaBlob = b;
        this.updateShareButtonVisibility(b, fname);
      });

    this.photoModal.classList.remove('hidden');
  }

  private async toggleVideoRecording(): Promise<void> {
    if (this.btnShutter.disabled) return;
    this.btnShutter.disabled = true;
    try {
      await this.changeRecording();
    } catch (error) {
      console.warn('录制异常', error);
      this.showToast('录制失败，请检查浏览器的录制支持');
    } finally {
      this.btnShutter.disabled = false;
    }
  }

  private exitRecordingUI(): void {
    this.autoStopDanceRecord = false;
    this.perfMonitor.endRecording(this.renderer, this.nativeTable.active);
    this.btnShutter.classList.remove('recording');
    this.recBadge.classList.add('hidden');
    this.btnRecMinimalStop.classList.add('hidden');
    document.body.classList.remove('recording-minimal');
    this.refreshQuickDanceRecVisibility();
  }

  private async beginRecordingWithStream(audioStream: MediaStream | null): Promise<boolean> {
    // Lock & boost WebGL DPR to crisp 1080P before sizing the recording canvas so frames aren't upscaled!
    this.perfMonitor.beginRecording(this.renderer, this.videoQuality, this.nativeTable.active);
    if (!this.nativeTable.active) {
      this.renderer.render(this.scene, this.camera);
    }

    const started = this.recorder.start(
      this.renderer.domElement,
      this.getWatermarkText(true),
      audioStream,
      {
        aspectRatio: this.aspectRatio,
        quality: this.videoQuality,
        renderStyle: this.renderStyle,
      }
    );
    if (!started) {
      this.perfMonitor.endRecording(this.renderer, this.nativeTable.active);
      this.showToast('启动录制失败，请重试');
      return false;
    }

    this.sfx.playRecordTone(true);
    if (!audioStream) this.showToast('浏览器无法创建音乐音轨，本次仅录画面');
    else if (this.vmdPlayer.isMuted()) this.showToast('舞蹈已静音，取消静音后可录入音乐');
    this.btnShutter.classList.add('recording');
    this.recBadge.classList.remove('hidden');
    this.recTimerEl.textContent = '00:00';
    this.tuneDrawer.classList.add('hidden');
    this.btnTune.classList.remove('active');
    this.btnTune.setAttribute('aria-expanded', 'false');
    if (this.recMinimalEnabled) {
      document.body.classList.add('recording-minimal');
      this.btnRecMinimalStop.classList.remove('hidden');
    }
    this.refreshQuickDanceRecVisibility();
    return true;
  }

  private async changeRecording(): Promise<void> {
    if (this.recorder.isRecording()) {
      this.sfx.playRecordTone(false);
      this.exitRecordingUI();
      const clip = await this.recorder.stop();
      if (clip) this.presentRecordedClip(clip);
      return;
    }

    if (!this.recorder.isSupported()) {
      this.showToast('当前浏览器不支持网页录屏，可使用系统录屏+隐藏界面');
      return;
    }

    const wasNative = this.nativeTable.active;
    const audioStream = await this.vmdPlayer.getAudioStream();
    if (wasNative !== this.nativeTable.active) return;
    await this.beginRecordingWithStream(audioStream);
  }

  private presentRecordedClip(clip: RecordedClip): void {
    this.resumeAfterPreview = this.vmdPlayer.isPlaying();
    if (this.resumeAfterPreview) this.vmdPlayer.pauseForBackground();
    if (this.lastVideoUrl) URL.revokeObjectURL(this.lastVideoUrl);
    this.lastVideoUrl = clip.url;
    this.lastMediaBlob = clip.blob;

    const charName = this.activeEntry?.name ?? '角色';
    const fname = `现世召唤-${charName}-${Date.now()}.${clip.ext}`;
    this.lastMediaName = fname;

    this.photoPreview.classList.add('hidden');
    this.videoPreview.classList.remove('hidden');
    this.videoPreview.src = clip.url;
    void this.videoPreview.play().catch(() => {});

    this.btnSavePhoto.href = clip.url;
    this.btnSavePhoto.download = fname;
    this.btnSavePhoto.textContent = '保存视频';
    this.updateShareButtonVisibility(clip.blob, fname);
    this.photoModal.classList.remove('hidden');
    const mb = (clip.blob.size / (1024 * 1024)).toFixed(1);
    this.showToast(`录屏完成 · ${clip.width}×${clip.height} ${clip.fps}fps ${clip.ext.toUpperCase()} (${mb}MB)`);
  }

  private updateShareButtonVisibility(blob: Blob, filename: string): void {
    try {
      const file = new File([blob], filename, { type: blob.type });
      const canShare =
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] });
      this.btnShareMedia.classList.toggle('hidden', !canShare);
    } catch {
      this.btnShareMedia.classList.add('hidden');
    }
  }

  private async shareLastMedia(): Promise<void> {
    if (!this.lastMediaBlob) return;
    try {
      const file = new File([this.lastMediaBlob], this.lastMediaName, {
        type: this.lastMediaBlob.type,
      });
      await navigator.share({
        title: `现世召唤 · ${this.activeEntry?.name ?? ''}`,
        files: [file],
      });
    } catch {
      // User canceled share sheet
    }
  }

  private async startDance(): Promise<void> {
    if (!this.activeMotion) return;
    if (this.activeCharacter && this.activeCharacter.kind !== 'pmx') {
      this.showToast('VMD 舞蹈动作适用于 PMX 角色，切回任意 PMX 模型即可起舞');
      return;
    }
    this.gestureHint.classList.add('faded');
    this.btnDanceToggle.disabled = true;
    const motionName = this.activeMotion.name;
    this.danceNameEl.textContent = '加载中...';

    try {
      const initOffset = this.activeMotion.audioOffsetSec ?? 0;
      await this.vmdPlayer.start(
        this.activeMotion.vmdUrl,
        this.activeMotion.audioUrl,
        this.activeMotion.extraVmdUrls,
        initOffset
      );
      this.danceActiveTools.classList.remove('hidden');
      const isPlayingNow = this.vmdPlayer.isPlaying();
      this.syncDanceIcons(isPlayingNow);
      this.danceSyncGroup.classList.toggle('hidden', !this.vmdPlayer.hasAudio());
      this.updateSyncOffsetLabel(this.vmdPlayer.getAudioOffset());
      if (this.vmdPlayer.isAutoplayBlocked()) {
        this.showToast('动作与音乐已就绪，请点击 ▶ 按钮同步起舞');
      } else if (this.vmdPlayer.hasAudioPlaybackError()) {
        this.showToast('音乐未能播放，请暂停后再继续，或检查音乐文件');
      }
      this.vfx.setSubtleMode(true);
      this.vfx.playTapBurst(false);
      this.tuneDrawer.classList.add('hidden');
      this.btnTune.classList.remove('active');
      this.btnTune.setAttribute('aria-expanded', 'false');
      this.refreshQuickDanceRecVisibility();
    } catch (err) {
      this.showToast(`动作加载失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      this.btnDanceToggle.disabled = false;
      this.danceNameEl.textContent = this.activeMotion?.name ?? motionName;
    }
  }

  private updateSyncOffsetLabel(sec: number): void {
    const sign = sec > 0 ? '+' : '';
    this.btnSyncReset.textContent = `${sign}${sec.toFixed(1)}s`;
    this.btnSyncReset.classList.toggle('shifted', Math.abs(sec) > 1e-4);
  }

  private stopDance(): void {
    this.vmdPlayer.stop();
    this.vfx.setSubtleMode(false);
    this.animator.resetAllBones();
    this.partnerAnimator.resetAllBones();
    this.springPhysics.resetNodes();
    this.partnerPhysics.resetNodes();
    this.danceActiveTools.classList.add('hidden');
    this.danceProgressFill.style.width = '0%';
    this.syncDanceIcons(false);
    this.refreshQuickDanceRecVisibility();
  }

  private syncDanceIcons(playing: boolean): void {
    this.iconPause.classList.toggle('hidden', !playing);
    this.iconPlay.classList.toggle('hidden', playing);
    this.danceWaveform.classList.toggle('playing', playing);
  }

  private formatTime(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? '0' : ''}${rem}`;
  }

  private showToast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 2800);
  }

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.pausedInBg = true;
      this.vmdPlayer.pauseForBackground();
    } else {
      this.pausedInBg = false;
      this.clock.getDelta(); // Discard stale delta
      if (!this.resumeAfterPreview) this.vmdPlayer.resumeFromBackground();
    }
  };

  private onResize = (): void => {
    if (this.nativeTable.active) return;
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.perfMonitor.onResize(this.renderer);
    this.renderer.setSize(w, h);
    this.occlusion.resize(w, h);
    this.arDiag.resize(w, h);
    this.updateAspectMaskUI();
    this.tracking.onResize();
  };

  private tick = (): void => {
    if (this.pausedInBg) return;
    const dt = this.clock.getDelta();
    const h = Math.min(dt, 0.05);

    // Long-press summon ceremony charge progress
    if (this.chargeActive) {
      this.chargeProgress = Math.min(1, this.chargeProgress + h * 1.15);
      this.vfx.setChargeLevel(this.chargeProgress);
      this.chargeFill.style.width = `${Math.round(this.chargeProgress * 100)}%`;
      this.chargeLabel.textContent =
        this.chargeProgress >= 0.98 ? '✦ 蓄力已满！松开召唤' : `✦ 蓄力中 ${Math.round(this.chargeProgress * 100)}%`;
      this.chargeTickTimer += h;
      if (this.chargeTickTimer >= 0.16 && this.chargeProgress < 0.99) {
        this.chargeTickTimer = 0;
        this.sfx.playChargeTick(this.chargeProgress);
      }
    }

    if (this.nativeTable.active) this.nativeTable.update(this.tracking.scale, this.tracking.yawDeg);
    else this.tracking.update(dt);

    // Virtual Camera Choreography Rig in Pose mode (orbit / dolly-in / dolly-out / tilt-up)
    const mode = this.tracking.getMode();
    if (!this.nativeTable.active && mode === 'free' && this.cameraRigMode !== 'off') {
      this.cameraRigTime += h;
      const rt = this.cameraRigTime;
      if (this.cameraRigMode === 'orbit') {
        this.tracking.setYawDeg(((this.rigBaseYaw + rt * 28 + 180) % 360) - 180);
      } else if (this.cameraRigMode === 'dolly-in') {
        const s = THREE.MathUtils.clamp(this.rigBaseScale * (0.85 + Math.min(1, rt / 8) * 0.42), 0.35, 2.2);
        this.tracking.setScale(s);
      } else if (this.cameraRigMode === 'dolly-out') {
        const s = THREE.MathUtils.clamp(this.rigBaseScale * (1.28 - Math.min(1, rt / 8) * 0.42), 0.35, 2.2);
        this.tracking.setScale(s);
      } else if (this.cameraRigMode === 'tilt-up') {
        this.stageAnchor.position.y = this.tracking.posY + Math.sin(rt * 0.7) * 0.24;
        this.tracking.setYawDeg(this.rigBaseYaw + Math.sin(rt * 0.55) * 16);
      }
    }

    const isArTracking = this.nativeTable.active || mode === 'alva' || mode === 'mindar';
    const isDancing = this.vmdPlayer.isActive() && this.activeCharacter?.kind === 'pmx';

    // Autonomous Living Companion AI (3D spatial gaze, glance-back, idle stretches & desktop strolling!)
    this.companion.update(
      dt,
      this.activeCharacter,
      this.characterWrapper,
      this.stageAnchor,
      this.camera,
      this.animator,
      isDancing,
      isArTracking
    );

    if (isDancing) {
      this.vmdPlayer.update(dt, this.activeCharacter, this.partnerCharacter);
      const prog = this.vmdPlayer.getProgress();
      this.danceProgressFill.style.width = `${(prog.ratio * 100).toFixed(1)}%`;
      this.danceTimeEl.textContent = `${this.formatTime(prog.current)} / ${this.formatTime(prog.duration)}`;
    } else if (this.stageAnchor.visible) {
      this.animator.update(dt, this.springPhysics.isEnabled());
      if (this.partnerCharacter) {
        this.partnerAnimator.update(dt, this.partnerPhysics.isEnabled());
      }
    }

    // Secondary spring physics for hair, twin-tails, ribbons, wings, and skirts (primary + duo partner!)
    if (this.stageAnchor.visible) {
      this.springPhysics.update(dt, this.stageAnchor, isDancing);
      if (this.partnerCharacter) {
        this.partnerPhysics.update(dt, this.stageAnchor, isDancing);
      }
    }

    this.vfx.update(dt);

    // Directional environment light probe + low-light AR coaching + dynamic dual-foot contact shadows!
    const styleCfg = RENDER_STYLE_CONFIG[this.renderStyle];
    const amb = this.cameraManager.updateAmbientSample(dt, this.autoLightEnabled, styleCfg.tintWeight);
    const totalLum = this.userLightMultiplier * amb.luminance;
    this.hemiLight.intensity = 1.18 * totalLum;
    this.hemiLight.color.copy(amb.skyTint);
    this.hemiLight.groundColor.copy(amb.groundTint);
    this.keyLight.intensity = 1.02 * totalLum;
    this.fillLight.intensity = 0.38 * totalLum;

    if (this.autoLightEnabled && amb.hasDirection && !this.userOverrodeLightAngle) {
      const rad = THREE.MathUtils.degToRad(amb.lightAngleDeg);
      this.keyLight.position.set(Math.sin(rad) * 3.2, amb.lightElevation, Math.cos(rad) * 3.2);
      this.fillLight.position.set(-Math.sin(rad) * 2.2, 1.4, -Math.cos(rad) * 2.2);
    }

    if (this.activeCharacter) {
      this.activeCharacter.envTintUniform.value.copy(amb.tint);
    }
    if (this.partnerCharacter) {
      this.partnerCharacter.envTintUniform.value.copy(amb.tint);
    }

    // Update dynamic dual-foot contact shadows beneath primary & duo partner
    if (this.stageAnchor.visible) {
      this.vfx.updateDynamicShadow(
        this.activeCharacter,
        this.stageAnchor,
        this.keyLight.position,
        styleCfg.shadowBoost,
        this.partnerCharacter
      );
    }

    // AR Scanning Feature Points & Low-Light Diagnostics
    const isScanningAr =
      !this.nativeTable.active &&
      ((mode === 'alva' && !this.tracking.alva.isPlaced()) || (mode === 'mindar' && !this.stageAnchor.visible));
    this.arDiag.update(dt, isScanningAr, mode === 'alva' && this.tracking.alva.hasPlane());
    this.lowLightPill.classList.toggle('hidden', !(isArTracking && amb.isLowLight));

    // Real-World Foreground Occlusion pass (hands / painted desk & cup mask)
    this.occlusion.update(dt, this.cameraManager);

    this.renderer.render(this.scene, this.camera);

    const needFrame = this.photoQueued || this.recorder.needsFrame();
    const ready = needFrame && (!this.nativeTable.active || this.nativeTable.drawCapture(this.scene));
    if (this.photoQueued) {
      this.photoQueued = false;
      if (ready) this.capturePhoto();
      else this.showToast('相机画面暂不可用，请重新对准桌面再拍摄');
    }
    if (this.recorder.isRecording()) {
      if (ready) {
        this.recorder.pushFrame(
          this.cameraManager,
          this.renderer.domElement,
          this.occlusion.getActiveCanvas()
        );
      }
      const sec = Math.floor(this.recorder.getElapsedSec());
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      const label = `${mm}:${ss}`;
      if (this.recTimerEl.textContent !== label) this.recTimerEl.textContent = label;
    }

    // Adaptive DPR + optional FPS / DPR / DrawCall telemetry badge
    if (this.perfMonitor.sample(dt, this.renderer, this.nativeTable.active) && this.chkPerf.checked) {
      const trisK = this.activeEntry?.tris ? `${(this.activeEntry.tris / 1000).toFixed(0)}k` : '—';
      const quality = this.nativeTable.active ? 'XR' : `${this.perfMonitor.getDpr().toFixed(2)}x`;
      const calls = this.renderer.info.render.calls;
      this.perfPill.textContent = `${this.perfMonitor.getFps()} FPS · ${quality} · ${calls}DC · ${trisK}面`;
    }
  };
}

new XianshiApp();
