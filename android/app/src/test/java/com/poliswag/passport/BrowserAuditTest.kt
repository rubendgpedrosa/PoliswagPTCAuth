package com.poliswag.passport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserAuditTest {
    @Test
    fun flagsWebViewMarkersWebdriverAndVisibleBridge() {
        val warnings = BrowserAudit.warnings(
            userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP; wv) Chrome/126",
            brands = listOf("Android WebView", "Chromium"),
            webdriver = true,
            bridgeHidden = false,
            platform = "",
            model = "Pixel 8"
        )
        assertTrue(warnings.any { it.contains("WebView marker") })
        assertTrue(warnings.any { it.contains("brands still contain Android WebView") })
        assertTrue(warnings.any { it.contains("webdriver") })
        assertTrue(warnings.any { it.contains("bridge is still visible") })
        assertTrue(warnings.any { it.contains("platform is empty") })
    }

    @Test
    fun cleanChromeLikeWebViewHasNoWarnings() {
        assertEquals(
            emptyList<String>(),
            BrowserAudit.warnings(
                userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.6478.122 Mobile Safari/537.36",
                brands = listOf("Google Chrome", "Chromium", "Not_A Brand"),
                webdriver = false,
                bridgeHidden = true,
                platform = "Android",
                model = "Pixel 8"
            )
        )
    }

    @Test
    fun deviceWarnings_catchMissingBrowserSignals() {
        val warnings = BrowserAudit.deviceWarnings(
            hasChrome = false,
            languages = emptyList(),
            maxTouchPoints = 0,
            hardwareConcurrency = 0
        )
        assertTrue(warnings.any { it.contains("window.chrome") })
        assertTrue(warnings.any { it.contains("languages") })
        assertTrue(warnings.any { it.contains("maxTouchPoints") })
        assertTrue(warnings.any { it.contains("hardwareConcurrency") })
        assertTrue(
            BrowserAudit.deviceWarnings(
                hasChrome = true, languages = listOf("en-US"), maxTouchPoints = 5, hardwareConcurrency = 8
            ).isEmpty()
        )
    }

    @Test
    fun headerWarnings_matchAndFlagMismatches() {
        val ua = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile Safari/537.36"
        val brands = listOf("Google Chrome", "Chromium", "Not_A Brand")
        val headers = mapOf(
            "user-agent" to ua,
            "sec-ch-ua" to "\"Google Chrome\";v=\"126\", \"Chromium\";v=\"126\", \"Not_A Brand\";v=\"24\"",
            "sec-ch-ua-mobile" to "?1",
            "sec-ch-ua-platform" to "\"Android\""
        )
        assertTrue(BrowserAudit.headerWarnings(headers, ua, brands, true, "Android").isEmpty())
        val warnings = BrowserAudit.headerWarnings(
            headers + mapOf(
                "user-agent" to "Other",
                "sec-ch-ua" to "\"Android WebView\";v=\"126\"",
                "sec-ch-ua-mobile" to "?0",
                "sec-ch-ua-platform" to "\"Linux\""
            ),
            ua, brands, true, "Android"
        )
        assertTrue(warnings.any { it.contains("User-Agent") })
        assertTrue(warnings.any { it.contains("Sec-CH-UA header brands") })
        assertTrue(warnings.any { it.contains("Sec-CH-UA-Mobile") })
        assertTrue(warnings.any { it.contains("Sec-CH-UA-Platform") })
    }

    @Test
    fun extraSignalWarnings_catchWebViewAndEmulatorTells() {
        val warnings = BrowserAudit.extraSignalWarnings(
            fullBrands = listOf("Android WebView", "Chromium"),
            architecture = "arm64",
            bitness = "64",
            maxTouchPoints = 5,
            pointerCoarse = false,
            webglRenderer = "Google SwiftShader"
        )
        assertTrue(warnings.any { it.contains("fullVersionList still contains Android WebView") })
        assertTrue(warnings.any { it.contains("architecture/bitness") })
        assertTrue(warnings.any { it.contains("pointer: coarse") })
        assertTrue(warnings.any { it.contains("emulator") })
        assertTrue(BrowserAudit.extraSignalWarnings(
            fullBrands = listOf("Google Chrome", "Chromium", "Not/A)Brand"),
            architecture = "",
            bitness = "",
            maxTouchPoints = 5,
            pointerCoarse = true,
            webglRenderer = "Mali-G710"
        ).isEmpty())
    }
}
