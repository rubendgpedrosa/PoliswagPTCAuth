package com.poliswag.passport

import org.json.JSONObject
import java.net.URLEncoder

sealed class IncomingMessage {
    data class Job(
        val id: String,
        val username: String,
        val password: String,
        val url: String,
        val timeoutMs: Long = 70_000L
    ) : IncomingMessage()

    data class Cancel(
        val id: String,
        val status: String
    ) : IncomingMessage()

    /** The helper's own version and the newest released one ("" if it does not know). */
    data class Info(
        val helperVersion: String,
        val latestVersion: String
    ) : IncomingMessage()

    /** The helper's proxy list (PROXIES_FILE): replaces the worker's own. */
    data class Proxies(val text: String) : IncomingMessage()
}

object Protocol {
    const val CLOSE_CODE_REPLACED = 4001

    const val STATUS_SUCCESS = "SUCCESS"
    const val STATUS_INVALID = "INVALID"
    const val STATUS_BANNED = "BANNED"
    const val STATUS_ERROR = "ERROR"

    /** PTC itself answered 403: the 403 does not say which of the three it is. */
    const val PTC_REFUSED =
        "refused by PTC after the login was sent (HTTP 403): account, connection or cookies"

    fun parseIncoming(text: String): IncomingMessage? {
        val obj = try {
            JSONObject(text)
        } catch (_: Exception) {
            return null
        }
        return when (obj.optString("type", "")) {
            "job" -> {
                val id = obj.optString("id", "")
                if (id.isEmpty()) return null
                IncomingMessage.Job(
                    id = id,
                    username = obj.optString("username", ""),
                    password = obj.optString("password", ""),
                    url = obj.optString("url", ""),
                    timeoutMs = obj.optLong("timeout_ms", 70_000L).takeIf { it > 0 } ?: 70_000L
                )
            }
            "cancel" -> {
                val id = obj.optString("id", "")
                if (id.isEmpty()) return null
                val status = obj.optString("status", "CANCELLED").ifEmpty { "CANCELLED" }
                IncomingMessage.Cancel(id = id, status = status)
            }
            "proxies" -> if (obj.has("proxies")) IncomingMessage.Proxies(obj.optString("proxies", "")) else null
            "info" -> IncomingMessage.Info(
                helperVersion = obj.optString("helper_version", ""),
                latestVersion = obj.optString("latest_version", "")
            )
            else -> null
        }
    }

    fun serializeResult(
        id: String,
        status: String,
        loginCode: String? = null,
        reason: String? = null,
        category: String? = null,
        routeFailed: Boolean = false,
        engine: String? = null,
        route: String? = null
    ): String {
        val obj = JSONObject()
            .put("type", "result")
            .put("id", id)
            .put("status", status)
        if (!loginCode.isNullOrEmpty()) {
            obj.put("login_code", loginCode)
        }
        if (!reason.isNullOrEmpty()) obj.put("reason", reason.take(240))
        if (!category.isNullOrEmpty()) obj.put("category", category)
        if (routeFailed) obj.put("route_failed", true)
        if (!engine.isNullOrEmpty()) obj.put("engine", engine.take(80))
        if (!route.isNullOrEmpty()) obj.put("route", route)
        return obj.toString()
    }

    /** Short machine-readable outcome label for helper statistics. */
    fun outcomeCategory(status: String, reason: String?, routeFailed: Boolean): String {
        if (status == STATUS_SUCCESS) return "success"
        if (status == STATUS_INVALID) return "invalid"
        if (status == STATUS_BANNED) return "banned"
        val r = reason.orEmpty().lowercase()
        return when {
            r.contains("timeout") && (r.contains("local") || r.contains("queue")) -> "local_timeout"
            r.contains("no captcha") -> "no_captcha"
            r.contains("imperva") || r.contains("bot check") || r.contains("blocked") -> "blocked"
            r.contains("proxy") && (r.contains("refused") || r.contains("could not") || r.contains("apply")) -> "proxy"
            r.contains("page load error") -> "load_error"
            r.contains("render process") -> "crashed"
            routeFailed -> "route_failed"
            r.isNotEmpty() -> "error"
            else -> "unknown"
        }
    }

    fun serializeChallenge(id: String): String {
        return JSONObject()
            .put("type", "challenge")
            .put("id", id)
            .toString()
    }

    fun serializeCapabilities(engine: String, manualLogin: Boolean): String {
        return JSONObject()
            .put("type", "capabilities")
            .put("client", "android")
            .put("engine", engine.take(80))
            .put("trusted_input", true)
            .put("manual_login", manualLogin)
            .toString()
    }

    /** Says in plain words why connecting to the helper failed, and what to check. */
    fun describeConnectFailure(httpCode: Int?, error: Throwable?): String = when {
        httpCode == 403 -> "helper refused this worker: check the Worker Token (and that WORKER_TOKEN is set on the helper)"
        httpCode == 400 -> "helper rejected the worker ID"
        httpCode != null -> "that address answered HTTP $httpCode: check the Helper URL (it should end in /ws)"
        error is java.net.UnknownHostException -> "helper address not found: check the Helper URL"
        error is java.net.ConnectException -> "cannot reach the helper: is it running, and is the address and port right?"
        error is java.net.SocketTimeoutException -> "helper did not answer: check the address, the port and the firewall"
        error is javax.net.ssl.SSLException -> "secure connection failed: check the certificate, or use ws:// on your own network"
        else -> error?.javaClass?.simpleName ?: "connection error"
    }

    // The token is never put in the URL: reverse proxies log URLs. It goes in the
    // Authorization header instead.
    fun buildWebSocketUrl(baseUrl: String, workerId: String, client: String? = null): String {
        val trimmed = baseUrl.trim()
        require(trimmed.startsWith("ws://", ignoreCase = true) || trimmed.startsWith("wss://", ignoreCase = true)) {
            "Helper URL must start with ws:// or wss://"
        }
        val sep = if (trimmed.contains("?")) "&" else "?"
        val encodedWorker = encodeQueryParam(workerId)
        val sb = StringBuilder(trimmed)
            .append(sep)
            .append("worker=")
            .append(encodedWorker)
        if (!client.isNullOrBlank()) {
            sb.append("&client=").append(encodeQueryParam(client))
        }
        return sb.toString()
    }

    /**
     * Names who refused a main-frame 403/429/503, from its headers. An Imperva edge
     * block carries x-iinfo with B15 and a content-type without a charset; the PTC
     * login answers through Imperva too, so x-iinfo alone proves nothing.
     */
    fun blockReason(code: Int, headers: Map<String, String>): String {
        val h = headers.mapKeys { it.key.lowercase() }
        val iinfo = h["x-iinfo"].orEmpty()
        val type = h["content-type"].orEmpty()
        return when {
            code == 403 && Regex("\\bB15\\b").containsMatchIn(iinfo) && !type.contains("charset", ignoreCase = true) ->
                "blocked by Imperva (HTTP 403): this IP is refused"
            code == 403 && iinfo.isNotEmpty() ->
                PTC_REFUSED
            else -> "HTTP $code on the login"
        }
    }

    fun shortId(id: String?): String {
        return if (id.isNullOrEmpty()) "unknown" else id.take(8)
    }

    private fun encodeQueryParam(value: String): String {
        return URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")
    }
}
