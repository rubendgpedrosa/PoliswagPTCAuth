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

    /** The longest wait between two logins on one route that can be set: a day. */
    const val MAX_WAIT_SECONDS = 86_400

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
     * A rough figure for one login while it runs: the app-side process plus the
     * browser's page process. Measured once on an emulator (about 240 MB for the
     * first alone); real phones and pages differ, so treat it as an estimate.
     */
    const val MB_PER_LOGIN = 300

    /** What [slots] logins at once would take, against what the phone has free now. */
    data class Memory(val slots: Int, val neededMb: Long, val freeMb: Long) {
        /** One login at a time is how the app always ran: nothing to warn about. */
        val tooMuch: Boolean get() = slots > 1 && neededMb > freeMb

        /** How many logins at once the free memory would hold, at least one. */
        val fits: Int get() = (freeMb / MB_PER_LOGIN).coerceIn(1L, slots.toLong()).toInt()

        /** One line for the screen and the event log; null when there is nothing to say. */
        fun describe(): String? {
            if (slots <= 1) return null
            val base = "About ${gb(neededMb)} of memory for $slots logins at once; ${gb(freeMb)} free now."
            if (!tooMuch) return base
            return "$base That is more than the phone has: Android may stop some logins, or other apps. " +
                "About $fits would fit."
        }

        private fun gb(mb: Long): String =
            if (mb < 1024) "$mb MB" else "${mb / 1024}.${(mb % 1024) * 10 / 1024} GB"
    }

    fun memory(slots: Int, freeMb: Long): Memory =
        Memory(slots, slots.toLong() * MB_PER_LOGIN, freeMb.coerceAtLeast(0))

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
     * [waitMs] ago. [routes] names each route (see BotCheckCookies.routeOf); the
     * same route listed twice is counted as one.
     */
    fun pick(
        routes: List<String>,
        startIndex: Int,
        running: Map<String, Int>,
        perRoute: Int,
        lastStart: Map<String, Long>,
        waitMs: Long,
        now: Long
    ): Choice {
        if (routes.isEmpty()) return Choice(-1, 0)
        val start = ((startIndex % routes.size) + routes.size) % routes.size
        var soonest = Long.MAX_VALUE
        for (step in routes.indices) {
            val index = (start + step) % routes.size
            val route = routes[index]
            if ((running[route] ?: 0) >= perRoute.coerceAtLeast(1)) continue
            val last = lastStart[route]
            val remaining = if (last == null) 0 else last + waitMs - now
            if (remaining <= 0) return Choice(index, 0)
            soonest = minOf(soonest, remaining)
        }
        return Choice(-1, if (soonest == Long.MAX_VALUE) 0 else soonest)
    }
}
