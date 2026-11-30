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

    /** How many logins may run through one proxy (or the device's own IP) at once. */
    var loginsPerProxy: Int
        get() = prefs.getInt(KEY_PER_PROXY, 1).coerceIn(1, Parallel.MAX)
        set(value) {
            prefs.edit().putInt(KEY_PER_PROXY, value.coerceIn(1, Parallel.MAX)).apply()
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

    /** Seconds between the start of two logins through the same proxy (or own IP). */
    var proxyWaitSeconds: Int
        get() = prefs.getInt(KEY_PROXY_WAIT, Parallel.DEFAULT_WAIT_SECONDS).coerceIn(0, Parallel.MAX_WAIT_SECONDS)
        set(value) {
            prefs.edit().putInt(KEY_PROXY_WAIT, value.coerceIn(0, Parallel.MAX_WAIT_SECONDS)).apply()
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

    /** Saved bot-check cookies per route, as JSON (see BotCheckCookies.loadJars). */
    var cookieJars: String
        get() = prefs.getString(KEY_COOKIE_JARS, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_COOKIE_JARS, value).apply()
        }

    /**
     * The routes of the logins that are running now. Any still listed when the worker
     * starts belong to logins that never finished (the app was killed).
     */
    var loginsInProgress: Set<String>
        get() = (prefs.getString(KEY_LOGIN_IN_PROGRESS, "") ?: "").lines().filter { it.isNotEmpty() }.toSet()
        set(value) {
            prefs.edit().putString(KEY_LOGIN_IN_PROGRESS, value.joinToString("\n")).apply()
        }

    val workerId: String
        get() {
            val existing = prefs.getString(KEY_WORKER_ID, null)
            if (!existing.isNullOrBlank()) return existing
            val generated = generateWorkerId()
            prefs.edit().putString(KEY_WORKER_ID, generated).apply()
            return generated
        }

    companion object {
        private const val PREFS_NAME = "poliswag_passport_prefs"
        private const val KEY_HELPER_URL = "helper_url"
        private const val KEY_WORKER_TOKEN = "worker_token"
        private const val KEY_WORKER_ID = "worker_id"
        private const val KEY_AUTO_START = "auto_start"
        private const val KEY_PROXIES = "proxies"
        private const val KEY_COOKIE_JARS = "cookie_jars"
        private const val KEY_LOGIN_IN_PROGRESS = "login_in_progress_route"
        private const val KEY_PROXY_INDEX = "proxy_index"
        private const val KEY_PARALLEL = "parallel_logins"
        private const val KEY_PER_PROXY = "logins_per_proxy"
        private const val KEY_PROXY_WAIT = "proxy_wait_seconds"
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
