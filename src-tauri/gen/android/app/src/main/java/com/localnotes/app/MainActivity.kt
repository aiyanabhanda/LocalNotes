package com.localnotes.app

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : TauriActivity() {
  private var multicastLock: WifiManager.MulticastLock? = null
  private var pendingAudioPermissionRequest: PermissionRequest? = null
  private var appWebView: WebView? = null
  private var lastImeVisible: Boolean = false
  private var pendingUpdateApkFile: File? = null
  private val isDownloadingApk = AtomicBoolean(false)
  private var pendingFolderCallbackId: String? = null
  private var pendingPermissionOnlyCallbackId: String? = null

  private val installPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) {
    val pending = pendingUpdateApkFile
    if (pending != null && canInstallPackagesCompat()) {
      pendingUpdateApkFile = null
      launchApkInstallerIntent(pending)
    }
  }

  private val allFilesAccessLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) {
    val permOnlyId = pendingPermissionOnlyCallbackId
    if (permOnlyId != null) {
      pendingPermissionOnlyCallbackId = null
      if (hasAllFilesPermission()) {
        dispatchFolderPickerResult(permOnlyId, "ok", null, null)
      } else {
        dispatchFolderPickerResult(
          permOnlyId,
          "permission_denied",
          null,
          "Разрешите LocalNotes доступ ко всем файлам в настройках устройства."
        )
      }
      return@registerForActivityResult
    }

    val cbId = pendingFolderCallbackId ?: return@registerForActivityResult
    if (hasAllFilesPermission()) {
      launchDocumentTreeIntent(cbId)
    } else {
      pendingFolderCallbackId = null
      dispatchFolderPickerResult(
        cbId,
        "permission_denied",
        null,
        "Разрешите LocalNotes доступ ко всем файлам в настройках устройства, чтобы выбрать папку Vault."
      )
    }
  }

  private val legacyStoragePermLauncher = registerForActivityResult(
    ActivityResultContracts.RequestMultiplePermissions()
  ) { results ->
    val granted = results.values.all { it } || hasAllFilesPermission()
    val permOnlyId = pendingPermissionOnlyCallbackId
    if (permOnlyId != null) {
      pendingPermissionOnlyCallbackId = null
      if (granted) {
        dispatchFolderPickerResult(permOnlyId, "ok", null, null)
      } else {
        dispatchFolderPickerResult(
          permOnlyId,
          "permission_denied",
          null,
          "Не выдано разрешение на доступ к памяти устройства."
        )
      }
      return@registerForActivityResult
    }

    val cbId = pendingFolderCallbackId ?: return@registerForActivityResult
    if (granted) {
      launchDocumentTreeIntent(cbId)
    } else {
      pendingFolderCallbackId = null
      dispatchFolderPickerResult(
        cbId,
        "permission_denied",
        null,
        "Не выдано разрешение на доступ к памяти устройства."
      )
    }
  }

  private val documentTreeLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    val cbId = pendingFolderCallbackId ?: return@registerForActivityResult
    pendingFolderCallbackId = null
    if (result.resultCode != Activity.RESULT_OK) {
      dispatchFolderPickerResult(cbId, "cancelled", null, null)
      return@registerForActivityResult
    }
    val uri = result.data?.data
    if (uri == null) {
      dispatchFolderPickerResult(cbId, "cancelled", null, null)
      return@registerForActivityResult
    }
    try {
      val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
      contentResolver.takePersistableUriPermission(uri, flags)
    } catch (_: Throwable) {
      // Optional when MANAGE_EXTERNAL_STORAGE is active
    }

    val resolved = resolveTreeUriToPath(uri)
    if (resolved != null) {
      dispatchFolderPickerResult(cbId, "ok", resolved, null)
    } else {
      dispatchFolderPickerResult(
        cbId,
        "error",
        null,
        "Не удалось преобразовать выбранный путь ($uri). Выберите папку во внутренней памяти устройства."
      )
    }
  }

  companion object {
    private const val REQ_RECORD_AUDIO = 4091
    private const val GITHUB_LATEST_URL =
      "https://api.github.com/repos/aiyanabhanda/LocalNotes/releases/latest"
  }

  private fun canInstallPackagesCompat(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      packageManager.canRequestPackageInstalls()
    } else {
      true
    }
  }

  private fun isAllowedGithubUrl(rawUrl: String): Boolean {
    return try {
      val parsed = URL(rawUrl.trim())
      if (!parsed.protocol.equals("https", ignoreCase = true)) return false
      val host = parsed.host.lowercase()
      val path = parsed.path ?: ""
      when (host) {
        "api.github.com" -> path.startsWith("/repos/aiyanabhanda/LocalNotes/")
        "github.com" -> path.startsWith("/aiyanabhanda/LocalNotes/")
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "github-releases.githubusercontent.com" -> path.length > 1
        else -> false
      }
    } catch (_: Throwable) {
      false
    }
  }

  private fun sanitizeFileToken(raw: String, fallback: String): String {
    val clean = raw.trim().map { ch ->
      if (ch.isLetterOrDigit() || ch == '.' || ch == '-' || ch == '_') ch else '_'
    }.joinToString("").trimStart('.')
    return clean.ifEmpty { fallback }
  }

  private fun verifyApkMagic(file: File): Boolean {
    if (!file.isFile || file.length() < 100_000L) return false
    val magic = ByteArray(4)
    return try {
      FileInputStream(file).use { input ->
        if (input.read(magic) < 4) return false
      }
      magic[0] == 0x50.toByte() &&
        magic[1] == 0x4B.toByte() &&
        magic[2] == 0x03.toByte() &&
        magic[3] == 0x04.toByte()
    } catch (_: Throwable) {
      false
    }
  }

  private fun openHttpsFollowingRedirects(
    startUrl: String,
    headers: Map<String, String>
  ): HttpURLConnection {
    var currentUrl = startUrl
    for (hop in 0 until 8) {
      if (!isAllowedGithubUrl(currentUrl)) {
        throw SecurityException("Отклонён недоверенный URL: $currentUrl")
      }
      val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = 15_000
        readTimeout = 30_000
        requestMethod = "GET"
        setRequestProperty("User-Agent", "LocalNotes-Android")
        headers.forEach { (k, v) -> setRequestProperty(k, v) }
      }
      val code = conn.responseCode
      if (code == HttpURLConnection.HTTP_MOVED_TEMP ||
        code == HttpURLConnection.HTTP_MOVED_PERM ||
        code == HttpURLConnection.HTTP_SEE_OTHER ||
        code == 307 ||
        code == 308
      ) {
        val location = conn.getHeaderField("Location")
        conn.disconnect()
        if (location.isNullOrBlank()) {
          throw IllegalStateException("Пустой redirect Location при загрузке")
        }
        currentUrl = URL(URL(currentUrl), location).toString()
        continue
      }
      return conn
    }
    throw IllegalStateException("Слишком много перенаправлений при загрузке")
  }

  private fun dispatchJsEvent(eventName: String, payload: JSONObject) {
    val serialized = payload.toString()
    val wv = appWebView ?: return
    wv.post {
      try {
        wv.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent(${JSONObject.quote(eventName)},{detail:$serialized}));",
          null
        )
      } catch (_: Throwable) {
        // Ignore if WebView is torn down
      }
    }
  }

  private fun emitUpdateProgress(
    downloaded: Long,
    total: Long,
    percent: Int,
    stage: String,
    filePath: String? = null,
    error: String? = null
  ) {
    val obj = JSONObject().apply {
      put("downloaded", downloaded)
      put("total", total)
      put("percent", percent)
      put("stage", stage)
      if (filePath != null) put("file_path", filePath)
      if (error != null) put("error", error)
    }
    dispatchJsEvent("localnotes:android-update-progress", obj)
  }

  private fun launchApkInstallerIntent(file: File) {
    runOnUiThread {
      try {
        val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
        emitUpdateProgress(file.length(), file.length(), 100, "installing", file.absolutePath)
      } catch (t: Throwable) {
        emitUpdateProgress(
          file.length(),
          file.length(),
          100,
          "error",
          file.absolutePath,
          t.message ?: "Не удалось открыть установщик APK"
        )
      }
    }
  }

  private fun triggerApkInstall(file: File) {
    if (!canInstallPackagesCompat()) {
      pendingUpdateApkFile = file
      emitUpdateProgress(file.length(), file.length(), 100, "needs_permission", file.absolutePath)
      runOnUiThread {
        try {
          val settingsIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(
              Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
              Uri.parse("package:$packageName")
            )
          } else {
            Intent(Settings.ACTION_SECURITY_SETTINGS)
          }
          installPermissionLauncher.launch(settingsIntent)
        } catch (t: Throwable) {
          emitUpdateProgress(
            file.length(),
            file.length(),
            100,
            "error",
            file.absolutePath,
            t.message ?: "Откройте настройки и разрешите установку для LocalNotes"
          )
        }
      }
      return
    }
    pendingUpdateApkFile = null
    launchApkInstallerIntent(file)
  }

  private fun acquireMulticastLock() {
    try {
      if (multicastLock == null) {
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        multicastLock = wifi?.createMulticastLock("localnotes-mdns")?.apply {
          setReferenceCounted(false)
        }
      }
      multicastLock?.let { lock ->
        if (!lock.isHeld) {
          lock.acquire()
        }
      }
    } catch (_: Throwable) {
      // Ignore if device restricts multicast lock
    }
  }

  private fun releaseMulticastLock() {
    try {
      multicastLock?.let { lock ->
        if (lock.isHeld) {
          lock.release()
        }
      }
    } catch (_: Throwable) {
      // Ignore release errors
    } finally {
      multicastLock = null
    }
  }

  private fun applySystemBarTheme(isDark: Boolean) {
    try {
      val bg = if (isDark) Color.parseColor("#181A1F") else Color.parseColor("#EEF1F6")
      window.decorView.setBackgroundColor(bg)
      @Suppress("DEPRECATION")
      window.statusBarColor = bg
      @Suppress("DEPRECATION")
      window.navigationBarColor = bg
      val insetsController = WindowCompat.getInsetsController(window, window.decorView)
      insetsController.isAppearanceLightStatusBars = !isDark
      insetsController.isAppearanceLightNavigationBars = !isDark
    } catch (_: Throwable) {
      // Ignore on unsupported devices
    }
  }

  private fun hasAllFilesPermission(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      val readOk = ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.READ_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED
      val writeOk = ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.WRITE_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED
      readOk && writeOk
    }
  }

  private fun requestAllFilesAccessFlow(callbackId: String, openPickerAfter: Boolean) {
    if (hasAllFilesPermission()) {
      if (openPickerAfter) {
        launchDocumentTreeIntent(callbackId)
      } else {
        dispatchFolderPickerResult(callbackId, "ok", null, null)
      }
      return
    }

    if (openPickerAfter) {
      pendingFolderCallbackId = callbackId
    } else {
      pendingPermissionOnlyCallbackId = callbackId
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val appIntent = Intent(
        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
        Uri.parse("package:$packageName")
      )
      val fallbackIntent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
      try {
        allFilesAccessLauncher.launch(appIntent)
      } catch (_: ActivityNotFoundException) {
        try {
          allFilesAccessLauncher.launch(fallbackIntent)
        } catch (t: Throwable) {
          pendingFolderCallbackId = null
          pendingPermissionOnlyCallbackId = null
          dispatchFolderPickerResult(
            callbackId,
            "error",
            null,
            "Не удалось открыть настройки доступа к файлам: ${t.message ?: "ошибка"}"
          )
        }
      } catch (t: Throwable) {
        pendingFolderCallbackId = null
        pendingPermissionOnlyCallbackId = null
        dispatchFolderPickerResult(
          callbackId,
          "error",
          null,
          "Не удалось открыть настройки доступа к файлам: ${t.message ?: "ошибка"}"
        )
      }
    } else {
      try {
        legacyStoragePermLauncher.launch(
          arrayOf(
            Manifest.permission.READ_EXTERNAL_STORAGE,
            Manifest.permission.WRITE_EXTERNAL_STORAGE
          )
        )
      } catch (t: Throwable) {
        pendingFolderCallbackId = null
        pendingPermissionOnlyCallbackId = null
        dispatchFolderPickerResult(
          callbackId,
          "error",
          null,
          "Не удалось запросить разрешение к памяти: ${t.message ?: "ошибка"}"
        )
      }
    }
  }

  private fun launchDocumentTreeIntent(callbackId: String) {
    pendingFolderCallbackId = callbackId
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(
        Intent.FLAG_GRANT_READ_URI_PERMISSION or
          Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
          Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
      )
    }
    try {
      documentTreeLauncher.launch(intent)
    } catch (t: Throwable) {
      pendingFolderCallbackId = null
      dispatchFolderPickerResult(
        callbackId,
        "error",
        null,
        "Не удалось открыть выбор папки: ${t.message ?: "ошибка"}"
      )
    }
  }

  private fun resolveTreeUriToPath(uri: Uri): String? {
    val authority = uri.authority ?: return null
    val docId = try {
      DocumentsContract.getTreeDocumentId(uri)
    } catch (_: Throwable) {
      null
    } ?: return null

    if (authority == "com.android.externalstorage.documents") {
      val colonIdx = docId.indexOf(':')
      val volumeId = if (colonIdx >= 0) docId.substring(0, colonIdx) else docId
      val relPath = if (colonIdx >= 0) docId.substring(colonIdx + 1).trim('/') else ""

      if (volumeId.equals("primary", ignoreCase = true)) {
        val primaryBase = Environment.getExternalStorageDirectory()?.absolutePath
          ?.takeIf { it.isNotBlank() }
          ?: "/storage/emulated/0"
        val candidate = if (relPath.isEmpty()) primaryBase else "$primaryBase/$relPath"
        if (File(candidate).isDirectory) {
          return candidate
        }
        val fallback = if (relPath.isEmpty()) "/storage/emulated/0" else "/storage/emulated/0/$relPath"
        return if (File(fallback).isDirectory) fallback else candidate
      }

      if (volumeId.equals("home", ignoreCase = true)) {
        val docsBase = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
          ?.absolutePath
          ?: "/storage/emulated/0/Documents"
        val candidate = if (relPath.isEmpty()) docsBase else "$docsBase/$relPath"
        return if (File(candidate).isDirectory) candidate else null
      }

      val storageCandidate = if (relPath.isEmpty()) "/storage/$volumeId" else "/storage/$volumeId/$relPath"
      if (File(storageCandidate).isDirectory) {
        return storageCandidate
      }
      for (extDir in getExternalFilesDirs(null)) {
        val abs = extDir?.absolutePath ?: continue
        val idx = abs.indexOf("/$volumeId/")
        if (idx >= 0) {
          val root = abs.substring(0, idx + volumeId.length + 1)
          val candidate = if (relPath.isEmpty()) root else "$root/$relPath"
          if (File(candidate).isDirectory) {
            return candidate
          }
        }
      }
      return null
    }

    if (authority == "com.android.providers.downloads.documents") {
      if (docId.startsWith("raw:")) {
        val rawPath = docId.removePrefix("raw:")
        if (File(rawPath).isDirectory) {
          return rawPath
        }
      }
      if (docId == "downloads") {
        val dl = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)?.absolutePath
          ?: "/storage/emulated/0/Download"
        if (File(dl).isDirectory) {
          return dl
        }
      }
    }

    return null
  }

  private fun dispatchFolderPickerResult(
    callbackId: String,
    status: String,
    path: String?,
    error: String?
  ) {
    val obj = JSONObject().apply {
      put("callbackId", callbackId)
      put("status", status)
      if (path != null) put("path", path)
      if (error != null) put("error", error)
    }
    dispatchJsEvent("localnotes:android-folder-result", obj)
  }

  private inner class LocalNotesJsBridge {
    @JavascriptInterface
    fun setSystemTheme(isDark: Boolean) {
      runOnUiThread { applySystemBarTheme(isDark) }
    }

    @JavascriptInterface
    fun hasAllFilesAccess(): Boolean {
      return hasAllFilesPermission()
    }

    @JavascriptInterface
    fun requestAllFilesAccess(callbackId: String) {
      runOnUiThread {
        if (pendingFolderCallbackId != null || pendingPermissionOnlyCallbackId != null) {
          dispatchFolderPickerResult(callbackId, "error", null, "Запрос уже выполняется")
          return@runOnUiThread
        }
        requestAllFilesAccessFlow(callbackId, openPickerAfter = false)
      }
    }

    @JavascriptInterface
    fun pickVaultFolder(callbackId: String) {
      runOnUiThread {
        if (pendingFolderCallbackId != null || pendingPermissionOnlyCallbackId != null) {
          dispatchFolderPickerResult(callbackId, "error", null, "Выбор папки уже открыт")
          return@runOnUiThread
        }
        requestAllFilesAccessFlow(callbackId, openPickerAfter = true)
      }
    }

    @JavascriptInterface
    fun fetchLatestReleaseJson(requestId: String) {
      Thread {
        val resultObj = JSONObject().apply { put("requestId", requestId) }
        var conn: HttpURLConnection? = null
        try {
          conn = openHttpsFollowingRedirects(
            GITHUB_LATEST_URL,
            mapOf(
              "Accept" to "application/vnd.github+json",
              "X-GitHub-Api-Version" to "2022-11-28"
            )
          )
          val status = conn.responseCode
          if (status in 200..299) {
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            resultObj.put("ok", true)
            resultObj.put("json", body)
          } else {
            val msg = when (status) {
              404 -> "Релизы в репозитории пока не опубликованы"
              403, 429 -> "Превышен лимит запросов к GitHub API, попробуйте позже"
              else -> "GitHub API вернул статус $status"
            }
            resultObj.put("ok", false)
            resultObj.put("error", msg)
          }
        } catch (t: Throwable) {
          resultObj.put("ok", false)
          resultObj.put("error", t.message ?: "Не удалось связаться с GitHub")
        } finally {
          try {
            conn?.disconnect()
          } catch (_: Throwable) {}
        }
        dispatchJsEvent("localnotes:android-release-json", resultObj)
      }.start()
    }

    @JavascriptInterface
    fun downloadAndInstallApk(
      downloadUrl: String,
      version: String,
      assetName: String,
      expectedSizeStr: String
    ) {
      val expectedSize = expectedSizeStr.toLongOrNull() ?: 0L
      if (!isAllowedGithubUrl(downloadUrl)) {
        emitUpdateProgress(0L, expectedSize, 0, "error", null, "Неразрешённый URL для загрузки APK")
        return
      }
      if (!isDownloadingApk.compareAndSet(false, true)) {
        return
      }
      Thread {
        var conn: HttpURLConnection? = null
        var partFile: File? = null
        try {
          val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
          val safeVer = sanitizeFileToken(version.trimStart('v', 'V'), "update")
          val safeAsset = sanitizeFileToken(assetName, "LocalNotes-Android-arm64.apk")
          val finalName = "v$safeVer-$safeAsset"
          val finalFile = File(updatesDir, finalName)

          if (finalFile.isFile &&
            (expectedSize <= 0L || finalFile.length() == expectedSize) &&
            verifyApkMagic(finalFile)
          ) {
            emitUpdateProgress(finalFile.length(), finalFile.length(), 100, "ready", finalFile.absolutePath)
            triggerApkInstall(finalFile)
            return@Thread
          }

          updatesDir.listFiles()?.forEach { f ->
            if (f != finalFile) {
              f.delete()
            }
          }

          partFile = File(updatesDir, "$finalName.part")
          emitUpdateProgress(0L, expectedSize, 0, "downloading")

          conn = openHttpsFollowingRedirects(downloadUrl, emptyMap())
          val status = conn.responseCode
          if (status !in 200..299) {
            emitUpdateProgress(
              0L,
              expectedSize,
              0,
              "error",
              null,
              "Сервер загрузки вернул статус $status"
            )
            return@Thread
          }

          val contentLen = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            conn.contentLengthLong
          } else {
            conn.contentLength.toLong()
          }
          val total = if (contentLen > 0L) contentLen else expectedSize
          var downloaded = 0L
          var lastEmitAt = System.currentTimeMillis()
          var lastPercent = 0

          conn.inputStream.use { input ->
            FileOutputStream(partFile).use { output ->
              val buffer = ByteArray(32 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                output.write(buffer, 0, read)
                downloaded += read.toLong()
                val percent = if (total > 0L) {
                  ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                } else {
                  0
                }
                val now = System.currentTimeMillis()
                if (percent != lastPercent && (now - lastEmitAt >= 120L || percent == 100)) {
                  lastEmitAt = now
                  lastPercent = percent
                  emitUpdateProgress(downloaded, total, percent, "downloading")
                }
              }
              output.flush()
            }
          }

          if (expectedSize > 0L && downloaded != expectedSize) {
            partFile.delete()
            emitUpdateProgress(
              downloaded,
              expectedSize,
              0,
              "error",
              null,
              "Размер APK не совпадает ($downloaded != $expectedSize)"
            )
            return@Thread
          }

          if (!verifyApkMagic(partFile)) {
            partFile.delete()
            emitUpdateProgress(
              downloaded,
              total,
              0,
              "error",
              null,
              "Скачанный файл не является корректным APK"
            )
            return@Thread
          }

          if (finalFile.exists()) {
            finalFile.delete()
          }
          if (!partFile.renameTo(finalFile)) {
            partFile.copyTo(finalFile, overwrite = true)
            partFile.delete()
          }

          val totalDone = if (total > 0L) total else finalFile.length()
          emitUpdateProgress(finalFile.length(), totalDone, 100, "ready", finalFile.absolutePath)
          triggerApkInstall(finalFile)
        } catch (t: Throwable) {
          partFile?.delete()
          emitUpdateProgress(
            0L,
            expectedSize,
            0,
            "error",
            null,
            t.message ?: "Ошибка загрузки обновления"
          )
        } finally {
          try {
            conn?.disconnect()
          } catch (_: Throwable) {}
          isDownloadingApk.set(false)
        }
      }.start()
    }

    @JavascriptInterface
    fun installApk(apkPath: String) {
      try {
        val updatesDir = File(cacheDir, "updates").canonicalFile
        val targetFile = File(apkPath).canonicalFile
        if (!targetFile.path.startsWith(updatesDir.path + File.separator) || !verifyApkMagic(targetFile)) {
          emitUpdateProgress(0L, 0L, 0, "error", null, "Некорректный или удалённый APK-файл")
          return
        }
        triggerApkInstall(targetFile)
      } catch (t: Throwable) {
        emitUpdateProgress(0L, 0L, 0, "error", null, t.message ?: "Не удалось установить APK")
      }
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    try {
      webView.addJavascriptInterface(LocalNotesJsBridge(), "LocalNotesNative")
      val prevClient = webView.webChromeClient
      webView.webChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest?) {
          if (request == null) return
          val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
          if (wantsAudio) {
            val granted = ContextCompat.checkSelfPermission(
              this@MainActivity,
              Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) {
              runOnUiThread {
                try {
                  request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } catch (_: Throwable) {}
              }
            } else {
              try {
                pendingAudioPermissionRequest?.deny()
              } catch (_: Throwable) {}
              pendingAudioPermissionRequest = request
              ActivityCompat.requestPermissions(
                this@MainActivity,
                arrayOf(Manifest.permission.RECORD_AUDIO),
                REQ_RECORD_AUDIO
              )
            }
          } else {
            prevClient?.onPermissionRequest(request) ?: request.deny()
          }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest?) {
          if (pendingAudioPermissionRequest === request) {
            pendingAudioPermissionRequest = null
          }
          prevClient?.onPermissionRequestCanceled(request)
        }

        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: android.webkit.ValueCallback<Array<android.net.Uri>>?,
          fileChooserParams: FileChooserParams?
        ): Boolean {
          return try {
            prevClient?.onShowFileChooser(webView, filePathCallback, fileChooserParams)
              ?: super.onShowFileChooser(webView, filePathCallback, fileChooserParams)
          } catch (_: Throwable) {
            filePathCallback?.onReceiveValue(null)
            true
          }
        }

        override fun onShowCustomView(view: android.view.View?, callback: CustomViewCallback?) {
          if (prevClient != null) prevClient.onShowCustomView(view, callback)
          else super.onShowCustomView(view, callback)
        }

        override fun onHideCustomView() {
          if (prevClient != null) prevClient.onHideCustomView()
          else super.onHideCustomView()
        }

        override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage?): Boolean {
          return prevClient?.onConsoleMessage(consoleMessage) ?: super.onConsoleMessage(consoleMessage)
        }

        override fun onProgressChanged(view: WebView?, newProgress: Int) {
          if (prevClient != null) prevClient.onProgressChanged(view, newProgress)
          else super.onProgressChanged(view, newProgress)
        }

        override fun onReceivedTitle(view: WebView?, title: String?) {
          if (prevClient != null) prevClient.onReceivedTitle(view, title)
          else super.onReceivedTitle(view, title)
        }

        override fun onJsAlert(
          view: WebView?,
          url: String?,
          message: String?,
          result: JsResult?
        ): Boolean {
          return prevClient?.onJsAlert(view, url, message, result)
            ?: super.onJsAlert(view, url, message, result)
        }

        override fun onJsConfirm(
          view: WebView?,
          url: String?,
          message: String?,
          result: JsResult?
        ): Boolean {
          return prevClient?.onJsConfirm(view, url, message, result)
            ?: super.onJsConfirm(view, url, message, result)
        }

        override fun onJsPrompt(
          view: WebView?,
          url: String?,
          message: String?,
          defaultValue: String?,
          result: JsPromptResult?
        ): Boolean {
          return prevClient?.onJsPrompt(view, url, message, defaultValue, result)
            ?: super.onJsPrompt(view, url, message, defaultValue, result)
        }

        override fun onGeolocationPermissionsShowPrompt(
          origin: String?,
          callback: GeolocationPermissions.Callback?
        ) {
          if (prevClient != null) prevClient.onGeolocationPermissionsShowPrompt(origin, callback)
          else super.onGeolocationPermissionsShowPrompt(origin, callback)
        }

        override fun getDefaultVideoPoster(): Bitmap? {
          return prevClient?.defaultVideoPoster ?: super.getDefaultVideoPoster()
        }
      }
    } catch (_: Throwable) {
      // Fallback to default Tauri WebChromeClient if wrapping is restricted
    }
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == REQ_RECORD_AUDIO) {
      val req = pendingAudioPermissionRequest
      pendingAudioPermissionRequest = null
      if (req != null) {
        val allowed = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        runOnUiThread {
          try {
            if (allowed) {
              req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
              req.deny()
            }
          } catch (_: Throwable) {
            // WebView frame might have navigated away
          }
        }
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    val frostedDarkBg = Color.parseColor("#181A1F")
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(frostedDarkBg),
      navigationBarStyle = SystemBarStyle.dark(frostedDarkBg),
    )
    super.onCreate(savedInstanceState)

    try {
      WindowCompat.setDecorFitsSystemWindows(window, false)
      applySystemBarTheme(true)

      val contentView = findViewById<android.view.View>(android.R.id.content)
      contentView?.let { view ->
        ViewCompat.setOnApplyWindowInsetsListener(view) { v, windowInsets ->
          val bars = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
          )
          val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
          v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))

          val imeVisible = ime.bottom > 80
          if (imeVisible != lastImeVisible) {
            lastImeVisible = imeVisible
            appWebView?.post {
              appWebView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('localnotes:android-ime',{detail:{visible:${if (imeVisible) "true" else "false"}}}));",
                null
              )
            }
          }
          WindowInsetsCompat.CONSUMED
        }
      }

      onBackPressedDispatcher.addCallback(
        this,
        object : OnBackPressedCallback(true) {
          override fun handleOnBackPressed() {
            val wv = appWebView
            if (wv == null) {
              moveTaskToBack(true)
              return
            }
            wv.evaluateJavascript(
              "(window.__localnotesHandleBack && window.__localnotesHandleBack()) ? '1' : '0'"
            ) { result ->
              if (result?.trim('"') != "1") {
                runOnUiThread { moveTaskToBack(true) }
              }
            }
          }
        }
      )
    } catch (_: Throwable) {
      // Fallback safely if window inset configuration is unavailable
    }
  }

  override fun onResume() {
    super.onResume()
    acquireMulticastLock()
    val pending = pendingUpdateApkFile
    if (pending != null && canInstallPackagesCompat() && pending.isFile) {
      pendingUpdateApkFile = null
      launchApkInstallerIntent(pending)
    }
  }

  override fun onPause() {
    releaseMulticastLock()
    super.onPause()
  }

  override fun onDestroy() {
    releaseMulticastLock()
    appWebView = null
    super.onDestroy()
  }
}
