export type {
  AndroidBuildConfig,
  BuildLogEntry,
  BuildPreset,
  BuildRun,
  BuildStageResult,
  CompatLevel,
  CompatibilityReport,
  ExtractedResourceRecord,
  ExtractionSummary,
  FrameworkFinding,
  ImportedExtraAsset,
  ImportedSourcePackage,
  IpaAnalysis,
  LocalizationFileSummary,
  MachOArchSlice,
  MachOInspection,
  MachOLoadDylib,
  ObbManifest,
  OutputArtifact,
  PermissionMapping,
  PortingProject,
  ProjectStatus,
  ResourceCategory,
  ResourceEntry,
  StudioDatabase,
  StudioSettings,
  ToolchainItem,
  ToolchainStatus,
} from '../../server/types.ts';

export type NavSection =
  | 'dashboard'
  | 'new-project'
  | 'importer'
  | 'analyzer'
  | 'inspector'
  | 'architecture'
  | 'compatibility'
  | 'extractor'
  | 'android-engine'
  | 'obb-builder'
  | 'build-manager'
  | 'error-logs'
  | 'reports'
  | 'output-manager'
  | 'history'
  | 'settings';
