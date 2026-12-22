package com.poliswag.passport

import android.content.Context
import android.content.SharedPreferences
import java.security.SecureRandom

class WorkerPreferences(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var helperUrl: String
        get() = prefs.getString(KEY_HELPER_URL, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_HELPER_URL, value.trim()).apply()
        }

    var workerToken: String
        get() = prefs.getString(KEY_WORKER_TOKEN, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_WORKER_TOKEN, value.trim()).apply()
        }

    /** True while the user wants the worker running: set by Start, cleared by Stop. */
    var autoStart: Boolean
        get() = prefs.getBoolean(KEY_AUTO_START, false)
        set(value) {
            prefs.edit().putBoolean(KEY_AUTO_START, value).apply()
        }

    /** Proxies for PTC logins, one per line. Empty means a direct connection. */
    var proxies: String
        get() = prefs.getString(KEY_PROXIES, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_PROXIES, value.trim()).apply()
        }

    /**
     * Minutes a proxy (or the phone's own IP) rests after it failed to carry a login.
     * 0 turns resting off.
     */
    var proxyCooldownMinutes: Int
        get() = prefs.getInt(KEY_PROXY_COOLDOWN, Parallel.DEFAULT_COOLDOWN_MINUTES)
            .coerceIn(0, Parallel.MAX_COOLDOWN_MINUTES)
        set(value) {
            prefs.edit().putInt(KEY_PROXY_COOLDOWN, value.coerceIn(0, Parallel.MAX_COOLDOWN_MINUTES)).apply()
        }

    /** Opt-in: reuse the Imperva cookies of a route after a good login (see ImpervaCookies). */
    var reuseImpervaCookies: Boolean
        get() = prefs.getBoolean(KEY_REUSE_IMPERVA_COOKIES, true)
        set(value) {
            prefs.edit().putBoolean(KEY_REUSE_IMPERVA_COOKIES, value).apply()
        }

    /** Opt-in: leave the login form to a person, who types it on the challenge screen. */
    var manualLogin: Boolean
        get() = prefs.getBoolean(KEY_MANUAL_LOGIN, false)
        set(value) {
            prefs.edit().putBoolean(KEY_MANUAL_LOGIN, value).apply()
        }

    /** Opt-in: show the background login WebView full screen instead of a 1x1 window. */
    var fullScreenLoginWindow: Boolean
        get() = prefs.getBoolean(KEY_FULLSCREEN_LOGIN, false)
        set(value) {
            prefs.edit().putBoolean(KEY_FULLSCREEN_LOGIN, value).apply()
        }

    /**
     * Opt-in: keep WebView page storage and cache between logins. PTC cookies are
     * still cleared before each login and restored from the per-route jar, but the
     * shared profile can link accounts; use for a single account.
     */
    var persistentProfile: Boolean
        get() = prefs.getBoolean(KEY_PERSISTENT_PROFILE, false)
        set(value) {
            prefs.edit().putBoolean(KEY_PERSISTENT_PROFILE, value).apply()
        }

    /** How many logins the user wants at once in total (see Parallel.slots for what is used). */
    var parallelLogins: Int
        get() = prefs.getInt(KEY_PARALLEL, 1).coerceIn(1, Parallel.MAX)
        set(value) {
            prefs.edit().putInt(KEY_PARALLEL, value.coerceIn(1, Parallel.MAX)).apply()
        }

    /**
     * What the processes of the last few logins measured, in MB (see Parallel.mbPerLogin).
     * Kept short so the figure follows the phone as it is now.
     */
    var loginMemorySamples: List<Int>
        get() = (prefs.getString(KEY_MEMORY_SAMPLES, "") ?: "").split(",").mapNotNull { it.toIntOrNull() }
        private set(value) {
            prefs.edit().putString(KEY_MEMORY_SAMPLES, value.joinToString(",")).apply()
        }

    fun addLoginMemorySample(mb: Int) {
        if (mb <= 0) return
        loginMemorySamples = (loginMemorySamples + mb).takeLast(MEMORY_SAMPLES_KEPT)
    }

    /** The newest released version the helper last told us about, or empty. */
    var latestVersion: String
        get() = prefs.getString(KEY_LATEST_VERSION, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_LATEST_VERSION, value).apply()
        }

    /** Where the turn-taking through the proxy list has got to. */
    var proxyIndex: Int
        get() = prefs.getInt(KEY_PROXY_INDEX, 0)
        set(value) {
            prefs.edit().putInt(KEY_PROXY_INDEX, value).apply()
        }

    val workerId: String
        get() {
            val existing = prefs.getString(KEY_WORKER_ID, null)
            if (!existing.isNullOrBlank()) return existing
            val generated = generateWorkerId()
            prefs.edit().putString(KEY_WORKER_ID, generated).apply()
            return generated
        }

    /** Today's login results, persisted per local day (see [DailyTally]). */
    val tally: DailyTally by lazy(LazyThreadSafetyMode.NONE) { DailyTally(prefs) }

    /**
     * Drops keys that older versions wrote and this one no longer reads. They can
     * hold cookie values, so remove them once instead of leaving them on disk.
     */
    fun clearLegacyKeys() {
        prefs.edit()
            .remove("cookie_jars")
            .remove("login_in_progress_route")
            .apply()
    }

    companion object {
        private const val PREFS_NAME = "poliswag_passport_prefs"
        private const val KEY_HELPER_URL = "helper_url"
        private const val KEY_WORKER_TOKEN = "worker_token"
        private const val KEY_WORKER_ID = "worker_id"
        private const val KEY_AUTO_START = "auto_start"
        private const val KEY_PROXIES = "proxies"
        private const val KEY_PROXY_INDEX = "proxy_index"
        private const val KEY_PARALLEL = "parallel_logins"
        private const val KEY_REUSE_IMPERVA_COOKIES = "reuse_imperva_cookies"
        private const val KEY_MANUAL_LOGIN = "manual_login"
        private const val KEY_FULLSCREEN_LOGIN = "fullscreen_login_window"
        private const val KEY_PERSISTENT_PROFILE = "persistent_profile"
        private const val KEY_PROXY_COOLDOWN = "proxy_cooldown_minutes"
        private const val KEY_MEMORY_SAMPLES = "login_memory_mb"
        private const val KEY_LATEST_VERSION = "latest_version"
        private const val MEMORY_SAMPLES_KEPT = 10
        private const val ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"
        private val random = SecureRandom()

        private fun generateWorkerId(): String {
            val sb = StringBuilder("android-")
            repeat(12) {
                sb.append(ID_CHARS[random.nextInt(ID_CHARS.length)])
            }
            return sb.toString()
        }
    }
}
