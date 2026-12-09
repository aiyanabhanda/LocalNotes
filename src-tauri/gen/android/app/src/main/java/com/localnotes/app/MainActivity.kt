package com.localnotes.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Bundle
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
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

  companion object {
    private const val REQ_RECORD_AUDIO = 4091
  }

  private fun acquireMulticastLock() {
    try {
      if (multicastLock == null) {
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        multicastLock = wifi?.createMulticastLock("localnotes-mdns")?.apply {
          setReferenceCounted(true)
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

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    try {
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
              request.grant(request.resources)
            } else {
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

        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: android.webkit.ValueCallback<Array<android.net.Uri>>?,
          fileChooserParams: FileChooserParams?
        ): Boolean {
          return prevClient?.onShowFileChooser(webView, filePathCallback, fileChooserParams)
            ?: super.onShowFileChooser(webView, filePathCallback, fileChooserParams)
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
        if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
          req.grant(req.resources)
        } else {
          req.deny()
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
      @Suppress("DEPRECATION")
      window.statusBarColor = geminiDarkBg
      @Suppress("DEPRECATION")
      window.navigationBarColor = geminiDarkBg
      val insetsController = WindowCompat.getInsetsController(window, window.decorView)
      insetsController.isAppearanceLightStatusBars = false
      insetsController.isAppearanceLightNavigationBars = false

      val contentView = findViewById<android.view.View>(android.R.id.content)
      contentView?.let { view ->
        ViewCompat.setOnApplyWindowInsetsListener(view) { v, windowInsets ->
          val bars = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
          )
          val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
          v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
          WindowInsetsCompat.CONSUMED
        }
      }
    } catch (_: Throwable) {
      // Fallback safely if window inset configuration is unavailable
    }

    acquireMulticastLock()
  }

  override fun onResume() {
    super.onResume()
    acquireMulticastLock()
  }

  override fun onDestroy() {
    releaseMulticastLock()
    super.onDestroy()
  }
}
