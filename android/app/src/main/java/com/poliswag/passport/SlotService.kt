package com.poliswag.passport

import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger

/**
 * Runs logins for one extra slot. Each subclass is declared in the manifest with its
 * own process, so its WebView has a proxy and cookies of its own. It takes orders
 * from the worker (RemoteSlot) and reports back; it never reads or writes settings.
 */
open class SlotService : Service() {
    private val incoming = Messenger(Handler(Looper.getMainLooper()) { msg -> handle(msg); true })
    private var runner: WebViewJobRunner? = null

    override fun onBind(intent: Intent?): IBinder {
        current = this
        return incoming.binder
    }

    override fun onUnbind(intent: Intent?): Boolean {
        stopRunner()
        return false
    }

    override fun onDestroy() {
        stopRunner()
        if (current === this) current = null
        super.onDestroy()
    }

    private fun handle(msg: Message) {
        if (msg.what == SlotMessages.EXIT) {
            exitHandler.removeCallbacks(exitRunnable)
            exitHandler.postDelayed(exitRunnable, EXIT_DELAY_MS)
            return
        }
        val data = msg.data ?: return
        when (msg.what) {
            SlotMessages.START -> start(data, msg.replyTo ?: return)
            SlotMessages.CANCEL -> {
                if (runner?.job?.id == data.getString(SlotMessages.KEY_JOB_ID)) stopRunner()
            }
        }
    }

    private fun start(data: Bundle, replyTo: Messenger) {
        current = this
        exitHandler.removeCallbacks(exitRunnable)
        stopRunner()
        val job = SlotMessages.jobFrom(data)
        fun reply(what: Int, fill: Bundle.() -> Unit) {
            val message = Message.obtain(null, what)
            message.data = Bundle().apply {
                putString(SlotMessages.KEY_JOB_ID, job.id)
                fill()
            }
            try {
                replyTo.send(message)
            } catch (_: Exception) {
                // The worker is gone; it will ask again when it is back.
            }
        }
        val r = WebViewJobRunner(
            context = this,
            job = job,
            proxy = SlotMessages.proxyFrom(data),
            restoreCookies = SlotMessages.cookiesFrom(data),
            onResult = { result ->
                if (runner?.job?.id == result.jobId) runner = null
                reply(SlotMessages.RESULT) { SlotMessages.putResult(this, result) }
            },
            onChallenge = { _, session ->
                // The captcha screen for this slot runs in this process and picks it up here.
                WorkerState.setChallengeSession(session)
                reply(SlotMessages.CHALLENGE) {}
            },
            onStateChange = { _, state -> reply(SlotMessages.STATE) { putString(SlotMessages.KEY_STATE, state) } },
            onLog = { text -> reply(SlotMessages.LOG) { putString(SlotMessages.KEY_TEXT, text) } }
        )
        runner = r
        r.start()
    }

    private fun stopRunner() {
        val r = runner ?: return
        runner = null
        r.cancel()
    }

    private companion object {
        /** The service instance bound in this process now, if any. Main thread only. */
        var current: SlotService? = null

        /**
         * Ends this process, and with it the browser it holds. A short delay first: a
         * login that arrives in that time cancels the exit instead of losing the race.
         * It lives here, not on the instance, because the worker unbinds right after
         * asking for the exit, and a login that comes in a new binding must still be
         * able to cancel it.
         */
        val exitHandler = Handler(Looper.getMainLooper())
        val exitRunnable = Runnable {
            if (current?.runner == null) android.os.Process.killProcess(android.os.Process.myPid())
        }
    }
}

private const val EXIT_DELAY_MS = 500L

object SlotServices {
    /** The service that runs in the process of slot [slot] (see SlotProcesses.kt). */
    @Suppress("UNCHECKED_CAST")
    fun forSlot(slot: Int): Class<out SlotService> {
        require(slot in 1 until Parallel.MAX) { "no process for slot $slot" }
        return Class.forName("com.poliswag.passport.SlotService$slot") as Class<out SlotService>
    }
}

/** The messages between the worker and a slot process, and how they are packed. */
object SlotMessages {
    const val START = 1
    const val CANCEL = 2
    const val EXIT = 3
    const val STATE = 10
    const val CHALLENGE = 11
    const val LOG = 12
    const val RESULT = 13

    const val KEY_JOB_ID = "job_id"
    const val KEY_STATE = "state"
    const val KEY_TEXT = "text"
    private const val KEY_USERNAME = "username"
    private const val KEY_PASSWORD = "password"
    private const val KEY_URL = "url"
    private const val KEY_HAS_PROXY = "has_proxy"
    private const val KEY_PROXY_SCHEME = "proxy_scheme"
    private const val KEY_PROXY_HOST = "proxy_host"
    private const val KEY_PROXY_PORT = "proxy_port"
    private const val KEY_PROXY_USER = "proxy_user"
    private const val KEY_PROXY_PASS = "proxy_pass"
    private const val KEY_COOKIE_NAMES = "cookie_names"
    private const val KEY_COOKIE_VALUES = "cookie_values"
    private const val KEY_STATUS = "status"
    private const val KEY_LOGIN_CODE = "login_code"
    private const val KEY_REASON = "reason"
    private const val KEY_LAST_STATE = "last_state"
    private const val KEY_MEMORY_MB = "memory_mb"
    private const val KEY_ROUTE_FAILED = "route_failed"

    fun startBundle(job: IncomingMessage.Job, proxy: ProxyEntry?, cookies: List<Pair<String, String>>) = Bundle().apply {
        putString(KEY_JOB_ID, job.id)
        putString(KEY_USERNAME, job.username)
        putString(KEY_PASSWORD, job.password)
        putString(KEY_URL, job.url)
        putBoolean(KEY_HAS_PROXY, proxy != null)
        if (proxy != null) {
            putString(KEY_PROXY_SCHEME, proxy.scheme)
            putString(KEY_PROXY_HOST, proxy.host)
            putInt(KEY_PROXY_PORT, proxy.port)
            putString(KEY_PROXY_USER, proxy.username)
            putString(KEY_PROXY_PASS, proxy.password)
        }
        putCookies(this, cookies)
    }

    fun cancelBundle(jobId: String) = Bundle().apply { putString(KEY_JOB_ID, jobId) }

    fun jobFrom(data: Bundle) = IncomingMessage.Job(
        id = data.getString(KEY_JOB_ID) ?: "",
        username = data.getString(KEY_USERNAME) ?: "",
        password = data.getString(KEY_PASSWORD) ?: "",
        url = data.getString(KEY_URL) ?: ""
    )

    fun proxyFrom(data: Bundle): ProxyEntry? {
        if (!data.getBoolean(KEY_HAS_PROXY)) return null
        return ProxyEntry(
            scheme = data.getString(KEY_PROXY_SCHEME) ?: "http",
            host = data.getString(KEY_PROXY_HOST) ?: "",
            port = data.getInt(KEY_PROXY_PORT),
            username = data.getString(KEY_PROXY_USER) ?: "",
            password = data.getString(KEY_PROXY_PASS) ?: ""
        )
    }

    fun cookiesFrom(data: Bundle): List<Pair<String, String>> {
        val names = data.getStringArray(KEY_COOKIE_NAMES) ?: return emptyList()
        val values = data.getStringArray(KEY_COOKIE_VALUES) ?: return emptyList()
        if (names.size != values.size) return emptyList()
        return names.zip(values)
    }

    fun putResult(data: Bundle, result: JobResult) {
        data.putString(KEY_STATUS, result.status)
        data.putString(KEY_LOGIN_CODE, result.loginCode)
        data.putString(KEY_REASON, result.reason)
        data.putString(KEY_LAST_STATE, result.lastState)
        data.putInt(KEY_MEMORY_MB, result.memoryMb)
        data.putBoolean(KEY_ROUTE_FAILED, result.routeFailed)
        putCookies(data, result.cookies)
    }

    fun resultFrom(data: Bundle) = JobResult(
        jobId = data.getString(KEY_JOB_ID) ?: "",
        status = data.getString(KEY_STATUS) ?: Protocol.STATUS_ERROR,
        loginCode = data.getString(KEY_LOGIN_CODE),
        reason = data.getString(KEY_REASON),
        lastState = data.getString(KEY_LAST_STATE),
        cookies = cookiesFrom(data),
        memoryMb = data.getInt(KEY_MEMORY_MB),
        routeFailed = data.getBoolean(KEY_ROUTE_FAILED)
    )

    private fun putCookies(data: Bundle, cookies: List<Pair<String, String>>) {
        data.putStringArray(KEY_COOKIE_NAMES, cookies.map { it.first }.toTypedArray())
        data.putStringArray(KEY_COOKIE_VALUES, cookies.map { it.second }.toTypedArray())
    }
}
