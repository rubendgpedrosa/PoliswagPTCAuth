package com.poliswag.passport

import android.os.SystemClock

/**
 * Opt-in: keeps the Imperva cookies of a route after a login that worked, so the next
 * login on that route comes back as a known visitor. Any other result drops them.
 * Only Imperva cookies are kept: PTC's own session cookies would carry the last account.
 */
object ImpervaCookies {
    const val URL = "https://access.pokemon.com/"
    const val MAX_USES = 20
    const val MAX_AGE_MS = 30 * 60_000L

    private val PREFIXES = listOf(
        "visid_incap_", "incap_ses_", "incap_", "nlbi_", "reese84",
        "___utmvc", "__utmvc", "x-d-token"
    )

    data class State(val cookies: List<String>, val storageToken: String?)

    private class Entry(
        val cookies: List<String>,
        val storageToken: String?,
        val savedAt: Long,
        var uses: Int
    )

    // shortcut: kept in this process only, so each login slot has its own; share across slots if one route serves many slots.
    private val byRoute = HashMap<String, Entry>()

    /** The name=value pairs of a Cookie header that belong to Imperva. */
    fun pick(cookieHeader: String?): List<String> =
        cookieHeader.orEmpty().split(';').map { it.trim() }
            .filter { pair -> PREFIXES.any { pair.startsWith(it) } && pair.contains('=') }

    /**
     * CookieManager only gives us name=value pairs. Re-create the attributes Imperva
     * sets (HTTP-only, secure, same-site) instead of a bare Path/Secure cookie that
     * page JavaScript could see or overwrite.
     */
    fun setCookieHeader(pair: String): String =
        "$pair; Path=/; Secure; HttpOnly; SameSite=Lax"

    /** The cookies to put back for this route, or empty; counts as one use. */
    @Synchronized
    fun takeState(route: String, now: Long = SystemClock.elapsedRealtime()): State {
        val e = byRoute[route] ?: return State(emptyList(), null)
        if (now - e.savedAt > MAX_AGE_MS || e.uses >= MAX_USES) {
            byRoute.remove(route)
            return State(emptyList(), null)
        }
        e.uses += 1
        return State(e.cookies, e.storageToken)
    }

    /** The cookies to put back for this route, or empty; counts as one use. */
    @Synchronized
    fun take(route: String, now: Long = SystemClock.elapsedRealtime()): List<String> =
        takeState(route, now).cookies

    /** After a login: keep the cookies when it worked, drop them otherwise. */
    @Synchronized
    fun record(
        route: String,
        success: Boolean,
        cookieHeader: String?,
        storageToken: String? = null,
        now: Long = SystemClock.elapsedRealtime()
    ) {
        val picked = if (success) pick(cookieHeader) else emptyList()
        if (picked.isEmpty()) {
            byRoute.remove(route)
            return
        }
        val token = if (success && !storageToken.isNullOrBlank()) storageToken.trim() else null
        // A new set restarts the count; a reused set keeps counting toward MAX_USES.
        val old = byRoute[route]
        byRoute[route] = if (old != null && old.cookies == picked && old.storageToken == token) {
            Entry(picked, token, old.savedAt, old.uses)
        } else {
            Entry(picked, token, now, 0)
        }
    }

    @Synchronized
    fun clear() = byRoute.clear()
}
