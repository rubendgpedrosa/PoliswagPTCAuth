package com.poliswag.passport

import android.app.Application
import android.os.Build
import android.webkit.WebView

class PassportApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Each slot process keeps its WebView data (cookies, cache) in a folder of its
        // own; Android refuses to share one folder between processes. This must run
        // before the process touches a WebView. The main process keeps the default.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val process = getProcessName()
            val slot = process.substringAfter(':', "")
            if (slot.isNotEmpty()) WebView.setDataDirectorySuffix(slot)
        }
    }
}
