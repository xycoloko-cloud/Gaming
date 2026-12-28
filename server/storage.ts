import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AndroidBuildConfig,
  BuildPreset,
  PortingProject,
  StudioDatabase,
  StudioSettings,
} from './types.ts';

export const DATA_ROOT = path.resolve(process.cwd(), 'data');
export const PROJECTS_ROOT = path.join(DATA_ROOT, 'projects');
const DB_FILE = path.join(DATA_ROOT, 'studio.json');

export const DEFAULT_SETTINGS: StudioSettings = {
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

export const DEFAULT_PRESETS: BuildPreset[] = [
  {
    id: 'preset-standard-app',
    name: 'Standard Android App',
    description: 'Kotlin + AndroidX app targeting Android 15 (API 35) with ARM64-v8a support.',
    config: {
      language: 'kotlin',
      minSdk: 24,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a'],
      enableNdk: false,
      enableObb: false,
      enableProguard: true,
      signingMode: 'debug',
      presetName: 'Standard Android App',
    },
  },
  {
    id: 'preset-game-obb',
    name: 'Game with OBB Expansion',
    description: 'ARM64-v8a + armeabi-v7a with NDK/CMake scaffold and uncompressed OBB data archive.',
    config: {
      language: 'kotlin',
      minSdk: 24,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a', 'armeabi-v7a'],
      enableNdk: true,
      enableObb: true,
      obbCompression: 'store',
      obbIncludeCategories: ['image', 'audio', 'video', 'shader', 'database', 'other'],
      obbMinFileSizeKb: 0,
      enableProguard: false,
      signingMode: 'debug',
      presetName: 'Game with OBB Expansion',
    },
  },
  {
    id: 'preset-ndk-native',
    name: 'Native C++ / NDK Rebuild',
    description: 'Configured for CMake native library rebuilding with Kotlin host wrapper.',
    config: {
      language: 'kotlin',
      minSdk: 26,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a'],
      enableNdk: true,
      enableObb: true,
      obbCompression: 'deflate',
      obbIncludeCategories: ['image', 'audio', 'video', 'shader', 'database'],
      obbMinFileSizeKb: 64,
      enableProguard: true,
      signingMode: 'release_custom',
      presetName: 'Native C++ / NDK Rebuild',
    },
  },
];

export function defaultAndroidConfig(settings: StudioSettings = DEFAULT_SETTINGS): AndroidBuildConfig {
  return {
    appName: 'PortedApp',
    packageId: 'com.example.portedapp',
    versionName: '1.0.0',
    versionCode: 1,
    minSdk: settings.defaultMinSdk,
    targetSdk: settings.defaultTargetSdk,
    compileSdk: settings.defaultCompileSdk,
    abis: ['arm64-v8a'],
    language: 'kotlin',
    enableNdk: false,
    enableObb: true,
    obbCompression: 'store',
    obbIncludeCategories: ['image', 'audio', 'video', 'shader', 'database', 'other'],
    obbMinFileSizeKb: 0,
    permissions: ['android.permission.INTERNET'],
    signingMode: 'debug',
    keystoreAlias: 'androiddebugkey',
    enableProguard: false,
    presetName: 'Standard Android App',
    iconSourcePath: null,
  };
}

function ensureBaseDirs(): void {
  fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
}

export function isValidId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

/**
 * Resolves a relative path safely inside a base directory, rejecting traversal or escapes.
 */
export function resolveSafePath(baseDir: string, relativeTarget: string): string {
  const resolvedBase = path.resolve(baseDir);
  const cleaned = relativeTarget.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(resolvedBase, cleaned);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path escapes allowed workspace: ${relativeTarget}`);
  }
  return resolved;
}

export function sanitizeArchiveEntryPath(entryName: string): string | null {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.includes('\0')) return null;
  if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) return null;
  const parts = normalized.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

export function getProjectDirs(projectId: string) {
  if (!isValidId(projectId)) {
    throw new Error('Invalid project identifier.');
  }
  const root = resolveSafePath(PROJECTS_ROOT, projectId);
  const outputRoot = path.join(root, 'IPA2APK_OUTPUT');
  return {
    root,
    uploads: path.join(root, 'uploads'),
    extraAssets: path.join(root, 'extra_assets'),
    source: path.join(root, 'source'),
    extracted: path.join(root, 'extracted'),
    outputRoot,
    apkDir: path.join(outputRoot, 'APK'),
    obbDir: path.join(outputRoot, 'OBB'),
    projectDir: path.join(outputRoot, 'PROJECT'),
    reportsDir: path.join(outputRoot, 'REPORTS'),
  };
}

export function ensureProjectDirs(projectId: string) {
  const dirs = getProjectDirs(projectId);
  for (const dir of Object.values(dirs)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dirs;
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function sha256Buffer(buffer: Buffer | string): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function loadDb(): StudioDatabase {
  ensureBaseDirs();
  if (!fs.existsSync(DB_FILE)) {
    const initial: StudioDatabase = {
      settings: { ...DEFAULT_SETTINGS },
      presets: [...DEFAULT_PRESETS],
      projects: [],
    };
    saveDb(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StudioDatabase>;
    return {
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      presets: Array.isArray(parsed.presets) && parsed.presets.length > 0 ? parsed.presets : [...DEFAULT_PRESETS],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
    };
  } catch {
    const fallback: StudioDatabase = {
      settings: { ...DEFAULT_SETTINGS },
      presets: [...DEFAULT_PRESETS],
      projects: [],
    };
    saveDb(fallback);
    return fallback;
  }
}

export function saveDb(db: StudioDatabase): void {
  ensureBaseDirs();
  const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

export function getProject(projectId: string): PortingProject | null {
  if (!isValidId(projectId)) return null;
  const db = loadDb();
  return db.projects.find((p) => p.id === projectId) ?? null;
}

export function updateProject(
  projectId: string,
  updater: (project: PortingProject) => PortingProject | void,
): PortingProject | null {
  const db = loadDb();
  const idx = db.projects.findIndex((p) => p.id === projectId);
  if (idx === -1) return null;
  const current = db.projects[idx];
  const result = updater(current);
  const next: PortingProject = result ?? current;
  next.updatedAt = new Date().toISOString();
  db.projects[idx] = next;
  saveDb(db);
  return next;
}

export function createProject(params: {
  name: string;
  description?: string;
  ownerAuthorizationConfirmed: boolean;
  presetId?: string;
}): PortingProject {
  const db = loadDb();
  const id = `proj_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  ensureProjectDirs(id);

  const baseConfig = defaultAndroidConfig(db.settings);
  const preset = params.presetId ? db.presets.find((p) => p.id === params.presetId) : undefined;
  const mergedConfig: AndroidBuildConfig = {
    ...baseConfig,
    ...(preset?.config ?? {}),
    appName: params.name.trim() || baseConfig.appName,
  };

  const now = new Date().toISOString();
  const project: PortingProject = {
    id,
    name: params.name.trim() || 'Untitled IPA Port',
    description: (params.description ?? '').trim(),
    ownerAuthorizationConfirmed: params.ownerAuthorizationConfirmed,
    createdAt: now,
    updatedAt: now,
    status: 'created',
    ipaFile: null,
    extraAssets: [],
    sourcePackage: null,
    analysis: null,
    extraction: null,
    androidConfig: mergedConfig,
    obbManifest: null,
    buildCache: {},
    builds: [],
    artifacts: [],
    lastError: null,
  };

  db.projects.unshift(project);
  saveDb(db);
  return project;
}

export function deleteProject(projectId: string): boolean {
  if (!isValidId(projectId)) return false;
  const db = loadDb();
  const idx = db.projects.findIndex((p) => p.id === projectId);
  if (idx === -1) return false;
  db.projects.splice(idx, 1);
  saveDb(db);
  const dirs = getProjectDirs(projectId);
  if (fs.existsSync(dirs.root)) {
    fs.rmSync(dirs.root, { recursive: true, force: true });
  }
  return true;
}

export function sanitizePackageSegment(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleaned) return 'app';
  return /^[0-9]/.test(cleaned) ? `a${cleaned}` : cleaned;
}

export function sanitizeAndroidPackageId(raw: string): string {
  const parts = raw
    .split('.')
    .map((p) => sanitizePackageSegment(p))
    .filter(Boolean);
  if (parts.length < 2) {
    return `com.ported.${parts[0] ?? 'app'}`;
  }
  return parts.join('.');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[idx]}`;
}
