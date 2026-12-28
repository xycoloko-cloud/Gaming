import path from 'node:path';
import type { MachOArchSlice, MachOInspection, MachOLoadDylib } from '../types.ts';

const MH_MAGIC = 0xfeedface;
const MH_CIGAM = 0xcefaedfe;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_CIGAM = 0xbebafeca;
const FAT_MAGIC_64 = 0xcafebabf;
const FAT_CIGAM_64 = 0xbfbafeca;

const LC_SEGMENT = 0x1;
const LC_UUID = 0x1b;
const LC_SEGMENT_64 = 0x19;
const LC_LOAD_DYLIB = 0xc;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_REEXPORT_DYLIB = 0x8000001f;
const LC_LAZY_LOAD_DYLIB = 0x20;
const LC_CODE_SIGNATURE = 0x1d;
const LC_ENCRYPTION_INFO = 0x21;
const LC_ENCRYPTION_INFO_64 = 0x2c;
const LC_VERSION_MIN_IPHONEOS = 0x25;
const LC_MAIN = 0x80000028;
const LC_RPATH = 0x8000001c;
const LC_BUILD_VERSION = 0x32;

function readU32(buf: Buffer, off: number, le: boolean): number {
  return le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
}

function readU64(buf: Buffer, off: number, le: boolean): number {
  const lo = le ? buf.readUInt32LE(off) : buf.readUInt32BE(off + 4);
  const hi = le ? buf.readUInt32LE(off + 4) : buf.readUInt32BE(off);
  return hi * 0x100000000 + lo;
}

function readCString(buf: Buffer, start: number, maxEnd: number): string {
  const endLimit = Math.min(buf.length, maxEnd);
  let end = start;
  while (end < endLimit && buf[end] !== 0) end += 1;
  return buf.subarray(start, end).toString('utf8');
}

function formatPackedVersion(v: number): string {
  const major = (v >>> 16) & 0xffff;
  const minor = (v >>> 8) & 0xff;
  const patch = v & 0xff;
  return `${major}.${minor}.${patch}`;
}

function decodeCpuType(cpuType: number, cpuSubtype: number): { type: string; subtype: string } {
  const maskedSub = cpuSubtype & 0x00ffffff;
  switch (cpuType >>> 0) {
    case 0x0100000c: {
      const subtype =
        maskedSub === 2 ? 'arm64e' : maskedSub === 1 ? 'arm64_v8' : maskedSub === 0 ? 'arm64' : `sub_${maskedSub}`;
      return { type: maskedSub === 2 ? 'ARM64e' : 'ARM64', subtype };
    }
    case 0x0200000c:
      return { type: 'ARM64_32', subtype: `sub_${maskedSub}` };
    case 12: {
      const subtype = maskedSub === 11 ? 'armv7s' : maskedSub === 9 ? 'armv7' : `arm_${maskedSub}`;
      return { type: subtype.toUpperCase(), subtype };
    }
    case 0x01000007:
      return { type: 'x86_64', subtype: maskedSub === 8 ? 'haswell' : 'all' };
    case 7:
      return { type: 'i386', subtype: 'all' };
    default:
      return { type: `CPU_0x${(cpuType >>> 0).toString(16)}`, subtype: `0x${maskedSub.toString(16)}` };
  }
}

function decodeFileType(fileType: number): string {
  const map: Record<number, string> = {
    1: 'MH_OBJECT',
    2: 'MH_EXECUTE',
    3: 'MH_FVMLIB',
    4: 'MH_CORE',
    5: 'MH_PRELOAD',
    6: 'MH_DYLIB',
    7: 'MH_DYLINKER',
    8: 'MH_BUNDLE',
    9: 'MH_DYLIB_STUB',
    10: 'MH_DSYM',
    11: 'MH_KEXT_BUNDLE',
  };
  return map[fileType] ?? `TYPE_${fileType}`;
}

function decodePlatform(platform: number): string {
  const map: Record<number, string> = {
    1: 'macOS',
    2: 'iOS',
    3: 'tvOS',
    4: 'watchOS',
    5: 'bridgeOS',
    6: 'Mac Catalyst',
    7: 'iOS Simulator',
    8: 'tvOS Simulator',
    9: 'watchOS Simulator',
    10: 'DriverKit',
    11: 'visionOS',
  };
  return map[platform] ?? `Platform_${platform}`;
}

function extractFrameworkName(dylibPath: string): string | null {
  const fwMatch = dylibPath.match(/\/([^/]+)\.framework\//);
  if (fwMatch) return fwMatch[1];
  const base = path.posix.basename(dylibPath);
  return base || null;
}

function parseMachOSlice(buf: Buffer, sliceOffset: number, sliceSize: number): MachOArchSlice | null {
  if (sliceOffset + 28 > buf.length) return null;
  const magic = buf.readUInt32LE(sliceOffset);

  let is64 = false;
  let le = true;
  if (magic === MH_MAGIC_64) {
    is64 = true;
    le = true;
  } else if (magic === MH_CIGAM_64) {
    is64 = true;
    le = false;
  } else if (magic === MH_MAGIC) {
    is64 = false;
    le = true;
  } else if (magic === MH_CIGAM) {
    is64 = false;
    le = false;
  } else {
    return null;
  }

  const headerSize = is64 ? 32 : 28;
  if (sliceOffset + headerSize > buf.length) return null;

  const cpuTypeRaw = readU32(buf, sliceOffset + 4, le);
  const cpuSubtypeRaw = readU32(buf, sliceOffset + 8, le);
  const fileTypeRaw = readU32(buf, sliceOffset + 12, le);
  const ncmds = readU32(buf, sliceOffset + 16, le);
  const sizeofcmds = readU32(buf, sliceOffset + 20, le);

  const cpu = decodeCpuType(cpuTypeRaw, cpuSubtypeRaw);
  const loadDylibs: MachOLoadDylib[] = [];
  const rpaths: string[] = [];
  const segments: string[] = [];

  let sectionsCount = 0;
  let uuid: string | null = null;
  let entryPointOffset: number | null = null;
  let minOsVersion: string | null = null;
  let sdkVersion: string | null = null;
  let platform: string | null = null;
  let encrypted = false;
  let cryptId: number | null = null;
  let hasCodeSignature = false;
  let hasSwiftMetadata = false;
  let hasObjcMetadata = false;

  let cmdOff = sliceOffset + headerSize;
  const cmdsEnd = Math.min(buf.length, sliceOffset + headerSize + sizeofcmds, sliceOffset + sliceSize);

  for (let i = 0; i < ncmds && cmdOff + 8 <= cmdsEnd; i += 1) {
    const cmd = readU32(buf, cmdOff, le);
    const cmdsize = readU32(buf, cmdOff + 4, le);
    if (cmdsize < 8 || cmdOff + cmdsize > cmdsEnd) break;

    if (
      cmd === LC_LOAD_DYLIB ||
      cmd === LC_LOAD_WEAK_DYLIB ||
      cmd === LC_REEXPORT_DYLIB ||
      cmd === LC_LAZY_LOAD_DYLIB
    ) {
      if (cmdsize >= 24) {
        const strOff = readU32(buf, cmdOff + 8, le);
        const curVer = readU32(buf, cmdOff + 16, le);
        const compatVer = readU32(buf, cmdOff + 20, le);
        if (strOff >= 8 && strOff < cmdsize) {
          const name = readCString(buf, cmdOff + strOff, cmdOff + cmdsize);
          if (name) {
            const cmdName: MachOLoadDylib['command'] =
              cmd === LC_LOAD_WEAK_DYLIB
                ? 'LC_LOAD_WEAK_DYLIB'
                : cmd === LC_REEXPORT_DYLIB
                  ? 'LC_REEXPORT_DYLIB'
                  : cmd === LC_LAZY_LOAD_DYLIB
                    ? 'LC_LAZY_LOAD_DYLIB'
                    : 'LC_LOAD_DYLIB';
            loadDylibs.push({
              name,
              command: cmdName,
              currentVersion: formatPackedVersion(curVer),
              compatVersion: formatPackedVersion(compatVer),
              isSystem:
                name.startsWith('/System/Library/') ||
                name.startsWith('/usr/lib/') ||
                name.startsWith('/System/iOSSupport/'),
              frameworkName: extractFrameworkName(name),
            });
          }
        }
      }
    } else if (cmd === LC_RPATH && cmdsize >= 12) {
      const strOff = readU32(buf, cmdOff + 8, le);
      if (strOff >= 8 && strOff < cmdsize) {
        const rpath = readCString(buf, cmdOff + strOff, cmdOff + cmdsize);
        if (rpath) rpaths.push(rpath);
      }
    } else if (cmd === LC_UUID && cmdsize >= 24) {
      const hex = buf.subarray(cmdOff + 8, cmdOff + 24).toString('hex').toUpperCase();
      uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } else if (cmd === LC_MAIN && cmdsize >= 24) {
      entryPointOffset = readU64(buf, cmdOff + 8, le);
    } else if (cmd === LC_CODE_SIGNATURE) {
      hasCodeSignature = true;
    } else if (cmd === LC_ENCRYPTION_INFO && cmdsize >= 20) {
      cryptId = readU32(buf, cmdOff + 16, le);
      encrypted = cryptId !== 0;
    } else if (cmd === LC_ENCRYPTION_INFO_64 && cmdsize >= 24) {
      cryptId = readU32(buf, cmdOff + 16, le);
      encrypted = cryptId !== 0;
    } else if (cmd === LC_VERSION_MIN_IPHONEOS && cmdsize >= 16) {
      platform = 'iOS';
      minOsVersion = formatPackedVersion(readU32(buf, cmdOff + 8, le));
      sdkVersion = formatPackedVersion(readU32(buf, cmdOff + 12, le));
    } else if (cmd === LC_BUILD_VERSION && cmdsize >= 24) {
      platform = decodePlatform(readU32(buf, cmdOff + 8, le));
      minOsVersion = formatPackedVersion(readU32(buf, cmdOff + 12, le));
      sdkVersion = formatPackedVersion(readU32(buf, cmdOff + 16, le));
    } else if (cmd === LC_SEGMENT_64 && cmdsize >= 72) {
      const segName = readCString(buf, cmdOff + 8, cmdOff + 24);
      if (segName) segments.push(segName);
      const nsects = readU32(buf, cmdOff + 64, le);
      sectionsCount += nsects;
      let sectOff = cmdOff + 72;
      for (let s = 0; s < nsects && sectOff + 80 <= cmdOff + cmdsize; s += 1) {
        const sectName = readCString(buf, sectOff, sectOff + 16);
        if (sectName.includes('swift5') || sectName.includes('swift_')) hasSwiftMetadata = true;
        if (sectName.includes('objc_')) hasObjcMetadata = true;
        sectOff += 80;
      }
    } else if (cmd === LC_SEGMENT && cmdsize >= 56) {
      const segName = readCString(buf, cmdOff + 8, cmdOff + 24);
      if (segName) segments.push(segName);
      const nsects = readU32(buf, cmdOff + 48, le);
      sectionsCount += nsects;
      let sectOff = cmdOff + 56;
      for (let s = 0; s < nsects && sectOff + 68 <= cmdOff + cmdsize; s += 1) {
        const sectName = readCString(buf, sectOff, sectOff + 16);
        if (sectName.includes('swift5') || sectName.includes('swift_')) hasSwiftMetadata = true;
        if (sectName.includes('objc_')) hasObjcMetadata = true;
        sectOff += 68;
      }
    }

    cmdOff += cmdsize;
  }

  const dylibNames = loadDylibs.map((d) => d.name.toLowerCase());
  const detectedLanguages: string[] = [];
  if (hasSwiftMetadata || dylibNames.some((n) => n.includes('libswift'))) {
    detectedLanguages.push('Swift');
  }
  if (hasObjcMetadata || dylibNames.some((n) => n.includes('libobjc'))) {
    detectedLanguages.push('Objective-C');
  }
  if (dylibNames.some((n) => n.includes('libc++'))) {
    detectedLanguages.push('C++');
  }
  if (detectedLanguages.length === 0) {
    detectedLanguages.push('C / Native');
  }

  return {
    cpuType: cpu.type,
    cpuSubtype: cpu.subtype,
    bitness: is64 ? 64 : 32,
    endian: le ? 'LE' : 'BE',
    fileType: decodeFileType(fileTypeRaw),
    offset: sliceOffset,
    size: sliceSize,
    uuid,
    entryPointOffset,
    minOsVersion,
    sdkVersion,
    platform,
    encrypted,
    cryptId,
    hasCodeSignature,
    hasSwiftMetadata,
    hasObjcMetadata,
    rpaths,
    loadDylibs,
    segments,
    sectionsCount,
    detectedLanguages,
  };
}

export function inspectMachOBuffer(buf: Buffer, archivePath: string): MachOInspection {
  const fileName = path.posix.basename(archivePath);
  const notice =
    'iOS Mach-O executables link against Darwin/Apple system libraries and cannot execute on Android (which requires ELF binaries linked against Bionic libc and ART). Authorized source code or an Android-compatible target rebuild is required.';

  if (buf.length < 8) {
    return {
      path: archivePath,
      fileName,
      sizeBytes: buf.length,
      isMachO: false,
      isUniversalFat: false,
      magicHex: buf.length >= 4 ? `0x${buf.readUInt32BE(0).toString(16)}` : '0x0',
      error: 'File is too small to contain a Mach-O header.',
      slices: [],
      architectures: [],
      androidNativeCompatible: false,
      androidNotice: notice,
    };
  }

  const magicLE = buf.readUInt32LE(0);
  const magicBE = buf.readUInt32BE(0);
  const magicHex = `0x${magicBE.toString(16).padStart(8, '0')}`;

  // Universal / FAT binary
  if (magicBE === FAT_MAGIC || magicBE === FAT_MAGIC_64) {
    const isFat64 = magicBE === FAT_MAGIC_64;
    const nfatArch = buf.readUInt32BE(4);
    const slices: MachOArchSlice[] = [];
    const entrySize = isFat64 ? 32 : 20;
    const maxCount = Math.min(nfatArch, 16);

    for (let i = 0; i < maxCount; i += 1) {
      const off = 8 + i * entrySize;
      if (off + entrySize > buf.length) break;
      const archOffset = isFat64 ? readU64(buf, off + 8, false) : buf.readUInt32BE(off + 8);
      const archSize = isFat64 ? readU64(buf, off + 16, false) : buf.readUInt32BE(off + 12);
      if (archOffset + 28 <= buf.length) {
        const parsed = parseMachOSlice(buf, archOffset, Math.min(archSize, buf.length - archOffset));
        if (parsed) slices.push(parsed);
      }
    }

    return {
      path: archivePath,
      fileName,
      sizeBytes: buf.length,
      isMachO: slices.length > 0,
      isUniversalFat: true,
      magicHex,
      error: slices.length === 0 ? 'Universal binary header found, but no valid Mach-O slices could be parsed.' : null,
      slices,
      architectures: [...new Set(slices.map((s) => `${s.cpuType} (${s.cpuSubtype})`))],
      androidNativeCompatible: false,
      androidNotice: notice,
    };
  }

  // Single-arch Mach-O
  if (
    magicLE === MH_MAGIC_64 ||
    magicLE === MH_CIGAM_64 ||
    magicLE === MH_MAGIC ||
    magicLE === MH_CIGAM
  ) {
    const slice = parseMachOSlice(buf, 0, buf.length);
    return {
      path: archivePath,
      fileName,
      sizeBytes: buf.length,
      isMachO: Boolean(slice),
      isUniversalFat: false,
      magicHex: `0x${magicLE.toString(16).padStart(8, '0')}`,
      error: slice ? null : 'Mach-O magic matched, but header/load commands could not be parsed.',
      slices: slice ? [slice] : [],
      architectures: slice ? [`${slice.cpuType} (${slice.cpuSubtype})`] : [],
      androidNativeCompatible: false,
      androidNotice: notice,
    };
  }

  // Check for FAT_CIGAM (rare LE fat)
  if (magicLE === FAT_CIGAM || magicLE === FAT_CIGAM_64) {
    return {
      path: archivePath,
      fileName,
      sizeBytes: buf.length,
      isMachO: false,
      isUniversalFat: true,
      magicHex,
      error: 'Byte-swapped universal binary header detected.',
      slices: [],
      architectures: [],
      androidNativeCompatible: false,
      androidNotice: notice,
    };
  }

  return {
    path: archivePath,
    fileName,
    sizeBytes: buf.length,
    isMachO: false,
    isUniversalFat: false,
    magicHex,
    error: `Not a Mach-O executable (magic ${magicHex}).`,
    slices: [],
    architectures: [],
    androidNativeCompatible: false,
    androidNotice: notice,
  };
}
