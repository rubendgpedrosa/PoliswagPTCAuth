package com.poliswag.passport

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebViewDatabase
import android.widget.FrameLayout
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.JavaScriptExecutionWorld
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.security.SecureRandom
import java.util.Random

/** How one login ended. */
data class JobResult(
    val jobId: String,
    val status: String,
    val loginCode: String?,
    val reason: String?,
    val lastState: String?,
    /** Memory of the process that ran the login, at its end, in MB. 0 when not measured. */
    val memoryMb: Int = 0,
    /** The proxy (or the phone's own connection) failed, not the login: rest that route. */
    val routeFailed: Boolean = false,
    /** Browser engine label for helper statistics, e.g. "android-webview 130.0…". */
    val engine: String = "",
    /** The page showed a captcha challenge (not manual login). */
    val challenged: Boolean = false
)

class WebViewJobRunner(
    context: Context,
    val job: IncomingMessage.Job,
    private val proxy: ProxyEntry?,
    /** Put back the Imperva cookies of the last good login on this route (see ImpervaCookies). */
    private val reuseImpervaCookies: Boolean = false,
    /** Leave the login form to a person, as the extension's manual login does. */
    private val manualLogin: Boolean = false,
    /** Opt-in: show the background overlay full screen instead of a clipped 1x1 window. */
    private val fullScreenLoginWindow: Boolean = false,
    /** Opt-in: keep WebView page storage/cache between logins (single-account use). */
    private val persistentProfile: Boolean = false,
    private val onResult: (result: JobResult) -> Unit,
    private val onChallenge: (jobId: String, session: ChallengeSession) -> Unit,
    private val onStateChange: (jobId: String, state: String) -> Unit,
    private val onLog: (message: String) -> Unit
) {
    private val appContext = context.applicationContext
    private val contextWrapper = MutableContextWrapper(appContext)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val random = Random()
    private val bridgeName = newBridgeName()

    private var webView: WebView? = null
    private var overlayHost: FrameLayout? = null
    private var pageWidth = 1080
    private var pageHeight = 1920
    private var finished = false
    private var challengeReported = false
    private var proxyAuthTries = 0
    private var hCaptchaSeen = false
    private var fallbackInjected = false
    private var fingerprintLogged = false
    private var lastReplyProxy: JavaScriptReplyProxy? = null
    private var pendingNoteChallenge = false
    private var configuredMetadata: UserAgentMetadata? = null
    private var requestHeadersLogged = false
    private var mainFrameHeaders: Map<String, String> = emptyMap()
    private var engineLabel = "android-webview"
    private var impervaStorageToken: String? = null
    private var restoredImpervaState: ImpervaCookies.State? = null
    private var impervaReloadScheduled = false
    private var impervaReloaded = false
    private var expectedTimezone = ""
    private var expectedLocale = ""

    /** The key for the Imperva cookies of this exit; never shown (see Proxies.routeKey). */
    private val routeKey = Proxies.routeKey(proxy)
    private val impervaKey = Proxies.stateKey(proxy)
    var lastState: String? = null
        private set

    private val localTimeoutMs: Long = (job.timeoutMs - 1_000L).coerceIn(5_000L, 300_000L)

    private val timeoutRunnable = Runnable {
        finishWithResult(Protocol.STATUS_ERROR, null, "local ${localTimeoutMs / 1000}s timeout")
    }

    // A bot-check page that loads no hCaptcha has nothing to solve: Imperva shows it when its
    // cookie comes back wrong, for example through a proxy that changes IP on each request.
    private val noCaptchaRunnable = Runnable {
        if (hCaptchaSeen) return@Runnable
        finishWithResult(
            Protocol.STATUS_ERROR, null,
            "bot-check page with no captcha (PTC refused its own cookie; a proxy that changes IP on each request causes this)",
            routeFailed = true
        )
    }

    fun start() {
        val p = proxy
        if (p == null || p.rotating) {
            mainHandler.post { startOnMain(null) }
        } else {
            Thread {
                val profile = ProxyProfileLookup.fetch(p)
                mainHandler.post {
                    if (!finished) startOnMain(profile)
                }
            }.start()
        }
    }

    fun cancel() {
        mainHandler.post {
            if (finished) return@post
            finished = true
            cleanupWebView()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun startOnMain(profile: ProxyProfile?) {
        if (finished) return
        // The page script reports back through a web message listener. Without it the
        // job could never finish, so fail now instead of hanging until the timeout.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            finishWithResult(Protocol.STATUS_ERROR, null, "Android System WebView is too old; update it from the Play Store")
            return
        }
        // A proxy that cannot be applied must fail the job. Logging in without it would
        // show PTC this device's own IP.
        if (proxy != null && !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            finishWithResult(Protocol.STATUS_ERROR, null, "this Android System WebView cannot use a proxy; update it or clear the proxy list")
            return
        }

        if (proxy != null) {
            if (proxy.rotating) {
                onLog("job ${Protocol.shortId(job.id)} — rotating proxy: exit lookup skipped; WebRTC stays relay-only")
            } else if (profile != null) {
                onLog("job ${Protocol.shortId(job.id)} — proxy exit ${profile.exitIp} (${profile.timezone})")
            } else if (proxy.timezone.isNotBlank()) {
                onLog("job ${Protocol.shortId(job.id)} — proxy exit check failed; using timezone ${proxy.timezone}")
            } else {
                onLog("job ${Protocol.shortId(job.id)} — proxy exit check failed; timezone/WebRTC alignment skipped")
            }
        }
        val proxyConfigJson = proxy?.let { p ->
            val timezone = p.timezone.ifEmpty { profile?.timezone.orEmpty() }
            val locale = p.locale.ifEmpty { profile?.locale.orEmpty() }
            val exitIp = profile?.exitIp.orEmpty()
            if (timezone.isEmpty() && exitIp.isEmpty() && locale.isEmpty()) {
                null
            } else {
                try {
                    JSONObject()
                        .put("timezone", timezone)
                        .put("exitIp", exitIp)
                        .put("locale", locale)
                        .toString()
                } catch (_: Exception) {
                    null
                }
            }
        }
        expectedTimezone = proxy?.timezone.orEmpty().ifEmpty { profile?.timezone.orEmpty() }
        expectedLocale = proxy?.locale.orEmpty().ifEmpty { profile?.locale.orEmpty() }
        val reuseState = reuseImpervaCookies && proxy?.rotating != true
        val impervaState = if (reuseState) {
            ImpervaCookies.takeState(impervaKey)
        } else {
            ImpervaCookies.State(emptyList(), null)
        }
        restoredImpervaState = impervaState
        if (impervaState.cookies.isNotEmpty() || !impervaState.storageToken.isNullOrEmpty()) {
            val storageNote = if (!impervaState.storageToken.isNullOrEmpty()) " and reese84 storage" else ""
            onLog("job ${Protocol.shortId(job.id)} — reusing ${impervaState.cookies.size} Imperva cookies$storageNote for this route")
        }
        val combinedScript = try {
            PageScriptBuilder.loadCombinedScript(
                appContext,
                bridgeName,
                manualLogin,
                proxyConfigJson,
                impervaState.storageToken
            )
        } catch (e: Exception) {
            finishWithResult(Protocol.STATUS_ERROR, null, "failed to load page script: ${e.message}")
            return
        }

        val wv = try {
            WebView(contextWrapper)
        } catch (e: Exception) {
            finishWithResult(Protocol.STATUS_ERROR, null, "failed to create WebView: ${e.message}")
            return
        }
        webView = wv
        // The app usually sits behind another app (the game) with this WebView off
        // screen. Keep its renderer at full priority so Android does not slow or kill it.
        wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        // Give the page a phone-sized viewport so responsive pages render properly.
        val dm = appContext.resources.displayMetrics
        pageWidth = if (dm.widthPixels > 0) dm.widthPixels else 1080
        pageHeight = if (dm.heightPixels > 0) dm.heightPixels else 1920
        if (fullScreenLoginWindow) {
            if (Settings.canDrawOverlays(appContext)) {
                onLog("job ${Protocol.shortId(job.id)} — full-screen login window on (non-focusable overlay)")
            } else {
                onLog("job ${Protocol.shortId(job.id)} — full-screen login window needs \"Display over other apps\"; using the in-memory layout")
            }
        }
        placeOffScreen(wv)

        val settings = wv.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        val spoof = WebViewSpoof.apply(settings) { warning ->
            onLog("job ${Protocol.shortId(job.id)} — warning: $warning")
        }
        val brand = spoof.brand
        configuredMetadata = spoof.metadata
        // Bot-check trouble on one device often comes from its WebView: name it in the log.
        val engine = WebViewCompat.getCurrentWebViewPackage(appContext)
        engineLabel = buildString {
            append("android-webview ")
            append(engine?.versionName ?: "unknown")
        }
        onLog(
            "job ${Protocol.shortId(job.id)} — WebView ${engine?.packageName ?: "unknown"} ${engine?.versionName ?: ""}, "
                + "brand: $brand, UA: ${settings.userAgentString}"
        )

        val allowedOrigins = setOf(ALLOWED_ORIGIN)
        WebViewCompat.addWebMessageListener(
            wv,
            bridgeName,
            allowedOrigins
        ) { view, message, _, isMainFrame, replyProxy ->
            if (!isMainFrame) return@addWebMessageListener
            val raw = message.data ?: return@addWebMessageListener
            val msg = try {
                JSONObject(raw)
            } catch (_: Exception) {
                return@addWebMessageListener
            }
            lastReplyProxy = replyProxy
            if (pendingNoteChallenge) {
                pendingNoteChallenge = false
                sendNoteChallenge(replyProxy)
            }
            val type = msg.optString("type", "")
            if (finished || view !== webView) {
                if (type == "need-credentials") {
                    replyProxy.postMessage(
                        JSONObject()
                            .put("type", "credentials")
                            .put("job", false)
                            .toString()
                    )
                } else if (type == "native") {
                    replyNative(replyProxy, msg.optString("id", ""), false)
                }
                return@addWebMessageListener
            }
            when (type) {
                "need-credentials" -> {
                    replyProxy.postMessage(
                        JSONObject()
                            .put("type", "credentials")
                            .put("job", true)
                            .put("username", job.username)
                            .put("password", job.password)
                            .toString()
                    )
                }
                "native" -> handleNativeRequest(view, msg, replyProxy)
                "fingerprint" -> handleFingerprint(msg)
                "storage-state" -> {
                    val token = msg.optString("reese84", "")
                    if (token.isNotEmpty()) impervaStorageToken = token
                }
                "imperva-js-check" -> {
                    val code = msg.optString("code", "15")
                    val reason = msg.optString("reason", "general bot protection")
                    when {
                        impervaReloaded -> finishWithResult(
                            Protocol.STATUS_ERROR,
                            null,
                            "blocked by Imperva (Error $code: $reason)",
                            routeFailed = true
                        )
                        impervaReloadScheduled -> {}
                        else -> {
                            impervaReloadScheduled = true
                            onLog("job ${Protocol.shortId(job.id)} — Error 15 page; waiting for Imperva JS check before reload")
                            mainHandler.postDelayed({
                                if (finished || webView !== view) return@postDelayed
                                impervaReloaded = true
                                onLog("job ${Protocol.shortId(job.id)} — reloading after Imperva JS check")
                                view.reload()
                            }, 2500L)
                        }
                    }
                }
                "state" -> {
                    val state = msg.optString("state", "")
                    if (state.isNotEmpty()) {
                        lastState = state
                        if (state != "challenge") mainHandler.removeCallbacks(noCaptchaRunnable)
                        onStateChange(job.id, state)
                    }
                }
                // Call a person only when there is a captcha to solve (see noCaptchaRunnable).
                // Manual login uses the same screen without counting as a captcha challenge.
                "challenge" -> {
                    val manual = msg.optBoolean("manual", false)
                    when {
                        manual -> reportChallenge(wv, manual = true)
                        hCaptchaSeen -> reportChallenge(wv, manual = false)
                        else -> {
                            mainHandler.removeCallbacks(noCaptchaRunnable)
                            mainHandler.postDelayed(noCaptchaRunnable, NO_CAPTCHA_WAIT_MS)
                        }
                    }
                }
                "result" -> {
                    val status = msg.optString("status", Protocol.STATUS_ERROR)
                    val loginCode = msg.optString("login_code", "").ifEmpty { null }
                    val routeFailed = msg.optBoolean("route_failed", false)
                    val reason = msg.optString("reason", "").ifEmpty { null }
                    val diagnostics = msg.optString("diagnostics", "")
                    if (diagnostics.isNotEmpty()) {
                        onLog("job ${Protocol.shortId(job.id)} — page summary: $diagnostics")
                    }
                    finishWithResult(status, loginCode, reason, routeFailed)
                }
            }
        }

        var useDocumentStart = false
        if (WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) {
            try {
                val pageWorld = WebViewCompat.getExecutionWorld(wv, JavaScriptExecutionWorld.PAGE_WORLD_NAME)
                WebViewCompat.addJavaScriptOnEvent(
                    wv,
                    combinedScript,
                    WebViewCompat.INJECTION_EVENT_DOCUMENT_START,
                    allowedOrigins,
                    pageWorld
                )
                useDocumentStart = true
            } catch (_: Exception) {
                useDocumentStart = false
            }
        }
        if (!useDocumentStart && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(wv, combinedScript, allowedOrigins)
                useDocumentStart = true
            } catch (_: Exception) {
                useDocumentStart = false
            }
        }

        wv.webChromeClient = object : android.webkit.WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage?): Boolean {
                val m = consoleMessage ?: return false
                // Known noise that shows on good logins too: the CSP inline-handler error,
                // React hydration #418/#423 and the bot check script's bare "Error".
                val msg = m.message()
                if (msg.contains("script-src-attr") || msg.contains("React error #41") ||
                    msg.contains("React error #423") || msg == "Error") return true
                // Keep the query names, drop the values: login_challenge alone is about 2 KB a line.
                val src = m.sourceId().let { u ->
                    if ('?' !in u) u
                    else u.substringBefore('?') + "?" + u.substringAfter('?').split('&')
                        .joinToString("&") { it.substringBefore('=') + "=..." }
                }
                onLog("page console $src:${m.lineNumber()} [${m.messageLevel()}]: $msg")
                return true
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url?.toString() ?: return false
                val code = UrlUtils.extractLoginCodeFromRedirectUrl(url)
                if (code != null) {
                    onLog("job ${Protocol.shortId(job.id)} — captured login code from redirect")
                    finishWithResult(Protocol.STATUS_SUCCESS, code, null)
                    return true
                }
                if (url.startsWith("pokemongo://", ignoreCase = true)) {
                    return true
                }
                return false
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                // PTC's hCaptcha frame: the one bot check the page script cannot see, because
                // it renders inside Imperva's iframe. Nothing is rewritten here; the request
                // only tells this job that a person is needed while the timeout still runs.
                if (UrlUtils.isHCaptchaRequest(request.url?.toString())) {
                    mainHandler.post {
                        if (finished || webView !== view) return@post
                        hCaptchaSeen = true
                        mainHandler.removeCallbacks(noCaptchaRunnable)
                        if (challengeReported) return@post
                        onLog("job ${Protocol.shortId(job.id)} — hCaptcha on screen, waiting for a person")
                        // The page cannot see the frame either, so it would count as stuck and
                        // fail the login at its own timeout; tell it to stop that timer.
                        noteChallengeOnPage()
                        reportChallenge(view, manual = false)
                    }
                }
                // Log the main-frame request's UA / Client Hints once, to confirm the page
                // and the wire agree with what presentAsChrome configured.
                if (request.isForMainFrame && !requestHeadersLogged && UrlUtils.isLoginHost(request.url?.toString())) {
                    val headers = request.requestHeaders.orEmpty()
                    val picked = headers.entries
                        .filter { entry ->
                            val name = entry.key.lowercase()
                            name == "user-agent" || name == "accept-language" || name == "accept" ||
                                name.startsWith("sec-ch-ua") || name.startsWith("sec-fetch-") ||
                                name == "upgrade-insecure-requests"
                        }
                        .associate { it.key.lowercase() to it.value }
                    if (picked.isNotEmpty()) {
                        requestHeadersLogged = true
                        mainHandler.post {
                            mainFrameHeaders = picked
                            onLog("job ${Protocol.shortId(job.id)} — main frame headers: $picked")
                        }
                    }
                }
                return null
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                fallbackInjected = false
                val code = UrlUtils.extractLoginCodeFromRedirectUrl(url)
                if (code != null) {
                    view.stopLoading()
                    onLog("job ${Protocol.shortId(job.id)} — captured login code from redirect")
                    finishWithResult(Protocol.STATUS_SUCCESS, code, null)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!useDocumentStart && !finished && !fallbackInjected && UrlUtils.validateJobUrl(url).ok) {
                    fallbackInjected = true
                    view.evaluateJavascript(combinedScript, null)
                }
            }

            // A proxy asking for its username and password. Any other login prompt
            // (a website's own) is refused.
            override fun onReceivedHttpAuthRequest(
                view: WebView,
                handler: HttpAuthHandler,
                host: String?,
                realm: String?
            ) {
                val p = proxy
                if (p != null && p.hasCredentials && host.equals(p.host, ignoreCase = true) && proxyAuthTries < 2) {
                    proxyAuthTries += 1
                    handler.proceed(p.username, p.password)
                    return
                }
                handler.cancel()
                if (p != null && host.equals(p.host, ignoreCase = true)) {
                    finishWithResult(Protocol.STATUS_ERROR, null, "proxy ${p.label} refused the username/password", routeFailed = true)
                }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                if (finished || !request.isForMainFrame) return
                val url = request.url?.toString() ?: ""
                if (url.startsWith("pokemongo://", ignoreCase = true)) return
                finishWithResult(
                    Protocol.STATUS_ERROR,
                    null,
                    "page load error (${error.errorCode}: ${error.description})",
                    routeFailed = UrlUtils.isRouteFailureError(error.errorCode)
                )
            }

            override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) {
                // The Error 15 page answered a form POST: the reload loads nothing, so end
                // the login here instead of at the local timeout.
                dontResend.sendToTarget()
                finishWithResult(Protocol.STATUS_ERROR, null, "blocked by Imperva after the form was sent", routeFailed = true)
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse
            ) {
                // A main-frame 403/429/503 from the login site is the bot check refusing
                // this route. End the login at once: the page would only submit again and
                // hurt the IP more. Errors on other hosts say nothing about this route.
                if (finished || !request.isForMainFrame) return
                if (!UrlUtils.isLoginHost(request.url?.toString())) return
                val code = errorResponse.statusCode
                if (code == 403 || code == 429 || code == 503) {
                    // The refusal's headers say who wrote it: Imperva sets x-iinfo/x-cdn, the origin does not.
                    val picked = errorResponse.responseHeaders.orEmpty()
                        .filterKeys { it.lowercase() in setOf("content-type", "content-length", "x-cdn", "x-iinfo", "server") }
                    WorkerState.log("job ${Protocol.shortId(job.id)} — HTTP $code on ${request.method} ${request.url.path} headers: $picked")
                    val reason = Protocol.blockReason(code, errorResponse.responseHeaders.orEmpty())
                    // Every refusal rests the proxy (WorkerService skips rotating ones). Only
                    // the phone's own connection keeps going after PTC refuses an account:
                    // a rest there would block the next valid account.
                    val routeFailed = proxy != null || reason != Protocol.PTC_REFUSED
                    finishWithResult(
                        Protocol.STATUS_ERROR,
                        null,
                        reason,
                        routeFailed = routeFailed
                    )
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail
            ): Boolean {
                finishWithResult(Protocol.STATUS_ERROR, null, "WebView render process gone")
                return true
            }
        }

        mainHandler.postDelayed(timeoutRunnable, localTimeoutMs)

        // Every login starts with a clean profile by default: no cookie, web storage,
        // cache, history or form data may survive from the previous login, or the next
        // account could be seen as the previous one. The opt-in persistent profile
        // keeps page storage/cache/history but still clears cookies before each login.
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        // A current Chrome blocks third-party cookies by default; match that.
        cookieManager.setAcceptThirdPartyCookies(wv, false)
        if (persistentProfile) {
            onLog("job ${Protocol.shortId(job.id)} — persistent profile: keeping page storage and cache; PTC cookies are still cleared")
        } else {
            try {
                wv.clearHistory()
                wv.clearFormData()
                val db = WebViewDatabase.getInstance(appContext)
                db.clearFormData()
                db.clearHttpAuthUsernamePassword()
            } catch (_: Exception) {
            }
            WebStorage.getInstance().deleteAllData()
            wv.clearCache(true)
        }
        // WebView sends the first user of a proxy address until the process ends, if the proxy
        // still accepts it. Measured: WebStorageCompat.deleteBrowsingData does not drop it.
        val oldUser = proxy?.let { userByAddress.put(it.rule, routeKey) }
        if (oldUser != null && oldUser != routeKey) {
            onLog("the user of ${proxy?.label} changed: stop the app fully and start it again, or Android can use the old user")
        }
        cookieManager.removeAllCookies {
            if (reuseImpervaCookies) {
                val state = restoredImpervaState
                restoredImpervaState = null
                val kept = state?.cookies.orEmpty()
                for (pair in kept) cookieManager.setCookie(ImpervaCookies.URL, ImpervaCookies.setCookieHeader(pair))
            }
            cookieManager.flush()
            applyProxyThen {
                if (!finished && webView === wv) {
                    val headers = if (expectedLocale.isNotEmpty()) {
                        mapOf("Accept-Language" to acceptLanguage(expectedLocale))
                    } else {
                        emptyMap()
                    }
                    if (headers.isEmpty()) wv.loadUrl(job.url) else wv.loadUrl(job.url, headers)
                }
            }
        }
    }

    private fun acceptLanguage(locale: String): String {
        val tag = locale.trim()
        if (tag.isEmpty()) return ""
        val primary = tag.substringBefore('-')
        if (primary.isEmpty() || primary.equals(tag, ignoreCase = true)) return tag
        return "$tag,$primary;q=0.9"
    }

    /**
     * Sets this job's proxy for this process's WebViews (or removes the last job's), then
     * continues. The rule has no direct fallback: if the proxy is down the page fails
     * to load. The WebSocket to the helper is not a WebView and stays direct.
     */
    private fun applyProxyThen(next: () -> Unit) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            next() // only reached with no proxy configured
            return
        }
        try {
            val controller = ProxyController.getInstance()
            val onMain = java.util.concurrent.Executor { mainHandler.post(it) }
            if (proxy == null) {
                controller.clearProxyOverride(onMain, next)
            } else {
                val config = ProxyConfig.Builder().addProxyRule(proxy.rule).build()
                controller.setProxyOverride(config, onMain, next)
            }
        } catch (e: Exception) {
            finishWithResult(
                Protocol.STATUS_ERROR, null,
                "could not apply proxy: ${e.message ?: e.javaClass.simpleName}",
                routeFailed = true
            )
        }
    }

    /**
     * Puts the WebView where the user never sees it. With the "display over other apps"
     * permission it goes into a real 1-pixel window in a screen corner: the page is
     * full-size inside (the window just clips it) and, being in a window, it counts as
     * visible, so its timers and animations run as in a normal browser. Touches pass
     * through to whatever app is on screen. Without the permission the WebView is only
     * laid out in memory, and the page may see itself as hidden.
     */
    private fun placeOffScreen(wv: WebView) {
        if (overlayHost == null && Settings.canDrawOverlays(appContext)) {
            try {
                val host = FrameLayout(appContext)
                // The opt-in setting (or a debug build's poliswag_visible_login global)
                // shows the login page full screen. The default stays a 1x1 window so it
                // never covers the game on a scanning phone.
                val debugVisible = appContext.applicationInfo.flags and
                    android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0 &&
                    Settings.Global.getString(appContext.contentResolver, "poliswag_visible_login") == "1"
                val visible = LoginWindow.useFullScreen(fullScreenLoginWindow, debugVisible)
                val size = if (visible) WindowManager.LayoutParams.MATCH_PARENT else 1
                val params = WindowManager.LayoutParams(
                    size,
                    size,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT
                ).apply { gravity = Gravity.BOTTOM or Gravity.END }
                (appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager).addView(host, params)
                overlayHost = host
            } catch (_: Exception) {
                overlayHost = null // fall back to the in-memory layout below
            }
        }
        val host = overlayHost
        if (host != null) {
            host.addView(wv, FrameLayout.LayoutParams(pageWidth, pageHeight))
            return
        }
        wv.measure(
            View.MeasureSpec.makeMeasureSpec(pageWidth, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(pageHeight, View.MeasureSpec.EXACTLY)
        )
        wv.layout(0, 0, pageWidth, pageHeight)
    }

    private fun removeOverlayHost() {
        val host = overlayHost ?: return
        overlayHost = null
        try {
            host.removeAllViews()
            (appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeViewImmediate(host)
        } catch (_: Exception) {
        }
    }

    private fun handleFingerprint(msg: JSONObject) {
        if (fingerprintLogged) return
        fingerprintLogged = true
        val brands = mutableListOf<String>()
        msg.optJSONArray("brands")?.let { arr ->
            for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { brands.add(it) }
        }
        val leaked = mutableListOf<String>()
        msg.optJSONArray("leaked")?.let { arr ->
            for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { leaked.add(it) }
        }
        val ua = msg.optString("ua", "")
        val platform = msg.optString("platform", "").ifEmpty { configuredMetadata?.platform.orEmpty() }
        val model = msg.optString("model", "").ifEmpty { configuredMetadata?.model.orEmpty() }
        val languages = mutableListOf<String>()
        msg.optJSONArray("languages")?.let { arr ->
            for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { languages.add(it) }
        }
        val hasChrome = msg.optBoolean("hasChrome", true)
        val fullBrands = mutableListOf<String>()
        msg.optJSONArray("fullBrands")?.let { arr ->
            for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { fullBrands.add(it) }
        }
        val warnings = BrowserAudit.warnings(
            userAgent = ua,
            brands = brands,
            webdriver = msg.optBoolean("webdriver", false),
            bridgeHidden = msg.optBoolean("bridgeHidden", false),
            platform = platform,
            model = model,
            manual = manualLogin
        ).toMutableList()
        warnings.addAll(BrowserAudit.deviceWarnings(
            hasChrome = hasChrome,
            languages = languages,
            maxTouchPoints = msg.optInt("maxTouchPoints", 0),
            hardwareConcurrency = msg.optInt("hardwareConcurrency", 0)
        ))
        val mobile = if (msg.has("mobile") && !msg.isNull("mobile")) msg.optBoolean("mobile") else null
        warnings.addAll(BrowserAudit.headerWarnings(
            headers = mainFrameHeaders,
            userAgent = ua,
            brands = brands,
            mobile = mobile,
            platform = msg.optString("platform", "").ifEmpty { platform }
        ))
        val webgl = msg.optJSONObject("webgl")
        val pointerCoarse = if (msg.has("pointerCoarse") && !msg.isNull("pointerCoarse")) {
            msg.optBoolean("pointerCoarse")
        } else null
        warnings.addAll(BrowserAudit.extraSignalWarnings(
            fullBrands = fullBrands,
            architecture = msg.optString("architecture", ""),
            bitness = msg.optString("bitness", ""),
            maxTouchPoints = msg.optInt("maxTouchPoints", 0),
            pointerCoarse = pointerCoarse,
            webglRenderer = webgl?.optString("renderer", "")
        ))
        if (leaked.isNotEmpty()) warnings.add("automation globals visible: ${leaked.joinToString(",")}")
        val mobileFlag = if (msg.has("mobile") && !msg.isNull("mobile")) msg.optBoolean("mobile") else null
        if (mobileFlag == false) warnings.add("navigator.userAgentData.mobile is false on Android Chrome")
        val uaFull = msg.optString("uaFullVersion", "")
        val configuredFull = configuredMetadata?.fullVersion.orEmpty()
        if (uaFull.isNotEmpty() && configuredFull.isNotEmpty() && uaFull != configuredFull) {
            warnings.add("UA-CH uaFullVersion differs from configured Chrome version")
        }
        val jsPlatformVersion = msg.optString("platformVersion", "")
        val configuredPlatformVersion = configuredMetadata?.platformVersion.orEmpty()
        if (jsPlatformVersion.isNotEmpty() && configuredPlatformVersion.isNotEmpty() &&
            jsPlatformVersion != configuredPlatformVersion) {
            warnings.add("UA-CH platformVersion differs from configured Client Hints")
        }
        val configuredModel = configuredMetadata?.model.orEmpty()
        if (model.isNotEmpty() && configuredModel.isNotEmpty() && model != configuredModel) {
            warnings.add("UA-CH model differs from configured Client Hints")
        }
        val inner = msg.optJSONObject("inner")
        val outer = msg.optJSONObject("outer")
        val screen = msg.optJSONObject("screen")
        if (inner != null && outer != null) {
            if (outer.optInt("w") <= 0 || outer.optInt("h") <= 0 ||
                outer.optInt("w") < inner.optInt("w") || outer.optInt("h") < inner.optInt("h")) {
                warnings.add("window outer size is smaller than the viewport")
            }
        }
        if (screen != null) {
            val sw = screen.optDouble("w", 0.0)
            val sh = screen.optDouble("h", 0.0)
            if (sw <= 0 || sh <= 0) {
                warnings.add("screen size is missing")
            } else if (inner != null) {
                if (inner.optInt("w") > sw + 1) warnings.add("viewport width is larger than the screen")
                if (inner.optInt("h") > sh + 1) warnings.add("viewport height is larger than the screen")
            }
            val dpr = screen.optDouble("dpr", 0.0)
            val density = appContext.resources.displayMetrics.density.toDouble()
            if (dpr > 0 && density > 0 && kotlin.math.abs(dpr - density) > 0.05) {
                warnings.add("devicePixelRatio ${dpr} differs from display density $density")
            }
        }
        if (msg.has("screenX") && !msg.isNull("screenX") &&
            kotlin.math.abs(msg.optDouble("screenX", 0.0)) > 0.5) {
            warnings.add("window.screenX is not 0")
        }
        if (msg.has("screenY") && !msg.isNull("screenY") &&
            kotlin.math.abs(msg.optDouble("screenY", 0.0)) > 0.5) {
            warnings.add("window.screenY is not 0")
        }
        val pageTimezone = msg.optString("timezone", "")
        val pageLanguage = msg.optString("language", "")
        val pageLocale = msg.optString("locale", "")
        val worker = msg.optJSONObject("worker")
        if (worker != null) {
            val pagePlatform = msg.optString("navigatorPlatform", "")
            val workerUa = worker.optString("ua", "")
            if (workerUa.isNotEmpty() && workerUa != ua) warnings.add("Web Worker userAgent differs from the page")
            val workerPlatform = worker.optString("platform", "")
            if (workerPlatform.isNotEmpty() && pagePlatform.isNotEmpty() && workerPlatform != pagePlatform) {
                warnings.add("Web Worker platform differs from the page")
            }
            if (worker.has("hardwareConcurrency") &&
                worker.optInt("hardwareConcurrency", 0) != msg.optInt("hardwareConcurrency", 0)) {
                warnings.add("Web Worker hardwareConcurrency differs from the page")
            }
            val workerLanguage = worker.optString("language", "")
            if (workerLanguage.isNotEmpty() && pageLanguage.isNotEmpty() &&
                !workerLanguage.equals(pageLanguage, ignoreCase = true)) {
                warnings.add("Web Worker language differs from the page")
            }
            val workerLanguages = worker.optJSONArray("languages")
                ?.let { arr -> (0 until arr.length()).map { arr.optString(it) } } ?: emptyList()
            if (workerLanguages.isNotEmpty() && workerLanguages != languages) {
                warnings.add("Web Worker languages differ from the page")
            }
            val workerTimezone = worker.optString("timezone", "")
            if (workerTimezone.isNotEmpty() && pageTimezone.isNotEmpty() && workerTimezone != pageTimezone) {
                warnings.add("Web Worker timezone differs from the page")
            }
            val workerLocale = worker.optString("locale", "")
            if (workerLocale.isNotEmpty() && pageLocale.isNotEmpty() && workerLocale != pageLocale) {
                warnings.add("Web Worker Intl locale differs from the page")
            }
        }
        if (expectedTimezone.isNotEmpty() && pageTimezone.isNotEmpty() && pageTimezone != expectedTimezone) {
            warnings.add("timezone $pageTimezone differs from the expected route timezone $expectedTimezone")
        }
        if (expectedLocale.isNotEmpty() && pageLocale.isNotEmpty() && !pageLocale.equals(expectedLocale, ignoreCase = true)) {
            warnings.add("Intl locale $pageLocale differs from the expected route locale $expectedLocale")
        }
        val chromeKeys = mutableListOf<String>()
        msg.optJSONArray("chromeKeys")?.let { arr ->
            for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { chromeKeys.add(it) }
        }
        if (hasChrome && chromeKeys.isNotEmpty() &&
            (chromeKeys.none { it == "csi" } || chromeKeys.none { it == "loadTimes" })) {
            warnings.add("window.chrome is missing csi/loadTimes")
        }
        val visibility = msg.optString("visibility", "")
        if (visibility.isNotEmpty() && visibility != "visible") warnings.add("page visibility is $visibility")
        if (msg.has("focused") && !msg.optBoolean("focused", true)) {
            warnings.add("document.hasFocus=false (the overlay window is not focused)")
        }
        onLog(
            "job ${Protocol.shortId(job.id)} — browser check: "
                + if (warnings.isEmpty()) "OK" else warnings.joinToString("; ")
        )
        val signals = buildString {
            if (pageTimezone.isNotEmpty()) append("timezone=$pageTimezone, ")
            if (languages.isNotEmpty()) append("langs=${languages.joinToString(",")}, ")
            if (screen != null) {
                append("screen=${screen.optInt("w")}x${screen.optInt("h")}@${screen.optDouble("dpr", 1.0)}, ")
            }
            append("touch=${msg.optInt("maxTouchPoints", 0)}, ")
            append("cores=${msg.optInt("hardwareConcurrency", 0)}, ")
            append("plugins=${msg.optInt("plugins", 0)}")
            if (msg.has("pointerCoarse") && !msg.isNull("pointerCoarse")) {
                append(", coarse=${msg.optBoolean("pointerCoarse")}")
            }
            val orientation = msg.optString("orientation", "")
            if (orientation.isNotEmpty()) append(", orientation=$orientation")
            val renderer = webgl?.optString("renderer", "").orEmpty()
            if (renderer.isNotEmpty()) append(", webgl=${renderer.take(60)}")
        }
        if (signals.isNotEmpty()) {
            onLog("job ${Protocol.shortId(job.id)} — device signals: $signals")
        }
    }

    private fun replyNative(reply: JavaScriptReplyProxy?, id: String, ok: Boolean) {
        if (reply == null || id.isEmpty()) return
        try {
            reply.postMessage(
                JSONObject()
                    .put("type", "native-reply")
                    .put("id", id)
                    .put("ok", ok)
                    .toString()
            )
        } catch (_: Exception) {
        }
    }

    private fun sendNoteChallenge(reply: JavaScriptReplyProxy) {
        try {
            reply.postMessage(JSONObject().put("type", "note-challenge").toString())
        } catch (_: Exception) {
            pendingNoteChallenge = true
        }
    }

    private fun noteChallengeOnPage() {
        val reply = lastReplyProxy
        if (reply == null) {
            pendingNoteChallenge = true
            return
        }
        sendNoteChallenge(reply)
    }

    private fun handleNativeRequest(wv: WebView, msg: JSONObject, reply: JavaScriptReplyProxy) {
        val id = msg.optString("id", "")
        val op = msg.optString("op", "")
        mainHandler.post {
            if (finished || webView !== wv) {
                replyNative(reply, id, false)
                return@post
            }
            when (op) {
                "tap" -> dispatchTapAsync(wv, msg.optDouble("x", 0.0).toFloat(), msg.optDouble("y", 0.0).toFloat(), reply, id)
                "type" -> {
                    typeText(wv, msg.optString("text", ""))
                    replyNative(reply, id, true)
                }
                "backspace" -> {
                    backspace(wv)
                    replyNative(reply, id, true)
                }
                "scroll" -> dispatchScrollAsync(
                    wv,
                    msg.optDouble("dx", 0.0).toFloat(),
                    msg.optDouble("dy", 0.0).toFloat(),
                    reply,
                    id
                )
                else -> replyNative(reply, id, false)
            }
        }
    }

    private fun touchEvent(
        downTime: Long,
        eventTime: Long,
        action: Int,
        x: Float,
        y: Float,
        pressure: Float
    ): MotionEvent? {
        return try {
            val density = appContext.resources.displayMetrics.density
            val first = random.nextFloat()
            val major = (8f + first * 6f) * density
            val props = arrayOf(MotionEvent.PointerProperties().apply {
                id = 0
                toolType = MotionEvent.TOOL_TYPE_FINGER
            })
            val coords = arrayOf(MotionEvent.PointerCoords().apply {
                this.x = x
                this.y = y
                this.pressure = pressure
                size = 1f
                touchMajor = major
                touchMinor = major
                toolMajor = major
                toolMinor = major
                orientation = 0f
            })
            MotionEvent.obtain(
                downTime, eventTime, action, 1, props, coords,
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0
            )
        } catch (_: Exception) {
            try {
                MotionEvent.obtain(downTime, eventTime, action, x, y, 0)
            } catch (_: Exception) {
                null
            }
        }
    }

    private fun dispatchTouch(wv: WebView, event: MotionEvent?) {
        if (event == null) return
        try {
            wv.dispatchTouchEvent(event)
        } catch (_: Exception) {
        } finally {
            try { event.recycle() } catch (_: Exception) {}
        }
    }

    private fun dispatchTapAsync(
        wv: WebView,
        cssX: Float,
        cssY: Float,
        reply: JavaScriptReplyProxy,
        id: String
    ) {
        try {
            // wv.scale is physical pixels per CSS pixel: it already holds the screen
            // density, so multiplying by density again sent taps ~3x too far.
            val scale = wv.scale
            val x = cssX * scale
            val y = cssY * scale
            val downAt = SystemClock.uptimeMillis()
            val down = touchEvent(downAt, downAt, MotionEvent.ACTION_DOWN, x, y, 0.85f + random.nextFloat() * 0.15f)
            if (down == null) {
                replyNative(reply, id, false)
                return
            }
            wv.dispatchTouchEvent(down)
            down.recycle()
            val holdMs = 45L + random.nextInt(85)
            val midX = x + (random.nextFloat() - 0.5f) * 2.4f
            val midY = y + (random.nextFloat() - 0.5f) * 2.4f
            mainHandler.postDelayed({
                if (finished || webView !== wv) return@postDelayed
                val moveAt = SystemClock.uptimeMillis()
                val moveEvent = touchEvent(downAt, moveAt, MotionEvent.ACTION_MOVE, midX, midY, 0.75f)
                dispatchTouch(wv, moveEvent)
            }, (holdMs / 2).coerceAtLeast(10L))
            mainHandler.postDelayed({
                if (finished || webView !== wv) {
                    replyNative(reply, id, false)
                    return@postDelayed
                }
                val upAt = SystemClock.uptimeMillis()
                val jitterX = (random.nextFloat() - 0.5f) * 1.6f
                val jitterY = (random.nextFloat() - 0.5f) * 1.6f
                val up = touchEvent(downAt, upAt, MotionEvent.ACTION_UP, x + jitterX, y + jitterY, 0f)
                dispatchTouch(wv, up)
                replyNative(reply, id, true)
            }, holdMs)
        } catch (_: Exception) {
            replyNative(reply, id, false)
        }
    }

    private fun dispatchScrollAsync(
        wv: WebView,
        dx: Float,
        dy: Float,
        reply: JavaScriptReplyProxy,
        id: String
    ) {
        if (dx == 0f && dy == 0f) {
            replyNative(reply, id, true)
            return
        }
        try {
            val scale = wv.scale
            val width = (wv.width.takeIf { it > 0 } ?: pageWidth).toFloat()
            val height = (wv.height.takeIf { it > 0 } ?: pageHeight).toFloat()
            val travelX = (dx * scale).coerceIn(-width * 0.6f, width * 0.6f)
            val travelY = (dy * scale).coerceIn(-height * 0.6f, height * 0.6f)
            val startX = width * 0.5f
            val startY = if (dy > 0) height * 0.72f else height * 0.28f
            val endX = (startX - travelX).coerceIn(width * 0.15f, width * 0.85f)
            val endY = (startY - travelY).coerceIn(height * 0.15f, height * 0.85f)
            val downAt = SystemClock.uptimeMillis()
            val down = touchEvent(downAt, downAt, MotionEvent.ACTION_DOWN, startX, startY, 0.8f)
            if (down == null) {
                replyNative(reply, id, false)
                return
            }
            wv.dispatchTouchEvent(down)
            down.recycle()
            val steps = 5
            for (i in 1..steps) {
                mainHandler.postDelayed({
                    if (finished || webView !== wv) {
                        replyNative(reply, id, false)
                        return@postDelayed
                    }
                    val t = i.toFloat() / steps
                    val x = startX + (endX - startX) * t
                    val y = startY + (endY - startY) * t
                    val action = if (i == steps) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE
                    val pressure = if (i == steps) 0f else 0.55f
                    val at = SystemClock.uptimeMillis()
                    val ev = touchEvent(downAt, at, action, x, y, pressure)
                    dispatchTouch(wv, ev)
                    if (i == steps) replyNative(reply, id, true)
                }, i * 28L + random.nextInt(14))
            }
        } catch (_: Exception) {
            replyNative(reply, id, false)
        }
    }

    private fun typeText(wv: WebView, text: String) {
        try {
            if (!wv.hasFocus()) wv.requestFocus()
            // Type as a keyboard app does, through the input connection: the page
            // then sees phone typing (keyCode 229), not a hardware keyboard.
            if (imeConnection(wv)?.commitText(text, 1) == true) return
            // Fallback: one down/up pair per char from the virtual keyboard map. The
            // page script checks that the char arrived and types it itself if not.
            val events = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray())
            if (events != null) {
                for (e in events) wv.dispatchKeyEvent(e)
            } else {
                wv.dispatchKeyEvent(KeyEvent(SystemClock.uptimeMillis(), text, 0, 0))
            }
        } catch (_: Exception) {
        }
    }

    private fun backspace(wv: WebView) {
        try {
            if (imeConnection(wv)?.deleteSurroundingText(1, 0) != true) {
                dispatchKey(wv, KeyEvent.KEYCODE_DEL)
            }
        } catch (_: Exception) {
        }
    }

    private fun imeConnection(wv: WebView): InputConnection? =
        try { wv.onCreateInputConnection(EditorInfo()) } catch (_: Exception) { null }

    private fun dispatchKey(wv: WebView, keyCode: Int) {
        try {
            val now = SystemClock.uptimeMillis()
            wv.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
            mainHandler.postDelayed({
                if (finished || webView !== wv) return@postDelayed
                val upAt = SystemClock.uptimeMillis()
                try {
                    wv.dispatchKeyEvent(KeyEvent(now, upAt, KeyEvent.ACTION_UP, keyCode, 0))
                } catch (_: Exception) {
                }
            }, 25L + random.nextInt(40))
        } catch (_: Exception) {
        }
    }

    /**
     * Hands the page to a person, once. Called when the page script recognises a bot check,
     * and when the WebView sees hCaptcha load: hCaptcha renders inside Imperva's own iframe,
     * so the page script cannot recognise it and the person would never be asked. Manual
     * login uses the same screen without being counted as a captcha.
     */
    private fun reportChallenge(wv: WebView, manual: Boolean = false) {
        if (challengeReported || finished) return
        challengeReported = true
        val session = ChallengeSession(
            jobId = job.id,
            username = job.username,
            webView = wv,
            manual = manual,
            onAttachContext = { activityCtx ->
                contextWrapper.baseContext = activityCtx
            },
            onDetachContext = {
                contextWrapper.baseContext = appContext
                // Back from the captcha screen: return to the tiny window.
                if (!finished && webView === wv && wv.parent == null) placeOffScreen(wv)
            }
        )
        onChallenge(job.id, session)
    }

    private fun finishWithResult(status: String, loginCode: String?, reason: String?, routeFailed: Boolean = false) {
        mainHandler.post {
            if (finished) return@post
            finished = true
            val finalState = lastState
            val memoryMb = processMemoryMb() // while the page is still loaded
            if (reuseImpervaCookies && proxy?.rotating != true) {
                // Read before the cleanup wipes them.
                ImpervaCookies.record(
                    impervaKey,
                    status == Protocol.STATUS_SUCCESS,
                    CookieManager.getInstance().getCookie(ImpervaCookies.URL),
                    impervaStorageToken
                )
            }
            cleanupWebView()
            onResult(
                JobResult(
                    job.id, status, loginCode, reason, finalState, memoryMb, routeFailed, engineLabel,
                    challenged = challengeReported && !manualLogin
                )
            )
        }
    }

    /** What this process holds right now (its share of memory, PSS), in MB. */
    private fun processMemoryMb(): Int = try {
        (android.os.Debug.getPss() / 1024L).toInt()
    } catch (_: Exception) {
        0
    }

    private fun cleanupWebView() {
        mainHandler.removeCallbacks(timeoutRunnable)
        mainHandler.removeCallbacks(noCaptchaRunnable)
        lastReplyProxy = null
        pendingNoteChallenge = false
        WorkerState.clearChallengeSession(job.id)
        val wv = webView
        webView = null
        if (wv != null) {
            (wv.parent as? ViewGroup)?.removeView(wv)
            contextWrapper.baseContext = appContext
            try {
                wv.stopLoading()
                wv.webViewClient = WebViewClient()
                wv.loadUrl("about:blank")
                wv.removeAllViews()
                wv.destroy()
            } catch (_: Exception) {
            }
        }
        removeOverlayHost()
    }

    companion object {
        const val ALLOWED_ORIGIN = "https://access.pokemon.com"
        private const val NO_CAPTCHA_WAIT_MS = 15_000L
        private val secureRandom = SecureRandom()

        /** The route key that this process used last for each proxy address. */
        private val userByAddress = HashMap<String, String>()

        private fun newBridgeName(): String {
            val bytes = ByteArray(8)
            secureRandom.nextBytes(bytes)
            return "__pw_" + bytes.joinToString("") { "%02x".format(it) }
        }
    }
}
