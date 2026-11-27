package com.poliswag.passport

/**
 * Compares release versions like "1.2.0". The app never asks the internet which
 * version is newest: the helper checks once a day and tells its workers.
 */
object Versions {
    const val RELEASES_URL = "https://github.com/rubendgpedrosa/PoliswagPTCAuth/releases/latest"

    /** "1.2.3" as numbers; a leading "v" and anything after "-" or "+" are ignored. Null if it is not a version. */
    fun parse(text: String?): List<Int>? {
        val core = (text ?: "").trim().removePrefix("v").substringBefore('-').substringBefore('+')
        if (core.isEmpty()) return null
        val fields = core.split(".")
        if (fields.size > 3) return null
        val numbers = fields.map { it.toIntOrNull()?.takeIf { n -> n >= 0 } ?: return null }
        return numbers + List(3 - numbers.size) { 0 }
    }

    /** True when [candidate] is a later version than [current]. Text that is not a version is never newer. */
    fun newer(candidate: String?, current: String?): Boolean {
        val a = parse(candidate) ?: return false
        val b = parse(current) ?: return false
        for (i in a.indices) {
            if (a[i] != b[i]) return a[i] > b[i]
        }
        return false
    }
}
