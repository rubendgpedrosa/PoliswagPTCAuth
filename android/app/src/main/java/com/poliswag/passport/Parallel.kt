package com.poliswag.passport

/**
 * Rules for running several logins at once.
 *
 * Android applies a WebView proxy to a whole app process, and keeps one cookie store
 * per process. So each extra login at the same time runs in its own process (a
 * "slot"), and two logins never share a proxy while both are running.
 */
object Parallel {
    /** Slot 0 is the app's own process; slots 1..MAX-1 are the extra processes in the manifest. */
    const val MAX = 4

    /** Separate WebView data per process needs Android 9. */
    private const val MIN_SDK = 28

    /**
     * How many logins may run at once: never more than there are proxies (each needs
     * its own), and one on a direct connection or an old Android.
     */
    fun slots(requested: Int, proxyCount: Int, sdkInt: Int): Int {
        if (sdkInt < MIN_SDK) return 1
        return minOf(requested, proxyCount, MAX).coerceAtLeast(1)
    }

    /**
     * The next proxy in turn, starting at [startIndex], whose route no running login
     * uses. Returns its position in [proxies], or -1 when every one is in use.
     */
    fun pickProxy(proxies: List<ProxyEntry>, startIndex: Int, busyRoutes: Set<String>): Int {
        if (proxies.isEmpty()) return -1
        val start = ((startIndex % proxies.size) + proxies.size) % proxies.size
        for (step in proxies.indices) {
            val index = (start + step) % proxies.size
            if (BotCheckCookies.routeOf(proxies[index]) !in busyRoutes) return index
        }
        return -1
    }
}
