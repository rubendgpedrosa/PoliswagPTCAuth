package com.poliswag.passport

import android.content.SharedPreferences
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** What today's logins produced: every result, the successes, the failures, the captchas. */
data class AccountTally(
    val total: Int = 0,
    val success: Int = 0,
    val failed: Int = 0,
    val challenged: Int = 0
)

/**
 * [AccountTally] for the local calendar day.
 *
 * The day is stored beside the counts, so a worker stop, a restart or a reboot does not
 * zero them: the first read or write after midnight drops yesterday and starts again at
 * zero. Every key lives here, so the counts are one thing to keep rather than five keys
 * to remember.
 */
class DailyTally(
    private val prefs: SharedPreferences,
    private val now: () -> Long = System::currentTimeMillis
) {
    private val lock = Any()

    /** Today's counts. A stored day that is not today reads as zero. */
    fun today(): AccountTally = synchronized(lock) {
        rollIfNeeded()
        read()
    }

    /** One finished login. Any status that is not a success counts as a failure. */
    fun recordResult(success: Boolean): AccountTally = synchronized(lock) {
        rollIfNeeded()
        val current = read()
        write(
            current.copy(
                total = current.total + 1,
                success = current.success + if (success) 1 else 0,
                failed = current.failed + if (success) 0 else 1
            )
        )
    }

    /** A captcha was reported for a login, whatever that login ends up doing. */
    fun recordChallenge(): AccountTally = synchronized(lock) {
        rollIfNeeded()
        val current = read()
        write(current.copy(challenged = current.challenged + 1))
    }

    private fun read(): AccountTally = AccountTally(
        total = prefs.getInt(KEY_TOTAL, 0),
        success = prefs.getInt(KEY_SUCCESS, 0),
        failed = prefs.getInt(KEY_FAILED, 0),
        challenged = prefs.getInt(KEY_CHALLENGED, 0)
    )

    private fun write(tally: AccountTally): AccountTally {
        prefs.edit()
            .putString(KEY_DAY, dayKey(now()))
            .putInt(KEY_TOTAL, tally.total)
            .putInt(KEY_SUCCESS, tally.success)
            .putInt(KEY_FAILED, tally.failed)
            .putInt(KEY_CHALLENGED, tally.challenged)
            .apply()
        return tally
    }

    private fun rollIfNeeded() {
        if (prefs.getString(KEY_DAY, null) != dayKey(now())) write(AccountTally())
    }

    private fun dayKey(millis: Long): String = dayFormat.format(Date(millis))

    private companion object {
        val dayFormat = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        const val KEY_DAY = "tally_day"
        const val KEY_TOTAL = "tally_total"
        const val KEY_SUCCESS = "tally_success"
        const val KEY_FAILED = "tally_failed"
        const val KEY_CHALLENGED = "tally_challenged"
    }
}
