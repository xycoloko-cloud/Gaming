package com.ipa2apk.studio

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val localDomain = "appassets.androidplatform.net"
    private val startUrl = "https://$localDomain/index.html"

    private val archiveUris = ConcurrentHashMap<String, Uri>()
    private val archiveIndexes = ConcurrentHashMap<String, NativeZipIndex>()
    private val archiveNames = ConcurrentHashMap<String, String>()
    private val prefsName = "ipa2apk_native_archives"

    private fun resolveDisplayName(uri: Uri, fallbackIndex: Int): String {
        var name: String? = null
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) name = c.getString(idx)
                }
            }
        } catch (_: Exception) {
            // Ignore and use fallback
        }
        val raw = (name ?: uri.lastPathSegment ?: "import_$fallbackIndex.bin")
        val safe = File(raw).name.replace(Regex("[^a-zA-Z0-9._-]"), "_").trim('.')
        return safe.ifEmpty { "import_$fallbackIndex.bin" }
    }

    private fun emitJs(script: String) {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    // Zero-copy picker specifically for 10 GB+ .ipa / .zip archives via SAF + NativeZip64Engine
    private val largeArchiveLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != RESULT_OK || result.data?.data == null) {
            emitJs("window.__onNativeArchivePicked && window.__onNativeArchivePicked(null);")
            return@registerForActivityResult
        }
        val uri = result.data!!.data!!
        try {
            contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        } catch (_: Exception) {
            // Still readable in this session even if provider doesn't persist permissions
        }

        Thread {
            try {
                val archiveId = "arch_${UUID.randomUUID().toString().replace("-", "").take(12)}"
                val fileName = resolveDisplayName(uri, 0)
                val index = NativeZip64Engine.readIndex(contentResolver, uri)

                archiveUris[archiveId] = uri
                archiveIndexes[archiveId] = index
                archiveNames[archiveId] = fileName
                getSharedPreferences(prefsName, MODE_PRIVATE)
                    .edit()
                    .putString("uri_$archiveId", uri.toString())
                    .putString("name_$archiveId", fileName)
                    .apply()

                val payload = JSONObject().apply {
                    put("id", archiveId)
                    put("name", fileName)
                    put("sizeBytes", index.fileSize)
                    put("isZip64", index.isZip64)
                    put("totalEntries", index.totalEntries)
                }
                emitJs(
                    "window.__onNativeArchivePicked && window.__onNativeArchivePicked(${JSONObject.quote(payload.toString())});"
                )
            } catch (e: Exception) {
                val errPayload = JSONObject().apply {
                    put("error", e.message ?: "Unable to read ZIP/IPA archive.")
                }
                emitJs(
                    "window.__onNativeArchivePicked && window.__onNativeArchivePicked(${JSONObject.quote(errPayload.toString())});"
                )
            }
        }.start()
    }

    private fun copyPickedUrisToCache(rawUris: List<Uri>): Array<Uri>? {
        val importDir = File(cacheDir, "picked_imports")
        if (importDir.exists()) {
            importDir.listFiles()?.forEach { it.delete() }
        } else {
            importDir.mkdirs()
        }

        val resultUris = mutableListOf<Uri>()
        rawUris.forEachIndexed { index, sourceUri ->
            val fileName = resolveDisplayName(sourceUri, index)
            val destFile = File(importDir, "${index}_$fileName")
            val input = contentResolver.openInputStream(sourceUri)
                ?: throw IllegalStateException("Cannot open stream for $fileName")
            input.use { stream ->
                FileOutputStream(destFile).use { out ->
                    stream.copyTo(out, bufferSize = 64 * 1024)
                }
            }
            val providerUri = FileProvider.getUriForFile(
                this,
                "$packageName.fileprovider",
                destFile
            )
            grantUriPermission(
                packageName,
                providerUri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
            resultUris.add(providerUri)
        }
        return if (resultUris.isEmpty()) null else resultUris.toTypedArray()
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback ?: return@registerForActivityResult
        filePathCallback = null

        if (result.resultCode != RESULT_OK || result.data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val data = result.data!!
        val picked = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                picked.add(clip.getItemAt(i).uri)
            }
        } else {
            data.data?.let { picked.add(it) }
        }

        if (picked.isEmpty()) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        picked.forEach { uri ->
            try {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
            } catch (_: Exception) {
                // Non-persistable URI is still readable right now while copying to cache.
            }
        }

        Thread {
            try {
                val safeUris = copyPickedUrisToCache(picked)
                runOnUiThread {
                    callback.onReceiveValue(safeUris)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "Hindi mabasa ang file: ${e.message ?: "permission error"}",
                        Toast.LENGTH_LONG
                    ).show()
                    callback.onReceiveValue(null)
                }
            }
        }.start()
    }

    private fun getOrLoadArchive(archiveId: String): Pair<Uri, NativeZipIndex>? {
        val existingUri = archiveUris[archiveId]
        val existingIdx = archiveIndexes[archiveId]
        if (existingUri != null && existingIdx != null) {
            return existingUri to existingIdx
        }
        val savedUriStr = getSharedPreferences(prefsName, MODE_PRIVATE)
            .getString("uri_$archiveId", null) ?: return null
        return try {
            val uri = Uri.parse(savedUriStr)
            val idx = NativeZip64Engine.readIndex(contentResolver, uri)
            archiveUris[archiveId] = uri
            archiveIndexes[archiveId] = idx
            uri to idx
        } catch (_: Exception) {
            null
        }
    }

    inner class AndroidArchiveBridge {
        @JavascriptInterface
        fun isAvailable(): Boolean = true

        @JavascriptInterface
        fun pickLargeArchive() {
            runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or
                            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                    )
                }
                try {
                    largeArchiveLauncher.launch(intent)
                } catch (_: Exception) {
                    val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    try {
                        largeArchiveLauncher.launch(Intent.createChooser(fallback, "Select .ipa / .zip"))
                    } catch (_: Exception) {
                        emitJs(
                            "window.__onNativeArchivePicked && window.__onNativeArchivePicked(${JSONObject.quote("{\"error\":\"File picker unavailable.\"}")});"
                        )
                    }
                }
            }
        }

        @JavascriptInterface
        fun listEntriesJson(archiveId: String, maxEntries: Int): String {
            val pair = getOrLoadArchive(archiveId) ?: return "{\"error\":\"Archive reference expired — please pick the file again.\"}"
            val idx = pair.second
            val cap = maxEntries.coerceIn(100, 10000)
            val arr = JSONArray()
            var totalUncompressed = 0L
            for (e in idx.entries) {
                if (!e.isDir) totalUncompressed += e.uncompressedSize
            }

            // Always include critical metadata entries (Info.plist, .strings, .dylib, .framework/*, icon PNGs)
            val critical = mutableListOf<NativeZipEntry>()
            val others = mutableListOf<NativeZipEntry>()
            for (e in idx.entries) {
                if (e.isDir) continue
                val low = e.path.lowercase()
                if (
                    low.endsWith("info.plist") ||
                    low.endsWith(".strings") ||
                    low.endsWith(".dylib") ||
                    low.contains(".framework/") ||
                    low.contains("appicon") ||
                    !e.path.substringAfterLast('/').contains('.')
                ) {
                    critical.add(e)
                } else {
                    others.add(e)
                }
            }

            val selected = (critical + others).take(cap)
            for (e in selected) {
                arr.put(
                    JSONObject().apply {
                        put("path", e.path)
                        put("isDir", e.isDir)
                        put("compressionMethod", e.compressionMethod)
                        put("crc32", e.crc32)
                        put("compressedSize", e.compressedSize)
                        put("uncompressedSize", e.uncompressedSize)
                        put("localHeaderOffset", e.localHeaderOffset)
                    }
                )
            }

            return JSONObject().apply {
                put("fileSize", idx.fileSize)
                put("totalEntries", idx.totalEntries)
                put("totalUncompressedBytes", totalUncompressed)
                put("isZip64", idx.isZip64)
                put("truncated", idx.entries.count { !it.isDir } > cap)
                put("entries", arr)
            }.toString()
        }

        @JavascriptInterface
        fun readEntryBase64(archiveId: String, entryPath: String, maxBytes: Int): String {
            val pair = getOrLoadArchive(archiveId) ?: return ""
            val entry = pair.second.entries.firstOrNull { it.path == entryPath } ?: return ""
            return try {
                val bytes = NativeZip64Engine.readEntryBytes(
                    contentResolver,
                    pair.first,
                    entry,
                    maxBytes.coerceIn(1024, 8 * 1024 * 1024)
                )
                Base64.encodeToString(bytes, Base64.NO_WRAP)
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun buildObbFromArchive(
            archiveId: String,
            outputFileName: String,
            stripPrefix: String,
            allowedExtsJson: String,
            deflate: Boolean
        ) {
            val safeName = File(outputFileName).name
                .replace(Regex("[^a-zA-Z0-9._-]"), "_")
                .trim('.')
                .ifEmpty { "main.1.com.ported.app.obb" }

            Thread {
                try {
                    val pair = getOrLoadArchive(archiveId)
                        ?: throw IllegalStateException("Archive reference expired — re-select the .ipa/.zip file.")
                    val extArr = JSONArray(allowedExtsJson)
                    val exts = mutableSetOf<String>()
                    for (i in 0 until extArr.length()) {
                        exts.add(extArr.getString(i).lowercase())
                    }

                    val outResult: Pair<Int, Long>
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val values = ContentValues().apply {
                            put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                            put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream")
                            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/IPA2APK_OUTPUT")
                            put(MediaStore.Downloads.IS_PENDING, 1)
                        }
                        val outUri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                            ?: throw IllegalStateException("Could not create OBB file in Downloads.")
                        outResult = contentResolver.openOutputStream(outUri)!!.use { os ->
                            NativeZip64Engine.streamObbArchive(
                                contentResolver, pair.first, pair.second, stripPrefix, exts, deflate, os
                            )
                        }
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        contentResolver.update(outUri, values, null, null)
                    } else {
                        val dir = File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                            "IPA2APK_OUTPUT"
                        )
                        if (!dir.exists()) dir.mkdirs()
                        outResult = FileOutputStream(File(dir, safeName)).use { os ->
                            NativeZip64Engine.streamObbArchive(
                                contentResolver, pair.first, pair.second, stripPrefix, exts, deflate, os
                            )
                        }
                    }

                    val payload = JSONObject().apply {
                        put("ok", true)
                        put("fileName", safeName)
                        put("entryCount", outResult.first)
                        put("sizeBytes", outResult.second)
                        put("savedPath", "Downloads/IPA2APK_OUTPUT/$safeName")
                    }
                    runOnUiThread {
                        Toast.makeText(
                            this@MainActivity,
                            "OBB saved: Downloads/IPA2APK_OUTPUT/$safeName (${outResult.first} files)",
                            Toast.LENGTH_LONG
                        ).show()
                    }
                    emitJs("window.__onNativeObbDone && window.__onNativeObbDone(${JSONObject.quote(payload.toString())});")
                } catch (e: Exception) {
                    val err = JSONObject().apply {
                        put("ok", false)
                        put("error", e.message ?: "Streaming OBB build failed.")
                    }
                    runOnUiThread {
                        Toast.makeText(this@MainActivity, "OBB error: ${e.message}", Toast.LENGTH_LONG).show()
                    }
                    emitJs("window.__onNativeObbDone && window.__onNativeObbDone(${JSONObject.quote(err.toString())});")
                }
            }.start()
        }
    }

    private fun guessMimeType(path: String): String {
        return when (path.substringAfterLast('.', "").lowercase()) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "svg" -> "image/svg+xml"
            "ico" -> "image/x-icon"
            "webp" -> "image/webp"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "ttf" -> "font/ttf"
            "wasm" -> "application/wasm"
            else -> "application/octet-stream"
        }
    }

    private fun isBinaryMime(mime: String): Boolean {
        return mime.startsWith("image/") ||
            mime.startsWith("font/") ||
            mime == "application/wasm" ||
            mime == "application/octet-stream"
    }

    private fun buildLocalResponse(
        mime: String,
        stream: InputStream,
        status: Int = 200,
        reason: String = "OK"
    ): WebResourceResponse {
        val encoding = if (isBinaryMime(mime)) null else "UTF-8"
        val headers = mapOf(
            "Access-Control-Allow-Origin" to "https://$localDomain",
            "Cache-Control" to "no-cache"
        )
        return WebResourceResponse(mime, encoding, status, reason, headers, stream)
    }

    private fun openBundledAsset(rawPath: String): WebResourceResponse? {
        val cleanPath = rawPath.trimStart('/').substringBefore('?').substringBefore('#')
        if (cleanPath == "sw.js" || cleanPath == "registerSW.js") {
            return buildLocalResponse(
                "application/javascript",
                ByteArrayInputStream("".toByteArray(Charsets.UTF_8))
            )
        }
        val normalized = if (cleanPath.isEmpty()) "index.html" else cleanPath
        if (normalized.contains("..")) return null
        val assetPath = "www/$normalized"
        return try {
            val stream = assets.open(assetPath)
            buildLocalResponse(guessMimeType(normalized), stream)
        } catch (_: Exception) {
            if (!normalized.substringAfterLast('/').contains('.')) {
                try {
                    val stream = assets.open("www/index.html")
                    buildLocalResponse("text/html", stream)
                } catch (_: Exception) {
                    null
                }
            } else {
                null
            }
        }
    }

    inner class AndroidDownloadsBridge {
        @JavascriptInterface
        fun saveBase64File(fileName: String, mimeType: String, base64Data: String): Boolean {
            return try {
                val safeBase = File(fileName).name
                    .replace(Regex("[^a-zA-Z0-9._-]"), "_")
                    .trim('.')
                    .ifEmpty { "output.bin" }
                val safeMime = mimeType.ifBlank { "application/octet-stream" }
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeBase)
                        put(MediaStore.Downloads.MIME_TYPE, safeMime)
                        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/IPA2APK_OUTPUT")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return false
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                    } ?: return false
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                } else {
                    val dir = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "IPA2APK_OUTPUT"
                    )
                    if (!dir.exists()) dir.mkdirs()
                    FileOutputStream(File(dir, safeBase)).use { out ->
                        out.write(bytes)
                    }
                }

                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "Saved to Downloads/IPA2APK_OUTPUT/$safeBase",
                        Toast.LENGTH_LONG
                    ).show()
                }
                true
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "Save failed: ${e.message}",
                        Toast.LENGTH_LONG
                    ).show()
                }
                false
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(localDomain)
            .addPathHandler("/") { path -> openBundledAsset(path) }
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0E14"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.setSupportZoom(false)
            settings.javaScriptCanOpenWindowsAutomatically = false

            addJavascriptInterface(AndroidDownloadsBridge(), "AndroidDownloads")
            addJavascriptInterface(AndroidArchiveBridge(), "AndroidArchive")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val url = request?.url ?: return null
                    if (url.host == localDomain) {
                        return assetLoader.shouldInterceptRequest(url)
                    }
                    return WebResourceResponse(
                        "text/plain",
                        "UTF-8",
                        403,
                        "Offline",
                        emptyMap(),
                        ByteArrayInputStream(ByteArray(0))
                    )
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    return uri.host != localDomain
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    params: FileChooserParams?
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    val allowMultiple = params?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                    val safIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        )
                        if (allowMultiple) {
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        }
                    }
                    return try {
                        fileChooserLauncher.launch(safIntent)
                        true
                    } catch (_: Exception) {
                        val fallbackIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            if (allowMultiple) {
                                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                            }
                        }
                        try {
                            fileChooserLauncher.launch(Intent.createChooser(fallbackIntent, "Select File"))
                            true
                        } catch (_: Exception) {
                            filePathCallback = null
                            Toast.makeText(this@MainActivity, "File picker unavailable.", Toast.LENGTH_SHORT).show()
                            false
                        }
                    }
                }
            }
        }

        setContentView(webView)
        if (savedInstanceState == null) {
            webView.loadUrl(startUrl)
        } else {
            webView.restoreState(savedInstanceState)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        webView.destroy()
        super.onDestroy()
    }
}
