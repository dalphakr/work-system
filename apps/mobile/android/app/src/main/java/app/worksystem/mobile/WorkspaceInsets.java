package app.worksystem.mobile;

import android.graphics.Insets;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import androidx.annotation.RequiresApi;
import java.util.List;
import java.util.function.IntConsumer;

/** One viewport, with paddings in physical pixels. The page never translates the IME a second time. */
@RequiresApi(30)
final class WorkspaceInsets extends WindowInsetsAnimation.Callback implements View.OnApplyWindowInsetsListener {
    private final View container;
    private final IntConsumer report;
    private WindowInsets destination;
    private WindowInsetsAnimation ime;

    WorkspaceInsets(View container, IntConsumer report) {
        super(DISPATCH_MODE_STOP);
        this.container = container;
        this.report = report;
        container.setOnApplyWindowInsetsListener(this);
        container.setWindowInsetsAnimationCallback(this);
        container.requestApplyInsets();
    }

    @Override public void onPrepare(WindowInsetsAnimation animation) {
        if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) ime = animation;
    }

    @Override public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
        destination = insets;
        // Commit the smaller surface before the first rising frame. When hiding, keep
        // the current bottom until the keyboard actually starts to move away.
        if (ime == null || insets.getInsets(WindowInsets.Type.ime()).bottom >= view.getPaddingBottom()) {
            apply(insets);
        }
        return WindowInsets.CONSUMED;
    }

    @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
        if (ime != null && destination != null && running.contains(ime)) {
            int end = destination.getInsets(WindowInsets.Type.ime()).bottom;
            if (insets.getInsets(WindowInsets.Type.ime()).bottom >= end) apply(insets);
        }
        return WindowInsets.CONSUMED;
    }

    @Override public void onEnd(WindowInsetsAnimation animation) {
        if (ime != animation) return;
        ime = null;
        if (destination != null) apply(destination);
    }

    private void apply(WindowInsets insets) {
        Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
        int bottom = Math.max(bars.bottom, keyboard);
        if (container.getPaddingLeft() != bars.left || container.getPaddingTop() != bars.top
                || container.getPaddingRight() != bars.right || container.getPaddingBottom() != bottom) {
            container.setPadding(bars.left, bars.top, bars.right, bottom);
        }
        report.accept(keyboard);
    }
}
