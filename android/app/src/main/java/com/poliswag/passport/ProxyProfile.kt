package com.poliswag.passport

import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Proxy
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/** The proxy exit's timezone and IP, used to keep the page's timezone/WebRTC consistent. */
data class ProxyProfile(val timezone: String, val exitIp: String)

object ProxyProfileLookup {
    private const val BROWSER_UA =
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    private val ENDPOINTS = listOf("https://ipwho.is/", "https://ipinfo.io/json")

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
            ProxyProfile(timezone, ip)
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
