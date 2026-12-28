import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileArchive,
  FileCode2,
  FolderArchive,
  Microscope,
  RefreshCw,
  SearchCode,
  ShieldAlert,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { formatBytes, formatDateTime } from '../lib/api.ts';
import type {
  NavSection,
  PortingProject,
  ResourceCategory,
} from '../types/studio.ts';
import { CompatStatusText, EmptyState, SectionHeader } from './StatusText.tsx';

const ALL_CATEGORIES: { id: ResourceCategory; label: string }[] = [
  { id: 'image', label: 'Images & Textures' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'config', label: 'Config / JSON / XML' },
  { id: 'localization', label: 'Localization' },
  { id: 'font', label: 'Fonts' },
  { id: 'database', label: 'Databases' },
  { id: 'shader', label: 'Shaders' },
  { id: 'other', label: 'Other Assets' },
  { id: 'executable', label: 'Executables' },
  { id: 'framework', label: 'Frameworks' },
  { id: 'interface', label: 'NIB / Storyboards' },
];

export function IpaImporterView({
  project,
  onNavigate,
  onUploadIpa,
  onPickNativeArchive,
  onCreateSample,
  onUploadAssets,
  onUploadSource,
  busyAction,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
  onUploadIpa: (file: File) => Promise<void>;
  onPickNativeArchive?: () => Promise<void>;
  onCreateSample: () => Promise<void>;
  onUploadAssets: (files: File[]) => Promise<void>;
  onUploadSource: (file: File) => Promise<void>;
  busyAction: string | null;
}) {
  const ipaInputRef = useRef<HTMLInputElement>(null);
  const assetInputRef = useRef<HTMLInputElement>(null);
  const sourceInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  if (!project) {
    return (
      <div className="space-y-6">
        <SectionHeader title="IPA File Importer" />
        <EmptyState
          title="Select or create a project first"
          description="IPA files, authorized assets, and source archives are stored inside an isolated project workspace."
          actionLabel="Create Project"
          onAction={() => onNavigate('new-project')}
          icon={<Upload className="h-10 w-10" />}
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <SectionHeader
        title="IPA File Importer"
        description="Open authorized .ipa or .zip packages of any size (including 10 GB+ ZIP64) using zero-copy random-access inspection, or attach extra assets and source code."
        actions={
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void onCreateSample()}
            className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] hover:border-[#3A4660] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
          >
            <FileArchive className="h-4 w-4" />
            {busyAction === 'sample' ? 'Creating Sample…' : 'Create Test Sample IPA'}
          </button>
        }
      />

      {/* Primary IPA Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const file = e.dataTransfer.files?.[0];
          if (file) void onUploadIpa(file);
        }}
        className={`rounded-lg border border-dashed p-10 text-center transition-colors ${
          dragActive
            ? 'border-[#3B82F6] bg-[#3B82F6]/10'
            : 'border-[#2A3347] bg-[#11151E]'
        }`}
      >
        <Upload className="mx-auto h-9 w-9 text-[#6E7A90]" />
        <h2 className="mt-4 text-base font-semibold text-[#E6EBF5]">
          Drop authorized .ipa package here
        </h2>
        <p className="mt-1.5 text-sm text-[#9AA5B8]">
          Automatically validates archive headers, parses Info.plist, inspects Mach-O binaries, and computes compatibility findings.
        </p>
        <input
          ref={ipaInputRef}
          type="file"
          accept=".ipa,.zip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void onUploadIpa(file);
            e.target.value = '';
          }}
        />
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              if (onPickNativeArchive) {
                void onPickNativeArchive();
              } else {
                ipaInputRef.current?.click();
              }
            }}
            className="rounded-md bg-[#3B82F6] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap"
          >
            {busyAction === 'ipa' ? 'Opening & Analyzing…' : 'Select .ipa / .zip File'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void onCreateSample()}
            className="rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2.5 text-sm font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
          >
            Generate Authorized Sample IPA
          </button>
        </div>
        <p className="mt-3 text-xs text-[#6E7A90]">
          The sample generator builds a real spec-compliant .ipa archive on disk containing an ARM64 Mach-O header, Info.plist, PNG textures, WAV audio, Metal stub, and multi-locale .strings files.
        </p>
      </div>

      {/* Current Imported IPA Record */}
      {project.ipaFile ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-[#22C55E]">
                <CheckCircle2 className="h-4 w-4" />
                Active IPA Package
                {project.ipaFile.isSyntheticSample ? (
                  <span className="text-[#9AA5B8]">· Authorized Sample</span>
                ) : null}
              </div>
              <h3 className="mt-1.5 text-base font-semibold text-[#E6EBF5]">{project.ipaFile.fileName}</h3>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-[#9AA5B8] tabular-nums">
                <span>{formatBytes(project.ipaFile.sizeBytes)}</span>
                <span aria-hidden="true">·</span>
                <span>Uploaded {formatDateTime(project.ipaFile.uploadedAt)}</span>
                <span aria-hidden="true">·</span>
                <span className="truncate max-w-xs" title={project.ipaFile.sha256}>
                  SHA-256: {project.ipaFile.sha256.slice(0, 20)}…
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analyzer')}
              className="rounded-md bg-[#1D2536] px-4 py-2 text-xs font-medium text-white hover:bg-[#27324A] whitespace-nowrap"
            >
              Inspect Analysis
            </button>
          </div>
        </section>
      ) : null}

      {/* Supplementary Assets + Source Code Import */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#E6EBF5]">Authorized Application Resources</h3>
            <p className="mt-1 text-xs text-[#9AA5B8] leading-relaxed">
              Attach extra textures, audio clips, videos, JSON/XML configs, fonts, or localization files to include during extraction and OBB packaging.
            </p>
            {project.extraAssets.length > 0 ? (
              <ul className="mt-4 divide-y divide-[#222938] rounded-md border border-[#222938] bg-[#0B0E14]">
                {project.extraAssets.map((a) => (
                  <li key={a.id} className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="truncate font-medium text-[#E6EBF5]">{a.fileName}</span>
                    <span className="ml-3 shrink-0 font-mono text-[#6E7A90] tabular-nums">
                      {a.category} · {formatBytes(a.sizeBytes)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div>
            <input
              ref={assetInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) void onUploadAssets(files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => assetInputRef.current?.click()}
              className="rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-xs font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
            >
              {busyAction === 'assets' ? 'Uploading…' : 'Upload Additional Assets'}
            </button>
          </div>
        </section>

        <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#E6EBF5]">Authorized Source Code Archive (.zip)</h3>
            <p className="mt-1 text-xs text-[#9AA5B8] leading-relaxed">
              Attach Kotlin, Java, C/C++, CMake, or cross-platform source code to bundle into the generated Android project and improve rebuild readiness.
            </p>
            {project.sourcePackage ? (
              <div className="mt-4 rounded-md border border-[#222938] bg-[#0B0E14] p-3 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-medium text-[#22C55E]">
                  <FileCode2 className="h-3.5 w-3.5" />
                  {project.sourcePackage.fileName}
                </div>
                <div className="font-mono text-[#9AA5B8] tabular-nums">
                  {project.sourcePackage.fileCount} files · {formatBytes(project.sourcePackage.sizeBytes)}
                </div>
                {project.sourcePackage.detectedTypes.length > 0 ? (
                  <div className="text-[#6E7A90]">
                    Types: {project.sourcePackage.detectedTypes.join(', ')}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <div>
            <input
              ref={sourceInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onUploadSource(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => sourceInputRef.current?.click()}
              className="rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-xs font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
            >
              {busyAction === 'source' ? 'Extracting Source…' : 'Upload Source ZIP'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

export function IpaAnalyzerView({
  project,
  onNavigate,
  onReanalyze,
  busyAction,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
  onReanalyze: () => Promise<void>;
  busyAction: string | null;
}) {
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | ResourceCategory>('all');

  if (!project?.analysis) {
    return (
      <div className="space-y-6">
        <SectionHeader title="IPA Analyzer" />
        <EmptyState
          title="No IPA analysis available"
          description="Import an .ipa archive or generate an authorized sample package to inspect its ZIP structure, Payload bundle, and resource inventory."
          actionLabel="Go to IPA Importer"
          onAction={() => onNavigate('importer')}
          icon={<SearchCode className="h-10 w-10" />}
        />
      </div>
    );
  }

  const a = project.analysis;
  const filtered = a.resources.filter((r) => {
    if (catFilter !== 'all' && r.category !== catFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || r.relativePath.toLowerCase().includes(q) || r.notes.toLowerCase().includes(q);
  });

  const nonEmptyCategories = ALL_CATEGORIES.filter((c) => (a.resourceCounts[c.id]?.count ?? 0) > 0);

  return (
    <div className="space-y-6">
      <SectionHeader
        title="IPA Analyzer"
        description={`Archive inspection for ${a.ipaFileName} (${a.appBundleDir || 'No Payload/*.app found'}).`}
        actions={
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void onReanalyze()}
            className="inline-flex items-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-4 py-2 text-sm font-medium text-[#E6EBF5] hover:bg-[#1C2332] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${busyAction === 'analyze' ? 'animate-spin' : ''}`} />
            Re-run Analysis
          </button>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
          <div className="text-xs text-[#9AA5B8]">Archive Entries</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-[#E6EBF5] tabular-nums">
            {a.totalEntries}
          </div>
          <div className="mt-0.5 text-xs text-[#6E7A90]">
            {a.zipSlipRejectedCount} unsafe paths blocked
          </div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
          <div className="text-xs text-[#9AA5B8]">Uncompressed Size</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-[#E6EBF5] tabular-nums">
            {formatBytes(a.totalUncompressedBytes)}
          </div>
          <div className="mt-0.5 text-xs text-[#6E7A90] tabular-nums">
            IPA: {formatBytes(a.ipaSizeBytes)}
          </div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
          <div className="text-xs text-[#9AA5B8]">Info.plist Format</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-[#E6EBF5]">
            {a.infoPlistFormat.toUpperCase()}
          </div>
          <div className="mt-0.5 text-xs text-[#6E7A90] truncate">{a.bundleId}</div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
          <div className="text-xs text-[#9AA5B8]">Architectures</div>
          <div className="mt-1.5 font-mono text-base font-semibold text-[#E6EBF5] truncate">
            {a.mainExecutable?.architectures.join(', ') || 'None detected'}
          </div>
          <div className="mt-0.5 text-xs text-[#F59E0B]">Rebuild required for Android</div>
        </div>
      </div>

      {/* Category summary table */}
      <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
        <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
          Inventory by Category
        </div>
        <div className="grid grid-cols-2 divide-y divide-[#222938] sm:grid-cols-3 lg:grid-cols-4 sm:divide-x">
          {nonEmptyCategories.map((cat) => {
            const info = a.resourceCounts[cat.id];
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCatFilter(catFilter === cat.id ? 'all' : cat.id)}
                className={`px-4 py-3 text-left transition-colors hover:bg-[#161B26] ${
                  catFilter === cat.id ? 'bg-[#1D2536]' : ''
                }`}
              >
                <div className="text-xs font-medium text-[#E6EBF5]">{cat.label}</div>
                <div className="mt-1 font-mono text-xs text-[#9AA5B8] tabular-nums">
                  {info.count} files · {formatBytes(info.bytes)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Searchable Entry List */}
      <div className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter archive entries by path or note…"
            className="w-full sm:max-w-md rounded-md border border-[#2A3347] bg-[#11151E] px-3.5 py-2 text-sm text-[#E6EBF5] placeholder-[#6E7A90] focus:border-[#3B82F6] focus:outline-none"
          />
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value as 'all' | ResourceCategory)}
            className="rounded-md border border-[#2A3347] bg-[#11151E] px-3 py-2 text-sm text-[#E6EBF5] focus:border-[#3B82F6] focus:outline-none"
          >
            <option value="all">All categories ({a.resources.length})</option>
            {nonEmptyCategories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} ({a.resourceCounts[c.id].count})
              </option>
            ))}
          </select>
        </div>

        <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#161B26] border-b border-[#222938] text-[#9AA5B8]">
                <tr>
                  <th className="px-4 py-2.5">Path</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5">Reusability</th>
                  <th className="px-3 py-2.5 text-right">Size</th>
                  <th className="px-3 py-2.5">CRC32</th>
                  <th className="px-4 py-2.5">Porting Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {filtered.slice(0, 300).map((r) => (
                  <tr key={r.id} className="hover:bg-[#161B26]">
                    <td className="px-4 py-2.5 font-mono text-[#E6EBF5] break-all max-w-sm">
                      {r.relativePath}
                    </td>
                    <td className="px-3 py-2.5 text-[#9AA5B8] capitalize whitespace-nowrap">
                      {r.category}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {r.reusability === 'reusable' ? (
                        <span className="text-[#22C55E]">Reusable</span>
                      ) : r.reusability === 'convert_recommended' ? (
                        <span className="text-[#F59E0B]">Convert</span>
                      ) : r.reusability === 'rebuild_required' ? (
                        <span className="text-[#FB923C]">Rebuild</span>
                      ) : (
                        <span className="text-[#EF4444]">iOS Only</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                      {formatBytes(r.uncompressedBytes)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[#6E7A90] tabular-nums whitespace-nowrap">
                      {r.crc32}
                    </td>
                    <td className="px-4 py-2.5 text-[#9AA5B8]">{r.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AppInspectorView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  if (!project?.analysis) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Application Inspector" />
        <EmptyState
          title="No application metadata parsed"
          description="Import an IPA file to inspect its Info.plist keys, permissions, URL schemes, device capabilities, and localization tables."
          actionLabel="Import IPA"
          onAction={() => onNavigate('importer')}
          icon={<Microscope className="h-10 w-10" />}
        />
      </div>
    );
  }

  const a = project.analysis;
  const rawEntries = Object.entries(a.rawInfoPlist);

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Application Inspector"
        description={`Parsed metadata from ${a.infoPlistPath ?? 'Info.plist'} (${a.infoPlistFormat} property list).`}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
            Core Identity & Platform
          </div>
          <dl className="divide-y divide-[#222938] text-sm">
            {[
              ['Application Name', a.appName],
              ['Bundle Identifier', a.bundleId],
              ['Short Version', a.version],
              ['Build Number', a.buildNumber],
              ['Minimum iOS Version', a.minIosVersion],
              ['Main Executable', a.executableName ?? 'Not declared'],
              ['Device Families', a.deviceFamilies.join(', ') || 'Not specified'],
              ['URL Schemes', a.urlSchemes.join(', ') || 'None'],
              ['Required Capabilities', a.capabilities.join(', ') || 'None'],
              ['Background Modes', a.backgroundModes.join(', ') || 'None'],
            ].map(([label, value]) => (
              <div key={label} className="grid grid-cols-2 gap-4 px-5 py-2.5">
                <dt className="text-xs text-[#9AA5B8]">{label}</dt>
                <dd className="font-mono text-xs text-[#E6EBF5] break-all">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
            Localization Tables (.lproj)
          </div>
          {a.localizations.length === 0 ? (
            <div className="px-5 py-8 text-xs text-[#6E7A90]">
              No parsed .strings localization files detected inside this IPA.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                <tr>
                  <th className="px-4 py-2">iOS Locale</th>
                  <th className="px-4 py-2">Android Resource Dir</th>
                  <th className="px-4 py-2 text-right">Strings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {a.localizations.map((loc) => (
                  <tr key={loc.archivePath}>
                    <td className="px-4 py-2.5 font-mono text-[#E6EBF5]">{loc.locale}.lproj</td>
                    <td className="px-4 py-2.5 font-mono text-[#60A5FA]">{loc.androidLocale}/strings.xml</td>
                    <td className="px-4 py-2.5 text-right font-mono text-[#E6EBF5] tabular-nums">
                      {loc.stringCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {/* Raw Info.plist Dump */}
      <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
        <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
          Parsed Info.plist Keys ({rawEntries.length})
        </div>
        <div className="max-h-[380px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
              <tr>
                <th className="px-5 py-2.5">Key</th>
                <th className="px-5 py-2.5">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222938]">
              {rawEntries.map(([k, v]) => (
                <tr key={k}>
                  <td className="px-5 py-2 font-mono text-[#9AA5B8] align-top whitespace-nowrap">
                    {k}
                  </td>
                  <td className="px-5 py-2 font-mono text-[#E6EBF5] break-all whitespace-pre-wrap">
                    {typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function ArchitectureView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  if (!project?.analysis) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Architecture Analyzer" />
        <EmptyState
          title="No binary inspection data"
          description="Import an IPA file to parse its Mach-O headers, CPU architectures, load commands, segments, and dynamic library links."
          actionLabel="Import IPA"
          onAction={() => onNavigate('importer')}
          icon={<Cpu className="h-10 w-10" />}
        />
      </div>
    );
  }

  const exec = project.analysis.mainExecutable;
  const allBins = [exec, ...project.analysis.embeddedBinaries].filter((b): b is NonNullable<typeof b> => Boolean(b));

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Architecture Analyzer"
        description="Binary Mach-O header and dynamic-linker inspection. iOS Darwin Mach-O binaries are never Android-executable and require ELF64 rebuilding from authorized source code."
      />

      {/* Explicit Honesty Notice */}
      <div className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-4 flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-[#F59E0B] shrink-0 mt-0.5" />
        <div className="text-sm text-[#FDE68A] leading-relaxed">
          <strong className="font-semibold text-white">Not Android-Executable: </strong>
          {exec?.androidNotice ??
            'Mach-O executables target Darwin/iOS kernels and Apple system frameworks. Android requires ELF64 (arm64-v8a) or ELF32 (armeabi-v7a) binaries built against Bionic libc and ART.'}
        </div>
      </div>

      {allBins.length === 0 ? (
        <EmptyState
          title="No Mach-O binaries found"
          description="No executable matching CFBundleExecutable or embedded .dylib/.framework binary was detected."
          icon={<Cpu className="h-10 w-10" />}
        />
      ) : (
        allBins.map((bin) => (
          <section key={bin.path} className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
            <div className="flex flex-col gap-2 border-b border-[#222938] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-[#E6EBF5] font-mono">{bin.fileName}</h2>
                <p className="mt-0.5 text-xs text-[#6E7A90] font-mono break-all">
                  {bin.path} · Magic {bin.magicHex} · {formatBytes(bin.sizeBytes)}
                  {bin.isUniversalFat ? ' · Universal FAT Binary' : ''}
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap">
                <XCircle className="h-3.5 w-3.5" />
                Android Native Incompatible
              </span>
            </div>

            {bin.error ? (
              <div className="px-5 py-4 text-xs text-[#FCA5A5]">{bin.error}</div>
            ) : (
              bin.slices.map((slice, idx) => (
                <div key={`${bin.path}-${idx}`} className="border-t border-[#222938] first:border-t-0">
                  <div className="grid grid-cols-2 gap-4 px-5 py-4 sm:grid-cols-3 lg:grid-cols-6 bg-[#161B26]/50 text-xs">
                    <div>
                      <div className="text-[#6E7A90]">Architecture</div>
                      <div className="mt-1 font-mono font-medium text-[#E6EBF5]">
                        {slice.cpuType} ({slice.bitness}-bit {slice.endian})
                      </div>
                    </div>
                    <div>
                      <div className="text-[#6E7A90]">File Type</div>
                      <div className="mt-1 font-mono text-[#E6EBF5]">{slice.fileType}</div>
                    </div>
                    <div>
                      <div className="text-[#6E7A90]">Min OS / SDK</div>
                      <div className="mt-1 font-mono text-[#E6EBF5]">
                        {slice.platform ?? 'iOS'} {slice.minOsVersion ?? '—'} / {slice.sdkVersion ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#6E7A90]">Languages</div>
                      <div className="mt-1 text-[#E6EBF5]">{slice.detectedLanguages.join(', ')}</div>
                    </div>
                    <div>
                      <div className="text-[#6E7A90]">FairPlay Encryption</div>
                      <div
                        className={`mt-1 font-medium ${
                          slice.encrypted ? 'text-[#EF4444]' : 'text-[#22C55E]'
                        }`}
                      >
                        {slice.encrypted ? `Encrypted (cryptid=${slice.cryptId})` : 'Unencrypted'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#6E7A90]">Code Signature</div>
                      <div className="mt-1 text-[#E6EBF5]">
                        {slice.hasCodeSignature ? 'LC_CODE_SIGNATURE' : 'Not signed'}
                      </div>
                    </div>
                  </div>

                  {slice.segments.length > 0 ? (
                    <div className="border-t border-[#222938] px-5 py-3 text-xs text-[#9AA5B8]">
                      <span className="text-[#6E7A90]">Segments: </span>
                      <span className="font-mono text-[#E6EBF5]">{slice.segments.join(', ')}</span>
                      <span className="mx-2 text-[#4B5568]">·</span>
                      <span className="text-[#6E7A90]">Sections: </span>
                      <span className="font-mono text-[#E6EBF5] tabular-nums">{slice.sectionsCount}</span>
                      {slice.uuid ? (
                        <>
                          <span className="mx-2 text-[#4B5568]">·</span>
                          <span className="text-[#6E7A90]">UUID: </span>
                          <span className="font-mono text-[#E6EBF5]">{slice.uuid}</span>
                        </>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="border-t border-[#222938] overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0B0E14] text-[#9AA5B8] border-b border-[#222938]">
                        <tr>
                          <th className="px-5 py-2">Linked Library / Framework</th>
                          <th className="px-4 py-2">Load Command</th>
                          <th className="px-4 py-2">Current Ver</th>
                          <th className="px-4 py-2">Scope</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#222938]">
                        {slice.loadDylibs.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-5 py-3 text-[#6E7A90]">
                              No LC_LOAD_DYLIB entries recorded in this slice.
                            </td>
                          </tr>
                        ) : (
                          slice.loadDylibs.map((d) => (
                            <tr key={`${d.command}-${d.name}`} className="hover:bg-[#161B26]">
                              <td className="px-5 py-2 font-mono text-[#E6EBF5] break-all">{d.name}</td>
                              <td className="px-4 py-2 font-mono text-[#9AA5B8] whitespace-nowrap">
                                {d.command}
                              </td>
                              <td className="px-4 py-2 font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                                {d.currentVersion}
                              </td>
                              <td className="px-4 py-2 text-[#9AA5B8] whitespace-nowrap">
                                {d.isSystem ? 'Apple System' : 'Embedded / 3rd Party'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))
            )}
          </section>
        ))
      )}
    </div>
  );
}

export function CompatibilityView({
  project,
  onNavigate,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
}) {
  if (!project?.analysis) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Framework Compatibility Checker" />
        <EmptyState
          title="No compatibility report yet"
          description="Analyze an imported IPA to evaluate iOS-only frameworks, native architectures, permissions, graphics pipelines, and Android replacements."
          actionLabel="Import IPA"
          onAction={() => onNavigate('importer')}
          icon={<ShieldCheck className="h-10 w-10" />}
        />
      </div>
    );
  }

  const c = project.analysis.compatibility;

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Framework Compatibility Checker"
        description={c.executableVerdict}
      />

      {/* Deterministic Score Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5 lg:col-span-2">
          <div className="text-xs font-medium text-[#9AA5B8]">Portability Score (Computed)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold text-[#E6EBF5] tabular-nums">
              {c.score}
            </span>
            <span className="text-sm text-[#6E7A90]">/ 100</span>
          </div>
          <p className="mt-2 text-xs text-[#6E7A90] leading-relaxed">{c.scoreMethodology}</p>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5 flex flex-col justify-center">
          <div className="text-xs text-[#9AA5B8]">Compatible</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#22C55E] tabular-nums">
            {c.summaryCounts.compatible}
          </div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5 flex flex-col justify-center">
          <div className="text-xs text-[#9AA5B8]">Migration Needed</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#F59E0B] tabular-nums">
            {c.summaryCounts.migration_required + c.summaryCounts.missing_dependency}
          </div>
        </div>
        <div className="rounded-lg border border-[#222938] bg-[#11151E] p-5 flex flex-col justify-center">
          <div className="text-xs text-[#9AA5B8]">Unsupported</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#EF4444] tabular-nums">
            {c.summaryCounts.unsupported}
          </div>
        </div>
      </div>

      {/* Blockers & Recommendations */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#E6EBF5]">
            <ShieldAlert className="h-4 w-4 text-[#EF4444]" />
            Identified Blockers ({c.blockers.length})
          </h2>
          {c.blockers.length === 0 ? (
            <p className="mt-3 text-xs text-[#9AA5B8]">No critical blockers detected.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-xs text-[#9AA5B8] leading-relaxed list-disc pl-4">
              {c.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#E6EBF5]">
            <CheckCircle2 className="h-4 w-4 text-[#60A5FA]" />
            Recommended Migration Steps ({c.recommendations.length})
          </h2>
          <ul className="mt-3 space-y-2 text-xs text-[#9AA5B8] leading-relaxed list-disc pl-4">
            {c.recommendations.map((rec, i) => (
              <li key={i}>{rec}</li>
            ))}
          </ul>
        </section>
      </div>

      {/* Domain Breakdown */}
      <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
        <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
          Subsystem Assessment
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
            <tr>
              <th className="px-5 py-2.5">Domain</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-5 py-2.5">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#222938]">
            {c.domainBreakdown.map((d) => (
              <tr key={d.domain}>
                <td className="px-5 py-3 font-medium text-[#E6EBF5] whitespace-nowrap">{d.domain}</td>
                <td className="px-4 py-3 whitespace-nowrap">
                  <CompatStatusText level={d.level} />
                </td>
                <td className="px-5 py-3 text-[#9AA5B8]">{d.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Frameworks Table */}
      <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
        <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
          Framework & Library Mapping ({c.frameworks.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
              <tr>
                <th className="px-5 py-2.5">Framework</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Effort</th>
                <th className="px-4 py-2.5">Android Replacement</th>
                <th className="px-5 py-2.5">Migration Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222938]">
              {c.frameworks.map((fw) => (
                <tr key={`${fw.name}-${fw.source}`} className="hover:bg-[#161B26]">
                  <td className="px-5 py-3">
                    <div className="font-medium text-[#E6EBF5]">{fw.name}</div>
                    <div className="font-mono text-[11px] text-[#6E7A90]">{fw.category}</div>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <CompatStatusText level={fw.level} />
                  </td>
                  <td className="px-4 py-3 capitalize text-[#9AA5B8] whitespace-nowrap">{fw.effort}</td>
                  <td className="px-4 py-3 text-[#E6EBF5]">{fw.androidReplacement}</td>
                  <td className="px-5 py-3 text-[#9AA5B8]">{fw.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Permissions Mapping */}
      {c.permissions.length > 0 ? (
        <section className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
          <div className="border-b border-[#222938] px-5 py-3 text-sm font-semibold text-[#E6EBF5]">
            Mapped iOS Privacy Keys to Android Permissions
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                <tr>
                  <th className="px-5 py-2.5">Info.plist Key</th>
                  <th className="px-4 py-2.5">Android Permission(s)</th>
                  <th className="px-4 py-2.5">Runtime Dialog</th>
                  <th className="px-5 py-2.5">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222938]">
                {c.permissions.map((perm) => (
                  <tr key={perm.iosKey}>
                    <td className="px-5 py-3">
                      <div className="font-mono text-[#E6EBF5]">{perm.iosKey}</div>
                      <div className="mt-0.5 text-[#6E7A90]">{perm.iosDescription}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[#60A5FA]">
                      {perm.androidPermissions.join('\n')}
                    </td>
                    <td className="px-4 py-3 text-[#9AA5B8] whitespace-nowrap">
                      {perm.runtimeRequired ? 'Required (API 23+)' : 'Install-time / Prompt'}
                    </td>
                    <td className="px-5 py-3 text-[#9AA5B8]">{perm.notes}</td>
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

export function ResourceExtractorView({
  project,
  onNavigate,
  onExtract,
  busyAction,
}: {
  project: PortingProject | null;
  onNavigate: (s: NavSection) => void;
  onExtract: (categories?: ResourceCategory[]) => Promise<void>;
  busyAction: string | null;
}) {
  const [selected, setSelected] = useState<ResourceCategory[]>([
    'image',
    'audio',
    'video',
    'config',
    'localization',
    'font',
    'database',
    'shader',
    'other',
  ]);
  const [query, setQuery] = useState('');

  if (!project?.analysis) {
    return (
      <div className="space-y-6">
        <SectionHeader title="Resource Extractor" />
        <EmptyState
          title="No IPA loaded for extraction"
          description="Import and analyze an IPA package to batch-extract authorized resources, convert .strings to Android strings.xml, and convert .plist files to JSON."
          actionLabel="Import IPA"
          onAction={() => onNavigate('importer')}
          icon={<FolderArchive className="h-10 w-10" />}
        />
      </div>
    );
  }

  const toggleCat = (id: ResourceCategory) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  };

  const ext = project.extraction;
  const filteredItems = (ext?.items ?? []).filter((item) => {
    const q = query.trim().toLowerCase();
    return !q || item.relativePath.toLowerCase().includes(q) || item.notes.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Resource Extractor"
        description="Extract authorized application assets with zip-slip protection, SHA-256 checksums, Apple .strings -> Android strings.xml conversion, and plist -> JSON conversion."
        actions={
          <button
            type="button"
            disabled={busyAction !== null || selected.length === 0}
            onClick={() => void onExtract(selected)}
            className="inline-flex items-center gap-2 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap"
          >
            <FolderArchive className="h-4 w-4" />
            {busyAction === 'extract' ? 'Extracting…' : 'Extract Selected Categories'}
          </button>
        }
      />

      {/* Category Selection Grid */}
      <section className="rounded-lg border border-[#222938] bg-[#11151E] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-[#E6EBF5]">Batch Categories</h2>
          <button
            type="button"
            onClick={() => setSelected(ALL_CATEGORIES.map((c) => c.id))}
            className="text-xs font-medium text-[#60A5FA] hover:underline"
          >
            Select all
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {ALL_CATEGORIES.map((cat) => {
            const count = project.analysis!.resourceCounts[cat.id]?.count ?? 0;
            const checked = selected.includes(cat.id);
            return (
              <label
                key={cat.id}
                className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-xs cursor-pointer transition-colors ${
                  checked
                    ? 'border-[#3B82F6]/60 bg-[#3B82F6]/10 text-[#E6EBF5]'
                    : 'border-[#222938] bg-[#0B0E14] text-[#9AA5B8]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCat(cat.id)}
                    className="h-3.5 w-3.5 accent-[#3B82F6] shrink-0"
                  />
                  <span className="truncate">{cat.label}</span>
                </span>
                <span className="font-mono text-[#6E7A90] tabular-nums shrink-0">{count}</span>
              </label>
            );
          })}
        </div>
      </section>

      {ext ? (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
              <div className="text-xs text-[#9AA5B8]">Extracted Files</div>
              <div className="mt-1 font-mono text-xl font-semibold text-[#E6EBF5] tabular-nums">
                {ext.totalFiles}
              </div>
              <div className="text-xs text-[#6E7A90] tabular-nums">{formatBytes(ext.totalBytes)}</div>
            </div>
            <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
              <div className="text-xs text-[#9AA5B8]">Localizations</div>
              <div className="mt-1 font-mono text-xl font-semibold text-[#22C55E] tabular-nums">
                {ext.convertedLocalizationFiles}
              </div>
              <div className="text-xs text-[#6E7A90]">strings.xml tables</div>
            </div>
            <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
              <div className="text-xs text-[#9AA5B8]">Plist -&gt; JSON</div>
              <div className="mt-1 font-mono text-xl font-semibold text-[#60A5FA] tabular-nums">
                {ext.convertedPlistFiles}
              </div>
              <div className="text-xs text-[#6E7A90]">converted configs</div>
            </div>
            <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
              <div className="text-xs text-[#9AA5B8]">iOS-Only Skipped</div>
              <div className="mt-1 font-mono text-xl font-semibold text-[#F59E0B] tabular-nums">
                {ext.skippedIosOnly}
              </div>
              <div className="text-xs text-[#6E7A90]">binaries / nibs</div>
            </div>
            <div className="rounded-lg border border-[#222938] bg-[#11151E] p-4">
              <div className="text-xs text-[#9AA5B8]">FFmpeg Transcoder</div>
              <div className="mt-1 text-sm font-semibold text-[#E6EBF5]">
                {ext.ffmpegAvailable ? (
                  <span className="text-[#22C55E]">Available</span>
                ) : (
                  <span className="text-[#F59E0B]">Not Installed</span>
                )}
              </div>
              <div className="text-xs text-[#6E7A90]">
                {ext.ffmpegAvailable ? 'CAF/MOV transcoding active' : 'Raw copy only'}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter extracted manifest…"
              className="w-full sm:max-w-md rounded-md border border-[#2A3347] bg-[#11151E] px-3.5 py-2 text-sm text-[#E6EBF5] placeholder-[#6E7A90] focus:border-[#3B82F6] focus:outline-none"
            />
            <div className="rounded-lg border border-[#222938] bg-[#11151E] overflow-hidden">
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#222938] bg-[#161B26] text-[#9AA5B8]">
                    <tr>
                      <th className="px-4 py-2.5">Source Path</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5 text-right">Size</th>
                      <th className="px-3 py-2.5">SHA-256</th>
                      <th className="px-4 py-2.5">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222938]">
                    {filteredItems.map((item, idx) => (
                      <tr key={`${item.relativePath}-${idx}`} className="hover:bg-[#161B26]">
                        <td className="px-4 py-2.5 font-mono text-[#E6EBF5] break-all">
                          {item.relativePath}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap capitalize">
                          {item.status === 'converted' ? (
                            <span className="text-[#60A5FA]">Converted</span>
                          ) : item.status === 'extracted' ? (
                            <span className="text-[#22C55E]">Extracted</span>
                          ) : item.status === 'skipped' ? (
                            <span className="text-[#F59E0B]">Skipped</span>
                          ) : (
                            <span className="text-[#EF4444]">Failed</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[#9AA5B8] tabular-nums whitespace-nowrap">
                          {formatBytes(item.sizeBytes)}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[#6E7A90] whitespace-nowrap">
                          {item.sha256 ? `${item.sha256.slice(0, 14)}…` : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-[#9AA5B8]">{item.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
