package com.poliswag.passport

import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Proxy
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/** The proxy exit's timezone, IP and default locale, used to keep the page coherent. */
data class ProxyProfile(val timezone: String, val exitIp: String, val locale: String = "")

object ProxyProfileLookup {
    private const val BROWSER_UA =
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    private val ENDPOINTS = listOf("https://ipwho.is/", "https://ipinfo.io/json")
    private val COUNTRY_LOCALES = mapOf(
        "US" to "en-US", "CA" to "en-CA", "GB" to "en-GB", "IE" to "en-IE", "AU" to "en-AU", "NZ" to "en-NZ",
        "ZA" to "en-ZA", "IN" to "en-IN", "SG" to "en-SG", "DE" to "de-DE", "AT" to "de-AT", "CH" to "de-CH",
        "FR" to "fr-FR", "BE" to "fr-BE", "LU" to "fr-LU", "ES" to "es-ES", "PT" to "pt-PT", "BR" to "pt-BR",
        "IT" to "it-IT", "NL" to "nl-NL", "PL" to "pl-PL", "SE" to "sv-SE", "NO" to "nb-NO", "DK" to "da-DK",
        "FI" to "fi-FI", "CZ" to "cs-CZ", "GR" to "el-GR", "TR" to "tr-TR", "RU" to "ru-RU", "UA" to "uk-UA",
        "JP" to "ja-JP", "KR" to "ko-KR", "CN" to "zh-CN", "TW" to "zh-TW", "HK" to "zh-HK", "TH" to "th-TH",
        "VN" to "vi-VN", "ID" to "id-ID", "MY" to "ms-MY", "PH" to "en-PH", "MX" to "es-MX", "AR" to "es-AR",
        "CL" to "es-CL", "CO" to "es-CO", "PE" to "es-PE", "AE" to "ar-AE", "SA" to "ar-SA", "IL" to "he-IL",
        "EG" to "ar-EG", "HU" to "hu-HU", "RO" to "ro-RO", "BG" to "bg-BG", "HR" to "hr-HR", "SK" to "sk-SK",
        "SI" to "sl-SI", "LT" to "lt-LT", "LV" to "lv-LV", "EE" to "et-EE", "IS" to "is-IS", "MT" to "en-MT"
    )

    /**
     * Asks a geo-IP endpoint through the login proxy itself. Returns null on any
     * failure; the job then runs without timezone/WebRTC alignment.
     */
    fun fetch(proxy: ProxyEntry, timeoutMs: Long = 3500): ProxyProfile? {
        val client = try {
            buildClient(proxy, timeoutMs)
        } catch (_: Exception) {
            return null
        }
        for (url in ENDPOINTS) {
            try {
                val request = Request.Builder()
                    .url(url)
                    .header("User-Agent", BROWSER_UA)
                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-store")
                    .build()
                client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use
                    val body = response.body?.string() ?: return@use
                    val profile = parseProxyProfile(body)
                    if (profile != null) return profile
                }
            } catch (_: Exception) {
                // Try the next endpoint.
            }
        }
        return null
    }

    private fun buildClient(proxy: ProxyEntry, timeoutMs: Long): OkHttpClient {
        val address = InetSocketAddress(proxy.host, proxy.port)
        val builder = OkHttpClient.Builder()
            .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
        if (proxy.scheme == "socks5") {
            builder.proxy(Proxy(Proxy.Type.SOCKS, address))
        } else {
            builder.proxy(Proxy(Proxy.Type.HTTP, address))
            if (proxy.hasCredentials) {
                builder.proxyAuthenticator { _, response ->
                    if (response.code == 407) {
                        response.request.newBuilder()
                            .header("Proxy-Authorization", Credentials.basic(proxy.username, proxy.password))
                            .build()
                    } else {
                        null
                    }
                }
            }
        }
        return builder.build()
    }

    /** Accepts both ipwho.is (timezone.id) and ipinfo.io (timezone string) shapes. */
    fun parseProxyProfile(body: String): ProxyProfile? {
        return try {
            val json = JSONObject(body)
            val ip = json.optString("ip", "").trim()
            if (!validIp(ip)) return null
            val timezone = when (val value = json.opt("timezone")) {
                is JSONObject -> value.optString("id", "")
                is String -> value
                else -> ""
            }.trim()
            if (timezone.isEmpty()) return null
            try {
                ZoneId.of(timezone)
            } catch (_: Exception) {
                return null
            }
            val rawCountry = json.optString("country_code", "").ifBlank { json.optString("country", "") }.trim()
            val country = if (Regex("^[A-Za-z]{2}$").matches(rawCountry)) rawCountry.uppercase() else ""
            val locale = if (country.isNotEmpty()) COUNTRY_LOCALES[country].orEmpty() else ""
            ProxyProfile(timezone, ip, locale)
        } catch (_: Exception) {
            null
        }
    }

    private fun validIp(ip: String): Boolean {
        if (ip.isEmpty() || ip.length > 45) return false
        if (ip.contains(':')) {
            return ip.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' || it == ':' || it == '.' }
        }
        val parts = ip.split('.')
        if (parts.size != 4) return false
        return parts.all { part ->
            part.isNotEmpty() && part.length <= 3 && part.all { it.isDigit() } &&
                (part.toIntOrNull() ?: -1) in 0..255
        }
    }
}
