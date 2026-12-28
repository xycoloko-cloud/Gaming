import type {
  AndroidBuildConfig,
  BuildPreset,
  BuildRun,
  ObbManifest,
  PortingProject,
  ResourceCategory,
  StudioSettings,
  ToolchainStatus,
} from '../types/studio.ts';
import { offlineEngine } from './offlineEngine.ts';
import { hasNativeArchiveBridge } from './nativeArchive.ts';
import { getAndroidDownloadsBridge, triggerLocalDownload } from './offlineStorage.ts';

let modePromise: Promise<'server' | 'offline'> | null = null;

export function isEmbeddedOfflineApk(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hostname === 'appassets.androidplatform.net' ||
    window.location.protocol === 'file:' ||
    Boolean(getAndroidDownloadsBridge())
  );
}

async function resolveMode(): Promise<'server' | 'offline'> {
  if (isEmbeddedOfflineApk()) return 'offline';
  if (!modePromise) {
    modePromise = (async () => {
      try {
        const ctrl = new AbortController();
        const timer = window.setTimeout(() => ctrl.abort(), 1200);
        const res = await fetch('/api/health', { signal: ctrl.signal });
        window.clearTimeout(timer);
        if (res.ok) return 'server';
        return 'offline';
      } catch {
        return 'offline';
      }
    })();
  }
  return modePromise;
}

async function parseResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const studioApi = {
  async isOfflineMode(): Promise<boolean> {
    return (await resolveMode()) === 'offline';
  },

  async getToolchain(): Promise<ToolchainStatus> {
    if ((await resolveMode()) === 'offline') return offlineEngine.getToolchain();
    return parseResponse(await fetch('/api/toolchain'));
  },

  async getSettings(): Promise<{ settings: StudioSettings; presets: BuildPreset[] }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.getSettings();
    return parseResponse(await fetch('/api/settings'));
  },

  async saveSettings(
    settings: Partial<StudioSettings>,
  ): Promise<{ settings: StudioSettings; toolchain: ToolchainStatus }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.saveSettings(settings);
    return parseResponse(
      await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      }),
    );
  },

  async createPreset(input: {
    name: string;
    description: string;
    config: Partial<AndroidBuildConfig>;
  }): Promise<BuildPreset> {
    if ((await resolveMode()) === 'offline') return offlineEngine.createPreset(input);
    return parseResponse(
      await fetch('/api/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },

  async deletePreset(presetId: string): Promise<void> {
    if ((await resolveMode()) === 'offline') return offlineEngine.deletePreset(presetId);
    await parseResponse(await fetch(`/api/presets/${encodeURIComponent(presetId)}`, { method: 'DELETE' }));
  },

  async listProjects(): Promise<PortingProject[]> {
    if ((await resolveMode()) === 'offline') return offlineEngine.listProjects();
    const res = await parseResponse<{ projects: PortingProject[] }>(await fetch('/api/projects'));
    return res.projects;
  },

  async getProject(id: string): Promise<{ project: PortingProject; buildRunning: boolean }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.getProject(id);
    return parseResponse(await fetch(`/api/projects/${encodeURIComponent(id)}`));
  },

  async createProject(input: {
    name: string;
    description: string;
    ownerAuthorizationConfirmed: boolean;
    presetId?: string;
  }): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.createProject(input);
    return parseResponse(
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },

  async deleteProject(id: string): Promise<void> {
    if ((await resolveMode()) === 'offline') return offlineEngine.deleteProject(id);
    await parseResponse(await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  },

  hasNativeLargePicker(): boolean {
    return hasNativeArchiveBridge();
  },

  async importNativeArchive(projectId: string): Promise<PortingProject | null> {
    return offlineEngine.importNativeArchive(projectId);
  },

  async uploadIpa(projectId: string, file: File): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.uploadIpa(projectId, file);
    const fd = new FormData();
    fd.append('file', file);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/import-ipa`, {
        method: 'POST',
        body: fd,
      }),
    );
    return res.project;
  },

  async createSampleIpa(projectId: string): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.createSampleIpa(projectId);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/create-sample-ipa`, {
        method: 'POST',
      }),
    );
    return res.project;
  },

  async uploadAssets(projectId: string, files: File[]): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.uploadAssets(projectId, files);
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/import-assets`, {
        method: 'POST',
        body: fd,
      }),
    );
    return res.project;
  },

  async uploadSourceZip(projectId: string, file: File): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.uploadSourceZip(projectId, file);
    const fd = new FormData();
    fd.append('file', file);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/import-source`, {
        method: 'POST',
        body: fd,
      }),
    );
    return res.project;
  },

  async runAnalysis(projectId: string): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.runAnalysis(projectId);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/analyze`, { method: 'POST' }),
    );
    return res.project;
  },

  async extractResources(
    projectId: string,
    categories?: ResourceCategory[],
  ): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.extractResources(projectId, categories);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categories }),
      }),
    );
    return res.project;
  },

  async saveAndroidConfig(
    projectId: string,
    config: Partial<AndroidBuildConfig>,
  ): Promise<PortingProject> {
    if ((await resolveMode()) === 'offline') return offlineEngine.saveAndroidConfig(projectId, config);
    const res = await parseResponse<{ project: PortingProject }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/android-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      }),
    );
    return res.project;
  },

  async generateAndroidProject(
    projectId: string,
  ): Promise<{ project: PortingProject; filesCreated: number }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.generateAndroidProject(projectId);
    return parseResponse(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/generate-android-project`, {
        method: 'POST',
      }),
    );
  },

  async buildObb(projectId: string): Promise<{ project: PortingProject; manifest: ObbManifest }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.buildObb(projectId);
    return parseResponse(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/build-obb`, {
        method: 'POST',
      }),
    );
  },

  async startBuild(projectId: string, forceClean = false): Promise<BuildRun> {
    if ((await resolveMode()) === 'offline') return offlineEngine.startBuild(projectId, forceClean);
    const res = await parseResponse<{ buildRun: BuildRun }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceClean }),
      }),
    );
    return res.buildRun;
  },

  async getArtifactContent(
    projectId: string,
    artifactId: string,
  ): Promise<{ fileName: string; content: string }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.getArtifactContent(projectId, artifactId);
    return parseResponse(
      await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/content`,
      ),
    );
  },

  async downloadArtifact(
    projectId: string,
    artifactId: string,
    fileNameHint?: string,
  ): Promise<void> {
    if ((await resolveMode()) === 'offline') {
      await offlineEngine.downloadArtifact(projectId, artifactId);
      return;
    }
    const url = `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/download`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const mime = res.headers.get('content-type') || 'application/octet-stream';
    triggerLocalDownload(fileNameHint || 'artifact', bytes, mime);
  },

  async listAndroidFiles(projectId: string): Promise<{ path: string; sizeBytes: number }[]> {
    if ((await resolveMode()) === 'offline') return offlineEngine.listAndroidFiles(projectId);
    const res = await parseResponse<{ files: { path: string; sizeBytes: number }[] }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/android-files`),
    );
    return res.files;
  },

  async readAndroidFile(projectId: string, filePath: string): Promise<{ path: string; content: string }> {
    if ((await resolveMode()) === 'offline') return offlineEngine.readAndroidFile(projectId, filePath);
    return parseResponse(
      await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/android-files/read?path=${encodeURIComponent(filePath)}`,
      ),
    );
  },
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[i]}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
