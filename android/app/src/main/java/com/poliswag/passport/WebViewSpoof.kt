package com.poliswag.passport

import android.os.Build
import android.webkit.WebSettings
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/** Shared User-Agent / Client Hints setup used by login jobs and the stealth check. */
object WebViewSpoof {
    data class Result(val brand: String, val metadata: UserAgentMetadata?)

    fun apply(settings: WebSettings, onWarning: (String) -> Unit = {}): Result {
        settings.userAgentString = UrlUtils.sanitizeUserAgent(settings.userAgentString)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, emptySet())
        }
        return presentAsChrome(settings, onWarning)
    }

    /**
     * The User-Agent text already reads as Chrome. The browser also sends a brand list
     * (Sec-CH-UA, navigator.userAgentData) that still says "Android WebView"; rebuild
     * it as Chrome's brand list (Google Chrome, Chromium, GREASE) with matching full
     * version and device metadata. Versions and platform stay the real ones.
     */
    private fun presentAsChrome(settings: WebSettings, onWarning: (String) -> Unit): Result {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
            return Result("Android WebView (cannot change)", null)
        }
        return try {
            val current = WebSettingsCompat.getUserAgentMetadata(settings)
            val source = current.brandVersionList.firstOrNull { it.brand == "Android WebView" }
                ?: current.brandVersionList.firstOrNull { it.brand == "Google Chrome" }
                ?: current.brandVersionList.firstOrNull()
            val major = source?.majorVersion?.takeIf { it.isNotEmpty() }
                ?: current.fullVersion.orEmpty().substringBefore('.').ifEmpty { "0" }
            val full = source?.fullVersion?.takeIf { it.isNotEmpty() }
                ?: current.fullVersion.orEmpty().ifEmpty { "$major.0.0.0" }
            val majorInt = major.toIntOrNull() ?: 120
            // Chromium's exact UA-CH brand generation and stable permutation
            // (components/embedder_support/user_agent_utils.cc).
            val greaseChars = listOf(" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_")
            val greaseBrand = "Not${greaseChars[majorInt % greaseChars.size]}A${greaseChars[(majorInt + 1) % greaseChars.size]}Brand"
            val greaseVersion = listOf("8", "99", "24")[majorInt % 3]
            val grease = UserAgentMetadata.BrandVersion.Builder()
                .setBrand(greaseBrand).setMajorVersion(greaseVersion)
                .setFullVersion("$greaseVersion.0.0.0").build()
            val chromeBrand = UserAgentMetadata.BrandVersion.Builder()
                .setBrand("Google Chrome").setMajorVersion(major).setFullVersion(full).build()
            val chromiumBrand = UserAgentMetadata.BrandVersion.Builder()
                .setBrand("Chromium").setMajorVersion(major).setFullVersion(full).build()
            val inputBrands = listOf(grease, chromiumBrand, chromeBrand)
            val orders = listOf(
                listOf(0, 1, 2), listOf(0, 2, 1), listOf(1, 0, 2),
                listOf(1, 2, 0), listOf(2, 0, 1), listOf(2, 1, 0)
            )
            val order = orders[majorInt % orders.size]
            val brands: List<UserAgentMetadata.BrandVersion> = List(3) { inputBrands[0] }.toMutableList().also { shuffled ->
                for (i in inputBrands.indices) shuffled[order[i]] = inputBrands[i]
            }
            val platform = current.platform?.takeIf { it.isNotEmpty() } ?: "Android"
            val platformVersion = normalizePlatformVersion(
                current.platformVersion?.takeIf { it.isNotEmpty() } ?: Build.VERSION.RELEASE
            )
            val model = current.model?.takeIf { it.isNotEmpty() } ?: Build.MODEL
            val updated = UserAgentMetadata.Builder(current)
                .setBrandVersionList(brands)
                .setFullVersion(full)
                .setPlatform(platform)
                .setPlatformVersion(platformVersion)
                .setModel(model)
                .setMobile(true)
                .build()
            WebSettingsCompat.setUserAgentMetadata(settings, updated)
            val uaVersion = Regex("Chrome/([0-9.]+)").find(settings.userAgentString)?.groupValues?.getOrNull(1)
            if (!uaVersion.isNullOrEmpty()) {
                val uaMajor = uaVersion.substringBefore('.')
                val fullMajor = full.substringBefore('.')
                if (uaMajor.isNotEmpty() && fullMajor.isNotEmpty() && uaMajor != fullMajor) {
                    onWarning("UA Chrome/$uaVersion differs from Client Hints Chrome/$full")
                }
            }
            Result("Google Chrome $major ($greaseBrand $greaseVersion)", updated)
        } catch (_: Exception) {
            // Keep the WebView's own values rather than fail the job.
            Result("Android WebView (change failed)", null)
        }
    }

    private fun normalizePlatformVersion(raw: String): String {
        val parts = raw.split('.').mapNotNull { it.toIntOrNull() }.toMutableList()
        while (parts.size < 3) parts.add(0)
        return parts.take(3).joinToString(".")
    }
}
