package com.poliswag.passport

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.widget.NestedScrollView

/**
 * The console: what the worker is doing, what it has done today, and what it said.
 *
 * One screen of three blocks in a fixed order — status, the day's accounts, the log —
 * with the way into Settings in the header and nothing configurable on the page. The
 * status block keeps its one big figure and one action row so that the strip and several
 * log lines are always on the first screen; the log takes whatever height is left and
 * scrolls inside itself.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var prefs: WorkerPreferences

    private lateinit var updateText: TextView
    private lateinit var statusText: TextView
    private lateinit var statusDot: View
    private lateinit var statusDetailText: TextView
    private lateinit var jobInfoText: TextView
    private lateinit var startStopButton: Button
    private lateinit var openChallengeButton: Button

    private lateinit var tallyTotal: TextView
    private lateinit var tallyDone: TextView
    private lateinit var tallyFailed: TextView
    private lateinit var tallyChallenged: TextView

    private lateinit var logArea: Ui.LogWell
    private lateinit var logWell: NestedScrollView
    private lateinit var logEmpty: TextView
    private lateinit var logText: TextView

    private var isRunning = false
    private var challengeSlots: List<Int> = emptyList()

    private val stateListener: (WorkerSnapshot) -> Unit = { snap -> renderState(snap) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = WorkerPreferences(this)
        setContentView(buildUi())
        requestNotificationsPermissionIfNeeded()
    }

    override fun onStart() {
        super.onStart()
        // What the helper said last time, until it says again.
        if (WorkerState.snapshot().latestVersion.isEmpty()) WorkerState.updateLatestVersion(prefs.latestVersion)
        WorkerState.addStateListener(stateListener)
        // The counts outlive the worker: show today's before anything else arrives.
        WorkerState.updateTally(prefs.tally.today())
    }

    override fun onStop() {
        WorkerState.removeStateListener(stateListener)
        super.onStop()
    }

    private fun buildUi(): View {
        window.statusBarColor = Ui.BACKGROUND
        window.navigationBarColor = Ui.BACKGROUND

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        // Header: the mark, the wordmark over its meta line, the live dot, and the one
        // way into the settings. The wordmark gives up size (and the mark its place)
        // before the row gives up a control.
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(Ui.GUTTER_DP), dp(Ui.TOP_GUTTER_DP), dp(Ui.GUTTER_DP), dp(Ui.GAP_DP))
        }
        val badge = Ui.badge(this)
        header.addView(badge)
        val headerText = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        headerText.addView(Ui.title(this, "PTC AUTH"))
        headerText.addView(Ui.body(this, "PTC login worker").apply {
            textSize = Ui.TEXT_LABEL
            setPadding(0, dp(2), 0, 0)
        })
        header.addView(headerText)

        statusDot = Ui.dot(this, Ui.INK_SUBTLE).apply {
            layoutParams = LinearLayout.LayoutParams(dp(6), dp(6)).apply { leftMargin = dp(Ui.GAP_DP) }
        }
        header.addView(statusDot)

        root.addView(header)
        root.addView(Ui.hairline(this))

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(Ui.GUTTER_DP), 0, dp(Ui.GUTTER_DP), dp(Ui.GUTTER_DP))
        }
        root.addView(content)

        // Status: an eyebrow, the page's one hero figure with no panel around it, then
        // the one line that qualifies it.
        content.addView(Ui.eyebrow(this, "Status").apply {
            setPadding(0, dp(Ui.SECTION_GAP_DP), 0, 0)
        })
        statusText = TextView(this)
        Ui.hero(statusText, "Stopped")
        content.addView(statusText)

        statusDetailText = TextView(this).apply {
            textSize = Ui.TEXT_LABEL
            typeface = Ui.strong(this@MainActivity)
            includeFontPadding = false
            setTextColor(Ui.INK_SUBTLE)
            visibility = View.GONE
            setPadding(0, dp(6), 0, 0)
        }
        content.addView(statusDetailText)
        jobInfoText = TextView(this).apply {
            textSize = Ui.TEXT_BODY
            typeface = Ui.reading(this@MainActivity)
            fontFeatureSettings = "tnum"
            setTextColor(Ui.INK_LABEL)
            visibility = View.GONE
            setPadding(0, dp(6), 0, 0)
        }
        content.addView(jobInfoText)

        // Shown only when the helper has told us of a newer release: pending, so gold on
        // a tinted panel rather than a plain sentence.
        updateText = TextView(this).apply {
            textSize = Ui.TEXT_BODY
            typeface = Ui.strong(this@MainActivity)
            setTextColor(Ui.MARK)
            background = Ui.rounded(Ui.GOLD_TINT, Ui.RADIUS_CONTROL, this@MainActivity, Ui.GOLD_LINE)
            setPadding(dp(Ui.GAP_DP), dp(10), dp(Ui.GAP_DP), dp(10))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(Ui.GAP_DP) }
            setOnClickListener {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Versions.RELEASES_URL)))
                } catch (_: Exception) {
                    Toast.makeText(this@MainActivity, Versions.RELEASES_URL, Toast.LENGTH_LONG).show()
                }
            }
        }
        content.addView(updateText)

        // The action row: the cog that opens Settings as a square beside the wide action,
        // which keeps the frequent tap on the broad side of the row.
        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(Ui.SECTION_GAP_DP), 0, 0)
        }
        actions.addView(Ui.iconButton(this, R.drawable.ic_settings, "Settings").apply {
            layoutParams = LinearLayout.LayoutParams(
                dp(Ui.ACTION_HEIGHT_DP),
                dp(Ui.ACTION_HEIGHT_DP)
            ).apply { rightMargin = dp(Ui.GAP_SM_DP) }
            setOnClickListener {
                startActivity(Intent(this@MainActivity, SettingsActivity::class.java))
            }
        })
        startStopButton = Button(this).apply {
            text = "Start"
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            setOnClickListener { toggleWorker() }
        }
        Ui.styleButton(startStopButton, Ui.ButtonKind.PRIMARY)
        actions.addView(startStopButton)
        content.addView(actions)

        openChallengeButton = Button(this).apply {
            text = "Open PTC login"
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(Ui.GAP_SM_DP) }
            setOnClickListener {
                // With several captchas waiting, this opens them one after another.
                val slot = challengeSlots.firstOrNull() ?: return@setOnClickListener
                startActivity(Intent(this@MainActivity, ChallengeScreens.forSlot(slot)))
            }
        }
        Ui.styleButton(openChallengeButton, Ui.ButtonKind.SECONDARY)
        openChallengeButton.setTextColor(Ui.URGENT)
        content.addView(openChallengeButton)

        // The day's accounts: one lit row of four figures, hairline dividers, under the
        // same tracked label the rest of the page uses for a section.
        content.addView(Ui.sectionLabel(this, "Accounts today"))
        val strip = Ui.figureStrip(this)
        tallyTotal = addFigure(strip, "Total", Ui.INK)
        tallyDone = addFigure(strip, "Done", Ui.OK)
        tallyFailed = addFigure(strip, "Failed", Ui.DANGER)
        tallyChallenged = addFigure(strip, "Challenged", Ui.URGENT)
        content.addView(strip)

        // The log: a section heading with a neutral Clear, then the well that takes the
        // rest of the screen and scrolls inside itself.
        val logHeaderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(Ui.SECTION_GAP_DP) }
        }
        logHeaderRow.addView(Ui.sectionTitle(this, "Event log").apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        logHeaderRow.addView(Ui.ghost(this, "Clear").apply {
            setOnClickListener { WorkerState.clearLogs() }
        })
        content.addView(logHeaderRow)

        logEmpty = Ui.emptyState(this, "No events yet.").apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(96)
            ).apply { topMargin = dp(8) }
        }
        content.addView(logEmpty)

        logArea = Ui.LogWell(this, minLogDp(), maxLogDp()).apply {
            minimumHeight = dp(minLogDp())
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0
            ).apply {
                weight = 1f
                topMargin = dp(4)
            }
        }
        logWell = NestedScrollView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            background = Ui.rounded(Ui.SUNKEN, Ui.RADIUS_PANEL, this@MainActivity, Ui.LINE)
            isFillViewport = true
            setPadding(dp(Ui.PANEL_PAD_DP), dp(Ui.GAP_DP), dp(Ui.PANEL_PAD_DP), dp(Ui.GAP_DP))
            // The first paint is the empty state; the first snapshot decides after that.
            visibility = View.GONE
        }
        logText = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = Ui.TEXT_LABEL
            setTextColor(Ui.INK_MUTED)
            setLineSpacing(0f, 1.5f)
            setTextIsSelectable(true)
        }
        logWell.addView(logText)
        logArea.addView(logWell)
        content.addView(logArea)

        return NestedScrollView(this).apply {
            setBackgroundColor(Ui.BACKGROUND)
            isFillViewport = true
            addView(root)
        }
    }

    private fun addFigure(strip: LinearLayout, label: String, color: Int): TextView {
        val cell = Ui.factCell(this)
        cell.addView(Ui.factLabel(this, label))
        val value = Ui.factValue(this, "0", color)
        cell.addView(value)
        strip.addView(cell)
        return value
    }

    private fun minLogDp(): Int = 160

    /** About 45 % of the window: the log never takes more than its share of the screen. */
    private fun maxLogDp(): Int =
        (resources.configuration.screenHeightDp * 0.45f).toInt().coerceAtLeast(minLogDp())

    private fun toggleWorker() {
        if (isRunning) {
            val stopIntent = Intent(this, WorkerService::class.java).apply {
                action = WorkerService.ACTION_STOP
            }
            startService(stopIntent)
            return
        }

        // Read what Settings saved: nothing is edited on this screen any more.
        val url = prefs.helperUrl
        if (url.isBlank()) {
            Toast.makeText(this, "Set the helper address in Settings first", Toast.LENGTH_LONG).show()
            return
        }
        if (!url.startsWith("ws://", ignoreCase = true) && !url.startsWith("wss://", ignoreCase = true)) {
            Toast.makeText(this, "Helper URL must start with ws:// or wss://", Toast.LENGTH_LONG).show()
            return
        }

        val proxyList = Proxies.parseList(prefs.proxies)
        if (proxyList.errors.isNotEmpty()) {
            Toast.makeText(this, "Proxy ${proxyList.errors.first()}", Toast.LENGTH_LONG).show()
            // The helper's list can hold a bad line next to good ones: start with the good ones.
            if (proxyList.routes.isEmpty()) return
        }

        val startIntent = Intent(this, WorkerService::class.java).apply {
            action = WorkerService.ACTION_START
        }
        ContextCompat.startForegroundService(this, startIntent)
    }

    private fun renderState(snap: WorkerSnapshot) {
        isRunning = snap.isServiceRunning
        startStopButton.text = if (isRunning) "Stop" else "Start"
        Ui.styleButton(startStopButton, if (isRunning) Ui.ButtonKind.SECONDARY else Ui.ButtonKind.PRIMARY)
        challengeSlots = snap.challengeSlots

        val installed = installedVersion()
        if (Versions.newer(snap.latestVersion, installed)) {
            updateText.text = "Version ${snap.latestVersion} is available (this is $installed). Tap to open the download page."
            updateText.visibility = View.VISIBLE
        } else {
            updateText.visibility = View.GONE
        }
        openChallengeButton.visibility = if (challengeSlots.isNotEmpty()) View.VISIBLE else View.GONE

        statusText.text = snap.status.label
        Ui.setDotColor(
            statusDot,
            when (snap.status) {
                ConnectionStatus.CONNECTED -> Ui.OK
                ConnectionStatus.CONNECTING -> Ui.MARK
                ConnectionStatus.DISCONNECTED, ConnectionStatus.REPLACED -> Ui.DANGER
                ConnectionStatus.STOPPED -> Ui.INK_SUBTLE
            }
        )
        statusDetailText.text = snap.statusDetail
        statusDetailText.visibility = if (snap.statusDetail.isNotBlank()) View.VISIBLE else View.GONE

        val jobParts = mutableListOf<String>()
        if (snap.activeJobLabel != null) {
            jobParts.add("Active: ${snap.activeJobLabel}")
        }
        if (snap.queuedCount > 0) {
            jobParts.add("Queued: ${snap.queuedCount}")
        }
        if (jobParts.isNotEmpty()) {
            jobInfoText.text = jobParts.joinToString(" · ")
            jobInfoText.visibility = View.VISIBLE
        } else {
            jobInfoText.visibility = View.GONE
        }

        renderTally(snap.tally)

        val empty = snap.logs.isEmpty()
        logWell.visibility = if (empty) View.GONE else View.VISIBLE
        logEmpty.visibility = if (empty) View.VISIBLE else View.GONE
        logText.text = snap.logs.joinToString("\n")
    }

    private fun renderTally(tally: AccountTally) {
        tallyTotal.text = tally.total.toString()
        tallyDone.text = tally.success.toString()
        tallyFailed.text = tally.failed.toString()
        tallyChallenged.text = tally.challenged.toString()
    }

    private fun requestNotificationsPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    REQ_POST_NOTIFICATIONS
                )
            }
        }
    }

    private fun installedVersion(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: ""
    } catch (_: Exception) {
        ""
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val REQ_POST_NOTIFICATIONS = 100
    }
}
