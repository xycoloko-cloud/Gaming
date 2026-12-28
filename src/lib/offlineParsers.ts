// Pure-browser binary/XML plist, Apple .strings, Mach-O parser, and compatibility engine (zero Node deps).
import type {
  CompatLevel,
  CompatibilityReport,
  FrameworkFinding,
  MachOArchSlice,
  MachOInspection,
  MachOLoadDylib,
  PermissionMapping,
  ResourceCategory,
} from '../types/studio.ts';

const textDecoderUtf8 = new TextDecoder('utf-8');
const textDecoderAscii = new TextDecoder('latin1');

function readCString(bytes: Uint8Array, start: number, maxEnd: number): string {
  const limit = Math.min(bytes.length, maxEnd);
  let end = start;
  while (end < limit && bytes[end] !== 0) end += 1;
  return textDecoderUtf8.decode(bytes.subarray(start, end));
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readBigUIntBE(bytes: Uint8Array, offset: number, length: number): number {
  let result = 0;
  for (let i = 0; i < length; i += 1) {
    result = result * 256 + bytes[offset + i];
  }
  return result;
}

// Minimal pure-Uint8Array Apple Binary Plist (bplist00) parser
function parseBplist(bytes: Uint8Array): Record<string, unknown> {
  if (bytes.length < 40) return {};
  const trailerOff = bytes.length - 32;
  const offsetIntSize = bytes[trailerOff + 6];
  const objectRefSize = bytes[trailerOff + 7];
  const numObjects = readBigUIntBE(bytes, trailerOff + 8, 8);
  const topObject = readBigUIntBE(bytes, trailerOff + 16, 8);
  const offsetTableOffset = readBigUIntBE(bytes, trailerOff + 24, 8);

  if (numObjects > 50000 || offsetTableOffset >= trailerOff) return {};

  const offsets: number[] = [];
  for (let i = 0; i < numObjects; i += 1) {
    offsets.push(readBigUIntBE(bytes, offsetTableOffset + i * offsetIntSize, offsetIntSize));
  }

  const readLength = (pos: number, info: number): { len: number; next: number } => {
    if (info !== 0x0f) return { len: info, next: pos };
    const marker = bytes[pos];
    const size = 1 << (marker & 0x0f);
    return { len: readBigUIntBE(bytes, pos + 1, size), next: pos + 1 + size };
  };

  const decodeObj = (idx: number, depth = 0): unknown => {
    if (depth > 24 || idx < 0 || idx >= offsets.length) return null;
    const off = offsets[idx];
    if (off >= offsetTableOffset) return null;
    const marker = bytes[off];
    const type = marker >> 4;
    const info = marker & 0x0f;

    if (type === 0x0) {
      if (info === 0x8) return false;
      if (info === 0x9) return true;
      return null;
    }
    if (type === 0x1) {
      const size = 1 << info;
      return readBigUIntBE(bytes, off + 1, size);
    }
    if (type === 0x2) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (info === 2) return view.getFloat32(off + 1, false);
      if (info === 3) return view.getFloat64(off + 1, false);
      return 0;
    }
    if (type === 0x3) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const sec = view.getFloat64(off + 1, false);
      return new Date(Date.UTC(2001, 0, 1) + sec * 1000).toISOString();
    }
    if (type === 0x4) {
      const { len } = readLength(off + 1, info);
      return `[binary:${len}bytes]`;
    }
    if (type === 0x5) {
      const { len, next } = readLength(off + 1, info);
      return textDecoderAscii.decode(bytes.subarray(next, next + len));
    }
    if (type === 0x6) {
      const { len, next } = readLength(off + 1, info);
      const view = new DataView(bytes.buffer, bytes.byteOffset + next, len * 2);
      let s = '';
      for (let i = 0; i < len; i += 1) s += String.fromCharCode(view.getUint16(i * 2, false));
      return s;
    }
    if (type === 0xa || type === 0xc) {
      const { len, next } = readLength(off + 1, info);
      const arr: unknown[] = [];
      for (let i = 0; i < len; i += 1) {
        const ref = readBigUIntBE(bytes, next + i * objectRefSize, objectRefSize);
        arr.push(decodeObj(ref, depth + 1));
      }
      return arr;
    }
    if (type === 0xd) {
      const { len, next } = readLength(off + 1, info);
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < len; i += 1) {
        const kRef = readBigUIntBE(bytes, next + i * objectRefSize, objectRefSize);
        const vRef = readBigUIntBE(bytes, next + (len + i) * objectRefSize, objectRefSize);
        const k = decodeObj(kRef, depth + 1);
        obj[String(k)] = decodeObj(vRef, depth + 1);
      }
      return obj;
    }
    return null;
  };

  const root = decodeObj(topObject);
  return root && typeof root === 'object' && !Array.isArray(root)
    ? (root as Record<string, unknown>)
    : {};
}

interface XmlTok {
  type: 'open' | 'close' | 'self' | 'text';
  tag?: string;
  value: string;
}

function parseXmlPlist(xml: string): Record<string, unknown> {
  const cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokens: XmlTok[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const lt = cleaned.indexOf('<', i);
    if (lt === -1) {
      const txt = cleaned.slice(i).trim();
      if (txt) tokens.push({ type: 'text', value: decodeXmlEntities(txt) });
      break;
    }
    if (lt > i) {
      const txt = cleaned.slice(i, lt).trim();
      if (txt) tokens.push({ type: 'text', value: decodeXmlEntities(txt) });
    }
    const gt = cleaned.indexOf('>', lt);
    if (gt === -1) break;
    const raw = cleaned.slice(lt + 1, gt).trim();
    if (raw.startsWith('/')) {
      tokens.push({ type: 'close', tag: raw.slice(1).trim().split(/\s+/)[0], value: raw });
    } else if (raw.endsWith('/')) {
      tokens.push({ type: 'self', tag: raw.slice(0, -1).trim().split(/\s+/)[0], value: raw });
    } else {
      tokens.push({ type: 'open', tag: raw.split(/\s+/)[0], value: raw });
    }
    i = gt + 1;
  }

  const cursor = { pos: 0 };
  while (cursor.pos < tokens.length) {
    if (tokens[cursor.pos].type === 'open' && tokens[cursor.pos].tag === 'plist') {
      cursor.pos += 1;
      break;
    }
    cursor.pos += 1;
  }

  const parseVal = (): unknown => {
    const tok = tokens[cursor.pos];
    if (!tok) return null;
    if (tok.type === 'self') {
      cursor.pos += 1;
      if (tok.tag === 'true') return true;
      if (tok.tag === 'false') return false;
      if (tok.tag === 'dict') return {};
      if (tok.tag === 'array') return [];
      return '';
    }
    if (tok.type !== 'open') {
      cursor.pos += 1;
      return tok.value;
    }
    const tag = tok.tag;
    cursor.pos += 1;
    if (tag === 'dict') {
      const obj: Record<string, unknown> = {};
      while (cursor.pos < tokens.length) {
        const next = tokens[cursor.pos];
        if (next.type === 'close' && next.tag === 'dict') {
          cursor.pos += 1;
          break;
        }
        if (next.type === 'open' && next.tag === 'key') {
          cursor.pos += 1;
          let key = '';
          while (cursor.pos < tokens.length && tokens[cursor.pos].type !== 'close') {
            key += tokens[cursor.pos].value;
            cursor.pos += 1;
          }
          if (tokens[cursor.pos]?.type === 'close') cursor.pos += 1;
          obj[key] = parseVal();
        } else {
          cursor.pos += 1;
        }
      }
      return obj;
    }
    if (tag === 'array') {
      const arr: unknown[] = [];
      while (cursor.pos < tokens.length) {
        const next = tokens[cursor.pos];
        if (next.type === 'close' && next.tag === 'array') {
          cursor.pos += 1;
          break;
        }
        arr.push(parseVal());
      }
      return arr;
    }
    let text = '';
    while (cursor.pos < tokens.length) {
      const next = tokens[cursor.pos];
      if (next.type === 'close' && next.tag === tag) {
        cursor.pos += 1;
        break;
      }
      text += next.value;
      cursor.pos += 1;
    }
    if (tag === 'integer') {
      const n = Number.parseInt(text, 10);
      return Number.isNaN(n) ? text : n;
    }
    if (tag === 'real') {
      const n = Number.parseFloat(text);
      return Number.isNaN(n) ? text : n;
    }
    if (tag === 'data') return `[base64:${text.replace(/\s+/g, '').length}chars]`;
    return text;
  };

  const root = parseVal();
  return root && typeof root === 'object' && !Array.isArray(root)
    ? (root as Record<string, unknown>)
    : {};
}

export function parsePlistBytes(bytes: Uint8Array): {
  format: 'xml' | 'binary' | 'unknown';
  data: Record<string, unknown>;
} {
  if (bytes.length >= 6 && textDecoderAscii.decode(bytes.subarray(0, 6)) === 'bplist') {
    try {
      return { format: 'binary', data: parseBplist(bytes) };
    } catch {
      return { format: 'binary', data: {} };
    }
  }
  const text = textDecoderUtf8.decode(bytes).replace(/^\uFEFF/, '').trim();
  if (text.includes('<plist') || text.startsWith('<?xml')) {
    return { format: 'xml', data: parseXmlPlist(text) };
  }
  return { format: 'unknown', data: {} };
}

export function parseStringsBytes(bytes: Uint8Array): Record<string, string> {
  if (bytes.length >= 6 && textDecoderAscii.decode(bytes.subarray(0, 6)) === 'bplist') {
    const res = parsePlistBytes(bytes);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.data)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  }
  let text: string;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  } else {
    text = textDecoderUtf8.decode(bytes).replace(/^\uFEFF/, '');
  }
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const result: Record<string, string> = {};
  const rx = /"((?:\\.|[^"\\])*)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(stripped)) !== null) {
    const key = m[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
    const val = m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
    result[key] = val;
  }
  return result;
}

function formatVer(v: number): string {
  return `${(v >>> 16) & 0xffff}.${(v >>> 8) & 0xff}.${v & 0xff}`;
}

function decodeCpu(cpuType: number, cpuSub: number): { type: string; subtype: string } {
  const s = cpuSub & 0x00ffffff;
  switch (cpuType >>> 0) {
    case 0x0100000c:
      return { type: s === 2 ? 'ARM64e' : 'ARM64', subtype: s === 2 ? 'arm64e' : s === 1 ? 'arm64_v8' : 'arm64' };
    case 12:
      return { type: s === 11 ? 'ARMV7S' : 'ARMV7', subtype: s === 11 ? 'armv7s' : 'armv7' };
    case 0x01000007:
      return { type: 'x86_64', subtype: 'all' };
    case 7:
      return { type: 'i386', subtype: 'all' };
    default:
      return { type: `CPU_0x${(cpuType >>> 0).toString(16)}`, subtype: `0x${s.toString(16)}` };
  }
}

export function inspectMachOBytes(bytes: Uint8Array, archivePath: string): MachOInspection {
  const fileName = archivePath.split('/').pop() ?? archivePath;
  const notice =
    'iOS Mach-O executables link against Darwin/Apple system libraries and cannot execute on Android (which requires ELF binaries linked against Bionic libc and ART). Authorized source code or an Android-compatible target rebuild is required.';
  if (bytes.length < 8) {
    return {
      path: archivePath, fileName, sizeBytes: bytes.length, isMachO: false, isUniversalFat: false,
      magicHex: '0x0', error: 'File too small for Mach-O header.', slices: [], architectures: [],
      androidNativeCompatible: false, androidNotice: notice,
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parseSlice = (off: number, sliceSize: number): MachOArchSlice | null => {
    if (off + 28 > bytes.length) return null;
    const magic = view.getUint32(off, true);
    let is64 = false;
    let le = true;
    if (magic === 0xfeedfacf) { is64 = true; le = true; }
    else if (magic === 0xcffaedfe) { is64 = true; le = false; }
    else if (magic === 0xfeedface) { is64 = false; le = true; }
    else if (magic === 0xcefaedfe) { is64 = false; le = false; }
    else return null;

    const hSize = is64 ? 32 : 28;
    if (off + hSize > bytes.length) return null;
    const cpu = decodeCpu(view.getUint32(off + 4, le), view.getUint32(off + 8, le));
    const ft = view.getUint32(off + 12, le);
    const ncmds = view.getUint32(off + 16, le);
    const sizeofcmds = view.getUint32(off + 20, le);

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

    let cmdOff = off + hSize;
    const end = Math.min(bytes.length, off + hSize + sizeofcmds, off + sliceSize);
    for (let i = 0; i < ncmds && cmdOff + 8 <= end; i += 1) {
      const cmd = view.getUint32(cmdOff, le);
      const cmdsize = view.getUint32(cmdOff + 4, le);
      if (cmdsize < 8 || cmdOff + cmdsize > end) break;

      if (cmd === 0xc || cmd === 0x80000018 || cmd === 0x8000001f || cmd === 0x20) {
        if (cmdsize >= 24) {
          const strOff = view.getUint32(cmdOff + 8, le);
          const name = readCString(bytes, cmdOff + strOff, cmdOff + cmdsize);
          if (name) {
            const fwMatch = name.match(/\/([^/]+)\.framework\//);
            loadDylibs.push({
              name,
              command:
                cmd === 0x80000018 ? 'LC_LOAD_WEAK_DYLIB'
                  : cmd === 0x8000001f ? 'LC_REEXPORT_DYLIB'
                    : cmd === 0x20 ? 'LC_LAZY_LOAD_DYLIB' : 'LC_LOAD_DYLIB',
              currentVersion: formatVer(view.getUint32(cmdOff + 16, le)),
              compatVersion: formatVer(view.getUint32(cmdOff + 20, le)),
              isSystem: name.startsWith('/System/Library/') || name.startsWith('/usr/lib/'),
              frameworkName: fwMatch ? fwMatch[1] : (name.split('/').pop() ?? null),
            });
          }
        }
      } else if (cmd === 0x8000001c && cmdsize >= 12) {
        const strOff = view.getUint32(cmdOff + 8, le);
        const rp = readCString(bytes, cmdOff + strOff, cmdOff + cmdsize);
        if (rp) rpaths.push(rp);
      } else if (cmd === 0x1b && cmdsize >= 24) {
        const h = Array.from(bytes.subarray(cmdOff + 8, cmdOff + 24))
          .map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      } else if (cmd === 0x80000028 && cmdsize >= 24) {
        entryPointOffset = view.getUint32(cmdOff + (le ? 8 : 12), le);
      } else if (cmd === 0x1d) {
        hasCodeSignature = true;
      } else if ((cmd === 0x21 && cmdsize >= 20) || (cmd === 0x2c && cmdsize >= 24)) {
        cryptId = view.getUint32(cmdOff + 16, le);
        encrypted = cryptId !== 0;
      } else if (cmd === 0x25 && cmdsize >= 16) {
        platform = 'iOS';
        minOsVersion = formatVer(view.getUint32(cmdOff + 8, le));
        sdkVersion = formatVer(view.getUint32(cmdOff + 12, le));
      } else if (cmd === 0x32 && cmdsize >= 24) {
        platform = view.getUint32(cmdOff + 8, le) === 2 ? 'iOS' : 'Apple OS';
        minOsVersion = formatVer(view.getUint32(cmdOff + 12, le));
        sdkVersion = formatVer(view.getUint32(cmdOff + 16, le));
      } else if (cmd === 0x19 && cmdsize >= 72) {
        const seg = readCString(bytes, cmdOff + 8, cmdOff + 24);
        if (seg) segments.push(seg);
        const nsects = view.getUint32(cmdOff + 64, le);
        sectionsCount += nsects;
        let so = cmdOff + 72;
        for (let s = 0; s < nsects && so + 80 <= cmdOff + cmdsize; s += 1) {
          const sn = readCString(bytes, so, so + 16);
          if (sn.includes('swift5') || sn.includes('swift_')) hasSwiftMetadata = true;
          if (sn.includes('objc_')) hasObjcMetadata = true;
          so += 80;
        }
      } else if (cmd === 0x1 && cmdsize >= 56) {
        const seg = readCString(bytes, cmdOff + 8, cmdOff + 24);
        if (seg) segments.push(seg);
        const nsects = view.getUint32(cmdOff + 48, le);
        sectionsCount += nsects;
        let so = cmdOff + 56;
        for (let s = 0; s < nsects && so + 68 <= cmdOff + cmdsize; s += 1) {
          const sn = readCString(bytes, so, so + 16);
          if (sn.includes('swift5') || sn.includes('swift_')) hasSwiftMetadata = true;
          if (sn.includes('objc_')) hasObjcMetadata = true;
          so += 68;
        }
      }
      cmdOff += cmdsize;
    }

    const lower = loadDylibs.map((d) => d.name.toLowerCase());
    const langs: string[] = [];
    if (hasSwiftMetadata || lower.some((n) => n.includes('libswift'))) langs.push('Swift');
    if (hasObjcMetadata || lower.some((n) => n.includes('libobjc'))) langs.push('Objective-C');
    if (lower.some((n) => n.includes('libc++'))) langs.push('C++');
    if (langs.length === 0) langs.push('C / Native');

    return {
      cpuType: cpu.type,
      cpuSubtype: cpu.subtype,
      bitness: is64 ? 64 : 32,
      endian: le ? 'LE' : 'BE',
      fileType: ft === 2 ? 'MH_EXECUTE' : ft === 6 ? 'MH_DYLIB' : `TYPE_${ft}`,
      offset: off,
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
      detectedLanguages: langs,
    };
  };

  const magicBE = view.getUint32(0, false);
  const magicLE = view.getUint32(0, true);
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    const isFat64 = magicBE === 0xcafebabf;
    const count = Math.min(view.getUint32(4, false), 16);
    const eSize = isFat64 ? 32 : 20;
    const slices: MachOArchSlice[] = [];
    for (let i = 0; i < count; i += 1) {
      const o = 8 + i * eSize;
      if (o + eSize > bytes.length) break;
      const archOff = isFat64 ? view.getUint32(o + 12, false) : view.getUint32(o + 8, false);
      const archSize = isFat64 ? view.getUint32(o + 20, false) : view.getUint32(o + 12, false);
      const s = parseSlice(archOff, Math.min(archSize, bytes.length - archOff));
      if (s) slices.push(s);
    }
    return {
      path: archivePath, fileName, sizeBytes: bytes.length, isMachO: slices.length > 0, isUniversalFat: true,
      magicHex: `0x${magicBE.toString(16)}`, error: slices.length ? null : 'Could not parse universal binary slices.',
      slices, architectures: [...new Set(slices.map((s) => `${s.cpuType} (${s.cpuSubtype})`))],
      androidNativeCompatible: false, androidNotice: notice,
    };
  }
  const single = parseSlice(0, bytes.length);
  return {
    path: archivePath, fileName, sizeBytes: bytes.length, isMachO: Boolean(single), isUniversalFat: false,
    magicHex: `0x${magicLE.toString(16).padStart(8, '0')}`,
    error: single ? null : `Not a Mach-O executable (magic 0x${magicBE.toString(16)}).`,
    slices: single ? [single] : [],
    architectures: single ? [`${single.cpuType} (${single.cpuSubtype})`] : [],
    androidNativeCompatible: false, androidNotice: notice,
  };
}

const FW_RULES: { match: string; category: FrameworkFinding['category']; level: CompatLevel; replacement: string; effort: FrameworkFinding['effort']; notes: string }[] = [
  { match: 'uikit', category: 'ui', level: 'migration_required', replacement: 'Jetpack Compose or Android Views', effort: 'high', notes: 'Rebuild UIKit controllers and Auto Layout in Android.' },
  { match: 'swiftui', category: 'ui', level: 'unsupported', replacement: 'Jetpack Compose', effort: 'high', notes: 'Apple-proprietary declarative UI.' },
  { match: 'metal', category: 'graphics', level: 'unsupported', replacement: 'Vulkan / OpenGL ES 3.x', effort: 'high', notes: 'Metal shaders require Vulkan/GLES translation.' },
  { match: 'spritekit', category: 'graphics', level: 'unsupported', replacement: 'LibGDX / Godot / Unity', effort: 'high', notes: 'Apple-only 2D game engine.' },
  { match: 'scenekit', category: 'graphics', level: 'unsupported', replacement: 'Filament / Godot / Unity', effort: 'high', notes: 'Apple-only 3D framework.' },
  { match: 'opengles', category: 'graphics', level: 'compatible', replacement: 'Android OpenGL ES 2/3 (EGL)', effort: 'low', notes: 'Portable after EGL adaptation.' },
  { match: 'avfoundation', category: 'media', level: 'migration_required', replacement: 'Media3 (ExoPlayer) / CameraX', effort: 'medium', notes: 'Map playback/capture to AndroidX APIs.' },
  { match: 'audiotoolbox', category: 'audio', level: 'migration_required', replacement: 'Oboe / AAudio', effort: 'medium', notes: 'Low-latency native audio.' },
  { match: 'foundation', category: 'system', level: 'migration_required', replacement: 'Kotlin/Java stdlib', effort: 'medium', notes: 'Replace Foundation classes.' },
  { match: 'corelocation', category: 'location', level: 'migration_required', replacement: 'Fused Location / LocationManager', effort: 'medium', notes: 'Needs runtime location permissions.' },
  { match: 'libsqlite3', category: 'storage', level: 'compatible', replacement: 'Android SQLite / Room', effort: 'low', notes: 'Schema and queries reusable.' },
  { match: 'libc++', category: 'runtime', level: 'compatible', replacement: 'NDK libc++_shared', effort: 'low', notes: 'Recompile C++ via NDK.' },
  { match: 'libz', category: 'system', level: 'compatible', replacement: 'NDK libz / java.util.zip', effort: 'none', notes: 'Available natively.' },
  { match: 'libobjc', category: 'runtime', level: 'unsupported', replacement: 'Kotlin / Java / JNI', effort: 'high', notes: 'Apple-specific runtime.' },
  { match: 'libswift', category: 'runtime', level: 'unsupported', replacement: 'Kotlin', effort: 'high', notes: 'No native Android Swift UI runtime.' },
];

const PERM_MAP = [
  { iosKey: 'NSCameraUsageDescription', androidPermissions: ['android.permission.CAMERA'], runtimeRequired: true, notes: 'Request at runtime before camera access.' },
  { iosKey: 'NSMicrophoneUsageDescription', androidPermissions: ['android.permission.RECORD_AUDIO'], runtimeRequired: true, notes: 'Request at runtime before microphone recording.' },
  { iosKey: 'NSLocationWhenInUseUsageDescription', androidPermissions: ['android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION'], runtimeRequired: true, notes: 'Request location permission on API 23+.' },
  { iosKey: 'NSPhotoLibraryUsageDescription', androidPermissions: ['android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO'], runtimeRequired: true, notes: 'Consider Android Photo Picker.' },
  { iosKey: 'NSFaceIDUsageDescription', androidPermissions: ['android.permission.USE_BIOMETRIC'], runtimeRequired: false, notes: 'Map to BiometricPrompt.' },
];

export function computeOfflineCompatibility(input: {
  rawInfoPlist: Record<string, unknown>;
  mainExecutable: MachOInspection | null;
  embeddedBinaries: MachOInspection[];
  resourceCounts: Record<ResourceCategory, { count: number; bytes: number }>;
  hasSourceCode: boolean;
}): CompatibilityReport {
  const seen = new Set<string>();
  const frameworks: FrameworkFinding[] = [];
  let drmEncrypted = false;
  for (const bin of [input.mainExecutable, ...input.embeddedBinaries]) {
    if (!bin) continue;
    for (const slice of bin.slices) {
      if (slice.encrypted) drmEncrypted = true;
      for (const dylib of slice.loadDylibs) {
        const key = (dylib.frameworkName ?? dylib.name).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const rule = FW_RULES.find((r) => dylib.name.toLowerCase().includes(r.match));
        if (rule) {
          frameworks.push({ name: dylib.frameworkName ?? dylib.name, source: dylib.name, category: rule.category, level: rule.level, androidReplacement: rule.replacement, effort: rule.effort, notes: rule.notes });
        } else if (!dylib.isSystem) {
          frameworks.push({ name: dylib.frameworkName ?? dylib.name, source: dylib.name, category: 'third_party', level: 'missing_dependency', androidReplacement: 'Android AAR or NDK rebuild', effort: 'high', notes: 'Embedded binary framework cannot link directly.' });
        } else {
          frameworks.push({ name: dylib.frameworkName ?? dylib.name, source: dylib.name, category: 'system', level: 'migration_required', androidReplacement: 'Review Android SDK equivalent', effort: 'medium', notes: 'Apple system framework.' });
        }
      }
    }
  }
  const permissions: PermissionMapping[] = [];
  for (const m of PERM_MAP) {
    const val = input.rawInfoPlist[m.iosKey];
    if (typeof val === 'string' && val.trim()) {
      permissions.push({ iosKey: m.iosKey, iosDescription: val.trim(), androidPermissions: m.androidPermissions, runtimeRequired: m.runtimeRequired, notes: m.notes });
    }
  }
  const summaryCounts = { compatible: 0, migration_required: 0, unsupported: 0, missing_dependency: 0 };
  for (const fw of frameworks) summaryCounts[fw.level] += 1;

  const totalReusable =
    input.resourceCounts.image.count + input.resourceCounts.audio.count + input.resourceCounts.video.count +
    input.resourceCounts.config.count + input.resourceCounts.localization.count + input.resourceCounts.font.count + input.resourceCounts.database.count;
  const totalFiles = Object.values(input.resourceCounts).reduce((a, b) => a + b.count, 0) || 1;
  let score = 20 + Math.round(Math.min(1, totalReusable / totalFiles) * 30) + (input.hasSourceCode ? 25 : 0);
  if (frameworks.length > 0) {
    const w = (summaryCounts.compatible + summaryCounts.migration_required * 0.45 + summaryCounts.missing_dependency * 0.15) / frameworks.length;
    score += Math.round(w * 25);
  } else score += 15;
  if (drmEncrypted) score = Math.min(score, 18);
  score = Math.max(0, Math.min(100, score));

  const blockers: string[] = [];
  if (drmEncrypted) blockers.push('FairPlay DRM encryption detected (cryptid != 0).');
  if (input.mainExecutable?.isMachO && !input.hasSourceCode) {
    blockers.push('Original source code not imported. Only assets, localizations, metadata, and Android Gradle scaffold are generated.');
  }
  for (const fw of frameworks.filter((f) => f.level === 'unsupported' || f.level === 'missing_dependency')) {
    blockers.push(`${fw.name}: ${fw.notes}`);
  }
  const recommendations: string[] = [
    'Import authorized Kotlin/Java/C++ source code (.zip) to enable native APK rebuilding.',
    'Export the generated Android Gradle project ZIP to compile the final installable APK via Android Studio or GitHub Actions.',
  ];
  if (input.resourceCounts.localization.count > 0) {
    recommendations.push(`Convert ${input.resourceCounts.localization.count} .strings file(s) to Android values-*/strings.xml.`);
  }

  return {
    generatedAt: new Date().toISOString(),
    score,
    scoreMethodology: 'Computed locally on device from asset portability (30%), source availability (25%), framework compatibility (25%), and manifest baseline (20%).',
    executableVerdict: drmEncrypted
      ? 'FairPlay-encrypted Mach-O binary — restricted.'
      : input.mainExecutable?.isMachO
        ? `Mach-O ${input.mainExecutable.architectures.join(' / ')} requires full source rebuild for Android ELF64.`
        : 'No Mach-O main executable found.',
    drmEncrypted,
    hasSourceCode: input.hasSourceCode,
    summaryCounts,
    domainBreakdown: [
      { domain: 'Native Executable & ABI', level: 'unsupported', detail: 'Mach-O ARM64 cannot execute on Android ELF64/Bionic runtime.' },
      { domain: 'Graphics Pipeline', level: frameworks.some((f) => f.category === 'graphics' && f.level === 'unsupported') ? 'unsupported' : 'migration_required', detail: 'Port Metal/SpriteKit shaders to Vulkan or OpenGL ES.' },
      { domain: 'Audio & Media', level: 'migration_required', detail: 'Map AVFoundation/CoreAudio to Media3 and Oboe.' },
      { domain: 'File System & Storage', level: 'compatible', detail: 'Maps cleanly to getFilesDir() and getObbDir().' },
      { domain: 'Application Lifecycle', level: input.hasSourceCode ? 'migration_required' : 'unsupported', detail: 'iOS UIApplication lifecycle differs from Android Activity.' },
    ],
    frameworks,
    permissions,
    blockers,
    recommendations,
  };
}
