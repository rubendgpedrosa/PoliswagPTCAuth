package com.poliswag.passport

import android.graphics.Typeface
import android.os.Bundle
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Shows the login page of a job that needs a captcha solved by hand. The page lives
 * in the process that runs the login, so each slot has its own copy of this screen
 * in its own process (see Parallel).
 */
open class ChallengeActivity : AppCompatActivity() {
    private lateinit var headerText: TextView
    private lateinit var webViewContainer: FrameLayout
    private var attachedSession: ChallengeSession? = null

    private val challengeListener: (ChallengeSession?) -> Unit = { session ->
        if (session == null) {
            detachWebView()
            finish()
        } else if (attachedSession?.jobId != session.jobId) {
            attachSession(session)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        val pad = (12 * resources.displayMetrics.density).toInt()
        root.setBackgroundColor(Ui.BACKGROUND)
        headerText = TextView(this).apply {
            text = "PTC challenge needs attention"
            textSize = 15f
            setTextColor(Ui.GOLD)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(pad, pad, pad, pad)
        }
        root.addView(headerText)

        webViewContainer = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        root.addView(webViewContainer)
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        WorkerState.addChallengeListener(challengeListener)
    }

    override fun onStop() {
        WorkerState.removeChallengeListener(challengeListener)
        detachWebView()
        super.onStop()
    }

    private fun attachSession(session: ChallengeSession) {
        detachWebView()
        attachedSession = session
        headerText.text = "Solve PTC challenge for ${session.username}"

        val wv = session.webView
        (wv.parent as? ViewGroup)?.removeView(wv)
        session.onAttachContext(this)
        webViewContainer.addView(
            wv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
    }

    private fun detachWebView() {
        val session = attachedSession ?: return
        attachedSession = null
        val wv = session.webView
        if (wv.parent === webViewContainer) {
            webViewContainer.removeView(wv)
        }
        session.onDetachContext()
    }
}

class ChallengeActivity1 : ChallengeActivity()
class ChallengeActivity2 : ChallengeActivity()
class ChallengeActivity3 : ChallengeActivity()
class ChallengeActivity4 : ChallengeActivity()
class ChallengeActivity5 : ChallengeActivity()
class ChallengeActivity6 : ChallengeActivity()
class ChallengeActivity7 : ChallengeActivity()
class ChallengeActivity8 : ChallengeActivity()
class ChallengeActivity9 : ChallengeActivity()
class ChallengeActivity10 : ChallengeActivity()
class ChallengeActivity11 : ChallengeActivity()
class ChallengeActivity12 : ChallengeActivity()
class ChallengeActivity13 : ChallengeActivity()
class ChallengeActivity14 : ChallengeActivity()
class ChallengeActivity15 : ChallengeActivity()

object ChallengeScreens {
    private val extra: List<Class<out ChallengeActivity>> = listOf(
        ChallengeActivity1::class.java,
        ChallengeActivity2::class.java,
        ChallengeActivity3::class.java,
        ChallengeActivity4::class.java,
        ChallengeActivity5::class.java,
        ChallengeActivity6::class.java,
        ChallengeActivity7::class.java,
        ChallengeActivity8::class.java,
        ChallengeActivity9::class.java,
        ChallengeActivity10::class.java,
        ChallengeActivity11::class.java,
        ChallengeActivity12::class.java,
        ChallengeActivity13::class.java,
        ChallengeActivity14::class.java,
        ChallengeActivity15::class.java,
    )

    /** The captcha screen that runs in the same process as slot [slot]. */
    fun forSlot(slot: Int): Class<out ChallengeActivity> = extra.getOrNull(slot - 1) ?: ChallengeActivity::class.java
}
