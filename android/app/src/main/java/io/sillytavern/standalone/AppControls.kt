package io.sillytavern.standalone

import android.content.Context
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.PopupWindow
import androidx.core.view.doOnAttach
import androidx.core.view.doOnDetach
import kotlin.math.abs
import kotlin.math.roundToInt

/** A native control remains available while the WebView is loading or has crashed. */
internal class AppControls(context: Context, private val root: FrameLayout, private val action: (String) -> Unit) {
    private val density = context.resources.displayMetrics.density
    private fun Int.dp() = (this * density).roundToInt()
    private val preferences = context.getSharedPreferences("app_controls", Context.MODE_PRIVATE)
    private var right = preferences.getBoolean("right", false)
    private var fraction = preferences.getFloat("height_fraction", 0.5f).let { if (it.isFinite()) it.coerceIn(0f, 1f) else 0.5f }
    private var dragging = false
    private var downX = 0f
    private var downY = 0f
    private var startX = 0f
    private var startY = 0f
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var menu: PopupWindow? = null
    private val button = Button(context).apply {
        contentDescription = context.getString(R.string.app_controls)
        minWidth = 0; minimumWidth = 0
        minHeight = 0; minimumHeight = 0
        setPadding(0, 0, 0, 0)
        backgroundTintList = null
        setBackgroundResource(R.drawable.control_handle)
        elevation = 4.dp().toFloat()
        stateListAnimator = null
        alpha = 0.88f
    }

    init {
        root.addView(button, FrameLayout.LayoutParams(48.dp(), 48.dp()))
        button.setOnClickListener { menu?.dismiss() ?: openMenu() }
        root.doOnAttach { view -> view.doOnDetach { menu?.dismiss() } }
        button.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dragging = false
                    downX = event.rawX; downY = event.rawY
                    startX = button.x; startY = button.y
                    button.drawableHotspotChanged(event.x, event.y)
                    button.isPressed = true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (abs(dx) > slop || abs(dy) > slop) dragging = true
                    if (dragging) {
                        button.isPressed = false
                        val (left, top, maxX, maxY) = bounds()
                        button.x = (startX + dx).coerceIn(left, maxX)
                        button.y = (startY + dy).coerceIn(top, maxY)
                    }
                }
                MotionEvent.ACTION_UP -> {
                    button.isPressed = false
                    if (dragging) {
                        val (left, top, maxX, maxY) = bounds()
                        right = button.x > (left + maxX) / 2
                        if (maxY > top) fraction = ((button.y - top) / (maxY - top)).coerceIn(0f, 1f)
                        preferences.edit().putBoolean("right", right).putFloat("height_fraction", fraction).apply()
                        dragging = false
                        reposition()
                    } else button.performClick()
                }
                MotionEvent.ACTION_CANCEL -> {
                    button.isPressed = false
                    dragging = false
                    reposition()
                }
            }
            true
        }
        root.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> reposition() }
        root.post { reposition() }
    }

    private fun openMenu() {
        if (!button.isAttachedToWindow || button.width == 0 || !hasMenuSpace()) return
        val context = root.context
        val panel = LayoutInflater.from(context).inflate(R.layout.app_controls, root, false)
        val popup = PopupWindow(context).apply {
            contentView = panel
            setBackgroundDrawable(context.getDrawable(R.drawable.control_panel))
            elevation = 10.dp().toFloat()
            isFocusable = true
            isOutsideTouchable = true
            inputMethodMode = PopupWindow.INPUT_METHOD_NOT_NEEDED
            animationStyle = 0
            setOnDismissListener {
                menu = null
                button.isActivated = false
                button.alpha = 0.88f
                button.contentDescription = context.getString(R.string.app_controls)
            }
        }
        fun bind(id: Int, command: String) {
            panel.requireViewById<Button>(id).setOnClickListener {
                popup.dismiss()
                action(command)
            }
        }
        bind(R.id.action_update, "update")
        bind(R.id.action_restart, "restart")
        bind(R.id.action_exit, "exit")
        menu = popup
        button.isActivated = true
        button.alpha = 1f
        button.contentDescription = context.getString(R.string.close_app_controls)
        positionMenu(popup)
        panel.alpha = 0f
        panel.translationX = (if (right) 6 else -6).dp().toFloat()
        panel.animate().translationX(0f).alpha(1f).setDuration(140)
            .setInterpolator(DecelerateInterpolator()).start()
    }

    private fun hasMenuSpace() = root.width - root.paddingLeft - root.paddingRight > 16.dp()
        && root.height - root.paddingTop - root.paddingBottom > 16.dp()

    // Use the same safe area as the handle, including the keyboard and cutouts.
    private fun positionMenu(popup: PopupWindow) {
        val top = root.paddingTop + 8.dp()
        val bottom = root.height - root.paddingBottom - 8.dp()
        val left = root.paddingLeft + 8.dp()
        val rightEdge = root.width - root.paddingRight - 8.dp()
        val gap = 4.dp()
        val available = rightEdge - left - button.width - gap
        if (!hasMenuSpace()) {
            popup.dismiss()
            return
        }
        val panel = popup.contentView ?: return
        // In narrow split-screen windows, let the popup overlap the handle if needed.
        val update = panel.requireViewById<Button>(R.id.action_update)
        val labelWidth = kotlin.math.ceil(update.paint.measureText(update.text.toString())).toInt()
        val preferred = maxOf(152.dp(), panel.paddingLeft + panel.paddingRight +
            update.compoundPaddingLeft + labelWidth + update.compoundPaddingRight + 8.dp())
        val width = if (preferred <= available) preferred else minOf(preferred, rightEdge - left)
        val heightSpec = View.MeasureSpec.makeMeasureSpec(bottom - top, View.MeasureSpec.AT_MOST)
        panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec)
        val height = panel.measuredHeight
        val beside = if (right) button.x.roundToInt() - gap - width
            else button.x.roundToInt() + button.width + gap
        val origin = IntArray(2)
        root.getLocationInWindow(origin)
        val x = origin[0] + beside.coerceIn(left, rightEdge - width)
        val y = origin[1] + (button.y + (button.height - height) / 2f).roundToInt().coerceIn(top, bottom - height)
        val start = if (root.layoutDirection == View.LAYOUT_DIRECTION_RTL) root.rootView.width - x - width else x
        if (popup.isShowing) {
            popup.update(start, y, width, height)
        } else {
            popup.width = width
            popup.height = height
            popup.showAtLocation(root, Gravity.TOP or Gravity.START, start, y)
        }
    }

    private fun bounds(): FloatArray {
        val left = (root.paddingLeft + 8.dp()).toFloat()
        val top = (root.paddingTop + 8.dp()).toFloat()
        val maxX = (root.width - root.paddingRight - 8.dp() - button.width).toFloat().coerceAtLeast(left)
        val maxY = (root.height - root.paddingBottom - 8.dp() - button.height).toFloat().coerceAtLeast(top)
        return floatArrayOf(left, top, maxX, maxY)
    }

    fun reposition() {
        if (dragging || root.width == 0 || button.width == 0) return
        val (left, top, maxX, maxY) = bounds()
        button.x = if (right) maxX else left
        button.y = top + (maxY - top) * fraction
        menu?.let { positionMenu(it) }
    }
}
