package com.poliswag.passport

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.SystemClock

/** What a slot reports back while it runs a login. Always called on the main thread. */
interface SlotListener {
    fun onSlotState(slot: Int, jobId: String, state: String)
    fun onSlotChallenge(slot: Int, jobId: String, manual: Boolean = false)
    fun onSlotLog(slot: Int, message: String)
    fun onSlotResult(slot: Int, result: JobResult)
}

/** One place a login can run. A slot runs one login at a time (see Parallel). */
interface LoginSlot {
    val index: Int
    fun start(job: IncomingMessage.Job, proxy: ProxyEntry?)

    /** Stops the login without a result. */
    fun cancel(jobId: String)

    /** Lets go of what the slot holds while it has nothing to do. */
    fun release()
}

/** Slot 0: runs the login in this process, as the app always did. */
class LocalSlot(
    private val context: Context,
    private val listener: SlotListener
) : LoginSlot {
    override val index = 0
    private var runner: WebViewJobRunner? = null

    override fun start(job: IncomingMessage.Job, proxy: ProxyEntry?) {
        val r = WebViewJobRunner(
            context = context,
            job = job,
            proxy = proxy,
            reuseImpervaCookies = WorkerPreferences(context).reuseImpervaCookies,
            manualLogin = WorkerPreferences(context).manualLogin,
            fullScreenLoginWindow = WorkerPreferences(context).fullScreenLoginWindow,
            persistentProfile = WorkerPreferences(context).persistentProfile,
            onResult = { result ->
                if (runner?.job?.id == result.jobId) runner = null
                listener.onSlotResult(index, result)
            },
            onChallenge = { jobId, session ->
                WorkerState.setChallengeSession(session)
                listener.onSlotChallenge(index, jobId, session.manual)
            },
            onStateChange = { jobId, state -> listener.onSlotState(index, jobId, state) },
            onLog = { message -> listener.onSlotLog(index, message) }
        )
        runner = r
        r.start()
    }

    override fun cancel(jobId: String) {
        val r = runner ?: return
        if (r.job.id != jobId) return
        runner = null
        r.cancel()
    }

    override fun release() = Unit
}

/**
 * Slots 1 and up: the login runs in a separate process of this app, so it has its
 * own proxy and browser profile. The process is started when the slot gets a login
 * and is ended by [release], which gives its memory back at once.
 */
class RemoteSlot(
    private val context: Context,
    override val index: Int,
    private val listener: SlotListener
) : LoginSlot {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val replies = Messenger(Handler(Looper.getMainLooper()) { msg -> handleReply(msg); true })
    private var service: Messenger? = null
    private var bound = false
    private var jobId: String? = null
    private var waitingStart: Message? = null

    /** The running login's start order, kept so it can be sent again (see [processDied]). */
    private var startData: Bundle? = null
    private var startSentAt = 0L
    private var heardBack = false
    private var resent = false

    private val connectTimeout = Runnable { fail("login process did not start") }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            mainHandler.removeCallbacks(connectTimeout)
            val messenger = Messenger(binder)
            service = messenger
            val start = waitingStart ?: return
            waitingStart = null
            send(messenger, start)
        }

        override fun onServiceDisconnected(name: ComponentName) {
            // The process died. Android starts it again while the slot stays bound.
            service = null
            processDied()
        }
    }

    override fun start(job: IncomingMessage.Job, proxy: ProxyEntry?) {
        jobId = job.id
        val prefs = WorkerPreferences(context)
        val data = SlotMessages.startBundle(
            job, proxy, prefs.reuseImpervaCookies, prefs.manualLogin,
            prefs.fullScreenLoginWindow, prefs.persistentProfile
        )
        startData = data
        heardBack = false
        resent = false
        val message = startMessage(data)
        val messenger = service
        if (messenger != null) {
            send(messenger, message)
            return
        }
        waitingStart = message
        if (!bound) {
            val intent = Intent(context, SlotServices.forSlot(index))
            bound = try {
                context.bindService(intent, connection, Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT)
            } catch (_: Exception) {
                false
            }
            if (!bound) {
                // A failed bind still has to be undone.
                try {
                    context.unbindService(connection)
                } catch (_: Exception) {
                }
                mainHandler.post { fail("could not start the login process") }
                return
            }
        }
        mainHandler.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS)
    }

    override fun cancel(jobId: String) {
        if (this.jobId != jobId) return
        this.jobId = null
        startData = null
        mainHandler.removeCallbacks(connectTimeout)
        if (waitingStart != null) {
            waitingStart = null
            return
        }
        val messenger = service ?: return
        send(messenger, Message.obtain(null, SlotMessages.CANCEL).apply {
            data = SlotMessages.cancelBundle(jobId)
        })
    }

    /**
     * Ends the slot's process, so an idle slot holds no memory. Android would only
     * take a leftover process back when it runs short, and until then it sits in
     * memory (or swap) next to whatever else the phone is doing.
     */
    override fun release() {
        mainHandler.removeCallbacks(connectTimeout)
        jobId = null
        waitingStart = null
        startData = null
        service?.let { send(it, Message.obtain(null, SlotMessages.EXIT)) }
        service = null
        if (!bound) return
        bound = false
        try {
            context.unbindService(connection)
        } catch (_: Exception) {
        }
    }

    private fun startMessage(data: Bundle) = Message.obtain(null, SlotMessages.START).apply {
        this.data = data
        replyTo = replies
    }

    private fun send(messenger: Messenger, message: Message) {
        if (message.what == SlotMessages.START) startSentAt = SystemClock.elapsedRealtime()
        try {
            messenger.send(message)
        } catch (_: Exception) {
            service = null
            mainHandler.post { processDied() }
        }
    }

    /**
     * The slot's process went away under a login. If that login had only just been
     * handed over and nothing came back yet, the process was on its way out when
     * the order arrived (an idle slot being ended, or killed for memory): send it
     * once more to the process Android starts in its place. Otherwise the login
     * may already have reached PTC, so it ends as an error and is never repeated.
     */
    private fun processDied() {
        val data = startData
        val justSent = SystemClock.elapsedRealtime() - startSentAt < RESEND_WINDOW_MS
        if (jobId == null || data == null || !bound || heardBack || resent || !justSent) {
            fail("login process stopped")
            return
        }
        resent = true
        waitingStart = startMessage(data)
        mainHandler.removeCallbacks(connectTimeout)
        mainHandler.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS)
    }

    private fun handleReply(msg: Message) {
        val data = msg.data ?: return
        val id = data.getString(SlotMessages.KEY_JOB_ID) ?: return
        if (id != jobId) return // an answer for a login this slot no longer runs
        heardBack = true
        when (msg.what) {
            SlotMessages.STATE -> listener.onSlotState(index, id, data.getString(SlotMessages.KEY_STATE) ?: "")
            SlotMessages.CHALLENGE -> listener.onSlotChallenge(
                index, id, data.getBoolean(SlotMessages.KEY_MANUAL, false)
            )
            SlotMessages.LOG -> listener.onSlotLog(index, data.getString(SlotMessages.KEY_TEXT) ?: "")
            SlotMessages.RESULT -> {
                jobId = null
                startData = null
                listener.onSlotResult(index, SlotMessages.resultFrom(data))
            }
        }
    }

    /** Ends the running login, if any, as an error. */
    private fun fail(reason: String) {
        mainHandler.removeCallbacks(connectTimeout)
        val id = jobId ?: return
        jobId = null
        waitingStart = null
        startData = null
        listener.onSlotResult(index, JobResult(id, Protocol.STATUS_ERROR, null, reason, null))
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 20_000L
        private const val RESEND_WINDOW_MS = 3_000L
    }
}
