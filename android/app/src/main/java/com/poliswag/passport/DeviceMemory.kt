package com.poliswag.passport

import android.app.ActivityManager
import android.content.Context

object DeviceMemory {
    /**
     * Memory the phone can still hand out, in MB: what Android reports as available,
     * less the level at which it starts killing background apps.
     */
    fun freeMb(context: Context): Long {
        val info = ActivityManager.MemoryInfo()
        (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
        return ((info.availMem - info.threshold) / (1024L * 1024L)).coerceAtLeast(0)
    }
}
