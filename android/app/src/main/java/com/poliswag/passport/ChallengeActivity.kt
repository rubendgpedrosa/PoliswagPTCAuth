package com.poliswag.passport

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

        val pad = Ui.dp(this, Ui.GUTTER_DP)
        root.setBackgroundColor(Ui.BACKGROUND)
        // A challenge has to be handled now: urgent, and in the display face so it reads
        // from across the room on the one screen the person is called to. The hairline
        // under it is the header's edge, not a box around the title.
        headerText = TextView(this).apply {
            text = "PTC challenge needs attention"
            textSize = Ui.TEXT_FIGURE_LG
            setTextColor(Ui.URGENT)
            typeface = Ui.display(this@ChallengeActivity)
            letterSpacing = -0.02f
            includeFontPadding = false
            setPadding(pad, Ui.dp(this@ChallengeActivity, Ui.TOP_GUTTER_DP), pad, pad)
        }
        root.addView(headerText)
        root.addView(Ui.hairline(this))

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
        headerText.text = if (session.manual) {
            "Sign in to PTC for ${session.username}"
        } else {
            "Solve PTC challenge for ${session.username}"
        }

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

object ChallengeScreens {
    /** The captcha screen that runs in the same process as slot [slot] (see SlotProcesses.kt). */
    @Suppress("UNCHECKED_CAST")
    fun forSlot(slot: Int): Class<out ChallengeActivity> {
        if (slot == 0) return ChallengeActivity::class.java
        require(slot in 1 until Parallel.MAX) { "no process for slot $slot" }
        return Class.forName("com.poliswag.passport.ChallengeActivity$slot") as Class<out ChallengeActivity>
    }
}
