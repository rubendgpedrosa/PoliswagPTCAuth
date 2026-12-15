package com.poliswag.passport

import java.io.ByteArrayOutputStream
import java.net.URI

data class ValidationResult(
    val ok: Boolean,
    val reason: String? = null
)

object UrlUtils {
    private const val ALLOWED_HOST = "access.pokemon.com"
    private val CODE_PARAM_REGEX = Regex("""[?#&,]code=([^&,#'"\s]+)""")

    fun validateJobUrl(rawUrl: String?): ValidationResult {
        if (rawUrl.isNullOrBlank()) {
            return ValidationResult(false, "missing job URL")
        }
        val uri = try {
            URI(rawUrl)
        } catch (_: Exception) {
            return ValidationResult(false, "malformed job URL")
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "https") {
            return ValidationResult(false, "disallowed URL protocol: ${uri.scheme ?: "none"}")
        }
        val host = uri.host?.lowercase()
        if (host != ALLOWED_HOST) {
            return ValidationResult(false, "disallowed URL host: ${uri.host ?: "none"}")
        }
        if (uri.rawUserInfo != null) {
            return ValidationResult(false, "disallowed URL userinfo")
        }
        return ValidationResult(true)
    }

    /**
     * True for the hCaptcha frame PTC puts on screen when it wants a person. It is rendered
     * inside Imperva's own `_Incapsula_Resource` iframe, so the page script cannot see it
     * from its own document: only the WebView, which sees every request, can tell. The
     * ordinary login page loads no hCaptcha at all, so a request means a real check.
     */
    fun isHCaptchaRequest(rawUrl: String?): Boolean {
        val uri = try {
            URI(rawUrl ?: return false)
        } catch (_: Exception) {
            return false
        }
        val host = uri.host?.lowercase() ?: return false
        if (host != "hcaptcha.com" && !host.endsWith(".hcaptcha.com")) return false
        return uri.path?.contains("hcaptcha.html") == true
    }

    /** True when the URL's host is the PTC login site. */
    fun isLoginHost(rawUrl: String?): Boolean {
        val uri = try {
            URI(rawUrl ?: return false)
        } catch (_: Exception) {
            return false
        }
        return uri.host.equals(ALLOWED_HOST, ignoreCase = true)
    }

    /**
     * Main-frame WebView load errors that mean the proxy/connection could not carry
     * the page (and so the route should rest), versus errors about the URL or
     * unsupported content that say nothing about the route.
     */
    fun isRouteFailureError(errorCode: Int): Boolean =
        errorCode in setOf(-2, -4, -5, -6, -7, -8, -11, -15) // lookup, auth, proxy auth, connect, io, timeout, ssl, rate limit

    /**
     * Extracts and percent-decodes an OAuth login code from a redirect URL.
     * Matches `pokemongo://...,code=<code>` deep links and any URL NOT on
     * `access.pokemon.com` containing `?code=`, `&code=`, `#code=`, or `,code=`.
     */
    fun extractLoginCodeFromRedirectUrl(rawUrl: String?): String? {
        if (rawUrl.isNullOrEmpty()) return null
        val isDeepLink = rawUrl.startsWith("pokemongo://", ignoreCase = true)
        if (!isDeepLink) {
            val uri = try {
                URI(rawUrl)
            } catch (_: Exception) {
                return null
            }
            val host = uri.host ?: return null
            if (host.equals(ALLOWED_HOST, ignoreCase = true)) {
                return null
            }
        }
        val match = CODE_PARAM_REGEX.find(rawUrl) ?: return null
        val rawCode = match.groupValues[1]
        if (rawCode.isEmpty()) return null
        return percentDecode(rawCode)
    }

    /**
     * Percent-decodes UTF-8 `%XX` sequences without turning `+` into space
     * (matching JavaScript's `decodeURIComponent`). Falls back to input on malformed `%`.
     */
    fun percentDecode(input: String): String {
        if (!input.contains('%')) return input
        return try {
            val out = ByteArrayOutputStream(input.length)
            var i = 0
            while (i < input.length) {
                val c = input[i]
                if (c == '%') {
                    if (i + 2 >= input.length) return input
                    val hi = Character.digit(input[i + 1], 16)
                    val lo = Character.digit(input[i + 2], 16)
                    if (hi == -1 || lo == -1) return input
                    out.write((hi shl 4) or lo)
                    i += 3
                } else {
                    val bytes = c.toString().toByteArray(Charsets.UTF_8)
                    out.write(bytes)
                    i += 1
                }
            }
            out.toString(Charsets.UTF_8.name())
        } catch (_: Exception) {
            input
        }
    }

    /**
     * Makes the default Android WebView User-Agent match Chrome's reduced UA:
     * strips `; wv`, `Version/...` and `Build/...`, freezes the Android device token
     * to `Linux; Android 10; K` for Chrome 110+ (as Chrome does), and hides the
     * minor/build version (`Chrome/126.0.0.0`). High-entropy values stay in Client Hints.
     */
    fun sanitizeUserAgent(defaultUserAgent: String): String {
        var ua = defaultUserAgent
            .replace(Regex(";\\s*wv\\b"), "")
            .replace(Regex("Version/[0-9.]+\\s*"), "")
            .replace(Regex(" Build/[^;)]+"), "")
        val chromeMajor = Regex("Chrome/(\\d+)").find(ua)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 0
        if (chromeMajor >= 110) {
            ua = Regex("\\(Linux; Android [^)]+\\)").replace(ua, "(Linux; Android 10; K)")
            ua = Regex("Chrome/\\d+\\.\\d+\\.\\d+\\.\\d+").replace(ua) { match ->
                val major = match.value.substringAfter("Chrome/").substringBefore('.')
                "Chrome/$major.0.0.0"
            }
        }
        return ua
            .replace(Regex(" {2,}"), " ")
            .trim()
    }
}
