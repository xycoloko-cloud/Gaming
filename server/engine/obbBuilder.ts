import AdmZip from 'adm-zip';
import { ZipArchive } from 'archiver';
import fs from 'node:fs';
import path from 'node:path';
import {
  getProjectDirs,
  resolveSafePath,
  sanitizeAndroidPackageId,
  sha256File,
} from '../storage.ts';
import type { ObbManifest, OutputArtifact, PortingProject } from '../types.ts';

export function buildObbFileName(versionCode: number, packageId: string): string {
  const pkg = sanitizeAndroidPackageId(packageId);
  const vc = Math.max(1, Math.floor(Number(versionCode) || 1));
  return `main.${vc}.${pkg}.obb`;
}

export async function generateAndVerifyObb(project: PortingProject): Promise<{
  manifest: ObbManifest;
  obbArtifact: OutputArtifact;
  manifestArtifact: OutputArtifact;
}> {
  if (!project.extraction) {
    throw new Error('Resources must be extracted before building an OBB expansion package.');
  }

  const dirs = getProjectDirs(project.id);
  fs.mkdirSync(dirs.obbDir, { recursive: true });

  const cfg = project.androidConfig;
  const packageName = sanitizeAndroidPackageId(cfg.packageId);
  const versionCode = Math.max(1, Math.floor(Number(cfg.versionCode) || 1));
  const fileName = buildObbFileName(versionCode, packageName);
  const obbPath = resolveSafePath(dirs.obbDir, fileName);

  // Clean previous OBB artifacts with older names
  for (const existing of fs.readdirSync(dirs.obbDir)) {
    if (existing.endsWith('.obb') && existing !== fileName) {
      fs.rmSync(path.join(dirs.obbDir, existing), { force: true });
    }
  }

  const includeSet = new Set(cfg.obbIncludeCategories);
  const minBytes = Math.max(0, Number(cfg.obbMinFileSizeKb) || 0) * 1024;
  const rawBase = path.join(dirs.extracted, 'raw');

  const packCandidates: {
    archivePath: string;
    diskPath: string;
    sizeBytes: number;
    sha256: string;
  }[] = [];

  for (const item of project.extraction.items) {
    if (item.status !== 'extracted' && item.status !== 'converted') continue;
    if (!includeSet.has(item.category)) continue;
    if (item.sizeBytes < minBytes) continue;

    // Prefer converted file (e.g. JSON or transcoded audio/video) if present, else raw extracted file
    let sourceRel = item.outputPath;
    if (sourceRel.startsWith('android_res/')) {
      // Android XML resources stay in APK res/, not inside OBB
      continue;
    }
    const candidatePath = resolveSafePath(dirs.extracted, sourceRel);
    const fallbackPath = resolveSafePath(rawBase, item.relativePath);
    const diskPath = fs.existsSync(candidatePath) ? candidatePath : fallbackPath;
    if (!fs.existsSync(diskPath) || !fs.statSync(diskPath).isFile()) continue;

    const stat = fs.statSync(diskPath);
    const hash = await sha256File(diskPath);
    packCandidates.push({
      archivePath: item.relativePath.replace(/\\/g, '/'),
      diskPath,
      sizeBytes: stat.size,
      sha256: hash,
    });
  }

  if (packCandidates.length === 0) {
    throw new Error(
      'No eligible extracted resources matched your OBB category and minimum size filters. Adjust OBB settings or extract more resource categories.',
    );
  }

  // Stream OBB archive using archiver (store mode recommended for Android ZipFile direct seek)
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(obbPath);
    const archive = new ZipArchive({
      store: cfg.obbCompression === 'store',
      zlib: { level: cfg.obbCompression === 'store' ? 0 : 6 },
    });

    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);
    archive.on('warning', (err: Error & { code?: string }) => {
      if (err.code !== 'ENOENT') reject(err);
    });

    archive.pipe(output);
    for (const c of packCandidates) {
      archive.file(c.diskPath, { name: c.archivePath });
    }
    void archive.finalize();
  });

  // Verify the generated OBB by reopening with AdmZip and checking entry count & sizes
  let verified = false;
  let verificationNotes = '';
  let uncompressedTotalBytes = 0;

  try {
    const checkZip = new AdmZip(obbPath);
    const checkEntries = checkZip.getEntries().filter((e) => !e.isDirectory);
    if (checkEntries.length !== packCandidates.length) {
      verificationNotes = `Entry count mismatch: expected ${packCandidates.length}, found ${checkEntries.length}.`;
    } else {
      let allMatch = true;
      for (const expected of packCandidates) {
        const found = checkEntries.find((e) => e.entryName === expected.archivePath);
        if (!found || found.header.size !== expected.sizeBytes) {
          allMatch = false;
          verificationNotes = `Integrity check failed on entry: ${expected.archivePath}`;
          break;
        }
        uncompressedTotalBytes += found.header.size;
      }
      if (allMatch) {
        verified = true;
        verificationNotes = `Verified ${checkEntries.length} archive entries and exact byte lengths after reopening ${fileName}.`;
      }
    }
  } catch (err) {
    verificationNotes = `OBB verification error: ${err instanceof Error ? err.message : 'Unable to read archive.'}`;
  }

  const obbStat = fs.statSync(obbPath);
  const obbSha256 = await sha256File(obbPath);

  const manifest: ObbManifest = {
    generatedAt: new Date().toISOString(),
    fileName,
    packageName,
    versionCode,
    sizeBytes: obbStat.size,
    sha256: obbSha256,
    compression: cfg.obbCompression,
    entryCount: packCandidates.length,
    uncompressedTotalBytes,
    verified,
    verificationNotes,
    loaderClass: `${packageName}.ObbAssetLoader`,
    expectedAndroidPath: `/Android/obb/${packageName}/${fileName}`,
    entries: packCandidates.map((c) => ({
      path: c.archivePath,
      sizeBytes: c.sizeBytes,
      sha256: c.sha256,
    })),
  };

  const manifestPath = path.join(dirs.obbDir, 'obb_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  const manifestStat = fs.statSync(manifestPath);
  const manifestSha = await sha256File(manifestPath);

  const now = new Date().toISOString();
  const obbArtifact: OutputArtifact = {
    id: `art_obb_${Date.now().toString(36)}`,
    folder: 'OBB',
    fileName,
    relativePath: `IPA2APK_OUTPUT/OBB/${fileName}`,
    sizeBytes: obbStat.size,
    sha256: obbSha256,
    verified,
    createdAt: now,
    kind: 'obb',
  };

  const manifestArtifact: OutputArtifact = {
    id: `art_obbm_${Date.now().toString(36)}`,
    folder: 'OBB',
    fileName: 'obb_manifest.json',
    relativePath: 'IPA2APK_OUTPUT/OBB/obb_manifest.json',
    sizeBytes: manifestStat.size,
    sha256: manifestSha,
    verified: true,
    createdAt: now,
    kind: 'obb_manifest',
  };

  return { manifest, obbArtifact, manifestArtifact };
}
