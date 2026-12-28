export type ProjectStatus =
  | 'created'
  | 'imported'
  | 'analyzed'
  | 'extracted'
  | 'configured'
  | 'building'
  | 'partial_outputs_ready'
  | 'succeeded'
  | 'failed';

export type CompatLevel =
  | 'compatible'
  | 'migration_required'
  | 'unsupported'
  | 'missing_dependency';

export type ResourceCategory =
  | 'executable'
  | 'framework'
  | 'image'
  | 'audio'
  | 'video'
  | 'config'
  | 'localization'
  | 'font'
  | 'shader'
  | 'database'
  | 'interface'
  | 'other';

export interface MachOLoadDylib {
  name: string;
  command: 'LC_LOAD_DYLIB' | 'LC_LOAD_WEAK_DYLIB' | 'LC_REEXPORT_DYLIB' | 'LC_LAZY_LOAD_DYLIB';
  currentVersion: string;
  compatVersion: string;
  isSystem: boolean;
  frameworkName: string | null;
}

export interface MachOSectionInfo {
  segment: string;
  section: string;
  size: number;
}

export interface MachOArchSlice {
  cpuType: string;
  cpuSubtype: string;
  bitness: 32 | 64;
  endian: 'LE' | 'BE';
  fileType: string;
  offset: number;
  size: number;
  uuid: string | null;
  entryPointOffset: number | null;
  minOsVersion: string | null;
  sdkVersion: string | null;
  platform: string | null;
  encrypted: boolean;
  cryptId: number | null;
  hasCodeSignature: boolean;
  hasSwiftMetadata: boolean;
  hasObjcMetadata: boolean;
  rpaths: string[];
  loadDylibs: MachOLoadDylib[];
  segments: string[];
  sectionsCount: number;
  detectedLanguages: string[];
}

export interface MachOInspection {
  path: string;
  fileName: string;
  sizeBytes: number;
  isMachO: boolean;
  isUniversalFat: boolean;
  magicHex: string;
  error: string | null;
  slices: MachOArchSlice[];
  architectures: string[];
  androidNativeCompatible: false;
  androidNotice: string;
}

export interface ResourceEntry {
  id: string;
  archivePath: string;
  relativePath: string;
  fileName: string;
  extension: string;
  category: ResourceCategory;
  compressedBytes: number;
  uncompressedBytes: number;
  crc32: string;
  reusability: 'reusable' | 'convert_recommended' | 'rebuild_required' | 'ios_only';
  notes: string;
}

export interface LocalizationFileSummary {
  locale: string;
  archivePath: string;
  stringCount: number;
  androidLocale: string;
  sampleKeys: string[];
}

export interface FrameworkFinding {
  name: string;
  source: string;
  category:
    | 'ui'
    | 'graphics'
    | 'audio'
    | 'networking'
    | 'storage'
    | 'location'
    | 'media'
    | 'system'
    | 'security'
    | 'runtime'
    | 'third_party';
  level: CompatLevel;
  androidReplacement: string;
  effort: 'low' | 'medium' | 'high' | 'none';
  notes: string;
}

export interface PermissionMapping {
  iosKey: string;
  iosDescription: string;
  androidPermissions: string[];
  runtimeRequired: boolean;
  notes: string;
}

export interface CompatibilityReport {
  generatedAt: string;
  score: number;
  scoreMethodology: string;
  executableVerdict: string;
  drmEncrypted: boolean;
  hasSourceCode: boolean;
  summaryCounts: {
    compatible: number;
    migration_required: number;
    unsupported: number;
    missing_dependency: number;
  };
  domainBreakdown: {
    domain: string;
    level: CompatLevel;
    detail: string;
  }[];
  frameworks: FrameworkFinding[];
  permissions: PermissionMapping[];
  blockers: string[];
  recommendations: string[];
}

export interface IpaAnalysis {
  analyzedAt: string;
  ipaFileName: string;
  ipaSizeBytes: number;
  ipaSha256: string;
  totalEntries: number;
  totalUncompressedBytes: number;
  zipSlipRejectedCount: number;
  appBundleDir: string;
  infoPlistPath: string | null;
  infoPlistFormat: 'xml' | 'binary' | 'missing' | 'unknown';
  bundleId: string;
  appName: string;
  version: string;
  buildNumber: string;
  minIosVersion: string;
  deviceFamilies: string[];
  executableName: string | null;
  urlSchemes: string[];
  capabilities: string[];
  backgroundModes: string[];
  rawInfoPlist: Record<string, unknown>;
  mainExecutable: MachOInspection | null;
  embeddedBinaries: MachOInspection[];
  resourceCounts: Record<ResourceCategory, { count: number; bytes: number }>;
  resources: ResourceEntry[];
  localizations: LocalizationFileSummary[];
  iconCandidates: string[];
  compatibility: CompatibilityReport;
}

export interface AndroidBuildConfig {
  appName: string;
  packageId: string;
  versionName: string;
  versionCode: number;
  minSdk: number;
  targetSdk: number;
  compileSdk: number;
  abis: ('arm64-v8a' | 'armeabi-v7a')[];
  language: 'kotlin' | 'java';
  enableNdk: boolean;
  enableObb: boolean;
  obbCompression: 'store' | 'deflate';
  obbIncludeCategories: ResourceCategory[];
  obbMinFileSizeKb: number;
  permissions: string[];
  signingMode: 'debug' | 'release_custom';
  keystoreAlias: string;
  enableProguard: boolean;
  presetName: string;
  iconSourcePath: string | null;
}

export interface ExtractedResourceRecord {
  relativePath: string;
  category: ResourceCategory;
  sizeBytes: number;
  sha256: string;
  status: 'extracted' | 'converted' | 'skipped' | 'failed';
  outputPath: string;
  notes: string;
}

export interface ExtractionSummary {
  extractedAt: string;
  totalFiles: number;
  totalBytes: number;
  convertedLocalizationFiles: number;
  convertedPlistFiles: number;
  convertedImages: number;
  skippedIosOnly: number;
  failedCount: number;
  ffmpegAvailable: boolean;
  manifestPath: string;
  items: ExtractedResourceRecord[];
}

export interface ObbManifest {
  generatedAt: string;
  fileName: string;
  packageName: string;
  versionCode: number;
  sizeBytes: number;
  sha256: string;
  compression: 'store' | 'deflate';
  entryCount: number;
  uncompressedTotalBytes: number;
  verified: boolean;
  verificationNotes: string;
  loaderClass: string;
  expectedAndroidPath: string;
  entries: {
    path: string;
    sizeBytes: number;
    sha256: string;
  }[];
}

export interface BuildStageResult {
  index: number;
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'skipped_cache' | 'blocked_toolchain' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
  message: string;
  command: string | null;
  exitCode: number | null;
}

export interface BuildLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stageId: string;
  message: string;
}

export interface BuildRun {
  id: string;
  projectId: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'queued' | 'running' | 'partial_outputs_ready' | 'succeeded' | 'failed';
  cacheKey: string;
  incremental: boolean;
  stages: BuildStageResult[];
  logs: BuildLogEntry[];
  summary: string;
  emulatorTestReport: {
    executed: boolean;
    reason: string;
    connectedDevices: string[];
    installed: boolean;
    crashCount: number | null;
    logcatExcerpt: string[];
  };
}

export interface OutputArtifact {
  id: string;
  folder: 'APK' | 'OBB' | 'PROJECT' | 'REPORTS';
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  verified: boolean;
  createdAt: string;
  kind:
    | 'apk'
    | 'obb'
    | 'obb_manifest'
    | 'android_project_zip'
    | 'compatibility_report'
    | 'build_report'
    | 'pipeline_state'
    | 'extraction_manifest';
}

export interface ImportedSourcePackage {
  fileName: string;
  sizeBytes: number;
  sha256: string;
  importedAt: string;
  fileCount: number;
  detectedTypes: string[];
  relativeDir: string;
}

export interface ImportedExtraAsset {
  id: string;
  fileName: string;
  category: ResourceCategory;
  sizeBytes: number;
  sha256: string;
  importedAt: string;
}

export interface BuildPreset {
  id: string;
  name: string;
  description: string;
  config: Partial<AndroidBuildConfig>;
}

export interface ToolchainItem {
  id: string;
  name: string;
  binary: string;
  installed: boolean;
  path: string | null;
  version: string | null;
  requiredFor: string;
  category: 'core' | 'android' | 'native' | 'media';
}

export interface ToolchainStatus {
  probedAt: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  diskFreeHuman: string;
  envVars: {
    ANDROID_HOME: string | null;
    ANDROID_SDK_ROOT: string | null;
    JAVA_HOME: string | null;
    NDK_HOME: string | null;
  };
  canAnalyzeIpa: boolean;
  canExtractResources: boolean;
  canGenerateAndroidProject: boolean;
  canBuildObb: boolean;
  canCompileApk: boolean;
  canSignApk: boolean;
  canRunEmulatorTests: boolean;
  items: ToolchainItem[];
}

export interface StudioSettings {
  customAndroidSdkPath: string;
  customJavaHomePath: string;
  customNdkPath: string;
  defaultMinSdk: number;
  defaultTargetSdk: number;
  defaultCompileSdk: number;
  enableBuildCache: boolean;
  maxUploadSizeMb: number;
  rejectFairPlayEncrypted: boolean;
}

export interface PortingProject {
  id: string;
  name: string;
  description: string;
  ownerAuthorizationConfirmed: boolean;
  createdAt: string;
  updatedAt: string;
  status: ProjectStatus;
  ipaFile: {
    fileName: string;
    sizeBytes: number;
    sha256: string;
    uploadedAt: string;
    isSyntheticSample: boolean;
  } | null;
  extraAssets: ImportedExtraAsset[];
  sourcePackage: ImportedSourcePackage | null;
  analysis: IpaAnalysis | null;
  extraction: ExtractionSummary | null;
  androidConfig: AndroidBuildConfig;
  obbManifest: ObbManifest | null;
  buildCache: Record<string, string>;
  builds: BuildRun[];
  artifacts: OutputArtifact[];
  lastError: string | null;
}

export interface StudioDatabase {
  settings: StudioSettings;
  presets: BuildPreset[];
  projects: PortingProject[];
}
