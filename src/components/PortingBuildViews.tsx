import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FileCode2,
  Hammer,
  Play,
  RefreshCw,
  Save,
  ShieldAlert,
  TerminalSquare,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes, formatDateTime, studioApi } from '../lib/api.ts';
import type {
  AndroidBuildConfig,
  BuildPreset,
  NavSection,
  PortingProject,
  ResourceCategory,
  ToolchainStatus,
} from '../types/studio.ts';
import { EmptyState, SectionHeader, StageStatusText } from './StatusText.tsx';

const OBB_CATEGORIES: { id: ResourceCategory; label: string }[] = [
  { id: 'image', label: 'Images & Textures' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'shader', label: 'Shaders' },
  { id: 'database', label: 'Databases' },
  { id: 'config', label: 'Config / JSON / XML' },
  { id: 'font', label: 'Fonts' },
  { id: 'other', label: 'Other Assets' },
];

export function AndroidEngineView({
  project,
  presets,
  toolchain,
  onSaveConfig,
  onGenerateProject,
  onSavePreset,
  onNavigate,
  busyAction,
}: {
  project: PortingProject | null;
  presets: BuildPreset[];
  toolchain: ToolchainStatus | null;
  onSaveConfig: (cfg: Partial<AndroidBuildConfig>) => Promise<void>;
  onGenerateProject: () => Promise<void>;
  onSavePreset: (input: {
    name: string;
    description: string;
    config: Partial<AndroidBuildConfig>;
  }) => Promise<void>;
  onNavigate: (s: NavSection) => void;
  busyAction: string | null;
}) {
  const [draft, setDraft] = useState<AndroidBuildConfig | null>(project?.androidConfig ?? null);
  const [permText, setPermText] = useState(project?.androidConfig.permissions.join('\n') ?? '');
  const [files, setFiles] = useState<{ path: string; sizeBytes: number }[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [presetName, setPresetName] = useState('');

  useEffect(() => {
    if (project) {
      setDraft({ ...project.androidConfig });
      setPermText(project.androidConfig.permissions.join('\n'));
      void studioApi
        .listAndroidFiles(project.id)
        .then((list) => setFiles(list))
        .catch(() => setFiles([]));
    } else {
      setDraft(null);
      setFiles([]);
    }
  }, [project?.id, project?.updatedAt]);

  if (!project || !draft) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Android Rebuilding Engine" />
        <EmptyState
          title="No active project"
          description="Select or create a porting project to configure package ID, ABI filters, Kotlin/Java templates, NDK/CMake builds, and generate the Android Gradle project."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<FileCode2 className="h-10 w-10" />}
        />
      </div>
    );
  }

  const toggleAbi = (abi: 'arm64-v8a' | 'armeabi-v7a') => {
    setDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.abis.includes(abi);
      const next = exists ? prev.abis.filter((a) => a !== abi) : [...prev.abis, abi];
      return { ...prev, abis: next.length > 0 ? next : [abi] };
    });
  };

  const handleSave = async () => {
    const perms = permText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    await onSaveConfig({ ...draft, permissions: perms });
  };

  const handleGenerate = async () => {
    await handleSave();
    await onGenerateProject();
    const list = await studioApi.listAndroidFiles(project.id);
    setFiles(list);
  };

  const handleOpenFile = async (relPath: string) => {
    setActiveFile(relPath);
    try {
      const res = await studioApi.readAndroidFile(project.id, relPath);
      setFileContent(res.content);
    } catch {
      setFileContent('Binary or unreadable file.');
    }
  };

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Android Rebuilding Engine"
        description="Configure target Android SDK, package identity, ABIs, permissions, and Kotlin/Java/NDK templates. Generates a build-ready Gradle project archive under IPA2APK_OUTPUT/PROJECT/."
        actions={
          <>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="h-4 w-4" />
              Save Config
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap"
            >
              <FileCode2 className="h-4 w-4" />
              {busyAction === 'gen-android' ? 'Generating…' : 'Generate Gradle Project'}
            </button>
          </>
        }
      />

      {!toolchain?.canCompileApk ? (
        <div className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-[#F59E0B] shrink-0 mt-0.5" />
          <div className="text-xs text-[#FDE68A] leading-relaxed">
            <strong className="text-white font-semibold">APK compilation requires Android SDK + JDK: </strong>
            This server generates a complete, valid Gradle project ZIP with migrated resources and ObbAssetLoader, but does not have JDK/Gradle/Android SDK installed to compile or sign an .apk directly. Export the generated project from Output Manager to build locally with{' '}
            <code className="font-mono text-white">gradle assembleDebug</code>.
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {/* Form Fields */}
        <section className="xl:col-span-2 rounded-lg border border-[#222938] bg-[#11151E] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-4">
            <h2 className="text-sm font-semibold text-[#E6EBF5]">Android Package Configuration</h2>
            <select
              value=""
              onChange={(e) => {
                const p = presets.find((pr) => pr.id === e.target.value);
                if (p) setDraft((prev) => (prev ? { ...prev, ...p.config } : prev));
              }}
              className="rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#E6EBF5]"
            >
              <option value="">Apply preset…</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Application Name</label>
              <input
                type="text"
                value={draft.appName}
                onChange={(e) => setDraft({ ...draft, appName: e.target.value })}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 text-sm text-[#E6EBF5]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Android Package ID</label>
              <input
                type="text"
                value={draft.packageId}
                onChange={(e) => setDraft({ ...draft, packageId: e.target.value })}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-sm text-[#E6EBF5]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Version Name</label>
              <input
                type="text"
                value={draft.versionName}
                onChange={(e) => setDraft({ ...draft, versionName: e.target.value })}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-sm text-[#E6EBF5]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Version Code</label>
              <input
                type="number"
                min={1}
                value={draft.versionCode}
                onChange={(e) => setDraft({ ...draft, versionCode: Number(e.target.value) || 1 })}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-sm text-[#E6EBF5] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Minimum SDK (API)</label>
              <input
                type="number"
                min={21}
                max={35}
                value={draft.minSdk}
                onChange={(e) => setDraft({ ...draft, minSdk: Number(e.target.value) || 24 })}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-sm text-[#E6EBF5] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#9AA5B8]">Target / Compile SDK</label>
              <input
                type="number"
                min={24}
                max={36}
                value={draft.targetSdk}
                onChange={(e) => {
                  const val = Number(e.target.value) || 35;
                  setDraft({ ...draft, targetSdk: val, compileSdk: val });
                }}
                className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-sm text-[#E6EBF5] tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <div className="text-xs font-medium text-[#9AA5B8] mb-2">Source Language</div>
              <div className="flex gap-2">
                {(['kotlin', 'java'] as const).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => setDraft({ ...draft, language: lang })}
                    className={`flex-1 rounded-md border px-3 py-2 text-xs font-medium capitalize transition-colors ${
                      draft.language === lang
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-white'
                        : 'border-[#2A3347] bg-[#0B0E14] text-[#9AA5B8]'
                    }`}
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-[#9AA5B8] mb-2">Target ABIs</div>
              <div className="flex gap-2">
                {(['arm64-v8a', 'armeabi-v7a'] as const).map((abi) => (
                  <button
                    key={abi}
                    type="button"
                    onClick={() => toggleAbi(abi)}
                    className={`flex-1 rounded-md border px-3 py-2 font-mono text-xs transition-colors ${
                      draft.abis.includes(abi)
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-white'
                        : 'border-[#2A3347] bg-[#0B0E14] text-[#9AA5B8]'
                    }`}
                  >
                    {abi}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-1 text-xs text-[#E6EBF5]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.enableNdk}
                onChange={(e) => setDraft({ ...draft, enableNdk: e.target.checked })}
                className="h-4 w-4 accent-[#3B82F6]"
              />
              Enable NDK & CMake Scaffold
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.enableObb}
                onChange={(e) => setDraft({ ...draft, enableObb: e.target.checked })}
                className="h-4 w-4 accent-[#3B82F6]"
              />
              Wire ObbAssetLoader
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.enableProguard}
                onChange={(e) => setDraft({ ...draft, enableProguard: e.target.checked })}
                className="h-4 w-4 accent-[#3B82F6]"
              />
              Enable R8 / ProGuard Release Minify
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9AA5B8]">
              Android Manifest Permissions (one per line)
            </label>
            <textarea
              rows={4}
              value={permText}
              onChange={(e) => setPermText(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-[#E6EBF5]"
            />
          </div>

          {/* Save Custom Preset */}
          <div className="flex flex-col gap-2 border-t border-[#222938] pt-4 sm:flex-row sm:items-center">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Save current settings as preset…"
              className="flex-1 rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#E6EBF5]"
            />
            <button
              type="button"
              disabled={!presetName.trim()}
              onClick={() => {
                void onSavePreset({
                  name: presetName.trim(),
                  description: `${draft.language.toUpperCase()} · API ${draft.minSdk}-${draft.targetSdk} · ${draft.abis.join(', ')}`,
                  config: draft,
                }).then(() => setPresetName(''));
              }}
              className="rounded-md border border-[#2A3347] bg-[#161B26] px-3.5 py-1.5 text-xs font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-40 whitespace-nowrap"
            >
              Save Preset
            </button>
          </div>
        </section>

        {/* Generated Project Tree */}
        <section className="rounded-lg border border-[#222938] bg-[#11151E] flex flex-col overflow-hidden">
          <div className="border-b border-[#222938] px-4 py-3 text-sm font-semibold text-[#E6EBF5]">
            Generated Files ({files.length})
          </div>
          <div className="max-h-[460px] overflow-y-auto divide-y divide-[#222938]">
            {files.length === 0 ? (
              <div className="p-5 text-xs text-[#6E7A90]">
                Click “Generate Gradle Project” to write settings.gradle.kts, AndroidManifest.xml, MainActivity, ObbAssetLoader, CMakeLists.txt, and migrated resources.
              </div>
            ) : (
              files.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => void handleOpenFile(f.path)}
                  className={`flex w-full items-center justify-between px-4 py-2 text-left text-xs transition-colors hover:bg-[#161B26] ${
                    activeFile === f.path ? 'bg-[#1D2536] text-white' : 'text-[#9AA5B8]'
                  }`}
                >
                  <span className="truncate font-mono">{f.path}</span>
                  <span className="ml-2 font-mono text-[10px] text-[#6E7A90] tabular-nums shrink-0">
                    {formatBytes(f.sizeBytes)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      {activeFile ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#222938] px-5 py-3">
            <span className="font-mono text-xs text-[#E6EBF5]">{activeFile}</span>
            <button
              type="button"
              onClick={() => setActiveFile(null)}
              className="text-xs text-[#9AA5B8] hover:text-white"
            >
              Close
            </button>
          </div>
          <pre className="max-h-[380px] overflow-auto bg-[#0B0E14] p-4 font-mono text-xs text-[#C7D2E5] leading-relaxed">
            {fileContent}
          </pre>
        </section>
      ) : null}
    </div>
  );
}

export function ObbBuilderView({
  project,
  onSaveConfig,
  onBuildObb,
  onNavigate,
  busyAction,
}: {
  project: PortingProject | null;
  onSaveConfig: (cfg: Partial<AndroidBuildConfig>) => Promise<void>;
  onBuildObb: () => Promise<void>;
  onNavigate: (s: NavSection) => void;
  busyAction: string | null;
}) {
  const [cats, setCats] = useState<ResourceCategory[]>(
    project?.androidConfig.obbIncludeCategories ?? ['image', 'audio', 'video', 'shader', 'database', 'other'],
  );
  const [compression, setCompression] = useState<'store' | 'deflate'>(
    project?.androidConfig.obbCompression ?? 'store',
  );
  const [minKb, setMinKb] = useState(project?.androidConfig.obbMinFileSizeKb ?? 0);

  useEffect(() => {
    if (project) {
      setCats(project.androidConfig.obbIncludeCategories);
      setCompression(project.androidConfig.obbCompression);
      setMinKb(project.androidConfig.obbMinFileSizeKb);
    }
  }, [project?.id]);

  if (!project) {
    return (
      <div className="space-y-6">
        <SectionHeader title="OBB Data Builder" />
        <EmptyState
          title="No active project"
          description="Select a project with extracted resources to build and verify a compliant Android expansion file."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<Archive className="h-10 w-10" />}
        />
      </div>
    );
  }

  const obbExpectedName = `main.${project.androidConfig.versionCode}.${project.androidConfig.packageId}.obb`;

  const toggleCat = (id: ResourceCategory) => {
    setCats((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  };

  const handleBuild = async () => {
    await onSaveConfig({
      enableObb: true,
      obbIncludeCategories: cats,
      obbCompression: compression,
      obbMinFileSizeKb: minKb,
    });
    await onBuildObb();
  };

  const manifest = project.obbManifest;

  return (
    <div className="space-y-8">
      <SectionHeader
        title="OBB Data Builder"
        description={`Packages extracted authorized resources into ${obbExpectedName} with streaming archiver compression, reopening verification, SHA-256 checksums, and matching ObbAssetLoader code.`}
        actions={
          <button
            type="button"
            disabled={busyAction !== null || !project.extraction || cats.length === 0}
            onClick={() => void handleBuild()}
            className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap"
          >
            <Archive className="h-4 w-4" />
            {busyAction === 'obb' ? 'Building & Verifying…' : 'Build Verified OBB'}
          </button>
        }
      />

      {!project.extraction ? (
        <EmptyState
          title="Extract resources before building OBB"
          description="Run the Resource Extractor first so verified assets are staged on server disk for expansion packaging."
          actionLabel="Open Resource Extractor"
          onAction={() => onNavigate('extractor')}
          icon={<Archive className="h-10 w-10" />}
        />
      ) : null}

      <section className="rounded-lg border border-[#222938] bg-[#11151E] p-6 space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <div className="text-xs text-[#9AA5B8]">Target OBB File Name</div>
            <div className="mt-1.5 font-mono text-xs text-[#60A5FA] break-all">{obbExpectedName}</div>
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Archive Mode</label>
            <select
              value={compression}
              onChange={(e) => setCompression(e.target.value as 'store' | 'deflate')}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#E6EBF5]"
            >
              <option value="store">STORE (uncompressed, best for ZipFile random access)</option>
              <option value="deflate">DEFLATE (smaller download size)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-[#9AA5B8]">Minimum Asset Size (KB)</label>
            <input
              type="number"
              min={0}
              value={minKb}
              onChange={(e) => setMinKb(Math.max(0, Number(e.target.value) || 0))}
              className="mt-1.5 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3 py-1.5 font-mono text-xs text-[#E6EBF5] tabular-nums"
            />
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[#9AA5B8] mb-2">Categories to Pack into OBB</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {OBB_CATEGORIES.map((c) => (
              <label
                key={c.id}
                className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer ${
                  cats.includes(c.id)
                    ? 'border-[#3B82F6]/60 bg-[#3B82F6]/10 text-[#E6EBF5]'
                    : 'border-[#222938] bg-[#0B0E14] text-[#9AA5B8]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={cats.includes(c.id)}
                  onChange={() => toggleCat(c.id)}
                  className="h-3.5 w-3.5 accent-[#3B82F6]"
                />
                <span className="truncate">{c.label}</span>
              </label>
            ))}
          </div>
        </div>
      </section>

      {manifest ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-[#222938] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium">
                {manifest.verified ? (
                  <span className="inline-flex items-center gap-1.5 text-[#22C55E]">
                    <CheckCircle2 className="h-4 w-4" />
                    Archive Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[#EF4444]">
                    <XCircle className="h-4 w-4" />
                    Verification Failed
                  </span>
                )}
                <span className="text-[#6E7A90]">· {formatDateTime(manifest.generatedAt)}</span>
              </div>
              <div className="mt-1 font-mono text-sm text-[#E6EBF5] break-all">{manifest.fileName}</div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('output-manager')}
              className="rounded-md bg-[#1D2536] px-4 py-2 text-xs font-medium text-white hover:bg-[#27324A] whitespace-nowrap"
            >
              Open Output Manager
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4 px-5 py-4 text-xs sm:grid-cols-4 border-b border-[#222938]">
            <div>
              <div className="text-[#6E7A90]">Archive Size</div>
              <div className="mt-1 font-mono text-[#E6EBF5] tabular-nums">
                {formatBytes(manifest.sizeBytes)}
              </div>
            </div>
            <div>
              <div className="text-[#6E7A90]">Packed Entries</div>
              <div className="mt-1 font-mono text-[#E6EBF5] tabular-nums">{manifest.entryCount}</div>
            </div>
            <div>
              <div className="text-[#6E7A90]">Compression</div>
              <div className="mt-1 font-mono uppercase text-[#E6EBF5]">{manifest.compression}</div>
            </div>
            <div>
              <div className="text-[#6E7A90]">Loader Class</div>
              <div className="mt-1 font-mono text-[#60A5FA] truncate">{manifest.loaderClass}</div>
            </div>
          </div>

          <div className="border-b border-[#222938] bg-[#0B0E14] px-5 py-3 font-mono text-[11px] text-[#9AA5B8] break-all">
            <div>SHA-256: {manifest.sha256}</div>
            <div className="mt-1">Android Path: {manifest.expectedAndroidPath}</div>
            <div className="mt-1 text-[#6E7A90]">{manifest.verificationNotes}</div>
          </div>

          <div className="max-h-[300px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                <tr>
                  <th className="px-5 py-2">Packed Path</th>
                  <th className="px-4 py-2 text-right">Size</th>
                  <th className="px-5 py-2">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {manifest.entries.map((entry) => (
                  <tr key={entry.path}>
                    <td className="px-5 py-2 font-mono text-[#E6EBF5] break-all">{entry.path}</td>
                    <td className="px-4 py-2 text-right font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                      {formatBytes(entry.sizeBytes)}
                    </td>
                    <td className="px-5 py-2 font-mono text-[#6E7A90] whitespace-nowrap">
                      {entry.sha256.slice(0, 20)}…
                    </td>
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

export function BuildManagerView({
  project,
  buildRunning,
  onStartBuild,
  onNavigate,
}: {
  project: PortingProject | null;
  buildRunning: boolean;
  onStartBuild: (forceClean: boolean) => Promise<void>;
  onNavigate: (s: NavSection) => void;
}) {
  const latestRun = project?.builds[0] ?? null;

  if (!project) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Build Manager" />
        <EmptyState
          title="No active project"
          description="Select a project to run the 14-stage IPA analysis, resource migration, Android project generation, OBB packaging, and validation pipeline."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<Hammer className="h-10 w-10" />}
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Build Manager"
        description="Execute all 14 real porting, generation, packaging, and validation stages. Stages requiring unavailable host tools (Android SDK, JDK, apksigner, adb) report honestly as Toolchain Required and never produce empty APK files."
        actions={
          <>
            <button
              type="button"
              disabled={buildRunning || !project.ipaFile}
              onClick={() => void onStartBuild(true)}
              className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className="h-4 w-4" />
              Clean Rebuild
            </button>
            <button
              type="button"
              disabled={buildRunning || !project.ipaFile}
              onClick={() => void onStartBuild(false)}
              className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-4 w-4" />
              {buildRunning ? 'Pipeline Running…' : 'Run 14-Stage Build'}
            </button>
          </>
        }
      />

      {!project.ipaFile ? (
        <EmptyState
          title="Import an IPA to enable builds"
          description="The build worker needs a verified IPA package inside this project before executing the 14-stage pipeline."
          actionLabel="Go to IPA Importer"
          onAction={() => onNavigate('importer')}
          icon={<Hammer className="h-10 w-10" />}
        />
      ) : !latestRun ? (
        <EmptyState
          title="No build runs executed yet"
          description="Start the 14-stage build pipeline to verify the IPA, extract resources, generate the Android Gradle project, build and verify the OBB archive, and check host compilation tools."
          actionLabel="Run 14-Stage Build"
          onAction={() => void onStartBuild(false)}
          icon={<Play className="h-10 w-10" />}
        />
      ) : (
        <>
          <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E6EBF5]">
                <span className="font-mono">{latestRun.id}</span>
                <span className="text-[#6E7A90]">·</span>
                <span className="text-xs font-medium text-[#9AA5B8]">
                  Cache {latestRun.cacheKey} · {latestRun.incremental ? 'Incremental' : 'Full'}
                </span>
              </div>
              <span className="text-xs text-[#9AA5B8] tabular-nums">
                Started {formatDateTime(latestRun.startedAt)}
              </span>
            </div>
            <p
              className={`text-xs leading-relaxed ${
                latestRun.status === 'succeeded'
                  ? 'text-[#22C55E]'
                  : latestRun.status === 'partial_outputs_ready'
                    ? 'text-[#F59E0B]'
                    : latestRun.status === 'failed'
                      ? 'text-[#EF4444]'
                      : 'text-[#60A5FA]'
              }`}
            >
              {latestRun.summary}
            </p>
          </section>

          <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                  <tr>
                    <th className="px-5 py-2.5">Stage</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Duration</th>
                    <th className="px-5 py-2.5">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222938]">
                  {latestRun.stages.map((s) => (
                    <tr key={s.id} className="hover:bg-[#161B26]">
                      <td className="px-5 py-3 font-medium text-[#E6EBF5] whitespace-nowrap">
                        {s.name}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StageStatusText status={s.status} />
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                        {s.durationMs > 0 ? `${s.durationMs} ms` : '—'}
                      </td>
                      <td className="px-5 py-3 text-[#9AA5B8]">
                        {s.message || '—'}
                        {s.command ? (
                          <div className="mt-1 font-mono text-[11px] text-[#6E7A90]">
                            $ {s.command}
                            {s.exitCode !== null ? ` (exit ${s.exitCode})` : ''}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Emulator / Runtime Test Report */}
          <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5 space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#E6EBF5]">
              <ShieldAlert className="h-4 w-4 text-[#F59E0B]" />
              Android Emulator & Runtime Test Report
            </h2>
            <p className="text-xs text-[#9AA5B8]">
              Executed: <span className="text-[#E6EBF5]">{latestRun.emulatorTestReport.executed ? 'Yes' : 'No'}</span>
              {' · '}
              Installed: <span className="text-[#E6EBF5]">{latestRun.emulatorTestReport.installed ? 'Yes' : 'No'}</span>
              {' · '}
              Connected Devices:{' '}
              <span className="font-mono text-[#E6EBF5] tabular-nums">
                {latestRun.emulatorTestReport.connectedDevices.length}
              </span>
            </p>
            <p className="text-xs text-[#6E7A90]">{latestRun.emulatorTestReport.reason}</p>
          </section>
        </>
      )}
    </div>
  );
}

export function ErrorLogsView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  const [levelFilter, setLevelFilter] = useState<'all' | 'error' | 'warn' | 'success' | 'info'>('all');

  if (!project || project.builds.length === 0) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Error Logs & Diagnostics" />
        <EmptyState
          title="No build logs recorded yet"
          description="Run the 14-stage build pipeline to inspect real timestamped stage diagnostics, warnings, cache hits, and toolchain errors."
          actionLabel="Open Build Manager"
          onAction={() => onNavigate('build-manager')}
          icon={<TerminalSquare className="h-10 w-10" />}
        />
      </div>
    );
  }

  const allLogs = project.builds.flatMap((run) =>
    run.logs.map((log, idx) => ({ ...log, runId: run.id, key: `${run.id}-${idx}` })),
  );
  const filtered = allLogs.filter((l) => levelFilter === 'all' || l.level === levelFilter);

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Error Logs & Diagnostics"
        description={`Timestamped logs across ${project.builds.length} build run(s) for ${project.name}.`}
      />

      <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#222938] bg-[#11151E] p-1 w-fit">
        {(['all', 'error', 'warn', 'success', 'info'] as const).map((lvl) => (
          <button
            key={lvl}
            type="button"
            onClick={() => setLevelFilter(lvl)}
            className={`rounded px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
              levelFilter === lvl
                ? 'bg-[#222B3D] text-white'
                : 'text-[#9AA5B8] hover:text-[#E6EBF5]'
            }`}
          >
            {lvl}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-[#222938] bg-[#0B0E14] overflow-hidden">
        <div className="max-h-[560px] overflow-auto divide-y divide-[#1A2130] font-mono text-xs">
          {filtered.length === 0 ? (
            <div className="p-6 text-[#6E7A90]">No log entries match the selected severity filter.</div>
          ) : (
            filtered.map((l) => (
              <div key={l.key} className="grid grid-cols-1 gap-1 px-4 py-2.5 sm:grid-cols-[140px_70px_130px_1fr] sm:gap-3">
                <span className="text-[#6E7A90] tabular-nums">{formatDateTime(l.timestamp)}</span>
                <span
                  className={`font-semibold uppercase ${
                    l.level === 'error'
                      ? 'text-[#EF4444]'
                      : l.level === 'warn'
                        ? 'text-[#F59E0B]'
                        : l.level === 'success'
                          ? 'text-[#22C55E]'
                          : 'text-[#60A5FA]'
                  }`}
                >
                  {l.level}
                </span>
                <span className="text-[#9AA5B8] truncate">{l.stageId}</span>
                <span className="text-[#E6EBF5] break-words whitespace-pre-wrap">{l.message}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
