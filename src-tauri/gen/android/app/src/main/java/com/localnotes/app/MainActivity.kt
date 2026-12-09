package com.localnotes.app

import android.content.Context
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var multicastLock: WifiManager.MulticastLock? = null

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
