import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FolderPlus,
  History,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { formatBytes, formatDateTime } from '../lib/api.ts';
import type {
  BuildPreset,
  NavSection,
  PortingProject,
  ToolchainStatus,
} from '../types/studio.ts';
import { EmptyState, ProjectStatusText, SectionHeader } from './StatusText.tsx';

export function DashboardView({
  projects,
  activeProject,
  toolchain,
  onSelectProject,
  onNavigate,
}: {
  projects: PortingProject[];
  activeProject: PortingProject | null;
  toolchain: ToolchainStatus | null;
  onSelectProject: (id: string) => void;
  onNavigate: (section: NavSection) => void;
}) {
  const analyzedCount = projects.filter((p) => Boolean(p.analysis)).length;
  const totalArtifacts = projects.reduce((sum, p) => sum + p.artifacts.filter((a) => a.verified).length, 0);
  const totalBuilds = projects.reduce((sum, p) => sum + p.builds.length, 0);

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Porting Workspace"
        description="Import authorized iOS IPA packages, inspect Mach-O binaries and Apple frameworks, migrate reusable assets, generate Android Gradle projects, and build verified OBB expansion archives."
        actions={
          <>
            <button
              type="button"
              onClick={() => onNavigate('importer')}
              className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] transition-colors hover:border-[#3A4660] hover:bg-[#1C2332] whitespace-nowrap"
            >
              <Upload className="h-4 w-4" />
              Import IPA
            </button>
            <button
              type="button"
              onClick={() => onNavigate('new-project')}
              className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2563EB] whitespace-nowrap"
            >
              <FolderPlus className="h-4 w-4" />
              New Project
            </button>
          </>
        }
      />

      {/* Top Metrics Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <div className="text-xs font-medium text-[#9AA5B8]">Porting Projects</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#E6EBF5] tabular-nums">
            {projects.length}
          </div>
          <div className="mt-1 text-xs text-[#6E7A90] tabular-nums">
            {analyzedCount} analyzed
          </div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <div className="text-xs font-medium text-[#9AA5B8]">Pipeline Runs</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#E6EBF5] tabular-nums">
            {totalBuilds}
          </div>
          <div className="mt-1 text-xs text-[#6E7A90]">14-stage build worker</div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <div className="text-xs font-medium text-[#9AA5B8]">Verified Outputs</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-[#E6EBF5] tabular-nums">
            {totalArtifacts}
          </div>
          <div className="mt-1 text-xs text-[#6E7A90]">Projects, OBBs & reports</div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <div className="text-xs font-medium text-[#9AA5B8]">Host APK Compiler</div>
          <div className="mt-2 text-base font-semibold text-[#E6EBF5]">
            {toolchain?.canCompileApk ? (
              <span className="inline-flex items-center gap-1.5 text-[#22C55E]">
                <CheckCircle2 className="h-4 w-4" />
                Ready
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[#F59E0B]">
                <AlertTriangle className="h-4 w-4" />
                SDK Not Installed
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-[#6E7A90]">
            {toolchain?.diskFreeHuman ?? 'Probing host…'}
          </div>
        </div>
      </div>

      {/* Host Capability Matrix */}
      {toolchain ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E]">
          <div className="flex flex-col gap-2 border-b border-[#222938] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#E6EBF5]">Host Build Environment</h2>
              <p className="mt-0.5 text-xs text-[#9AA5B8]">
                {toolchain.platform} · {toolchain.arch} · Node {toolchain.nodeVersion}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs font-medium text-[#60A5FA] hover:underline whitespace-nowrap"
            >
              Inspect full toolchain
            </button>
          </div>
          <div className="grid grid-cols-1 divide-y divide-[#222938] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {[
              { label: 'IPA & Mach-O Analysis', ready: toolchain.canAnalyzeIpa, note: 'Pure server engine' },
              { label: 'Resource Extraction & OBB', ready: toolchain.canBuildObb, note: 'SHA-256 verified ZIP' },
              { label: 'Android Gradle Generator', ready: toolchain.canGenerateAndroidProject, note: 'Kotlin / Java / NDK' },
              {
                label: 'APK Compile, Sign & ADB',
                ready: toolchain.canCompileApk && toolchain.canSignApk,
                note: toolchain.canCompileApk ? 'Host SDK ready' : 'Requires local JDK + SDK',
              },
            ].map((cap) => (
              <div key={cap.label} className="px-5 py-4">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  {cap.ready ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#22C55E] shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 text-[#F59E0B] shrink-0" />
                  )}
                  <span className={cap.ready ? 'text-[#E6EBF5]' : 'text-[#F59E0B]'}>{cap.label}</span>
                </div>
                <div className="mt-1 text-xs text-[#6E7A90]">{cap.note}</div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Active Project Snapshot or Project List */}
      {projects.length === 0 ? (
        <EmptyState
          title="No porting projects yet"
          description="Create an authorized porting project, then upload your .ipa file (or generate an authorized sample .ipa package) to run real Mach-O inspection, compatibility analysis, extraction, Android project generation, and OBB packaging."
          actionLabel="Create First Project"
          onAction={() => onNavigate('new-project')}
          icon={<FolderPlus className="h-10 w-10" />}
        />
      ) : (
        <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#222938] px-5 py-4">
            <h2 className="text-sm font-semibold text-[#E6EBF5]">Recent Projects</h2>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-medium text-[#60A5FA] hover:underline whitespace-nowrap"
            >
              View all history
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#222938] bg-[#161B26] text-xs font-medium text-[#9AA5B8]">
                  <th className="px-5 py-2.5">Project</th>
                  <th className="px-4 py-2.5">Bundle ID</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Score</th>
                  <th className="px-4 py-2.5 text-right">IPA Size</th>
                  <th className="px-4 py-2.5">Updated</th>
                  <th className="px-5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {projects.slice(0, 8).map((p) => {
                  const isActive = activeProject?.id === p.id;
                  return (
                    <tr
                      key={p.id}
                      className={`transition-colors hover:bg-[#161B26] ${isActive ? 'bg-[#161B26]/70' : ''}`}
                    >
                      <td className="px-5 py-3">
                        <div className="font-medium text-[#E6EBF5]">{p.name}</div>
                        <div className="text-xs text-[#6E7A90]">
                          {p.androidConfig.packageId} · v{p.androidConfig.versionName}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-[#9AA5B8]">
                        {p.analysis?.bundleId ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <ProjectStatusText status={p.status} />
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-[#E6EBF5] tabular-nums">
                        {p.analysis ? `${p.analysis.compatibility.score}/100` : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-[#9AA5B8] tabular-nums">
                        {p.ipaFile ? formatBytes(p.ipaFile.sizeBytes) : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#9AA5B8] tabular-nums whitespace-nowrap">
                        {formatDateTime(p.updatedAt)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProject(p.id);
                            onNavigate(p.analysis ? 'analyzer' : 'importer');
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#60A5FA] hover:underline whitespace-nowrap"
                        >
                          Open
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function NewProjectView({
  presets,
  onCreate,
  busy,
}: {
  presets: BuildPreset[];
  onCreate: (input: {
    name: string;
    description: string;
    ownerAuthorizationConfirmed: boolean;
    presetId?: string;
  }) => Promise<void>;
  busy: boolean;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [presetId, setPresetId] = useState(presets[0]?.id ?? '');
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Enter a project name.');
      return;
    }
    if (!authorized) {
      setError('Confirm that you own or are authorized to port this application and its assets.');
      return;
    }
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        ownerAuthorizationConfirmed: authorized,
        presetId: presetId || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create project.');
    }
  };

  return (
    <div className="space-y-8">
      <SectionHeader
        title="New Porting Project"
        description="Initialize an isolated server-side porting workspace with persistent storage, resource extraction folders, Android Gradle output directories, and OBB verification."
      />

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="max-w-2xl rounded-lg border border-[#222938] bg-[#11151E] p-6 space-y-6"
      >
        <div>
          <label htmlFor="proj-name" className="block text-sm font-medium text-[#E6EBF5]">
            Project Name
          </label>
          <input
            id="proj-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. AstroGrid Android Port"
            className="mt-2 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3.5 py-2 text-sm text-[#E6EBF5] placeholder-[#6E7A90] focus:border-[#3B82F6] focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="proj-desc" className="block text-sm font-medium text-[#E6EBF5]">
            Description
          </label>
          <textarea
            id="proj-desc"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Notes about target Android devices, source code repository, or OBB expansion requirements."
            className="mt-2 w-full rounded-md border border-[#2A3347] bg-[#0B0E14] px-3.5 py-2 text-sm text-[#E6EBF5] placeholder-[#6E7A90] focus:border-[#3B82F6] focus:outline-none"
          />
        </div>

        <div>
          <div className="block text-sm font-medium text-[#E6EBF5] mb-2">Build Preset</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {presets.map((preset) => {
              const selected = presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setPresetId(preset.id)}
                  className={`rounded-md border p-3.5 text-left transition-colors ${
                    selected
                      ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                      : 'border-[#222938] bg-[#0B0E14] hover:border-[#303A4F]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[#E6EBF5]">{preset.name}</div>
                  <div className="mt-1 text-[11px] text-[#9AA5B8] leading-relaxed">
                    {preset.description}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-start gap-3 rounded-md border border-[#222938] bg-[#0B0E14] p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={authorized}
            onChange={(e) => setAuthorized(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[#303A4F] bg-[#11151E] accent-[#3B82F6]"
          />
          <span className="text-xs text-[#9AA5B8] leading-relaxed">
            I confirm that I own or hold explicit authorization to analyze, extract assets from, and
            rebuild this iOS application for Android. I understand IPA2APK Studio does not bypass
            FairPlay DRM, App Store encryption, signatures, or access controls.
          </span>
        </label>

        {error ? (
          <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-2.5 text-xs text-[#FCA5A5]">
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2563EB] disabled:opacity-60 whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4" />
            {busy ? 'Creating…' : 'Create Project'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ProjectHistoryView({
  projects,
  activeProjectId,
  onSelectProject,
  onDeleteProject,
  onNavigate,
}: {
  projects: PortingProject[];
  activeProjectId: string | null;
  onSelectProject: (id: string) => void;
  onDeleteProject: (id: string) => Promise<void>;
  onNavigate: (section: NavSection) => void;
}) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'analyzed' | 'ready' | 'failed'>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = projects.filter((p) => {
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.analysis?.bundleId ?? '').toLowerCase().includes(q) ||
      p.androidConfig.packageId.toLowerCase().includes(q);
    if (!matchesQuery) return false;
    if (statusFilter === 'analyzed') return Boolean(p.analysis);
    if (statusFilter === 'ready')
      return p.status === 'succeeded' || p.status === 'partial_outputs_ready';
    if (statusFilter === 'failed') return p.status === 'failed';
    return true;
  });

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Project History"
        description="Resume saved porting projects, inspect previous build runs, or remove workspace directories from server storage."
        actions={
          <button
            type="button"
            onClick={() => onNavigate('new-project')}
            className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] whitespace-nowrap"
          >
            <FolderPlus className="h-4 w-4" />
            New Project
          </button>
        }
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name, bundle ID, or package ID…"
          className="w-full sm:max-w-sm rounded-md border border-[#2A3347] bg-[#11151E] px-3.5 py-2 text-sm text-[#E6EBF5] placeholder-[#6E7A90] focus:border-[#3B82F6] focus:outline-none"
        />
        <div className="flex items-center gap-1 rounded-md border border-[#222938] bg-[#11151E] p-1">
          {[
            { id: 'all', label: 'All' },
            { id: 'analyzed', label: 'Analyzed' },
            { id: 'ready', label: 'Outputs Ready' },
            { id: 'failed', label: 'Failed' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id as typeof statusFilter)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-[#222B3D] text-white'
                  : 'text-[#9AA5B8] hover:text-[#E6EBF5]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="No matching projects"
          description="Create a new project or adjust your search query."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<History className="h-10 w-10" />}
        />
      ) : (
        <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#222938] bg-[#161B26] text-xs font-medium text-[#9AA5B8]">
                  <th className="px-5 py-2.5">Project</th>
                  <th className="px-4 py-2.5">IPA File</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Builds</th>
                  <th className="px-4 py-2.5 text-right">Outputs</th>
                  <th className="px-4 py-2.5">Created</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {filtered.map((p) => (
                  <tr
                    key={p.id}
                    className={`transition-colors hover:bg-[#161B26] ${
                      p.id === activeProjectId ? 'bg-[#161B26]/60' : ''
                    }`}
                  >
                    <td className="px-5 py-3">
                      <div className="font-medium text-[#E6EBF5]">{p.name}</div>
                      <div className="font-mono text-[11px] text-[#6E7A90]">{p.id}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#9AA5B8]">
                      {p.ipaFile ? (
                        <div>
                          <div className="text-[#E6EBF5]">{p.ipaFile.fileName}</div>
                          <div className="font-mono text-[11px] text-[#6E7A90] tabular-nums">
                            {formatBytes(p.ipaFile.sizeBytes)}
                          </div>
                        </div>
                      ) : (
                        'Not imported'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ProjectStatusText status={p.status} />
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-[#E6EBF5] tabular-nums">
                      {p.builds.length}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-[#E6EBF5] tabular-nums">
                      {p.artifacts.length}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#9AA5B8] tabular-nums whitespace-nowrap">
                      {formatDateTime(p.createdAt)}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProject(p.id);
                            onNavigate(p.analysis ? 'analyzer' : 'importer');
                          }}
                          className="text-xs font-medium text-[#60A5FA] hover:underline"
                        >
                          Resume
                        </button>
                        {confirmDeleteId === p.id ? (
                          <span className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                void onDeleteProject(p.id).then(() => setConfirmDeleteId(null));
                              }}
                              className="text-xs font-medium text-[#EF4444] hover:underline"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-xs text-[#9AA5B8] hover:text-white"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(p.id)}
                            aria-label={`Delete ${p.name}`}
                            className="text-[#6E7A90] hover:text-[#EF4444] transition-colors"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
