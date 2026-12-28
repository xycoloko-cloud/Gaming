package com.ipa2apk.studio

import android.content.ContentResolver
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import java.util.zip.CRC32
import java.util.zip.Inflater
import java.util.zip.InflaterInputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class NativeZipEntry(
    val path: String,
    val isDir: Boolean,
    val compressionMethod: Int,
    val crc32: Long,
    val compressedSize: Long,
    val uncompressedSize: Long,
    val localHeaderOffset: Long
)

data class NativeZipIndex(
    val fileSize: Long,
    val totalEntries: Long,
    val isZip64: Boolean,
    val entries: List<NativeZipEntry>
)

/**
 * Zero-copy, random-access ZIP32 / ZIP64 reader over Android SAF content:// URIs.
 * Uses FileChannel positional reads so 10 GB+ / 50 GB+ .ipa and .zip archives
 * open in under a second with minimal RAM and zero temp-file copying.
 */
object NativeZip64Engine {

    private fun readRange(channel: FileChannel, offset: Long, length: Int): ByteArray {
        val buf = ByteBuffer.allocate(length)
        var pos = offset
        while (buf.hasRemaining()) {
            val read = channel.read(buf, pos)
            if (read <= 0) break
            pos += read
        }
        return if (buf.position() == length) {
            buf.array()
        } else {
            buf.array().copyOf(buf.position())
        }
    }

    private fun u16(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xff) or ((b[off + 1].toInt() and 0xff) shl 8)

    private fun u32(b: ByteArray, off: Int): Long =
        ((b[off].toLong() and 0xffL)) or
            ((b[off + 1].toLong() and 0xffL) shl 8) or
            ((b[off + 2].toLong() and 0xffL) shl 16) or
            ((b[off + 3].toLong() and 0xffL) shl 24)

    private fun u64(b: ByteArray, off: Int): Long =
        ByteBuffer.wrap(b, off, 8).order(ByteOrder.LITTLE_ENDIAN).long

    fun readIndex(resolver: ContentResolver, uri: Uri): NativeZipIndex {
        val pfd: ParcelFileDescriptor = resolver.openFileDescriptor(uri, "r")
            ?: throw IllegalStateException("Cannot open file descriptor for selected archive.")
        pfd.use {
            val fis = ParcelFileDescriptor.AutoCloseInputStream(it)
            fis.use { stream ->
                val channel = stream.channel
                val fileSize = channel.size()
                if (fileSize < 22L) {
                    throw IllegalArgumentException("File too small to be a valid .ipa / .zip archive.")
                }

                val tailSize = minOf(fileSize, 65558L).toInt()
                val tail = readRange(channel, fileSize - tailSize, tailSize)

                var eocdPos = -1
                for (i in tail.size - 22 downTo 0) {
                    if (u32(tail, i) == 0x06054b50L) {
                        eocdPos = i
                        break
                    }
                }
                if (eocdPos < 0) {
                    throw IllegalArgumentException("ZIP End of Central Directory not found.")
                }

                var totalEntries = u16(tail, eocdPos + 10).toLong()
                var cdSize = u32(tail, eocdPos + 12)
                var cdOffset = u32(tail, eocdPos + 16)
                var isZip64 = false

                // ZIP64 EOCD Locator (0x07064b50) sits 20 bytes before standard EOCD
                if (eocdPos >= 20 && u32(tail, eocdPos - 20) == 0x07064b50L) {
                    val z64Offset = u64(tail, eocdPos - 12)
                    if (z64Offset >= 0 && z64Offset + 56L <= fileSize) {
                        val z64 = readRange(channel, z64Offset, 56)
                        if (z64.size >= 56 && u32(z64, 0) == 0x06064b50L) {
                            isZip64 = true
                            totalEntries = u64(z64, 32)
                            cdSize = u64(z64, 40)
                            cdOffset = u64(z64, 48)
                        }
                    }
                } else if (cdOffset == 0xffffffffL || cdSize == 0xffffffffL || totalEntries == 0xffffL) {
                    isZip64 = true
                }

                if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize || cdSize > 256L * 1024L * 1024L) {
                    throw IllegalArgumentException("ZIP Central Directory bounds are invalid.")
                }

                val cd = readRange(channel, cdOffset, cdSize.toInt())
                val entries = mutableListOf<NativeZipEntry>()
                var pos = 0
                while (pos + 46 <= cd.size) {
                    if (u32(cd, pos) != 0x02014b50L) break
                    val method = u16(cd, pos + 10)
                    val crc = u32(cd, pos + 16)
                    var compSize = u32(cd, pos + 20)
                    var uncompSize = u32(cd, pos + 24)
                    val nameLen = u16(cd, pos + 28)
                    val extraLen = u16(cd, pos + 30)
                    val commentLen = u16(cd, pos + 32)
                    var localOff = u32(cd, pos + 42)

                    val nameStart = pos + 46
                    val extraStart = nameStart + nameLen
                    val nextPos = extraStart + extraLen + commentLen
                    if (nextPos > cd.size) break

                    val path = String(cd, nameStart, nameLen, Charsets.UTF_8)

                    if (uncompSize == 0xffffffffL || compSize == 0xffffffffL || localOff == 0xffffffffL) {
                        isZip64 = true
                        var ep = extraStart
                        val extraEnd = extraStart + extraLen
                        while (ep + 4 <= extraEnd) {
                            val headerId = u16(cd, ep)
                            val dataSize = u16(cd, ep + 2)
                            val dataStart = ep + 4
                            if (headerId == 0x0001 && dataStart + dataSize <= extraEnd) {
                                var cursor = dataStart
                                if (uncompSize == 0xffffffffL && cursor + 8 <= dataStart + dataSize) {
                                    uncompSize = u64(cd, cursor)
                                    cursor += 8
                                }
                                if (compSize == 0xffffffffL && cursor + 8 <= dataStart + dataSize) {
                                    compSize = u64(cd, cursor)
                                    cursor += 8
                                }
                                if (localOff == 0xffffffffL && cursor + 8 <= dataStart + dataSize) {
                                    localOff = u64(cd, cursor)
                                }
                                break
                            }
                            ep = dataStart + dataSize
                        }
                    }

                    entries.add(
                        NativeZipEntry(
                            path = path,
                            isDir = path.endsWith("/"),
                            compressionMethod = method,
                            crc32 = crc,
                            compressedSize = compSize,
                            uncompressedSize = uncompSize,
                            localHeaderOffset = localOff
                        )
                    )
                    pos = nextPos
                }

                return NativeZipIndex(
                    fileSize = fileSize,
                    totalEntries = maxOf(totalEntries, entries.size.toLong()),
                    isZip64 = isZip64,
                    entries = entries
                )
            }
        }
    }

    private fun openEntryRawStream(channel: FileChannel, entry: NativeZipEntry): InputStream {
        val lh = readRange(channel, entry.localHeaderOffset, 30)
        if (lh.size < 30 || u32(lh, 0) != 0x04034b50L) {
            throw IllegalArgumentException("Corrupted local header for ${entry.path}")
        }
        val nameLen = u16(lh, 26)
        val extraLen = u16(lh, 28)
        val dataStart = entry.localHeaderOffset + 30L + nameLen.toLong() + extraLen.toLong()

        val bounded = object : InputStream() {
            private var pos = dataStart
            private var remaining = entry.compressedSize
            private val one = ByteBuffer.allocate(1)

            override fun read(): Int {
                if (remaining <= 0L) return -1
                one.clear()
                val n = channel.read(one, pos)
                if (n <= 0) return -1
                pos += 1L
                remaining -= 1L
                return one.get(0).toInt() and 0xff
            }

            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (remaining <= 0L) return -1
                val toRead = minOf(len.toLong(), remaining).toInt()
                val buf = ByteBuffer.wrap(b, off, toRead)
                val n = channel.read(buf, pos)
                if (n <= 0) return -1
                pos += n.toLong()
                remaining -= n.toLong()
                return n
            }
        }

        return when (entry.compressionMethod) {
            0 -> bounded
            8 -> InflaterInputStream(bounded, Inflater(true), 64 * 1024)
            else -> throw UnsupportedOperationException("Unsupported compression method ${entry.compressionMethod}")
        }
    }

    fun readEntryBytes(
        resolver: ContentResolver,
        uri: Uri,
        entry: NativeZipEntry,
        maxBytes: Int = 4 * 1024 * 1024
    ): ByteArray {
        val pfd = resolver.openFileDescriptor(uri, "r")
            ?: throw IllegalStateException("Cannot open file descriptor.")
        pfd.use {
            ParcelFileDescriptor.AutoCloseInputStream(it).use { fis ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(64 * 1024)
                var total = 0
                openEntryRawStream(fis.channel, entry).use { entryStream ->
                    while (total < maxBytes) {
                        val toRead = minOf(buf.size, maxBytes - total)
                        val n = entryStream.read(buf, 0, toRead)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        total += n
                    }
                }
                return out.toByteArray()
            }
        }
    }

    /**
     * Streams matching entries directly from a 10 GB+ source archive to an output OBB ZIP stream
     * without loading the full archive into memory.
     */
    fun streamObbArchive(
        resolver: ContentResolver,
        sourceUri: Uri,
        index: NativeZipIndex,
        stripPrefix: String,
        allowedExtensions: Set<String>,
        deflate: Boolean,
        outputStream: OutputStream
    ): Pair<Int, Long> {
        var count = 0
        var totalBytes = 0L
        val pfd = resolver.openFileDescriptor(sourceUri, "r")
            ?: throw IllegalStateException("Cannot open source archive.")
        pfd.use {
            ParcelFileDescriptor.AutoCloseInputStream(it).use { fis ->
                val channel = fis.channel
                val zos = ZipOutputStream(outputStream)
                zos.setMethod(if (deflate) ZipOutputStream.DEFLATED else ZipOutputStream.STORED)
                val buf = ByteArray(256 * 1024)
                zos.use { zipOut ->
                    for (entry in index.entries) {
                        if (entry.isDir) continue
                        val ext = entry.path.substringAfterLast('.', "").lowercase()
                        if (allowedExtensions.isNotEmpty() && !allowedExtensions.contains(".$ext")) continue
                        val relPath = if (stripPrefix.isNotEmpty() && entry.path.startsWith(stripPrefix)) {
                            entry.path.removePrefix(stripPrefix)
                        } else {
                            entry.path
                        }
                        if (relPath.isEmpty() || relPath.contains("..")) continue

                        val ze = ZipEntry(relPath)
                        if (!deflate) {
                            // STORE requires size, compressedSize, and crc32 before writing bytes
                            ze.method = ZipEntry.STORED
                            ze.size = entry.uncompressedSize
                            ze.compressedSize = entry.uncompressedSize
                            ze.crc = entry.crc32
                        }
                        zipOut.putNextEntry(ze)
                        try {
                            openEntryRawStream(channel, entry).use { s ->
                                val crcCheck = if (!deflate) CRC32() else null
                                while (true) {
                                    val n = s.read(buf)
                                    if (n <= 0) break
                                    zipOut.write(buf, 0, n)
                                    crcCheck?.update(buf, 0, n)
                                    totalBytes += n.toLong()
                                }
                            }
                            count += 1
                        } finally {
                            zipOut.closeEntry()
                        }
                    }
                }
            }
        }
        return count to totalBytes
    }
}
