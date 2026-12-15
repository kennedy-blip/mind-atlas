package com.mindatlas.app

import android.os.Build
import android.webkit.WebView
import com.getcapacitor.BridgeActivity

/**
 * MIND-ATLAS native host activity.
 *
 * - Registers the GraphSharePlugin native share bridge.
 * - Disables WebView debugging in release builds (debuggable=false).
 * - Keeps all app assets bundled in assets/public for offline startup —
 *   no network is required to launch.
 * - Never acquires a permanent wake lock.
 */
class MainActivity : BridgeActivity() {

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        registerPlugin(GraphSharePlugin::class.java)

        // WebView remote debugging only in debuggable builds.
        val debuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        super.onCreate(savedInstanceState)
    }
}
