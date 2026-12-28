import AdmZip from 'adm-zip';
import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import multer from 'multer';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { generateAndroidProject } from './server/engine/androidGenerator.ts';
import { isBuildRunning, startPipelineBuild } from './server/engine/buildEngine.ts';
import { analyzeIpaFile } from './server/engine/ipaAnalyzer.ts';
import { generateAndVerifyObb } from './server/engine/obbBuilder.ts';
import { extractProjectResources } from './server/engine/resourceExtractor.ts';
import { writeSyntheticSampleIpa } from './server/engine/testIpaFixture.ts';
import { probeToolchain } from './server/engine/toolchain.ts';
import {
  createProject,
  deleteProject,
  ensureProjectDirs,
  getProject,
  getProjectDirs,
  isValidId,
  loadDb,
  resolveSafePath,
  sanitizeAndroidPackageId,
  sanitizeArchiveEntryPath,
  saveDb,
  sha256File,
  updateProject,
} from './server/storage.ts';
import type {
  AndroidBuildConfig,
  BuildPreset,
  OutputArtifact,
  PortingProject,
  ResourceCategory,
  StudioSettings,
} from './server/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

function sanitizeUploadFileName(original: string, fallbackExt = '.bin'): string {
  const base = path.basename(original).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return `upload_${Date.now()}${fallbackExt}`;
  return base.slice(0, 120);
}

function createDiskStorage(subFolder: 'uploads' | 'extraAssets' | 'source') {
  return multer.diskStorage({
    destination: (req, _file, cb) => {
      try {
        const projectId = String(req.params.id ?? '');
        if (!isValidId(projectId)) return cb(new Error('Invalid project ID'), '');
        const dirs = ensureProjectDirs(projectId);
        cb(null, dirs[subFolder]);
      } catch (err) {
        cb(err instanceof Error ? err : new Error('Upload destination error'), '');
      }
    },
    filename: (_req, file, cb) => {
      cb(null, sanitizeUploadFileName(file.originalname));
    },
  });
}

function getUploadLimitBytes(): number {
  const db = loadDb();
  return Math.max(10, Math.min(2048, Number(db.settings.maxUploadSizeMb) || 512)) * 1024 * 1024;
}

const ipaUpload = multer({
  storage: createDiskStorage('uploads'),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
});

const assetUpload = multer({
  storage: createDiskStorage('extraAssets'),
  limits: { fileSize: 1 * 1024 * 1024 * 1024 },
});

const sourceUpload = multer({
  storage: createDiskStorage('source'),
  limits: { fileSize: 1 * 1024 * 1024 * 1024 },
});

function inferAssetCategory(fileName: string): ResourceCategory {
  const ext = path.extname(fileName).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif', '.astc', '.ktx', '.pvr'].includes(ext)) return 'image';
  if (['.mp3', '.ogg', '.wav', '.flac', '.aac', '.m4a', '.caf', '.aiff'].includes(ext)) return 'audio';
  if (['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext)) return 'video';
  if (['.json', '.xml', '.yaml', '.yml', '.plist', '.ini', '.csv', '.txt'].includes(ext)) return 'config';
  if (['.strings', '.stringsdict'].includes(ext)) return 'localization';
  if (['.ttf', '.otf', '.woff2'].includes(ext)) return 'font';
  if (['.glsl', '.vert', '.frag', '.spv', '.metal', '.metallib'].includes(ext)) return 'shader';
  if (['.db', '.sqlite', '.sqlite3'].includes(ext)) return 'database';
  return 'other';
}

function upsertArtifactOnProject(project: PortingProject, artifact: OutputArtifact) {
  project.artifacts = project.artifacts.filter((a) => a.relativePath !== artifact.relativePath);
  project.artifacts.push(artifact);
}

// =============================================================================
// Health & Environment / Toolchain
// =============================================================================

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'IPA2APK Studio Backend', timestamp: new Date().toISOString() });
});

app.get('/api/toolchain', (_req, res) => {
  const db = loadDb();
  const status = probeToolchain(db.settings);
  res.json(status);
});

// =============================================================================
// Settings & Presets
// =============================================================================

app.get('/api/settings', (_req, res) => {
  const db = loadDb();
  res.json({ settings: db.settings, presets: db.presets });
});

app.put('/api/settings', (req, res) => {
  const db = loadDb();
  const body = (req.body ?? {}) as Partial<StudioSettings>;
  db.settings = {
    customAndroidSdkPath:
      typeof body.customAndroidSdkPath === 'string'
        ? body.customAndroidSdkPath.trim()
        : db.settings.customAndroidSdkPath,
    customJavaHomePath:
      typeof body.customJavaHomePath === 'string'
        ? body.customJavaHomePath.trim()
        : db.settings.customJavaHomePath,
    customNdkPath:
      typeof body.customNdkPath === 'string' ? body.customNdkPath.trim() : db.settings.customNdkPath,
    defaultMinSdk: Math.max(21, Math.min(35, Number(body.defaultMinSdk) || db.settings.defaultMinSdk)),
    defaultTargetSdk: Math.max(
      24,
      Math.min(36, Number(body.defaultTargetSdk) || db.settings.defaultTargetSdk),
    ),
    defaultCompileSdk: Math.max(
      24,
      Math.min(36, Number(body.defaultCompileSdk) || db.settings.defaultCompileSdk),
    ),
    enableBuildCache:
      typeof body.enableBuildCache === 'boolean' ? body.enableBuildCache : db.settings.enableBuildCache,
    maxUploadSizeMb: Math.max(
      10,
      Math.min(2048, Number(body.maxUploadSizeMb) || db.settings.maxUploadSizeMb),
    ),
    rejectFairPlayEncrypted:
      typeof body.rejectFairPlayEncrypted === 'boolean'
        ? body.rejectFairPlayEncrypted
        : db.settings.rejectFairPlayEncrypted,
  };
  saveDb(db);
  res.json({ settings: db.settings, toolchain: probeToolchain(db.settings) });
});

app.post('/api/presets', (req, res) => {
  const db = loadDb();
  const body = (req.body ?? {}) as { name?: string; description?: string; config?: Partial<AndroidBuildConfig> };
  const name = (body.name ?? '').trim();
  if (!name) return res.status(400).json({ error: 'Preset name is required.' });
  const preset: BuildPreset = {
    id: `preset_${Date.now().toString(36)}`,
    name: name.slice(0, 80),
    description: (body.description ?? '').trim().slice(0, 240),
    config: body.config ?? {},
  };
  db.presets.push(preset);
  saveDb(db);
  res.status(201).json(preset);
});

app.delete('/api/presets/:presetId', (req, res) => {
  const db = loadDb();
  const before = db.presets.length;
  db.presets = db.presets.filter((p) => p.id !== req.params.presetId);
  if (db.presets.length === before) return res.status(404).json({ error: 'Preset not found.' });
  saveDb(db);
  res.json({ deleted: true });
});

// =============================================================================
// Projects CRUD
// =============================================================================

app.get('/api/projects', (_req, res) => {
  const db = loadDb();
  res.json({ projects: db.projects });
});

app.post('/api/projects', (req, res) => {
  const body = (req.body ?? {}) as {
    name?: string;
    description?: string;
    ownerAuthorizationConfirmed?: boolean;
    presetId?: string;
  };
  const name = (body.name ?? '').trim();
  if (!name) return res.status(400).json({ error: 'Project name is required.' });
  if (!body.ownerAuthorizationConfirmed) {
    return res.status(400).json({
      error: 'You must confirm ownership or authorization to port this application and its assets.',
    });
  }
  const project = createProject({
    name,
    description: body.description,
    ownerAuthorizationConfirmed: true,
    presetId: body.presetId,
  });
  res.status(201).json(project);
});

app.get('/api/projects/:id', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  res.json({ project, buildRunning: isBuildRunning(project.id) });
});

app.delete('/api/projects/:id', (req, res) => {
  if (isBuildRunning(req.params.id)) {
    return res.status(409).json({ error: 'Cannot delete a project while a build is actively running.' });
  }
  const ok = deleteProject(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Project not found.' });
  res.json({ deleted: true });
});

// =============================================================================
// IPA Import (Real Upload + Authorized Sample Generator)
// =============================================================================

app.post('/api/projects/:id/import-ipa', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  ipaUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || 'Upload failed.' });
    }
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No .ipa file received.' });

    const limitBytes = getUploadLimitBytes();
    if (file.size > limitBytes) {
      fs.rmSync(file.path, { force: true });
      return res.status(413).json({
        error: `File exceeds configured upload limit (${Math.round(limitBytes / (1024 * 1024))} MB).`,
      });
    }

    try {
      // Verify ZIP magic bytes (PK\x03\x04 or PK\x05\x06)
      const fd = fs.openSync(file.path, 'r');
      const sig = Buffer.alloc(4);
      fs.readSync(fd, sig, 0, 4, 0);
      fs.closeSync(fd);
      const isZip = sig[0] === 0x50 && sig[1] === 0x4b && (sig[2] === 0x03 || sig[2] === 0x05);
      if (!isZip) {
        fs.rmSync(file.path, { force: true });
        return res.status(400).json({
          error: 'Uploaded file is not a valid ZIP-based .ipa archive (missing PK archive header).',
        });
      }

      const sha256 = await sha256File(file.path);
      const analysis = await analyzeIpaFile(
        file.path,
        file.filename,
        file.size,
        Boolean(project.sourcePackage),
      );

      const updated = updateProject(project.id, (p) => {
        p.ipaFile = {
          fileName: file.filename,
          sizeBytes: file.size,
          sha256,
          uploadedAt: new Date().toISOString(),
          isSyntheticSample: false,
        };
        p.analysis = analysis;
        p.extraction = null;
        p.obbManifest = null;
        p.buildCache.analysisSha = sha256;
        p.status = 'analyzed';
        p.lastError = null;
        p.androidConfig.appName = analysis.appName || p.name;
        if (analysis.bundleId && analysis.bundleId !== 'unknown.bundle.id') {
          p.androidConfig.packageId = sanitizeAndroidPackageId(analysis.bundleId);
        }
        p.androidConfig.versionName = analysis.version || p.androidConfig.versionName;
        const parsedCode = Number.parseInt(analysis.buildNumber.replace(/[^0-9]/g, ''), 10);
        if (!Number.isNaN(parsedCode) && parsedCode > 0) {
          p.androidConfig.versionCode = parsedCode;
        }
        const mappedPerms = new Set<string>(['android.permission.INTERNET']);
        for (const perm of analysis.compatibility.permissions) {
          for (const ap of perm.androidPermissions) mappedPerms.add(ap);
        }
        p.androidConfig.permissions = [...mappedPerms];
      });

      res.json({ project: updated });
    } catch (err) {
      fs.rmSync(file.path, { force: true });
      const msg = err instanceof Error ? err.message : 'Failed to inspect uploaded IPA.';
      updateProject(project.id, (p) => {
        p.lastError = msg;
      });
      res.status(400).json({ error: msg });
    }
  });
});

app.post('/api/projects/:id/create-sample-ipa', async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  try {
    const dirs = ensureProjectDirs(project.id);
    const { filePath, fileName } = writeSyntheticSampleIpa(dirs.uploads, 'AstroGridSample');
    const stat = fs.statSync(filePath);
    const sha256 = await sha256File(filePath);
    const analysis = await analyzeIpaFile(
      filePath,
      fileName,
      stat.size,
      Boolean(project.sourcePackage),
    );

    const updated = updateProject(project.id, (p) => {
      p.ipaFile = {
        fileName,
        sizeBytes: stat.size,
        sha256,
        uploadedAt: new Date().toISOString(),
        isSyntheticSample: true,
      };
      p.analysis = analysis;
      p.extraction = null;
      p.obbManifest = null;
      p.buildCache.analysisSha = sha256;
      p.status = 'analyzed';
      p.lastError = null;
      p.androidConfig.appName = analysis.appName;
      p.androidConfig.packageId = sanitizeAndroidPackageId(analysis.bundleId);
      p.androidConfig.versionName = analysis.version;
      p.androidConfig.versionCode = 142;
      const mappedPerms = new Set<string>(['android.permission.INTERNET']);
      for (const perm of analysis.compatibility.permissions) {
        for (const ap of perm.androidPermissions) mappedPerms.add(ap);
      }
      p.androidConfig.permissions = [...mappedPerms];
    });

    res.json({ project: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create sample IPA.' });
  }
});

// Import additional authorized assets
app.post('/api/projects/:id/import-assets', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  assetUpload.array('files', 20)(req, res, async (uploadErr) => {
    if (uploadErr) return res.status(400).json({ error: uploadErr.message });
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (files.length === 0) return res.status(400).json({ error: 'No files uploaded.' });

    try {
      const added: {
        id: string;
        fileName: string;
        category: ResourceCategory;
        sizeBytes: number;
        sha256: string;
        importedAt: string;
      }[] = [];
      for (const f of files) {
        const sha = await sha256File(f.path);
        added.push({
          id: `asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: f.filename,
          category: inferAssetCategory(f.filename),
          sizeBytes: f.size,
          sha256: sha,
          importedAt: new Date().toISOString(),
        });
      }
      const updated = updateProject(project.id, (p) => {
        p.extraAssets.push(...added);
      });
      res.json({ project: updated, added });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to register assets.' });
    }
  });
});

// Import authorized source code ZIP archive
app.post('/api/projects/:id/import-source', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  sourceUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) return res.status(400).json({ error: uploadErr.message });
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No source .zip archive received.' });

    try {
      const dirs = getProjectDirs(project.id);
      const extractDir = path.join(dirs.source, 'extracted');
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.mkdirSync(extractDir, { recursive: true });

      const zip = new AdmZip(file.path);
      let fileCount = 0;
      const typeSet = new Set<string>();
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const safePath = sanitizeArchiveEntryPath(entry.entryName);
        if (!safePath) continue;
        const dest = resolveSafePath(extractDir, safePath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.getData());
        fileCount += 1;
        const ext = path.extname(safePath).toLowerCase();
        if (['.kt', '.java', '.cpp', '.cc', '.c', '.h', '.hpp', '.swift', '.m', '.mm', '.gradle', '.kts', '.cmake'].includes(ext)) {
          typeSet.add(ext);
        } else if (path.basename(safePath) === 'CMakeLists.txt') {
          typeSet.add('CMakeLists.txt');
        }
      }

      const sha = await sha256File(file.path);
      // Remove raw zip to avoid bloating project folder
      fs.rmSync(file.path, { force: true });

      // Re-run compatibility analysis with hasSourceCode=true
      let refreshedAnalysis = project.analysis;
      if (project.ipaFile) {
        const ipaPath = resolveSafePath(dirs.uploads, project.ipaFile.fileName);
        if (fs.existsSync(ipaPath)) {
          refreshedAnalysis = await analyzeIpaFile(ipaPath, project.ipaFile.fileName, project.ipaFile.sizeBytes, true);
        }
      }

      const updated = updateProject(project.id, (p) => {
        p.sourcePackage = {
          fileName: file.originalname,
          sizeBytes: file.size,
          sha256: sha,
          importedAt: new Date().toISOString(),
          fileCount,
          detectedTypes: [...typeSet].sort(),
          relativeDir: 'source/extracted',
        };
        p.analysis = refreshedAnalysis;
      });
      res.json({ project: updated });
    } catch (err) {
      fs.rmSync(file.path, { force: true });
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to extract source archive.' });
    }
  });
});

// =============================================================================
// Analysis, Extraction, Android Config, Project Gen, OBB Build
// =============================================================================

app.post('/api/projects/:id/analyze', async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  if (!project.ipaFile) return res.status(400).json({ error: 'No IPA imported for this project.' });

  try {
    const dirs = getProjectDirs(project.id);
    const ipaPath = resolveSafePath(dirs.uploads, project.ipaFile.fileName);
    const analysis = await analyzeIpaFile(
      ipaPath,
      project.ipaFile.fileName,
      project.ipaFile.sizeBytes,
      Boolean(project.sourcePackage),
    );
    const compatPath = path.join(dirs.reportsDir, 'compatibility_report.json');
    fs.mkdirSync(dirs.reportsDir, { recursive: true });
    fs.writeFileSync(compatPath, JSON.stringify(analysis.compatibility, null, 2), 'utf8');
    const cStat = fs.statSync(compatPath);
    const cSha = await sha256File(compatPath);

    const updated = updateProject(project.id, (p) => {
      p.analysis = analysis;
      p.status = 'analyzed';
      p.buildCache.analysisSha = project.ipaFile!.sha256;
      upsertArtifactOnProject(p, {
        id: `art_compat_${Date.now().toString(36)}`,
        folder: 'REPORTS',
        fileName: 'compatibility_report.json',
        relativePath: 'IPA2APK_OUTPUT/REPORTS/compatibility_report.json',
        sizeBytes: cStat.size,
        sha256: cSha,
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'compatibility_report',
      });
    });
    res.json({ project: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Analysis failed.' });
  }
});

app.post('/api/projects/:id/extract', async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  const body = (req.body ?? {}) as { categories?: ResourceCategory[] };

  try {
    const db = loadDb();
    const extraction = await extractProjectResources(project, db.settings, body.categories);
    const dirs = getProjectDirs(project.id);
    const mPath = path.join(dirs.reportsDir, 'extraction_manifest.json');
    const mStat = fs.statSync(mPath);
    const mSha = await sha256File(mPath);

    const updated = updateProject(project.id, (p) => {
      p.extraction = extraction;
      p.status = 'extracted';
      p.buildCache.extractKey = `${p.ipaFile?.sha256 ?? ''}:${p.extraAssets.length}`;
      upsertArtifactOnProject(p, {
        id: `art_ext_${Date.now().toString(36)}`,
        folder: 'REPORTS',
        fileName: 'extraction_manifest.json',
        relativePath: 'IPA2APK_OUTPUT/REPORTS/extraction_manifest.json',
        sizeBytes: mStat.size,
        sha256: mSha,
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'extraction_manifest',
      });
    });
    res.json({ project: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Resource extraction failed.' });
  }
});

app.put('/api/projects/:id/android-config', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  const body = (req.body ?? {}) as Partial<AndroidBuildConfig>;

  const updated = updateProject(project.id, (p) => {
    const next: AndroidBuildConfig = {
      ...p.androidConfig,
      ...body,
      packageId: sanitizeAndroidPackageId(body.packageId ?? p.androidConfig.packageId),
      versionCode: Math.max(1, Math.floor(Number(body.versionCode ?? p.androidConfig.versionCode) || 1)),
      minSdk: Math.max(21, Math.min(35, Number(body.minSdk ?? p.androidConfig.minSdk) || 24)),
      targetSdk: Math.max(24, Math.min(36, Number(body.targetSdk ?? p.androidConfig.targetSdk) || 35)),
      compileSdk: Math.max(24, Math.min(36, Number(body.compileSdk ?? p.androidConfig.compileSdk) || 35)),
      abis:
        Array.isArray(body.abis) && body.abis.length > 0
          ? body.abis.filter((a): a is 'arm64-v8a' | 'armeabi-v7a' =>
              a === 'arm64-v8a' || a === 'armeabi-v7a',
            )
          : p.androidConfig.abis,
      permissions: Array.isArray(body.permissions)
        ? [...new Set(body.permissions.map((s) => String(s).trim()).filter(Boolean))]
        : p.androidConfig.permissions,
    };
    p.androidConfig = next;
    if (p.status === 'analyzed' || p.status === 'extracted') {
      p.status = 'configured';
    }
  });
  res.json({ project: updated });
});

app.post('/api/projects/:id/generate-android-project', async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  try {
    const result = await generateAndroidProject(project);
    const updated = updateProject(project.id, (p) => {
      upsertArtifactOnProject(p, result.zipArtifact);
      p.status = 'configured';
    });
    res.json({ project: updated, filesCreated: result.filesCreated, artifact: result.zipArtifact });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Project generation failed.' });
  }
});

app.post('/api/projects/:id/build-obb', async (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  try {
    const result = await generateAndVerifyObb(project);
    const updated = updateProject(project.id, (p) => {
      p.obbManifest = result.manifest;
      upsertArtifactOnProject(p, result.obbArtifact);
      upsertArtifactOnProject(p, result.manifestArtifact);
    });
    res.json({ project: updated, manifest: result.manifest });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'OBB build failed.' });
  }
});

// =============================================================================
// 14-Stage Build Pipeline
// =============================================================================

app.post('/api/projects/:id/build', (req, res) => {
  const body = (req.body ?? {}) as { forceClean?: boolean };
  try {
    const run = startPipelineBuild(req.params.id, { forceClean: Boolean(body.forceClean) });
    res.status(202).json({ buildRun: run });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start build.' });
  }
});

// =============================================================================
// Verified Output Downloads
// =============================================================================

app.get('/api/projects/:id/artifacts/:artifactId/download', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  const artifact = project.artifacts.find((a) => a.id === req.params.artifactId);
  if (!artifact) return res.status(404).json({ error: 'Artifact not found.' });

  try {
    const dirs = getProjectDirs(project.id);
    const relInsideOutput = artifact.relativePath.replace(/^IPA2APK_OUTPUT\//, '');
    const fullPath = resolveSafePath(dirs.outputRoot, relInsideOutput);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return res.status(404).json({ error: 'Artifact file is no longer present on server disk.' });
    }
    res.download(fullPath, artifact.fileName);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid download path.' });
  }
});

// Read text artifact content for in-app preview (reports/logs)
app.get('/api/projects/:id/artifacts/:artifactId/content', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  const artifact = project.artifacts.find((a) => a.id === req.params.artifactId);
  if (!artifact) return res.status(404).json({ error: 'Artifact not found.' });

  if (!/\.(json|txt|xml|md|kt|java|kts|properties)$/i.test(artifact.fileName)) {
    return res.status(400).json({ error: 'Binary artifacts cannot be previewed as text.' });
  }
  try {
    const dirs = getProjectDirs(project.id);
    const relInsideOutput = artifact.relativePath.replace(/^IPA2APK_OUTPUT\//, '');
    const fullPath = resolveSafePath(dirs.outputRoot, relInsideOutput);
    if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Artifact file missing.' });
    const text = fs.readFileSync(fullPath, 'utf8');
    res.json({ fileName: artifact.fileName, content: text.slice(0, 200000) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read artifact.' });
  }
});

// Preview generated Android project file tree
app.get('/api/projects/:id/android-files', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  const dirs = getProjectDirs(project.id);
  if (!fs.existsSync(dirs.projectDir)) return res.json({ files: [] });

  const files: { path: string; sizeBytes: number }[] = [];
  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= 250) return;
      if (entry.name.endsWith('_android_project.zip')) continue;
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        files.push({ path: rel, sizeBytes: fs.statSync(abs).size });
      }
    }
  };
  walk(dirs.projectDir);
  res.json({ files: files.sort((a, b) => a.path.localeCompare(b.path)) });
});

app.get('/api/projects/:id/android-files/read', (req, res) => {
  const project = getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  const relPath = String(req.query.path ?? '');
  if (!relPath) return res.status(400).json({ error: 'Missing path query parameter.' });

  try {
    const dirs = getProjectDirs(project.id);
    const full = resolveSafePath(dirs.projectDir, relPath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return res.status(404).json({ error: 'File not found.' });
    }
    const text = fs.readFileSync(full, 'utf8');
    res.json({ path: relPath, content: text.slice(0, 120000) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid file path.' });
  }
});

// =============================================================================
// Error handler for API routes
// =============================================================================
app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message || 'Internal server error.' });
});

// =============================================================================
// Vite Dev Middleware / Production Static Hosting
// =============================================================================
async function start() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IPA2APK Studio listening on http://localhost:${PORT}`);
  });
}

void start();
