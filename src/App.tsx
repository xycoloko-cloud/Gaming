import { AlertTriangle, CheckCircle2, Menu, Play, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  DashboardView,
  NewProjectView,
  ProjectHistoryView,
} from './components/DashboardViews.tsx';
import {
  AppInspectorView,
  ArchitectureView,
  CompatibilityView,
  IpaAnalyzerView,
  IpaImporterView,
  ResourceExtractorView,
} from './components/ImportAnalysisViews.tsx';
import {
  OutputManagerView,
  ReportsView,
  SettingsView,
} from './components/OutputSettingsViews.tsx';
import {
  AndroidEngineView,
  BuildManagerView,
  ErrorLogsView,
  ObbBuilderView,
} from './components/PortingBuildViews.tsx';
import { NAV_GROUPS, Sidebar } from './components/Sidebar.tsx';
import { OfflineIndicator } from './components/PWAInstallButton.tsx';
import { studioApi } from './lib/api.ts';
import type {
  AndroidBuildConfig,
  BuildPreset,
  NavSection,
  PortingProject,
  ResourceCategory,
  StudioSettings,
  ToolchainStatus,
} from './types/studio.ts';

interface ToastState {
  kind: 'success' | 'error' | 'info';
  message: string;
}

const DEFAULT_UI_SETTINGS: StudioSettings = {
  customAndroidSdkPath: '',
  customJavaHomePath: '',
  customNdkPath: '',
  defaultMinSdk: 24,
  defaultTargetSdk: 35,
  defaultCompileSdk: 35,
  enableBuildCache: true,
  maxUploadSizeMb: 512,
  rejectFairPlayEncrypted: true,
};

function findSectionLabel(section: NavSection): string {
  for (const g of NAV_GROUPS) {
    const found = g.items.find((i) => i.id === section);
    if (found) return found.label;
  }
  return 'Dashboard';
}

export default function App() {
  const [section, setSection] = useState<NavSection>('dashboard');
  const [mobileOpen, setMobileOpen] = useState(false);

  const [projects, setProjects] = useState<PortingProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [buildRunning, setBuildRunning] = useState(false);

  const [settings, setSettings] = useState<StudioSettings>(DEFAULT_UI_SETTINGS);
  const [presets, setPresets] = useState<BuildPreset[]>([]);
  const [toolchain, setToolchain] = useState<ToolchainStatus | null>(null);

  const [loadingBoot, setLoadingBoot] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const notify = useCallback((kind: ToastState['kind'], message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const upsertProjectInList = useCallback((updated: PortingProject) => {
    setProjects((prev) => {
      const idx = prev.findIndex((p) => p.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const copy = [...prev];
      copy[idx] = updated;
      return copy;
    });
  }, []);

  const loadInitial = useCallback(async () => {
    setLoadingBoot(true);
    try {
      const [projList, cfgRes, tc] = await Promise.all([
        studioApi.listProjects(),
        studioApi.getSettings(),
        studioApi.getToolchain(),
      ]);
      setProjects(projList);
      setSettings(cfgRes.settings);
      setPresets(cfgRes.presets);
      setToolchain(tc);
      if (projList.length > 0) {
        setActiveProjectId((curr) => curr ?? projList[0].id);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to connect to backend server.');
    } finally {
      setLoadingBoot(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  // Poll active project whenever a build is running on the server
  useEffect(() => {
    if (!activeProjectId || !buildRunning) return;
    const timer = window.setInterval(() => {
      void studioApi
        .getProject(activeProjectId)
        .then((res) => {
          upsertProjectInList(res.project);
          if (!res.buildRunning) {
            setBuildRunning(false);
            const latest = res.project.builds[0];
            if (latest?.status === 'succeeded') {
              notify('success', '14-stage build succeeded.');
            } else if (latest?.status === 'partial_outputs_ready') {
              notify('info', 'Android project, OBB & reports verified. APK compile requires host Android SDK.');
            } else if (latest?.status === 'failed') {
              notify('error', 'Build failed — inspect Error Logs for details.');
            }
          }
        })
        .catch(() => {
          setBuildRunning(false);
        });
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeProjectId, buildRunning, upsertProjectInList, notify]);

  const handleCreateProject = async (input: {
    name: string;
    description: string;
    ownerAuthorizationConfirmed: boolean;
    presetId?: string;
  }) => {
    setBusyAction('create-project');
    try {
      const created = await studioApi.createProject(input);
      upsertProjectInList(created);
      setActiveProjectId(created.id);
      setSection('importer');
      notify('success', `Created project "${created.name}".`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      await studioApi.deleteProject(id);
      setProjects((prev) => {
        const remaining = prev.filter((p) => p.id !== id);
        if (activeProjectId === id) {
          setActiveProjectId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
      notify('info', 'Project and workspace files removed.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Unable to delete project.');
    }
  };

  const handleUploadIpa = async (file: File) => {
    if (!activeProjectId) return;
    setBusyAction('ipa');
    try {
      const updated = await studioApi.uploadIpa(activeProjectId, file);
      upsertProjectInList(updated);
      notify('success', `Analyzed ${file.name}.`);
      setSection('analyzer');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'IPA upload failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePickNativeArchive = async () => {
    if (!activeProjectId) return;
    setBusyAction('ipa');
    try {
      const updated = await studioApi.importNativeArchive(activeProjectId);
      if (!updated) return;
      upsertProjectInList(updated);
      notify('success', `Analyzed ${updated.ipaFile?.fileName ?? 'archive'} (ZIP64 zero-copy).`);
      setSection('analyzer');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to open large archive.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateSample = async () => {
    if (!activeProjectId) return;
    setBusyAction('sample');
    try {
      const updated = await studioApi.createSampleIpa(activeProjectId);
      upsertProjectInList(updated);
      notify('success', 'Created and analyzed authorized sample IPA package.');
      setSection('analyzer');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Sample IPA creation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadAssets = async (files: File[]) => {
    if (!activeProjectId) return;
    setBusyAction('assets');
    try {
      const updated = await studioApi.uploadAssets(activeProjectId, files);
      upsertProjectInList(updated);
      notify('success', `Uploaded ${files.length} authorized resource file(s).`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Asset upload failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadSource = async (file: File) => {
    if (!activeProjectId) return;
    setBusyAction('source');
    try {
      const updated = await studioApi.uploadSourceZip(activeProjectId, file);
      upsertProjectInList(updated);
      notify('success', `Imported source archive ${file.name}.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Source archive upload failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReanalyze = async () => {
    if (!activeProjectId) return;
    setBusyAction('analyze');
    try {
      const updated = await studioApi.runAnalysis(activeProjectId);
      upsertProjectInList(updated);
      notify('success', 'IPA analysis and compatibility report updated.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExtract = async (categories?: ResourceCategory[]) => {
    if (!activeProjectId) return;
    setBusyAction('extract');
    try {
      const updated = await studioApi.extractResources(activeProjectId, categories);
      upsertProjectInList(updated);
      notify('success', `Extracted ${updated.extraction?.totalFiles ?? 0} verified resources.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAndroidConfig = async (cfg: Partial<AndroidBuildConfig>) => {
    if (!activeProjectId) return;
    setBusyAction('save-config');
    try {
      const updated = await studioApi.saveAndroidConfig(activeProjectId, cfg);
      upsertProjectInList(updated);
      notify('success', 'Android build configuration saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateAndroid = async () => {
    if (!activeProjectId) return;
    setBusyAction('gen-android');
    try {
      const res = await studioApi.generateAndroidProject(activeProjectId);
      upsertProjectInList(res.project);
      notify('success', `Generated Android Gradle project (${res.filesCreated} items).`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Android project generation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuildObb = async () => {
    if (!activeProjectId) return;
    setBusyAction('obb');
    try {
      const res = await studioApi.buildObb(activeProjectId);
      upsertProjectInList(res.project);
      notify(
        res.manifest.verified ? 'success' : 'error',
        res.manifest.verified
          ? `Built & verified ${res.manifest.fileName}.`
          : res.manifest.verificationNotes,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'OBB build failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartBuild = async (forceClean: boolean) => {
    if (!activeProjectId) return;
    try {
      await studioApi.startBuild(activeProjectId, forceClean);
      setBuildRunning(true);
      setSection('build-manager');
      const res = await studioApi.getProject(activeProjectId);
      upsertProjectInList(res.project);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to start build pipeline.');
    }
  };

  const handleSaveSettings = async (next: Partial<StudioSettings>) => {
    try {
      const res = await studioApi.saveSettings(next);
      setSettings(res.settings);
      setToolchain(res.toolchain);
      notify('success', 'Settings saved and host toolchain refreshed.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleSavePreset = async (input: {
    name: string;
    description: string;
    config: Partial<AndroidBuildConfig>;
  }) => {
    try {
      const created = await studioApi.createPreset(input);
      setPresets((prev) => [...prev, created]);
      notify('success', `Saved preset "${created.name}".`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save preset.');
    }
  };

  const handleDeletePreset = async (id: string) => {
    try {
      await studioApi.deletePreset(id);
      setPresets((prev) => prev.filter((p) => p.id !== id));
      notify('info', 'Preset deleted.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to delete preset.');
    }
  };

  const handleRefreshToolchain = async () => {
    try {
      const tc = await studioApi.getToolchain();
      setToolchain(tc);
      notify('info', 'Host toolchain re-probed.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Toolchain probe failed.');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-[#E6EBF5]">
      <Sidebar
        active={section}
        onSelect={setSection}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        hasProject={Boolean(activeProject)}
      />

      <div className="lg:pl-[248px] flex min-h-screen flex-col">
        {/* Top Bar Contract: Breadcrumb — Project Switcher — Primary Action */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-[#222938] bg-[#0B0E14]/95 backdrop-blur px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="rounded-md p-1.5 text-[#9AA5B8] hover:bg-[#161B26] hover:text-white lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-[#6E7A90] whitespace-nowrap">Studio</span>
              <span className="hidden sm:inline text-[#4B5568]">/</span>
              <span className="font-medium text-[#E6EBF5] truncate">
                {findSectionLabel(section)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {projects.length > 0 ? (
              <select
                aria-label="Active project"
                value={activeProjectId ?? ''}
                onChange={(e) => {
                  const id = e.target.value;
                  setActiveProjectId(id);
                  void studioApi.getProject(id).then((res) => {
                    upsertProjectInList(res.project);
                    setBuildRunning(res.buildRunning);
                  });
                }}
                className="max-w-[160px] sm:max-w-[220px] rounded-md border border-[#2A3347] bg-[#11151E] px-2.5 py-1.5 text-xs text-[#E6EBF5] focus:border-[#3B82F6] focus:outline-none truncate"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : null}

            <button
              type="button"
              disabled={!activeProject?.ipaFile || buildRunning}
              onClick={() => void handleStartBuild(false)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#2563EB] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              {buildRunning ? 'Building…' : 'Run Build'}
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8 max-w-[1360px] w-full mx-auto">
          {loadingBoot ? (
            <div className="space-y-4">
              <div className="h-8 w-64 rounded bg-[#161B26] animate-pulse" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-24 rounded-lg border border-[#222938] bg-[#11151E]" />
                ))}
              </div>
              <div className="h-64 rounded-lg border border-[#222938] bg-[#11151E]" />
            </div>
          ) : (
            <>
              {section === 'dashboard' ? (
                <DashboardView
                  projects={projects}
                  activeProject={activeProject}
                  toolchain={toolchain}
                  onSelectProject={setActiveProjectId}
                  onNavigate={setSection}
                />
              ) : null}
              {section === 'new-project' ? (
                <NewProjectView
                  presets={presets}
                  onCreate={handleCreateProject}
                  busy={busyAction === 'create-project'}
                />
              ) : null}
              {section === 'history' ? (
                <ProjectHistoryView
                  projects={projects}
                  activeProjectId={activeProjectId}
                  onSelectProject={setActiveProjectId}
                  onDeleteProject={handleDeleteProject}
                  onNavigate={setSection}
                />
              ) : null}
              {section === 'importer' ? (
                <IpaImporterView
                  project={activeProject}
                  onNavigate={setSection}
                  onUploadIpa={handleUploadIpa}
                  onPickNativeArchive={
                    studioApi.hasNativeLargePicker() ? handlePickNativeArchive : undefined
                  }
                  onCreateSample={handleCreateSample}
                  onUploadAssets={handleUploadAssets}
                  onUploadSource={handleUploadSource}
                  busyAction={busyAction}
                />
              ) : null}
              {section === 'analyzer' ? (
                <IpaAnalyzerView
                  project={activeProject}
                  onNavigate={setSection}
                  onReanalyze={handleReanalyze}
                  busyAction={busyAction}
                />
              ) : null}
              {section === 'inspector' ? (
                <AppInspectorView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'architecture' ? (
                <ArchitectureView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'compatibility' ? (
                <CompatibilityView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'extractor' ? (
                <ResourceExtractorView
                  project={activeProject}
                  onNavigate={setSection}
                  onExtract={handleExtract}
                  busyAction={busyAction}
                />
              ) : null}
              {section === 'android-engine' ? (
                <AndroidEngineView
                  project={activeProject}
                  presets={presets}
                  toolchain={toolchain}
                  onSaveConfig={handleSaveAndroidConfig}
                  onGenerateProject={handleGenerateAndroid}
                  onSavePreset={handleSavePreset}
                  onNavigate={setSection}
                  busyAction={busyAction}
                />
              ) : null}
              {section === 'obb-builder' ? (
                <ObbBuilderView
                  project={activeProject}
                  onSaveConfig={handleSaveAndroidConfig}
                  onBuildObb={handleBuildObb}
                  onNavigate={setSection}
                  busyAction={busyAction}
                />
              ) : null}
              {section === 'build-manager' ? (
                <BuildManagerView
                  project={activeProject}
                  buildRunning={buildRunning}
                  onStartBuild={handleStartBuild}
                  onNavigate={setSection}
                />
              ) : null}
              {section === 'error-logs' ? (
                <ErrorLogsView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'reports' ? (
                <ReportsView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'output-manager' ? (
                <OutputManagerView project={activeProject} onNavigate={setSection} />
              ) : null}
              {section === 'settings' ? (
                <SettingsView
                  settings={settings}
                  presets={presets}
                  toolchain={toolchain}
                  onSaveSettings={handleSaveSettings}
                  onDeletePreset={handleDeletePreset}
                  onRefreshToolchain={handleRefreshToolchain}
                />
              ) : null}
            </>
          )}
        </main>
      </div>

      <OfflineIndicator />

      {/* Transient notification */}
      {toast ? (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-start gap-2.5 rounded-lg border px-4 py-3 text-xs shadow-lg ${
            toast.kind === 'error'
              ? 'border-[#EF4444]/40 bg-[#1B1316] text-[#FCA5A5]'
              : toast.kind === 'success'
                ? 'border-[#22C55E]/40 bg-[#101C16] text-[#BBF7D0]'
                : 'border-[#3B82F6]/40 bg-[#111926] text-[#BFDBFE]'
          }`}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-[#22C55E] shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span className="leading-relaxed">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="ml-2 text-current/70 hover:text-current"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
