import {
  createTranslator,
  resolveLocale,
  type DatasetInspectionReport,
  type Locale,
  type MessageKey,
  type Translator,
} from '@s3m-transform/core';
import {
  DEFAULT_PIPELINE_CONFIG,
  ENGINEERING_PROFILES,
  buildCliCommand,
  parseWorkbenchConfig,
  serializeWorkbenchConfig,
  type TargetOutputFormat,
  type WorkbenchPipelineConfig,
} from './config.ts';
import {
  DirectoryHandleTileFS,
  FileListTileFS,
  type FileBlobLike,
  type FsDirHandleLike,
} from './browserFs.ts';
import {
  probeStudioEngine,
  runConvert,
  runInspect,
  type SourceInputSpec,
  type StudioInfo,
  type WorkbenchConvertResult,
} from './transport.ts';
import {
  DualQAViewport,
  type CameraPresetName,
  type CompareMode,
  type DiagnosticShader,
  type LodViewMode,
} from './viewport.ts';

interface LogEntry {
  readonly severity: 'info' | 'warn' | 'error';
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FsDirHandleLike>;
    __WORKBENCH_STATE__?: Record<string, unknown>;
  }
}

const LANG_STORAGE_KEY = 's3m-transform.locale';

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved) return resolveLocale(saved);
  } catch {
    // ignore storage errors in restricted iframes
  }
  const nav =
    (navigator.languages && navigator.languages[0]) || navigator.language || 'en-US';
  return resolveLocale(nav, 'zh-CN');
}

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerBlobDownload(bytes: Uint8Array, filename: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

class WorkbenchApp {
  private locale: Locale = detectInitialLocale();
  private t: Translator = createTranslator(this.locale);
  private studioInfo: StudioInfo = {
    mode: 'browser',
    version: '0.1.0',
    cores: 4,
    sharpAvailable: false,
    toktxAvailable: false,
    samples: [],
  };
  private config: WorkbenchPipelineConfig = { ...DEFAULT_PIPELINE_CONFIG };
  private activeSourceTab: 'sample' | 'folder' | 'url' = 'sample';
  private browserInputSource: Extract<SourceInputSpec, { kind: 'browserFs' }> | null = null;
  private browserOutputDir: DirectoryHandleTileFS | null = null;
  private lastInspection: DatasetInspectionReport | null = null;
  private lastResult: WorkbenchConvertResult | null = null;
  private logs: LogEntry[] = [];
  private logFilter: 'all' | 'warn' | 'error' = 'all';
  private busy = false;
  private viewport: DualQAViewport;

  constructor() {
    this.viewport = new DualQAViewport({
      stageEl: el('vp-stage'),
      leftPaneEl: el('vp-left'),
      rightPaneEl: el('vp-right'),
      heatmapCanvas: el<HTMLCanvasElement>('heatmap-canvas'),
      curtainHandle: el('curtain-handle'),
    });

    this.viewport.onDiffMetrics = (diff) => {
      el('vp-diff-metrics').textContent = this.t('ui.viewport.diffMetrics', {
        psnr: diff.psnr.toFixed(1),
        ssim: diff.ssim.toFixed(4),
        meanDiff: diff.meanDeltaRgb.toFixed(2),
      });
    };

    this.viewport.onProbeHit = (hit) => {
      el('probe-readout').textContent = this.t('ui.viewport.probeResult', {
        e: hit.enu[0],
        n: hit.enu[1],
        u: hit.enu[2],
        lon: hit.wgs84[0],
        lat: hit.wgs84[1],
        h: hit.wgs84[2],
        deltaMm: hit.deltaMm,
        leftSmid: hit.leftSmid,
        rightSmid: hit.rightSmid,
      });
    };

    this.bindEvents();
    this.syncConfigToForm();
    this.applyTranslations();
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    this.studioInfo = await probeStudioEngine();
    this.updateModeBadge();
    this.populateSamples();

    if (this.studioInfo.mode === 'studio' && this.studioInfo.samples.length > 0) {
      this.setSourceTab('sample');
      this.pushLog(
        'info',
        'STUDIO',
        this.t('ui.studio.banner', {
          url: window.location.origin,
          cores: this.studioInfo.cores,
          sharp: this.studioInfo.sharpAvailable ? 'OK' : 'OFF',
          toktx: this.studioInfo.toktxAvailable ? 'OK' : 'FALLBACK',
        }),
      );
      await this.handleInspect();
    } else {
      this.setSourceTab('folder');
      el('tab-src-sample').classList.add('hidden');
      this.pushLog('info', 'OFFLINE', this.t('ui.nav.mode.browser'));
    }

    this.publishDebugState();
  }

  private bindEvents(): void {
    el('btn-lang').addEventListener('click', () => {
      this.locale = this.locale === 'zh-CN' ? 'en-US' : 'zh-CN';
      this.t = createTranslator(this.locale);
      try {
        localStorage.setItem(LANG_STORAGE_KEY, this.locale);
      } catch {
        // ignore
      }
      this.applyTranslations();
      this.renderInspector();
      this.renderTelemetry();
      this.renderReport();
      this.publishDebugState();
    });

    el<HTMLSelectElement>('profile-select').addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const found = ENGINEERING_PROFILES.find((p) => p.id === id);
      if (!found) return;
      this.config = { ...found.config };
      this.syncConfigToForm();
      this.showToast(this.t(found.nameKey));
      this.publishDebugState();
    });

    el('btn-copy-cli').addEventListener('click', async () => {
      const src = this.getActiveSourceSpec();
      const inputArg =
        src?.kind === 'sample'
          ? `./${src.sampleId}/config.scp`
          : src?.kind === 'localPath'
            ? src.scpPath
            : src?.kind === 'url'
              ? src.configUrl
              : src?.kind === 'browserFs'
                ? `./${src.label}/${src.configRel}`
                : './dataset/config.scp';
      const cmd = buildCliCommand(this.config, { input: inputArg, locale: this.locale });
      try {
        await navigator.clipboard.writeText(cmd);
      } catch {
        // fallback clipboard
      }
      this.pushLog('info', 'CLI', cmd);
      this.showToast(`${this.t('ui.nav.copiedCli')}: ${cmd}`);
    });

    el('btn-export-cfg').addEventListener('click', () => {
      const json = serializeWorkbenchConfig(this.config);
      triggerBlobDownload(new TextEncoder().encode(json), 's3m-transform.config.json', 'application/json');
    });

    el('btn-import-cfg').addEventListener('click', () => el<HTMLInputElement>('input-import-cfg').click());
    el<HTMLInputElement>('input-import-cfg').addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        this.config = parseWorkbenchConfig(await file.text());
        this.syncConfigToForm();
        this.showToast(`Loaded ${file.name}`);
      } catch (err) {
        this.pushLog('error', 'CONFIG', String(err));
      }
    });

    // Source tabs
    document.querySelectorAll<HTMLButtonElement>('[data-src-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setSourceTab(btn.dataset.srcTab as 'sample' | 'folder' | 'url');
      });
    });

    // Folder pickers (File System Access API with webkitdirectory fallback)
    el('btn-pick-folder').addEventListener('click', async () => {
      if (typeof window.showDirectoryPicker === 'function') {
        try {
          const handle = await window.showDirectoryPicker({ mode: 'read' });
          const fs = new DirectoryHandleTileFS(handle);
          const all = await fs.list();
          const scp = await fs.findEntryScp();
          if (!scp) {
            this.pushLog('error', 'E1001', this.t('err.E1001.message', { path: `${handle.name}/*.scp` }));
            return;
          }
          this.browserInputSource = {
            kind: 'browserFs',
            fs,
            configRel: scp,
            label: handle.name,
            fileCount: all.length,
          };
          el('folder-selected-meta').textContent = this.t('ui.source.selected', {
            label: `${handle.name}/${scp}`,
            files: all.length,
          });
          await this.handleInspect();
          return;
        } catch {
          // user cancelled or unavailable -> fallback below
        }
      }
      el<HTMLInputElement>('input-webkitdir').click();
    });

    el('btn-pick-out-folder').addEventListener('click', async () => {
      if (typeof window.showDirectoryPicker === 'function') {
        try {
          const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
          this.browserOutputDir = new DirectoryHandleTileFS(handle);
          this.showToast(`Output -> ${handle.name}/`);
        } catch {
          // cancelled
        }
      }
    });

    el<HTMLInputElement>('input-webkitdir').addEventListener('change', async (e) => {
      const files = Array.from((e.target as HTMLInputElement).files ?? []);
      if (files.length === 0) return;
      await this.attachFileList(files);
    });

    const dz = el('folder-dropzone');
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', async (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      const items = Array.from(e.dataTransfer?.files ?? []);
      if (items.length > 0) await this.attachFileList(items);
    });

    // Pipeline form listeners
    const readForm = () => {
      this.config.to = el<HTMLSelectElement>('cfg-to').value as TargetOutputFormat;
      this.config.textureFormat = el<HTMLSelectElement>('cfg-texture').value as WorkbenchPipelineConfig['textureFormat'];
      this.config.textureQuality = Number(el<HTMLInputElement>('cfg-quality').value);
      el('cfg-quality-val').textContent = String(this.config.textureQuality);
      this.config.meshCompression = el<HTMLSelectElement>('cfg-mesh').value as WorkbenchPipelineConfig['meshCompression'];
      this.config.bakeMode = el<HTMLSelectElement>('cfg-bake').value as WorkbenchPipelineConfig['bakeMode'];
      const rawSmid = el<HTMLInputElement>('cfg-smid').value.trim();
      this.config.smidFilter = rawSmid !== '' && Number.isFinite(Number(rawSmid)) ? Math.round(Number(rawSmid)) : undefined;
      this.config.heightOffset = Number(el<HTMLInputElement>('cfg-height').value) || 0;
      this.config.errorPolicy = el<HTMLSelectElement>('cfg-error-policy').value as WorkbenchPipelineConfig['errorPolicy'];
      this.config.concurrency = Math.max(1, Math.min(16, Number(el<HTMLInputElement>('cfg-concurrency').value) || 4));
      this.config.verify = el<HTMLInputElement>('cfg-verify').checked;
      this.config.resume = el<HTMLInputElement>('cfg-resume').checked;
      this.publishDebugState();
    };
    ['cfg-to', 'cfg-texture', 'cfg-quality', 'cfg-mesh', 'cfg-bake', 'cfg-smid', 'cfg-height', 'cfg-error-policy', 'cfg-concurrency', 'cfg-verify', 'cfg-resume'].forEach((id) => {
      el(id).addEventListener('input', readForm);
      el(id).addEventListener('change', readForm);
    });

    // Primary Actions
    el('btn-inspect').addEventListener('click', () => void this.handleInspect());
    el('btn-convert').addEventListener('click', () => void this.handleConvert());
    el('btn-download-artifact').addEventListener('click', () => {
      const dl = this.lastResult?.artifactDownload;
      if (!dl) return;
      if (dl.url) {
        const a = document.createElement('a');
        a.href = dl.url;
        a.download = dl.filename;
        a.click();
      } else if (dl.bytes) {
        triggerBlobDownload(dl.bytes, dl.filename, dl.mimeType);
      }
    });

    // Viewport controls
    document.querySelectorAll<HTMLButtonElement>('[data-compare]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-compare]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.viewport.setCompareMode(btn.dataset.compare as CompareMode);
        this.publishDebugState();
      });
    });

    el<HTMLSelectElement>('shader-select').addEventListener('change', (e) => {
      this.viewport.setShaderMode((e.target as HTMLSelectElement).value as DiagnosticShader);
      this.publishDebugState();
    });

    el<HTMLSelectElement>('lod-select').addEventListener('change', (e) => {
      this.viewport.setLodMode((e.target as HTMLSelectElement).value as LodViewMode);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-cam]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.viewport.setCameraPreset(btn.dataset.cam as CameraPresetName);
      });
    });

    // Bottom dock tabs & log filters
    document.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.bottomTab!;
        document.querySelectorAll('[data-bottom-tab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        el('pane-telemetry').classList.toggle('hidden', target !== 'telemetry');
        el('pane-report').classList.toggle('hidden', target !== 'report');
        el('telemetry-filters').classList.toggle('hidden', target !== 'telemetry');
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-log-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-log-filter]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.logFilter = btn.dataset.logFilter as 'all' | 'warn' | 'error';
        this.renderLogs();
      });
    });
  }

  private async attachFileList(files: FileBlobLike[]): Promise<void> {
    const fs = new FileListTileFS(files);
    const scp = fs.findEntryScp();
    if (!scp) {
      this.pushLog('error', 'E1001', this.t('err.E1001.message', { path: '*.scp' }));
      return;
    }
    this.browserInputSource = {
      kind: 'browserFs',
      fs,
      configRel: scp,
      label: fs.rootName,
      fileCount: fs.fileCount,
    };
    el('folder-selected-meta').textContent = this.t('ui.source.selected', {
      label: `${fs.rootName}/${scp}`,
      files: fs.fileCount,
    });
    await this.handleInspect();
  }

  private setSourceTab(tab: 'sample' | 'folder' | 'url'): void {
    this.activeSourceTab = tab;
    document.querySelectorAll<HTMLButtonElement>('[data-src-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.srcTab === tab);
    });
    el('src-pane-sample').classList.toggle('hidden', tab !== 'sample');
    el('src-pane-folder').classList.toggle('hidden', tab !== 'folder');
    el('src-pane-url').classList.toggle('hidden', tab !== 'url');
  }

  private getActiveSourceSpec(): SourceInputSpec | null {
    if (this.activeSourceTab === 'sample') {
      const sampleId = el<HTMLSelectElement>('sample-select').value;
      const sample = this.studioInfo.samples.find((s) => s.id === sampleId);
      if (!sample) return null;
      return {
        kind: 'sample',
        sampleId: sample.id,
        label: sample.id,
      };
    }
    if (this.activeSourceTab === 'folder') {
      return this.browserInputSource;
    }
    const raw = el<HTMLInputElement>('input-path-or-url').value.trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) {
      const tok = el<HTMLInputElement>('input-token').value.trim();
      return { kind: 'url', configUrl: raw, ...(tok ? { token: tok } : {}), label: 'remote-iserver' };
    }
    return { kind: 'localPath', scpPath: raw, label: raw.split(/[\\/]/).pop() || 'local' };
  }

  private populateSamples(): void {
    const sel = el<HTMLSelectElement>('sample-select');
    sel.innerHTML = '';
    for (const s of this.studioInfo.samples) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = this.locale === 'zh-CN' ? s.labelZh : s.labelEn;
      sel.appendChild(opt);
    }
  }

  private updateModeBadge(): void {
    const badge = el('mode-badge');
    const txt = badge.querySelector('.mode-badge-text');
    const label =
      this.studioInfo.mode === 'studio'
        ? `${this.t('ui.nav.mode.studio')} · ${this.studioInfo.cores}C`
        : this.t('ui.nav.mode.browser');
    if (txt) txt.textContent = label;
    else badge.textContent = label;
    badge.classList.toggle('studio', this.studioInfo.mode === 'studio');
  }

  private syncConfigToForm(): void {
    el<HTMLSelectElement>('cfg-to').value = this.config.to;
    el<HTMLSelectElement>('cfg-texture').value = this.config.textureFormat;
    el<HTMLInputElement>('cfg-quality').value = String(this.config.textureQuality);
    el('cfg-quality-val').textContent = String(this.config.textureQuality);
    el<HTMLSelectElement>('cfg-mesh').value = this.config.meshCompression;
    el<HTMLSelectElement>('cfg-bake').value = this.config.bakeMode;
    el<HTMLInputElement>('cfg-smid').value =
      this.config.smidFilter !== undefined ? String(this.config.smidFilter) : '';
    el<HTMLInputElement>('cfg-height').value = String(this.config.heightOffset);
    el<HTMLSelectElement>('cfg-error-policy').value = this.config.errorPolicy;
    el<HTMLInputElement>('cfg-concurrency').value = String(this.config.concurrency);
    el<HTMLInputElement>('cfg-verify').checked = this.config.verify;
    el<HTMLInputElement>('cfg-resume').checked = this.config.resume;
  }

  private applyTranslations(): void {
    document.documentElement.lang = this.locale;
    el('btn-lang').textContent = this.locale === 'zh-CN' ? 'EN' : '中文';

    document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((node) => {
      const key = node.dataset.i18n as MessageKey;
      node.textContent = this.t(key);
    });
    document.querySelectorAll<HTMLElement>('[data-i18n-tip]').forEach((node) => {
      const key = node.dataset.i18nTip as MessageKey;
      node.title = this.t(key);
    });

    // Engineering Profiles dropdown
    const profSel = el<HTMLSelectElement>('profile-select');
    const prevProf = profSel.value;
    profSel.innerHTML = '';
    for (const p of ENGINEERING_PROFILES) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = this.t(p.nameKey);
      opt.title = this.t(p.descKey);
      profSel.appendChild(opt);
    }
    if (prevProf) profSel.value = prevProf;

    // Diagnostic Shaders dropdown
    const shaderSel = el<HTMLSelectElement>('shader-select');
    const prevShader = shaderSel.value || 'pbr';
    const shaders: Array<[DiagnosticShader, MessageKey]> = [
      ['pbr', 'ui.viewport.shader.pbr'],
      ['wireframe', 'ui.viewport.shader.wireframe'],
      ['obb', 'ui.viewport.shader.obb'],
      ['lod', 'ui.viewport.shader.lod'],
      ['uv', 'ui.viewport.shader.uv'],
      ['ao', 'ui.viewport.shader.ao'],
      ['normal', 'ui.viewport.shader.normal'],
      ['smid', 'ui.viewport.shader.smid'],
    ];
    shaderSel.innerHTML = '';
    for (const [val, key] of shaders) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = this.t(key);
      shaderSel.appendChild(opt);
    }
    shaderSel.value = prevShader;

    // LOD dropdown
    const lodSel = el<HTMLSelectElement>('lod-select');
    const prevLod = lodSel.value || 'leaves';
    lodSel.innerHTML = '';
    const optLeaves = document.createElement('option');
    optLeaves.value = 'leaves';
    optLeaves.textContent = this.t('ui.viewport.lod.leaves');
    const optRoot = document.createElement('option');
    optRoot.value = 'root';
    optRoot.textContent = this.t('ui.viewport.lod.root');
    lodSel.append(optLeaves, optRoot);
    lodSel.value = prevLod;

    this.updateModeBadge();
    this.populateSamples();
  }

  private setBusy(flag: boolean): void {
    this.busy = flag;
    el<HTMLButtonElement>('btn-inspect').disabled = flag;
    el<HTMLButtonElement>('btn-convert').disabled = flag;
    el('btn-convert').textContent = flag ? this.t('ui.action.running') : this.t('ui.action.convert');
  }

  private async handleInspect(): Promise<void> {
    const src = this.getActiveSourceSpec();
    if (!src || this.busy) return;
    this.setBusy(true);
    try {
      this.lastInspection = await runInspect(this.studioInfo.mode, src, this.locale);
      this.renderInspector();
      this.pushLog(
        'info',
        'INSPECT',
        `${src.label} — S3M v${this.lastInspection.version ?? '?'} | ${this.lastInspection.dataType ?? 'Model'} | ${this.lastInspection.rootTiles.length} root tile(s)`,
      );
      for (const w of this.lastInspection.warnings) {
        this.pushLog(w.severity === 'error' ? 'error' : 'warn', w.code, w.message, w.hint);
      }
    } catch (err) {
      this.pushLog('error', 'E1001', String(err));
    } finally {
      this.setBusy(false);
      this.publishDebugState();
    }
  }

  private async handleConvert(): Promise<void> {
    const src = this.getActiveSourceSpec();
    if (!src || this.busy) return;
    this.setBusy(true);
    el('vp-stat-left').textContent = this.t('ui.viewport.loading');
    el('vp-stat-right').textContent = this.t('ui.viewport.loading');

    try {
      this.pushLog('info', 'PIPELINE', this.t('cli.status.starting', { direction: `S3M -> ${this.config.to}` }));
      const result = await runConvert(
        this.studioInfo.mode,
        src,
        this.config,
        this.locale,
        this.browserOutputDir,
      );
      this.lastResult = result;

      for (const w of result.warnings) {
        this.pushLog(w.severity === 'error' ? 'error' : 'warn', w.code, w.message, w.hint);
      }

      this.pushLog(
        'info',
        'DONE',
        this.t('cli.status.completed', {
          tiles: result.metrics.tilesConverted + result.metrics.tilesResumed,
          elapsedSec: (result.metrics.elapsedMs / 1000).toFixed(2),
          ratio: '1.00',
        }),
      );

      this.renderTelemetry();
      this.renderReport();

      // Artifact download button
      if (result.artifactDownload) {
        const ext = result.artifactDownload.filename.split('.').pop() || this.config.to;
        el('btn-download-artifact').textContent = this.t('ui.action.downloadArtifact', { ext: `.${ext}` });
        el('download-row').classList.remove('hidden');
      } else {
        el('download-row').classList.add('hidden');
      }

      // Load Dual QA Viewport
      const stats = await this.viewport.loadSource(result.viewportSource);
      el('vp-empty-banner').classList.add('hidden');
      el('vp-stat-left').textContent = `${stats.leftMeshes} meshes, ${stats.leftTris} tris`;
      el('vp-stat-right').textContent = `${stats.rightMeshes} meshes, ${stats.rightTris} tris (${stats.tilesetVersion})`;
      const deltaClass = stats.maxBoxDeltaMm < 10 ? 'ok-text' : 'err-text';
      el('delta-readout').innerHTML =
        `ΔBox: <span class="${deltaClass}">${stats.maxBoxDeltaMm.toFixed(2)} mm</span> | Tris: ${stats.leftTris} vs ${stats.rightTris}`;
    } catch (err) {
      this.pushLog('error', 'PIPELINE', String(err));
      el('vp-stat-right').textContent = 'ERROR';
    } finally {
      this.setBusy(false);
      this.publishDebugState();
    }
  }

  private renderInspector(): void {
    const body = el('inspector-body');
    const r = this.lastInspection;
    if (!r) {
      body.innerHTML = `<p class="muted-note">${escapeHtml(this.t('ui.inspector.empty'))}</p>`;
      el('inspector-badge').textContent = '--';
      return;
    }
    el('inspector-badge').textContent = `v${r.version ?? '?'}`;
    const warnHtml =
      r.warnings.length > 0
        ? `<div class="warn-list">${r.warnings
            .map(
              (w) =>
                `<div class="warn-item"><strong>[${escapeHtml(w.code)}]</strong> ${escapeHtml(w.message)}</div>`,
            )
            .join('')}</div>`
        : `<div class="ok-note">✓ ${escapeHtml(this.t('ui.inspector.noWarnings'))}</div>`;

    body.innerHTML = `
      <div class="kv-grid">
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.version'))}</div>
        <div class="kv-val">${escapeHtml(String(r.version ?? 'unknown'))}</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.dataType'))}</div>
        <div class="kv-val">${escapeHtml(r.dataType ?? 'Model')}</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.encoding'))}</div>
        <div class="kv-val">${escapeHtml(r.encoding)}</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.crs'))}</div>
        <div class="kv-val">${escapeHtml(r.spatialRef.crs ?? 'EPSG:4326')} (${escapeHtml(r.spatialRef.unit ?? 'Degree')})</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.anchor'))}</div>
        <div class="kv-val">${r.anchor.lon.toFixed(6)}, ${r.anchor.lat.toFixed(6)}, ${r.anchor.height.toFixed(2)}m</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.lod'))}</div>
        <div class="kv-val">${escapeHtml(r.lodType)}</div>
        <div class="kv-key">${escapeHtml(this.t('ui.inspector.roots'))}</div>
        <div class="kv-val">${r.rootTiles.length}</div>
      </div>
      ${warnHtml}
    `;
  }

  private renderTelemetry(): void {
    const strip = el('metrics-strip');
    const m = this.lastResult?.metrics;
    if (!m) {
      strip.innerHTML = '';
    } else {
      const items: Array<[MessageKey, string]> = [
        ['ui.telemetry.tiles', `${m.tilesConverted + m.tilesResumed}`],
        ['ui.telemetry.triangles', m.totalTriangles.toLocaleString()],
        ['ui.telemetry.instanced', `${m.totalInstancedMeshes} (${m.totalInstances})`],
        ['ui.telemetry.subAtlas', String(m.totalSubAtlasSplits)],
        ['ui.telemetry.textures', String(m.totalTexturesEncoded)],
        ['ui.telemetry.smids', String(m.uniqueSmIds)],
        ['ui.telemetry.elapsed', `${(m.elapsedMs / 1000).toFixed(2)}s`],
      ];
      strip.innerHTML = items
        .map(
          ([k, v]) =>
            `<div class="metric-chip"><span>${escapeHtml(this.t(k))}</span><strong>${escapeHtml(v)}</strong></div>`,
        )
        .join('');
    }
    this.renderLogs();
  }

  private renderLogs(): void {
    const list = el('log-list');
    const filtered = this.logs.filter((l) => this.logFilter === 'all' || l.severity === this.logFilter);
    if (filtered.length === 0) {
      list.innerHTML = `<p class="muted-note">${escapeHtml(this.t('ui.telemetry.empty'))}</p>`;
      return;
    }
    list.innerHTML = filtered
      .slice(-50)
      .reverse()
      .map(
        (l) =>
          `<div class="log-row ${l.severity}"><span class="log-code">[${escapeHtml(l.code)}]</span><span>${escapeHtml(l.message)}${l.hint ? ` — ${escapeHtml(l.hint)}` : ''}</span></div>`,
      )
      .join('');
  }

  private renderReport(): void {
    const body = el('report-body');
    const pill = el('report-tab-pill');
    const rep = this.lastResult?.verifyReport;
    if (!rep) {
      pill.classList.add('hidden');
      body.innerHTML = `<p class="muted-note">${escapeHtml(this.t('ui.report.empty'))}</p>`;
      return;
    }
    pill.classList.remove('hidden');
    pill.className = `report-pill ${rep.passed ? 'pass' : 'fail'}`;
    pill.textContent = rep.passed ? 'PASS' : 'FAIL';

    const statusText = rep.passed ? this.t('ui.report.pass') : this.t('ui.report.fail');
    const statusCls = rep.passed ? 'ok-text' : 'err-text';

    body.innerHTML = `
      <div class="report-summary">
        <span class="report-verdict ${statusCls}"><span class="status-dot" style="background:${rep.passed ? 'var(--ok)' : 'var(--err)'}"></span>${escapeHtml(statusText)}</span>
        <div class="action-row">
          <button type="button" class="btn-subtle" id="btn-open-html-report">${escapeHtml(this.t('ui.action.openHtmlReport'))}</button>
          <button type="button" class="btn-subtle" id="btn-dl-json-report">${escapeHtml(this.t('ui.action.downloadJsonReport'))}</button>
        </div>
      </div>
      <div class="report-cards">
        <div class="report-card">
          <div class="rk">${escapeHtml(this.t('ui.report.obbDev'))}</div>
          <div class="rv ${rep.maxObbDeviationCm <= 1 ? 'ok' : 'bad'}">${rep.maxObbDeviationCm.toFixed(2)} cm</div>
        </div>
        <div class="report-card">
          <div class="rk">${escapeHtml(this.t('ui.report.gltfErrors'))}</div>
          <div class="rv ${rep.totalGltfErrors === 0 ? 'ok' : 'bad'}">${rep.totalGltfErrors}</div>
        </div>
        <div class="report-card">
          <div class="rk">${escapeHtml(this.t('ui.report.schemaErrors'))}</div>
          <div class="rv ${rep.schemaErrors === 0 ? 'ok' : 'bad'}">${rep.schemaErrors}</div>
        </div>
        <div class="report-card">
          <div class="rk">${escapeHtml(this.t('ui.report.smidParity'))}</div>
          <div class="rv ${rep.diagnostics.every((d) => d.code !== 'E5003') ? 'ok' : 'bad'}">${rep.diagnostics.every((d) => d.code !== 'E5003') ? `100% (${rep.uniqueSmIdCount})` : 'DIFF'}</div>
        </div>
        <div class="report-card">
          <div class="rk">${escapeHtml(this.t('ui.report.tilesVerified'))}</div>
          <div class="rv ok">${rep.tilesVerified}</div>
        </div>
      </div>
    `;

    el('btn-open-html-report')?.addEventListener('click', () => {
      if (this.lastResult?.htmlReportUrl) {
        window.open(this.lastResult.htmlReportUrl, '_blank', 'noopener');
      } else if (this.lastResult?.htmlReportContent) {
        const blob = new Blob([this.lastResult.htmlReportContent], { type: 'text/html;charset=utf-8' });
        window.open(URL.createObjectURL(blob), '_blank', 'noopener');
      }
    });

    el('btn-dl-json-report')?.addEventListener('click', () => {
      if (this.lastResult?.jsonReportUrl) {
        const a = document.createElement('a');
        a.href = this.lastResult.jsonReportUrl;
        a.download = 'verify-report.json';
        a.click();
      } else if (this.lastResult?.jsonReportContent) {
        triggerBlobDownload(new TextEncoder().encode(this.lastResult.jsonReportContent), 'verify-report.json', 'application/json');
      }
    });
  }

  private pushLog(severity: 'info' | 'warn' | 'error', code: string, message: string, hint?: string): void {
    this.logs.push({ severity, code, message, ...(hint ? { hint } : {}) });
    this.renderLogs();
  }

  private showToast(msg: string): void {
    const t = el('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 2600);
  }

  private publishDebugState(): void {
    window.__WORKBENCH_STATE__ = {
      locale: this.locale,
      mode: this.studioInfo.mode,
      samples: this.studioInfo.samples.map((s) => s.id),
      config: { ...this.config },
      inspected: !!this.lastInspection,
      converted: !!this.lastResult,
      verifyPassed: this.lastResult?.verifyReport?.passed ?? null,
      gltfErrors: this.lastResult?.verifyReport?.totalGltfErrors ?? null,
      compareMode: el('vp-stage').dataset.mode,
      shaderMode: el<HTMLSelectElement>('shader-select').value,
    };
  }
}

new WorkbenchApp();
