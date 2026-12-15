package com.poliswag.passport

/**
 * Pure browser self-check, matching extension/lib/browserAudit.js. Lists conditions
 * that make the page or its input stand out to a bot check.
 */
object BrowserAudit {
    private val UA_MARKERS = listOf("; wv", "Version/4.0", "Android WebView", " Build/")

    fun warnings(
        userAgent: String?,
        brands: List<String>,
        webdriver: Boolean,
        bridgeHidden: Boolean,
        platform: String?,
        model: String?,
        manual: Boolean = false
    ): List<String> {
        val out = mutableListOf<String>()
        val ua = userAgent.orEmpty()
        if (UA_MARKERS.any { ua.contains(it, ignoreCase = true) } || Regex(";\\s*wv\\b").containsMatchIn(ua)) {
            out.add("User-Agent still carries a WebView marker")
        }
        if (brands.any { it.equals("Android WebView", ignoreCase = true) }) {
            out.add("Sec-CH-UA brands still contain Android WebView")
        }
        if (brands.isNotEmpty()) {
            if (brands.none { it.equals("Google Chrome", ignoreCase = true) }) {
                out.add("Sec-CH-UA brands do not contain Google Chrome")
            }
            if (brands.none { it.equals("Chromium", ignoreCase = true) }) {
                out.add("Sec-CH-UA brands do not contain Chromium")
            }
        }
        if (webdriver) out.add("navigator.webdriver is true")
        if (!bridgeHidden) out.add("automation bridge is still visible on window")
        if (platform.isNullOrBlank()) out.add("UA platform is empty")
        if (model.isNullOrBlank()) out.add("UA model is empty")
        if (!manual && brands.isEmpty()) out.add("navigator.userAgentData is missing")
        return out
    }

    /** Extra page-side signals that are abnormal on a phone browser. */
    fun deviceWarnings(
        hasChrome: Boolean,
        languages: List<String>,
        maxTouchPoints: Int,
        hardwareConcurrency: Int
    ): List<String> {
        val out = mutableListOf<String>()
        if (!hasChrome) out.add("window.chrome is missing")
        if (languages.isEmpty()) out.add("navigator.languages is empty")
        if (maxTouchPoints <= 0) out.add("navigator.maxTouchPoints is 0 on a phone")
        if (hardwareConcurrency <= 0) out.add("navigator.hardwareConcurrency is 0")
        return out
    }

    private fun brandsFromHeader(value: String): List<String> =
        Regex("\"([^\"]+)\";v=\"[^\"]*\"").findAll(value).map { it.groupValues[1] }.toList().sorted()

    /** Compare the outgoing main-frame request headers with what JavaScript reports. */
    fun headerWarnings(
        headers: Map<String, String>,
        userAgent: String?,
        brands: List<String>,
        mobile: Boolean?,
        platform: String?
    ): List<String> {
        val h = headers.mapKeys { it.key.lowercase() }
        val out = mutableListOf<String>()
        val uaHeader = h["user-agent"].orEmpty()
        if (uaHeader.isNotEmpty() && !userAgent.isNullOrEmpty() && uaHeader != userAgent) {
            out.add("HTTP User-Agent differs from navigator.userAgent")
        }
        val chUa = h["sec-ch-ua"].orEmpty()
        if (chUa.isNotEmpty() && brands.isNotEmpty()) {
            if (brandsFromHeader(chUa) != brands.map { it }.sorted()) {
                out.add("Sec-CH-UA header brands differ from navigator.userAgentData.brands")
            }
        }
        val chMobile = h["sec-ch-ua-mobile"]?.trim()
        if (!chMobile.isNullOrEmpty() && mobile != null) {
            val expected = if (mobile) "?1" else "?0"
            if (chMobile != expected) out.add("Sec-CH-UA-Mobile differs from navigator.userAgentData.mobile")
        }
        val chPlatform = h["sec-ch-ua-platform"]?.trim().orEmpty()
        if (chPlatform.isNotEmpty() && !platform.isNullOrEmpty()) {
            val parsed = chPlatform.removeSurrounding("\"")
            if (parsed != platform) out.add("Sec-CH-UA-Platform differs from navigator.userAgentData.platform")
        }
        return out
    }

    /** Additional UA-CH / device signals that commonly differ between WebView and Chrome. */
    fun extraSignalWarnings(
        fullBrands: List<String>,
        architecture: String?,
        bitness: String?,
        maxTouchPoints: Int,
        pointerCoarse: Boolean?,
        webglRenderer: String?
    ): List<String> {
        val out = mutableListOf<String>()
        if (fullBrands.any { it.equals("Android WebView", ignoreCase = true) }) {
            out.add("UA-CH fullVersionList still contains Android WebView")
        }
        if (fullBrands.isNotEmpty()) {
            if (fullBrands.none { it.equals("Google Chrome", ignoreCase = true) }) {
                out.add("UA-CH fullVersionList has no Google Chrome brand")
            }
            if (fullBrands.none { it.equals("Chromium", ignoreCase = true) }) {
                out.add("UA-CH fullVersionList has no Chromium brand")
            }
        }
        if (!architecture.isNullOrEmpty() || !bitness.isNullOrEmpty()) {
            out.add("UA-CH architecture/bitness are non-empty on an Android phone")
        }
        if (maxTouchPoints > 0 && pointerCoarse == false) {
            out.add("touch screen present but matchMedia('(pointer: coarse)') is false")
        }
        val renderer = webglRenderer.orEmpty()
        if (renderer.isNotEmpty() && Regex("SwiftShader|Software|llvmpipe|Microsoft Basic", RegexOption.IGNORE_CASE).containsMatchIn(renderer)) {
            out.add("software WebGL renderer looks like an emulator: $renderer")
        }
        return out
    }
}
