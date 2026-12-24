package com.poliswag.passport

/** One proxy for PTC logins. [rule] is what the WebView is given; it never holds credentials. */
data class ProxyEntry(
    val scheme: String,
    val host: String,
    val port: Int,
    val username: String = "",
    val password: String = "",
    /** The proxy changes its IP by itself: it never rests after a failure. */
    val rotating: Boolean = false,
    /** Optional geo hints: timezone is applied to the page; locale is informational. */
    val timezone: String = "",
    val locale: String = ""
) {
    val rule: String get() = "$scheme://${if (host.contains(':')) "[$host]" else host}:$port"

    /** Safe to show in logs: no username or password. */
    val label: String get() = "$scheme $host:$port${if (rotating) " (rotating)" else ""}"

    val hasCredentials: Boolean get() = username.isNotEmpty()
}

data class ProxyParseResult(
    val proxies: List<ProxyEntry>,
    val errors: List<String>,
    val local: Boolean = false,
    /** The text was not blank. Blank text asks for no proxy at all. */
    val hasText: Boolean = true
) {
    /**
     * The routes for logins, in turn: null is the device's own connection. A LOCAL line
     * adds it in front of the proxies. Blank text means only the own connection; a list
     * with no valid proxy and no LOCAL line has no routes, so logins are refused.
     */
    val routes: List<ProxyEntry?>
        get() = when {
            proxies.isNotEmpty() -> (if (local) listOf(null) else emptyList<ProxyEntry?>()) + proxies
            local || !hasText -> listOf(null)
            else -> emptyList()
        }
}

object Proxies {
    const val SESSION_PLACEHOLDER = "{session}"
    private val SCHEMES = setOf("http", "https", "socks5")
    private val ROTATING = Regex("^rotating\\s+", RegexOption.IGNORE_CASE)

    /**
     * Parses one proxy per line. Accepted forms:
     *   host:port
     *   host:port:user:pass
     *   user:pass@host:port
     *   http://, https:// or socks5:// in front of any of the above
     *   ROTATING in front of any of the above: a proxy that changes its IP by itself
     *   LOCAL: the device's own connection, as one more route
     * Blank lines and lines starting with # are skipped. Errors name the line number
     * only, never its text, because a line can hold a password.
     */
    fun parseList(text: String): ProxyParseResult {
        val proxies = mutableListOf<ProxyEntry>()
        val errors = mutableListOf<String>()
        var local = false
        text.lines().forEachIndexed { index, rawLine ->
            val line = rawLine.trim()
            if (line.isEmpty() || line.startsWith("#")) return@forEachIndexed
            if (line.equals("LOCAL", ignoreCase = true)) {
                local = true
                return@forEachIndexed
            }
            try {
                val proxy = parseLine(line)
                // WebView keeps the first user of a host:port and sends it for all others too,
                // so a second user there would leave through the first user's exit.
                require(proxies.none { it.rule == proxy.rule && routeKey(it) != routeKey(proxy) }) {
                    "this host:port is already on the list with a different user or password; only the first is used"
                }
                proxies.add(proxy)
            } catch (e: IllegalArgumentException) {
                errors.add("line ${index + 1}: ${e.message}")
            }
        }
        return ProxyParseResult(proxies, errors, local, text.isNotBlank())
    }

    fun parseLine(line: String): ProxyEntry {
        val tokens = line.trim().split(Regex("\\s+")).toMutableList()
        val annotations = mutableListOf<String>()
        while (tokens.size > 1 && tokens.last().matches(Regex("(?i)^(tz|lang)=.*"))) {
            annotations.add(0, tokens.removeAt(tokens.size - 1))
        }
        require(tokens.size == 1 || (tokens.size == 2 && tokens[0].equals("ROTATING", ignoreCase = true))) {
            "unexpected text after proxy"
        }
        var rest = tokens.joinToString(" ")
        var timezone = ""
        var locale = ""
        for (token in annotations) {
            val key = token.substringBefore('=').lowercase()
            val value = token.substringAfter('=')
            if (key == "tz") {
                require(Regex("^[A-Za-z0-9_+\\-]+(/[A-Za-z0-9_+\\-]+)*$").matches(value)) { "bad timezone" }
                timezone = value
            } else {
                require(Regex("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$").matches(value)) { "bad locale" }
                locale = value
            }
        }
        val rotating = ROTATING.containsMatchIn(rest)
        if (rotating) rest = rest.replace(ROTATING, "")
        var scheme = "http"
        val schemeEnd = rest.indexOf("://")
        if (schemeEnd >= 0) {
            scheme = rest.substring(0, schemeEnd).lowercase()
            require(scheme in SCHEMES) { "scheme must be http, https or socks5" }
            rest = rest.substring(schemeEnd + 3)
        }
        rest = rest.trimEnd('/')

        var username = ""
        var password = ""
        var hostPort = rest
        // The password may itself contain '@', so split on the last one.
        val at = rest.lastIndexOf('@')
        if (at >= 0) {
            val creds = rest.substring(0, at)
            hostPort = rest.substring(at + 1)
            val colon = creds.indexOf(':')
            require(colon > 0) { "expected user:pass before @" }
            username = creds.substring(0, colon)
            password = creds.substring(colon + 1)
        } else if (!rest.startsWith("[")) {
            // host:port:user:pass (the password may contain ':')
            val parts = rest.split(":", limit = 4)
            if (parts.size == 4) {
                hostPort = parts[0] + ":" + parts[1]
                username = parts[2]
                password = parts[3]
            }
        }

        val host: String
        val portText: String
        if (hostPort.startsWith("[")) { // [ipv6]:port
            val close = hostPort.indexOf(']')
            require(close > 1 && hostPort.getOrNull(close + 1) == ':') { "expected [ipv6]:port" }
            host = hostPort.substring(1, close)
            portText = hostPort.substring(close + 2)
        } else {
            val colon = hostPort.lastIndexOf(':')
            require(colon > 0) { "expected host:port" }
            host = hostPort.substring(0, colon)
            portText = hostPort.substring(colon + 1)
        }
        require(host.isNotEmpty() && host.none { it.isWhitespace() || it == '/' || it == '@' }) { "bad host" }
        val port = portText.toIntOrNull()
        require(port != null && port in 1..65535) { "bad port" }
        // Android's WebView cannot log in to a SOCKS proxy.
        require(!(scheme == "socks5" && username.isNotEmpty())) {
            "socks5 with a username is not supported; use an http proxy or IP-allowlisted socks5"
        }
        return ProxyEntry(scheme, host.lowercase(), port, username, password, rotating, timezone, locale)
    }

    const val DIRECT = "direct"

    /**
     * True when the proxy's username or password carries the `{session}` placeholder.
     * The app replaces it with a stable per-worker, per-route token so a provider's
     * sticky-session username syntax keeps one exit IP for all requests of a login.
     */
    fun usesSessionTemplate(proxy: ProxyEntry): Boolean =
        proxy.username.contains(SESSION_PLACEHOLDER) || proxy.password.contains(SESSION_PLACEHOLDER)

    fun withSession(proxy: ProxyEntry, sessionId: String): ProxyEntry =
        if (!usesSessionTemplate(proxy) || sessionId.isEmpty()) {
            proxy
        } else {
            proxy.copy(
                username = proxy.username.replace(SESSION_PLACEHOLDER, sessionId),
                password = proxy.password.replace(SESSION_PLACEHOLDER, sessionId)
            )
        }

    /** Replaces `{session}` with a deterministic token for this worker and route. */
    fun resolveSession(proxy: ProxyEntry, workerId: String, route: String): ProxyEntry {
        if (!usesSessionTemplate(proxy)) return proxy
        val seed = "$workerId|$route|${proxy.username}|${proxy.password}"
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest(seed.toByteArray(Charsets.UTF_8))
        val sessionId = digest.joinToString("") { "%02x".format(it) }.take(10)
        return withSession(proxy, sessionId)
    }

    /**
     * Names the way a login goes out: the proxy's rule, or [DIRECT]. Used in logs and
     * for the route field sent to the helper; never holds credentials.
     */
    fun routeOf(proxy: ProxyEntry?): String = proxy?.rule ?: DIRECT

    /**
     * The key for all state that belongs to one exit: [DIRECT], or the rule with the
     * username and password, because two proxies on the same host:port with different
     * credentials are different exits. Never show it in a log or a message.
     */
    fun routeKey(proxy: ProxyEntry?): String =
        if (proxy == null) {
            DIRECT
        } else {
            // The lengths keep the key unambiguous when a credential holds the separator.
            "${proxy.rule}|${proxy.username.length}:${proxy.username}|${proxy.password.length}:${proxy.password}"
        }

    /**
     * The key for per-exit bot-check state also includes the explicit TZ=/LANG= hints:
     * changing a hint changes the page environment that earned the cookies.
     */
    fun stateKey(proxy: ProxyEntry?): String =
        if (proxy == null) {
            DIRECT
        } else {
            "${routeKey(proxy)}|${proxy.timezone.length}:${proxy.timezone}|${proxy.locale.length}:${proxy.locale}"
        }
}
