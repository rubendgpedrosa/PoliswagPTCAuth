package com.poliswag.passport

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

class WorkerService : Service(), SlotListener {
    private val mainHandler = Handler(Looper.getMainLooper())
    private lateinit var prefs: WorkerPreferences
    private lateinit var notificationManager: NotificationManager
    private lateinit var okHttpClient: OkHttpClient
    private var wakeLock: PowerManager.WakeLock? = null

    private var webSocket: WebSocket? = null
    private var isStopping = false
    private var replaced = false
    private var backoffMs = INITIAL_BACKOFF_MS

    private val pendingResults = ArrayDeque<String>()
    private val jobQueue = ArrayDeque<IncomingMessage.Job>()

    /** A login that is running now, and where. */
    private class ActiveJob(
        val job: IncomingMessage.Job,
        val slot: LoginSlot,
        val route: String,
        val startedAt: Long
    ) {
        var lastState: String? = null
        var challenge = false
    }

    private val slots = mutableListOf<LoginSlot>()
    private val active = LinkedHashMap<String, ActiveJob>() // by job ID

    /** When the last login through each route started (SystemClock.elapsedRealtime). */
    private val lastStartByRoute = HashMap<String, Long>()

    /** Routes resting after a failure, until this time (elapsedRealtime). */
    private val coolUntilByRoute = HashMap<String, Long>()

    private val reconnectRunnable = Runnable { connectWebSocket() }
    private val pumpRunnable = Runnable { pumpQueue() }
    private val releaseSlotsRunnable = Runnable {
        if (active.isEmpty()) slots.forEach { it.release() }
    }

    override fun onCreate() {
        super.onCreate()
        prefs = WorkerPreferences(this)
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        okHttpClient = OkHttpClient.Builder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            // Our own pings: without them a half-open socket (Wi-Fi to LTE, NAT
            // timeout) looks connected forever and never reconnects.
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
        createNotificationChannels()

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PoliswagPassport:JobWakeLock").apply {
            setReferenceCounted(false)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopWorker()
            return START_NOT_STICKY
        }

        isStopping = false
        replaced = false
        backoffMs = INITIAL_BACKOFF_MS
        prefs.autoStart = true // start again after a reboot, until the user presses Stop
        prepareSlots()
        if (!android.provider.Settings.canDrawOverlays(this)) {
            WorkerState.log("tip: allow \"Display over other apps\" so login pages count as visible (fewer bot checks)")
        }

        val notification = buildStatusNotification("Connecting...")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                STATUS_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(STATUS_NOTIFICATION_ID, notification)
        }

        WorkerState.updateConnection(ConnectionStatus.CONNECTING, "", running = true)
        connectWebSocket()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        isStopping = true
        mainHandler.removeCallbacks(reconnectRunnable)
        closeWebSocket()
        cancelAllJobs()
        if (!replaced) {
            WorkerState.updateConnection(ConnectionStatus.STOPPED, "", running = false)
        }
        WorkerState.updateJobs(null, 0)
        okHttpClient.dispatcher.executorService.shutdown()
        super.onDestroy()
    }

    private fun stopWorker() {
        isStopping = true
        prefs.autoStart = false
        WorkerState.log("worker stopped")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun connectWebSocket() {
        if (isStopping || replaced) return
        mainHandler.removeCallbacks(reconnectRunnable)
        closeWebSocket()

        val helperUrl = prefs.helperUrl
        val token = prefs.workerToken
        val workerId = prefs.workerId

        val wsUrl = try {
            Protocol.buildWebSocketUrl(helperUrl, workerId)
        } catch (e: Exception) {
            val msg = e.message ?: "invalid helper URL"
            WorkerState.log("cannot connect: $msg")
            WorkerState.updateConnection(ConnectionStatus.DISCONNECTED, msg, running = false)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }

        WorkerState.updateConnection(ConnectionStatus.CONNECTING, "", running = true)
        updateStatusNotification("Connecting to helper...")

        val requestBuilder = Request.Builder().url(wsUrl)
        if (token.isNotEmpty()) {
            requestBuilder.addHeader("Authorization", "Bearer $token")
        }

        webSocket = okHttpClient.newWebSocket(requestBuilder.build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                mainHandler.post {
                    if (webSocket !== this@WorkerService.webSocket || isStopping) return@post
                    backoffMs = INITIAL_BACKOFF_MS
                    WorkerState.updateConnection(ConnectionStatus.CONNECTED, "", running = true)
                    WorkerState.log("connected to helper (${helperUrl.trim()})")
                    updateStatusNotification(currentNotificationSummary())
                    flushPendingResults()
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                mainHandler.post {
                    if (webSocket !== this@WorkerService.webSocket || isStopping) return@post
                    handleIncomingMessage(text)
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // Reply with a plain close: echoing codes like 1005 (no status) throws.
                webSocket.close(1000, null)
                mainHandler.post {
                    if (webSocket !== this@WorkerService.webSocket) return@post
                    handleSocketClosed(code, reason)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                mainHandler.post {
                    if (webSocket !== this@WorkerService.webSocket) return@post
                    handleSocketClosed(code, reason)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                mainHandler.post {
                    if (webSocket !== this@WorkerService.webSocket) return@post
                    handleSocketFailure(Protocol.describeConnectFailure(response?.code, t))
                }
            }
        })
    }

    private fun handleSocketClosed(code: Int, reason: String) {
        webSocket = null
        if (isStopping) return

        if (code == Protocol.CLOSE_CODE_REPLACED) {
            replaced = true
            isStopping = true
            mainHandler.removeCallbacks(reconnectRunnable)
            cancelAllJobs()
            val detail = "another connection with this worker ID took over"
            WorkerState.updateConnection(ConnectionStatus.REPLACED, detail, running = false)
            WorkerState.updateJobs(null, 0)
            WorkerState.log(detail)
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }

        val detail = if (reason.isNotBlank()) "closed ($code: $reason)" else "closed ($code)"
        scheduleReconnect(detail)
    }

    private fun handleSocketFailure(detail: String) {
        webSocket = null
        if (isStopping || replaced) return
        scheduleReconnect(detail)
    }

    private fun scheduleReconnect(reason: String) {
        val delaySec = backoffMs / 1000L
        WorkerState.updateConnection(
            ConnectionStatus.DISCONNECTED,
            "retrying in ${delaySec}s ($reason)",
            running = true
        )
        WorkerState.log("disconnected ($reason), retrying in ${delaySec}s")
        updateStatusNotification("Disconnected — retrying in ${delaySec}s")
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, backoffMs)
        backoffMs = minOf(backoffMs * 2L, MAX_BACKOFF_MS)
    }

    private fun closeWebSocket() {
        val ws = webSocket
        webSocket = null
        try {
            ws?.close(1000, "stopping")
        } catch (_: Exception) {
        }
    }

    private fun handleIncomingMessage(text: String) {
        when (val msg = Protocol.parseIncoming(text)) {
            is IncomingMessage.Job -> enqueueJob(msg)
            is IncomingMessage.Cancel -> cancelJob(msg.id, msg.status)
            is IncomingMessage.Info -> {
                // Remembered, so the notice is still there after a restart.
                prefs.latestVersion = msg.latestVersion
                WorkerState.updateLatestVersion(msg.latestVersion)
            }
            null -> Unit
        }
    }

    /**
     * Sets up the slots for this run, once. Settings cannot change while the worker
     * runs, so the count holds until it stops.
     */
    private fun prepareSlots() {
        if (slots.isNotEmpty()) return
        val proxyCount = Proxies.parseList(prefs.proxies).proxies.size
        val perProxy = prefs.loginsPerProxy
        val count = Parallel.slots(prefs.parallelLogins, perProxy, proxyCount, Build.VERSION.SDK_INT)
        slots.add(LocalSlot(this, this))
        for (index in 1 until count) slots.add(RemoteSlot(this, index, this))
        if (count > 1) WorkerState.log("running up to $count logins at once, $perProxy per proxy")
        if (prefs.parallelLogins > count) {
            val routes = if (proxyCount == 0) "no proxy" else "$proxyCount proxies"
            WorkerState.log("tip: $count at once, not ${prefs.parallelLogins}: $routes with $perProxy each. Add proxies or raise \"per proxy\"")
        }
        val memory = Parallel.memory(count, DeviceMemory.freeMb(this), prefs.loginMemorySamples)
        if (memory.tooMuch) WorkerState.log("warning: ${memory.describe()}")
        if (prefs.proxyWaitSeconds > 0) {
            WorkerState.log("waiting ${prefs.proxyWaitSeconds}s between logins on the same proxy")
        }
        coolUntilByRoute.clear()

        // Logins that never finished (the app was killed) leave their route's cookies
        // in an unknown state: drop them.
        val unfinished = prefs.loginsInProgress
        if (unfinished.isNotEmpty()) {
            val jars = BotCheckCookies.loadJars(prefs.cookieJars)
            jars.keys.removeAll(unfinished)
            prefs.cookieJars = BotCheckCookies.dumpJars(jars)
            prefs.loginsInProgress = emptySet()
        }
    }

    private fun enqueueJob(job: IncomingMessage.Job) {
        val check = UrlUtils.validateJobUrl(job.url)
        if (!check.ok) {
            sendResultPayload(Protocol.serializeResult(job.id, Protocol.STATUS_ERROR))
            WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username.ifEmpty { "unknown" }} -> ERROR (${check.reason})")
            return
        }
        jobQueue.addLast(job)
        pumpQueue()
        val position = jobQueue.indexOfFirst { it.id == job.id }
        if (position >= 0) {
            WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username} queued (position ${position + 1})")
        }
    }

    /**
     * Starts waiting logins while there is a free slot and a route (a proxy, or the
     * direct connection) that has room and is past its wait.
     */
    private fun pumpQueue() {
        if (isStopping || replaced) return
        mainHandler.removeCallbacks(pumpRunnable)
        val proxies = Proxies.parseList(prefs.proxies).proxies
        // With no proxies there is one route: the direct connection.
        val choices: List<ProxyEntry?> = proxies.ifEmpty { listOf(null) }
        val routes = choices.map { BotCheckCookies.routeOf(it) }
        val perProxy = prefs.loginsPerProxy
        val waitMs = prefs.proxyWaitSeconds * 1000L
        // With every route resting, a waiting login would sit for up to the whole rest,
        // long past the caller's patience. Answer at once so it can try again later.
        if (Parallel.allResting(routes, coolUntilByRoute, SystemClock.elapsedRealtime())) {
            while (jobQueue.isNotEmpty()) {
                val job = jobQueue.removeFirst()
                sendResultPayload(Protocol.serializeResult(job.id, Protocol.STATUS_ERROR))
                WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username} -> ERROR (every proxy is resting after a failure)")
            }
        }
        while (jobQueue.isNotEmpty()) {
            val slot = slots.firstOrNull { s -> active.values.none { it.slot === s } } ?: break
            val running = active.values.groupingBy { it.route }.eachCount()
            val choice = Parallel.pick(
                routes, prefs.proxyIndex, running, perProxy, lastStartByRoute, waitMs,
                SystemClock.elapsedRealtime(), coolUntilByRoute
            )
            if (choice.index < 0) {
                if (choice.retryInMs > 0) {
                    // Stay awake for the wait: a sleeping phone would not come back in time.
                    acquireWakeLock(choice.retryInMs + WAKELOCK_TIMEOUT_MS)
                    mainHandler.postDelayed(pumpRunnable, choice.retryInMs)
                }
                break
            }
            prefs.proxyIndex = (choice.index + 1) % routes.size
            startJob(slot, jobQueue.removeFirst(), choices[choice.index], proxies)
        }
        if (active.isEmpty()) {
            if (jobQueue.isEmpty()) releaseWakeLock()
            mainHandler.removeCallbacks(releaseSlotsRunnable)
            mainHandler.postDelayed(releaseSlotsRunnable, SLOT_IDLE_RELEASE_MS)
        }
        updateJobState()
        updateStatusNotification(currentNotificationSummary())
    }

    private fun startJob(slot: LoginSlot, job: IncomingMessage.Job, proxy: ProxyEntry?, proxies: List<ProxyEntry>) {
        mainHandler.removeCallbacks(releaseSlotsRunnable)
        acquireWakeLock()
        val route = BotCheckCookies.routeOf(proxy)
        lastStartByRoute[route] = SystemClock.elapsedRealtime()
        val jars = BotCheckCookies.loadJars(prefs.cookieJars)
        BotCheckCookies.prune(jars, proxies)
        val restoreCookies = jars[route] ?: emptyList()
        prefs.cookieJars = BotCheckCookies.dumpJars(jars)
        prefs.loginsInProgress = prefs.loginsInProgress + route
        val via = if (proxy != null) " via proxy ${proxy.label}" else ""
        WorkerState.log("job ${Protocol.shortId(job.id)} for ${job.username} — starting$via")

        active[job.id] = ActiveJob(job, slot, route, System.currentTimeMillis())
        slot.start(job, proxy, restoreCookies)
    }

    override fun onSlotState(slot: Int, jobId: String, state: String) {
        val running = active[jobId] ?: return
        running.lastState = state
        if (state != "success" && state != "challenge") {
            WorkerState.log("job ${Protocol.shortId(jobId)} ${running.job.username} — page: $state")
        }
    }

    override fun onSlotLog(slot: Int, message: String) {
        WorkerState.log(message)
    }

    override fun onSlotResult(slot: Int, result: JobResult) {
        val finished = active.remove(result.jobId) ?: return
        prefs.addLoginMemorySample(result.memoryMb)
        finishRoute(finished.route, result.cookies)
        noteRouteOutcome(finished.route, result)
        clearChallenge(finished)

        val payload = Protocol.serializeResult(
            id = result.jobId,
            status = result.status,
            loginCode = if (result.status == Protocol.STATUS_SUCCESS) result.loginCode else null
        )
        sendResultPayload(payload)

        val why = when {
            !result.reason.isNullOrBlank() -> " (${result.reason})"
            result.status != Protocol.STATUS_SUCCESS && !result.lastState.isNullOrBlank() -> " (last page: ${result.lastState})"
            else -> ""
        }
        val used = if (result.memoryMb > 0) ", ${result.memoryMb} MB" else ""
        WorkerState.log("job ${Protocol.shortId(result.jobId)} ${finished.job.username} -> ${result.status} in ${formatElapsed(finished.startedAt)}$why$used")
        pumpQueue()
    }

    /**
     * Rests a route whose proxy (or connection) failed; a login that got through it
     * ends any rest.
     */
    private fun noteRouteOutcome(route: String, result: JobResult) {
        if (result.routeFailed) {
            val minutes = prefs.proxyCooldownMinutes
            if (minutes <= 0) return
            coolUntilByRoute[route] = SystemClock.elapsedRealtime() + minutes * 60_000L
            WorkerState.log("${routeLabel(route)} failed; resting it for $minutes min")
        } else if (result.status == Protocol.STATUS_SUCCESS && coolUntilByRoute.remove(route) != null) {
            WorkerState.log("${routeLabel(route)} works again")
        }
    }

    /** How the log names a route: the proxy's label, never its password. */
    private fun routeLabel(route: String): String {
        if (route == BotCheckCookies.routeOf(null)) return "the phone's own connection"
        val proxy = Proxies.parseList(prefs.proxies).proxies.firstOrNull { BotCheckCookies.routeOf(it) == route }
        return "proxy ${proxy?.label ?: "?"}"
    }

    /**
     * Ends a login's hold on its route. [cookies] are the bot-check cookies to keep
     * for the route's next login; none means the route starts as a fresh visitor.
     */
    private fun finishRoute(route: String, cookies: List<Pair<String, String>>) {
        // Another login may still be running on the same route.
        if (active.values.none { it.route == route }) {
            prefs.loginsInProgress = prefs.loginsInProgress - route
        }
        val jars = BotCheckCookies.loadJars(prefs.cookieJars)
        if (cookies.isEmpty()) jars.remove(route) else jars[route] = cookies
        prefs.cookieJars = BotCheckCookies.dumpJars(jars)
    }

    override fun onSlotChallenge(slot: Int, jobId: String) {
        val running = active[jobId] ?: return
        running.challenge = true
        publishChallenges()
        WorkerState.log("job ${Protocol.shortId(jobId)} ${running.job.username} — challenge after ${formatElapsed(running.startedAt)}")
        try {
            webSocket?.send(Protocol.serializeChallenge(jobId))
        } catch (_: Exception) {
        }
        postChallengeNotification(slot, running.job.username)
    }

    private fun clearChallenge(job: ActiveJob) {
        if (!job.challenge) return
        notificationManager.cancel(CHALLENGE_NOTIFICATION_ID + job.slot.index)
        publishChallenges()
    }

    /** Tells the app's screen which slots wait for a captcha. */
    private fun publishChallenges() {
        WorkerState.updateChallengeSlots(active.values.filter { it.challenge }.map { it.slot.index })
    }

    private fun cancelJob(id: String, status: String) {
        val running = active.remove(id)
        if (running != null) {
            running.slot.cancel(id)
            finishRoute(running.route, emptyList())
            clearChallenge(running)
            val last = if (!running.lastState.isNullOrBlank()) " (last page: ${running.lastState})" else ""
            WorkerState.log("job ${Protocol.shortId(id)} ${running.job.username} -> $status in ${formatElapsed(running.startedAt)} (server cancelled)$last")
            pumpQueue()
            return
        }

        val iterator = jobQueue.iterator()
        while (iterator.hasNext()) {
            val queued = iterator.next()
            if (queued.id == id) {
                iterator.remove()
                WorkerState.log("job ${Protocol.shortId(id)} ${queued.username} -> $status (removed from queue)")
                updateJobState()
                return
            }
        }
    }

    /** Stops every login without a result and lets the slot processes go. */
    private fun cancelAllJobs() {
        mainHandler.removeCallbacks(releaseSlotsRunnable)
        mainHandler.removeCallbacks(pumpRunnable)
        val stopped = active.values.toList()
        active.clear()
        for (running in stopped) {
            running.slot.cancel(running.job.id)
            finishRoute(running.route, emptyList())
            notificationManager.cancel(CHALLENGE_NOTIFICATION_ID + running.slot.index)
        }
        jobQueue.clear()
        slots.forEach { it.release() }
        WorkerState.updateChallengeSlots(emptyList())
        releaseWakeLock()
    }

    private fun sendResultPayload(payload: String) {
        val ws = webSocket
        if (ws != null && ws.send(payload)) {
            return
        }
        pendingResults.addLast(payload)
    }

    private fun flushPendingResults() {
        val ws = webSocket ?: return
        while (pendingResults.isNotEmpty()) {
            val payload = pendingResults.first()
            if (ws.send(payload)) {
                pendingResults.removeFirst()
            } else {
                break
            }
        }
    }

    private fun acquireWakeLock(timeoutMs: Long = WAKELOCK_TIMEOUT_MS) {
        try {
            // Not reference counted: each new login just pushes the timeout out.
            wakeLock?.acquire(timeoutMs)
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            val wl = wakeLock ?: return
            if (wl.isHeld) {
                wl.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun updateJobState() {
        val label = active.values
            .joinToString(", ") { "${it.job.username} (${Protocol.shortId(it.job.id)})" }
            .ifEmpty { null }
        WorkerState.updateJobs(label, jobQueue.size)
    }

    private fun currentNotificationSummary(): String {
        if (active.isEmpty()) return "Connected — waiting for jobs"
        val names = active.values.joinToString(", ") { it.job.username }
        return if (jobQueue.isNotEmpty()) "Running: $names (+${jobQueue.size} queued)" else "Running: $names"
    }

    private fun createNotificationChannels() {
        val statusChannel = NotificationChannel(
            CHANNEL_STATUS,
            "Worker Status",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Persistent status of the Poliswag Passport worker"
        }
        val challengeChannel = NotificationChannel(
            CHANNEL_CHALLENGE,
            "PTC Challenges",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alerts when a PTC login needs manual captcha solving"
        }
        notificationManager.createNotificationChannel(statusChannel)
        notificationManager.createNotificationChannel(challengeChannel)
    }

    private fun buildStatusNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pendingIntent)
            .build()
    }

    private fun updateStatusNotification(text: String) {
        if (isStopping || replaced) return
        notificationManager.notify(STATUS_NOTIFICATION_ID, buildStatusNotification(text))
    }

    /** One notification per slot: it opens the captcha screen in that slot's process. */
    private fun postChallengeNotification(slot: Int, username: String) {
        val challengeIntent = Intent(this, ChallengeScreens.forSlot(slot)).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            1 + slot,
            challengeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_CHALLENGE)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("PTC challenge needs attention")
            .setContentText("Tap to solve captcha for $username")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setAutoCancel(false)
            .setContentIntent(pendingIntent)
            .build()
        notificationManager.notify(CHALLENGE_NOTIFICATION_ID + slot, notification)
    }

    private fun formatElapsed(startedAt: Long): String {
        val seconds = maxOf(0L, (System.currentTimeMillis() - startedAt) / 1000L)
        return if (seconds < 60L) "${seconds}s" else "${seconds / 60L}m ${seconds % 60L}s"
    }

    companion object {
        const val ACTION_START = "com.poliswag.passport.ACTION_START"
        const val ACTION_STOP = "com.poliswag.passport.ACTION_STOP"

        private const val CHANNEL_STATUS = "worker_status"
        private const val CHANNEL_CHALLENGE = "challenge_alerts"
        private const val STATUS_NOTIFICATION_ID = 1001
        private const val CHALLENGE_NOTIFICATION_ID = 1002 // plus the slot number

        private const val INITIAL_BACKOFF_MS = 2_000L
        private const val MAX_BACKOFF_MS = 30_000L
        private const val WAKELOCK_TIMEOUT_MS = 11L * 60L * 1000L
        private const val SLOT_IDLE_RELEASE_MS = 60_000L
    }
}
