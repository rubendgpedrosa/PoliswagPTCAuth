package com.poliswag.passport

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger

/** What a slot reports back while it runs a login. Always called on the main thread. */
interface SlotListener {
    fun onSlotState(slot: Int, jobId: String, state: String)
    fun onSlotChallenge(slot: Int, jobId: String)
    fun onSlotLog(slot: Int, message: String)
    fun onSlotResult(slot: Int, result: JobResult)
}

/** One place a login can run. A slot runs one login at a time (see Parallel). */
interface LoginSlot {
    val index: Int
    fun start(job: IncomingMessage.Job, proxy: ProxyEntry?, cookies: List<Pair<String, String>>)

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

    override fun start(job: IncomingMessage.Job, proxy: ProxyEntry?, cookies: List<Pair<String, String>>) {
        val r = WebViewJobRunner(
            context = context,
            job = job,
            proxy = proxy,
            restoreCookies = cookies,
            onResult = { result ->
                if (runner?.job?.id == result.jobId) runner = null
                listener.onSlotResult(index, result)
            },
            onChallenge = { jobId, session ->
                WorkerState.setChallengeSession(session)
                listener.onSlotChallenge(index, jobId)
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
 * own proxy and cookies. The process is started when the slot gets its first login
 * and is let go by [release].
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
            // The process died (out of memory, crash). Android starts it again for the
            // next login; the one that was running is lost.
            service = null
            fail("login process stopped")
        }
    }

    override fun start(job: IncomingMessage.Job, proxy: ProxyEntry?, cookies: List<Pair<String, String>>) {
        jobId = job.id
        val message = Message.obtain(null, SlotMessages.START).apply {
            data = SlotMessages.startBundle(job, proxy, cookies)
            replyTo = replies
        }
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

    override fun release() {
        mainHandler.removeCallbacks(connectTimeout)
        jobId = null
        waitingStart = null
        service = null
        if (!bound) return
        bound = false
        try {
            context.unbindService(connection)
        } catch (_: Exception) {
        }
    }

    private fun send(messenger: Messenger, message: Message) {
        try {
            messenger.send(message)
        } catch (_: Exception) {
            service = null
            mainHandler.post { fail("login process stopped") }
        }
    }

    private fun handleReply(msg: Message) {
        val data = msg.data ?: return
        val id = data.getString(SlotMessages.KEY_JOB_ID) ?: return
        if (id != jobId) return // an answer for a login this slot no longer runs
        when (msg.what) {
            SlotMessages.STATE -> listener.onSlotState(index, id, data.getString(SlotMessages.KEY_STATE) ?: "")
            SlotMessages.CHALLENGE -> listener.onSlotChallenge(index, id)
            SlotMessages.LOG -> listener.onSlotLog(index, data.getString(SlotMessages.KEY_TEXT) ?: "")
            SlotMessages.RESULT -> {
                jobId = null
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
        listener.onSlotResult(index, JobResult(id, Protocol.STATUS_ERROR, null, reason, null, emptyList()))
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 20_000L
    }
}
