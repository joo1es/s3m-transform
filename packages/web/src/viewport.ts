import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { parseS3MB } from '../../../../s3m-maplibre/packages/s3m-three/dist/core/S3MBParser.js';
import { buildTileObjects } from '../../../../s3m-maplibre/packages/s3m-three/dist/render/GeometryBuilder.js';
import { setCompressedTexturesSupported } from '../../../../s3m-maplibre/packages/s3m-three/dist/render/TextureFactory.js';
import { computePixelDiff, type PixelDiffResult } from './diffMetrics.ts';
import type { TileSourceProvider } from './transport.ts';

export type CompareMode = 'split' | 'curtain' | 'heatmap';
export type DiagnosticShader = 'pbr' | 'wireframe' | 'obb' | 'lod' | 'uv' | 'ao' | 'normal' | 'smid';
export type CameraPresetName = 'overview' | 'plaza' | 'closeup';
export type LodViewMode = 'leaves' | 'root';

export interface ProbeHitResult {
  readonly enu: readonly [number, number, number];
  readonly wgs84: readonly [number, number, number];
  readonly deltaMm: number;
  readonly leftSmid: string;
  readonly rightSmid: string;
}

export interface ViewportLoadStats {
  readonly leftMeshes: number;
  readonly leftTris: number;
  readonly rightMeshes: number;
  readonly rightTris: number;
  readonly maxBoxDeltaMm: number;
  readonly glbCount: number;
  readonly tilesetVersion: string;
}

interface SingleViewport {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly root: THREE.Group;
  readonly overlayGroup: THREE.Group;
}

interface TilesetNodeLike {
  readonly content?: { readonly uri?: string };
  readonly boundingVolume?: { readonly box?: readonly number[] };
  readonly children?: readonly TilesetNodeLike[];
}

function createUvCheckerTexture(): THREE.CanvasTexture {
  const size = 256;
  const cells = 8;
  const step = size / cells;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const even = (x + y) % 2 === 0;
      ctx.fillStyle = even ? '#e2e8f0' : '#1e293b';
      ctx.fillRect(x * step, y * step, step, step);
    }
  }
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, size - 4, size - 4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hashColorHex(id: number): number {
  let x = (id * 2654435761) >>> 0;
  x ^= x >>> 16;
  const r = 64 + (x & 0x7f) * 1.4;
  const g = 64 + ((x >>> 8) & 0x7f) * 1.4;
  const b = 64 + ((x >>> 16) & 0x7f) * 1.4;
  return ((Math.min(255, Math.round(r)) << 16) | (Math.min(255, Math.round(g)) << 8) | Math.min(255, Math.round(b)));
}

function getFeatureIdAttribute(geom: THREE.BufferGeometry): THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null {
  return (
    geom.getAttribute('_feature_id_0') ||
    geom.getAttribute('_FEATURE_ID_0') ||
    geom.getAttribute('aBatchId') ||
    geom.getAttribute('a_batchId') ||
    null
  );
}

function createSmidFalseColorMaterial(geom: THREE.BufferGeometry): THREE.Material {
  const featAttr = getFeatureIdAttribute(geom);
  const hasNormal = !!geom.getAttribute('normal');

  if (featAttr && featAttr.count > 0) {
    const colors = new Float32Array(featAttr.count * 3);
    const col = new THREE.Color();
    for (let i = 0; i < featAttr.count; i++) {
      const smid = Math.round(featAttr.getX(i));
      col.setHex(hashColorHex(smid + 17));
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    geom.setAttribute('_qa_smid_color', new THREE.BufferAttribute(colors, 3));
    return new THREE.ShaderMaterial({
      vertexShader: `
        attribute vec3 _qa_smid_color;
        varying vec3 vColor;
        varying vec3 vNormalView;
        void main() {
          vColor = _qa_smid_color;
          vNormalView = ${hasNormal ? 'normalMatrix * normal' : 'vec3(0.0, 0.7, 0.7)'};
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying vec3 vNormalView;
        void main() {
          float len = length(vNormalView);
          float lit = len > 0.001
            ? (0.55 + 0.45 * abs(dot(vNormalView / len, normalize(vec3(0.3, 0.7, 0.6)))))
            : 0.85;
          gl_FragColor = vec4(vColor * lit, 1.0);
        }
      `,
      side: THREE.DoubleSide,
    });
  }
  return new THREE.MeshBasicMaterial({
    color: hashColorHex(geom.id + 17),
    side: THREE.DoubleSide,
  });
}

function collectLeafUris(node: TilesetNodeLike, out: string[] = []): string[] {
  if (!node.children || node.children.length === 0) {
    if (node.content?.uri) out.push(node.content.uri);
  } else {
    for (const c of node.children) collectLeafUris(c, out);
  }
  return out;
}

function countMeshTris(obj: THREE.Object3D): { meshes: number; tris: number } {
  let meshes = 0;
  let tris = 0;
  obj.traverse((n) => {
    const mesh = n as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      meshes++;
      const idx = mesh.geometry.index;
      const base = idx ? idx.count / 3 : (mesh.geometry.attributes.position?.count ?? 0) / 3;
      const mult = (mesh as THREE.InstancedMesh).isInstancedMesh ? ((mesh as THREE.InstancedMesh).count || 1) : 1;
      tris += base * mult;
    }
  });
  return { meshes, tris: Math.round(tris) };
}

function createViewportPane(container: HTMLElement): SingleViewport {
  const w = Math.max(1, container.clientWidth);
  const h = Math.max(1, container.clientHeight);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x131519);

  const hemi = new THREE.HemisphereLight(0xf5f8ff, 0x737b86, 2.2);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 0.55);
  sun.position.set(180, 320, 210);
  scene.add(sun);

  const grid = new THREE.GridHelper(600, 30, 0x2a2e38, 0x1c1e26);
  grid.position.y = -0.1;
  scene.add(grid);

  const camera = new THREE.PerspectiveCamera(45, w / h, 0.5, 6000);
  camera.position.set(220, 180, 260);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.target.set(0, 30, 0);
  controls.update();

  const root = new THREE.Group();
  const overlayGroup = new THREE.Group();
  scene.add(root);
  scene.add(overlayGroup);

  return { container, renderer, scene, camera, controls, root, overlayGroup };
}

export class DualQAViewport {
  private readonly leftVP: SingleViewport;
  private readonly rightVP: SingleViewport;
  private readonly heatmapCanvas: HTMLCanvasElement;
  private readonly curtainHandle: HTMLElement;
  private readonly stageEl: HTMLElement;
  private readonly gltfLoader = new GLTFLoader();
  private readonly uvCheckerTex: THREE.CanvasTexture;
  private readonly originalMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private readonly raycaster = new THREE.Raycaster();

  private compareMode: CompareMode = 'split';
  private shaderMode: DiagnosticShader = 'pbr';
  private lodMode: LodViewMode = 'leaves';
  private curtainRatio = 0.5;
  private syncing = false;
  private loadGen = 0;
  private rafId = 0;
  private lastCenter = new THREE.Vector3(0, 30, 0);
  private lastRadius = 160;
  private currentSource: TileSourceProvider | null = null;
  private lastDiffTime = 0;
  private diffDirty = true;

  public onDiffMetrics?: (metrics: PixelDiffResult) => void;
  public onProbeHit?: (hit: ProbeHitResult) => void;

  constructor(opts: {
    stageEl: HTMLElement;
    leftPaneEl: HTMLElement;
    rightPaneEl: HTMLElement;
    heatmapCanvas: HTMLCanvasElement;
    curtainHandle: HTMLElement;
  }) {
    this.stageEl = opts.stageEl;
    this.heatmapCanvas = opts.heatmapCanvas;
    this.curtainHandle = opts.curtainHandle;
    this.leftVP = createViewportPane(opts.leftPaneEl);
    this.rightVP = createViewportPane(opts.rightPaneEl);
    this.uvCheckerTex = createUvCheckerTexture();

    // Enable hardware S3TC DXT textures on s3m-three viewport when supported
    const gl = this.leftVP.renderer.getContext();
    const s3tcOk =
      !!gl.getExtension('WEBGL_compressed_texture_s3tc') &&
      !!gl.getExtension('WEBGL_compressed_texture_s3tc_srgb');
    setCompressedTexturesSupported(s3tcOk);

    this.leftVP.controls.addEventListener('change', () => {
      this.syncCamera(this.leftVP, this.rightVP);
      this.diffDirty = true;
    });
    this.rightVP.controls.addEventListener('change', () => {
      this.syncCamera(this.rightVP, this.leftVP);
      this.diffDirty = true;
    });

    this.bindCurtainDrag();
    this.bindProbeClick(this.leftVP);
    this.bindProbeClick(this.rightVP);

    window.addEventListener('resize', () => this.resize());
    this.applyCompareLayout();
    this.startLoop();
  }

  private syncCamera(src: SingleViewport, dst: SingleViewport): void {
    if (this.syncing) return;
    this.syncing = true;
    dst.camera.position.copy(src.camera.position);
    dst.camera.quaternion.copy(src.camera.quaternion);
    dst.controls.target.copy(src.controls.target);
    dst.controls.update();
    this.syncing = false;
  }

  private bindCurtainDrag(): void {
    let dragging = false;
    const onMove = (clientX: number) => {
      const rect = this.stageEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      this.curtainRatio = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
      this.applyCompareLayout();
    };
    this.curtainHandle.addEventListener('pointerdown', (e) => {
      dragging = true;
      this.curtainHandle.setPointerCapture(e.pointerId);
    });
    window.addEventListener('pointermove', (e) => {
      if (dragging) onMove(e.clientX);
    });
    window.addEventListener('pointerup', () => {
      dragging = false;
    });
  }

  private bindProbeClick(vp: SingleViewport): void {
    let downX = 0;
    let downY = 0;
    vp.renderer.domElement.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
    });
    vp.renderer.domElement.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return;
      if (!this.currentSource) return;
      const rect = vp.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, vp.camera);
      const leftHits = this.raycaster.intersectObject(this.leftVP.root, true);
      const rightHits = this.raycaster.intersectObject(this.rightVP.root, true);
      const hitL = leftHits[0];
      const hitR = rightHits[0];
      const primary = hitR ?? hitL;
      if (!primary) return;

      // Convert Y-up viewport coords back to ENU (E = x, N = -z, U = y)
      const p = primary.point;
      const east = p.x;
      const north = -p.z;
      const up = p.y;
      const anchor = this.currentSource.anchor;
      const latRad = (anchor.lat * Math.PI) / 180;
      const metersPerDegLat = 111320;
      const metersPerDegLon = 111320 * Math.max(0.01, Math.cos(latRad));
      const lon = anchor.lon + east / metersPerDegLon;
      const lat = anchor.lat + north / metersPerDegLat;
      const height = anchor.height + up;

      const deltaMm = hitL && hitR ? hitL.point.distanceTo(hitR.point) * 1000 : 0;
      const readSmid = (hit?: THREE.Intersection): string => {
        if (!hit) return '--';
        const mesh = hit.object as THREE.Mesh;
        const attr = mesh.geometry ? getFeatureIdAttribute(mesh.geometry) : null;
        if (attr && hit.face) {
          return String(Math.round(attr.getX(hit.face.a)));
        }
        return mesh.userData?.smid !== undefined ? String(mesh.userData.smid) : '--';
      };

      this.onProbeHit?.({
        enu: [Number(east.toFixed(2)), Number(north.toFixed(2)), Number(up.toFixed(2))],
        wgs84: [Number(lon.toFixed(6)), Number(lat.toFixed(6)), Number(height.toFixed(2))],
        deltaMm: Number(deltaMm.toFixed(2)),
        leftSmid: readSmid(hitL),
        rightSmid: readSmid(hitR),
      });
    });
  }

  public setCompareMode(mode: CompareMode): void {
    this.compareMode = mode;
    this.applyCompareLayout();
    this.resize();
    this.diffDirty = true;
  }

  public setShaderMode(mode: DiagnosticShader): void {
    this.shaderMode = mode;
    this.applyShaderToGroup(this.leftVP.root, this.leftVP.overlayGroup);
    this.applyShaderToGroup(this.rightVP.root, this.rightVP.overlayGroup);
    this.diffDirty = true;
  }

  public setLodMode(lod: LodViewMode): void {
    this.lodMode = lod;
    if (this.currentSource) {
      void this.loadSource(this.currentSource);
    }
  }

  public setCameraPreset(name: CameraPresetName): void {
    const cx = this.lastCenter.x;
    const cy = this.lastCenter.y;
    const cz = this.lastCenter.z;
    const r = Math.max(this.lastRadius, 8);
    const presets: Record<CameraPresetName, { pos: [number, number, number]; target: [number, number, number] }> = {
      overview: { pos: [cx + r * 1.35, cy + r * 1.05, cz + r * 1.5], target: [cx, cy, cz] },
      plaza: { pos: [cx - r * 0.25, cy + r * 1.0, cz + r * 0.95], target: [cx, cy - r * 0.18, cz] },
      closeup: { pos: [cx + r * 0.45, cy + r * 0.4, cz + r * 0.6], target: [cx - r * 0.06, cy + r * 0.15, cz - r * 0.09] },
    };
    const p = presets[name];
    this.leftVP.camera.position.set(...p.pos);
    this.leftVP.controls.target.set(...p.target);
    this.leftVP.controls.update();
    this.syncCamera(this.leftVP, this.rightVP);
    this.diffDirty = true;
  }

  public resize(): void {
    for (const vp of [this.leftVP, this.rightVP]) {
      const w = Math.max(1, vp.container.clientWidth);
      const h = Math.max(1, vp.container.clientHeight);
      vp.camera.aspect = w / h;
      vp.camera.updateProjectionMatrix();
      vp.renderer.setSize(w, h);
    }
    this.diffDirty = true;
  }

  private applyCompareLayout(): void {
    this.stageEl.dataset.mode = this.compareMode;
    const pct = (this.curtainRatio * 100).toFixed(2);
    if (this.compareMode === 'curtain') {
      this.rightVP.container.style.clipPath = `inset(0 0 0 ${pct}%)`;
      this.curtainHandle.style.left = `${pct}%`;
    } else {
      this.rightVP.container.style.clipPath = '';
    }
  }

  public async loadSource(source: TileSourceProvider): Promise<ViewportLoadStats> {
    const gen = ++this.loadGen;
    this.currentSource = source;
    this.clearGroup(this.leftVP.root);
    this.clearGroup(this.rightVP.root);
    this.clearGroup(this.leftVP.overlayGroup);
    this.clearGroup(this.rightVP.overlayGroup);

    const tileset = (await source.readTilesetJson()) as
      | { asset?: { version?: string }; root?: TilesetNodeLike }
      | null;
    if (gen !== this.loadGen) {
      return { leftMeshes: 0, leftTris: 0, rightMeshes: 0, rightTris: 0, maxBoxDeltaMm: 0, glbCount: 0, tilesetVersion: '1.1' };
    }

    const s3mContainer = new THREE.Group();
    s3mContainer.rotation.x = -Math.PI / 2;
    const gltfScenes: THREE.Object3D[] = [];
    let glbUris: string[] = [];

    if (source.singleGlbMode || !tileset?.root) {
      const glbAb = await source.readGlbBytes('model.glb');
      if (gen !== this.loadGen) {
        return { leftMeshes: 0, leftTris: 0, rightMeshes: 0, rightTris: 0, maxBoxDeltaMm: 0, glbCount: 0, tilesetVersion: 'glTF 2.0' };
      }
      const gltf = await this.gltfLoader.parseAsync(glbAb, '');
      gltfScenes.push(gltf.scene);
      glbUris = ['model.glb'];
    } else {
      glbUris =
        this.lodMode === 'root' && tileset.root.content?.uri
          ? [tileset.root.content.uri]
          : collectLeafUris(tileset.root);

      const s3mFiles = glbUris.map((u) => u.replace(/^tiles\//, '').replace(/\.glb$/i, '.s3mb'));

      for (const rel of s3mFiles) {
        try {
          const ab = await source.readS3mBytes(rel);
          if (gen !== this.loadGen) {
            return { leftMeshes: 0, leftTris: 0, rightMeshes: 0, rightTris: 0, maxBoxDeltaMm: 0, glbCount: 0, tilesetVersion: '1.1' };
          }
          const parsed = await parseS3MB(ab);
          const built = await buildTileObjects(parsed, { batching: false, dedupeCoincident: false });
          s3mContainer.add(built.group as unknown as THREE.Object3D);
        } catch {
          // Optional S3M sibling (e.g. .s3mblock or missing) — keep rendering right pane cleanly
        }
      }

      const maxAniso = this.rightVP.renderer.capabilities.getMaxAnisotropy();
      for (const uri of glbUris) {
        const ab = await source.readGlbBytes(uri);
        if (gen !== this.loadGen) {
          return { leftMeshes: 0, leftTris: 0, rightMeshes: 0, rightTris: 0, maxBoxDeltaMm: 0, glbCount: 0, tilesetVersion: '1.1' };
        }
        const gltf = await this.gltfLoader.parseAsync(ab, '');
        gltf.scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh && mesh.material) {
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of mats) {
              const std = m as THREE.MeshStandardMaterial;
              if (std.map) std.map.anisotropy = maxAniso;
              if (std.aoMap) std.aoMap.anisotropy = maxAniso;
            }
          }
        });
        gltfScenes.push(gltf.scene);
      }
    }

    if (gen !== this.loadGen) {
      return { leftMeshes: 0, leftTris: 0, rightMeshes: 0, rightTris: 0, maxBoxDeltaMm: 0, glbCount: 0, tilesetVersion: '1.1' };
    }

    this.leftVP.root.add(s3mContainer);
    for (const sc of gltfScenes) this.rightVP.root.add(sc);

    this.cacheOriginalMaterials(this.leftVP.root);
    this.cacheOriginalMaterials(this.rightVP.root);
    this.applyShaderToGroup(this.leftVP.root, this.leftVP.overlayGroup);
    this.applyShaderToGroup(this.rightVP.root, this.rightVP.overlayGroup);

    this.leftVP.root.updateMatrixWorld(true);
    this.rightVP.root.updateMatrixWorld(true);

    const rightBox = new THREE.Box3().setFromObject(this.rightVP.root);
    const leftBox = new THREE.Box3().setFromObject(this.leftVP.root);
    let maxMm = 0;
    if (!leftBox.isEmpty() && !rightBox.isEmpty()) {
      maxMm = Math.max(
        leftBox.min.distanceTo(rightBox.min) * 1000,
        leftBox.max.distanceTo(rightBox.max) * 1000,
      );
    }

    const ls = countMeshTris(this.leftVP.root);
    const rs = countMeshTris(this.rightVP.root);

    const activeBox = !rightBox.isEmpty() ? rightBox : leftBox;
    if (!activeBox.isEmpty()) {
      this.lastCenter = activeBox.getCenter(new THREE.Vector3());
      const sphere = activeBox.getBoundingSphere(new THREE.Sphere());
      this.lastRadius = sphere.radius || 160;
      this.setCameraPreset('overview');
    }

    this.diffDirty = true;

    return {
      leftMeshes: ls.meshes,
      leftTris: ls.tris,
      rightMeshes: rs.meshes,
      rightTris: rs.tris,
      maxBoxDeltaMm: Number(maxMm.toFixed(2)),
      glbCount: glbUris.length,
      tilesetVersion: tileset?.asset?.version ?? 'glTF 2.0',
    };
  }

  private cacheOriginalMaterials(group: THREE.Object3D): void {
    group.traverse((n) => {
      const mesh = n as THREE.Mesh;
      if (mesh.isMesh && !this.originalMaterials.has(mesh)) {
        this.originalMaterials.set(mesh, mesh.material);
      }
    });
  }

  private applyShaderToGroup(root: THREE.Group, overlay: THREE.Group): void {
    this.clearGroup(overlay);
    let tileIndex = 0;

    root.traverse((n) => {
      const mesh = n as THREE.Mesh;
      if (!mesh.isMesh) return;
      const orig = this.originalMaterials.get(mesh);
      if (!orig) return;

      if (this.shaderMode === 'pbr') {
        mesh.material = orig;
      } else if (this.shaderMode === 'wireframe') {
        mesh.material = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          wireframe: true,
        });
      } else if (this.shaderMode === 'normal') {
        mesh.material = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
      } else if (this.shaderMode === 'uv') {
        mesh.material = new THREE.MeshBasicMaterial({
          map: this.uvCheckerTex,
          side: THREE.DoubleSide,
        });
      } else if (this.shaderMode === 'lod') {
        tileIndex++;
        mesh.material = new THREE.MeshStandardMaterial({
          color: hashColorHex(tileIndex * 31),
          roughness: 0.65,
          metalness: 0.05,
          side: THREE.DoubleSide,
        });
      } else if (this.shaderMode === 'ao') {
        const firstMat = (Array.isArray(orig) ? orig[0] : orig) as THREE.MeshStandardMaterial | undefined;
        if (firstMat?.aoMap) {
          mesh.material = new THREE.MeshBasicMaterial({
            map: firstMat.aoMap,
            side: THREE.DoubleSide,
          });
        } else {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xcbd5e1,
            roughness: 1.0,
            metalness: 0.0,
            side: THREE.DoubleSide,
          });
        }
      } else if (this.shaderMode === 'smid') {
        mesh.material = createSmidFalseColorMaterial(mesh.geometry);
      } else if (this.shaderMode === 'obb') {
        mesh.material = orig;
      }
    });

    if (this.shaderMode === 'obb') {
      root.updateMatrixWorld(true);
      const overall = new THREE.Box3().setFromObject(root);
      if (!overall.isEmpty()) {
        overlay.add(new THREE.Box3Helper(overall, 0x22c55e));
      }
      for (const child of root.children) {
        const subBox = new THREE.Box3().setFromObject(child);
        if (!subBox.isEmpty()) {
          overlay.add(new THREE.Box3Helper(subBox, 0x38bdf8));
        }
      }
    }
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      group.remove(group.children[0]!);
    }
  }

  private updateHeatmapIfNeeded(): void {
    if (this.compareMode !== 'heatmap') return;
    const now = performance.now();
    if (!this.diffDirty && now - this.lastDiffTime < 350) return;
    this.lastDiffTime = now;
    this.diffDirty = false;

    const sampleW = 320;
    const sampleH = 180;
    const offL = document.createElement('canvas');
    const offR = document.createElement('canvas');
    offL.width = offR.width = sampleW;
    offL.height = offR.height = sampleH;
    const ctxL = offL.getContext('2d');
    const ctxR = offR.getContext('2d');
    if (!ctxL || !ctxR) return;

    ctxL.drawImage(this.leftVP.renderer.domElement, 0, 0, sampleW, sampleH);
    ctxR.drawImage(this.rightVP.renderer.domElement, 0, 0, sampleW, sampleH);
    const imgL = ctxL.getImageData(0, 0, sampleW, sampleH).data;
    const imgR = ctxR.getImageData(0, 0, sampleW, sampleH).data;

    const diff = computePixelDiff(imgL, imgR, sampleW, sampleH, 4.5);
    this.heatmapCanvas.width = sampleW;
    this.heatmapCanvas.height = sampleH;
    const hCtx = this.heatmapCanvas.getContext('2d');
    if (hCtx) {
      const clamped = new Uint8ClampedArray(diff.heatmap.length);
      clamped.set(diff.heatmap);
      hCtx.putImageData(new ImageData(clamped, sampleW, sampleH), 0, 0);
    }
    this.onDiffMetrics?.(diff);
  }

  private startLoop(): void {
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      this.leftVP.renderer.render(this.leftVP.scene, this.leftVP.camera);
      this.rightVP.renderer.render(this.rightVP.scene, this.rightVP.camera);
      this.updateHeatmapIfNeeded();
    };
    tick();
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.leftVP.renderer.dispose();
    this.rightVP.renderer.dispose();
  }
}
