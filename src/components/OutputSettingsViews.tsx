import {
  CheckCircle2,
  Download,
  FileBarChart2,
  FolderOpen,
  RefreshCw,
  Save,
  Settings as SettingsIcon,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes, formatDateTime, studioApi } from '../lib/api.ts';
import type {
  BuildPreset,
  NavSection,
  OutputArtifact,
  PortingProject,
  StudioSettings,
  ToolchainStatus,
} from '../types/studio.ts';
import { EmptyState, SectionHeader } from './StatusText.tsx';

export function ReportsView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  const [selectedArt, setSelectedArt] = useState<OutputArtifact | null>(null);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);

  const reportArtifacts = (project?.artifacts ?? []).filter(
    (a) => a.folder === 'REPORTS' || a.kind === 'obb_manifest',
  );

  const handleOpen = async (art: OutputArtifact) => {
    if (!project) return;
    setSelectedArt(art);
    setLoading(true);
    try {
      const res = await studioApi.getArtifactContent(project.id, art.id);
      setContent(res.content);
    } catch (err) {
      setContent(err instanceof Error ? err.message : 'Unable to preview file.');
    } finally {
      setLoading(false);
    }
  };

  if (!project) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Compatibility & Build Reports" />
        <EmptyState
          title="No active project"
          description="Select a project to view generated compatibility JSON reports, extraction manifests, OBB checksum manifests, and final build reports."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<FileBarChart2 className="h-10 w-10" />}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Compatibility & Build Reports"
        description="Inspect and download verified JSON and text reports written to IPA2APK_OUTPUT/REPORTS/."
      />

      {reportArtifacts.length === 0 ? (
        <EmptyState
          title="No reports generated yet"
          description="Run IPA Analysis, Resource Extraction, or the 14-stage Build Pipeline to generate downloadable reports."
          actionLabel="Open Build Manager"
          onAction={() => onNavigate('build-manager')}
          icon={<FileBarChart2 className="h-10 w-10" />}
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden divide-y divide-[#222938]">
            {reportArtifacts.map((art) => (
              <div
                key={art.id}
                className={`flex items-center justify-between px-4 py-3 transition-colors ${
                  selectedArt?.id === art.id ? 'bg-[#1D2536]' : 'hover:bg-[#161B26]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handleOpen(art)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate font-mono text-xs font-medium text-[#E6EBF5]">
                    {art.fileName}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#6E7A90] tabular-nums">
                    {formatBytes(art.sizeBytes)} · {formatDateTime(art.createdAt)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void studioApi.downloadArtifact(project.id, art.id, art.fileName)}
                  className="ml-3 rounded-md p-1.5 text-[#9AA5B8] hover:bg-[#222B3D] hover:text-white"
                  title={`Download ${art.fileName}`}
                >
                  <Download className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-lg border border-[#222938] bg-[#0B0E14] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#222938] bg-[#11151E] px-4 py-3">
              <span className="font-mono text-xs text-[#E6EBF5]">
                {selectedArt?.fileName ?? 'Select a report to preview'}
              </span>
              {selectedArt ? (
                <button
                  type="button"
                  onClick={() => void studioApi.downloadArtifact(project.id, selectedArt.id, selectedArt.fileName)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] hover:underline"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
              ) : null}
            </div>
            <pre className="max-h-[520px] overflow-auto p-4 font-mono text-xs text-[#C7D2E5] leading-relaxed whitespace-pre-wrap">
              {loading ? 'Loading report…' : content || 'Choose a report from the list on the left.'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function OutputManagerView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  if (!project) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Output Manager" />
        <EmptyState
          title="No active project"
          description="Select a project to download verified APK, OBB, Android Gradle project, migration report, and build log artifacts."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<FolderOpen className="h-10 w-10" />}
        />
      </div>
    );
  }

  const folders: { key: OutputArtifact['folder']; label: string; desc: string }[] = [
    { key: 'APK', label: 'IPA2APK_OUTPUT/APK/', desc: 'Compiled & signed Android APK binaries (only shown if actually built).' },
    { key: 'OBB', label: 'IPA2APK_OUTPUT/OBB/', desc: 'Verified expansion data files and SHA-256 APK-to-OBB manifests.' },
    { key: 'PROJECT', label: 'IPA2APK_OUTPUT/PROJECT/', desc: 'Complete Android Gradle + Kotlin/Java + NDK/CMake project archive.' },
    { key: 'REPORTS', label: 'IPA2APK_OUTPUT/REPORTS/', desc: 'Compatibility reports, extraction manifests, and final build logs.' },
  ];

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Output Manager"
        description="Only files that were actually generated and verified on server disk appear below with real SHA-256 integrity hashes."
      />

      {folders.map((folder) => {
        const items = project.artifacts.filter((a) => a.folder === folder.key);
        return (
          <section
            key={folder.key}
            className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden"
          >
            <div className="border-b border-[#222938] px-5 py-3.5">
              <h2 className="font-mono text-sm font-semibold text-[#E6EBF5]">{folder.label}</h2>
              <p className="mt-0.5 text-xs text-[#6E7A90]">{folder.desc}</p>
            </div>
            {items.length === 0 ? (
              <div className="px-5 py-5 text-xs text-[#6E7A90]">
                {folder.key === 'APK'
                  ? 'No compiled APK generated here because JDK/Gradle/Android SDK are not installed on this server. Download the Gradle project ZIP under PROJECT/ — it includes a ready-to-run .github/workflows/build-apk.yml workflow to compile a real APK in GitHub Actions or locally with Android Studio.'
                  : 'No verified files in this output folder yet.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                    <tr>
                      <th className="px-5 py-2">File Name</th>
                      <th className="px-4 py-2">Integrity</th>
                      <th className="px-4 py-2 text-right">Size</th>
                      <th className="px-4 py-2">SHA-256</th>
                      <th className="px-5 py-2 text-right">Download</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222938]">
                    {items.map((art) => (
                      <tr key={art.id} className="hover:bg-[#161B26]">
                        <td className="px-5 py-3 font-mono text-[#E6EBF5] break-all">
                          {art.fileName}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {art.verified ? (
                            <span className="inline-flex items-center gap-1 text-[#22C55E]">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Verified
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#F59E0B]">
                              <XCircle className="h-3.5 w-3.5" />
                              Unverified
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                          {formatBytes(art.sizeBytes)}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#6E7A90] whitespace-nowrap" title={art.sha256}>
                          {art.sha256.slice(0, 18)}…
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void studioApi.downloadArtifact(project.id, art.id, art.fileName)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function SettingsView({
  settings,
  presets,
  toolchain,
  onSaveSettings,
  onDeletePreset,
  onRefreshToolchain,
}: {
  settings: StudioSettings;
  presets: BuildPreset[];
  toolchain: ToolchainStatus | null;
  onSaveSettings: (s: Partial<StudioSettings>) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onRefreshToolchain: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<StudioSettings>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings(draft);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Settings & Toolchain Diagnostics"
        description="Configure custom host SDK/JDK/NDK paths, default Android API levels, upload limits, build cache behavior, and inspect detected host binaries."
        actions={
          <button
            type="button"
            onClick={() => void onRefreshToolchain()}
            className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] hover:bg-[#1C2332] whitespace-nowrap"
          >
            <RefreshCw className="h-4 w-4" />
            Re-probe Toolchain
          </button>
        }
      />

      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-lg border border-[#222938] bg-[#11151E] p-6 space-y-5"
      >
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#E6EBF5]">
          <SettingsIcon className="h-4 w-4 text-[#60A5FA]" />
          Platform Configuration
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="block text-xs text-[#9AA5B8]">Custom ANDROID_HOME Path</label>
            <input
              type="text"
              value={draft.customAndroidSdkPath}
              onChange={(e) => setDraft({ ...draft, customAndroidSdkPath: e.target.value })}
              placeholder="/opt/android-sdk"
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5]"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Custom JAVA_HOME Path</label>
            <input
              type="text"
              value={draft.customJavaHomePath}
              onChange={(e) => setDraft({ ...draft, customJavaHomePath: e.target.value })}
              placeholder="/usr/lib/jvm/java-17"
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5]"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Custom NDK Path</label>
            <input
              type="text"
              value={draft.customNdkPath}
              onChange={(e) => setDraft({ ...draft, customNdkPath: e.target.value })}
              placeholder="/opt/android-sdk/ndk/27.0"
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5]"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Default Min SDK</label>
            <input
              type="number"
              min={21}
              max={35}
              value={draft.defaultMinSdk}
              onChange={(e) => setDraft({ ...draft, defaultMinSdk: Number(e.target.value) || 24 })}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5] tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Default Target SDK</label>
            <input
              type="number"
              min={24}
              max={36}
              value={draft.defaultTargetSdk}
              onChange={(e) => setDraft({ ...draft, defaultTargetSdk: Number(e.target.value) || 35 })}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5] tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Max Upload Size (MB)</label>
            <input
              type="number"
              min={10}
              max={2048}
              value={draft.maxUploadSizeMb}
              onChange={(e) => setDraft({ ...draft, maxUploadSizeMb: Number(e.target.value) || 512 })}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5] tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-6 text-xs text-[#E6EBF5]">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.enableBuildCache}
              onChange={(e) => setDraft({ ...draft, enableBuildCache: e.target.checked })}
              className="h-4 w-4 accent-[#3B82F6]"
            />
            Enable SHA-256 build cache for incremental rebuilds
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.rejectFairPlayEncrypted}
              onChange={(e) => setDraft({ ...draft, rejectFairPlayEncrypted: e.target.checked })}
              className="h-4 w-4 accent-[#3B82F6]"
            />
            Halt builds automatically when FairPlay DRM (cryptid != 0) is detected
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Presets */}
      <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
        <div className="border-b border-[#222938] px-5 py-3.5 text-sm font-semibold text-[#E6EBF5]">
          Saved Build Presets ({presets.length})
        </div>
        <div className="divide-y divide-[#222938]">
          {presets.map((p) => (
            <div key={p.id} className="flex items-center justify-between px-5 py-3 text-xs">
              <div>
                <div className="font-medium text-[#E6EBF5]">{p.name}</div>
                <div className="text-[#6E7A90]">{p.description}</div>
              </div>
              {!p.id.startsWith('preset-') ? (
                <button
                  type="button"
                  onClick={() => void onDeletePreset(p.id)}
                  className="text-[#6E7A90] hover:text-[#EF4444]"
                  aria-label={`Delete preset ${p.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      {/* Live Host Toolchain Table */}
      {toolchain ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222938] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[#E6EBF5]">Host Toolchain Probe</h2>
            <span className="text-xs text-[#6E7A90]">
              Checked {formatDateTime(toolchain.probedAt)} · {toolchain.diskFreeHuman}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                <tr>
                  <th className="px-5 py-2.5">Tool</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Version / Path</th>
                  <th className="px-5 py-2.5">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {toolchain.items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#161B26]">
                    <td className="px-5 py-2.5 font-medium text-[#E6EBF5] whitespace-nowrap">
                      {item.name}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {item.installed ? (
                        <span className="inline-flex items-center gap-1.5 text-[#22C55E]">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Installed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[#F59E0B]">
                          <XCircle className="h-3.5 w-3.5" />
                          Missing
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#9AA5B8] max-w-xs truncate">
                      {item.installed ? `${item.version ?? item.path}` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-[#9AA5B8]">{item.requiredFor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
