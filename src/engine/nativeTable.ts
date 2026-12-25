import * as THREE from 'three';
import { applyPlacement, facing, makeReticle, up, type Placement } from './arGeometry.ts';

// Native hit tests and anchors share one XR reference space for the session.
export class NativeTable {
  private renderer: THREE.WebGLRenderer;
  private stage: THREE.Group;
  private ring = makeReticle();
  private overlay = document.getElementById('app')!;
  private controls = document.getElementById('xr-controls')!;
  private label = document.getElementById('xr-status')!;
  private place = document.getElementById('xr-place') as HTMLButtonElement;
  private session: XRSession | null = null;
  private source?: XRHitTestSource;
  private anchor?: XRAnchor;
  private base?: Placement;
  private offset = new THREE.Matrix4();
  private anchorWorld = new THREE.Matrix4();
  private queued = false;
  private serial = 0;
  private scale = 1;
  private yaw = 0;
  private stable = 0;
  active = false;
  canCapture = false;
  hasDepthSensing = false;
  onPlaced?: () => void;
  private copyCamera = new THREE.PerspectiveCamera();
  private backdrop = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: { image: { value: null as THREE.Texture | null } },
      vertexShader: 'varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }',
      fragmentShader:
        'varying vec2 v; uniform sampler2D image; void main(){ gl_FragColor=vec4(texture2D(image,v).rgb,1.); }',
      depthWrite: false,
      depthTest: false,
    })
  );

  constructor(renderer: THREE.WebGLRenderer, stage: THREE.Group) {
    this.renderer = renderer;
    this.backdrop.frustumCulled = false;
    this.stage = stage;
    stage.parent!.add(this.ring);
    this.place.onclick = () => {
      if (this.base) this.reset();
      else this.queued = true;
    };
    document.getElementById('xr-end')!.onclick = () => void this.session?.end();
  }

  private reset = () => {
    this.serial++;
    this.anchor?.delete();
    this.anchor = this.base = undefined;
    this.queued = this.stage.visible = this.ring.visible = false;
    this.stable = 0;
    this.place.textContent = '放置';
    this.place.disabled = true;
    this.message('缓慢移动手机，让圆环落在桌面上');
  };

  private message(text: string) {
    if (this.label.textContent !== text) this.label.textContent = text;
  }

  async run(scale: number, yaw: number, fbScaleFactor?: number) {
    this.active = true;
    this.scale = scale;
    this.yaw = yaw;
    this.reset();
    const xr = this.renderer.xr;
    try {
      const session = (this.session = await navigator.xr!.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test', 'dom-overlay'],
        optionalFeatures: ['anchors', 'camera-access', 'depth-sensing'],
        domOverlay: { root: this.overlay },
        depthSensing: {
          usagePreference: ['cpu-optimized', 'gpu-optimized'],
          dataFormatPreference: ['luminance-alpha', 'float32'],
        },
      } as XRSessionInit));
      this.hasDepthSensing = Boolean((session as XRSession & { depthUsage?: string }).depthUsage);
      const ended = new Promise<void>((resolve) => {
        session.addEventListener('end', () => resolve(), { once: true });
      });
      this.overlay.classList.add('native-ar');
      this.controls.classList.remove('hidden');
      xr.enabled = true;
      xr.setReferenceSpaceType('local');
      // XR framebuffers cannot be resized during a session. Match user clarity tier cleanly.
      const defaultScale = (window.devicePixelRatio || 1) >= 2 ? 0.95 : 1;
      xr.setFramebufferScaleFactor(fbScaleFactor ?? defaultScale);
      await xr.setSession(session);
      const space = await session.requestReferenceSpace('viewer');
      this.source = await session.requestHitTestSource?.({ space, entityTypes: ['plane'] });
      if (!this.source) throw new Error('没有可用的平面检测');
      xr.getReferenceSpace()?.addEventListener('reset', this.reset);
      await ended;
    } catch (error) {
      await this.session?.end().catch(() => {});
      throw error;
    } finally {
      this.controls.classList.add('hidden');
      this.overlay.classList.remove('native-ar');
      this.canCapture = false;
      this.hasDepthSensing = false;
      this.session = null;
      this.source = undefined;
      this.anchor = undefined;
      this.reset();
      xr.enabled = false;
      this.active = false;
    }
  }

  private cameraTexture(view?: XRView) {
    const camera = (view as (XRView & { camera?: THREE.WebXRCamera }) | undefined)?.camera;
    if (!camera) return null;
    const texture = this.renderer.xr.getCameraTexture(camera);
    return texture?.sourceTexture ? texture : null;
  }

  // WebXR draws into its own framebuffer; the ordinary canvas has no camera
  // image. Compose a clean second view only for requested photos/video frames.
  drawCapture(scene: THREE.Scene): boolean {
    const renderer = this.renderer;
    const xr = renderer.xr;
    const ref = xr.getReferenceSpace();
    const view = ref && xr.getFrame()?.getViewerPose(ref)?.views[0];
    if (!view) return false;
    const texture = this.cameraTexture(view);
    if (!texture) return false;
    const camera = this.copyCamera;
    camera.matrix
      .fromArray(view.transform.matrix)
      .decompose(camera.position, camera.quaternion, camera.scale);
    camera.projectionMatrix.fromArray(view.projectionMatrix);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const target = renderer.getRenderTarget();
    const clear = renderer.autoClear;
    try {
      xr.enabled = false;
      renderer.setRenderTarget(null);
      this.backdrop.material.uniforms.image.value = texture;
      renderer.render(this.backdrop, camera);
      renderer.autoClear = false;
      renderer.render(scene, camera);
      return true;
    } finally {
      this.backdrop.material.uniforms.image.value = null;
      renderer.autoClear = clear;
      xr.enabled = true;
      renderer.setRenderTarget(target);
    }
  }

  update(scale = this.scale, yaw = this.yaw) {
    this.scale = scale;
    this.yaw = yaw;
    const xr = this.renderer.xr,
      frame = xr.getFrame(),
      ref = xr.getReferenceSpace();
    if (!frame || !ref || !this.source || frame.session !== this.session) return;
    const viewer = frame.getViewerPose(ref);
    this.canCapture = !!this.cameraTexture(viewer?.views?.[0]);
    if (!viewer || viewer.emulatedPosition) {
      this.stage.visible = this.ring.visible = this.queued = false;
      this.place.disabled = !this.base;
      this.stable = 0;
      this.message('定位暂停 · 请对准原来的桌面');
      return;
    }
    if (this.base) {
      if (this.anchor) {
        const pose = frame.getPose(this.anchor.anchorSpace, ref);
        if (!pose || pose.emulatedPosition) {
          this.stage.visible = false;
          this.message('正在重新定位桌面锚点');
          return;
        }
        const world = this.anchorWorld.fromArray(pose.transform.matrix).multiply(this.offset);
        this.base.position.setFromMatrixPosition(world);
        this.base.rotation.setFromRotationMatrix(world);
      }
      applyPlacement(this.stage, this.base, this.scale, this.yaw);
      const depthTag = this.hasDepthSensing ? ' · 深度遮挡已就绪' : '';
      const recTag = this.canCapture ? '' : '（原生AR录像建议用系统录屏）';
      this.message(
        `${this.anchor ? '已固定桌面锚点' : '已放置空间'} · 可走近绕看${depthTag}${recTag}`
      );
      return;
    }
    const eye = new THREE.Vector3().setFromMatrixPosition(
      new THREE.Matrix4().fromArray(viewer.transform.matrix)
    );
    for (const hit of frame.getHitTestResults(this.source)) {
      const pose = hit.getPose(ref);
      if (!pose) continue;
      const matrix = new THREE.Matrix4().fromArray(pose.transform.matrix);
      const normal = new THREE.Vector3().setFromMatrixColumn(matrix, 1);
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      if (normal.y < 0.94 || eye.y < position.y + 0.05 || eye.distanceTo(position) > 3) continue;
      this.stable = this.ring.position.distanceTo(position) < 0.05 ? this.stable + 1 : 1;
      this.ring.position.copy(position);
      this.ring.quaternion.setFromUnitVectors(up, normal);
      this.ring.scale.setScalar(0.065);
      this.ring.visible = true;
      this.place.disabled = this.stable < 4;
      this.message(this.place.disabled ? '保持手机平稳' : '确认圆环在桌面上，点击放置');
      if (this.queued && !this.place.disabled) {
        this.queued = this.ring.visible = false;
        this.place.textContent = '重新放置';
        const rotation = facing(normal, eye.sub(position));
        this.base = { position, rotation, scale: 0.12 }; // ~20 cm model at 100%
        this.onPlaced?.();
        this.offset
          .copy(matrix)
          .invert()
          .multiply(new THREE.Matrix4().makeRotationFromQuaternion(rotation).setPosition(position));
        const id = this.serial;
        // Anchors are optional. Without them keep the local-space pose fixed.
        if (hit.createAnchor) {
          try {
            void hit
              .createAnchor()
              .then((anchor) => {
                if (id === this.serial) this.anchor = anchor;
                else anchor.delete();
              })
              .catch(() => {});
          } catch {
            /* optional feature unavailable */
          }
        }
      } else this.queued = false;
      return;
    }
    this.queued = this.ring.visible = false;
    this.stable = 0;
    this.place.disabled = true;
    this.message('缓慢扫描桌面，等待出现绿色圆环');
  }
}
