package com.poliswag.passport

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.FrameLayout
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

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
    val routeFailed: Boolean = false
)

class WebViewJobRunner(
    context: Context,
    val job: IncomingMessage.Job,
    private val proxy: ProxyEntry?,
    /** Put back the Imperva cookies of the last good login on this route (see ImpervaCookies). */
    private val reuseImpervaCookies: Boolean = false,
    private val onResult: (result: JobResult) -> Unit,
    private val onChallenge: (jobId: String, session: ChallengeSession) -> Unit,
    private val onStateChange: (jobId: String, state: String) -> Unit,
    private val onLog: (message: String) -> Unit
) {
    private val appContext = context.applicationContext
    private val contextWrapper = MutableContextWrapper(appContext)
    private val mainHandler = Handler(Looper.getMainLooper())

    private var webView: WebView? = null
    private var overlayHost: FrameLayout? = null
    private var pageWidth = 1080
    private var pageHeight = 1920
    private var finished = false
    private var challengeReported = false
    private var proxyAuthTries = 0
    var lastState: String? = null
        private set

    private val timeoutRunnable = Runnable {
        finishWithResult(Protocol.STATUS_ERROR, null, "local 10m timeout")
    }

    fun start() {
        mainHandler.post { startOnMain() }
    }

    fun cancel() {
        mainHandler.post {
            if (finished) return@post
            finished = true
            cleanupWebView()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun startOnMain() {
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

        val combinedScript = try {
            PageScriptBuilder.loadCombinedScript(appContext)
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
        // Real input: the page script calls these instead of dispatching synthetic
        // events, so the page sees isTrusted=true touches and keystrokes.
        wv.addJavascriptInterface(NativeInput(wv), "poliswagNativeInput")

        // Give the page a phone-sized viewport so responsive pages render properly.
        val dm = appContext.resources.displayMetrics
        pageWidth = if (dm.widthPixels > 0) dm.widthPixels else 1080
        pageHeight = if (dm.heightPixels > 0) dm.heightPixels else 1920
        placeOffScreen(wv)

        val settings = wv.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.userAgentString = UrlUtils.sanitizeUserAgent(settings.userAgentString)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, emptySet())
        }
        presentAsChrome(settings)

        val allowedOrigins = setOf(ALLOWED_ORIGIN)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                wv,
                BRIDGE_NAME,
                allowedOrigins
            ) { view, message, _, isMainFrame, replyProxy ->
                if (!isMainFrame) return@addWebMessageListener
                val raw = message.data ?: return@addWebMessageListener
                val msg = try {
                    JSONObject(raw)
                } catch (_: Exception) {
                    return@addWebMessageListener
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
                    "state" -> {
                        val state = msg.optString("state", "")
                        if (state.isNotEmpty()) {
                            lastState = state
                            onStateChange(job.id, state)
                        }
                    }
                    "challenge" -> reportChallenge(wv)
                    "result" -> {
                        val status = msg.optString("status", Protocol.STATUS_ERROR)
                        val loginCode = msg.optString("login_code", "").ifEmpty { null }
                        val routeFailed = msg.optBoolean("route_failed", false)
                        finishWithResult(status, loginCode, null, routeFailed)
                    }
                }
            }
        }

        val useDocumentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (useDocumentStart) {
            WebViewCompat.addDocumentStartJavaScript(wv, combinedScript, allowedOrigins)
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
                        if (finished || webView !== view || challengeReported) return@post
                        onLog("job ${Protocol.shortId(job.id)} — hCaptcha on screen, waiting for a person")
                        // The page cannot see the frame either, so it would count as stuck and
                        // fail the login at its own timeout; tell it to stop that timer.
                        view.evaluateJavascript("window.__poliswagNoteChallenge && window.__poliswagNoteChallenge()", null)
                        reportChallenge(view)
                    }
                }
                return null
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                val code = UrlUtils.extractLoginCodeFromRedirectUrl(url)
                if (code != null) {
                    view.stopLoading()
                    onLog("job ${Protocol.shortId(job.id)} — captured login code from redirect")
                    finishWithResult(Protocol.STATUS_SUCCESS, code, null)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!useDocumentStart && !finished && UrlUtils.validateJobUrl(url).ok) {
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
                    routeFailed = true
                )
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: android.webkit.WebResourceResponse
            ) {
                // A main-frame 403/429/503 is the bot check refusing this route. End the
                // login at once: the page would only submit again and hurt the IP more.
                if (finished || !request.isForMainFrame) return
                val code = errorResponse.statusCode
                if (code == 403 || code == 429 || code == 503) {
                    // The refusal's headers say who wrote it: Imperva sets x-iinfo/x-cdn, the origin does not.
                    val picked = errorResponse.responseHeaders.orEmpty()
                        .filterKeys { it.lowercase() in setOf("content-type", "content-length", "x-cdn", "x-iinfo", "server") }
                    WorkerState.log("job ${Protocol.shortId(job.id)} — HTTP $code on ${request.method} ${request.url.path} headers: $picked")
                    finishWithResult(
                        Protocol.STATUS_ERROR,
                        null,
                        Protocol.blockReason(code, errorResponse.responseHeaders.orEmpty()),
                        routeFailed = true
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

        mainHandler.postDelayed(timeoutRunnable, LOCAL_TIMEOUT_MS)

        // Every login starts with a clean profile: no cookie, web storage, cache,
        // history or form data may survive from the previous login, or the next
        // account could be seen as the previous one (or as the same visitor by the
        // bot check). The wipe finishes before the page loads.
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        // A current Chrome blocks third-party cookies by default; match that.
        cookieManager.setAcceptThirdPartyCookies(wv, false)
        try {
            wv.clearHistory()
            wv.clearFormData()
        } catch (_: Exception) {
        }
        WebStorage.getInstance().deleteAllData()
        wv.clearCache(true)
        cookieManager.removeAllCookies {
            if (reuseImpervaCookies) {
                val kept = ImpervaCookies.take(Proxies.routeOf(proxy))
                for (pair in kept) cookieManager.setCookie(ImpervaCookies.URL, "$pair; Path=/; Secure")
                if (kept.isNotEmpty()) onLog("job ${Protocol.shortId(job.id)} — reusing ${kept.size} Imperva cookies for this route")
            }
            cookieManager.flush()
            applyProxyThen {
                if (!finished && webView === wv) {
                    wv.loadUrl(job.url)
                }
            }
        }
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
        val controller = ProxyController.getInstance()
        val onMain = java.util.concurrent.Executor { mainHandler.post(it) }
        if (proxy == null) {
            controller.clearProxyOverride(onMain, next)
        } else {
            val config = ProxyConfig.Builder().addProxyRule(proxy.rule).build()
            controller.setProxyOverride(config, onMain, next)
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
                // Debug builds can show the login page full screen, so a person can watch
                // it: adb shell settings put global poliswag_visible_login 1. Off by
                // default, so it never covers the game on a scanning phone.
                val visible = appContext.applicationInfo.flags and
                    android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0 &&
                    Settings.Global.getString(appContext.contentResolver, "poliswag_visible_login") == "1"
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

    /**
     * The User-Agent text above already reads as Chrome. The browser also sends a brand
     * list (Sec-CH-UA, navigator.userAgentData) that still says "Android WebView";
     * rename that entry too so both agree. Versions and platform stay the real ones.
     */
    private fun presentAsChrome(settings: android.webkit.WebSettings) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) return
        try {
            val current = WebSettingsCompat.getUserAgentMetadata(settings)
            val brands = current.brandVersionList.map { brand ->
                if (brand.brand != "Android WebView") return@map brand
                UserAgentMetadata.BrandVersion.Builder()
                    .setBrand("Google Chrome")
                    .setMajorVersion(brand.majorVersion)
                    .setFullVersion(brand.fullVersion)
                    .build()
            }
            WebSettingsCompat.setUserAgentMetadata(
                settings,
                UserAgentMetadata.Builder(current).setBrandVersionList(brands).build()
            )
        } catch (_: Exception) {
            // Keep the WebView's own values rather than fail the job.
        }
    }

    /**
     * Hands the page to a person, once. Called when the page script recognises a bot check,
     * and when the WebView sees hCaptcha load: hCaptcha renders inside Imperva's own iframe,
     * so the page script cannot recognise it and the person would never be asked.
     */
    private fun reportChallenge(wv: WebView) {
        if (challengeReported || finished) return
        challengeReported = true
        val session = ChallengeSession(
            jobId = job.id,
            username = job.username,
            webView = wv,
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
            if (reuseImpervaCookies) {
                // Read before the cleanup wipes them.
                ImpervaCookies.record(
                    Proxies.routeOf(proxy),
                    status == Protocol.STATUS_SUCCESS,
                    CookieManager.getInstance().getCookie(ImpervaCookies.URL)
                )
            }
            cleanupWebView()
            onResult(JobResult(job.id, status, loginCode, reason, finalState, memoryMb, routeFailed))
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

    /**
     * The page script's handle on real input (window.poliswagNativeInput). Coordinates
     * arrive in CSS pixels from getBoundingClientRect; the view wants physical pixels.
     * Taps and text go through WebView.dispatchTouchEvent/dispatchKeyEvent, which the
     * page receives as trusted events.
     */
    private inner class NativeInput(private val wv: WebView) {
        @JavascriptInterface
        fun tap(cssX: Float, cssY: Float) {
            mainHandler.post { dispatchTap(wv, cssX, cssY) }
        }

        @JavascriptInterface
        fun typeText(text: String) {
            mainHandler.post {
                if (!wv.hasFocus()) wv.requestFocus()
                // Type as a keyboard app does, through the input connection: the page
                // then sees phone typing (keyCode 229), not a hardware keyboard.
                if (imeConnection(wv)?.commitText(text, 1) == true) return@post
                // Fallback: one down/up pair per char from the virtual keyboard map. The
                // page script checks that the char arrived and types it itself if not.
                val events = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray())
                if (events != null) {
                    for (e in events) wv.dispatchKeyEvent(e)
                } else {
                    wv.dispatchKeyEvent(KeyEvent(SystemClock.uptimeMillis(), text, 0, 0))
                }
            }
        }

        @JavascriptInterface
        fun backspace() {
            mainHandler.post {
                if (imeConnection(wv)?.deleteSurroundingText(1, 0) != true) dispatchKey(wv, KeyEvent.KEYCODE_DEL)
            }
        }
    }

    private fun imeConnection(wv: WebView): InputConnection? =
        try { wv.onCreateInputConnection(EditorInfo()) } catch (_: Exception) { null }

    private fun dispatchTap(wv: WebView, cssX: Float, cssY: Float) {
        try {
            // wv.scale is physical pixels per CSS pixel: it already holds the screen
            // density, so multiplying by density again sent taps ~3x too far.
            val scale = wv.scale
            val x = cssX * scale
            val y = cssY * scale
            val now = SystemClock.uptimeMillis()
            val down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, x, y, 0)
            wv.dispatchTouchEvent(down)
            down.recycle()
            val up = MotionEvent.obtain(now, now + 40, MotionEvent.ACTION_UP, x, y, 0)
            wv.dispatchTouchEvent(up)
            up.recycle()
        } catch (_: Exception) {
        }
    }

    private fun dispatchKey(wv: WebView, keyCode: Int) {
        try {
            val now = SystemClock.uptimeMillis()
            wv.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
            wv.dispatchKeyEvent(KeyEvent(now, now + 30, KeyEvent.ACTION_UP, keyCode, 0))
        } catch (_: Exception) {
        }
    }

    companion object {
        const val ALLOWED_ORIGIN = "https://access.pokemon.com"
        private const val BRIDGE_NAME = "poliswagBridge"
        // Dragonite gives up after 60 s; a few seconds more covers a lost cancel message.
        private const val LOCAL_TIMEOUT_MS = 70_000L
    }
}
