package com.poliswag.passport

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Typeface
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.JavaScriptExecutionWorld
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.Random
import java.util.UUID

/**
 * On-device browser stealth check: runs a local login-like page through the same
 * PageScriptBuilder, WebViewSpoof and native input path as real jobs, then reports
 * UA / Client Hints, window.chrome, globals, trusted input events, WebRTC candidates,
 * timezone and BrowserAudit warnings. Results are also saved to files/diag-result.json.
 */
class DiagnosticsActivity : AppCompatActivity() {
    private var webView: WebView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val random = Random()
    private var bridgeName = ""
    private var destroyed = false
    private var fingerprint: JSONObject? = null
    private var mainFrameHeaders: Map<String, String> = emptyMap()
    private var proxyCount = 0
    private var vpn = false
    private var webViewVersion = "unknown"
    private var brand = ""
    private var spoofWarnings = mutableListOf<String>()
    private var pageWidth = 1080
    private var pageHeight = 1920
    private lateinit var header: TextView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = WorkerPreferences(this)
        proxyCount = Proxies.parseList(prefs.proxies).proxies.size
        vpn = vpnActive()
        webViewVersion = WebViewCompat.getCurrentWebViewPackage(this)?.versionName ?: "unknown"

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Ui.BACKGROUND)
        }
        header = TextView(this).apply {
            text = "Browser stealth check\nWebView $webViewVersion · proxies $proxyCount · VPN ${if (vpn) "active" else "inactive"}" +
                if (proxyCount > 0 && !vpn) "\n⚠ Proxies do not cover WebRTC. A device VPN exit in the same country gives full alignment." else ""
            textSize = Ui.TEXT_LABEL
            setTextColor(Ui.INK_MUTED)
            setTypeface(typeface, Typeface.NORMAL)
            setPadding(dp(Ui.GUTTER_DP), dp(Ui.TOP_GUTTER_DP), dp(Ui.GUTTER_DP), dp(Ui.GAP_SM_DP))
        }
        root.addView(header, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ))

        val wv = WebView(this)
        webView = wv
        val dm = resources.displayMetrics
        pageWidth = if (dm.widthPixels > 0) dm.widthPixels else 1080
        pageHeight = if (dm.heightPixels > 0) dm.heightPixels else 1920
        val settings = wv.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        val spoof = WebViewSpoof.apply(settings) { warning -> spoofWarnings.add(warning) }
        brand = spoof.brand
        root.addView(wv, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        ))
        setContentView(root)

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            header.text = "Android System WebView is too old for the stealth check; update it from the Play Store."
            return
        }

        bridgeName = "__pp" + UUID.randomUUID().toString().replace("-", "")
        val script = try {
            PageScriptBuilder.loadCombinedScript(this, bridgeName, false, null)
        } catch (e: Exception) {
            header.text = "Could not load the stealth check script: ${e.message}"
            return
        }
        val allowed = setOf(ALLOWED_ORIGIN)
        WebViewCompat.addWebMessageListener(
            wv,
            bridgeName,
            allowed
        ) { view, message, _, isMainFrame, replyProxy ->
            if (!isMainFrame || destroyed || view !== webView) return@addWebMessageListener
            val raw = message.data ?: return@addWebMessageListener
            val msg = try {
                JSONObject(raw)
            } catch (_: Exception) {
                return@addWebMessageListener
            }
            when (msg.optString("type", "")) {
                "need-credentials" -> replyProxy.postMessage(
                    JSONObject()
                        .put("type", "credentials")
                        .put("job", true)
                        .put("username", "diag-user")
                        .put("password", "diag-pass")
                        .toString()
                )
                "native" -> handleNativeRequest(view, msg, replyProxy)
                "fingerprint" -> if (fingerprint == null) fingerprint = msg
            }
        }

        var documentStart = false
        if (WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) {
            try {
                val pageWorld = WebViewCompat.getExecutionWorld(wv, JavaScriptExecutionWorld.PAGE_WORLD_NAME)
                WebViewCompat.addJavaScriptOnEvent(
                    wv,
                    script,
                    WebViewCompat.INJECTION_EVENT_DOCUMENT_START,
                    allowed,
                    pageWorld
                )
                documentStart = true
            } catch (_: Exception) {
                documentStart = false
            }
        }
        if (!documentStart && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(wv, script, allowed)
                documentStart = true
            } catch (_: Exception) {
                documentStart = false
            }
        }
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url?.toString() ?: return null
                if (url.startsWith(DIAG_URL)) {
                    mainFrameHeaders = request.requestHeaders.orEmpty()
                    return WebResourceResponse(
                        "text/html",
                        "utf-8",
                        200,
                        "OK",
                        mapOf("Cache-Control" to "no-store"),
                        ByteArrayInputStream(DIAG_HTML.toByteArray(Charsets.UTF_8))
                    )
                }
                return null
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!documentStart && !destroyed && url != null && url.startsWith(DIAG_URL)) {
                    view.evaluateJavascript(script, null)
                }
            }
        }
        wv.loadUrl(DIAG_URL)
        mainHandler.postDelayed({ collectResult(wv) }, 7500)
    }

    override fun onDestroy() {
        destroyed = true
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private fun collectResult(wv: WebView) {
        if (destroyed || webView !== wv) return
        wv.evaluateJavascript("JSON.stringify(window.__diag || {})") { raw ->
            if (destroyed || webView !== wv) return@evaluateJavascript
            val page = try {
                JSONObject(org.json.JSONTokener(raw ?: "{}").nextValue().toString())
            } catch (_: Exception) {
                JSONObject()
            }
            val result = JSONObject()
            try {
                result.put("host", JSONObject()
                    .put("webViewVersion", webViewVersion)
                    .put("proxies", proxyCount)
                    .put("vpn", vpn)
                    .put("brand", brand)
                    .put("spoofWarnings", JSONArray(spoofWarnings))
                )
                result.put("audit", JSONArray(auditWarnings(fingerprint, page, mainFrameHeaders)))
                result.put("page", page)
                if (fingerprint != null) result.put("fingerprint", fingerprint)
                val text = result.toString(2)
                try {
                    java.io.File(filesDir, "diag-result.json").writeText(text)
                } catch (_: Exception) {
                }
                val js = "(function(){var el=document.getElementById('host');if(el)el.textContent=" +
                    JSONObject.quote(text) + ";var s=document.getElementById('status');if(s)s.textContent='Done';})();"
                wv.evaluateJavascript(js, null)
            } catch (_: Exception) {
            }
        }
    }

    private fun auditWarnings(fp: JSONObject?, page: JSONObject, headers: Map<String, String>): List<String> {
        if (fp == null) return listOf("page fingerprint was not reported")
        val brands = stringList(fp, "brands")
        val fullBrands = stringList(fp, "fullBrands")
        val leaked = stringList(fp, "leaked")
        val languages = stringList(fp, "languages")
        val chromeKeys = stringList(fp, "chromeKeys")
        val webgl = fp.optJSONObject("webgl")
        val pointerCoarse = if (fp.has("pointerCoarse") && !fp.isNull("pointerCoarse")) fp.optBoolean("pointerCoarse") else null
        val mobile = if (fp.has("mobile") && !fp.isNull("mobile")) fp.optBoolean("mobile") else null
        val platform = fp.optString("platform", "")
        val model = fp.optString("model", "")
        val warnings = BrowserAudit.warnings(
            userAgent = fp.optString("ua", ""),
            brands = brands,
            webdriver = fp.optBoolean("webdriver", false),
            bridgeHidden = fp.optBoolean("bridgeHidden", false),
            platform = platform,
            model = model,
            manual = false
        ).toMutableList()
        warnings.addAll(BrowserAudit.deviceWarnings(
            hasChrome = fp.optBoolean("hasChrome", true),
            languages = languages,
            maxTouchPoints = fp.optInt("maxTouchPoints", 0),
            hardwareConcurrency = fp.optInt("hardwareConcurrency", 0)
        ))
        warnings.addAll(BrowserAudit.headerWarnings(
            headers = headers,
            userAgent = fp.optString("ua", ""),
            brands = brands,
            mobile = mobile,
            platform = platform
        ))
        warnings.addAll(BrowserAudit.extraSignalWarnings(
            fullBrands = fullBrands,
            architecture = fp.optString("architecture", ""),
            bitness = fp.optString("bitness", ""),
            maxTouchPoints = fp.optInt("maxTouchPoints", 0),
            pointerCoarse = pointerCoarse,
            webglRenderer = webgl?.optString("renderer", "")
        ))
        if (leaked.isNotEmpty()) warnings.add("automation globals visible: ${leaked.joinToString(",")}")
        if (mobile == false) warnings.add("navigator.userAgentData.mobile is false on Android Chrome")
        if (fp.optBoolean("hasChrome", true) && chromeKeys.isNotEmpty() &&
            (chromeKeys.none { it == "csi" } || chromeKeys.none { it == "loadTimes" })) {
            warnings.add("window.chrome is missing csi/loadTimes")
        }
        val inner = fp.optJSONObject("inner")
        val outer = fp.optJSONObject("outer")
        val screen = fp.optJSONObject("screen")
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
            val density = resources.displayMetrics.density.toDouble()
            if (dpr > 0 && density > 0 && kotlin.math.abs(dpr - density) > 0.05) {
                warnings.add("devicePixelRatio ${dpr} differs from display density $density")
            }
        }
        if (fp.has("screenX") && !fp.isNull("screenX") &&
            kotlin.math.abs(fp.optDouble("screenX", 0.0)) > 0.5) {
            warnings.add("window.screenX is not 0")
        }
        if (fp.has("screenY") && !fp.isNull("screenY") &&
            kotlin.math.abs(fp.optDouble("screenY", 0.0)) > 0.5) {
            warnings.add("window.screenY is not 0")
        }
        val worker = fp.optJSONObject("worker")
        if (worker != null) {
            val pageUa = fp.optString("ua", "")
            val pagePlatform = fp.optString("navigatorPlatform", "")
            val pageTimezone = fp.optString("timezone", "")
            val pageLocale = fp.optString("locale", "")
            val workerUa = worker.optString("ua", "")
            if (workerUa.isNotEmpty() && workerUa != pageUa) warnings.add("Web Worker userAgent differs from the page")
            val workerPlatform = worker.optString("platform", "")
            if (workerPlatform.isNotEmpty() && pagePlatform.isNotEmpty() && workerPlatform != pagePlatform) {
                warnings.add("Web Worker platform differs from the page")
            }
            if (worker.has("hardwareConcurrency") &&
                worker.optInt("hardwareConcurrency", 0) != fp.optInt("hardwareConcurrency", 0)) {
                warnings.add("Web Worker hardwareConcurrency differs from the page")
            }
            val workerLanguage = worker.optString("language", "")
            val pageLanguage = fp.optString("language", "")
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
        val visibility = fp.optString("visibility", "")
        if (visibility.isNotEmpty() && visibility != "visible") warnings.add("page visibility is $visibility")
        if (fp.has("focused") && !fp.optBoolean("focused", true)) warnings.add("document.hasFocus=false")
        return warnings
    }

    private fun stringList(obj: JSONObject, key: String): List<String> {
        val arr = obj.optJSONArray(key) ?: return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotEmpty() } }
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

    private fun handleNativeRequest(wv: WebView, msg: JSONObject, reply: JavaScriptReplyProxy) {
        val id = msg.optString("id", "")
        val op = msg.optString("op", "")
        mainHandler.post {
            if (destroyed || webView !== wv) {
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

    private fun touchEvent(downTime: Long, eventTime: Long, action: Int, x: Float, y: Float, pressure: Float): MotionEvent? {
        return try {
            val density = resources.displayMetrics.density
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

    private fun dispatchTapAsync(wv: WebView, cssX: Float, cssY: Float, reply: JavaScriptReplyProxy, id: String) {
        try {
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
                if (destroyed || webView !== wv) return@postDelayed
                val moveEvent = touchEvent(downAt, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, midX, midY, 0.75f)
                dispatchTouch(wv, moveEvent)
            }, (holdMs / 2).coerceAtLeast(10L))
            mainHandler.postDelayed({
                if (destroyed || webView !== wv) {
                    replyNative(reply, id, false)
                    return@postDelayed
                }
                val up = touchEvent(
                    downAt, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP,
                    x + (random.nextFloat() - 0.5f) * 1.6f,
                    y + (random.nextFloat() - 0.5f) * 1.6f,
                    0f
                )
                dispatchTouch(wv, up)
                replyNative(reply, id, true)
            }, holdMs)
        } catch (_: Exception) {
            replyNative(reply, id, false)
        }
    }

    private fun dispatchScrollAsync(wv: WebView, dx: Float, dy: Float, reply: JavaScriptReplyProxy, id: String) {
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
                    if (destroyed || webView !== wv) {
                        replyNative(reply, id, false)
                        return@postDelayed
                    }
                    val t = i.toFloat() / steps
                    val x = startX + (endX - startX) * t
                    val y = startY + (endY - startY) * t
                    val action = if (i == steps) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE
                    val pressure = if (i == steps) 0f else 0.55f
                    val ev = touchEvent(downAt, SystemClock.uptimeMillis(), action, x, y, pressure)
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
            if (imeConnection(wv)?.commitText(text, 1) == true) return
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
                if (destroyed || webView !== wv) return@postDelayed
                val upAt = SystemClock.uptimeMillis()
                try {
                    wv.dispatchKeyEvent(KeyEvent(now, upAt, KeyEvent.ACTION_UP, keyCode, 0))
                } catch (_: Exception) {
                }
            }, 25L + random.nextInt(40))
        } catch (_: Exception) {
        }
    }

    private fun vpnActive(): Boolean {
        return try {
            val cm = getSystemService(ConnectivityManager::class.java) ?: return false
            val network = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(network) ?: return false
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        } catch (_: Exception) {
            false
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val ALLOWED_ORIGIN = "https://access.pokemon.com"
        private const val DIAG_URL = "https://access.pokemon.com/__diag__"

        private val DIAG_HTML = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body { margin: 0; background: #01040A; color: #F1F5FC; font: 13px/1.45 system-ui, sans-serif; padding: 12px; }
#status { color: #F4CC64; margin-bottom: 10px; }
#form { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
input { width: 100%; box-sizing: border-box; background: #161E2A; color: #F1F5FC; border: 1px solid #262E3B;
        border-radius: 8px; padding: 10px; font: inherit; }
button { background: #AF5233; color: #F1F5FC; border: 0; border-radius: 8px; padding: 10px; font: inherit; font-weight: 700; }
pre { white-space: pre-wrap; word-break: break-word; background: #0C131D; border: 1px solid #262E3B;
      border-radius: 10px; padding: 10px; font: 11px/1.4 ui-monospace, monospace; }
</style></head><body>
<div id="status">Running native input and browser checks…</div>
<form id="form" onsubmit="event.preventDefault();return false">
  <input id="email" name="email" type="email" autocomplete="off" placeholder="email">
  <input id="password" name="password" type="password" autocomplete="off" placeholder="password">
  <button id="submit" type="submit">Sign in</button>
</form>
<pre id="host">…</pre>
<script>
(function () {
  var events = [];
  var types = ['pointerdown','touchstart','mousedown','click','focus','keydown','beforeinput','input','keyup','change'];
  types.forEach(function (type) {
    document.addEventListener(type, function (e) {
      if (events.length < 200) {
        events.push({ type: type, trusted: e.isTrusted, target: (e.target && e.target.id) || '' });
      }
    }, true);
  });
  window.__diagEvents = events;
})();
</script>
<script>
(function () {
  var result = { env: {}, trusted: {}, webrtc: [] };
  var candidates = [];
  try {
    result.env.ua = navigator.userAgent;
    result.env.platform = navigator.platform;
    result.env.languages = navigator.languages;
    result.env.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    result.env.offset = new Date().getTimezoneOffset();
    result.env.dateString = new Date().toString();
    result.env.chrome = typeof window.chrome;
    result.env.webdriver = navigator.webdriver;
    result.env.maxTouchPoints = navigator.maxTouchPoints;
    result.env.globals = Object.keys(window).filter(function (k) {
      return /poliswag|pageLogic|inputSim|^__pp/i.test(k);
    });
  } catch (e) {
    result.env.error = String(e);
  }
  var uaData = navigator.userAgentData;
  if (uaData) {
    try { result.env.uaData = { brands: uaData.brands, mobile: uaData.mobile }; } catch (e) {}
    try {
      if (typeof uaData.getHighEntropyValues === 'function') {
        uaData.getHighEntropyValues([
          'platform','platformVersion','architecture','model','bitness','fullVersionList','uaFullVersion'
        ]).then(function (v) { result.env.uaHigh = v; }, function (e) { result.env.uaHigh = 'error: ' + e; });
      }
    } catch (e) {
      result.env.uaHigh = 'error: ' + e;
    }
  }
  try {
    window.__diagPC = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    window.__diagPC.createDataChannel('diag');
    window.__diagPC.onicecandidate = function (ev) {
      if (ev.candidate) candidates.push({ candidate: ev.candidate.candidate, address: ev.candidate.address || null });
    };
    window.__diagPC.createOffer().then(function (o) { return window.__diagPC.setLocalDescription(o); }).catch(function (e) {
      candidates.push({ error: String(e) });
    });
  } catch (e) {
    candidates.push({ error: String(e) });
  }
  setTimeout(function () {
    var events = window.__diagEvents || [];
    var untrusted = events.filter(function (e) { return !e.trusted; });
    result.trusted.total = events.length;
    result.trusted.untrusted = untrusted.length;
    result.trusted.sample = events.slice(0, 30);
    result.trusted.inputs = {
      emailLen: (document.getElementById('email').value || '').length,
      passwordLen: (document.getElementById('password').value || '').length
    };
    result.webrtc = candidates;
    try { if (window.__diagPC) { window.__diagPC.close(); window.__diagPC = null; } } catch (e) {}
    window.__diag = result;
    var s = document.getElementById('status');
    if (s) {
      if (events.length === 0) s.textContent = 'No input events captured — injection or input failed';
      else if (untrusted.length > 0) s.textContent = 'Untrusted events seen — native input fell back';
      else s.textContent = 'Input done — all captured events were trusted';
    }
  }, 5500);
})();
</script></body></html>"""
    }
}
