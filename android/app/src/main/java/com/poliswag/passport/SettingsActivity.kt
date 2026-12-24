package com.poliswag.passport

import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.NestedScrollView

/**
 * Everything that can be set, on one screen: a back link and the title, then groups of
 * rows under tracked section labels. A row is a name on the left and, on the right, one
 * of three things — the value (which opens an editor), a switch, or a chevron when the
 * row does something at once. Hairlines separate the rows of a group and nothing rims
 * the group itself beyond its panel.
 *
 * Changes are written to [WorkerPreferences] as they are made, exactly as the console's
 * save did: the fields are the same, the clamping is the same, and nothing here connects.
 * While the worker runs the connection and login rows are read-only, because the service
 * is reading them.
 */
class SettingsActivity : AppCompatActivity() {
    private lateinit var prefs: WorkerPreferences

    private lateinit var urlValue: TextView
    private lateinit var tokenValue: TextView
    private lateinit var proxiesValue: TextView
    private lateinit var loginsValue: TextView
    private lateinit var cooldownValue: TextView
    private lateinit var workerIdValue: TextView
    private lateinit var memoryNote: TextView
    private lateinit var runningNote: TextView
    private lateinit var reuseSwitch: Switch
    private lateinit var manualSwitch: Switch
    private lateinit var fullScreenSwitch: Switch
    private lateinit var persistentSwitch: Switch

    private lateinit var batteryRow: LinearLayout
    private lateinit var batteryValue: TextView
    private lateinit var batteryChevron: ImageView
    private lateinit var overlayRow: LinearLayout
    private lateinit var overlayValue: TextView
    private lateinit var overlayChevron: ImageView

    private class Row(val view: LinearLayout, val value: TextView?, val chevron: ImageView?)

    private val configRows = mutableListOf<Row>()
    private var running = false

    private val stateListener: (WorkerSnapshot) -> Unit = { snap ->
        if (snap.isServiceRunning != running) {
            running = snap.isServiceRunning
            applyEnabled()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = WorkerPreferences(this)
        window.statusBarColor = Ui.BACKGROUND
        window.navigationBarColor = Ui.BACKGROUND
        setContentView(buildUi())
        refreshRows()
    }

    override fun onStart() {
        super.onStart()
        WorkerState.addStateListener(stateListener)
        running = WorkerState.snapshot().isServiceRunning
        applyEnabled()
    }

    override fun onStop() {
        WorkerState.removeStateListener(stateListener)
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        // Coming back from a system permission screen: the state word may have changed.
        refreshDeviceRows()
    }

    private fun buildUi(): View {
        val scroll = NestedScrollView(this).apply {
            setBackgroundColor(Ui.BACKGROUND)
            isFillViewport = true
        }
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(Ui.GUTTER_DP), dp(8), dp(Ui.GUTTER_DP), dp(32))
        }
        scroll.addView(page)

        // The way back: a chevron and a word on a 44 dp ghost target, as the console's
        // own settings screen opens.
        val back = Ui.ghost(this, "Back").apply {
            setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.ic_chevron_left, 0, 0, 0)
            compoundDrawablePadding = dp(2)
            setCompoundDrawableTintList(ColorStateList.valueOf(Ui.INK_LABEL))
            setPadding(dp(8), 0, dp(Ui.GAP_SM_DP), 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                dp(Ui.CONTROL_MIN_DP)
            ).apply { marginStart = -dp(6) }
            setOnClickListener { finish() }
        }
        page.addView(back)

        page.addView(TextView(this).apply {
            text = "Settings"
            textSize = Ui.TEXT_PAGE_TITLE
            typeface = Ui.display(this@SettingsActivity)
            letterSpacing = -0.03f
            includeFontPadding = false
            setTextColor(Ui.INK)
            androidx.core.view.ViewCompat.setAccessibilityHeading(this, true)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        })

        // Only while it applies: why the rows below do not answer.
        runningNote = Ui.body(this, "Read-only while the worker is running.").apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        page.addView(runningNote)

        // Helper: where the worker connects, and who it says it is.
        page.addView(Ui.sectionLabel(this, "Helper"))
        val helperPanel = Ui.groupPanel(this)
        page.addView(helperPanel)

        urlValue = Ui.rowValue(this, "")
        helperPanel.addView(
            row(
                label = "Helper address",
                value = urlValue,
                listening = {
                    editValue("Helper address", prefs.helperUrl, "ws://192.168.1.10:5090/ws", Field.TEXT) {
                        prefs.helperUrl = it
                    }
                }
            ).also { configRows.add(it) }.view
        )
        helperPanel.addView(Ui.rowDivider(this))

        tokenValue = Ui.rowValue(this, "").apply {
            typeface = Typeface.MONOSPACE
            textSize = Ui.TEXT_LABEL
        }
        helperPanel.addView(
            row(
                label = "Worker token",
                value = tokenValue,
                listening = {
                    editValue("Worker token", prefs.workerToken, "WORKER_TOKEN from the helper", Field.MASKED) {
                        prefs.workerToken = it
                    }
                }
            ).also { configRows.add(it) }.view
        )
        helperPanel.addView(Ui.rowDivider(this))

        proxiesValue = Ui.rowValue(this, "")
        helperPanel.addView(
            row(
                label = "Proxies",
                value = proxiesValue,
                listening = {
                    editValue("Proxies, one per line", prefs.proxies, "host:port:user:pass", Field.MULTILINE) {
                        prefs.proxies = it
                    }
                }
            ).also { configRows.add(it) }.view
        )

        // Logins: how many at once, and how long a failed route rests.
        page.addView(Ui.sectionLabel(this, "Logins"))
        val loginPanel = Ui.groupPanel(this)
        page.addView(loginPanel)

        loginsValue = Ui.rowValue(this, "")
        loginPanel.addView(
            row(
                label = "Logins at once",
                value = loginsValue,
                listening = {
                    editValue("Logins at once, in total", prefs.parallelLogins.toString(), "1", Field.NUMBER) {
                        prefs.parallelLogins = it.trim().toIntOrNull() ?: 1
                    }
                }
            ).also { configRows.add(it) }.view
        )
        loginPanel.addView(Ui.rowDivider(this))

        cooldownValue = Ui.rowValue(this, "")
        loginPanel.addView(
            row(
                label = "Rest a failed route",
                value = cooldownValue,
                listening = {
                    editValue(
                        "Minutes a failed proxy or IP rests",
                        prefs.proxyCooldownMinutes.toString(),
                        "0 = off",
                        Field.NUMBER
                    ) {
                        prefs.proxyCooldownMinutes = it.trim().toIntOrNull()
                            ?: Parallel.DEFAULT_COOLDOWN_MINUTES
                    }
                }
            ).also { configRows.add(it) }.view
        )
        loginPanel.addView(Ui.rowDivider(this))

        val reuseRow = Ui.row(this)
        reuseRow.addView(Ui.rowLabel(this, "Reuse bot-check cookies").apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            isSingleLine = false
            maxLines = 2
        })
        reuseSwitch = Switch(this).apply {
            isChecked = prefs.reuseImpervaCookies
            // The suite's toggle: a 44 x 26 dp pill, ember when on, a sunken well when off.
            setThumbResource(R.drawable.switch_thumb)
            setTrackResource(R.drawable.switch_track)
            switchMinWidth = dp(44)
            showText = false
            setOnCheckedChangeListener { _, checked -> prefs.reuseImpervaCookies = checked }
        }
        reuseRow.addView(reuseSwitch)
        loginPanel.addView(reuseRow)
        loginPanel.addView(Ui.rowDivider(this))

        val manualRow = Ui.row(this)
        manualRow.addView(Ui.rowLabel(this, "Manual login").apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            isSingleLine = false
            maxLines = 2
        })
        manualSwitch = Switch(this).apply {
            isChecked = prefs.manualLogin
            setThumbResource(R.drawable.switch_thumb)
            setTrackResource(R.drawable.switch_track)
            switchMinWidth = dp(44)
            showText = false
            setOnCheckedChangeListener { _, checked -> prefs.manualLogin = checked }
        }
        manualRow.addView(manualSwitch)
        loginPanel.addView(manualRow)
        loginPanel.addView(Ui.rowDivider(this))

        val fullScreenRow = Ui.row(this)
        fullScreenRow.addView(Ui.rowLabel(this, "Full-screen login window (blocks touch in other apps)").apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            isSingleLine = false
            maxLines = 2
        })
        fullScreenSwitch = Switch(this).apply {
            isChecked = prefs.fullScreenLoginWindow
            setThumbResource(R.drawable.switch_thumb)
            setTrackResource(R.drawable.switch_track)
            switchMinWidth = dp(44)
            showText = false
            setOnCheckedChangeListener { _, checked -> prefs.fullScreenLoginWindow = checked }
        }
        fullScreenRow.addView(fullScreenSwitch)
        loginPanel.addView(fullScreenRow)
        loginPanel.addView(Ui.rowDivider(this))

        val persistentRow = Ui.row(this)
        persistentRow.addView(Ui.rowLabel(this, "Persistent profile").apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            isSingleLine = false
            maxLines = 2
        })
        persistentSwitch = Switch(this).apply {
            isChecked = prefs.persistentProfile
            setThumbResource(R.drawable.switch_thumb)
            setTrackResource(R.drawable.switch_track)
            switchMinWidth = dp(44)
            showText = false
            setOnCheckedChangeListener { _, checked -> prefs.persistentProfile = checked }
        }
        persistentRow.addView(persistentSwitch)
        loginPanel.addView(persistentRow)

        memoryNote = TextView(this).apply {
            textSize = Ui.TEXT_LABEL
            typeface = Ui.reading(this@SettingsActivity)
            setLineSpacing(0f, 1.2f)
            setTextColor(Ui.INK_MUTED)
            setPadding(dp(Ui.GUTTER_DP), dp(Ui.GAP_SM_DP), dp(Ui.GUTTER_DP), 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        page.addView(memoryNote)

        // Device: the two permissions that keep the worker alive and its page visible.
        page.addView(Ui.sectionLabel(this, "Device setup"))
        val devicePanel = Ui.groupPanel(this)
        page.addView(devicePanel)

        batteryValue = Ui.rowValue(this, "")
        val battery = row(label = "Battery saving", value = batteryValue, listening = null)
        batteryRow = battery.view
        batteryChevron = Ui.chevron(this).apply { visibility = View.GONE }
        batteryRow.addView(batteryChevron)
        devicePanel.addView(batteryRow)
        devicePanel.addView(Ui.rowDivider(this))

        overlayValue = Ui.rowValue(this, "")
        val overlay = row(label = "Background page window", value = overlayValue, listening = null)
        overlayRow = overlay.view
        overlayChevron = Ui.chevron(this).apply { visibility = View.GONE }
        overlayRow.addView(overlayChevron)
        devicePanel.addView(overlayRow)
        devicePanel.addView(Ui.rowDivider(this))
        val stealthRow = row(
            label = "Browser stealth check",
            value = Ui.rowValue(this, "Run"),
            listening = {
                startActivity(Intent(this@SettingsActivity, DiagnosticsActivity::class.java))
            }
        )
        devicePanel.addView(stealthRow.view)

        // This phone: the id the helper knows it by. Read only, and copyable.
        page.addView(Ui.sectionLabel(this, "This phone"))
        val idPanel = Ui.groupPanel(this)
        page.addView(idPanel)
        val idRow = Ui.row(this)
        idRow.addView(Ui.rowLabel(this, "Worker ID"))
        workerIdValue = Ui.rowValue(this, "").apply {
            typeface = Typeface.MONOSPACE
            textSize = Ui.TEXT_LABEL
            setTextIsSelectable(true)
            ellipsize = null
            isSingleLine = true
        }
        idRow.addView(workerIdValue)
        idPanel.addView(idRow)

        return scroll
    }

    /**
     * One row of a group. With [listening] the row opens an editor and shows a chevron;
     * without it the row is finished by its caller (a switch, or a trailing state word).
     */
    private fun row(label: String, value: TextView, listening: (() -> Unit)?): Row {
        val row = Ui.row(this)
        row.addView(Ui.rowLabel(this, label))
        row.addView(value)
        val chevron = if (listening != null) Ui.chevron(this) else null
        if (chevron != null) row.addView(chevron)
        if (listening != null) {
            row.background = ripple()
            row.isClickable = true
            row.isFocusable = true
            row.setOnClickListener { listening() }
        }
        return Row(row, value, chevron)
    }

    private fun ripple() = android.graphics.drawable.RippleDrawable(
        ColorStateList.valueOf(0x1FF1F5FC),
        null,
        null
    )

    private fun refreshRows() {
        urlValue.text = prefs.helperUrl.ifBlank { "Not set" }
        tokenValue.text = if (prefs.workerToken.isBlank()) "Not set" else "••••••••"
        val list = Proxies.parseList(prefs.proxies)
        proxiesValue.text = if (list.routes.isEmpty()) {
            "No valid proxy: logins are refused"
        } else {
            "${list.proxies.size} configured" + if (list.errors.isEmpty()) "" else ", ${list.errors.size} not used"
        }
        loginsValue.text = prefs.parallelLogins.toString()
        cooldownValue.text = if (prefs.proxyCooldownMinutes <= 0) "Off" else "${prefs.proxyCooldownMinutes} min"
        workerIdValue.text = prefs.workerId
        reuseSwitch.isChecked = prefs.reuseImpervaCookies
        manualSwitch.isChecked = prefs.manualLogin
        fullScreenSwitch.isChecked = prefs.fullScreenLoginWindow
        persistentSwitch.isChecked = prefs.persistentProfile
        updateMemoryNote()
        refreshDeviceRows()
        applyEnabled()
    }

    private fun applyEnabled() {
        val editable = !running
        runningNote.visibility = if (running) View.VISIBLE else View.GONE
        for (row in configRows) {
            row.view.isClickable = editable
            row.view.isFocusable = editable
            row.view.alpha = if (editable) 1f else 0.55f
            row.chevron?.visibility = if (editable) View.VISIBLE else View.GONE
        }
        reuseSwitch.isEnabled = editable
        reuseSwitch.alpha = if (editable) 1f else 0.55f
        manualSwitch.isEnabled = editable
        manualSwitch.alpha = if (editable) 1f else 0.55f
        fullScreenSwitch.isEnabled = editable
        fullScreenSwitch.alpha = if (editable) 1f else 0.55f
        persistentSwitch.isEnabled = editable
        persistentSwitch.alpha = if (editable) 1f else 0.55f
    }

    private fun refreshDeviceRows() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)
        // The value stays in the layout even when empty so the chevron keeps to the trailing edge.
        batteryValue.text = if (batteryOk) "Off" else ""
        batteryChevron.visibility = if (batteryOk) View.GONE else View.VISIBLE
        batteryRow.isClickable = !batteryOk
        batteryRow.isFocusable = !batteryOk
        batteryRow.background = if (batteryOk) null else ripple()
        if (!batteryOk && batteryRow.hasOnClickListeners().not()) {
            batteryRow.setOnClickListener { requestIgnoreBatteryOptimizations() }
        }

        val overlayOk = Settings.canDrawOverlays(this)
        overlayValue.text = if (overlayOk) "Allowed" else ""
        overlayChevron.visibility = if (overlayOk) View.GONE else View.VISIBLE
        overlayRow.isClickable = !overlayOk
        overlayRow.isFocusable = !overlayOk
        overlayRow.background = if (overlayOk) null else ripple()
        if (!overlayOk && overlayRow.hasOnClickListeners().not()) {
            overlayRow.setOnClickListener { requestOverlayPermission() }
        }
    }

    private fun updateMemoryNote() {
        val slots = Parallel.slots(prefs.parallelLogins, Build.VERSION.SDK_INT)
        val memory = Parallel.memory(slots, DeviceMemory.freeMb(this), prefs.loginMemorySamples)
        memoryNote.text = memory.describe()
        memoryNote.setTextColor(if (memory.tooMuch) Ui.URGENT else Ui.INK_MUTED)
        memoryNote.visibility = View.VISIBLE
    }

    private enum class Field { TEXT, MASKED, MULTILINE, NUMBER }

    /**
     * A row's editor: one field, the current value in it, and Save. The token is masked
     * here as it is in the row: [EditText] keeps the password transform only when the
     * single-line setting is applied first.
     */
    private fun editValue(title: String, initial: String, hint: String, mode: Field, onSave: (String) -> Unit) {
        val field = EditText(this)
        field.setText(initial)
        field.hint = hint
        field.isSingleLine = mode != Field.MULTILINE
        if (mode == Field.MULTILINE) {
            field.minLines = 3
            field.maxLines = 6
            field.gravity = Gravity.TOP or Gravity.START
        }
        field.inputType = when (mode) {
            Field.MASKED -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            Field.MULTILINE -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            Field.NUMBER -> InputType.TYPE_CLASS_NUMBER
            Field.TEXT -> InputType.TYPE_CLASS_TEXT
        }
        Ui.styleField(field)
        when (mode) {
            Field.MASKED -> {
                field.typeface = Typeface.MONOSPACE
                field.textSize = Ui.TEXT_BODY
            }
            Field.MULTILINE -> {
                field.typeface = Typeface.MONOSPACE
                field.textSize = Ui.TEXT_LABEL
            }
            else -> Unit
        }
        field.setSelection(field.text.length)

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(8), dp(24), 0)
            addView(field)
        }
        val dialog = AlertDialog.Builder(this, R.style.Theme_PoliswagPTCAuth_Dialog)
            .setTitle(title)
            .setView(container)
            .setPositiveButton("Save") { _, _ ->
                onSave(field.text.toString())
                refreshRows()
            }
            .setNegativeButton("Cancel", null)
            .create()
        // Floating chrome: the platform's shadow and inset stay, the surface becomes the
        // same card the row sits on, and the buttons keep the app's sentence case.
        dialog.setOnShowListener {
            dialog.window?.setBackgroundDrawable(
                Ui.rounded(Ui.CARD, Ui.RADIUS_PANEL, this, Ui.LINE)
            )
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.isAllCaps = false
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.isAllCaps = false
        }
        dialog.show()
    }

    private fun requestOverlayPermission() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
        }
    }

    @android.annotation.SuppressLint("BatteryLife")
    private fun requestIgnoreBatteryOptimizations() {
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
