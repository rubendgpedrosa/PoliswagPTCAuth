package com.poliswag.passport

/**
 * Rules for running several logins at once.
 *
 * Android applies a WebView proxy to a whole app process, and keeps one cookie store
 * per process. So each extra login at the same time runs in its own process (a
 * "slot"). How many may share one proxy (or the device's own IP), and how long to
 * wait between two logins through it, is the user's choice.
 */
object Parallel {
    /**
     * The app sets no limit of its own on logins at once: each is a whole browser, so
     * the phone's memory decides. But Android only starts a process that is named in
     * the manifest ahead of time, so there has to be a list, and this is its length.
     * Slot 0 is the app's own process; slots 1..MAX-1 are the extra ones. To change
     * it, edit the number and run android/tools/gen_slots.py.
     */
    const val MAX = 100

    /** The wait between two logins on one route, unless set: a little pause per proxy. */
    const val DEFAULT_WAIT_SECONDS = 20

    /** The longest wait between two logins on one route that can be set: a day. */
    const val MAX_WAIT_SECONDS = 86_400

    /** How long a proxy (or the phone's own IP) rests after it failed, unless set. */
    const val DEFAULT_COOLDOWN_MINUTES = 10

    /** The longest rest that can be set: a day. */
    const val MAX_COOLDOWN_MINUTES = 1_440

    /** Separate WebView data per process needs Android 9. */
    private const val MIN_SDK = 28

    /**
     * How many logins may run at once: the user's total, but never more than the
     * routes can take ([perRoute] on each), and one on an old Android. A direct
     * connection counts as one route.
     */
    fun slots(requested: Int, perRoute: Int, routeCount: Int, sdkInt: Int): Int {
        if (sdkInt < MIN_SDK) return 1
        val capacity = routeCount.coerceAtLeast(1).toLong() * perRoute.coerceAtLeast(1)
        return minOf(requested.toLong(), capacity, MAX.toLong()).toInt().coerceAtLeast(1)
    }

    /**
     * What one login takes while it runs, until the phone has measured its own.
     * From Android's own statistics for one login on a Redmi Note 4 (Android 11,
     * WebView 98): 64 MB for the app's process and 63 MB for the page's, rounded up.
     */
    const val DEFAULT_MB_PER_LOGIN = 150

    /**
     * Added to what a login's process measures of itself. The page runs in a second,
     * sandboxed process that belongs to the browser, and Android does not let an app
     * read another process's memory. 63 MB on the same Redmi; newer browsers may
     * take more.
     */
    const val PAGE_PROCESS_MB = 70

    /**
     * Memory for one login at once: the largest of the phone's own recent
     * measurements plus the page's process, or the default before any login ran.
     */
    fun mbPerLogin(measuredProcessMb: List<Int>): Int =
        measuredProcessMb.maxOrNull()?.plus(PAGE_PROCESS_MB) ?: DEFAULT_MB_PER_LOGIN

    /** What [slots] logins at once would take, against what the phone has free now. */
    data class Memory(val slots: Int, val mbPerLogin: Int, val measured: Boolean, val freeMb: Long) {
        val neededMb: Long get() = slots.toLong() * mbPerLogin

        /** One login at a time is how the app always ran: nothing to warn about. */
        val tooMuch: Boolean get() = slots > 1 && neededMb > freeMb

        /** How many logins at once the free memory would hold, at least one. */
        val fits: Int get() = (freeMb / mbPerLogin).coerceAtLeast(1L).coerceAtMost(MAX.toLong()).toInt()

        /** One line for the screen and the event log. */
        fun describe(): String {
            val each = if (measured) "$mbPerLogin MB each, measured on this phone" else "$mbPerLogin MB each, a guess until a login has run"
            val room = "${gb(freeMb)} free now, room for about $fits at once"
            if (slots <= 1) return "One login takes about $mbPerLogin MB (${if (measured) "measured on this phone" else "a guess until a login has run"}); $room."
            val base = "About ${gb(neededMb)} of memory for $slots logins at once ($each); $room."
            if (!tooMuch) return base
            return "$base That is more than the phone has: Android may stop some logins, or other apps."
        }

        private fun gb(mb: Long): String =
            if (mb < 1024) "$mb MB" else "${mb / 1024}.${(mb % 1024) * 10 / 1024} GB"
    }

    fun memory(slots: Int, freeMb: Long, measuredProcessMb: List<Int> = emptyList()): Memory =
        Memory(slots, mbPerLogin(measuredProcessMb), measuredProcessMb.isNotEmpty(), freeMb.coerceAtLeast(0))

    /**
     * What to do with the next waiting login.
     * [index] >= 0: start it now on that route. Otherwise [retryInMs] > 0 means a
     * route comes free of its wait after that long, and 0 means every route is full
     * until a running login ends.
     */
    data class Choice(val index: Int, val retryInMs: Long)

    /**
     * Picks the route for the next login: the next in turn from [startIndex] that
     * runs fewer than [perRoute] logins and whose last login started at least
     * [waitMs] ago, and that is not resting after a failure ([coolUntil], same clock
     * as [now]). [routes] names each route (see BotCheckCookies.routeOf); the same
     * route listed twice is counted as one.
     */
    fun pick(
        routes: List<String>,
        startIndex: Int,
        running: Map<String, Int>,
        perRoute: Int,
        lastStart: Map<String, Long>,
        waitMs: Long,
        now: Long,
        coolUntil: Map<String, Long> = emptyMap()
    ): Choice {
        if (routes.isEmpty()) return Choice(-1, 0)
        val start = ((startIndex % routes.size) + routes.size) % routes.size
        var soonest = Long.MAX_VALUE
        for (step in routes.indices) {
            val index = (start + step) % routes.size
            val route = routes[index]
            if ((running[route] ?: 0) >= perRoute.coerceAtLeast(1)) continue
            val last = lastStart[route]
            val waited = if (last == null) 0 else last + waitMs - now
            val resting = (coolUntil[route] ?: now) - now
            val remaining = maxOf(waited, resting)
            if (remaining <= 0) return Choice(index, 0)
            soonest = minOf(soonest, remaining)
        }
        return Choice(-1, if (soonest == Long.MAX_VALUE) 0 else soonest)
    }

    /** True when every route is resting after a failure at [now]. */
    fun allResting(routes: List<String>, coolUntil: Map<String, Long>, now: Long): Boolean =
        routes.isNotEmpty() && routes.all { (coolUntil[it] ?: 0L) > now }
}
