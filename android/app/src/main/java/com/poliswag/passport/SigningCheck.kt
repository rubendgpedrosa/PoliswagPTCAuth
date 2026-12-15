package com.poliswag.passport

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import java.security.MessageDigest

/**
 * Optional release hardening: when the build sets POLISWAG_CERT_SHA256, refuse to
 * run if the APK was re-signed with another certificate. This catches casual
 * repackaging; it is defense-in-depth, not a tamper-proof boundary.
 */
object SigningCheck {
    fun normalizeHex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    fun check(context: Context?, expected: String = BuildConfig.EXPECTED_SIGNER_SHA256): Boolean {
        val wanted = expected.trim().lowercase().replace(":", "")
        if (wanted.isEmpty()) return true
        val ctx = context ?: return false
        val actual = currentSignerSha256(ctx) ?: return false
        return actual.equals(wanted, ignoreCase = true)
    }

    fun currentSignerSha256(context: Context): String? = try {
        val pm = context.packageManager
        val cert = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val info = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signing = info.signingInfo
            if (signing == null) null else {
                val signers = if (signing.hasMultipleSigners()) {
                    signing.apkContentsSigners
                } else {
                    signing.signingCertificateHistory
                }
                signers?.firstOrNull()
            }
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
                .signatures?.firstOrNull()
        }
        cert?.let { normalizeHex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray())) }
    } catch (_: Exception) {
        null
    }
}
