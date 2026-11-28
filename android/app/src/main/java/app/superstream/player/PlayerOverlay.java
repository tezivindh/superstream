package app.superstream.player;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.graphics.drawable.StateListDrawable;
import android.view.GestureDetector;
import android.view.KeyEvent;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;
import app.superstream.R;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Netflix-style controls drawn natively over the player WebView.
 *
 * The overlay only takes touches once a real video is playing (so the embed's
 * own click-to-play / server menus stay reachable while it loads) and while
 * "site controls" mode is off. Everything it does to the video goes through
 * {@link Host#command} → the frame that owns the &lt;video&gt;.
 */
@SuppressLint("ViewConstructor")
final class PlayerOverlay extends FrameLayout {

    interface Host {
        void command(JSONObject cmd);
        void back();
        void event(String name, JSONObject data);
        /** Native-player tracks {quality, audio, text}, or null for embeds. */
        JSONObject tracks();
        void selectTrack(String kind, String id);
    }

    private static final int RED = 0xFFE50914;
    private static final long HIDE_DELAY = 3500;
    private static final float[] SPEEDS = {0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f};

    private final Activity activity;
    private final Host host;
    private final boolean tv;          // Android TV: remote (D-pad) control
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final AudioManager audio;

    // state
    private boolean active;          // a real video has been detected
    private boolean siteMode;        // user handed touches to the embed
    private boolean locked;
    private boolean controlsShown = true;
    private boolean inPip;
    private boolean scrubbing;
    private double cur, dur, buffered;
    private boolean paused = true;
    private float speed = 1f;
    private JSONObject meta = new JSONObject();
    private boolean nextDismissed, nextFired;
    private int countdown = -1;
    private String skipSegment;      // "intro" | "outro" | null
    private final java.util.Set<String> autoSkipped = new java.util.HashSet<>();
    private int pendingSeek;         // accumulated double-tap seconds
    private double scrubTarget = -1;

    // views
    private final FrameLayout controls;
    private final TextView title, subtitle, timeLeft;
    private TextView indicator, seekHintL, seekHintR, toastView; // used by Runnables below
    private final ImageView playPause;
    private final SeekBar seek;
    private final LinearLayout bottomButtons;
    private final View btnEpisodes, btnNext;
    private final LinearLayout btnQuality, btnAudio, btnSleep;
    private long sleepAt;          // 0 = off
    private boolean sleepAtEnd;    // pause when this episode ends
    private final TextView skipBtn;
    private final LinearLayout nextBox;
    private final TextView nextBtn;
    private ImageView unlockBtn;
    private final TextView siteChip;
    private FrameLayout panel;

    private final GestureDetector gestures;
    private int dragMode; // 0 none, 1 brightness, 2 volume, 3 scrub
    private float dragStartX, dragStartY, dragStartValue;

    PlayerOverlay(Activity a, Host host, boolean tv) {
        super(a);
        this.activity = a;
        this.host = host;
        this.tv = tv;
        this.audio = (AudioManager) a.getSystemService(Context.AUDIO_SERVICE);
        setClipChildren(false);

        // ── controls layer (fades) ────────────────────────────────────────
        controls = new FrameLayout(a);
        addView(controls, match());
        View scrim = new View(a);
        scrim.setBackgroundColor(tv ? 0xA6000000 : 0x66000000); // TV: hide the embed's own paused UI
        controls.addView(scrim, match());

        View topShade = new View(a);
        topShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0xCC000000, 0x00000000}));
        controls.addView(topShade, new LayoutParams(-1, dp(120), Gravity.TOP));
        View bottomShade = new View(a);
        bottomShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xE6000000, 0x00000000}));
        controls.addView(bottomShade, new LayoutParams(-1, dp(170), Gravity.BOTTOM));

        // top bar: back · title/subtitle · (site controls) · (lock)
        LinearLayout top = row();
        top.setPadding(dp(8), dp(12), dp(12), 0);
        top.addView(iconButton(R.drawable.ic_pl_back, "Back", v -> host.back()));
        LinearLayout titles = new LinearLayout(a);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(8), 0, dp(8), 0);
        title = text(17, Color.WHITE, true);
        subtitle = text(13, 0xFFB3B3B3, false);
        titles.addView(title);
        titles.addView(subtitle);
        top.addView(titles, new LinearLayout.LayoutParams(0, -2, 1));
        top.addView(iconButton(R.drawable.ic_pl_touch, "Use site controls", v -> setSiteMode(true)));
        top.addView(iconButton(R.drawable.ic_pl_lock, "Lock screen", v -> setLocked(true)));
        controls.addView(top, new LayoutParams(-1, -2, Gravity.TOP));

        // centre: -10 · play/pause · +10
        LinearLayout centre = row();
        centre.setGravity(Gravity.CENTER);
        centre.addView(skipButton(false));
        playPause = new ImageView(a);
        playPause.setImageResource(R.drawable.ic_pl_play);
        playPause.setContentDescription("Play or pause");
        playPause.setPadding(dp(14), dp(14), dp(14), dp(14));
        playPause.setOnClickListener(v -> { togglePlay(); scheduleHide(); });
        remoteFocusable(playPause, dp(42));
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(dp(84), dp(84));
        pp.setMargins(dp(40), 0, dp(40), 0);
        centre.addView(playPause, pp);
        centre.addView(skipButton(true));
        controls.addView(centre, new LayoutParams(-2, -2, Gravity.CENTER));

        // bottom: seek bar + time, then action buttons
        LinearLayout bottom = new LinearLayout(a);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setPadding(dp(16), 0, dp(16), dp(10));
        LinearLayout seekRow = row();
        seekRow.setGravity(Gravity.CENTER_VERTICAL);
        seek = new SeekBar(a);
        seek.setMax(1000);
        seek.setProgressTintList(ColorStateList.valueOf(RED));
        seek.setThumbTintList(ColorStateList.valueOf(RED));
        seek.setSecondaryProgressTintList(ColorStateList.valueOf(0x80FFFFFF));
        seek.setProgressBackgroundTintList(ColorStateList.valueOf(0x40FFFFFF));
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean fromUser) {
                if (fromUser && dur > 0) {
                    scrubTarget = dur * p / 1000.0;
                    timeLeft.setText(fmt(scrubTarget) + " / " + fmt(dur));
                }
            }
            @Override public void onStartTrackingTouch(SeekBar s) { scrubbing = true; ui.removeCallbacks(hideRunnable); }
            @Override public void onStopTrackingTouch(SeekBar s) {
                scrubbing = false;
                if (scrubTarget >= 0) seekTo(scrubTarget);
                scrubTarget = -1;
                scheduleHide();
            }
        });
        seekRow.addView(seek, new LinearLayout.LayoutParams(0, dp(40), 1));
        timeLeft = text(13, Color.WHITE, false);
        timeLeft.setPadding(dp(8), 0, 0, 0);
        seekRow.addView(timeLeft);
        bottom.addView(seekRow);

        bottomButtons = row();
        bottomButtons.setGravity(Gravity.CENTER);
        bottomButtons.addView(labelButton(R.drawable.ic_pl_speed, "Speed (1x)", v -> showSpeedPanel()));
        btnSleep = labelButton(R.drawable.ic_pl_sleep, "Sleep", v -> showSleepPanel());
        bottomButtons.addView(btnSleep);
        btnEpisodes = labelButton(R.drawable.ic_pl_episodes, "Episodes", v -> showEpisodesPanel());
        bottomButtons.addView(btnEpisodes);
        bottomButtons.addView(labelButton(R.drawable.ic_pl_server, "Server", v -> showServerPanel()));
        btnQuality = labelButton(R.drawable.ic_pl_quality, "Quality", v -> showTrackPanel("quality"));
        btnQuality.setVisibility(GONE);
        bottomButtons.addView(btnQuality);
        btnAudio = labelButton(R.drawable.ic_pl_subtitles, "Audio & Subtitles", v -> showTrackPanel("audio"));
        btnAudio.setVisibility(GONE);
        bottomButtons.addView(btnAudio);
        btnNext = labelButton(R.drawable.ic_pl_next, "Next Episode", v -> fireNext());
        bottomButtons.addView(btnNext);
        bottom.addView(bottomButtons);
        controls.addView(bottom, new LayoutParams(-1, -2, Gravity.BOTTOM));

        // ── always-on-top bits (outside the fading layer) ─────────────────
        indicator = text(16, Color.WHITE, true);
        indicator.setGravity(Gravity.CENTER);
        indicator.setPadding(dp(18), dp(12), dp(18), dp(12));
        indicator.setBackground(round(0xB3000000, dp(12)));
        indicator.setCompoundDrawablePadding(dp(10));
        indicator.setVisibility(GONE);
        addView(indicator, new LayoutParams(-2, -2, Gravity.CENTER));

        seekHintL = seekHint(Gravity.START | Gravity.CENTER_VERTICAL);
        seekHintR = seekHint(Gravity.END | Gravity.CENTER_VERTICAL);

        skipBtn = text(15, Color.WHITE, true);
        skipBtn.setPadding(dp(18), dp(10), dp(18), dp(10));
        GradientDrawable sk = round(0x99000000, dp(4));
        sk.setStroke(dp(2), Color.WHITE);
        skipBtn.setBackground(sk);
        skipBtn.setVisibility(GONE);
        skipBtn.setOnClickListener(v -> doSkip());
        LayoutParams skp = new LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        skp.setMargins(0, 0, dp(28), dp(120));
        addView(skipBtn, skp);

        nextBox = row();
        nextBox.setGravity(Gravity.CENTER_VERTICAL);
        nextBox.setVisibility(GONE);
        TextView credits = text(14, Color.WHITE, true);
        credits.setText("Watch credits");
        credits.setPadding(dp(16), dp(10), dp(16), dp(10));
        credits.setBackground(round(0x99000000, dp(4)));
        credits.setOnClickListener(v -> { nextDismissed = true; hideNextBox(); });
        nextBox.addView(credits);
        nextBtn = text(14, Color.BLACK, true);
        nextBtn.setPadding(dp(16), dp(10), dp(16), dp(10));
        nextBtn.setBackground(round(Color.WHITE, dp(4)));
        nextBtn.setCompoundDrawablePadding(dp(6));
        nextBtn.setOnClickListener(v -> fireNext());
        LinearLayout.LayoutParams nb = new LinearLayout.LayoutParams(-2, -2);
        nb.setMargins(dp(10), 0, 0, 0);
        nextBox.addView(nextBtn, nb);
        LayoutParams nbp = new LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        nbp.setMargins(0, 0, dp(28), dp(120));
        addView(nextBox, nbp);

        unlockBtn = new ImageView(a);
        unlockBtn.setImageResource(R.drawable.ic_pl_unlock);
        unlockBtn.setContentDescription("Unlock");
        unlockBtn.setPadding(dp(14), dp(14), dp(14), dp(14));
        unlockBtn.setBackground(round(0x99000000, dp(28)));
        unlockBtn.setVisibility(GONE);
        unlockBtn.setOnClickListener(v -> setLocked(false));
        LayoutParams ulp = new LayoutParams(dp(56), dp(56), Gravity.START | Gravity.CENTER_VERTICAL);
        ulp.setMargins(dp(24), 0, 0, 0);
        addView(unlockBtn, ulp);

        siteChip = text(13, Color.WHITE, true);
        siteChip.setText("Superstream controls");
        siteChip.setPadding(dp(14), dp(8), dp(14), dp(8));
        siteChip.setBackground(round(0xCC000000, dp(18)));
        siteChip.setVisibility(GONE);
        siteChip.setOnClickListener(v -> setSiteMode(false));
        LayoutParams scp = new LayoutParams(-2, -2, Gravity.TOP | Gravity.END);
        scp.setMargins(0, dp(14), dp(14), 0);
        addView(siteChip, scp);

        toastView = text(14, Color.WHITE, false);
        toastView.setPadding(dp(16), dp(10), dp(16), dp(10));
        toastView.setBackground(round(0xE6202020, dp(8)));
        toastView.setVisibility(GONE);
        LayoutParams tp = new LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        tp.setMargins(dp(24), dp(72), dp(24), 0);
        addView(toastView, tp);

        gestures = new GestureDetector(a, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent e) {
                if (locked) { flashUnlock(); return true; }
                setControlsShown(!controlsShown);
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent e) {
                if (locked) return true;
                float x = e.getX(), w = getWidth();
                if (x < w * 0.38f) doubleTapSeek(-10);
                else if (x > w * 0.62f) doubleTapSeek(10);
                else togglePlay();
                return true;
            }
        });

        refreshMetaViews();
        setControlsShown(false);
        controls.setVisibility(GONE);
    }

    // ── public API (UI thread) ───────────────────────────────────────────────

    void reset() {
        active = false;
        cur = dur = buffered = 0;
        paused = true;
        nextDismissed = nextFired = false;
        countdown = -1;
        skipSegment = null;
        autoSkipped.clear();
        hideNextBox();
        skipBtn.setVisibility(GONE);
        closePanel();
        setControlsShown(false);
        controls.setVisibility(GONE);
    }

    void setMeta(JSONObject m) {
        meta = m == null ? new JSONObject() : m;
        refreshMetaViews();
    }

    void setPip(boolean pip) {
        inPip = pip;
        setVisibility(pip ? GONE : VISIBLE);
        if (pip) closePanel();
    }

    boolean isActive() { return active; }
    boolean isPaused() { return paused; }
    float speed() { return speed; }

    /** Back: close panel → unlock prompt → nothing (caller exits). */
    boolean handleBack() {
        if (panel != null) { closePanel(); return true; }
        if (locked) { flashUnlock(); return true; }
        if (tv && active && controlsShown) { setControlsShown(false); return true; }
        return false;
    }

    void togglePlay() {
        host.command(cmd(paused ? "play" : "pause"));
        paused = !paused;
        updatePlayIcon();
    }

    void toast(String msg) {
        toastView.setText(msg);
        toastView.setVisibility(VISIBLE);
        ui.removeCallbacks(hideToast);
        ui.postDelayed(hideToast, 3500);
    }

    void onProgress(double ct, double d, boolean p, double buf) {
        if (!(d > 0)) return;
        boolean first = !active;
        // Short clips are usually ads/previews: don't take over the screen.
        if (first && d < 90) return;
        cur = ct; dur = d; paused = p; buffered = buf;
        if (first) {
            active = true;
            controls.setVisibility(VISIBLE);
            setControlsShown(true);
        }
        updatePlayIcon();
        if (!scrubbing && dragMode != 3) {
            seek.setProgress((int) (cur / dur * 1000));
            timeLeft.setText("-" + fmt(Math.max(0, dur - cur)));
        }
        seek.setSecondaryProgress((int) (Math.max(cur, buffered) / dur * 1000));
        seek.setKeyProgressIncrement(Math.max(1, (int) Math.round(10 / dur * 1000)));
        checkSkip();
        checkNext();
    }

    void onEnded() {
        if (!active) return;
        if (sleepAtEnd) { // sleep timer: stop here, no next episode
            sleepAtEnd = false;
            updateSleepLabel();
            host.command(cmd("pause"));
            toast("Sleep timer: playback stopped");
            return;
        }
        if (hasNext() && !nextFired) {
            if (autoplayEnabled()) fireNext();
            else showNextBox();
        }
    }

    // ── touch handling ───────────────────────────────────────────────────────

    @Override
    public boolean onTouchEvent(MotionEvent e) {
        if (!active || siteMode || inPip) return false; // fall through to the embed
        gestures.onTouchEvent(e);
        if (locked) return true;
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                dragMode = 0;
                dragStartX = e.getX();
                dragStartY = e.getY();
                break;
            case MotionEvent.ACTION_MOVE: {
                float dx = e.getX() - dragStartX, dy = e.getY() - dragStartY;
                if (dragMode == 0) {
                    // Ignore swipes that start in the system-gesture edges.
                    if (dragStartY < dp(40) || dragStartY > getHeight() - dp(40)) break;
                    if (Math.abs(dy) > dp(24) && Math.abs(dy) > Math.abs(dx) * 1.5f) {
                        dragMode = dragStartX < getWidth() / 2f ? 1 : 2;
                        dragStartValue = dragMode == 1 ? currentBrightness() : currentVolumeFraction();
                    } else if (Math.abs(dx) > dp(24) && Math.abs(dx) > Math.abs(dy) * 1.5f && dur > 0) {
                        dragMode = 3;
                        dragStartValue = (float) cur;
                    }
                }
                if (dragMode == 1 || dragMode == 2) {
                    float v = clamp(dragStartValue - dy / (getHeight() * 0.8f), 0f, 1f);
                    if (dragMode == 1) setBrightness(v); else setVolumeFraction(v);
                    showIndicator(dragMode == 1 ? R.drawable.ic_pl_brightness : R.drawable.ic_pl_volume,
                            Math.round(v * 100) + "%");
                } else if (dragMode == 3) {
                    // full width ≈ 3 minutes
                    scrubTarget = clamp((float) (dragStartValue + dx / getWidth() * 180f), 0f, (float) dur - 1);
                    double delta = scrubTarget - dragStartValue;
                    showIndicator(0, fmt(scrubTarget) + "  (" + (delta >= 0 ? "+" : "−") + fmt(Math.abs(delta)) + ")");
                    seek.setProgress((int) (scrubTarget / dur * 1000));
                }
                break;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (dragMode == 3 && scrubTarget >= 0) seekTo(scrubTarget);
                if (dragMode != 0) ui.postDelayed(hideIndicator, 400);
                dragMode = 0;
                scrubTarget = -1;
                break;
        }
        return true;
    }

    // ── actions ──────────────────────────────────────────────────────────────

    private void seekTo(double t) {
        JSONObject c = cmd("seek");
        put(c, "t", t);
        host.command(c);
        cur = t;
    }

    private void seekBy(int s) {
        JSONObject c = cmd("seekBy");
        put(c, "d", s);
        host.command(c);
        cur = clamp((float) (cur + s), 0f, (float) Math.max(0, dur - 1));
    }

    private void doubleTapSeek(int s) {
        if (pendingSeek != 0 && Integer.signum(pendingSeek) != Integer.signum(s)) pendingSeek = 0;
        pendingSeek += s;
        seekBy(s);
        TextView hint = s < 0 ? seekHintL : seekHintR;
        (s < 0 ? seekHintR : seekHintL).setVisibility(GONE);
        hint.setText(s < 0 ? "«  " + Math.abs(pendingSeek) + "s" : Math.abs(pendingSeek) + "s  »");
        hint.setVisibility(VISIBLE);
        ui.removeCallbacks(hideSeekHints);
        ui.postDelayed(hideSeekHints, 800);
    }

    private void setLocked(boolean l) {
        locked = l;
        closePanel();
        if (l) { setControlsShown(false); flashUnlock(); toast("Screen locked"); }
        else { unlockBtn.setVisibility(GONE); setControlsShown(true); }
    }

    private void setSiteMode(boolean on) {
        siteMode = on;
        closePanel();
        controls.setVisibility(on ? GONE : (active ? VISIBLE : GONE));
        siteChip.setVisibility(on ? VISIBLE : GONE);
        if (on) toast("Using the server's own controls");
        else setControlsShown(true);
    }

    private void fireNext() {
        if (nextFired || !hasNext()) return;
        if (sleepAtEnd) { onEnded(); return; }
        nextFired = true;
        countdown = -1;
        hideNextBox();
        host.event("next", new JSONObject());
    }

    private void doSkip() {
        JSONObject seg = meta.optJSONObject("skip");
        if (seg == null || skipSegment == null) return;
        JSONObject s = seg.optJSONObject(skipSegment);
        if (s == null) return;
        seekTo(s.optDouble("end", cur));
        skipBtn.setVisibility(GONE);
    }

    private void checkSkip() {
        JSONObject seg = meta.optJSONObject("skip");
        String mode = meta.optString("skipMode", "manual");
        String found = null;
        if (seg != null && !"off".equals(mode)) {
            for (String k : new String[]{"intro", "outro"}) {
                JSONObject s = seg.optJSONObject(k);
                if (s != null && cur >= s.optDouble("start", -1) && cur < s.optDouble("end", -1) - 1) found = k;
            }
        }
        skipSegment = found;
        if (found != null && "auto".equals(mode)) {
            if (autoSkipped.add(found)) { doSkip(); toast("Skipped " + found); }
            return;
        }
        skipBtn.setText("outro".equals(found) ? "Skip Credits" : "Skip Intro");
        skipBtn.setVisibility(found != null && nextBox.getVisibility() != VISIBLE && !locked ? VISIBLE : GONE);
    }

    private void checkNext() {
        if (!hasNext() || nextDismissed || nextFired) return;
        double remaining = dur - cur;
        double threshold = Math.max(10, meta.optDouble("watchedThreshold", 20));
        if (remaining <= threshold && nextBox.getVisibility() != VISIBLE) showNextBox();
    }

    private void showNextBox() {
        skipBtn.setVisibility(GONE);
        nextBox.setVisibility(VISIBLE);
        if (autoplayEnabled()) {
            countdown = Math.max(1, meta.optInt("autoplaySeconds", 5));
            ui.removeCallbacks(tick);
            ui.post(tick);
        } else {
            countdown = -1;
            nextBtn.setText("▶  Next Episode");
        }
    }

    private void hideNextBox() {
        ui.removeCallbacks(tick);
        nextBox.setVisibility(GONE);
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (nextBox.getVisibility() != VISIBLE || countdown < 0) return;
            if (paused) { // don't advance while the user has paused
                nextBtn.setText("▶  Next Episode");
                ui.postDelayed(this, 1000);
                return;
            }
            if (countdown == 0) { fireNext(); return; }
            nextBtn.setText("▶  Next Episode in " + countdown);
            countdown--;
            ui.postDelayed(this, 1000);
        }
    };

    private boolean hasNext() { return meta.optJSONObject("next") != null; }
    private boolean autoplayEnabled() {
        return meta.optBoolean("autoplayEnabled", true) && meta.optInt("autoplaySeconds", 5) > 0;
    }

    /** Native player track info changed (or went away when back on the embed). */
    void onTracks(JSONObject t) {
        boolean has = t != null;
        btnQuality.setVisibility(has && t.optJSONArray("quality") != null
                && t.optJSONArray("quality").length() > 2 ? VISIBLE : GONE);
        JSONArray au = has ? t.optJSONArray("audio") : null, tx = has ? t.optJSONArray("text") : null;
        btnAudio.setVisibility(has && ((au != null && au.length() > 1) || (tx != null && tx.length() > 1)) ? VISIBLE : GONE);
        int h = has ? t.optInt("maxHeight") : 0;
        ((TextView) btnQuality.getChildAt(1)).setText(h >= 2000 ? "Quality · 4K" : h >= 1400 ? "Quality · 2K" : "Quality");
    }

    // ── panels (episodes / server / speed / tracks) ─────────────────────────

    private void showTrackPanel(String kind) {
        JSONObject t = host.tracks();
        if (t == null) return;
        if ("quality".equals(kind)) {
            LinearLayout list = openPanel("Quality");
            addTrackRows(list, "quality", t.optJSONArray("quality"));
        } else {
            LinearLayout list = openPanel("Audio & Subtitles");
            JSONArray au = t.optJSONArray("audio");
            if (au != null && au.length() > 1) {
                addHeading(list, "Audio");
                addTrackRows(list, "audio", au);
            }
            JSONArray tx = t.optJSONArray("text");
            if (tx != null && tx.length() > 1) {
                addHeading(list, "Subtitles");
                addTrackRows(list, "text", tx);
            }
        }
    }

    private void addTrackRows(LinearLayout list, String kind, JSONArray items) {
        if (items == null) return;
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String id = it.optString("id");
            boolean playable = it.optBoolean("playable", true);
            View r = addRow(list, it.optString("label"), null, it.optBoolean("selected"), playable ? v -> {
                host.selectTrack(kind, id);
                closePanel();
            } : null);
            if (!playable) r.setAlpha(0.4f);
        }
    }

    private void addHeading(LinearLayout list, String text) {
        TextView h = text(13, 0xFF8C8C8C, true);
        h.setText(text.toUpperCase(java.util.Locale.ROOT));
        h.setPadding(dp(20), dp(14), dp(16), dp(6));
        list.addView(h);
    }

    private final Runnable sleepTick = new Runnable() {
        @Override public void run() {
            if (sleepAt == 0) return;
            long left = sleepAt - System.currentTimeMillis();
            if (left <= 0) {
                sleepAt = 0;
                host.command(cmd("pause"));
                paused = true;
                updatePlayIcon();
                toast("Sleep timer: paused");
                setControlsShown(true);
            } else {
                ui.postDelayed(this, Math.min(30000, left));
            }
            updateSleepLabel();
        }
    };

    private void updateSleepLabel() {
        String label = "Sleep";
        if (sleepAtEnd) label = "Sleep · end of episode";
        else if (sleepAt > 0) label = "Sleep · " + Math.max(1, (sleepAt - System.currentTimeMillis() + 59999) / 60000) + "m";
        ((TextView) btnSleep.getChildAt(1)).setText(label);
    }

    private void showSleepPanel() {
        LinearLayout list = openPanel("Sleep timer");
        boolean off = sleepAt == 0 && !sleepAtEnd;
        addRow(list, "Off", null, off, v -> {
            sleepAt = 0; sleepAtEnd = false; ui.removeCallbacks(sleepTick); updateSleepLabel(); closePanel();
        });
        for (int min : new int[]{15, 30, 45, 60, 90}) {
            addRow(list, min + " minutes", null, false, v -> {
                sleepAtEnd = false;
                sleepAt = System.currentTimeMillis() + min * 60000L;
                ui.removeCallbacks(sleepTick);
                ui.postDelayed(sleepTick, 30000);
                updateSleepLabel();
                toast("Sleep timer: " + min + " minutes");
                closePanel();
            });
        }
        addRow(list, "End of this episode", null, sleepAtEnd, v -> {
            sleepAt = 0; ui.removeCallbacks(sleepTick); sleepAtEnd = true; updateSleepLabel();
            toast("Sleep timer: end of episode"); closePanel();
        });
    }

    private void showSpeedPanel() {
        LinearLayout list = openPanel("Playback speed");
        for (float s : SPEEDS) {
            String label = (s == 1f ? "1x (Normal)" : (s == (int) s ? (int) s + "x" : s + "x"));
            addRow(list, label, null, s == speed, v -> {
                speed = s;
                JSONObject c = cmd("rate");
                put(c, "r", s);
                host.command(c);
                ((TextView) ((LinearLayout) bottomButtons.getChildAt(0)).getChildAt(1))
                        .setText("Speed (" + label.split(" ")[0] + ")");
                closePanel();
            });
        }
    }

    private void showServerPanel() {
        LinearLayout list = openPanel("Server");
        JSONArray srcs = meta.optJSONArray("sources");
        String current = meta.optString("currentSource");
        if (srcs == null || srcs.length() == 0) {
            addRow(list, "No other servers", null, false, null);
            return;
        }
        for (int i = 0; i < srcs.length(); i++) {
            JSONObject s = srcs.optJSONObject(i);
            if (s == null) continue;
            String id = s.optString("id");
            String badge = s.isNull("badge") ? null : s.optString("badge", null);
            addRow(list, s.optString("label", id), badge, id.equals(current), v -> {
                closePanel();
                if (id.equals(current)) return;
                JSONObject d = new JSONObject();
                put(d, "id", id);
                host.event("pickSource", d);
            });
        }
    }

    private void showEpisodesPanel() {
        JSONObject eps = meta.optJSONObject("episodes");
        if (eps == null) return;
        LinearLayout list = openPanel("Season " + eps.optInt("season", 1));
        JSONArray items = eps.optJSONArray("list");
        if (items == null) return;
        View currentRow = null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject ep = items.optJSONObject(i);
            if (ep == null) continue;
            int n = ep.optInt("e");
            boolean isCur = ep.optBoolean("current");
            String label = n + ".  " + ep.optString("name", "Episode " + n);
            View row = addRow(list, label, ep.optBoolean("watched") ? "✓" : null, isCur, v -> {
                closePanel();
                if (isCur) return;
                JSONObject d = new JSONObject();
                put(d, "episode", n);
                host.event("pickEpisode", d);
            });
            if (isCur) currentRow = row;
        }
        if (currentRow != null) {
            View target = currentRow;
            ((View) list.getParent()).post(() -> ((ScrollView) list.getParent()).smoothScrollTo(0, Math.max(0, target.getTop() - dp(80))));
        }
    }

    private LinearLayout openPanel(String heading) {
        closePanel();
        ui.removeCallbacks(hideRunnable);
        panel = new FrameLayout(activity);
        panel.setBackgroundColor(0x99000000);
        panel.setOnClickListener(v -> closePanel());
        LinearLayout sheet = new LinearLayout(activity);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundColor(0xF2141414);
        sheet.setClickable(true);
        sheet.setPadding(0, dp(16), 0, dp(8));
        LinearLayout head = row();
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.setPadding(dp(20), 0, dp(8), dp(8));
        TextView h = text(18, Color.WHITE, true);
        h.setText(heading);
        head.addView(h, new LinearLayout.LayoutParams(0, -2, 1));
        head.addView(iconButton(R.drawable.ic_pl_close, "Close", v -> closePanel()));
        sheet.addView(head);
        ScrollView sv = new ScrollView(activity);
        LinearLayout list = new LinearLayout(activity);
        list.setOrientation(LinearLayout.VERTICAL);
        sv.addView(list);
        sheet.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1));
        int w = Math.min(dp(380), (int) (getWidth() * 0.5f));
        panel.addView(sheet, new LayoutParams(Math.max(w, dp(280)), -1, Gravity.END));
        addView(panel, match());
        setControlsShown(false);
        return list;
    }

    private View addRow(LinearLayout list, String label, String badge, boolean selected, OnClickListener click) {
        LinearLayout r = row();
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setMinimumHeight(dp(52));
        r.setPadding(dp(20), dp(6), dp(16), dp(6));
        if (selected) r.setBackgroundColor(0x33E50914);
        ImageView check = new ImageView(activity);
        check.setImageResource(R.drawable.ic_pl_check);
        check.setVisibility(selected ? VISIBLE : INVISIBLE);
        check.setColorFilter(RED);
        r.addView(check, new LinearLayout.LayoutParams(dp(22), dp(22)));
        TextView t = text(15, selected ? Color.WHITE : 0xFFD0D0D0, selected);
        t.setText(label);
        t.setMaxLines(2);
        t.setEllipsize(TextUtils.TruncateAt.END);
        t.setPadding(dp(14), 0, dp(8), 0);
        r.addView(t, new LinearLayout.LayoutParams(0, -2, 1));
        if (badge != null && !badge.isEmpty()) {
            TextView b = text(11, Color.WHITE, true);
            b.setText(badge);
            b.setPadding(dp(6), dp(2), dp(6), dp(2));
            b.setBackground(round("✓".equals(badge) ? 0x00000000 : 0xFF333333, dp(3)));
            r.addView(b);
        }
        if (click != null) {
            remoteFocusable(r, 0);
            r.setOnClickListener(click);
            r.setBackground(selected ? round(0x33E50914, 0) : null);
        }
        list.addView(r, new LinearLayout.LayoutParams(-1, -2));
        return r;
    }

    private void closePanel() {
        if (panel == null) return;
        removeView(panel);
        panel = null;
        scheduleHide();
    }

    // ── show / hide ──────────────────────────────────────────────────────────

    private final Runnable hideRunnable = () -> { if (!paused && !scrubbing && panel == null) setControlsShown(false); };
    private final Runnable hideIndicator = () -> indicator.setVisibility(GONE);
    private final Runnable hideToast = () -> toastView.setVisibility(GONE);
    private final Runnable hideSeekHints = () -> {
        seekHintL.setVisibility(GONE);
        seekHintR.setVisibility(GONE);
        pendingSeek = 0;
    };
    private final Runnable hideUnlock = () -> unlockBtn.setVisibility(GONE);

    private void setControlsShown(boolean show) {
        if (locked || siteMode) show = false;
        controlsShown = show;
        if (show && tv && active && panel == null && findFocus() == null) post(() -> playPause.requestFocus());
        controls.animate().cancel();
        controls.animate().alpha(show ? 1f : 0f).setDuration(show ? 150 : 250)
                .withStartAction(() -> { if (controlsShown) controls.setVisibility(active ? VISIBLE : GONE); })
                .withEndAction(() -> { if (!controlsShown) controls.setVisibility(INVISIBLE); })
                .start();
        // keep the seek row out of the way of buttons when hidden
        if (show) scheduleHide();
    }

    private void scheduleHide() {
        ui.removeCallbacks(hideRunnable);
        ui.postDelayed(hideRunnable, HIDE_DELAY);
    }

    private void flashUnlock() {
        unlockBtn.setVisibility(VISIBLE);
        ui.removeCallbacks(hideUnlock);
        ui.postDelayed(hideUnlock, 2500);
    }

    private void showIndicator(int icon, String label) {
        ui.removeCallbacks(hideIndicator);
        indicator.setCompoundDrawablesRelativeWithIntrinsicBounds(icon, 0, 0, 0);
        indicator.setText(label);
        indicator.setVisibility(VISIBLE);
    }

    private void updatePlayIcon() {
        playPause.setImageResource(paused ? R.drawable.ic_pl_play : R.drawable.ic_pl_pause);
    }

    private void refreshMetaViews() {
        title.setText(meta.optString("title", ""));
        String sub = meta.optString("subtitle", "");
        subtitle.setText(sub);
        subtitle.setVisibility(sub.isEmpty() ? GONE : VISIBLE);
        btnEpisodes.setVisibility(meta.optJSONObject("episodes") != null ? VISIBLE : GONE);
        btnNext.setVisibility(hasNext() ? VISIBLE : GONE);
        if (!hasNext()) hideNextBox();
    }

    // ── brightness / volume ─────────────────────────────────────────────────

    private float currentBrightness() {
        float b = activity.getWindow().getAttributes().screenBrightness;
        if (b < 0) {
            try {
                b = android.provider.Settings.System.getInt(activity.getContentResolver(),
                        android.provider.Settings.System.SCREEN_BRIGHTNESS) / 255f;
            } catch (Exception e) {
                b = 0.5f;
            }
        }
        return b;
    }

    private void setBrightness(float v) {
        WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
        lp.screenBrightness = Math.max(0.01f, v);
        activity.getWindow().setAttributes(lp);
    }

    /** Called on teardown: hand brightness back to the system setting. */
    void restoreBrightness() {
        WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
        lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
        activity.getWindow().setAttributes(lp);
    }

    private float currentVolumeFraction() {
        int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        return max > 0 ? audio.getStreamVolume(AudioManager.STREAM_MUSIC) / (float) max : 0;
    }

    private void setVolumeFraction(float v) {
        int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(v * max), 0);
    }

    // ── view helpers ─────────────────────────────────────────────────────────

    private View skipButton(boolean forward) {
        FrameLayout f = new FrameLayout(activity);
        ImageView i = new ImageView(activity);
        i.setImageResource(R.drawable.ic_pl_replay);
        if (forward) i.setScaleX(-1f);
        f.addView(i, new LayoutParams(dp(52), dp(52), Gravity.CENTER));
        TextView t = text(11, Color.WHITE, true);
        t.setText("10");
        LayoutParams tp = new LayoutParams(-2, -2, Gravity.CENTER);
        tp.topMargin = dp(4);
        f.addView(t, tp);
        f.setContentDescription(forward ? "Forward 10 seconds" : "Back 10 seconds");
        f.setOnClickListener(v -> { seekBy(forward ? 10 : -10); scheduleHide(); });
        f.setPadding(dp(6), dp(6), dp(6), dp(6));
        remoteFocusable(f, dp(32));
        return f;
    }

    private TextView seekHint(int gravity) {
        TextView t = text(18, Color.WHITE, true);
        t.setGravity(Gravity.CENTER);
        t.setBackground(round(0x59000000, dp(60)));
        t.setVisibility(GONE);
        LayoutParams lp = new LayoutParams(dp(120), dp(120), gravity);
        lp.setMargins(dp(48), 0, dp(48), 0);
        addView(t, lp);
        return t;
    }

    private ImageView iconButton(int icon, String desc, OnClickListener l) {
        ImageView b = new ImageView(activity);
        b.setImageResource(icon);
        b.setContentDescription(desc);
        b.setPadding(dp(12), dp(12), dp(12), dp(12));
        b.setOnClickListener(v -> { l.onClick(v); scheduleHide(); });
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(48), dp(48)));
        remoteFocusable(b, dp(24));
        return b;
    }

    private LinearLayout labelButton(int icon, String label, OnClickListener l) {
        LinearLayout b = row();
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(14), dp(8), dp(14), dp(8));
        b.setMinimumHeight(dp(44));
        ImageView i = new ImageView(activity);
        i.setImageResource(icon);
        b.addView(i, new LinearLayout.LayoutParams(dp(22), dp(22)));
        TextView t = text(13, Color.WHITE, true);
        t.setText(label);
        t.setPadding(dp(8), 0, 0, 0);
        b.addView(t);
        b.setContentDescription(label);
        b.setOnClickListener(v -> { l.onClick(v); scheduleHide(); });
        remoteFocusable(b, dp(8));
        return b;
    }

    /** Remote/keyboard focus: highlight + slight grow, like TV apps. */
    private void remoteFocusable(View v, int radius) {
        v.setFocusable(true);
        if (v.getBackground() == null) {
            StateListDrawable bg = new StateListDrawable();
            bg.addState(new int[]{android.R.attr.state_focused}, round(0x40FFFFFF, radius));
            bg.addState(new int[]{}, round(0x00000000, radius));
            v.setBackground(bg);
        }
        v.setOnFocusChangeListener((x, has) -> {
            x.animate().scaleX(has ? 1.1f : 1f).scaleY(has ? 1.1f : 1f).setDuration(120).start();
            if (has) scheduleHide();
        });
    }

    /**
     * Remote keys (TV, or a keyboard on phones). Returns true when consumed.
     * Hidden controls: OK/Play toggles, ◀ ▶ seek 10 s, ▲ ▼ show controls.
     * Visible controls: normal focus navigation between the buttons.
     */
    boolean onKey(KeyEvent e) {
        if (!active || siteMode || inPip) return false;
        int k = e.getKeyCode();
        if (e.getAction() != KeyEvent.ACTION_DOWN) {
            return k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER
                    || k == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        }
        switch (k) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                togglePlay();
                setControlsShown(true);
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                doubleTapSeek(10);
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                doubleTapSeek(-10);
                return true;
        }
        if (locked) { flashUnlock(); return true; }
        if (panel != null || controlsShown) {
            scheduleHide();
            return false; // let Android move focus / click the focused button
        }
        switch (k) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
                doubleTapSeek(-10);
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                doubleTapSeek(10);
                return true;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
                togglePlay();
                setControlsShown(true);
                return true;
            case KeyEvent.KEYCODE_DPAD_UP:
            case KeyEvent.KEYCODE_DPAD_DOWN:
                setControlsShown(true);
                return true;
        }
        return false;
    }

    private LinearLayout row() {
        LinearLayout l = new LinearLayout(activity);
        l.setOrientation(LinearLayout.HORIZONTAL);
        return l;
    }

    private TextView text(int sp, int color, boolean bold) {
        TextView t = new TextView(activity);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.create("sans-serif" + (bold ? "-medium" : ""), Typeface.NORMAL));
        t.setSingleLine(false);
        return t;
    }

    private static GradientDrawable round(int color, int radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(radius);
        return g;
    }

    private static LayoutParams match() { return new LayoutParams(-1, -1); }

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private static float clamp(float v, float lo, float hi) { return Math.max(lo, Math.min(hi, v)); }

    static String fmt(double s) {
        int t = (int) Math.max(0, Math.round(s));
        int h = t / 3600, m = (t % 3600) / 60, sec = t % 60;
        return h > 0 ? String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, sec)
                : String.format(java.util.Locale.US, "%d:%02d", m, sec);
    }

    private static JSONObject cmd(String c) {
        JSONObject o = new JSONObject();
        put(o, "cmd", c);
        return o;
    }

    private static void put(JSONObject o, String k, Object v) {
        try { o.put(k, v); } catch (Exception ignored) {}
    }
}
