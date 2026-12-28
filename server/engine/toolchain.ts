import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StudioSettings, ToolchainItem, ToolchainStatus } from '../types.ts';

interface ToolProbeSpec {
  id: string;
  name: string;
  binary: string;
  versionArgs: string[];
  requiredFor: string;
  category: ToolchainItem['category'];
  extraPaths?: (settings?: StudioSettings) => string[];
}

const TOOL_SPECS: ToolProbeSpec[] = [
  {
    id: 'node',
    name: 'Node.js Runtime',
    binary: 'node',
    versionArgs: ['-v'],
    requiredFor: 'IPA analysis, Mach-O parser, Android generator & OBB builder',
    category: 'core',
  },
  {
    id: 'unzip',
    name: 'unzip Utility',
    binary: 'unzip',
    versionArgs: ['-v'],
    requiredFor: 'Optional archive diagnostics',
    category: 'core',
  },
  {
    id: 'openssl',
    name: 'OpenSSL CLI',
    binary: 'openssl',
    versionArgs: ['version'],
    requiredFor: 'Certificate & checksum inspection',
    category: 'core',
  },
  {
    id: 'python3',
    name: 'Python 3',
    binary: 'python3',
    versionArgs: ['--version'],
    requiredFor: 'Auxiliary asset scripts',
    category: 'core',
  },
  {
    id: 'java',
    name: 'Java JDK (java)',
    binary: 'java',
    versionArgs: ['-version'],
    requiredFor: 'Gradle & Android SDK execution',
    category: 'android',
    extraPaths: (s) => {
      const dirs: string[] = [];
      if (s?.customJavaHomePath) dirs.push(path.join(s.customJavaHomePath, 'bin', 'java'));
      if (process.env.JAVA_HOME) dirs.push(path.join(process.env.JAVA_HOME, 'bin', 'java'));
      return dirs;
    },
  },
  {
    id: 'javac',
    name: 'Java Compiler (javac)',
    binary: 'javac',
    versionArgs: ['-version'],
    requiredFor: 'Compiling Java sources for Android APK',
    category: 'android',
    extraPaths: (s) => {
      const dirs: string[] = [];
      if (s?.customJavaHomePath) dirs.push(path.join(s.customJavaHomePath, 'bin', 'javac'));
      if (process.env.JAVA_HOME) dirs.push(path.join(process.env.JAVA_HOME, 'bin', 'javac'));
      return dirs;
    },
  },
  {
    id: 'gradle',
    name: 'Gradle Build Tool',
    binary: 'gradle',
    versionArgs: ['--version'],
    requiredFor: 'Compiling Android APK packages',
    category: 'android',
  },
  {
    id: 'sdkmanager',
    name: 'Android SDK Manager',
    binary: 'sdkmanager',
    versionArgs: ['--version'],
    requiredFor: 'Android SDK platform & build-tools verification',
    category: 'android',
    extraPaths: (s) => sdkCandidatePaths(['cmdline-tools/latest/bin/sdkmanager', 'tools/bin/sdkmanager'], s),
  },
  {
    id: 'zipalign',
    name: 'Android zipalign',
    binary: 'zipalign',
    versionArgs: [],
    requiredFor: '4-byte alignment before APK signing',
    category: 'android',
    extraPaths: (s) => buildToolsCandidatePaths('zipalign', s),
  },
  {
    id: 'apksigner',
    name: 'Android apksigner',
    binary: 'apksigner',
    versionArgs: ['--version'],
    requiredFor: 'APK Signature Scheme v2/v3 signing & verification',
    category: 'android',
    extraPaths: (s) => buildToolsCandidatePaths('apksigner', s),
  },
  {
    id: 'keytool',
    name: 'JDK keytool',
    binary: 'keytool',
    versionArgs: ['-help'],
    requiredFor: 'Android keystore generation & certificate inspection',
    category: 'android',
    extraPaths: (s) => {
      const dirs: string[] = [];
      if (s?.customJavaHomePath) dirs.push(path.join(s.customJavaHomePath, 'bin', 'keytool'));
      if (process.env.JAVA_HOME) dirs.push(path.join(process.env.JAVA_HOME, 'bin', 'keytool'));
      return dirs;
    },
  },
  {
    id: 'adb',
    name: 'Android Debug Bridge (adb)',
    binary: 'adb',
    versionArgs: ['version'],
    requiredFor: 'Emulator / device install & Logcat testing',
    category: 'android',
    extraPaths: (s) => sdkCandidatePaths(['platform-tools/adb'], s),
  },
  {
    id: 'ndk-build',
    name: 'Android NDK',
    binary: 'ndk-build',
    versionArgs: ['--version'],
    requiredFor: 'Rebuilding native C/C++ libraries for ARM64-v8a / armeabi-v7a',
    category: 'native',
    extraPaths: (s) => {
      const out: string[] = [];
      if (s?.customNdkPath) out.push(path.join(s.customNdkPath, 'ndk-build'));
      if (process.env.NDK_HOME) out.push(path.join(process.env.NDK_HOME, 'ndk-build'));
      return out;
    },
  },
  {
    id: 'cmake',
    name: 'CMake',
    binary: 'cmake',
    versionArgs: ['--version'],
    requiredFor: 'Native C++ build generation',
    category: 'native',
  },
  {
    id: 'clang',
    name: 'Clang / LLVM',
    binary: 'clang',
    versionArgs: ['--version'],
    requiredFor: 'Native code compilation & diagnostics',
    category: 'native',
  },
  {
    id: 'ffmpeg',
    name: 'FFmpeg Media Transcoder',
    binary: 'ffmpeg',
    versionArgs: ['-version'],
    requiredFor: 'Audio (CAF/AIFF -> OGG/AAC) & video (MOV -> MP4) conversion',
    category: 'media',
  },
];

function getSdkRoots(settings?: StudioSettings): string[] {
  return [
    settings?.customAndroidSdkPath,
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
  ].filter((v): v is string => Boolean(v && v.trim()));
}

function sdkCandidatePaths(relPaths: string[], settings?: StudioSettings): string[] {
  const candidates: string[] = [];
  for (const root of getSdkRoots(settings)) {
    for (const rel of relPaths) {
      candidates.push(path.join(root, rel));
    }
  }
  return candidates;
}

function buildToolsCandidatePaths(binName: string, settings?: StudioSettings): string[] {
  const candidates: string[] = [];
  for (const root of getSdkRoots(settings)) {
    const btDir = path.join(root, 'build-tools');
    if (fs.existsSync(btDir)) {
      try {
        const versions = fs.readdirSync(btDir).sort().reverse();
        for (const v of versions) {
          candidates.push(path.join(btDir, v, binName));
        }
      } catch {
        // ignore unreadable dir
      }
    }
  }
  return candidates;
}

export function locateBinary(binary: string, extraPaths: string[] = []): string | null {
  try {
    const res = spawnSync('which', [binary], { encoding: 'utf8', timeout: 3000 });
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim().split('\n')[0];
    }
  } catch {
    // fallback to explicit candidates
  }
  for (const candidate of extraPaths) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function probeVersion(binPath: string, args: string[]): string | null {
  if (args.length === 0) return 'Installed';
  try {
    const res = spawnSync(binPath, args, { encoding: 'utf8', timeout: 4000 });
    const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    if (!text) return null;
    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
    return firstLine.slice(0, 96) || null;
  } catch {
    return null;
  }
}

function getDiskFreeHuman(): string {
  try {
    const stats = fs.statfsSync(process.cwd());
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const gb = freeBytes / (1024 ** 3);
    if (gb >= 1) return `${gb.toFixed(1)} GB free`;
    return `${(freeBytes / (1024 ** 2)).toFixed(0)} MB free`;
  } catch {
    return 'Unknown';
  }
}

export function probeToolchain(settings?: StudioSettings): ToolchainStatus {
  const items: ToolchainItem[] = TOOL_SPECS.map((spec) => {
    const binPath = locateBinary(spec.binary, spec.extraPaths ? spec.extraPaths(settings) : []);
    const version = binPath ? probeVersion(binPath, spec.versionArgs) : null;
    return {
      id: spec.id,
      name: spec.name,
      binary: spec.binary,
      installed: Boolean(binPath),
      path: binPath,
      version,
      requiredFor: spec.requiredFor,
      category: spec.category,
    };
  });

  const has = (id: string) => Boolean(items.find((i) => i.id === id && i.installed));
  const androidSdkPresent = getSdkRoots(settings).some((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });

  return {
    probedAt: new Date().toISOString(),
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    nodeVersion: process.version,
    diskFreeHuman: getDiskFreeHuman(),
    envVars: {
      ANDROID_HOME: process.env.ANDROID_HOME ?? null,
      ANDROID_SDK_ROOT: process.env.ANDROID_SDK_ROOT ?? null,
      JAVA_HOME: process.env.JAVA_HOME ?? null,
      NDK_HOME: process.env.NDK_HOME ?? null,
    },
    canAnalyzeIpa: true,
    canExtractResources: true,
    canGenerateAndroidProject: true,
    canBuildObb: true,
    canCompileApk: has('java') && (has('gradle') || has('sdkmanager')) && androidSdkPresent,
    canSignApk: has('apksigner') || (has('keytool') && has('java')),
    canRunEmulatorTests: has('adb'),
    items,
  };
}
