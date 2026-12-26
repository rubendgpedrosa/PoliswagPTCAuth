package android.os

/** A Bundle that works in the JVM tests: every call on the one in android.jar does nothing. */
class Bundle {
    private val values = HashMap<String, Any?>()

    fun putString(key: String?, value: String?) { values[key!!] = value }
    fun putBoolean(key: String?, value: Boolean) { values[key!!] = value }
    fun putInt(key: String?, value: Int) { values[key!!] = value }
    fun putLong(key: String?, value: Long) { values[key!!] = value }
    fun getString(key: String?): String? = values[key] as String?
    fun getBoolean(key: String?): Boolean = values[key] as Boolean? ?: false
    fun getBoolean(key: String?, fallback: Boolean): Boolean = values[key] as Boolean? ?: fallback
    fun getInt(key: String?): Int = values[key] as Int? ?: 0
    fun getLong(key: String?, fallback: Long): Long = values[key] as Long? ?: fallback
}
