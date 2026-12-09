package com.localnotes.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Bundle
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
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var multicastLock: WifiManager.MulticastLock? = null
  private var pendingAudioPermissionRequest: PermissionRequest? = null
  private var appWebView: WebView? = null
  private var lastImeVisible: Boolean = false

  companion object {
    private const val REQ_RECORD_AUDIO = 4091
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
      val bg = if (isDark) Color.parseColor("#131314") else Color.parseColor("#FFFFFF")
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

  private inner class LocalNotesJsBridge {
    @JavascriptInterface
    fun setSystemTheme(isDark: Boolean) {
      runOnUiThread { applySystemBarTheme(isDark) }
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
    val geminiDarkBg = Color.parseColor("#131314")
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(geminiDarkBg),
      navigationBarStyle = SystemBarStyle.dark(geminiDarkBg),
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
