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
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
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
    private val queueTimers = HashMap<String, Runnable>()

    /** A login that is running now, and where. */
    private class ActiveJob(
        val job: IncomingMessage.Job,
        val slot: LoginSlot,
        /** Safe to show: the proxy's rule, or DIRECT (see Proxies.routeOf). */
        val route: String,
        /** The key for per-exit state; never shown (see Proxies.routeKey). */
        val routeKey: String,
        val rotating: Boolean,
        val startedAt: Long
    ) {
        var lastState: String? = null
        var challenge = false
    }

    private val slots = mutableListOf<LoginSlot>()
    private val active = LinkedHashMap<String, ActiveJob>() // by job ID

    /** Routes resting after a failure, until this time (elapsedRealtime), by route key. */
    private val coolUntilByRoute = HashMap<String, Long>()
    private val routeChallengeStrikes = HashMap<String, MutableList<Long>>()

    private val reconnectRunnable = Runnable { connectWebSocket() }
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
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PoliswagPTCAuth:JobWakeLock").apply {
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
        if (!BuildConfig.DEBUG && !SigningCheck.check(this)) {
            WorkerState.log("release signature check failed: this APK was modified or signed with another key")
            WorkerState.updateConnection(ConnectionStatus.DISCONNECTED, "signature check failed", running = false)
            stopSelf()
            return START_NOT_STICKY
        }
        prefs.autoStart = true // start again after a reboot, until the user presses Stop
        prepareSlots()
        logWebViewState()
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
            Protocol.buildWebSocketUrl(helperUrl, workerId, "android")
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
                    try {
                        webSocket.send(Protocol.serializeCapabilities(webViewEngineLabel(), prefs.manualLogin))
                    } catch (_: Exception) {
                    }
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
            is IncomingMessage.Proxies -> {
                if (msg.text.trim() != prefs.proxies) {
                    prefs.proxies = msg.text
                    val list = Proxies.parseList(prefs.proxies)
                    val own = if (list.routes.contains(null)) " + the phone's own connection" else ""
                    val none = if (list.routes.isEmpty()) "; no route, so logins are refused" else ""
                    WorkerState.log("proxy list from the helper: ${list.proxies.size} proxies$own$none")
                    list.errors.forEach { WorkerState.log("proxy list from the helper: $it") }
                    pumpQueue()
                }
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
        prefs.clearLegacyKeys()
        val list = Proxies.parseList(prefs.proxies)
        val count = Parallel.slots(prefs.parallelLogins, Build.VERSION.SDK_INT)
        slots.add(LocalSlot(this, this))
        for (index in 1 until count) slots.add(RemoteSlot(this, index, this))
        if (count > 1) {
            val choices = list.routes
            val routes = when {
                choices.isEmpty() -> "no route, so logins are refused until the list has a valid proxy"
                choices == listOf<ProxyEntry?>(null) -> "the phone's own IP"
                choices.contains(null) -> "${choices.size} routes in turn, one of them the phone's own IP"
                else -> "${choices.size} routes in turn"
            }
            WorkerState.log("running up to $count logins at once, through $routes")
        }
        val memory = Parallel.memory(count, DeviceMemory.freeMb(this), prefs.loginMemorySamples)
        if (memory.tooMuch) WorkerState.log("warning: ${memory.describe()}")
        coolUntilByRoute.clear()
        routeChallengeStrikes.clear()
    }

    private fun enqueueJob(job: IncomingMessage.Job) {
        val check = UrlUtils.validateJobUrl(job.url)
        if (!check.ok) {
            sendResultPayload(Protocol.serializeResult(job.id, Protocol.STATUS_ERROR))
            WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username.ifEmpty { "unknown" }} -> ERROR (${check.reason})")
            return
        }
        jobQueue.addLast(job)
        armQueueTimer(job)
        pumpQueue()
        val position = jobQueue.indexOfFirst { it.id == job.id }
        if (position >= 0) {
            WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username} queued (position ${position + 1})")
        }
    }

    /**
     * A job that waits in the queue still counts against the helper's timeout.
     * Expire it locally instead of starting a login that the helper already gave up on.
     */
    private fun armQueueTimer(job: IncomingMessage.Job) {
        clearQueueTimer(job.id)
        val wait = (job.timeoutMs - 1_500L).coerceIn(1_000L, 300_000L)
        val runnable = Runnable {
            queueTimers.remove(job.id)
            val iterator = jobQueue.iterator()
            while (iterator.hasNext()) {
                val queued = iterator.next()
                if (queued.id != job.id) continue
                iterator.remove()
                sendResultPayload(
                    Protocol.serializeResult(
                        job.id, Protocol.STATUS_ERROR,
                        reason = "local queue timeout", category = "local_timeout"
                    )
                )
                WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username} -> ERROR (waited too long in queue)")
                updateJobState()
                updateStatusNotification(currentNotificationSummary())
                return@Runnable
            }
        }
        queueTimers[job.id] = runnable
        mainHandler.postDelayed(runnable, wait)
    }

    private fun clearQueueTimer(jobId: String) {
        queueTimers.remove(jobId)?.let { mainHandler.removeCallbacks(it) }
    }

    /**
     * Starts waiting logins while there is a free slot, each on the next route (a
     * proxy, or the direct connection) that is not resting. Dragonite sets the pace.
     */
    private fun pumpQueue() {
        if (isStopping || replaced) return
        val list = Proxies.parseList(prefs.proxies)
        // null is the direct connection: only with blank text or a LOCAL line.
        val choices: List<ProxyEntry?> = list.routes
        val routes = choices.map { Proxies.routeKey(it) }
        // With no route, or with every route resting, a waiting login would sit for up to
        // the whole rest, long past the caller's patience. Answer at once so it can try
        // again later.
        if (choices.isEmpty()) {
            refuseQueue("the proxy list has no valid proxy")
        } else if (Parallel.allResting(routes, coolUntilByRoute, SystemClock.elapsedRealtime())) {
            refuseQueue("every proxy is resting after a failure")
        }
        while (jobQueue.isNotEmpty()) {
            val slot = slots.firstOrNull { s -> active.values.none { it.slot === s } } ?: break
            val index = Parallel.pick(routes, prefs.proxyIndex, SystemClock.elapsedRealtime(), coolUntilByRoute)
            if (index < 0) break
            prefs.proxyIndex = (index + 1) % routes.size
            startJob(slot, jobQueue.removeFirst(), choices[index])
        }
        if (active.isEmpty()) {
            if (jobQueue.isEmpty()) releaseWakeLock()
            mainHandler.removeCallbacks(releaseSlotsRunnable)
            mainHandler.postDelayed(releaseSlotsRunnable, SLOT_IDLE_RELEASE_MS)
        }
        updateJobState()
        updateStatusNotification(currentNotificationSummary())
    }

    /** Answers every waiting login with the same error: no route can take it now. */
    private fun refuseQueue(reason: String) {
        while (jobQueue.isNotEmpty()) {
            val job = jobQueue.removeFirst()
            clearQueueTimer(job.id)
            sendResultPayload(Protocol.serializeResult(
                job.id, Protocol.STATUS_ERROR, reason = reason, category = "proxy"
            ))
            WorkerState.log("job ${Protocol.shortId(job.id)} ${job.username} -> ERROR ($reason)")
        }
    }

    private fun startJob(slot: LoginSlot, job: IncomingMessage.Job, proxy: ProxyEntry?) {
        mainHandler.removeCallbacks(releaseSlotsRunnable)
        clearQueueTimer(job.id)
        acquireWakeLock()
        val route = Proxies.routeOf(proxy)
        // The key comes from the proxy before {session} is replaced, as in pumpQueue.
        val routeKey = Proxies.routeKey(proxy)
        val resolvedProxy = proxy?.let { Proxies.resolveSession(it, prefs.workerId, route) }
        val via = if (proxy != null) " via proxy ${proxy.label}" else ""
        WorkerState.log("job ${Protocol.shortId(job.id)} for ${job.username} — starting$via")

        active[job.id] = ActiveJob(job, slot, route, routeKey, resolvedProxy?.rotating == true, System.currentTimeMillis())
        slot.start(job, resolvedProxy)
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
        noteRouteOutcome(finished, result)
        clearChallenge(finished)
        // The main process sees every slot's result, local and remote: count it where it
        // lands, not in each slot.
        WorkerState.updateTally(prefs.tally.recordResult(result.status == Protocol.STATUS_SUCCESS))

        val payload = Protocol.serializeResult(
            id = result.jobId,
            status = result.status,
            loginCode = if (result.status == Protocol.STATUS_SUCCESS) result.loginCode else null,
            reason = result.reason,
            category = Protocol.outcomeCategory(result.status, result.reason, result.routeFailed),
            routeFailed = result.routeFailed,
            engine = result.engine,
            route = finished.route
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
    private fun noteRouteOutcome(job: ActiveJob, result: JobResult) {
        val key = job.routeKey
        val now = SystemClock.elapsedRealtime()
        if (result.challenged) {
            val recent = (routeChallengeStrikes[key] ?: mutableListOf())
                .filter { now - it < CHALLENGE_STRIKE_WINDOW_MS }
                .toMutableList()
            recent.add(now)
            routeChallengeStrikes[key] = recent
            if (recent.size >= CHALLENGE_STRIKE_COUNT && !job.rotating) {
                val until = now + CHALLENGE_COOLDOWN_MS
                if ((coolUntilByRoute[key] ?: 0L) < until) coolUntilByRoute[key] = until
                WorkerState.log(
                    "${routeLabel(key)} had ${recent.size} challenges recently; "
                        + "resting it for ${CHALLENGE_COOLDOWN_MS / 60_000} min"
                )
            }
        } else if (result.status == Protocol.STATUS_SUCCESS) {
            routeChallengeStrikes.remove(key)
        }
        if (result.routeFailed) {
            // The next login gets a new IP: a rest would only stop the logins.
            if (job.rotating) return
            val minutes = prefs.proxyCooldownMinutes
            if (minutes <= 0) return
            coolUntilByRoute[key] = SystemClock.elapsedRealtime() + minutes * 60_000L
            WorkerState.log("${routeLabel(key)} failed; resting it for $minutes min")
        } else if (result.status == Protocol.STATUS_SUCCESS && coolUntilByRoute.remove(key) != null) {
            WorkerState.log("${routeLabel(key)} works again")
        }
    }

    /** How the log names a route: the proxy's label, never its key or password. */
    private fun routeLabel(routeKey: String): String {
        if (routeKey == Proxies.DIRECT) return "the phone's own connection"
        val proxy = Proxies.parseList(prefs.proxies).proxies.firstOrNull { Proxies.routeKey(it) == routeKey }
        return "proxy ${proxy?.label ?: "?"}"
    }

    override fun onSlotChallenge(slot: Int, jobId: String, manual: Boolean) {
        val running = active[jobId] ?: return
        running.challenge = true
        publishChallenges()
        if (manual) {
            WorkerState.log("job ${Protocol.shortId(jobId)} ${running.job.username} — manual login needed after ${formatElapsed(running.startedAt)}")
        } else {
            WorkerState.updateTally(prefs.tally.recordChallenge())
            WorkerState.log("job ${Protocol.shortId(jobId)} ${running.job.username} — challenge after ${formatElapsed(running.startedAt)}")
            try {
                webSocket?.send(Protocol.serializeChallenge(jobId))
            } catch (_: Exception) {
            }
        }
        postChallengeNotification(slot, running.job.username, manual)
        openChallengeScreen(slot, jobId)
    }

    private fun logWebViewState() {
        try {
            val pkg = WebViewCompat.getCurrentWebViewPackage(this)
            val name = "${pkg?.packageName ?: "unknown"} ${pkg?.versionName ?: ""}".trim()
            val missing = buildList {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) add("message listener")
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) add("document-start script")
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) add("Client Hints metadata")
                if (activeProxyFeatureMissing()) add("proxy override")
            }
            if (missing.isEmpty()) {
                WorkerState.log("Android System WebView: $name")
            } else {
                WorkerState.log(
                    "Android System WebView: $name — old WebView, update it from the Play Store "
                        + "(missing: ${missing.joinToString(", ")})"
                )
            }
        } catch (_: Exception) {
        }
    }

    private fun activeProxyFeatureMissing(): Boolean =
        Proxies.parseList(prefs.proxies).proxies.isNotEmpty() &&
            !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)

    private fun webViewEngineLabel(): String = try {
        val pkg = WebViewCompat.getCurrentWebViewPackage(this)
        "android-webview ${pkg?.versionName ?: "unknown"}"
    } catch (_: Exception) {
        "android-webview unknown"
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
        clearQueueTimer(id)
        val running = active.remove(id)
        if (running != null) {
            running.slot.cancel(id)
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
        for (jobId in queueTimers.keys.toList()) clearQueueTimer(jobId)
        val stopped = active.values.toList()
        active.clear()
        for (running in stopped) {
            running.slot.cancel(running.job.id)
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
            description = "Persistent status of the PoliswagPTCAuth worker"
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
            .setColor(Ui.ACCENT)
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

    /** The captcha screen that lives in the same process as [slot]. */
    private fun challengeScreenIntent(slot: Int): Intent =
        Intent(this, ChallengeScreens.forSlot(slot)).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }

    /**
     * Opens the captcha screen the moment a challenge arrives, instead of waiting for the
     * notification to be noticed: the person is on a clock. A background activity start
     * needs the "display over other apps" permission this app already asks for; when
     * Android refuses, the log says so and the notification is still the way in.
     */
    private fun openChallengeScreen(slot: Int, jobId: String) {
        try {
            startActivity(challengeScreenIntent(slot))
        } catch (_: Exception) {
            WorkerState.log(
                "job ${Protocol.shortId(jobId)} — could not open the captcha screen; tap the notification"
            )
        }
    }

    /** One notification per slot: a fallback way into the captcha/login screen. */
    private fun postChallengeNotification(slot: Int, username: String, manual: Boolean) {
        val pendingIntent = PendingIntent.getActivity(
            this,
            1 + slot,
            challengeScreenIntent(slot),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_CHALLENGE)
            .setSmallIcon(R.drawable.ic_notification)
            // The same urgent tone the captcha screen uses, so the notification and the
            // screen it opens read as one thing.
            .setColor(Ui.URGENT)
            .setContentTitle(if (manual) "PTC login needs attention" else "PTC challenge needs attention")
            .setContentText(if (manual) "Tap to sign in to PTC for $username" else "Tap to solve captcha for $username")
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
        private const val CHALLENGE_STRIKE_COUNT = 2
        private const val CHALLENGE_STRIKE_WINDOW_MS = 10 * 60_000L
        private const val CHALLENGE_COOLDOWN_MS = 2 * 60_000L
    }
}
