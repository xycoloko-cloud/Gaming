// Random-access ZIP32 / ZIP64 reader using File.slice() + DecompressionStream('deflate-raw').
// Supports 10 GB+ / 100 GB+ .ipa and .zip files with minimal RAM (reads only EOCD, Central Directory, and requested entries).

export interface Zip64Entry {
  path: string;
  isDir: boolean;
  compressionMethod: number; // 0 = STORE, 8 = DEFLATE
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface Zip64ArchiveInfo {
  totalEntries: number;
  isZip64: boolean;
  entries: Zip64Entry[];
}

const textDecoder = new TextDecoder('utf-8');

function readUInt64LE(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

async function readSlice(file: Blob, start: number, end: number): Promise<Uint8Array> {
  const safeStart = Math.max(0, Math.min(start, file.size));
  const safeEnd = Math.max(safeStart, Math.min(end, file.size));
  const buf = await file.slice(safeStart, safeEnd).arrayBuffer();
  return new Uint8Array(buf);
}

export async function parseZip64Directory(file: Blob): Promise<Zip64ArchiveInfo> {
  if (file.size < 22) {
    throw new Error('File is too small to be a valid .ipa / .zip archive.');
  }
  const tailSize = Math.min(file.size, 65558);
  const tailStart = file.size - tailSize;
  const tail = await readSlice(file, tailStart, file.size);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid archive: ZIP End of Central Directory not found.');
  }

  let totalEntries = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);
  let isZip64 = false;

  // Check for ZIP64 EOCD Locator (0x07064b50) right before EOCD
  if (eocdPos >= 20 && tailView.getUint32(eocdPos - 20, true) === 0x07064b50) {
    const zip64EocdOffset = readUInt64LE(tailView, eocdPos - 12);
    if (zip64EocdOffset + 56 <= file.size) {
      const z64 = await readSlice(file, zip64EocdOffset, zip64EocdOffset + 56);
      const zv = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
      if (zv.getUint32(0, true) === 0x06064b50) {
        isZip64 = true;
        totalEntries = readUInt64LE(zv, 32);
        cdSize = readUInt64LE(zv, 40);
        cdOffset = readUInt64LE(zv, 48);
      }
    }
  } else if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    isZip64 = true;
  }

  if (cdOffset + cdSize > file.size || cdSize > 256 * 1024 * 1024) {
    throw new Error('ZIP Central Directory bounds are invalid or corrupted.');
  }

  const cdBytes = await readSlice(file, cdOffset, cdOffset + cdSize);
  const cv = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

  const entries: Zip64Entry[] = [];
  let pos = 0;
  while (pos + 46 <= cdBytes.length) {
    const sig = cv.getUint32(pos, true);
    if (sig !== 0x02014b50) break;

    const compressionMethod = cv.getUint16(pos + 10, true);
    const crc32 = cv.getUint32(pos + 16, true) >>> 0;
    let compressedSize = cv.getUint32(pos + 20, true) >>> 0;
    let uncompressedSize = cv.getUint32(pos + 24, true) >>> 0;
    const nameLen = cv.getUint16(pos + 28, true);
    const extraLen = cv.getUint16(pos + 30, true);
    const commentLen = cv.getUint16(pos + 32, true);
    let localHeaderOffset = cv.getUint32(pos + 42, true) >>> 0;

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cdBytes.length) break;

    const path = textDecoder.decode(cdBytes.subarray(nameStart, extraStart));

    // Parse ZIP64 Extended Information Extra Field (header ID 0x0001)
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      isZip64 = true;
      let ep = extraStart;
      const extraEnd = extraStart + extraLen;
      while (ep + 4 <= extraEnd) {
        const headerId = cv.getUint16(ep, true);
        const dataSize = cv.getUint16(ep + 2, true);
        const dataStart = ep + 4;
        if (headerId === 0x0001 && dataStart + dataSize <= extraEnd) {
          let cursor = dataStart;
          if (uncompressedSize === 0xffffffff && cursor + 8 <= dataStart + dataSize) {
            uncompressedSize = readUInt64LE(cv, cursor);
            cursor += 8;
          }
          if (compressedSize === 0xffffffff && cursor + 8 <= dataStart + dataSize) {
            compressedSize = readUInt64LE(cv, cursor);
            cursor += 8;
          }
          if (localHeaderOffset === 0xffffffff && cursor + 8 <= dataStart + dataSize) {
            localHeaderOffset = readUInt64LE(cv, cursor);
          }
          break;
        }
        ep = dataStart + dataSize;
      }
    }

    entries.push({
      path,
      isDir: path.endsWith('/'),
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos = nextPos;
  }

  return {
    totalEntries: Math.max(totalEntries, entries.length),
    isZip64,
    entries,
  };
}

export async function readZip64EntryBytes(
  file: Blob,
  entry: Zip64Entry,
  maxBytes = 16 * 1024 * 1024,
): Promise<Uint8Array> {
  if (entry.isDir) return new Uint8Array(0);
  const lh = await readSlice(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (lh.length < 30) throw new Error(`Invalid local header for ${entry.path}`);
  const lv = new DataView(lh.buffer, lh.byteOffset, lh.byteLength);
  if (lv.getUint32(0, true) !== 0x04034b50) {
    throw new Error(`Corrupted local header signature for ${entry.path}`);
  }
  const nameLen = lv.getUint16(26, true);
  const extraLen = lv.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;

  if (entry.compressionMethod === 0) {
    const len = Math.min(entry.uncompressedSize, maxBytes);
    return readSlice(file, dataStart, dataStart + len);
  }

  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser does not support DecompressionStream for large DEFLATE entries.');
    }
    // Read compressed data stream lazily and stop once maxBytes are decompressed
    const compStream = file.slice(dataStart, dataStart + entry.compressedSize).stream();
    const ds = new DecompressionStream('deflate-raw');
    const reader = compStream.pipeThrough(ds).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          const remain = maxBytes - total;
          if (value.length > remain) {
            chunks.push(value.subarray(0, remain));
            total += remain;
            void reader.cancel().catch(() => {});
            break;
          }
          chunks.push(value);
          total += value.length;
        }
      }
    } catch {
      // Truncated stream after cancelling at maxBytes is expected
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.path}`);
}
