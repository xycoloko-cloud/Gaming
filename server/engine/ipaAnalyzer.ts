import AdmZip from 'adm-zip';
import path from 'node:path';
import { sanitizeArchiveEntryPath, sha256File } from '../storage.ts';
import type {
  IpaAnalysis,
  LocalizationFileSummary,
  MachOInspection,
  ResourceCategory,
  ResourceEntry,
} from '../types.ts';
import { analyzeCompatibility } from './compatibilityEngine.ts';
import { inspectMachOBuffer } from './machoParser.ts';
import { parsePlistBuffer, parseStringsFile } from './plistParser.ts';

function classifyResource(relativePath: string): {
  category: ResourceCategory;
  reusability: ResourceEntry['reusability'];
  notes: string;
} {
  const lower = relativePath.toLowerCase();
  const ext = path.posix.extname(lower);

  if (lower.endsWith('.metallib') || ext === '.metal') {
    return {
      category: 'shader',
      reusability: 'ios_only',
      notes: 'Apple Metal shader; rewrite to GLSL (OpenGL ES) or SPIR-V (Vulkan).',
    };
  }
  if (['.glsl', '.vert', '.frag', '.spv', '.hlsl'].includes(ext)) {
    return {
      category: 'shader',
      reusability: 'convert_recommended',
      notes: 'Shader source may require precision/stage updates for Android GPU drivers.',
    };
  }
  if (lower.endsWith('.nib') || lower.endsWith('.storyboardc') || ext === '.storyboard' || ext === '.xib') {
    return {
      category: 'interface',
      reusability: 'ios_only',
      notes: 'Compiled Apple UI archive; rebuild in Jetpack Compose or Android XML layouts.',
    };
  }
  if (ext === '.car') {
    return {
      category: 'image',
      reusability: 'convert_recommended',
      notes: 'Compiled Asset Catalog (Assets.car); extract source PNG/SVG assets on macOS.',
    };
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.gif' || ext === '.svg') {
    return {
      category: 'image',
      reusability: 'reusable',
      notes: 'Standard raster/vector image directly usable in Android res/drawable or assets.',
    };
  }
  if (ext === '.pvr' || ext === '.astc' || ext === '.ktx' || ext === '.dds' || ext === '.tga' || ext === '.bmp') {
    return {
      category: 'image',
      reusability: 'convert_recommended',
      notes: 'GPU/raw texture format; verify Android GPU extension support (ASTC/ETC2).',
    };
  }
  if (ext === '.mp3' || ext === '.ogg' || ext === '.wav' || ext === '.flac' || ext === '.aac' || ext === '.m4a') {
    return {
      category: 'audio',
      reusability: 'reusable',
      notes: 'Android Media3/SoundPool compatible audio asset.',
    };
  }
  if (ext === '.caf' || ext === '.aiff' || ext === '.aif') {
    return {
      category: 'audio',
      reusability: 'convert_recommended',
      notes: 'Apple audio container; transcode to OGG Vorbis or AAC for Android.',
    };
  }
  if (ext === '.mp4' || ext === '.webm' || ext === '.mkv') {
    return {
      category: 'video',
      reusability: 'reusable',
      notes: 'Standard Android ExoPlayer/Media3 video container.',
    };
  }
  if (ext === '.mov' || ext === '.m4v') {
    return {
      category: 'video',
      reusability: 'convert_recommended',
      notes: 'QuickTime container; remux/transcode to MP4 (H.264/AAC) for broadest compatibility.',
    };
  }
  if (lower.includes('.lproj/') && (ext === '.strings' || ext === '.stringsdict')) {
    return {
      category: 'localization',
      reusability: 'convert_recommended',
      notes: 'Apple localization table; converts to Android values-<locale>/strings.xml.',
    };
  }
  if (ext === '.json' || ext === '.xml' || ext === '.yaml' || ext === '.yml' || ext === '.ini' || ext === '.csv' || ext === '.txt') {
    return {
      category: 'config',
      reusability: 'reusable',
      notes: 'Structured config/data file directly reusable in Android assets/.',
    };
  }
  if (ext === '.plist') {
    return {
      category: 'config',
      reusability: 'convert_recommended',
      notes: 'Apple Property List; converts cleanly to JSON for cross-platform loading.',
    };
  }
  if (ext === '.ttf' || ext === '.otf' || ext === '.woff2') {
    return {
      category: 'font',
      reusability: 'reusable',
      notes: 'Directly usable in Android res/font/ or assets/fonts/.',
    };
  }
  if (ext === '.sqlite' || ext === '.sqlite3' || ext === '.db' || ext === '.realm') {
    return {
      category: 'database',
      reusability: 'reusable',
      notes: 'Database asset reusable with Android SQLite/Room.',
    };
  }
  if (ext === '.dylib' || lower.includes('.framework/') || ext === '.so' || ext === '.a') {
    return {
      category: 'framework',
      reusability: 'rebuild_required',
      notes: 'Native library/framework; requires Android ABI build (arm64-v8a / armeabi-v7a).',
    };
  }
  if (lower.includes('embedded.mobileprovision') || lower.includes('_codesignature/')) {
    return {
      category: 'other',
      reusability: 'ios_only',
      notes: 'Apple code-signing artifact; Android uses APK Signature Scheme v2/v3.',
    };
  }

  return {
    category: 'other',
    reusability: 'reusable',
    notes: 'General bundle resource; verify runtime loader path after migration.',
  };
}

function mapIosLocaleToAndroid(iosLocale: string): string {
  const base = iosLocale.replace(/\.lproj$/i, '').trim();
  const lower = base.toLowerCase();
  if (lower === 'base' || lower === 'en') return 'values';
  const parts = base.replace(/_/g, '-').split('-');
  if (parts.length === 2) {
    return `values-${parts[0].toLowerCase()}-r${parts[1].toUpperCase()}`;
  }
  return `values-${parts[0].toLowerCase()}`;
}

function emptyResourceCounts(): Record<ResourceCategory, { count: number; bytes: number }> {
  return {
    executable: { count: 0, bytes: 0 },
    framework: { count: 0, bytes: 0 },
    image: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    video: { count: 0, bytes: 0 },
    config: { count: 0, bytes: 0 },
    localization: { count: 0, bytes: 0 },
    font: { count: 0, bytes: 0 },
    shader: { count: 0, bytes: 0 },
    database: { count: 0, bytes: 0 },
    interface: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };
}

export async function analyzeIpaFile(
  ipaPath: string,
  ipaFileName: string,
  ipaSizeBytes: number,
  hasSourceCode: boolean,
): Promise<IpaAnalysis> {
  const ipaSha256 = await sha256File(ipaPath);
  const zip = new AdmZip(ipaPath);
  const rawEntries = zip.getEntries();

  let zipSlipRejectedCount = 0;
  let totalUncompressedBytes = 0;
  let appBundleDir = '';
  const resourceCounts = emptyResourceCounts();
  const resources: ResourceEntry[] = [];
  const localizations: LocalizationFileSummary[] = [];
  const iconCandidates: string[] = [];

  const safeEntries: { entry: AdmZip.IZipEntry; safePath: string }[] = [];
  for (const entry of rawEntries) {
    const safePath = sanitizeArchiveEntryPath(entry.entryName);
    if (!safePath) {
      zipSlipRejectedCount += 1;
      continue;
    }
    safeEntries.push({ entry, safePath });
    if (!entry.isDirectory) {
      const match = safePath.match(/^(Payload\/[^/]+\.app)(?:\/|$)/i);
      if (match && !appBundleDir) {
        appBundleDir = match[1];
      }
    }
  }

  // Locate and parse Info.plist at Payload/<App>.app/Info.plist
  let infoPlistPath: string | null = null;
  let infoPlistFormat: IpaAnalysis['infoPlistFormat'] = 'missing';
  let rawInfoPlist: Record<string, unknown> = {};

  if (appBundleDir) {
    const expectedPlist = `${appBundleDir}/Info.plist`.toLowerCase();
    const plistItem = safeEntries.find(
      (e) => !e.entry.isDirectory && e.safePath.toLowerCase() === expectedPlist,
    );
    if (plistItem) {
      infoPlistPath = plistItem.safePath;
      const buf = plistItem.entry.getData();
      const parsed = parsePlistBuffer(buf);
      infoPlistFormat = parsed.format;
      rawInfoPlist = parsed.data;
    }
  }

  const bundleId =
    typeof rawInfoPlist.CFBundleIdentifier === 'string' && rawInfoPlist.CFBundleIdentifier.trim()
      ? rawInfoPlist.CFBundleIdentifier.trim()
      : 'unknown.bundle.id';
  const appName =
    typeof rawInfoPlist.CFBundleDisplayName === 'string' && rawInfoPlist.CFBundleDisplayName.trim()
      ? rawInfoPlist.CFBundleDisplayName.trim()
      : typeof rawInfoPlist.CFBundleName === 'string' && rawInfoPlist.CFBundleName.trim()
        ? rawInfoPlist.CFBundleName.trim()
        : appBundleDir
          ? path.posix.basename(appBundleDir, '.app')
          : path.basename(ipaFileName, path.extname(ipaFileName));
  const version =
    typeof rawInfoPlist.CFBundleShortVersionString === 'string'
      ? rawInfoPlist.CFBundleShortVersionString
      : typeof rawInfoPlist.CFBundleVersion === 'string'
        ? rawInfoPlist.CFBundleVersion
        : '1.0.0';
  const buildNumber =
    typeof rawInfoPlist.CFBundleVersion === 'string' || typeof rawInfoPlist.CFBundleVersion === 'number'
      ? String(rawInfoPlist.CFBundleVersion)
      : '1';
  const minIosVersion =
    typeof rawInfoPlist.MinimumOSVersion === 'string' ? rawInfoPlist.MinimumOSVersion : 'Unknown';
  const executableName =
    typeof rawInfoPlist.CFBundleExecutable === 'string' && rawInfoPlist.CFBundleExecutable.trim()
      ? rawInfoPlist.CFBundleExecutable.trim()
      : null;

  const deviceFamilyRaw = Array.isArray(rawInfoPlist.UIDeviceFamily) ? rawInfoPlist.UIDeviceFamily : [];
  const deviceFamilies = deviceFamilyRaw.map((f) => {
    if (f === 1 || f === '1') return 'iPhone';
    if (f === 2 || f === '2') return 'iPad';
    if (f === 3 || f === '3') return 'Apple TV';
    return `Family ${String(f)}`;
  });

  const urlSchemes: string[] = [];
  if (Array.isArray(rawInfoPlist.CFBundleURLTypes)) {
    for (const item of rawInfoPlist.CFBundleURLTypes) {
      if (item && typeof item === 'object' && Array.isArray((item as Record<string, unknown>).CFBundleURLSchemes)) {
        for (const s of (item as Record<string, unknown>).CFBundleURLSchemes as unknown[]) {
          if (typeof s === 'string') urlSchemes.push(s);
        }
      }
    }
  }

  const capabilities = Array.isArray(rawInfoPlist.UIRequiredDeviceCapabilities)
    ? rawInfoPlist.UIRequiredDeviceCapabilities.filter((v): v is string => typeof v === 'string')
    : [];
  const backgroundModes = Array.isArray(rawInfoPlist.UIBackgroundModes)
    ? rawInfoPlist.UIBackgroundModes.filter((v): v is string => typeof v === 'string')
    : [];

  // Inspect main Mach-O executable and embedded binaries
  let mainExecutable: MachOInspection | null = null;
  const embeddedBinaries: MachOInspection[] = [];
  const mainExecPathLower =
    appBundleDir && executableName ? `${appBundleDir}/${executableName}`.toLowerCase() : null;

  const MAX_BINARY_INSPECT_BYTES = 80 * 1024 * 1024;
  const MAX_RESOURCES_LIST = 2500;

  let resIdx = 0;
  for (const { entry, safePath } of safeEntries) {
    if (entry.isDirectory) continue;
    const size = entry.header.size;
    totalUncompressedBytes += size;

    const relativePath =
      appBundleDir && safePath.startsWith(`${appBundleDir}/`)
        ? safePath.slice(appBundleDir.length + 1)
        : safePath;
    const fileName = path.posix.basename(safePath);
    const ext = path.posix.extname(fileName).toLowerCase();

    const isMainExec = Boolean(mainExecPathLower && safePath.toLowerCase() === mainExecPathLower);
    let classified = isMainExec
      ? {
          category: 'executable' as ResourceCategory,
          reusability: 'rebuild_required' as ResourceEntry['reusability'],
          notes: 'Primary iOS Mach-O executable; cannot run natively on Android.',
        }
      : classifyResource(relativePath);

    // Inspect main executable
    if (isMainExec && size <= MAX_BINARY_INSPECT_BYTES) {
      try {
        mainExecutable = inspectMachOBuffer(entry.getData(), safePath);
      } catch (err) {
        mainExecutable = {
          path: safePath,
          fileName,
          sizeBytes: size,
          isMachO: false,
          isUniversalFat: false,
          magicHex: '0x0',
          error: err instanceof Error ? err.message : 'Failed to inspect executable.',
          slices: [],
          architectures: [],
          androidNativeCompatible: false,
          androidNotice: 'Failed to inspect binary header.',
        };
      }
    } else if (
      !isMainExec &&
      embeddedBinaries.length < 24 &&
      size <= MAX_BINARY_INSPECT_BYTES &&
      (ext === '.dylib' ||
        (safePath.includes('.framework/') &&
          !ext &&
          !fileName.includes('.') &&
          !relativePath.toLowerCase().includes('_codesignature')))
    ) {
      try {
        const inspected = inspectMachOBuffer(entry.getData(), safePath);
        if (inspected.isMachO) {
          embeddedBinaries.push(inspected);
          classified = {
            category: 'framework',
            reusability: 'rebuild_required',
            notes: `Embedded Mach-O (${inspected.architectures.join(', ')}); requires Android equivalent/rebuild.`,
          };
        }
      } catch {
        // skip unreadable embedded binary
      }
    }

    // Parse localization .strings files
    if (classified.category === 'localization' && ext === '.strings' && size < 4 * 1024 * 1024) {
      const lprojMatch = relativePath.match(/([^/]+)\.lproj\//i);
      if (lprojMatch) {
        try {
          const parsedStrings = parseStringsFile(entry.getData());
          const keys = Object.keys(parsedStrings);
          if (keys.length > 0) {
            localizations.push({
              locale: lprojMatch[1],
              archivePath: safePath,
              stringCount: keys.length,
              androidLocale: mapIosLocaleToAndroid(lprojMatch[1]),
              sampleKeys: keys.slice(0, 6),
            });
          }
        } catch {
          // ignore malformed strings file
        }
      }
    }

    // Track icon candidates
    if (
      classified.category === 'image' &&
      (ext === '.png' || ext === '.jpg' || ext === '.jpeg') &&
      /appicon|icon/i.test(fileName)
    ) {
      iconCandidates.push(safePath);
    }

    resourceCounts[classified.category].count += 1;
    resourceCounts[classified.category].bytes += size;

    if (resources.length < MAX_RESOURCES_LIST) {
      resIdx += 1;
      resources.push({
        id: `res_${resIdx}`,
        archivePath: safePath,
        relativePath,
        fileName,
        extension: ext || '(none)',
        category: classified.category,
        compressedBytes: entry.header.compressedSize,
        uncompressedBytes: size,
        crc32: `0x${(entry.header.crc >>> 0).toString(16).padStart(8, '0')}`,
        reusability: classified.reusability,
        notes: classified.notes,
      });
    }
  }

  const compatibility = analyzeCompatibility({
    rawInfoPlist,
    mainExecutable,
    embeddedBinaries,
    resourceCounts,
    hasSourceCode,
  });

  return {
    analyzedAt: new Date().toISOString(),
    ipaFileName,
    ipaSizeBytes,
    ipaSha256,
    totalEntries: safeEntries.filter((e) => !e.entry.isDirectory).length,
    totalUncompressedBytes,
    zipSlipRejectedCount,
    appBundleDir,
    infoPlistPath,
    infoPlistFormat,
    bundleId,
    appName,
    version,
    buildNumber,
    minIosVersion,
    deviceFamilies,
    executableName,
    urlSchemes,
    capabilities,
    backgroundModes,
    rawInfoPlist,
    mainExecutable,
    embeddedBinaries,
    resourceCounts,
    resources,
    localizations,
    iconCandidates: iconCandidates.slice(0, 12),
    compatibility,
  };
}
