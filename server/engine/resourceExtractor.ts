import AdmZip from 'adm-zip';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  getProjectDirs,
  resolveSafePath,
  sanitizeArchiveEntryPath,
  sha256Buffer,
} from '../storage.ts';
import type {
  ExtractedResourceRecord,
  ExtractionSummary,
  PortingProject,
  ResourceCategory,
  StudioSettings,
} from '../types.ts';
import { parsePlistBuffer, parseStringsFile } from './plistParser.ts';
import { locateBinary } from './toolchain.ts';

function escapeAndroidXml(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '\\"')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n');
}

function sanitizeXmlResourceKey(rawKey: string, idx: number): string {
  const normalized = rawKey
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  if (!normalized) return `str_${idx}`;
  return /^[0-9]/.test(normalized) ? `str_${normalized}` : normalized;
}

function mapIosLocaleToAndroidDir(iosLocale: string): string {
  const clean = iosLocale.replace(/\.lproj$/i, '').trim();
  const lower = clean.toLowerCase();
  if (lower === 'base' || lower === 'en') return 'values';
  const parts = clean.replace(/_/g, '-').split('-');
  if (parts.length === 2) {
    return `values-${parts[0].toLowerCase()}-r${parts[1].toUpperCase()}`;
  }
  return `values-${parts[0].toLowerCase()}`;
}

function buildAndroidStringsXml(entries: Record<string, string>): string {
  const lines: string[] = ['<?xml version="1.0" encoding="utf-8"?>', '<resources>'];
  const used = new Set<string>();
  let idx = 0;
  for (const [rawKey, value] of Object.entries(entries)) {
    idx += 1;
    let key = sanitizeXmlResourceKey(rawKey, idx);
    if (used.has(key)) key = `${key}_${idx}`;
    used.add(key);
    lines.push(`    <string name="${key}" formatted="false">${escapeAndroidXml(value)}</string>`);
  }
  lines.push('</resources>');
  return lines.join('\n') + '\n';
}

function readPngDimensions(buf: Buffer): string | null {
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return `${w}x${h} px`;
}

export async function extractProjectResources(
  project: PortingProject,
  settings: StudioSettings,
  selectedCategories?: ResourceCategory[],
): Promise<ExtractionSummary> {
  if (!project.ipaFile || !project.analysis) {
    throw new Error('Project must have an imported and analyzed IPA before extracting resources.');
  }

  const dirs = getProjectDirs(project.id);
  const ipaPath = resolveSafePath(dirs.uploads, project.ipaFile.fileName);
  if (!fs.existsSync(ipaPath)) {
    throw new Error(`IPA file missing on server disk: ${project.ipaFile.fileName}`);
  }

  // Clean extraction directory before rebuilding fresh manifest
  fs.rmSync(dirs.extracted, { recursive: true, force: true });
  fs.mkdirSync(dirs.extracted, { recursive: true });
  const rawOutDir = path.join(dirs.extracted, 'raw');
  const migratedLocDir = path.join(dirs.extracted, 'android_res');
  const convertedDir = path.join(dirs.extracted, 'converted');
  fs.mkdirSync(rawOutDir, { recursive: true });
  fs.mkdirSync(migratedLocDir, { recursive: true });
  fs.mkdirSync(convertedDir, { recursive: true });

  const ffmpegBin = locateBinary('ffmpeg');
  const ffmpegAvailable = Boolean(ffmpegBin);
  const categoryFilter =
    selectedCategories && selectedCategories.length > 0 ? new Set(selectedCategories) : null;

  const lookup = new Map(project.analysis.resources.map((r) => [r.archivePath, r]));
  const zip = new AdmZip(ipaPath);
  const entries = zip.getEntries();

  const items: ExtractedResourceRecord[] = [];
  let totalBytes = 0;
  let convertedLocalizationFiles = 0;
  let convertedPlistFiles = 0;
  let convertedImages = 0;
  let skippedIosOnly = 0;
  let failedCount = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const safePath = sanitizeArchiveEntryPath(entry.entryName);
    if (!safePath) continue;

    const meta = lookup.get(safePath);
    const relativePath =
      project.analysis.appBundleDir && safePath.startsWith(`${project.analysis.appBundleDir}/`)
        ? safePath.slice(project.analysis.appBundleDir.length + 1)
        : safePath;
    const category: ResourceCategory = meta?.category ?? 'other';
    if (categoryFilter && !categoryFilter.has(category)) continue;

    const lower = relativePath.toLowerCase();
    const ext = path.posix.extname(lower);

    // Skip iOS executables, code signatures, and binary nibs honestly
    if (
      category === 'executable' ||
      category === 'framework' ||
      category === 'interface' ||
      lower.includes('_codesignature/') ||
      lower.endsWith('embedded.mobileprovision')
    ) {
      skippedIosOnly += 1;
      items.push({
        relativePath,
        category,
        sizeBytes: entry.header.size,
        sha256: '',
        status: 'skipped',
        outputPath: '',
        notes: 'Skipped iOS-only binary/UI/signing artifact; not valid in Android APK.',
      });
      continue;
    }

    try {
      const data = entry.getData();
      const digest = sha256Buffer(data);
      const destPath = resolveSafePath(rawOutDir, relativePath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, data);
      totalBytes += data.length;

      let status: ExtractedResourceRecord['status'] = 'extracted';
      let outputPath = path.posix.join('raw', relativePath);
      let notes = 'Extracted verbatim.';

      // Check PNG dimensions for image assets
      if (category === 'image' && ext === '.png') {
        const dims = readPngDimensions(data);
        if (dims) {
          notes = `Verified PNG (${dims}).`;
          convertedImages += 1;
        }
      }

      // Convert Apple .strings -> Android values-<locale>/strings.xml
      if (category === 'localization' && ext === '.strings') {
        const lprojMatch = relativePath.match(/([^/]+)\.lproj\//i);
        if (lprojMatch) {
          const parsedStrings = parseStringsFile(data);
          if (Object.keys(parsedStrings).length > 0) {
            const androidDirName = mapIosLocaleToAndroidDir(lprojMatch[1]);
            const xmlRel = path.posix.join('android_res', androidDirName, 'strings.xml');
            const xmlDest = resolveSafePath(dirs.extracted, xmlRel);
            fs.mkdirSync(path.dirname(xmlDest), { recursive: true });
            fs.writeFileSync(xmlDest, buildAndroidStringsXml(parsedStrings), 'utf8');
            convertedLocalizationFiles += 1;
            status = 'converted';
            outputPath = xmlRel;
            notes = `Converted ${Object.keys(parsedStrings).length} string(s) to ${androidDirName}/strings.xml.`;
          }
        }
      }

      // Convert Apple .plist -> JSON for Android/cross-platform use
      if (ext === '.plist') {
        try {
          const parsed = parsePlistBuffer(data);
          if (Object.keys(parsed.data).length > 0) {
            const jsonRel = path.posix.join('converted', relativePath.replace(/\.plist$/i, '.json'));
            const jsonDest = resolveSafePath(dirs.extracted, jsonRel);
            fs.mkdirSync(path.dirname(jsonDest), { recursive: true });
            fs.writeFileSync(jsonDest, JSON.stringify(parsed.data, null, 2), 'utf8');
            convertedPlistFiles += 1;
            status = 'converted';
            outputPath = jsonRel;
            notes = `Converted ${parsed.format.toUpperCase()} plist to JSON.`;
          }
        } catch {
          notes = 'Extracted raw plist (could not parse as XML/bplist).';
        }
      }

      // Transcode Apple audio/video if ffmpeg is installed on host
      if ((ext === '.caf' || ext === '.aiff' || ext === '.aif' || ext === '.mov') && ffmpegBin) {
        const targetExt = ext === '.mov' ? '.mp4' : '.ogg';
        const convRel = path.posix.join('converted', relativePath.slice(0, -ext.length) + targetExt);
        const convDest = resolveSafePath(dirs.extracted, convRel);
        fs.mkdirSync(path.dirname(convDest), { recursive: true });
        const ffRes = spawnSync(
          ffmpegBin,
          ext === '.mov'
            ? ['-y', '-i', destPath, '-c:v', 'libx264', '-c:a', 'aac', convDest]
            : ['-y', '-i', destPath, '-c:a', 'libvorbis', convDest],
          { timeout: 60000 },
        );
        if (ffRes.status === 0 && fs.existsSync(convDest)) {
          status = 'converted';
          outputPath = convRel;
          notes = `Transcoded via FFmpeg to ${targetExt.toUpperCase()}.`;
        } else {
          notes = 'Extracted raw; FFmpeg transcode returned non-zero exit code.';
        }
      } else if (ext === '.caf' || ext === '.aiff' || ext === '.aif' || ext === '.mov') {
        notes = 'Extracted raw; install FFmpeg on host to enable automatic transcoding.';
      }

      items.push({
        relativePath,
        category,
        sizeBytes: data.length,
        sha256: digest,
        status,
        outputPath,
        notes,
      });
    } catch (err) {
      failedCount += 1;
      items.push({
        relativePath,
        category,
        sizeBytes: entry.header.size,
        sha256: '',
        status: 'failed',
        outputPath: '',
        notes: err instanceof Error ? err.message : 'Extraction error.',
      });
    }
  }

  // Include any user-imported extra authorized assets
  for (const extra of project.extraAssets) {
    try {
      const src = resolveSafePath(dirs.extraAssets, extra.fileName);
      if (fs.existsSync(src)) {
        const buf = fs.readFileSync(src);
        const rel = path.posix.join('extra_assets', extra.fileName);
        const dest = resolveSafePath(rawOutDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, buf);
        totalBytes += buf.length;
        items.push({
          relativePath: rel,
          category: extra.category,
          sizeBytes: buf.length,
          sha256: sha256Buffer(buf),
          status: 'extracted',
          outputPath: path.posix.join('raw', rel),
          notes: 'User-imported authorized asset.',
        });
      }
    } catch {
      failedCount += 1;
    }
  }

  const summary: ExtractionSummary = {
    extractedAt: new Date().toISOString(),
    totalFiles: items.filter((i) => i.status === 'extracted' || i.status === 'converted').length,
    totalBytes,
    convertedLocalizationFiles,
    convertedPlistFiles,
    convertedImages,
    skippedIosOnly,
    failedCount,
    ffmpegAvailable,
    manifestPath: 'IPA2APK_OUTPUT/REPORTS/extraction_manifest.json',
    items,
  };

  const manifestDest = path.join(dirs.reportsDir, 'extraction_manifest.json');
  fs.writeFileSync(manifestDest, JSON.stringify(summary, null, 2), 'utf8');

  // Keep reference to settings for future media conversion controls
  void settings;

  return summary;
}
