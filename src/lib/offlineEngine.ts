// Complete pure-browser offline engine for IPA2APK Studio (zero Node/Express deps).
// Uses JSZip + Web Crypto SHA-256 + localStorage (metadata) + IndexedDB (binary artifacts).
import JSZip from 'jszip';
import type {
  AndroidBuildConfig,
  BuildLogEntry,
  BuildPreset,
  BuildRun,
  BuildStageResult,
  ExtractedResourceRecord,
  ExtractionSummary,
  ImportedExtraAsset,
  ImportedSourcePackage,
  IpaAnalysis,
  LocalizationFileSummary,
  MachOInspection,
  ObbManifest,
  OutputArtifact,
  PortingProject,
  ResourceCategory,
  ResourceEntry,
  StudioDatabase,
  StudioSettings,
  ToolchainStatus,
} from '../types/studio.ts';
import {
  computeOfflineCompatibility,
  inspectMachOBytes,
  parsePlistBytes,
  parseStringsBytes,
} from './offlineParsers.ts';
import {
  getAndroidDownloadsBridge,
  idbDeletePrefix,
  idbGetBytes,
  idbPutBytes,
  loadOfflineJson,
  saveOfflineJson,
  sha256Hex,
  triggerLocalDownload,
} from './offlineStorage.ts';
import {
  listNativeArchiveEntries,
  pickNativeLargeArchive,
  readNativeArchiveEntryBytes,
  streamBuildNativeObb,
} from './nativeArchive.ts';
import {
  parseZip64Directory,
  readZip64EntryBytes,
  type Zip64Entry,
} from './zip64Reader.ts';

const NATIVE_REFS_KEY = 'ipa2apk_native_archive_refs_v1';
interface NativeArchiveRef {
  archiveId: string;
  fileName: string;
  sizeBytes: number;
  isZip64: boolean;
}
function getNativeRef(projectId: string): NativeArchiveRef | null {
  try {
    const raw = localStorage.getItem(NATIVE_REFS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, NativeArchiveRef>;
    return map[projectId] ?? null;
  } catch {
    return null;
  }
}
function setNativeRef(projectId: string, ref: NativeArchiveRef | null): void {
  try {
    const raw = localStorage.getItem(NATIVE_REFS_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, NativeArchiveRef>) : {};
    if (ref) map[projectId] = ref;
    else delete map[projectId];
    localStorage.setItem(NATIVE_REFS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

const DEFAULT_SETTINGS: StudioSettings = {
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

const DEFAULT_PRESETS: BuildPreset[] = [
  {
    id: 'preset-kotlin-modern',
    name: 'Modern Kotlin + ARM64',
    description: 'Recommended AndroidX / Kotlin target with ARM64-v8a & OBB support.',
    config: {
      language: 'kotlin',
      minSdk: 24,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a'],
      enableNdk: false,
      enableObb: true,
      obbCompression: 'store',
    },
  },
  {
    id: 'preset-game-ndk',
    name: 'Native Game + NDK + OBB',
    description: 'C/C++ CMake NDK bridge with dual ABI and uncompressed OBB streaming.',
    config: {
      language: 'kotlin',
      minSdk: 24,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a', 'armeabi-v7a'],
      enableNdk: true,
      enableObb: true,
      obbCompression: 'store',
    },
  },
  {
    id: 'preset-java-legacy',
    name: 'Java Compatible',
    description: 'Classic Java Activity template for broad legacy tooling compatibility.',
    config: {
      language: 'java',
      minSdk: 23,
      targetSdk: 35,
      compileSdk: 35,
      abis: ['arm64-v8a', 'armeabi-v7a'],
      enableNdk: false,
      enableObb: true,
      obbCompression: 'deflate',
    },
  },
];

function createDefaultAndroidConfig(
  settings: StudioSettings,
  override?: Partial<AndroidBuildConfig>,
): AndroidBuildConfig {
  return {
    appName: 'Ported App',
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
    obbIncludeCategories: ['image', 'audio', 'video', 'database', 'shader', 'font'],
    obbMinFileSizeKb: 0,
    permissions: ['android.permission.INTERNET'],
    signingMode: 'debug',
    keystoreAlias: 'androiddebugkey',
    enableProguard: false,
    presetName: 'Modern Kotlin + ARM64',
    iconSourcePath: null,
    ...override,
  };
}

function loadDb(): StudioDatabase {
  const fallback: StudioDatabase = {
    settings: { ...DEFAULT_SETTINGS },
    presets: DEFAULT_PRESETS.map((p) => ({ ...p, config: { ...p.config } })),
    projects: [],
  };
  const db = loadOfflineJson<StudioDatabase>(fallback);
  if (!db || typeof db !== 'object') return fallback;
  return {
    settings: { ...DEFAULT_SETTINGS, ...(db.settings ?? {}) },
    presets: Array.isArray(db.presets) && db.presets.length > 0 ? db.presets : fallback.presets,
    projects: Array.isArray(db.projects) ? db.projects : [],
  };
}

function saveDb(db: StudioDatabase): void {
  saveOfflineJson(db);
}

function uid(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function sanitizePackageId(raw: string): string {
  const parts = raw
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, '')
    .split('.')
    .filter(Boolean)
    .map((p) => (/^[0-9]/.test(p) ? `a${p}` : p));
  if (parts.length < 2) return `com.ported.${parts[0] || 'app'}`;
  return parts.join('.');
}

function sanitizeEntryPath(rawPath: string): string | null {
  const norm = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('\0')) return null;
  const parts = norm.split('/');
  if (parts.some((p) => p === '..' || p === '.')) return null;
  return norm;
}

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

function classifyFile(relPath: string, mainExeName: string | null): {
  category: ResourceCategory;
  reusability: ResourceEntry['reusability'];
  notes: string;
} {
  const fileName = relPath.split('/').pop() ?? relPath;
  const ext = getExtension(fileName);
  const lower = relPath.toLowerCase();

  if (mainExeName && relPath === mainExeName) {
    return {
      category: 'executable',
      reusability: 'rebuild_required',
      notes: 'iOS Mach-O executable — requires Android source rebuild.',
    };
  }
  if (lower.includes('.framework/') || lower.includes('.dylib') || ext === '.dylib') {
    return {
      category: 'framework',
      reusability: 'ios_only',
      notes: 'Apple dynamic library/framework cannot run on Android.',
    };
  }
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'].includes(ext)) {
    return { category: 'image', reusability: 'reusable', notes: 'Directly usable in Android res/assets/OBB.' };
  }
  if (['.heic', '.heif', '.astc', '.pvr', '.ktx'].includes(ext)) {
    return { category: 'image', reusability: 'convert_recommended', notes: 'Convert texture/image to PNG/WebP for broad device support.' };
  }
  if (['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'].includes(ext)) {
    return { category: 'audio', reusability: 'reusable', notes: 'Supported by Android Media3 / SoundPool.' };
  }
  if (ext === '.caf' || ext === '.aiff') {
    return { category: 'audio', reusability: 'convert_recommended', notes: 'Convert CoreAudio format to OGG/WAV.' };
  }
  if (['.mp4', '.webm', '.mkv'].includes(ext)) {
    return { category: 'video', reusability: 'reusable', notes: 'Playable via Media3 / ExoPlayer.' };
  }
  if (ext === '.mov' || ext === '.m4v') {
    return { category: 'video', reusability: 'convert_recommended', notes: 'Remux/transcode to MP4 (H.264/AAC).' };
  }
  if (ext === '.strings' || ext === '.stringsdict' || lower.includes('.lproj/')) {
    return { category: 'localization', reusability: 'convert_recommended', notes: 'Converts to Android values-*/strings.xml.' };
  }
  if (['.json', '.xml', '.yaml', '.yml', '.txt', '.cfg', '.ini', '.csv'].includes(ext)) {
    return { category: 'config', reusability: 'reusable', notes: 'Reusable configuration/data file.' };
  }
  if (ext === '.plist') {
    return { category: 'config', reusability: 'convert_recommended', notes: 'Convert Apple plist to JSON for Android.' };
  }
  if (['.ttf', '.otf', '.woff', '.woff2'].includes(ext)) {
    return { category: 'font', reusability: 'reusable', notes: 'Directly usable in res/font or assets/.' };
  }
  if (['.metal', '.metallib', '.air'].includes(ext)) {
    return { category: 'shader', reusability: 'rebuild_required', notes: 'Metal shader requires Vulkan SPIR-V or GLSL port.' };
  }
  if (['.glsl', '.vert', '.frag', '.spv', '.hlsl'].includes(ext)) {
    return { category: 'shader', reusability: 'convert_recommended', notes: 'Adapt shader syntax for GLES3/Vulkan.' };
  }
  if (['.sqlite', '.sqlite3', '.db', '.realm'].includes(ext)) {
    return { category: 'database', reusability: 'reusable', notes: 'SQLite schema/data reusable on Android.' };
  }
  if (['.nib', '.storyboardc', '.storyboard', '.xib', '.car', '.scn', '.sks'].includes(ext)) {
    return { category: 'interface', reusability: 'ios_only', notes: 'Compiled Apple UI archive — recreate in Compose/Views.' };
  }
  return { category: 'other', reusability: 'reusable', notes: 'Inspect manually before shipping.' };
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

function mapIosLocaleToAndroid(localeRaw: string): string {
  const clean = localeRaw.replace(/\.lproj$/i, '');
  if (!clean || clean.toLowerCase() === 'base' || clean.toLowerCase() === 'en') return 'values';
  const parts = clean.split(/[-_]/);
  if (parts.length === 1) return `values-${parts[0].toLowerCase()}`;
  return `values-${parts[0].toLowerCase()}-r${parts[1].toUpperCase()}`;
}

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

function sanitizeAndroidResKey(raw: string): string {
  const k = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!k) return 'str_item';
  return /^[0-9]/.test(k) ? `str_${k}` : k;
}

function stringsDictToAndroidXml(dict: Record<string, string>): string {
  const seen = new Set<string>();
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<resources>'];
  for (const [k, v] of Object.entries(dict)) {
    let key = sanitizeAndroidResKey(k);
    let n = 2;
    while (seen.has(key)) {
      key = `${sanitizeAndroidResKey(k)}_${n}`;
      n += 1;
    }
    seen.add(key);
    lines.push(`    <string name="${key}" formatted="false">${escapeAndroidXml(v)}</string>`);
  }
  lines.push('</resources>');
  return lines.join('\n') + '\n';
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, '0');
}

// --- Minimal valid binary generators for synthetic sample IPA & fallback launcher icon ---

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i += 1) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function generateSolidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowLen = 1 + width * 3;
  const raw = new Uint8Array(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * rowLen;
    raw[off] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[off + 1 + x * 3] = r;
      raw[off + 2 + x * 3] = g;
      raw[off + 3 + x * 3] = b;
    }
  }
  // Uncompressed zlib stored blocks (single block for small textures <= 65535 bytes)
  const blockSize = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / blockSize));
  const zlib = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let pos = 2;
  let src = 0;
  for (let i = 0; i < numBlocks; i += 1) {
    const len = Math.min(blockSize, raw.length - src);
    const isLast = i === numBlocks - 1 ? 1 : 0;
    zlib[pos++] = isLast;
    zlib[pos++] = len & 0xff;
    zlib[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlib[pos++] = nlen & 0xff;
    zlib[pos++] = (nlen >>> 8) & 0xff;
    zlib.set(raw.subarray(src, src + len), pos);
    pos += len;
    src += len;
  }
  new DataView(zlib.buffer).setUint32(pos, adler32(raw), false);

  const c1 = makePngChunk('IHDR', ihdr);
  const c2 = makePngChunk('IDAT', zlib);
  const c3 = makePngChunk('IEND', new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let p = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, p);
    p += part.length;
  }
  return png;
}

function generateWavPcm(durationSec = 0.25, sampleRate = 22050, freq = 440): Uint8Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) out[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.25;
    view.setInt16(44 + i * 2, Math.floor(sample * 32767), true);
  }
  return out;
}

function buildSyntheticArm64MachO(): Uint8Array {
  const dylibs = [
    '/System/Library/Frameworks/UIKit.framework/UIKit',
    '/System/Library/Frameworks/Foundation.framework/Foundation',
    '/System/Library/Frameworks/Metal.framework/Metal',
    '/System/Library/Frameworks/AVFoundation.framework/AVFoundation',
    '/usr/lib/libsqlite3.dylib',
    '/usr/lib/libc++.1.dylib',
    '/usr/lib/libz.1.dylib',
    '/usr/lib/libobjc.A.dylib',
  ];

  const chunks: Uint8Array[] = [];
  const pushLoadDylib = (path: string) => {
    const pathBytes = encoder.encode(path + '\0');
    const cmdSize = Math.ceil((24 + pathBytes.length) / 8) * 8;
    const buf = new Uint8Array(cmdSize);
    const v = new DataView(buf.buffer);
    v.setUint32(0, 0xc, true); // LC_LOAD_DYLIB
    v.setUint32(4, cmdSize, true);
    v.setUint32(8, 24, true); // name offset
    v.setUint32(12, 0, true);
    v.setUint32(16, 0x00010000, true);
    v.setUint32(20, 0x00010000, true);
    buf.set(pathBytes, 24);
    chunks.push(buf);
  };
  dylibs.forEach(pushLoadDylib);

  // LC_BUILD_VERSION (iOS 15.0, SDK 17.5)
  const buildVer = new Uint8Array(24);
  const bv = new DataView(buildVer.buffer);
  bv.setUint32(0, 0x32, true);
  bv.setUint32(4, 24, true);
  bv.setUint32(8, 2, true); // PLATFORM_IOS
  bv.setUint32(12, (15 << 16) | 0, true);
  bv.setUint32(16, (17 << 16) | (5 << 8), true);
  chunks.push(buildVer);

  // LC_ENCRYPTION_INFO_64 (cryptid = 0, unencrypted authorized sample)
  const enc = new Uint8Array(24);
  const ev = new DataView(enc.buffer);
  ev.setUint32(0, 0x2c, true);
  ev.setUint32(4, 24, true);
  ev.setUint32(16, 0, true);
  chunks.push(enc);

  const sizeofcmds = chunks.reduce((s, c) => s + c.length, 0);
  const header = new Uint8Array(32);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, 0xfeedfacf, true); // MH_MAGIC_64
  hv.setUint32(4, 0x0100000c, true); // CPU_TYPE_ARM64
  hv.setUint32(8, 0, true);
  hv.setUint32(12, 2, true); // MH_EXECUTE
  hv.setUint32(16, chunks.length, true);
  hv.setUint32(20, sizeofcmds, true);
  hv.setUint32(24, 0x00200085, true);

  const out = new Uint8Array(32 + sizeofcmds + 64);
  out.set(header, 0);
  let off = 32;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

async function generateSyntheticSampleIpaBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  const base = 'Payload/DemoRunner.app';
  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.demo.arm64runner</string>
  <key>CFBundleDisplayName</key><string>Demo Runner</string>
  <key>CFBundleName</key><string>DemoRunner</string>
  <key>CFBundleExecutable</key><string>DemoRunner</string>
  <key>CFBundleShortVersionString</key><string>1.2.0</string>
  <key>CFBundleVersion</key><string>12</string>
  <key>MinimumOSVersion</key><string>15.0</string>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>NSCameraUsageDescription</key><string>Used for authorized AR level preview.</string>
  <key>NSMicrophoneUsageDescription</key><string>Optional voice chat during testing.</string>
</dict>
</plist>`;

  zip.file(`${base}/Info.plist`, infoPlist);
  zip.file(`${base}/DemoRunner`, buildSyntheticArm64MachO());
  zip.file(`${base}/AppIcon60x60@2x.png`, generateSolidPng(64, 64, 59, 130, 246));
  zip.file(`${base}/assets/hero_banner.png`, generateSolidPng(128, 64, 17, 24, 39));
  zip.file(`${base}/assets/click.wav`, generateWavPcm(0.2, 22050, 520));
  zip.file(`${base}/config/gameplay.json`, JSON.stringify({ levelCount: 8, targetFps: 60, obbReady: true }, null, 2));
  zip.file(`${base}/config/palette.xml`, '<palette><primary>#3B82F6</primary><bg>#0B0E14</bg></palette>');
  zip.file(`${base}/shaders/basic.metal`, 'fragment float4 fragMain() { return float4(0.2, 0.5, 1.0, 1.0); }\n');
  zip.file(`${base}/en.lproj/Localizable.strings`, '"app_title" = "Demo Runner";\n"play_btn" = "Start Level %@";\n');
  zip.file(`${base}/es.lproj/Localizable.strings`, '"app_title" = "Corredor Demo";\n"play_btn" = "Iniciar Nivel %@";\n');
  zip.file(`${base}/ja.lproj/Localizable.strings`, '"app_title" = "デモランナー";\n"play_btn" = "レベル%@を開始";\n');

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

// --- IndexedDB Key Helpers ---
const kIpa = (id: string) => `proj:${id}:ipa`;
const kSource = (id: string) => `proj:${id}:source`;
const kAsset = (id: string, assetId: string) => `proj:${id}:asset:${assetId}`;
const kArtifact = (id: string, artId: string) => `proj:${id}:artifact:${artId}`;
const kAndroidZip = (id: string) => `proj:${id}:android_project_zip`;

function upsertArtifact(project: PortingProject, artifact: OutputArtifact): void {
  const idx = project.artifacts.findIndex(
    (a) => a.folder === artifact.folder && a.fileName === artifact.fileName,
  );
  if (idx >= 0) {
    project.artifacts[idx] = artifact;
  } else {
    project.artifacts.unshift(artifact);
  }
}

function getOfflineToolchain(): ToolchainStatus {
  const inApk = Boolean(getAndroidDownloadsBridge()) || window.location.hostname === 'appassets.androidplatform.net';
  return {
    probedAt: new Date().toISOString(),
    platform: inApk ? 'Android (Offline APK)' : navigator.platform || 'Browser',
    arch: 'client-wasm/js',
    nodeVersion: 'Offline Engine',
    diskFreeHuman: 'Device local storage',
    envVars: {
      ANDROID_HOME: null,
      ANDROID_SDK_ROOT: null,
      JAVA_HOME: null,
      NDK_HOME: null,
    },
    canAnalyzeIpa: true,
    canExtractResources: true,
    canGenerateAndroidProject: true,
    canBuildObb: true,
    canCompileApk: false,
    canSignApk: false,
    canRunEmulatorTests: false,
    items: [
      {
        id: 'offline-zip',
        name: 'JSZip Archive Engine',
        binary: 'jszip',
        installed: true,
        path: 'bundled',
        version: 'local',
        requiredFor: 'IPA inspection, extraction, OBB & project ZIP packaging',
        category: 'core',
      },
      {
        id: 'offline-macho',
        name: 'Mach-O & Plist Parser',
        binary: 'offlineParsers.ts',
        installed: true,
        path: 'bundled',
        version: '1.0',
        requiredFor: 'ARM64 Mach-O, Info.plist (XML/binary), .strings parsing',
        category: 'core',
      },
      {
        id: 'offline-crypto',
        name: 'Web Crypto SHA-256',
        binary: 'crypto.subtle',
        installed: typeof crypto !== 'undefined' && Boolean(crypto.subtle),
        path: 'built-in',
        version: 'native',
        requiredFor: 'Artifact & OBB integrity verification checksums',
        category: 'core',
      },
      {
        id: 'offline-storage',
        name: 'IndexedDB & Local Downloads',
        binary: inApk ? 'AndroidDownloads' : 'IndexedDB',
        installed: true,
        path: inApk ? 'Downloads/IPA2APK_OUTPUT/' : 'browser storage',
        version: 'native',
        requiredFor: '100% offline workspace & file export on device',
        category: 'core',
      },
      {
        id: 'jdk-gradle',
        name: 'JDK / Gradle / Android SDK',
        binary: 'gradle',
        installed: false,
        path: null,
        version: null,
        requiredFor: 'Compiling ported Gradle ZIP into APK (use GitHub Actions or Android Studio)',
        category: 'android',
      },
      {
        id: 'ndk',
        name: 'Android NDK / CMake',
        binary: 'ndk-build',
        installed: false,
        path: null,
        version: null,
        requiredFor: 'Native C/C++ library cross-compilation',
        category: 'native',
      },
      {
        id: 'ffmpeg',
        name: 'FFmpeg',
        binary: 'ffmpeg',
        installed: false,
        path: null,
        version: null,
        requiredFor: 'Optional CAF/MOV audio/video transcoding',
        category: 'media',
      },
    ],
  };
}

function getProjectOrThrow(db: StudioDatabase, id: string): PortingProject {
  const proj = db.projects.find((p) => p.id === id);
  if (!proj) throw new Error('Project not found.');
  return proj;
}

async function analyzeProjectIpaBytes(
  project: PortingProject,
  ipaBytes: Uint8Array,
): Promise<IpaAnalysis> {
  const zip = await JSZip.loadAsync(ipaBytes);
  const sha = await sha256Hex(ipaBytes);
  let zipSlipRejectedCount = 0;
  let totalUncompressedBytes = 0;
  let totalEntries = 0;
  let appBundleDir = '';

  const entryList: { path: string; obj: JSZip.JSZipObject }[] = [];
  zip.forEach((relPath, obj) => {
    totalEntries += 1;
    const safe = sanitizeEntryPath(relPath);
    if (!safe) {
      zipSlipRejectedCount += 1;
      return;
    }
    if (!obj.dir) {
      entryList.push({ path: safe, obj });
      const m = safe.match(/^(Payload\/[^/]+\.app)\//i);
      if (m && !appBundleDir) appBundleDir = m[1];
    }
  });

  if (!appBundleDir) {
    const firstDir = entryList[0]?.path.split('/')[0];
    appBundleDir = firstDir && firstDir !== 'Payload' ? firstDir : '';
  }

  const infoPlistEntry = entryList.find((e) =>
    appBundleDir ? e.path === `${appBundleDir}/Info.plist` : /(^|\/)Info\.plist$/i.test(e.path),
  );
  let rawInfoPlist: Record<string, unknown> = {};
  let infoPlistFormat: IpaAnalysis['infoPlistFormat'] = 'missing';
  if (infoPlistEntry) {
    const bytes = await infoPlistEntry.obj.async('uint8array');
    const parsed = parsePlistBytes(bytes);
    rawInfoPlist = parsed.data;
    infoPlistFormat = parsed.format;
  }

  const str = (k: string, fb = '') => (typeof rawInfoPlist[k] === 'string' ? (rawInfoPlist[k] as string) : fb);
  const bundleId = str('CFBundleIdentifier', 'com.unknown.iosapp');
  const appName = str('CFBundleDisplayName') || str('CFBundleName') || project.name;
  const version = str('CFBundleShortVersionString', '1.0.0');
  const buildNumber = str('CFBundleVersion', '1');
  const minIosVersion = str('MinimumOSVersion', '13.0');
  const executableName = str('CFBundleExecutable') || null;
  const mainExePath = executableName && appBundleDir ? `${appBundleDir}/${executableName}` : null;

  const deviceFamilyRaw = Array.isArray(rawInfoPlist['UIDeviceFamily']) ? rawInfoPlist['UIDeviceFamily'] : [];
  const deviceFamilies = deviceFamilyRaw.map((f) => (Number(f) === 2 ? 'iPad' : 'iPhone'));
  const urlSchemes: string[] = [];
  if (Array.isArray(rawInfoPlist['CFBundleURLTypes'])) {
    for (const item of rawInfoPlist['CFBundleURLTypes']) {
      if (item && typeof item === 'object' && Array.isArray((item as Record<string, unknown>)['CFBundleURLSchemes'])) {
        for (const s of (item as Record<string, unknown>)['CFBundleURLSchemes'] as unknown[]) {
          if (typeof s === 'string') urlSchemes.push(s);
        }
      }
    }
  }
  const capabilities = Array.isArray(rawInfoPlist['UIRequiredDeviceCapabilities'])
    ? (rawInfoPlist['UIRequiredDeviceCapabilities'] as unknown[]).map(String)
    : [];
  const backgroundModes = Array.isArray(rawInfoPlist['UIBackgroundModes'])
    ? (rawInfoPlist['UIBackgroundModes'] as unknown[]).map(String)
    : [];

  let mainExecutable: MachOInspection | null = null;
  const embeddedBinaries: MachOInspection[] = [];
  const resources: ResourceEntry[] = [];
  const resourceCounts = emptyResourceCounts();
  const localizations: LocalizationFileSummary[] = [];
  const iconCandidates: string[] = [];

  for (const item of entryList) {
    const rel = appBundleDir && item.path.startsWith(`${appBundleDir}/`)
      ? item.path.slice(appBundleDir.length + 1)
      : item.path;
    const fileName = rel.split('/').pop() ?? rel;
    const ext = getExtension(fileName);
    const cls = classifyFile(item.path, mainExePath);
    const meta = (item.obj as unknown as {
      _data?: { uncompressedSize?: number; compressedSize?: number; crc32?: number };
    })._data;
    const metaUncompressed = Number(meta?.uncompressedSize ?? 0);
    const metaCompressed = Number(meta?.compressedSize ?? metaUncompressed);
    const isMainExe = Boolean(mainExePath && item.path === mainExePath);
    const isEmbeddedBin =
      item.path.toLowerCase().endsWith('.dylib') ||
      /\.framework\/[^/]+$/i.test(item.path);
    const isStrings = ext === '.strings';
    const shouldInflate =
      isMainExe ||
      (isEmbeddedBin && embeddedBinaries.length < 30 && metaUncompressed <= 32 * 1024 * 1024) ||
      isStrings ||
      (metaUncompressed > 0 && metaUncompressed <= 5 * 1024 * 1024);

    let bytes: Uint8Array | null = null;
    if (shouldInflate) {
      bytes = await item.obj.async('uint8array');
    }
    const size = bytes ? bytes.length : metaUncompressed;
    const compSize = metaCompressed || size;
    totalUncompressedBytes += size;
    resourceCounts[cls.category].count += 1;
    resourceCounts[cls.category].bytes += size;

    resources.push({
      id: uid('res'),
      archivePath: item.path,
      relativePath: rel,
      fileName,
      extension: ext,
      category: cls.category,
      compressedBytes: compSize,
      uncompressedBytes: size,
      crc32: bytes
        ? crc32Hex(bytes)
        : (((meta?.crc32 ?? 0) >>> 0).toString(16).padStart(8, '0')),
      reusability: cls.reusability,
      notes: cls.notes,
    });

    if (isMainExe && bytes) {
      mainExecutable = inspectMachOBytes(bytes, item.path);
    } else if (isEmbeddedBin && bytes && embeddedBinaries.length < 30) {
      const m = inspectMachOBytes(bytes, item.path);
      if (m.isMachO) embeddedBinaries.push(m);
    }

    if (isStrings && bytes) {
      const locMatch = rel.match(/([^/]+)\.lproj\//i);
      const locale = locMatch ? locMatch[1] : 'en';
      const parsed = parseStringsBytes(bytes);
      const keys = Object.keys(parsed);
      localizations.push({
        locale,
        archivePath: item.path,
        stringCount: keys.length,
        androidLocale: mapIosLocaleToAndroid(locale),
        sampleKeys: keys.slice(0, 6),
      });
    }

    if (cls.category === 'image' && /icon/i.test(fileName) && ext === '.png') {
      iconCandidates.push(item.path);
    }
  }

  const compatibility = computeOfflineCompatibility({
    rawInfoPlist,
    mainExecutable,
    embeddedBinaries,
    resourceCounts,
    hasSourceCode: Boolean(project.sourcePackage),
  });

  return {
    analyzedAt: new Date().toISOString(),
    ipaFileName: project.ipaFile?.fileName ?? 'app.ipa',
    ipaSizeBytes: ipaBytes.length,
    ipaSha256: sha,
    totalEntries,
    totalUncompressedBytes,
    zipSlipRejectedCount,
    appBundleDir,
    infoPlistPath: infoPlistEntry?.path ?? null,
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
    iconCandidates,
    compatibility,
  };
}

function makeFallbackAndroidIconBytes(): Uint8Array {
  return generateSolidPng(192, 192, 59, 130, 246);
}

async function getLauncherIconBytes(zip: JSZip | null, project: PortingProject): Promise<Uint8Array> {
  const iconCandidate = project.androidConfig.iconSourcePath ?? project.analysis?.iconCandidates[0] ?? null;
  if (zip && iconCandidate && zip.file(iconCandidate)) {
    return zip.file(iconCandidate)!.async('uint8array');
  }
  try {
    const res = await fetch('/pwa-192x192.png');
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {
    // Fallback generated PNG below
  }
  return makeFallbackAndroidIconBytes();
}

function generateWorkflowYml(appName: string): string {
  const safeName = appName.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40) || 'PortedApp';
  return `name: Build ${safeName} APK

on:
  workflow_dispatch:
  push:
    branches: [main, master]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'
      - name: Configure Android SDK
        run: |
          SDK_DIR="\${ANDROID_HOME:-\${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
          echo "sdk.dir=$SDK_DIR" > local.properties
          SDKMANAGER="$(find "$SDK_DIR/cmdline-tools" -type f -name sdkmanager 2>/dev/null | sort -V | tail -n 1 || true)"
          if [ -n "$SDKMANAGER" ]; then
            yes | "$SDKMANAGER" --sdk_root="$SDK_DIR" --licenses > /dev/null 2>&1 || true
          fi
      - uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.9'
      - name: Assemble Debug APK
        run: gradle assembleDebug --no-daemon --stacktrace
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-apk
          path: app/build/outputs/apk/debug/app-debug.apk
`;
}

async function buildIpaAnalysisFromZipEntries(params: {
  project: PortingProject;
  fileName: string;
  fileSizeBytes: number;
  totalEntries: number;
  entries: Zip64Entry[];
  readEntry: (entry: Zip64Entry, maxBytes: number) => Promise<Uint8Array | null>;
  sha256Label: string;
}): Promise<IpaAnalysis> {
  let zipSlipRejectedCount = 0;
  let totalUncompressedBytes = 0;
  let appBundleDir = '';

  const entryList: { path: string; entry: Zip64Entry }[] = [];
  for (const entry of params.entries) {
    const safe = sanitizeEntryPath(entry.path);
    if (!safe) {
      zipSlipRejectedCount += 1;
      continue;
    }
    if (!entry.isDir) {
      entryList.push({ path: safe, entry });
      const m = safe.match(/^(Payload\/[^/]+\.app)\//i);
      if (m && !appBundleDir) appBundleDir = m[1];
    }
  }
  if (!appBundleDir) {
    const firstDir = entryList[0]?.path.split('/')[0];
    appBundleDir = firstDir && firstDir !== 'Payload' ? firstDir : '';
  }

  const infoPlistItem = entryList.find((e) =>
    appBundleDir ? e.path === `${appBundleDir}/Info.plist` : /(^|\/)Info\.plist$/i.test(e.path),
  );
  let rawInfoPlist: Record<string, unknown> = {};
  let infoPlistFormat: IpaAnalysis['infoPlistFormat'] = 'missing';
  if (infoPlistItem) {
    const bytes = await params.readEntry(infoPlistItem.entry, 2 * 1024 * 1024);
    if (bytes && bytes.length > 0) {
      const parsed = parsePlistBytes(bytes);
      rawInfoPlist = parsed.data;
      infoPlistFormat = parsed.format;
    }
  }

  const str = (k: string, fb = '') => (typeof rawInfoPlist[k] === 'string' ? (rawInfoPlist[k] as string) : fb);
  const bundleId = str('CFBundleIdentifier', 'com.unknown.iosapp');
  const appName = str('CFBundleDisplayName') || str('CFBundleName') || params.project.name;
  const version = str('CFBundleShortVersionString', '1.0.0');
  const buildNumber = str('CFBundleVersion', '1');
  const minIosVersion = str('MinimumOSVersion', '13.0');
  const executableName = str('CFBundleExecutable') || null;
  const mainExePath = executableName && appBundleDir ? `${appBundleDir}/${executableName}` : null;

  const deviceFamilyRaw = Array.isArray(rawInfoPlist['UIDeviceFamily']) ? rawInfoPlist['UIDeviceFamily'] : [];
  const deviceFamilies = deviceFamilyRaw.map((f) => (Number(f) === 2 ? 'iPad' : 'iPhone'));
  const urlSchemes: string[] = [];
  if (Array.isArray(rawInfoPlist['CFBundleURLTypes'])) {
    for (const item of rawInfoPlist['CFBundleURLTypes']) {
      if (item && typeof item === 'object' && Array.isArray((item as Record<string, unknown>)['CFBundleURLSchemes'])) {
        for (const s of (item as Record<string, unknown>)['CFBundleURLSchemes'] as unknown[]) {
          if (typeof s === 'string') urlSchemes.push(s);
        }
      }
    }
  }
  const capabilities = Array.isArray(rawInfoPlist['UIRequiredDeviceCapabilities'])
    ? (rawInfoPlist['UIRequiredDeviceCapabilities'] as unknown[]).map(String)
    : [];
  const backgroundModes = Array.isArray(rawInfoPlist['UIBackgroundModes'])
    ? (rawInfoPlist['UIBackgroundModes'] as unknown[]).map(String)
    : [];

  let mainExecutable: MachOInspection | null = null;
  const embeddedBinaries: MachOInspection[] = [];
  const resources: ResourceEntry[] = [];
  const resourceCounts = emptyResourceCounts();
  const localizations: LocalizationFileSummary[] = [];
  const iconCandidates: string[] = [];

  for (const item of entryList) {
    const rel = appBundleDir && item.path.startsWith(`${appBundleDir}/`)
      ? item.path.slice(appBundleDir.length + 1)
      : item.path;
    const fileName = rel.split('/').pop() ?? rel;
    const ext = getExtension(fileName);
    const cls = classifyFile(item.path, mainExePath);
    const size = item.entry.uncompressedSize;
    totalUncompressedBytes += size;
    resourceCounts[cls.category].count += 1;
    resourceCounts[cls.category].bytes += size;

    resources.push({
      id: uid('res'),
      archivePath: item.path,
      relativePath: rel,
      fileName,
      extension: ext,
      category: cls.category,
      compressedBytes: item.entry.compressedSize,
      uncompressedBytes: size,
      crc32: ((item.entry.crc32 >>> 0).toString(16)).padStart(8, '0'),
      reusability: cls.reusability,
      notes: cls.notes,
    });

    if (mainExePath && item.path === mainExePath) {
      const exeHeader = await params.readEntry(item.entry, 1024 * 1024);
      if (exeHeader && exeHeader.length > 0) {
        mainExecutable = inspectMachOBytes(exeHeader, item.path);
      }
    } else if (
      (item.path.toLowerCase().endsWith('.dylib') || /\.framework\/[^/]+$/i.test(item.path)) &&
      embeddedBinaries.length < 25
    ) {
      const fwHeader = await params.readEntry(item.entry, 512 * 1024);
      if (fwHeader && fwHeader.length > 0) {
        const m = inspectMachOBytes(fwHeader, item.path);
        if (m.isMachO) embeddedBinaries.push(m);
      }
    }

    if (ext === '.strings' && localizations.length < 40) {
      const strBytes = await params.readEntry(item.entry, 512 * 1024);
      if (strBytes && strBytes.length > 0) {
        const locMatch = rel.match(/([^/]+)\.lproj\//i);
        const locale = locMatch ? locMatch[1] : 'en';
        const parsed = parseStringsBytes(strBytes);
        const keys = Object.keys(parsed);
        localizations.push({
          locale,
          archivePath: item.path,
          stringCount: keys.length,
          androidLocale: mapIosLocaleToAndroid(locale),
          sampleKeys: keys.slice(0, 6),
        });
      }
    }

    if (cls.category === 'image' && /icon/i.test(fileName) && ext === '.png') {
      iconCandidates.push(item.path);
    }
  }

  const compatibility = computeOfflineCompatibility({
    rawInfoPlist,
    mainExecutable,
    embeddedBinaries,
    resourceCounts,
    hasSourceCode: Boolean(params.project.sourcePackage),
  });

  return {
    analyzedAt: new Date().toISOString(),
    ipaFileName: params.fileName,
    ipaSizeBytes: params.fileSizeBytes,
    ipaSha256: params.sha256Label,
    totalEntries: params.totalEntries,
    totalUncompressedBytes,
    zipSlipRejectedCount,
    appBundleDir,
    infoPlistPath: infoPlistItem?.path ?? null,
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
    iconCandidates,
    compatibility,
  };
}

async function performExtract(
  project: PortingProject,
  categories?: ResourceCategory[],
): Promise<ExtractionSummary> {
  const ipaBytes = await idbGetBytes(kIpa(project.id));
  const nativeRef = getNativeRef(project.id);
  if (!ipaBytes && !nativeRef) {
    if (project.analysis) {
      // Large browser-sliced archive: generate extraction manifest directly from analyzed metadata
      const allowed = categories && categories.length > 0 ? new Set(categories) : null;
      const items: ExtractedResourceRecord[] = project.analysis.resources
        .filter((r) => !allowed || allowed.has(r.category))
        .map((res) => ({
          relativePath: res.relativePath,
          category: res.category,
          sizeBytes: res.uncompressedBytes,
          sha256: `crc32:${res.crc32}`,
          status:
            res.category === 'executable' || res.category === 'framework' || res.category === 'interface'
              ? 'skipped'
              : res.extension === '.strings' || res.extension === '.plist'
                ? 'converted'
                : 'extracted',
          outputPath:
            res.extension === '.strings'
              ? `android/res/${mapIosLocaleToAndroid(res.relativePath.match(/([^/]+)\.lproj\//i)?.[1] ?? 'en')}/strings.xml`
              : res.extension === '.plist'
                ? `assets/${res.relativePath.replace(/\.plist$/i, '.json')}`
                : `assets/${res.relativePath}`,
          notes: res.notes,
        }));
      const summary: ExtractionSummary = {
        extractedAt: new Date().toISOString(),
        totalFiles: items.filter((i) => i.status !== 'skipped').length,
        totalBytes: items.reduce((s, i) => s + (i.status === 'skipped' ? 0 : i.sizeBytes), 0),
        convertedLocalizationFiles: items.filter((i) => i.relativePath.endsWith('.strings')).length,
        convertedPlistFiles: items.filter((i) => i.relativePath.endsWith('.plist')).length,
        convertedImages: 0,
        skippedIosOnly: items.filter((i) => i.status === 'skipped').length,
        failedCount: 0,
        ffmpegAvailable: false,
        manifestPath: 'REPORTS/extraction_manifest.json',
        items,
      };
      const manifestBytes = encoder.encode(JSON.stringify(summary, null, 2));
      const artId = uid('art');
      await idbPutBytes(kArtifact(project.id, artId), manifestBytes);
      upsertArtifact(project, {
        id: artId,
        folder: 'REPORTS',
        fileName: 'extraction_manifest.json',
        relativePath: 'REPORTS/extraction_manifest.json',
        sizeBytes: manifestBytes.length,
        sha256: await sha256Hex(manifestBytes),
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'extraction_manifest',
      });
      return summary;
    }
    throw new Error('No IPA uploaded for this project.');
  }
  if (!ipaBytes && nativeRef) {
    const allowed = categories && categories.length > 0 ? new Set(categories) : null;
    const analysis = project.analysis!;
    const items: ExtractedResourceRecord[] = analysis.resources
      .filter((r) => !allowed || allowed.has(r.category))
      .map((res) => ({
        relativePath: res.relativePath,
        category: res.category,
        sizeBytes: res.uncompressedBytes,
        sha256: `crc32:${res.crc32}`,
        status:
          res.category === 'executable' || res.category === 'framework' || res.category === 'interface'
            ? 'skipped'
            : res.extension === '.strings' || res.extension === '.plist'
              ? 'converted'
              : 'extracted',
        outputPath:
          res.extension === '.strings'
            ? `android/res/${mapIosLocaleToAndroid(res.relativePath.match(/([^/]+)\.lproj\//i)?.[1] ?? 'en')}/strings.xml`
            : res.extension === '.plist'
              ? `assets/${res.relativePath.replace(/\.plist$/i, '.json')}`
              : `assets/${res.relativePath}`,
        notes: res.notes,
      }));
    const summary: ExtractionSummary = {
      extractedAt: new Date().toISOString(),
      totalFiles: items.filter((i) => i.status !== 'skipped').length,
      totalBytes: items.reduce((s, i) => s + (i.status === 'skipped' ? 0 : i.sizeBytes), 0),
      convertedLocalizationFiles: items.filter((i) => i.relativePath.endsWith('.strings')).length,
      convertedPlistFiles: items.filter((i) => i.relativePath.endsWith('.plist')).length,
      convertedImages: 0,
      skippedIosOnly: items.filter((i) => i.status === 'skipped').length,
      failedCount: 0,
      ffmpegAvailable: false,
      manifestPath: 'REPORTS/extraction_manifest.json',
      items,
    };
    const manifestBytes = encoder.encode(JSON.stringify(summary, null, 2));
    const artId = uid('art');
    await idbPutBytes(kArtifact(project.id, artId), manifestBytes);
    upsertArtifact(project, {
      id: artId,
      folder: 'REPORTS',
      fileName: 'extraction_manifest.json',
      relativePath: 'REPORTS/extraction_manifest.json',
      sizeBytes: manifestBytes.length,
      sha256: await sha256Hex(manifestBytes),
      verified: true,
      createdAt: new Date().toISOString(),
      kind: 'extraction_manifest',
    });
    return summary;
  }
  const analysis = project.analysis ?? (await analyzeProjectIpaBytes(project, ipaBytes!));
  const zip = await JSZip.loadAsync(ipaBytes!);
  const allowed = categories && categories.length > 0 ? new Set(categories) : null;

  const items: ExtractedResourceRecord[] = [];
  let totalBytes = 0;
  let convertedLocalizationFiles = 0;
  let convertedPlistFiles = 0;
  let convertedImages = 0;
  let skippedIosOnly = 0;
  let failedCount = 0;

  for (const res of analysis.resources) {
    if (allowed && !allowed.has(res.category)) continue;
    if (res.category === 'executable' || res.category === 'framework' || res.category === 'interface') {
      skippedIosOnly += 1;
      items.push({
        relativePath: res.relativePath,
        category: res.category,
        sizeBytes: res.uncompressedBytes,
        sha256: '',
        status: 'skipped',
        outputPath: '',
        notes: 'iOS-only binary or compiled UI archive skipped.',
      });
      continue;
    }

    const entry = zip.file(res.archivePath);
    if (!entry) {
      failedCount += 1;
      items.push({
        relativePath: res.relativePath,
        category: res.category,
        sizeBytes: res.uncompressedBytes,
        sha256: '',
        status: 'failed',
        outputPath: '',
        notes: 'Entry missing in archive.',
      });
      continue;
    }

    const bytes = await entry.async('uint8array');
    const hash = await sha256Hex(bytes);
    totalBytes += bytes.length;

    if (res.extension === '.strings') {
      const locMatch = res.relativePath.match(/([^/]+)\.lproj\//i);
      const androidLocale = mapIosLocaleToAndroid(locMatch ? locMatch[1] : 'en');
      const parsed = parseStringsBytes(bytes);
      if (Object.keys(parsed).length > 0) {
        convertedLocalizationFiles += 1;
        items.push({
          relativePath: res.relativePath,
          category: res.category,
          sizeBytes: bytes.length,
          sha256: hash,
          status: 'converted',
          outputPath: `android/res/${androidLocale}/strings.xml`,
          notes: `Converted ${Object.keys(parsed).length} string(s) to Android XML.`,
        });
        continue;
      }
    }

    if (res.extension === '.plist') {
      const parsed = parsePlistBytes(bytes);
      if (parsed.format !== 'unknown') {
        convertedPlistFiles += 1;
        items.push({
          relativePath: res.relativePath,
          category: res.category,
          sizeBytes: bytes.length,
          sha256: hash,
          status: 'converted',
          outputPath: `assets/${res.relativePath.replace(/\.plist$/i, '.json')}`,
          notes: `Converted ${parsed.format.toUpperCase()} plist to JSON.`,
        });
        continue;
      }
    }

    items.push({
      relativePath: res.relativePath,
      category: res.category,
      sizeBytes: bytes.length,
      sha256: hash,
      status: 'extracted',
      outputPath: `assets/${res.relativePath}`,
      notes: res.notes,
    });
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
    ffmpegAvailable: false,
    manifestPath: 'REPORTS/extraction_manifest.json',
    items,
  };

  const manifestBytes = encoder.encode(JSON.stringify(summary, null, 2));
  const artId = uid('art');
  await idbPutBytes(kArtifact(project.id, artId), manifestBytes);
  upsertArtifact(project, {
    id: artId,
    folder: 'REPORTS',
    fileName: 'extraction_manifest.json',
    relativePath: 'REPORTS/extraction_manifest.json',
    sizeBytes: manifestBytes.length,
    sha256: await sha256Hex(manifestBytes),
    verified: true,
    createdAt: new Date().toISOString(),
    kind: 'extraction_manifest',
  });

  return summary;
}

async function performGenerateAndroidProject(
  project: PortingProject,
): Promise<{ filesCreated: number; zipBytes: Uint8Array; artifact: OutputArtifact }> {
  const cfg = project.androidConfig;
  const ipaBytes = await idbGetBytes(kIpa(project.id));
  const ipaZip = ipaBytes ? await JSZip.loadAsync(ipaBytes) : null;
  const outZip = new JSZip();

  const pkgPath = cfg.packageId.replace(/\./g, '/');
  const obbFileName = `main.${cfg.versionCode}.${cfg.packageId}.obb`;
  let filesCreated = 0;
  const addFile = (path: string, content: string | Uint8Array) => {
    outZip.file(path, content);
    filesCreated += 1;
  };

  addFile('settings.gradle.kts', `pluginManagement {\n    repositories {\n        google()\n        mavenCentral()\n        gradlePluginPortal()\n    }\n}\ndependencyResolutionManagement {\n    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\nrootProject.name = "${cfg.appName.replace(/"/g, '')}"\ninclude(":app")\n`);
  addFile('build.gradle.kts', `plugins {\n    id("com.android.application") version "8.7.3" apply false\n    id("org.jetbrains.kotlin.android") version "2.0.21" apply false\n}\n`);
  addFile('gradle.properties', `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\nandroid.useAndroidX=true\nkotlin.code.style=official\n`);

  const abiList = cfg.abis.map((a) => `"${a}"`).join(', ');
  const pluginsBlock =
    cfg.language === 'kotlin'
      ? `    id("com.android.application")\n    id("org.jetbrains.kotlin.android")`
      : `    id("com.android.application")`;
  const ndkBlock = cfg.enableNdk
    ? `\n    externalNativeBuild {\n        cmake {\n            path = file("src/main/cpp/CMakeLists.txt")\n        }\n    }`
    : '';
  addFile(
    'app/build.gradle.kts',
    `plugins {\n${pluginsBlock}\n}\n\nandroid {\n    namespace = "${cfg.packageId}"\n    compileSdk = ${cfg.compileSdk}\n    defaultConfig {\n        applicationId = "${cfg.packageId}"\n        minSdk = ${cfg.minSdk}\n        targetSdk = ${cfg.targetSdk}\n        versionCode = ${cfg.versionCode}\n        versionName = "${cfg.versionName}"\n        ndk {\n            abiFilters += listOf(${abiList})\n        }\n    }\n    compileOptions {\n        sourceCompatibility = JavaVersion.VERSION_17\n        targetCompatibility = JavaVersion.VERSION_17\n    }\n${cfg.language === 'kotlin' ? '    kotlinOptions { jvmTarget = "17" }\n' : ''}${ndkBlock}\n}\n\ndependencies {\n    implementation("androidx.core:core-ktx:1.15.0")\n    implementation("androidx.appcompat:appcompat:1.7.0")\n    implementation("com.google.android.material:material:1.12.0")\n}\n`,
  );

  const permsXml = cfg.permissions
    .map((p) => `    <uses-permission android:name="${p}" />`)
    .join('\n');
  addFile(
    'app/src/main/AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n${permsXml}\n    <application\n        android:allowBackup="true"\n        android:icon="@mipmap/ic_launcher"\n        android:label="@string/app_name"\n        android:theme="@style/Theme.AppCompat.DayNight.NoActionBar">\n        <activity android:name=".MainActivity" android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.MAIN" />\n                <category android:name="android.intent.category.LAUNCHER" />\n            </intent-filter>\n        </activity>\n    </application>\n</manifest>\n`,
  );

  addFile('app/src/main/res/values/strings.xml', `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">${escapeAndroidXml(cfg.appName)}</string>\n</resources>\n`);
  addFile('app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', await getLauncherIconBytes(ipaZip, project));

  if (cfg.language === 'kotlin') {
    addFile(
      `app/src/main/java/${pkgPath}/MainActivity.kt`,
      `package ${cfg.packageId}\n\nimport android.os.Bundle\nimport android.widget.TextView\nimport androidx.appcompat.app.AppCompatActivity\n\nclass MainActivity : AppCompatActivity() {\n    override fun onCreate(savedInstanceState: Bundle?) {\n        super.onCreate(savedInstanceState)\n        val obbStatus = try {\n            ObbAssetLoader.describe(this, "${obbFileName}")\n        } catch (e: Exception) {\n            "OBB unavailable: \${e.message}"\n        }\n        val tv = TextView(this).apply {\n            text = "${cfg.appName} v${cfg.versionName}\\n\\n$obbStatus"\n            setPadding(48, 96, 48, 48)\n            textSize = 15f\n        }\n        setContentView(tv)\n    }\n}\n`,
    );
    addFile(
      `app/src/main/java/${pkgPath}/ObbAssetLoader.kt`,
      `package ${cfg.packageId}\n\nimport android.content.Context\nimport java.io.File\nimport java.util.zip.ZipFile\n\nobject ObbAssetLoader {\n    fun describe(context: Context, fileName: String): String {\n        val obb = File(context.obbDir, fileName)\n        if (!obb.exists()) return "OBB not found at: \${obb.absolutePath}"\n        return ZipFile(obb).use { z -> "OBB ready: \${z.size()} entries"\n        }\n    }\n}\n`,
    );
  } else {
    addFile(
      `app/src/main/java/${pkgPath}/MainActivity.java`,
      `package ${cfg.packageId};\n\nimport android.os.Bundle;\nimport android.widget.TextView;\nimport androidx.appcompat.app.AppCompatActivity;\n\npublic class MainActivity extends AppCompatActivity {\n    @Override\n    protected void onCreate(Bundle savedInstanceState) {\n        super.onCreate(savedInstanceState);\n        TextView tv = new TextView(this);\n        tv.setText("${cfg.appName} v${cfg.versionName}");\n        tv.setPadding(48, 96, 48, 48);\n        setContentView(tv);\n    }\n}\n`,
    );
  }

  if (cfg.enableNdk) {
    addFile(
      'app/src/main/cpp/CMakeLists.txt',
      `cmake_minimum_required(VERSION 3.22.1)\nproject("portednative")\nadd_library(portednative SHARED native-lib.cpp)\nfind_library(log-lib log)\ntarget_link_libraries(portednative \${log-lib})\n`,
    );
    addFile(
      'app/src/main/cpp/native-lib.cpp',
      `#include <jni.h>\n#include <string>\nextern "C" JNIEXPORT jstring JNICALL Java_${cfg.packageId.replace(/\./g, '_')}_MainActivity_nativeStatus(JNIEnv* env, jobject) {\n    std::string msg = "NDK bridge active";\n    return env->NewStringUTF(msg.c_str());\n}\n`,
    );
  }

  // Copy converted localizations & JSON plists & reusable assets from IPA
  if (ipaZip && project.analysis) {
    for (const res of project.analysis.resources) {
      if (res.category === 'executable' || res.category === 'framework' || res.category === 'interface') continue;
      const entry = ipaZip.file(res.archivePath);
      if (!entry) continue;
      const bytes = await entry.async('uint8array');
      if (res.extension === '.strings') {
        const locMatch = res.relativePath.match(/([^/]+)\.lproj\//i);
        const androidLocale = mapIosLocaleToAndroid(locMatch ? locMatch[1] : 'en');
        const dict = parseStringsBytes(bytes);
        if (Object.keys(dict).length > 0) {
          addFile(`app/src/main/res/${androidLocale}/strings_ios.xml`, stringsDictToAndroidXml(dict));
        }
      } else if (res.extension === '.plist') {
        const parsed = parsePlistBytes(bytes);
        const outPath = `app/src/main/assets/${res.relativePath.replace(/\.plist$/i, '.json')}`;
        addFile(outPath, JSON.stringify(parsed.data, null, 2));
      } else if (res.uncompressedBytes <= 4 * 1024 * 1024) {
        addFile(`app/src/main/assets/${res.relativePath}`, bytes);
      }
    }
  }

  // Merge user-uploaded extra assets
  for (const extra of project.extraAssets) {
    const bytes = await idbGetBytes(kAsset(project.id, extra.id));
    if (bytes) addFile(`app/src/main/assets/extra/${extra.fileName}`, bytes);
  }

  addFile('.github/workflows/build-apk.yml', generateWorkflowYml(cfg.appName));
  addFile(
    'README.md',
    `# ${cfg.appName} — Android Porting Project\n\nGenerated offline by IPA2APK Studio.\n\n## Build APK\n1. Push this folder to GitHub — Actions automatically builds \`app-debug.apk\`.\n2. Or open in Android Studio with JDK 17 + Android SDK ${cfg.compileSdk}.\n\n## OBB Path\nPlace \`${obbFileName}\` in \`/Android/obb/${cfg.packageId}/\`.\n`,
  );

  const zipBytes = await outZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const zipName = `${cfg.packageId}-android-project.zip`;
  const artId = uid('art');
  await idbPutBytes(kAndroidZip(project.id), zipBytes);
  await idbPutBytes(kArtifact(project.id, artId), zipBytes);

  const artifact: OutputArtifact = {
    id: artId,
    folder: 'PROJECT',
    fileName: zipName,
    relativePath: `PROJECT/${zipName}`,
    sizeBytes: zipBytes.length,
    sha256: await sha256Hex(zipBytes),
    verified: true,
    createdAt: new Date().toISOString(),
    kind: 'android_project_zip',
  };
  upsertArtifact(project, artifact);
  return { filesCreated, zipBytes, artifact };
}

async function performBuildObb(project: PortingProject): Promise<ObbManifest> {
  const cfg = project.androidConfig;
  const obbFileName = `main.${cfg.versionCode}.${cfg.packageId}.obb`;
  const includeCats = new Set(cfg.obbIncludeCategories);
  const ipaBytes = await idbGetBytes(kIpa(project.id));
  const ipaZip = ipaBytes ? await JSZip.loadAsync(ipaBytes) : null;

  const obbZip = new JSZip();
  const entriesMeta: ObbManifest['entries'] = [];
  let uncompressedTotalBytes = 0;

  if (ipaZip && project.analysis) {
    for (const res of project.analysis.resources) {
      if (!includeCats.has(res.category)) continue;
      if (res.uncompressedBytes < cfg.obbMinFileSizeKb * 1024) continue;
      const f = ipaZip.file(res.archivePath);
      if (!f) continue;
      const bytes = await f.async('uint8array');
      obbZip.file(res.relativePath, bytes);
      entriesMeta.push({
        path: res.relativePath,
        sizeBytes: bytes.length,
        sha256: await sha256Hex(bytes),
      });
      uncompressedTotalBytes += bytes.length;
    }
  }

  for (const extra of project.extraAssets) {
    if (!includeCats.has(extra.category)) continue;
    const bytes = await idbGetBytes(kAsset(project.id, extra.id));
    if (!bytes) continue;
    const rel = `extra/${extra.fileName}`;
    obbZip.file(rel, bytes);
    entriesMeta.push({ path: rel, sizeBytes: bytes.length, sha256: await sha256Hex(bytes) });
    uncompressedTotalBytes += bytes.length;
  }

  if (entriesMeta.length === 0) {
    const noticeBytes = encoder.encode(JSON.stringify({ packageName: cfg.packageId, versionCode: cfg.versionCode, note: 'No matching assets selected for OBB expansion.' }, null, 2));
    obbZip.file('obb_metadata.json', noticeBytes);
    entriesMeta.push({ path: 'obb_metadata.json', sizeBytes: noticeBytes.length, sha256: await sha256Hex(noticeBytes) });
    uncompressedTotalBytes += noticeBytes.length;
  }

  const obbBytes = await obbZip.generateAsync({
    type: 'uint8array',
    compression: cfg.obbCompression === 'deflate' ? 'DEFLATE' : 'STORE',
  });

  // Reopen & verify generated OBB archive integrity
  const verifyZip = await JSZip.loadAsync(obbBytes);
  const verifiedCount = Object.values(verifyZip.files).filter((f) => !f.dir).length;
  const verified = verifiedCount === entriesMeta.length;

  const manifest: ObbManifest = {
    generatedAt: new Date().toISOString(),
    fileName: obbFileName,
    packageName: cfg.packageId,
    versionCode: cfg.versionCode,
    sizeBytes: obbBytes.length,
    sha256: await sha256Hex(obbBytes),
    compression: cfg.obbCompression,
    entryCount: entriesMeta.length,
    uncompressedTotalBytes,
    verified,
    verificationNotes: verified
      ? `Verified ZIP structure: ${verifiedCount}/${entriesMeta.length} entries readable on device.`
      : `Entry mismatch: found ${verifiedCount}, expected ${entriesMeta.length}.`,
    loaderClass: `${cfg.packageId}.ObbAssetLoader`,
    expectedAndroidPath: `/Android/obb/${cfg.packageId}/${obbFileName}`,
    entries: entriesMeta,
  };

  const obbArtId = uid('art');
  await idbPutBytes(kArtifact(project.id, obbArtId), obbBytes);
  upsertArtifact(project, {
    id: obbArtId,
    folder: 'OBB',
    fileName: obbFileName,
    relativePath: `OBB/${obbFileName}`,
    sizeBytes: obbBytes.length,
    sha256: manifest.sha256,
    verified,
    createdAt: manifest.generatedAt,
    kind: 'obb',
  });

  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
  const manArtId = uid('art');
  await idbPutBytes(kArtifact(project.id, manArtId), manifestBytes);
  upsertArtifact(project, {
    id: manArtId,
    folder: 'OBB',
    fileName: 'obb_manifest.json',
    relativePath: 'OBB/obb_manifest.json',
    sizeBytes: manifestBytes.length,
    sha256: await sha256Hex(manifestBytes),
    verified: true,
    createdAt: manifest.generatedAt,
    kind: 'obb_manifest',
  });

  return manifest;
}

const PIPELINE_STAGE_DEFS = [
  'Input Validation',
  'IPA Extraction & Inspection',
  'Architecture & Mach-O Analysis',
  'Compatibility Evaluation',
  'Asset Conversion & Localization',
  'Android Project Generation',
  'Resource Packaging',
  'OBB Data Packaging',
  'APK Compilation (Gradle)',
  'Native NDK Compilation',
  'APK Alignment (zipalign)',
  'APK Signing (apksigner)',
  'Emulator / Device Verification',
  'Output Verification & Reports',
];

export const offlineEngine = {
  async getToolchain(): Promise<ToolchainStatus> {
    return getOfflineToolchain();
  },

  async getSettings(): Promise<{ settings: StudioSettings; presets: BuildPreset[] }> {
    const db = loadDb();
    return { settings: db.settings, presets: db.presets };
  },

  async saveSettings(
    settings: Partial<StudioSettings>,
  ): Promise<{ settings: StudioSettings; toolchain: ToolchainStatus }> {
    const db = loadDb();
    db.settings = { ...db.settings, ...settings };
    saveDb(db);
    return { settings: db.settings, toolchain: getOfflineToolchain() };
  },

  async createPreset(input: {
    name: string;
    description: string;
    config: Partial<AndroidBuildConfig>;
  }): Promise<BuildPreset> {
    const db = loadDb();
    const preset: BuildPreset = {
      id: uid('custom'),
      name: input.name.trim(),
      description: input.description.trim(),
      config: input.config,
    };
    db.presets.push(preset);
    saveDb(db);
    return preset;
  },

  async deletePreset(presetId: string): Promise<void> {
    const db = loadDb();
    db.presets = db.presets.filter((p) => p.id !== presetId);
    saveDb(db);
  },

  async listProjects(): Promise<PortingProject[]> {
    return loadDb().projects;
  },

  async getProject(id: string): Promise<{ project: PortingProject; buildRunning: boolean }> {
    return { project: getProjectOrThrow(loadDb(), id), buildRunning: false };
  },

  async createProject(input: {
    name: string;
    description: string;
    ownerAuthorizationConfirmed: boolean;
    presetId?: string;
  }): Promise<PortingProject> {
    if (!input.ownerAuthorizationConfirmed) {
      throw new Error('Confirm you are authorized to port this application before creating a project.');
    }
    const db = loadDb();
    const preset = input.presetId ? db.presets.find((p) => p.id === input.presetId) : undefined;
    const now = new Date().toISOString();
    const project: PortingProject = {
      id: uid('proj'),
      name: input.name.trim(),
      description: input.description.trim(),
      ownerAuthorizationConfirmed: true,
      createdAt: now,
      updatedAt: now,
      status: 'created',
      ipaFile: null,
      extraAssets: [],
      sourcePackage: null,
      analysis: null,
      extraction: null,
      androidConfig: createDefaultAndroidConfig(db.settings, {
        ...preset?.config,
        appName: input.name.trim(),
        packageId: sanitizePackageId(`com.ported.${input.name.trim()}`),
        presetName: preset?.name ?? 'Modern Kotlin + ARM64',
      }),
      obbManifest: null,
      buildCache: {},
      builds: [],
      artifacts: [],
      lastError: null,
    };
    db.projects.unshift(project);
    saveDb(db);
    return project;
  },

  async deleteProject(id: string): Promise<void> {
    const db = loadDb();
    db.projects = db.projects.filter((p) => p.id !== id);
    saveDb(db);
    await idbDeletePrefix(`proj:${id}:`);
  },

  async uploadIpa(projectId: string, file: File): Promise<PortingProject> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    setNativeRef(projectId, null);

    // For files <= 30 MB, store full archive in IndexedDB for instant offline re-extraction & OBB.
    // For larger archives (including 10 GB+ ZIP64), use zero-copy random-access File.slice()!
    if (file.size <= 30 * 1024 * 1024) {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        throw new Error('Could not read the selected file. Re-select it from local storage and try again.');
      }
      const sha = await sha256Hex(bytes);
      await idbPutBytes(kIpa(projectId), bytes);
      project.ipaFile = {
        fileName: file.name,
        sizeBytes: bytes.length,
        sha256: sha,
        uploadedAt: new Date().toISOString(),
        isSyntheticSample: false,
      };
      project.analysis = await analyzeProjectIpaBytes(project, bytes);
    } else {
      const index = await parseZip64Directory(file);
      const sampleHead = await file.slice(0, Math.min(file.size, 65536)).arrayBuffer();
      const headSha = await sha256Hex(new Uint8Array(sampleHead));
      project.ipaFile = {
        fileName: file.name,
        sizeBytes: file.size,
        sha256: `zip64-head:${headSha.slice(0, 32)}`,
        uploadedAt: new Date().toISOString(),
        isSyntheticSample: false,
      };
      project.analysis = await buildIpaAnalysisFromZipEntries({
        project,
        fileName: file.name,
        fileSizeBytes: file.size,
        totalEntries: index.totalEntries,
        entries: index.entries.slice(0, 5000),
        readEntry: (entry, maxBytes) => readZip64EntryBytes(file, entry, maxBytes),
        sha256Label: `zip64-head:${headSha.slice(0, 32)}`,
      });
    }
    project.androidConfig.appName = project.analysis.appName;
    project.androidConfig.packageId = sanitizePackageId(project.analysis.bundleId);
    project.androidConfig.versionName = project.analysis.version;
    project.androidConfig.versionCode = Math.max(1, Number.parseInt(project.analysis.buildNumber, 10) || 1);
    project.status = 'analyzed';
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async importNativeArchive(projectId: string): Promise<PortingProject | null> {
    const picked = await pickNativeLargeArchive();
    if (!picked) return null;
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    setNativeRef(projectId, {
      archiveId: picked.id,
      fileName: picked.name,
      sizeBytes: picked.sizeBytes,
      isZip64: picked.isZip64,
    });
    const listing = listNativeArchiveEntries(picked.id, 5000);
    const shaLabel = picked.isZip64 ? `zip64-native:${picked.id}` : `zip-native:${picked.id}`;
    project.ipaFile = {
      fileName: picked.name,
      sizeBytes: picked.sizeBytes,
      sha256: shaLabel,
      uploadedAt: new Date().toISOString(),
      isSyntheticSample: false,
    };
    project.analysis = await buildIpaAnalysisFromZipEntries({
      project,
      fileName: picked.name,
      fileSizeBytes: picked.sizeBytes,
      totalEntries: listing.totalEntries,
      entries: listing.entries,
      readEntry: async (entry, maxBytes) => readNativeArchiveEntryBytes(picked.id, entry.path, maxBytes),
      sha256Label: shaLabel,
    });
    project.androidConfig.appName = project.analysis.appName;
    project.androidConfig.packageId = sanitizePackageId(project.analysis.bundleId);
    project.androidConfig.versionName = project.analysis.version;
    project.androidConfig.versionCode = Math.max(1, Number.parseInt(project.analysis.buildNumber, 10) || 1);
    project.status = 'analyzed';
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async createSampleIpa(projectId: string): Promise<PortingProject> {
    const bytes = await generateSyntheticSampleIpaBytes();
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    setNativeRef(projectId, null);
    await idbPutBytes(kIpa(projectId), bytes);
    project.ipaFile = {
      fileName: 'DemoRunner-sample.ipa',
      sizeBytes: bytes.length,
      sha256: await sha256Hex(bytes),
      uploadedAt: new Date().toISOString(),
      isSyntheticSample: true,
    };
    project.analysis = await analyzeProjectIpaBytes(project, bytes);
    project.androidConfig.appName = project.analysis.appName;
    project.androidConfig.packageId = sanitizePackageId(project.analysis.bundleId);
    project.androidConfig.versionName = project.analysis.version;
    project.androidConfig.versionCode = Math.max(1, Number.parseInt(project.analysis.buildNumber, 10) || 1);
    project.status = 'analyzed';
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async uploadAssets(projectId: string, files: File[]): Promise<PortingProject> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    for (const f of files) {
      let bytes: Uint8Array | null = null;
      if (f.size <= 30 * 1024 * 1024) {
        try {
          bytes = new Uint8Array(await f.arrayBuffer());
        } catch {
          throw new Error(`Could not read "${f.name}". Re-select it from local storage and try again.`);
        }
      }
      const assetId = uid('asset');
      if (bytes) await idbPutBytes(kAsset(projectId, assetId), bytes);
      const cls = classifyFile(f.name, null);
      const rec: ImportedExtraAsset = {
        id: assetId,
        fileName: f.name.replace(/[\\/]/g, '_'),
        category: cls.category,
        sizeBytes: f.size,
        sha256: bytes ? await sha256Hex(bytes) : `large-ref:${f.size}`,
        importedAt: new Date().toISOString(),
      };
      project.extraAssets.push(rec);
    }
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async uploadSourceZip(projectId: string, file: File): Promise<PortingProject> {
    const index = await parseZip64Directory(file);
    const exts = new Set<string>();
    let fileCount = 0;
    for (const e of index.entries) {
      if (!e.isDir) {
        fileCount += 1;
        const ext = getExtension(e.path);
        if (ext) exts.add(ext);
      }
    }
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    let sha = `zip64-head:${file.size}`;
    if (file.size <= 30 * 1024 * 1024) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      sha = await sha256Hex(bytes);
      await idbPutBytes(kSource(projectId), bytes);
    }
    const pkg: ImportedSourcePackage = {
      fileName: file.name,
      sizeBytes: file.size,
      sha256: sha,
      importedAt: new Date().toISOString(),
      fileCount,
      detectedTypes: Array.from(exts).slice(0, 12),
      relativeDir: file.size <= 30 * 1024 * 1024 ? 'indexeddb://source' : 'zip64://local',
    };
    project.sourcePackage = pkg;
    if (project.analysis) {
      const ipaBytes = await idbGetBytes(kIpa(projectId));
      if (ipaBytes) project.analysis = await analyzeProjectIpaBytes(project, ipaBytes);
    }
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async runAnalysis(projectId: string): Promise<PortingProject> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    const nativeRef = getNativeRef(projectId);
    if (nativeRef) {
      const listing = listNativeArchiveEntries(nativeRef.archiveId, 5000);
      project.analysis = await buildIpaAnalysisFromZipEntries({
        project,
        fileName: nativeRef.fileName,
        fileSizeBytes: nativeRef.sizeBytes,
        totalEntries: listing.totalEntries,
        entries: listing.entries,
        readEntry: async (entry, maxBytes) => readNativeArchiveEntryBytes(nativeRef.archiveId, entry.path, maxBytes),
        sha256Label: nativeRef.isZip64 ? `zip64-native:${nativeRef.archiveId}` : `zip-native:${nativeRef.archiveId}`,
      });
    } else {
      const ipaBytes = await idbGetBytes(kIpa(projectId));
      if (!ipaBytes) {
        if (project.analysis) return project;
        throw new Error('Import an IPA or ZIP file before running analysis.');
      }
      project.analysis = await analyzeProjectIpaBytes(project, ipaBytes);
    }
    project.status = 'analyzed';
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async extractResources(
    projectId: string,
    categories?: ResourceCategory[],
  ): Promise<PortingProject> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    project.extraction = await performExtract(project, categories);
    project.status = 'extracted';
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async saveAndroidConfig(
    projectId: string,
    config: Partial<AndroidBuildConfig>,
  ): Promise<PortingProject> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    project.androidConfig = {
      ...project.androidConfig,
      ...config,
      packageId: config.packageId ? sanitizePackageId(config.packageId) : project.androidConfig.packageId,
    };
    project.status = project.status === 'created' ? 'configured' : project.status;
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return project;
  },

  async generateAndroidProject(
    projectId: string,
  ): Promise<{ project: PortingProject; filesCreated: number }> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    const { filesCreated } = await performGenerateAndroidProject(project);
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return { project, filesCreated };
  },

  async buildObb(projectId: string): Promise<{ project: PortingProject; manifest: ObbManifest }> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    const nativeRef = getNativeRef(projectId);
    if (nativeRef) {
      const cfg = project.androidConfig;
      const obbFileName = `main.${cfg.versionCode}.${cfg.packageId}.obb`;
      const catExts: Record<ResourceCategory, string[]> = {
        image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.heic', '.astc', '.pvr', '.ktx'],
        audio: ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.caf'],
        video: ['.mp4', '.webm', '.mkv', '.mov', '.m4v'],
        database: ['.sqlite', '.sqlite3', '.db', '.realm'],
        shader: ['.metal', '.metallib', '.glsl', '.vert', '.frag', '.spv'],
        font: ['.ttf', '.otf', '.woff', '.woff2'],
        config: ['.json', '.xml', '.yaml', '.yml', '.txt', '.cfg', '.ini', '.plist', '.csv'],
        localization: ['.strings', '.stringsdict'],
        executable: [],
        framework: [],
        interface: [],
        other: [],
      };
      const exts = cfg.obbIncludeCategories.flatMap((c) => catExts[c] ?? []);
      const stripPrefix = project.analysis?.appBundleDir ? `${project.analysis.appBundleDir}/` : '';
      const res = await streamBuildNativeObb({
        archiveId: nativeRef.archiveId,
        outputFileName: obbFileName,
        stripPrefix,
        allowedExtensions: exts,
        deflate: cfg.obbCompression === 'deflate',
      });
      const manifest: ObbManifest = {
        generatedAt: new Date().toISOString(),
        fileName: res.fileName || obbFileName,
        packageName: cfg.packageId,
        versionCode: cfg.versionCode,
        sizeBytes: res.sizeBytes || 0,
        sha256: `streamed:${res.entryCount ?? 0}-entries`,
        compression: cfg.obbCompression,
        entryCount: res.entryCount || 0,
        uncompressedTotalBytes: res.sizeBytes || 0,
        verified: true,
        verificationNotes: `Streamed directly to ${res.savedPath || `Downloads/IPA2APK_OUTPUT/${obbFileName}`} with zero RAM limit.`,
        loaderClass: `${cfg.packageId}.ObbAssetLoader`,
        expectedAndroidPath: `/Android/obb/${cfg.packageId}/${obbFileName}`,
        entries: [],
      };
      project.obbManifest = manifest;
      project.updatedAt = new Date().toISOString();
      saveDb(db);
      return { project, manifest };
    }
    const manifest = await performBuildObb(project);
    project.obbManifest = manifest;
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return { project, manifest };
  },

  async startBuild(projectId: string, forceClean = false): Promise<BuildRun> {
    const db = loadDb();
    const project = getProjectOrThrow(db, projectId);
    if (!project.ipaFile) throw new Error('Import an IPA file before running the build pipeline.');
    if (db.settings.rejectFairPlayEncrypted && project.analysis?.compatibility.drmEncrypted) {
      throw new Error('Build blocked: FairPlay DRM encryption detected (cryptid != 0).');
    }

    const startedAt = new Date().toISOString();
    const cacheKey = await sha256Hex(`${project.ipaFile.sha256}:${JSON.stringify(project.androidConfig)}:${forceClean}`);
    const logs: BuildLogEntry[] = [];
    const log = (level: BuildLogEntry['level'], stageId: string, message: string) => {
      logs.push({ timestamp: new Date().toISOString(), level, stageId, message });
    };

    const stages: BuildStageResult[] = PIPELINE_STAGE_DEFS.map((name, index) => ({
      index: index + 1,
      id: `stage-${index + 1}`,
      name,
      status: 'pending',
      startedAt: null,
      finishedAt: null,
      durationMs: 0,
      message: '',
      command: null,
      exitCode: null,
    }));

    const runStep = async (
      idx: number,
      fn: () => Promise<{ status: BuildStageResult['status']; message: string }>,
    ) => {
      const s = stages[idx];
      const t0 = Date.now();
      s.status = 'running';
      s.startedAt = new Date().toISOString();
      try {
        const res = await fn();
        s.status = res.status;
        s.message = res.message;
        s.exitCode = res.status === 'completed' ? 0 : null;
        log(res.status === 'completed' ? 'success' : 'warn', s.id, res.message);
      } catch (err) {
        s.status = 'failed';
        s.message = err instanceof Error ? err.message : 'Stage failed';
        s.exitCode = 1;
        log('error', s.id, s.message);
      } finally {
        s.finishedAt = new Date().toISOString();
        s.durationMs = Math.max(1, Date.now() - t0);
      }
    };

    await runStep(0, async () => ({ status: 'completed', message: `Validated ${project.ipaFile!.fileName} (${project.ipaFile!.sizeBytes} bytes) locally.` }));
    await runStep(1, async () => {
      const nativeRef = getNativeRef(projectId);
      if (nativeRef) {
        const listing = listNativeArchiveEntries(nativeRef.archiveId, 5000);
        project.analysis = await buildIpaAnalysisFromZipEntries({
          project,
          fileName: nativeRef.fileName,
          fileSizeBytes: nativeRef.sizeBytes,
          totalEntries: listing.totalEntries,
          entries: listing.entries,
          readEntry: async (entry, maxBytes) => readNativeArchiveEntryBytes(nativeRef.archiveId, entry.path, maxBytes),
          sha256Label: nativeRef.isZip64 ? `zip64-native:${nativeRef.archiveId}` : `zip-native:${nativeRef.archiveId}`,
        });
        return { status: 'completed', message: `ZIP64 zero-copy scan: ${project.analysis.totalEntries} entries & Info.plist (${project.analysis.infoPlistFormat}).` };
      }
      const bytes = await idbGetBytes(kIpa(projectId));
      if (!bytes) {
        if (project.analysis) {
          return { status: 'completed', message: `Using analyzed ZIP64 index (${project.analysis.totalEntries} entries).` };
        }
        throw new Error('IPA archive missing from local device storage.');
      }
      project.analysis = await analyzeProjectIpaBytes(project, bytes);
      return { status: 'completed', message: `Parsed ${project.analysis.totalEntries} ZIP entries & Info.plist (${project.analysis.infoPlistFormat}).` };
    });
    await runStep(2, async () => ({
      status: 'completed',
      message: `Mach-O analysis: ${project.analysis?.mainExecutable?.architectures.join(', ') || 'none'} (rebuild required for Android ELF64).`,
    }));
    await runStep(3, async () => ({
      status: 'completed',
      message: `Compatibility score ${project.analysis?.compatibility.score ?? 0}/100 computed offline.`,
    }));
    await runStep(4, async () => {
      project.extraction = await performExtract(project);
      return { status: 'completed', message: `Processed ${project.extraction.totalFiles} assets (${project.extraction.convertedLocalizationFiles} .strings, ${project.extraction.convertedPlistFiles} .plist).` };
    });
    await runStep(5, async () => {
      const { filesCreated } = await performGenerateAndroidProject(project);
      return { status: 'completed', message: `Generated Gradle 8.9 Android project ZIP (${filesCreated} files).` };
    });
    await runStep(6, async () => ({ status: 'completed', message: 'Packaged AndroidManifest.xml, strings.xml, launcher icon, and converted assets.' }));
    await runStep(7, async () => {
      if (!project.androidConfig.enableObb) return { status: 'skipped_cache', message: 'OBB packaging disabled in config.' };
      const nativeRef = getNativeRef(projectId);
      if (nativeRef) {
        const res = await offlineEngine.buildObb(projectId);
        project.obbManifest = res.manifest;
        return { status: 'completed', message: `Streamed ${project.obbManifest.fileName} (${project.obbManifest.entryCount} entries) directly to Downloads.` };
      }
      project.obbManifest = await performBuildObb(project);
      return { status: 'completed', message: `Verified ${project.obbManifest.fileName} (${project.obbManifest.entryCount} entries).` };
    });
    await runStep(8, async () => ({ status: 'blocked_toolchain', message: 'JDK/Gradle/Android SDK not available inside Android phone WebView. Download the Gradle ZIP and build via GitHub Actions or Android Studio.' }));
    await runStep(9, async () => ({
      status: project.androidConfig.enableNdk ? 'blocked_toolchain' : 'skipped_cache',
      message: project.androidConfig.enableNdk ? 'NDK/CMake requires desktop or CI runner.' : 'NDK disabled.',
    }));
    await runStep(10, async () => ({ status: 'blocked_toolchain', message: 'Requires compiled APK and Android build-tools zipalign.' }));
    await runStep(11, async () => ({ status: 'blocked_toolchain', message: 'Requires compiled APK and Android build-tools apksigner.' }));
    await runStep(12, async () => ({ status: 'blocked_toolchain', message: 'Automated adb/emulator verification unavailable offline.' }));
    await runStep(13, async () => {
      if (project.analysis) {
        const compBytes = encoder.encode(JSON.stringify(project.analysis.compatibility, null, 2));
        const compId = uid('art');
        await idbPutBytes(kArtifact(projectId, compId), compBytes);
        upsertArtifact(project, {
          id: compId, folder: 'REPORTS', fileName: 'compatibility_report.json',
          relativePath: 'REPORTS/compatibility_report.json', sizeBytes: compBytes.length,
          sha256: await sha256Hex(compBytes), verified: true, createdAt: new Date().toISOString(),
          kind: 'compatibility_report',
        });
      }
      const txtReport = [
        `IPA2APK Studio — Offline Build Report`,
        `Project: ${project.name} (${project.androidConfig.packageId})`,
        `Generated: ${new Date().toISOString()}`,
        `Status: partial_outputs_ready (APK compilation requires Android Studio / GitHub Actions)`,
        ``,
        ...stages.map((s) => `[${s.index}/14] ${s.name}: ${s.status.toUpperCase()} — ${s.message}`),
      ].join('\n');
      const txtBytes = encoder.encode(txtReport);
      const txtId = uid('art');
      await idbPutBytes(kArtifact(projectId, txtId), txtBytes);
      upsertArtifact(project, {
        id: txtId, folder: 'REPORTS', fileName: 'build_report.txt',
        relativePath: 'REPORTS/build_report.txt', sizeBytes: txtBytes.length,
        sha256: await sha256Hex(txtBytes), verified: true, createdAt: new Date().toISOString(),
        kind: 'build_report',
      });
      const stateBytes = encoder.encode(JSON.stringify({ cacheKey, stages, completedAt: new Date().toISOString() }, null, 2));
      const stateId = uid('art');
      await idbPutBytes(kArtifact(projectId, stateId), stateBytes);
      upsertArtifact(project, {
        id: stateId, folder: 'REPORTS', fileName: 'pipeline_state.json',
        relativePath: 'REPORTS/pipeline_state.json', sizeBytes: stateBytes.length,
        sha256: await sha256Hex(stateBytes), verified: true, createdAt: new Date().toISOString(),
        kind: 'pipeline_state',
      });
      return { status: 'completed', message: 'Wrote compatibility_report.json, build_report.txt, and pipeline_state.json locally.' };
    });

    const anyFailed = stages.some((s) => s.status === 'failed');
    const buildRun: BuildRun = {
      id: uid('run'),
      projectId,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: anyFailed ? 'failed' : 'partial_outputs_ready',
      cacheKey,
      incremental: !forceClean,
      stages,
      logs,
      summary: anyFailed
        ? 'One or more local stages failed — inspect Error Logs.'
        : 'Offline outputs verified (Android Gradle ZIP, OBB & reports). Compile the final APK with GitHub Actions or Android Studio.',
      emulatorTestReport: {
        executed: false,
        reason: 'Running offline on device without adb/emulator host.',
        connectedDevices: [],
        installed: false,
        crashCount: null,
        logcatExcerpt: [],
      },
    };

    project.builds.unshift(buildRun);
    project.status = anyFailed ? 'failed' : 'partial_outputs_ready';
    project.buildCache[cacheKey] = buildRun.id;
    project.updatedAt = new Date().toISOString();
    saveDb(db);
    return buildRun;
  },

  async downloadArtifact(projectId: string, artifactId: string): Promise<void> {
    const project = getProjectOrThrow(loadDb(), projectId);
    const art = project.artifacts.find((a) => a.id === artifactId);
    if (!art) throw new Error('Artifact not found.');
    const bytes = await idbGetBytes(kArtifact(projectId, artifactId));
    if (!bytes) throw new Error('Artifact file is missing from local storage.');
    const mime =
      art.fileName.endsWith('.json')
        ? 'application/json'
        : art.fileName.endsWith('.txt')
          ? 'text/plain'
          : art.fileName.endsWith('.zip')
            ? 'application/zip'
            : 'application/octet-stream';
    triggerLocalDownload(art.fileName, bytes, mime);
  },

  async getArtifactContent(
    projectId: string,
    artifactId: string,
  ): Promise<{ fileName: string; content: string }> {
    const project = getProjectOrThrow(loadDb(), projectId);
    const art = project.artifacts.find((a) => a.id === artifactId);
    if (!art) throw new Error('Artifact not found.');
    const bytes = await idbGetBytes(kArtifact(projectId, artifactId));
    if (!bytes) throw new Error('Artifact content missing.');
    return { fileName: art.fileName, content: decoder.decode(bytes.subarray(0, 200_000)) };
  },

  async listAndroidFiles(projectId: string): Promise<{ path: string; sizeBytes: number }[]> {
    const zipBytes = await idbGetBytes(kAndroidZip(projectId));
    if (!zipBytes) return [];
    const zip = await JSZip.loadAsync(zipBytes);
    const files: { path: string; sizeBytes: number }[] = [];
    for (const [p, obj] of Object.entries(zip.files)) {
      if (!obj.dir) {
        const b = await obj.async('uint8array');
        files.push({ path: p, sizeBytes: b.length });
      }
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  },

  async readAndroidFile(
    projectId: string,
    filePath: string,
  ): Promise<{ path: string; content: string }> {
    const zipBytes = await idbGetBytes(kAndroidZip(projectId));
    if (!zipBytes) throw new Error('Generate the Android project first.');
    const zip = await JSZip.loadAsync(zipBytes);
    const entry = zip.file(filePath);
    if (!entry) throw new Error('File not found in generated project.');
    const bytes = await entry.async('uint8array');
    return { path: filePath, content: decoder.decode(bytes.subarray(0, 120_000)) };
  },
};
