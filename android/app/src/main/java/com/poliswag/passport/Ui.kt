package com.poliswag.passport

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import androidx.core.widget.NestedScrollView

/**
 * The app's dark look: tokens and the few view styles every screen shares.
 *
 * The rules it follows, in one place, because both surfaces (this app and the browser
 * extension, see extension/control.html) are meant to read as one product:
 *
 * - Surfaces step by lightness and are edged by a hairline, never by a shadow. Four
 *   surfaces only: [SUNKEN] for wells, [BACKGROUND] for the page, [CARD] for panels,
 *   [RAISED] for a panel's inner controls. A raised panel also carries [CARD_LIT] as its
 *   top edge: a 1 dp highlight, which is a light, not a shadow.
 * - One interaction colour, the ember family: [ACCENT] fills what you touch,
 *   [ACCENT_BRIGHT] is the 2 dp focus ring and ember text, [ACCENT_DEEP] the pressed
 *   state. Ember is a fill colour: white on [ACCENT] carries the label.
 * - [MARK] is a reward or progress toward one, and nothing else: gold on an ordinary
 *   count, label or border would mean nothing. Counts are [INK_LABEL].
 * - [URGENT] is time running out or something to look at now, not a failure. Failures are
 *   [DANGER]; a live, healthy thing is [OK].
 * - Controls are at least [CONTROL_MIN_DP] tall, one radius step tighter than the panel
 *   holding them ([RADIUS_CONTROL] inside [RADIUS_PANEL]).
 * - Three faces: [reading] for text, [strong] one weight up for labels and controls,
 *   [display] for headings and figures (tabular). Body copy is never display.
 *
 * Type sizes are a fixed scale; every size on screen is one of the TEXT_* constants.
 */
object Ui {
    // Surfaces, dark to light.
    const val SUNKEN = 0xFF000103.toInt()
    const val BACKGROUND = 0xFF01040A.toInt()
    const val CARD = 0xFF0C131D.toInt()
    const val RAISED = 0xFF161E2A.toInt()
    const val LINE = 0xFF262E3B.toInt()
    const val LINE_STRONG = 0xFF434E5E.toInt()

    /** The 1 dp top edge of a raised panel; the rest of the layer sits below it. */
    const val CARD_LIT = 0xFF1D232D.toInt()

    // Ink, four steps: what to read, what to skim, what to ignore.
    const val INK = 0xFFF1F5FC.toInt()
    const val INK_LABEL = 0xFFD3DAE4.toInt()
    const val INK_MUTED = 0xFFA7B0BE.toInt()
    const val INK_SUBTLE = 0xFF778190.toInt()

    // What you touch: a clay ember, not a signal red.
    const val ACCENT = 0xFFAF5233.toInt()
    const val ACCENT_BRIGHT = 0xFFD97757.toInt()
    const val ACCENT_DEEP = 0xFF6D2B15.toInt()

    // Progress toward a reward, and the pending tone that borrows it.
    const val MARK = 0xFFF4CC64.toInt()
    const val MARK_DIM = 0xFFBD9946.toInt()
    const val GOLD_TINT = 0xFF252218.toInt()
    const val GOLD_LINE = 0xFF937C40.toInt()

    const val OK = 0xFF52CD86.toInt()
    const val URGENT = 0xFFF98F2B.toInt()
    const val DANGER = 0xFFE6443A.toInt()

    // Type scale, in sp. Everything on screen is one of these.
    const val TEXT_MICRO = 10f
    const val TEXT_LABEL = 11f
    const val TEXT_BODY = 13f
    const val TEXT_TIER = 15f
    const val TEXT_TITLE = 17f
    const val TEXT_FIGURE = 19f
    const val TEXT_FIGURE_LG = 22f
    /** A page's wordmark: the one size above the figures, never body copy. */
    const val TEXT_PAGE_TITLE = 36f
    const val TEXT_HERO = 44f

    // Geometry, in dp. Panels are one step rounder than the controls they hold.
    const val RADIUS_SMALL = 8
    const val RADIUS_CONTROL = 12
    const val RADIUS_LARGE = 16
    const val RADIUS_XL = 20
    const val RADIUS_PANEL = 24
    const val CONTROL_MIN_DP = 44
    const val ACTION_HEIGHT_DP = 56
    const val FIELD_HEIGHT_DP = 48

    // The rhythm, in dp: 12 above the header, 16 at the page edge, 20 between sections,
    // 10 from a label down to the panel it names, 12 and 8 inside them.
    const val GUTTER_DP = 16
    const val TOP_GUTTER_DP = 12
    const val SECTION_GAP_DP = 20
    const val LABEL_GAP_DP = 10
    const val GAP_DP = 12
    const val GAP_SM_DP = 8
    const val PANEL_PAD_DP = 16
    const val ROW_MIN_DP = 52

    private const val DISABLED_ALPHA = 0x80

    // Faces. A missing family falls back to the platform face at the same weight, so a
    // title stays a title on a device that cannot load the file.

    /** Display face: headings and figures, never body copy. */
    fun display(context: Context): Typeface =
        font(context, R.font.bricolage_extrabold, Typeface.BOLD)

    /** One weight above body: controls, labels, eyebrows. */
    fun strong(context: Context): Typeface =
        font(context, R.font.figtree_semibold, Typeface.BOLD)

    /** Reading face: everything that is read as a sentence. */
    fun reading(context: Context): Typeface =
        font(context, R.font.figtree_regular, Typeface.NORMAL)

    /** The wordmark's face: the reading face at its heaviest, in capitals. */
    fun wordmarkFace(context: Context): Typeface =
        font(context, R.font.figtree_black, Typeface.BOLD)

    private fun font(context: Context, id: Int, fallbackStyle: Int): Typeface =
        ResourcesCompat.getFont(context, id) ?: Typeface.defaultFromStyle(fallbackStyle)

    fun dp(context: Context, value: Int): Int = (value * context.resources.displayMetrics.density).toInt()

    fun rounded(color: Int, radiusDp: Int, context: Context, strokeColor: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(context, radiusDp).toFloat()
            if (strokeColor != null) setStroke(dp(context, 1), strokeColor)
        }

    /** The hairline that separates the header from the page, or two panels. */
    fun hairline(context: Context): View = View(context).apply {
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(context, 1))
        setBackgroundColor(LINE)
    }

    /**
     * A raised panel: a hairline outside, a 1 dp [CARD_LIT] edge inside it, then the card.
     * Opaque layers, no shadow — a shadow on a dark panel over a dark page is not there
     * to be seen.
     */
    fun card(context: Context, topMarginDp: Int = 0): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = litPanel(context)
        val p = dp(context, PANEL_PAD_DP)
        setPadding(p, p, p, p)
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(context, topMarginDp) }
    }

    private fun litPanel(context: Context): LayerDrawable {
        val border = rounded(LINE, RADIUS_PANEL, context)
        val edge = rounded(CARD_LIT, RADIUS_PANEL - 1, context)
        val fill = rounded(CARD, RADIUS_PANEL - 1, context)
        val one = dp(context, 1)
        return LayerDrawable(arrayOf(border, edge, fill)).apply {
            setLayerInset(1, one, one, one, one)
            setLayerInset(2, one, one * 2, one, one)
        }
    }

    /** The page's wordmark: capitals, heavy, set tight and a shade narrower than drawn. */
    fun title(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text.uppercase()
        // The drawn text is capitals; the spoken name is the word, so TalkBack does not
        // spell the caps out.
        contentDescription = text
        textSize = TEXT_PAGE_TITLE
        typeface = wordmarkFace(context)
        letterSpacing = -0.055f
        textScaleX = 0.92f
        includeFontPadding = false
        setTextColor(INK)
        // maxLines, not singleLine: a horizontally scrolling TextView never auto-sizes.
        maxLines = 1
        gravity = Gravity.CENTER_VERTICAL
        // It steps all the way down to the 15 sp tier rather than ellipsizing.
        setAutoSizeTextTypeUniformWithConfiguration(
            TEXT_TIER.toInt(), TEXT_PAGE_TITLE.toInt(), 1, TypedValue.COMPLEX_UNIT_SP
        )
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(context, CONTROL_MIN_DP)
        )
    }

    /** Small tracked capitals above a figure: the eyebrow. */
    fun eyebrow(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text.uppercase()
        textSize = TEXT_LABEL
        letterSpacing = 0.12f
        setTextColor(INK_LABEL)
        typeface = strong(context)
    }

    /** The tracked capitals that name a settings panel, on the page above it. */
    fun sectionLabel(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text.uppercase()
        textSize = TEXT_LABEL
        letterSpacing = 0.12f
        setTextColor(INK_MUTED)
        typeface = strong(context)
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply {
            topMargin = dp(context, SECTION_GAP_DP)
            bottomMargin = dp(context, LABEL_GAP_DP)
        }
    }

    /** A page section's heading: display face, sentence case, quiet. */
    fun sectionTitle(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_FIGURE
        typeface = display(context)
        letterSpacing = -0.02f
        includeFontPadding = false
        setTextColor(INK_LABEL)
    }

    /** A field's name inside a panel: one weight up, sentence case. */
    fun label(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_BODY
        setTextColor(INK_LABEL)
        typeface = strong(context)
        setPadding(0, 0, 0, dp(context, 6))
    }

    /** Body copy: the explanation under a title or a field. */
    fun body(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_BODY
        setTextColor(INK_MUTED)
        typeface = reading(context)
        setLineSpacing(0f, 1.15f)
    }

    /**
     * The one big figure on a page: display face, tabular, no panel around it. It steps
     * down to the 22 sp figure rather than clipping or ellipsizing.
     */
    fun hero(view: TextView, text: String) {
        val c = view.context
        view.text = text
        view.textSize = TEXT_HERO
        view.typeface = display(c)
        view.letterSpacing = -0.04f
        view.fontFeatureSettings = "tnum"
        view.includeFontPadding = false
        view.setTextColor(INK)
        view.maxLines = 1
        view.gravity = Gravity.BOTTOM or Gravity.START
        view.setAutoSizeTextTypeUniformWithConfiguration(
            TEXT_FIGURE_LG.toInt(), TEXT_HERO.toInt(), 1, TypedValue.COMPLEX_UNIT_SP
        )
        view.minHeight = dp(c, 56)
    }

    /** A figure: display face, tabular so counts do not jump as they change. */
    fun figure(view: TextView, sizeSp: Float = TEXT_FIGURE) {
        view.textSize = sizeSp
        view.typeface = display(view.context)
        view.fontFeatureSettings = "tnum"
        view.includeFontPadding = false
    }

    fun styleField(field: EditText) {
        val c = field.context
        // Fields read as a well inside a panel: no fill of their own, one hairline that
        // becomes the 2 dp focus ring.
        field.background = focusRing(c)
        field.setTextColor(INK)
        field.setHintTextColor(INK_SUBTLE)
        field.textSize = TEXT_BODY
        field.typeface = reading(c)
        field.minHeight = dp(c, FIELD_HEIGHT_DP)
        field.setPadding(dp(c, GAP_DP), dp(c, GAP_DP), dp(c, GAP_DP), dp(c, GAP_DP))
        field.layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(c, LABEL_GAP_DP) }
    }

    private fun focusRing(context: Context): StateListDrawable = StateListDrawable().apply {
        addState(
            intArrayOf(android.R.attr.state_focused),
            rounded(android.graphics.Color.TRANSPARENT, RADIUS_CONTROL, context, ACCENT_BRIGHT).apply {
                setStroke(dp(context, 2), ACCENT_BRIGHT)
            }
        )
        addState(
            intArrayOf(),
            rounded(android.graphics.Color.TRANSPARENT, RADIUS_CONTROL, context, LINE)
        )
    }

    enum class ButtonKind { PRIMARY, SECONDARY, DANGER }

    fun styleButton(button: Button, kind: ButtonKind, heightDp: Int = ACTION_HEIGHT_DP) {
        val c = button.context
        val fill = when (kind) {
            ButtonKind.PRIMARY -> ACCENT
            ButtonKind.SECONDARY -> CARD
            ButtonKind.DANGER -> android.graphics.Color.TRANSPARENT
        }
        val stroke = when (kind) {
            ButtonKind.PRIMARY -> null
            ButtonKind.SECONDARY -> LINE
            // An outline, not a red fill: the ember fill is the page's one action, and a
            // red button beside a danger-red one makes both mean less.
            ButtonKind.DANGER -> DANGER
        }
        val text = when (kind) {
            ButtonKind.PRIMARY -> INK
            ButtonKind.SECONDARY -> INK
            ButtonKind.DANGER -> DANGER
        }
        // Disabled is the same control at half strength, not a different colour.
        val disabledFill = if (android.graphics.Color.alpha(fill) == 0) fill else withAlpha(fill, DISABLED_ALPHA)
        val content = StateListDrawable().apply {
            addState(
                intArrayOf(-android.R.attr.state_enabled),
                rounded(disabledFill, RADIUS_CONTROL, c, stroke?.let { withAlpha(it, DISABLED_ALPHA) })
            )
            addState(intArrayOf(), rounded(fill, RADIUS_CONTROL, c, stroke))
        }
        button.background = RippleDrawable(
            ColorStateList.valueOf(0x33F1F5FC),
            content,
            rounded(0xFFFFFFFF.toInt(), RADIUS_CONTROL, c)
        )
        button.setTextColor(
            ColorStateList(
                arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
                intArrayOf(withAlpha(text, DISABLED_ALPHA), text)
            )
        )
        button.isAllCaps = false
        button.textSize = TEXT_TIER
        button.typeface = strong(c)
        button.stateListAnimator = android.animation.AnimatorInflater.loadStateListAnimator(c, R.animator.press)
        button.minHeight = dp(c, heightDp)
        button.minimumHeight = dp(c, heightDp)
        button.gravity = Gravity.CENTER
        button.maxLines = 2
        button.ellipsize = TextUtils.TruncateAt.END
        button.setPadding(dp(c, PANEL_PAD_DP), 0, dp(c, PANEL_PAD_DP), 0)
    }

    /**
     * A square outline control holding one icon, at the same height and radius as the
     * action beside it: the cog that opens Settings sits in the action row, not in the
     * header, where it would compete with the mark and the state dot.
     */
    fun iconButton(context: Context, iconRes: Int, description: String): ImageButton {
        val content = StateListDrawable().apply {
            addState(
                intArrayOf(-android.R.attr.state_enabled),
                rounded(withAlpha(CARD, DISABLED_ALPHA), RADIUS_CONTROL, context, withAlpha(LINE, DISABLED_ALPHA))
            )
            addState(intArrayOf(), rounded(CARD, RADIUS_CONTROL, context, LINE))
        }
        return ImageButton(context).apply {
            setImageResource(iconRes)
            imageTintList = ColorStateList.valueOf(INK_LABEL)
            scaleType = ImageView.ScaleType.CENTER
            background = RippleDrawable(
                ColorStateList.valueOf(0x33F1F5FC),
                content,
                rounded(0xFFFFFFFF.toInt(), RADIUS_CONTROL, context)
            )
            stateListAnimator = android.animation.AnimatorInflater.loadStateListAnimator(context, R.animator.press)
            minimumWidth = dp(context, ACTION_HEIGHT_DP)
            minimumHeight = dp(context, ACTION_HEIGHT_DP)
            contentDescription = description
            tooltipText = description
            setPadding(0, 0, 0, 0)
        }
    }

    private fun withAlpha(color: Int, alpha: Int): Int =
        (color and 0x00FFFFFF) or (alpha shl 24)

    /** A small filled circle, used as the status light. The dot carries the state. */
    fun dot(context: Context, color: Int): View = View(context).apply {
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color)
        }
        val size = dp(context, 6)
        layoutParams = LinearLayout.LayoutParams(size, size)
    }

    fun setDotColor(dot: View, color: Int) {
        (dot.background as? GradientDrawable)?.setColor(color)
    }


    /**
     * A text-only action, in the shape the panels use for their quiet controls: 11 sp
     * semibold, ink-label, a 44 dp target and no chrome until it is pressed.
     */
    fun ghost(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_LABEL
        typeface = strong(context)
        setTextColor(INK_LABEL)
        gravity = Gravity.CENTER
        minWidth = dp(context, CONTROL_MIN_DP)
        minHeight = dp(context, CONTROL_MIN_DP)
        setPadding(dp(context, GAP_SM_DP), 0, dp(context, GAP_SM_DP), 0)
        background = RippleDrawable(
            ColorStateList.valueOf(0x1FF1F5FC),
            rounded(android.graphics.Color.TRANSPARENT, RADIUS_CONTROL, context),
            rounded(0xFFFFFFFF.toInt(), RADIUS_CONTROL, context)
        )
        isFocusable = true
    }

    /**
     * A page's empty state: a centred, dashed 96 dp well holding one muted line. It is
     * the size of the message, not of the space it stands in, so an empty log never
     * reads as a tall black box with a word in the corner.
     */
    fun emptyState(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_BODY
        typeface = reading(context)
        setTextColor(INK_MUTED)
        gravity = Gravity.CENTER
        background = rounded(SUNKEN, RADIUS_PANEL, context).apply {
            setStroke(
                dp(context, 1),
                LINE,
                dp(context, 4).toFloat(),
                dp(context, 3).toFloat()
            )
        }
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(context, 96)
        )
    }

    /**
     * A scroll view that keeps its own height between [minHeightDp] and [maxHeightDp]:
     * it grows with its content, scrolls inside itself after the cap, and never
     * collapses below the floor, so the page scrolls only when even that will not fit.
     */
    class LogWell(context: Context, private val minHeightDp: Int, private val maxHeightDp: Int) :
        FrameLayout(context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val density = resources.displayMetrics.density
            val floor = (minHeightDp * density).toInt()
            val cap = (maxHeightDp * density).toInt()
            val given = MeasureSpec.getSize(heightMeasureSpec)
            val target = if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) {
                floor
            } else {
                given.coerceIn(floor, cap)
            }
            super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(target, MeasureSpec.EXACTLY))
        }
    }

    // ---- Grouped rows: a section label, one panel, hairlines between rows and none ----
    // ---- inside a group. The panel is the page's lit card; rows are its only children. ----

    /** The panel that holds a group of settings rows: lit, rounded, and clipped to shape. */
    fun groupPanel(context: Context): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = litPanel(context)
        setPadding(0, 0, 0, 0)
        clipToOutline = true
        outlineProvider = ViewOutlineProviderCompat.rounded(dp(context, RADIUS_PANEL))
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
    }

    /** One row: label and value on one line, at least 52 dp tall, 16 dp from the panel edge. */
    fun row(context: Context): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(context, ROW_MIN_DP)
        setPadding(dp(context, GUTTER_DP), 0, dp(context, GUTTER_DP), 0)
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        )
    }

    /** The hairline between two rows of one group; none above the first or below the last. */
    fun rowDivider(context: Context): View = View(context).apply {
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(context, 1)
        ).apply {
            marginStart = dp(context, GUTTER_DP)
            marginEnd = dp(context, GUTTER_DP)
        }
        setBackgroundColor(LINE)
    }

    /** A row's name: one weight up, ink-label. */
    fun rowLabel(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_BODY
        typeface = strong(context)
        setTextColor(INK_LABEL)
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.END
    }

    /** A row's value: right-aligned, quiet, truncated from the middle so both ends show. */
    fun rowValue(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_BODY
        typeface = reading(context)
        setTextColor(INK_MUTED)
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.MIDDLE
        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(context, GAP_DP)
        }
    }

    /** The mark on a row that opens something: a 20 dp chevron, quiet. */
    fun chevron(context: Context): ImageView = ImageView(context).apply {
        setImageResource(R.drawable.ic_chevron_right)
        imageTintList = ColorStateList.valueOf(INK_SUBTLE)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(dp(context, 20), dp(context, 20)).apply {
            marginStart = dp(context, GAP_SM_DP)
        }
    }

    // ---- The figure strip: a caption and four display figures on one 69 dp row. ----

    /** The lit row that holds a caption and the figures beside it. */
    fun figureStrip(context: Context): LinearLayout = card(context).apply {
        orientation = LinearLayout.HORIZONTAL
        isBaselineAligned = false
        setPadding(0, 0, 0, 0)
        showDividers = LinearLayout.SHOW_DIVIDER_MIDDLE
        dividerDrawable = GradientDrawable().apply {
            setColor(LINE)
            setSize(dp(context, 1), 0)
        }
        dividerPadding = dp(context, GAP_DP)
    }

    /** One cell of a strip: a quiet label over a display figure. */
    fun factCell(context: Context): LinearLayout = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        setPadding(dp(context, GAP_DP), dp(context, GAP_DP), dp(context, GAP_SM_DP), dp(context, GAP_DP))
    }

    fun factLabel(context: Context, text: String): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_LABEL
        typeface = reading(context)
        setTextColor(INK_MUTED)
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.END
    }

    /** A figure: display face, tabular, stepping down rather than clipping in a narrow cell. */
    fun factValue(context: Context, text: String, color: Int = INK): TextView = TextView(context).apply {
        this.text = text
        textSize = TEXT_FIGURE
        typeface = display(context)
        fontFeatureSettings = "tnum"
        includeFontPadding = false
        setTextColor(color)
        isSingleLine = true
        gravity = Gravity.CENTER_VERTICAL or Gravity.START
        setAutoSizeTextTypeUniformWithConfiguration(
            TEXT_BODY.toInt(), TEXT_FIGURE.toInt(), 1, TypedValue.COMPLEX_UNIT_SP
        )
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(context, 30)
        )
    }

    /**
     * The header badge: the app's own mark in a rounded frame with a 2 dp ember ring,
     * tilted six degrees, with the mark turned back upright inside it. Brand only, not a
     * control.
     */
    fun badge(context: Context): FrameLayout {
        val size = dp(context, 52)
        // The ring is the foreground, so it sits over the art's edge (as in PoliSnatch).
        val ring = rounded(android.graphics.Color.TRANSPARENT, RADIUS_LARGE, context).apply {
            setStroke(dp(context, 2), ACCENT_BRIGHT)
        }
        return FrameLayout(context).apply {
            layoutParams = LinearLayout.LayoutParams(size, size).apply {
                rightMargin = dp(context, GAP_DP)
            }
            background = rounded(CARD, RADIUS_LARGE, context)
            foreground = ring
            rotation = -6f
            clipToOutline = true
            // Below 360 dp the row is too narrow for the mark beside the wordmark.
            if (context.resources.configuration.screenWidthDp < 360) visibility = View.GONE
            outlineProvider = ViewOutlineProviderCompat.rounded(dp(context, RADIUS_LARGE))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            addView(ImageView(context).apply {
                layoutParams = FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                // The art, framed the way the mark was drawn: cropped square, then scaled
                // up a little so the -6 degree turn cannot expose an empty corner.
                setImageResource(R.drawable.badge_face)
                scaleType = ImageView.ScaleType.CENTER_CROP
                rotation = 6f
                scaleX = 1.12f
                scaleY = 1.12f
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            })
        }
    }
}

/** A rounded outline provider, without pulling in a Material dependency. */
private object ViewOutlineProviderCompat {
    fun rounded(radiusPx: Int): android.view.ViewOutlineProvider =
        object : android.view.ViewOutlineProvider() {
            override fun getOutline(view: View, outline: android.graphics.Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, radiusPx.toFloat())
            }
        }
}
