import AdmZip from 'adm-zip';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = row + 1 + x * 3;
      const shade = Math.round(((x + y) / (width + height)) * 36);
      raw[px] = Math.min(255, r + shade);
      raw[px + 1] = Math.min(255, g + shade);
      raw[px + 2] = Math.min(255, b + shade);
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function createWavTone(durationSec = 0.25, sampleRate = 16000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.2;
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buf;
}

function padTo8(size: number): number {
  return (size + 7) & ~7;
}

function buildLoadDylibCmd(dylibPath: string, curVer: number, compatVer: number, weak = false): Buffer {
  const strBytes = Buffer.from(`${dylibPath}\0`, 'utf8');
  const cmdsize = padTo8(24 + strBytes.length);
  const buf = Buffer.alloc(cmdsize);
  buf.writeUInt32LE(weak ? 0x80000018 : 0xc, 0);
  buf.writeUInt32LE(cmdsize, 4);
  buf.writeUInt32LE(24, 8); // name offset
  buf.writeUInt32LE(2, 12); // timestamp
  buf.writeUInt32LE(curVer, 16);
  buf.writeUInt32LE(compatVer, 20);
  strBytes.copy(buf, 24);
  return buf;
}

function buildVersionCmd(minVer: number, sdkVer: number): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32LE(0x32, 0); // LC_BUILD_VERSION
  buf.writeUInt32LE(24, 4);
  buf.writeUInt32LE(2, 8); // iOS platform
  buf.writeUInt32LE(minVer, 12);
  buf.writeUInt32LE(sdkVer, 16);
  buf.writeUInt32LE(0, 20); // ntools
  return buf;
}

function buildUuidCmd(): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32LE(0x1b, 0); // LC_UUID
  buf.writeUInt32LE(24, 4);
  Buffer.from('4950413241504b31494f5332414e4431', 'hex').copy(buf, 8);
  return buf;
}

function buildEncryptionInfo64Cmd(cryptId = 0): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32LE(0x2c, 0); // LC_ENCRYPTION_INFO_64
  buf.writeUInt32LE(24, 4);
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(0, 12);
  buf.writeUInt32LE(cryptId, 16);
  buf.writeUInt32LE(0, 20);
  return buf;
}

function buildMainCmd(): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32LE(0x80000028, 0); // LC_MAIN
  buf.writeUInt32LE(24, 4);
  buf.writeUInt32LE(0x4000, 8);
  buf.writeUInt32LE(0, 12);
  return buf;
}

function buildSegment64Cmd(segName: string, sections: string[]): Buffer {
  const cmdsize = 72 + sections.length * 80;
  const buf = Buffer.alloc(cmdsize);
  buf.writeUInt32LE(0x19, 0); // LC_SEGMENT_64
  buf.writeUInt32LE(cmdsize, 4);
  buf.write(segName, 8, 'ascii');
  buf.writeUInt32LE(sections.length, 64);
  sections.forEach((sect, idx) => {
    const off = 72 + idx * 80;
    buf.write(sect, off, 'ascii');
    buf.write(segName, off + 16, 'ascii');
  });
  return buf;
}

/**
 * Generates a real, spec-compliant ARM64 64-bit Mach-O binary buffer for authorized testing.
 */
function buildSyntheticArm64MachO(): Buffer {
  const cmds: Buffer[] = [
    buildSegment64Cmd('__TEXT', ['__text', '__swift5_types', '__cstring']),
    buildSegment64Cmd('__DATA', ['__objc_classlist', '__data']),
    buildUuidCmd(),
    buildVersionCmd((15 << 16) | (0 << 8), (18 << 16) | (0 << 8)),
    buildEncryptionInfo64Cmd(0), // Unencrypted authorized dev build
    buildMainCmd(),
    buildLoadDylibCmd('/System/Library/Frameworks/UIKit.framework/UIKit', 0x1e1b0000, 0x00010000),
    buildLoadDylibCmd('/System/Library/Frameworks/Foundation.framework/Foundation', 0x0c000000, 0x012c0000),
    buildLoadDylibCmd('/System/Library/Frameworks/Metal.framework/Metal', 0x015b0000, 0x00010000),
    buildLoadDylibCmd('/System/Library/Frameworks/OpenGLES.framework/OpenGLES', 0x00010000, 0x00010000),
    buildLoadDylibCmd('/System/Library/Frameworks/AVFoundation.framework/AVFoundation', 0x00020000, 0x00010000),
    buildLoadDylibCmd('/System/Library/Frameworks/CoreLocation.framework/CoreLocation', 0x0a000000, 0x00010000),
    buildLoadDylibCmd('/usr/lib/libsqlite3.dylib', 0x00090000, 0x00090000),
    buildLoadDylibCmd('/usr/lib/libc++.1.dylib', 0x06000000, 0x00010000),
    buildLoadDylibCmd('/usr/lib/libz.1.dylib', 0x0001020c, 0x00010000),
    buildLoadDylibCmd('/usr/lib/libobjc.A.dylib', 0x00e40000, 0x00010000),
  ];

  const loadCommands = Buffer.concat(cmds);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  header.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  header.writeUInt32LE(0, 8); // CPU_SUBTYPE_ARM64_ALL
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  header.writeUInt32LE(cmds.length, 16);
  header.writeUInt32LE(loadCommands.length, 20);
  header.writeUInt32LE(0x00200085, 24); // MH_NOUNDEFS | MH_DYLDLINK | MH_TWOLEVEL | MH_PIE
  header.writeUInt32LE(0, 28);

  const padding = Buffer.alloc(1024);
  return Buffer.concat([header, loadCommands, padding]);
}

/**
 * Creates a real, authorized sample .ipa ZIP archive on disk so users can test every parser and engine end-to-end.
 */
export function writeSyntheticSampleIpa(targetDir: string, bundleName = 'AstroGridSample'): {
  filePath: string;
  fileName: string;
} {
  const fileName = `${bundleName}_AuthorizedSample.ipa`;
  const filePath = path.join(targetDir, fileName);
  const appDir = `Payload/${bundleName}.app`;

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.studio.astrogrid.sample</string>
  <key>CFBundleDisplayName</key>
  <string>AstroGrid Sample</string>
  <key>CFBundleName</key>
  <string>${bundleName}</string>
  <key>CFBundleExecutable</key>
  <string>${bundleName}</string>
  <key>CFBundleShortVersionString</key>
  <string>1.4.2</string>
  <key>CFBundleVersion</key>
  <string>142</string>
  <key>MinimumOSVersion</key>
  <string>15.0</string>
  <key>UIDeviceFamily</key>
  <array>
    <integer>1</integer>
    <integer>2</integer>
  </array>
  <key>UIRequiredDeviceCapabilities</key>
  <array>
    <string>arm64</string>
    <string>metal</string>
  </array>
  <key>NSCameraUsageDescription</key>
  <string>Used for optional AR calibration preview.</string>
  <key>NSLocationWhenInUseUsageDescription</key>
  <string>Used to display regional tournament leaderboards.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Used for optional in-game voice chat.</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>astrogrid</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
`;

  const enStrings = `/* English Localization */
"app_title" = "AstroGrid";
"play_button" = "Start Mission";
"settings_audio" = "Audio Volume";
"obb_loading" = "Loading expansion pack resources...";
"privacy_notice" = "Authorized development sample package.";
`;
  const esStrings = `/* Spanish Localization */
"app_title" = "AstroGrid";
"play_button" = "Iniciar Misión";
"settings_audio" = "Volumen de Audio";
"obb_loading" = "Cargando paquete de recursos...";
"privacy_notice" = "Paquete de muestra autorizado.";
`;
  const jaStrings = `/* Japanese Localization */
"app_title" = "AstroGrid";
"play_button" = "ミッション開始";
"settings_audio" = "音量";
"obb_loading" = "拡張パックを読み込み中...";
"privacy_notice" = "認証済み開発サンプルパッケージ。";
`;

  const zip = new AdmZip();
  zip.addFile(`${appDir}/Info.plist`, Buffer.from(infoPlist, 'utf8'));
  zip.addFile(`${appDir}/${bundleName}`, buildSyntheticArm64MachO());
  zip.addFile(`${appDir}/AppIcon60x60@3x.png`, createSolidPng(180, 180, 28, 72, 160));
  zip.addFile(`${appDir}/assets/textures/terrain_tile.png`, createSolidPng(256, 256, 36, 98, 128));
  zip.addFile(`${appDir}/assets/textures/hud_panel.png`, createSolidPng(128, 64, 22, 32, 54));
  zip.addFile(`${appDir}/assets/audio/ui_chime.wav`, createWavTone(0.3, 16000));
  zip.addFile(
    `${appDir}/assets/config/game_config.json`,
    Buffer.from(
      JSON.stringify(
        {
          engine: 'custom-cpp-es3',
          targetFps: 60,
          textureCompression: ['ASTC', 'ETC2'],
          levels: ['sector_01.json', 'sector_02.json'],
          audio: { masterVolume: 0.85, sfxFormat: 'wav' },
        },
        null,
        2,
      ),
      'utf8',
    ),
  );
  zip.addFile(
    `${appDir}/assets/config/manifest.xml`,
    Buffer.from(
      '<?xml version="1.0" encoding="utf-8"?>\n<manifest version="1.4.2">\n  <pack id="base_textures" priority="1" />\n  <pack id="audio_bank" priority="2" />\n</manifest>\n',
      'utf8',
    ),
  );
  zip.addFile(
    `${appDir}/assets/shaders/main.metal`,
    Buffer.from('// Sample Metal shader stub\n#include <metal_stdlib>\nusing namespace metal;\n', 'utf8'),
  );
  zip.addFile(`${appDir}/en.lproj/Localizable.strings`, Buffer.from(enStrings, 'utf8'));
  zip.addFile(`${appDir}/es.lproj/Localizable.strings`, Buffer.from(esStrings, 'utf8'));
  zip.addFile(`${appDir}/ja.lproj/Localizable.strings`, Buffer.from(jaStrings, 'utf8'));
  zip.writeZip(filePath);

  return { filePath, fileName };
}
