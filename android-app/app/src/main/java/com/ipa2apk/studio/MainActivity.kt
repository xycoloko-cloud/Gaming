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
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val localDomain = "appassets.androidplatform.net"
    private val startUrl = "https://$localDomain/index.html"

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback ?: return@registerForActivityResult
        filePathCallback = null
        val uris = if (result.resultCode == RESULT_OK) {
            val data = result.data
            when {
                data?.clipData != null -> Array(data.clipData!!.itemCount) { i ->
                    data.clipData!!.getItemAt(i).uri
                }
                data?.data != null -> arrayOf(data.data!!)
                else -> null
            }
        } else {
            null
        }
        callback.onReceiveValue(uris)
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
        stream: java.io.InputStream,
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
        // Do not register a service worker inside the offline bundled APK.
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
            // SPA fallback only for extension-less routes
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

            addJavascriptInterface(AndroidDownloadsBridge(), "AndroidDownloads")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val url = request?.url ?: return null
                    if (url.host == localDomain) {
                        return assetLoader.shouldInterceptRequest(url)
                    }
                    // Block external network requests so the APK operates strictly offline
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
                    val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (params?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        }
                    }
                    return try {
                        fileChooserLauncher.launch(Intent.createChooser(intent, "Select IPA or Resource"))
                        true
                    } catch (_: Exception) {
                        filePathCallback = null
                        Toast.makeText(this@MainActivity, "File picker unavailable.", Toast.LENGTH_SHORT).show()
                        false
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
