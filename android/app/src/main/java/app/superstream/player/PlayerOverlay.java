package app.superstream.player;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.graphics.drawable.StateListDrawable;
import android.view.GestureDetector;
import android.view.ScaleGestureDetector;
import android.view.KeyEvent;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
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
        /** true = show the site's own player (embed takeover off). */
        void sitePlayer(boolean on);
        /** Fill the screen (crop) or fit the whole picture; remembered by the app. */
        void setFill(boolean fill);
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
    private final ImageView btnSite, btnLock;
    private boolean nativeActive;
    private boolean coverLoading;  // cover shows "Loading · <server>"
    // TV (YouTube-style): title on top; seek bar, buttons and shelves at the bottom.
    // Zones moved through with ▲▼: 0 seek bar, 1 buttons, 2 shelf (panel content).
    private int tvZone;
    private double tvScrub = -1;          // pending seek target while scrubbing
    private LinearLayout tvShelf, tvPlayBtn, seekRowView;
    private final java.util.List<LinearLayout> tvShelfRows = new java.util.ArrayList<>();
    private View tvOpener;                // button that opened the shelf
    // loading cover: hides the embed page until the video plays
    private final FrameLayout cover;
    private final ImageView coverBg;
    private final TextView coverTitle, coverSub, coverStatus;
    private final ProgressBar coverSpin, bufferSpin;
    private final LinearLayout coverButtons;
    private FrameLayout panel;

    private final GestureDetector gestures;
    private int dragMode; // 0 none, 1 brightness, 2 volume, 3 scrub
    private float dragStartX, dragStartY, dragStartValue;
    // pinch out = fill the screen, pinch in = fit (like Netflix)
    private ScaleGestureDetector scaler;
    private float pinch = 1f;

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
        // TV: no full-screen scrim, the picture stays clear (YouTube TV style)
        scrim.setBackgroundColor(tv ? 0x00000000 : 0x66000000);
        controls.addView(scrim, match());

        View topShade = new View(a);
        topShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0xCC000000, 0x00000000}));
        controls.addView(topShade, new LayoutParams(-1, dp(120), Gravity.TOP));
        View bottomShade = new View(a);
        bottomShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xE6000000, 0x00000000}));
        controls.addView(bottomShade, new LayoutParams(-1, dp(tv ? 300 : 170), Gravity.BOTTOM));

        // top bar: back · title/subtitle · (site controls) · (lock)
        LinearLayout top = row();
        top.setPadding(dp(8), dp(12), dp(12), 0);
        ImageView backBtn = iconButton(R.drawable.ic_pl_back, "Back", v -> host.back());
        if (tv) backBtn.setVisibility(GONE); // the remote's Back does this
        top.addView(backBtn);
        LinearLayout titles = new LinearLayout(a);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(8), 0, dp(8), 0);
        title = text(17, Color.WHITE, true);
        subtitle = text(13, 0xFFB3B3B3, false);
        titles.addView(title);
        titles.addView(subtitle);
        top.addView(titles, new LinearLayout.LayoutParams(0, -2, 1));
        // TV: no lock (a remote can't unlock it) and no site player (the
        // remote can't drive the embed page)
        btnSite = iconButton(R.drawable.ic_pl_touch, "Use the site's player", v -> setSiteMode(true));
        btnSite.setVisibility(tv ? GONE : VISIBLE);
        top.addView(btnSite);
        btnLock = iconButton(R.drawable.ic_pl_lock, "Lock screen", v -> setLocked(true));
        btnLock.setVisibility(tv ? GONE : VISIBLE);
        top.addView(btnLock);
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
        if (tv) centre.setVisibility(GONE); // TV: play/pause lives in the bottom row
        controls.addView(centre, new LayoutParams(-2, -2, Gravity.CENTER));

        // bottom: seek bar + time, then action buttons
        LinearLayout bottom = new LinearLayout(a);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setPadding(dp(16), 0, dp(16), dp(10));
        LinearLayout seekRow = row();
        seekRowView = seekRow;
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
        if (tv) { seek.setFocusable(false); seekRow.setPadding(dp(6), 0, dp(10), 0); }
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
        btnAudio = labelButton(R.drawable.ic_pl_subtitles, "Audio & Subtitles", v -> showAudioSubs());
        bottomButtons.addView(btnAudio);
        btnNext = labelButton(R.drawable.ic_pl_next, "Next Episode", v -> fireNext());
        bottomButtons.addView(btnNext);
        bottom.addView(bottomButtons);
        if (tv) {
            // order like YouTube TV: play · next · episodes  ……  audio & subs · server · quality · speed · sleep
            tvPlayBtn = labelButton(R.drawable.ic_pl_play, "Play", v -> togglePlay());
            View speedBtn = bottomButtons.getChildAt(0), serverBtn = bottomButtons.getChildAt(3);
            bottomButtons.removeAllViews();
            bottomButtons.setGravity(Gravity.CENTER_VERTICAL);
            for (View v : new View[]{tvPlayBtn, btnNext, btnEpisodes}) bottomButtons.addView(v);
            bottomButtons.addView(new View(a), new LinearLayout.LayoutParams(0, 1, 1));
            for (View v : new View[]{btnAudio, serverBtn, btnQuality, speedBtn, btnSleep}) bottomButtons.addView(v);
            tvShelf = new LinearLayout(a);
            tvShelf.setOrientation(LinearLayout.VERTICAL);
            tvShelf.setVisibility(GONE);
            bottom.addView(tvShelf);
            bottom.setPadding(dp(40), 0, dp(40), dp(22));
            setFocusable(true);
            setDescendantFocusability(FOCUS_BEFORE_DESCENDANTS);
        }
        controls.addView(bottom, new LayoutParams(-1, -2, Gravity.BOTTOM));

        // ── always-on-top bits (outside the fading layer) ─────────────────
        indicator = text(16, Color.WHITE, true);
        indicator.setGravity(Gravity.CENTER);
        indicator.setPadding(dp(18), dp(12), dp(18), dp(12));
        indicator.setBackground(round(0xB3000000, dp(12)));
        indicator.setCompoundDrawablePadding(dp(10));
        indicator.setVisibility(GONE);
        addView(indicator, new LayoutParams(-2, -2, Gravity.CENTER));

        bufferSpin = new ProgressBar(a);
        bufferSpin.setIndeterminate(true);
        bufferSpin.setIndeterminateTintList(ColorStateList.valueOf(RED));
        bufferSpin.setVisibility(GONE);
        addView(bufferSpin, new LayoutParams(dp(56), dp(56), Gravity.CENTER));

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
        // bottom-left, clear of the site player's own top bar
        LayoutParams scp = new LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.START);
        scp.setMargins(dp(14), 0, 0, dp(110));
        addView(siteChip, scp);

        // ── loading cover (above the embed and the controls) ──────────────
        cover = new FrameLayout(a);
        cover.setBackgroundColor(Color.BLACK);
        cover.setClickable(true); // the embed page underneath never gets touches
        coverBg = new ImageView(a);
        coverBg.setScaleType(ImageView.ScaleType.CENTER_CROP);
        coverBg.setAlpha(0.35f);
        cover.addView(coverBg, match());
        View coverShade = new View(a);
        coverShade.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xF2000000, 0x66000000}));
        cover.addView(coverShade, match());
        LinearLayout cc = new LinearLayout(a);
        cc.setOrientation(LinearLayout.VERTICAL);
        cc.setGravity(Gravity.CENTER_HORIZONTAL);
        cc.setPadding(dp(32), dp(24), dp(32), dp(24));
        coverTitle = text(tv ? 30 : 24, Color.WHITE, true);
        coverTitle.setGravity(Gravity.CENTER);
        cc.addView(coverTitle);
        coverSub = text(15, 0xFFB3B3B3, false);
        coverSub.setGravity(Gravity.CENTER);
        coverSub.setPadding(0, dp(4), 0, 0);
        cc.addView(coverSub);
        LinearLayout statusRow = row();
        statusRow.setGravity(Gravity.CENTER);
        statusRow.setPadding(0, dp(22), 0, 0);
        coverSpin = new ProgressBar(a);
        coverSpin.setIndeterminate(true);
        coverSpin.setIndeterminateTintList(ColorStateList.valueOf(RED));
        statusRow.addView(coverSpin, new LinearLayout.LayoutParams(dp(26), dp(26)));
        coverStatus = text(15, 0xFFE5E5E5, false);
        coverStatus.setGravity(Gravity.CENTER);
        coverStatus.setPadding(dp(12), 0, 0, 0);
        statusRow.addView(coverStatus);
        cc.addView(statusRow);
        coverButtons = row();
        coverButtons.setGravity(Gravity.CENTER);
        coverButtons.setPadding(0, dp(26), 0, 0);
        cc.addView(coverButtons);
        cover.addView(cc, new LayoutParams(-1, -2, Gravity.CENTER));
        cover.setVisibility(GONE);
        addView(cover, match());

        toastView = text(14, Color.WHITE, false);
        toastView.setPadding(dp(16), dp(10), dp(16), dp(10));
        toastView.setBackground(round(0xE6202020, dp(8)));
        toastView.setVisibility(GONE);
        LayoutParams tp = new LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        tp.setMargins(dp(24), dp(72), dp(24), 0);
        addView(toastView, tp);

        if (!tv) {
            scaler = new ScaleGestureDetector(a, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                @Override public boolean onScaleBegin(ScaleGestureDetector d) { pinch = 1f; return true; }
                @Override public boolean onScale(ScaleGestureDetector d) { pinch *= d.getScaleFactor(); return true; }
                @Override public void onScaleEnd(ScaleGestureDetector d) {
                    boolean fill = meta.optBoolean("videoFill", false);
                    if (pinch > 1.08f && !fill) applyFill(true);
                    else if (pinch < 0.92f && fill) applyFill(false);
                }
            });
            scaler.setQuickScaleEnabled(false); // double-tap is ±10 s, not zoom
        }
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
        bufferSpin.setVisibility(GONE);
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

    // ── loading cover ────────────────────────────────────────────────────────

    /** Opaque "Loading · <server>" screen over the embed page. */
    void showCover(String status) {
        coverLoading = status == null;
        coverStatus.setText(status == null ? loadingText() : status);
        coverSpin.setVisibility(VISIBLE);
        coverButtons.removeAllViews();
        coverButtons.addView(coverButton("Change server", false, v -> showServerPanel()));
        coverButtons.addView(coverButton("Back", false, v -> host.back()));
        showCoverView();
    }

    /** Cover with a message and what to do next (server failed, nothing plays). */
    void coverError(String msg) {
        coverLoading = false;
        coverStatus.setText(msg);
        coverSpin.setVisibility(GONE);
        coverButtons.removeAllViews();
        coverButtons.addView(coverButton("Try another server", true, v -> {
            showCover("Finding another server…");
            host.event("nextSource", new JSONObject());
        }));
        if (!tv) coverButtons.addView(coverButton("Use the site's player", false, v -> setSiteMode(true)));
        coverButtons.addView(coverButton("Change server", false, v -> showServerPanel()));
        coverButtons.addView(coverButton("Back", false, v -> host.back()));
        showCoverView();
    }

    private void showCoverView() {
        if (cover.getVisibility() != VISIBLE) {
            cover.animate().cancel();
            cover.setAlpha(1f);
            cover.setVisibility(VISIBLE);
        }
        bufferSpin.setVisibility(GONE);
        if (tv && coverButtons.getChildCount() > 0) post(() -> coverButtons.getChildAt(0).requestFocus());
    }

    void hideCover() {
        if (cover.getVisibility() != VISIBLE) return;
        cover.animate().cancel();
        cover.animate().alpha(0f).setDuration(250).withEndAction(() -> {
            cover.setVisibility(GONE);
            cover.setAlpha(1f);
        }).start();
        if (tv && active) post(this::requestFocus);
    }

    private String loadingText() {
        String id = meta.optString("currentSource", "");
        JSONArray srcs = meta.optJSONArray("sources");
        if (srcs != null) {
            for (int i = 0; i < srcs.length(); i++) {
                JSONObject s = srcs.optJSONObject(i);
                if (s != null && id.equals(s.optString("id"))) return "Loading · " + s.optString("label", id);
            }
        }
        return "Loading…";
    }

    boolean coverShown() { return cover.getVisibility() == VISIBLE && cover.getAlpha() > 0.5f; }

    void setCoverBackdrop(Bitmap b) { coverBg.setImageBitmap(b); }

    /** Native player is rebuffering. */
    void setBuffering(boolean b) {
        bufferSpin.setVisibility(b && active && !coverShown() ? VISIBLE : GONE);
    }

    /** ExoPlayer took over (or went away): the site's player makes no sense then. */
    void setNativeActive(boolean on) {
        nativeActive = on;
        btnSite.setVisibility(on || tv ? GONE : VISIBLE);
        if (on && siteMode) setSiteMode(false);
        if (!on) bufferSpin.setVisibility(GONE);
    }

    private TextView coverButton(String label, boolean primary, OnClickListener l) {
        TextView b = text(15, primary ? Color.BLACK : Color.WHITE, true);
        b.setText(label);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(20), dp(11), dp(20), dp(11));
        b.setMinHeight(dp(46));
        StateListDrawable bg = new StateListDrawable();
        GradientDrawable focused = round(primary ? Color.WHITE : 0x66FFFFFF, dp(6));
        focused.setStroke(dp(2), Color.WHITE);
        bg.addState(new int[]{android.R.attr.state_focused}, focused);
        bg.addState(new int[]{android.R.attr.state_pressed}, round(primary ? 0xFFDDDDDD : 0x55FFFFFF, dp(6)));
        bg.addState(new int[]{}, round(primary ? Color.WHITE : 0x33FFFFFF, dp(6)));
        b.setBackground(bg);
        b.setFocusable(true);
        b.setOnClickListener(l);
        b.setOnFocusChangeListener((x, has) ->
                x.animate().scaleX(has ? 1.06f : 1f).scaleY(has ? 1.06f : 1f).setDuration(120).start());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.setMargins(dp(6), dp(6), dp(6), dp(6));
        b.setLayoutParams(lp);
        return b;
    }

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
        if (!scrubbing && dragMode != 3 && tvScrub < 0) {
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
        if (scaler != null && !locked) {
            scaler.onTouchEvent(e);
            if (scaler.isInProgress() || e.getPointerCount() > 1) {
                dragMode = 0;
                scrubTarget = -1;
                return true;
            }
        }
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

    private void applyFill(boolean fill) {
        put(meta, "videoFill", fill);
        host.setFill(fill);
        toast(fill ? "Zoomed to fill the screen" : "Fit to screen");
    }

    private void setLocked(boolean l) {
        locked = l;
        closePanel();
        if (l) { setControlsShown(false); flashUnlock(); toast("Screen locked"); }
        else { unlockBtn.setVisibility(GONE); setControlsShown(true); }
    }

    private void setSiteMode(boolean on) {
        if (on && nativeActive) return; // the embed is hidden behind ExoPlayer
        siteMode = on;
        closePanel();
        host.sitePlayer(on);
        if (on) {
            cover.setVisibility(GONE);
            bufferSpin.setVisibility(GONE);
        }
        controls.setVisibility(on ? GONE : (active ? VISIBLE : GONE));
        siteChip.setVisibility(on ? VISIBLE : GONE);
        if (on) toast("Using the site's player (ads possible)");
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
        // always shown while the built-in player plays: says what you get, even with one resolution
        btnQuality.setVisibility(has && t.optJSONArray("quality") != null ? VISIBLE : GONE);
        JSONArray au = has ? t.optJSONArray("audio") : null, tx = has ? t.optJSONArray("text") : null;
        int h = has ? t.optInt("maxHeight") : 0;
        ((TextView) btnQuality.getChildAt(1)).setText(h >= 2000 ? "Quality · 4K" : h >= 1400 ? "Quality · 2K"
                : h >= 1000 ? "Quality · 1080p" : h > 0 ? "Quality · " + h + "p" : "Quality");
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

    /**
     * Audio & Subtitles like Netflix: audio on the left, subtitles on the
     * right (TV: two rows of cards). Picking one applies it at once.
     */
    private void showAudioSubs() {
        JSONObject t = host.tracks();
        JSONArray au = t != null ? t.optJSONArray("audio") : null;
        JSONArray tx = t != null ? t.optJSONArray("text") : null;
        LinearLayout la, ls;
        if (tv) {
            la = openPanel("Audio");
            ls = tvShelfRow("Subtitles");
        } else {
            LinearLayout[] cols = openSplitPanel("Audio", "Subtitles");
            la = cols[0];
            ls = cols[1];
        }
        fillTracks(la, "audio", au, "Default");
        addRow(ls, "Look for Subtitles", null, false, v -> {
            closePanel();
            host.event("searchCaptions",new JSONObject());
        });
        addRow(ls, "Open subtitle file", null, false, v -> {
            closePanel();
            host.event("openCaptions",new JSONObject());
        });
        fillTracks(ls, "text", tx, "Off");
    }

    private void fillTracks(LinearLayout list, String kind, JSONArray items, String empty) {
        if (items == null || items.length() == 0) {
            addRow(list, empty, null, true, null);
            return;
        }
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String id = it.optString("id");
            boolean playable = it.optBoolean("playable", true);
            View r = addRow(list, it.optString("label"), null, it.optBoolean("selected"), playable ? v -> {
                host.selectTrack(kind, id);
                markSelected(list, v);
            } : null);
            if (!playable) r.setAlpha(0.4f);
        }
    }

    private void markSelected(LinearLayout list, View chosen) {
        for (int i = 0; i < list.getChildCount(); i++) {
            View c = list.getChildAt(i);
            boolean on = c == chosen;
            c.setActivated(on);
            if (!tv && c instanceof LinearLayout && ((LinearLayout) c).getChildCount() > 1) {
                ((LinearLayout) c).getChildAt(0).setVisibility(on ? VISIBLE : INVISIBLE);
                c.setBackground(on ? round(0x33E50914, 0) : null);
            }
        }
        if (tv) list.setTag(chosen);
    }

    /** Phone: full-screen two-column panel (Audio | Subtitles). */
    private LinearLayout[] openSplitPanel(String left, String right) {
        closePanel();
        ui.removeCallbacks(hideRunnable);
        panel = new FrameLayout(activity);
        panel.setBackgroundColor(0xF20A0A0A);
        panel.setClickable(true);
        LinearLayout cols = row();
        cols.setPadding(dp(40), dp(52), dp(40), dp(16));
        LinearLayout[] lists = new LinearLayout[2];
        String[] heads = {left, right};
        for (int i = 0; i < 2; i++) {
            LinearLayout col = new LinearLayout(activity);
            col.setOrientation(LinearLayout.VERTICAL);
            TextView h = text(20, Color.WHITE, true);
            h.setText(heads[i]);
            h.setPadding(dp(20), 0, 0, dp(10));
            col.addView(h);
            ScrollView sv = new ScrollView(activity);
            LinearLayout l = new LinearLayout(activity);
            l.setOrientation(LinearLayout.VERTICAL);
            sv.addView(l);
            col.addView(sv, new LinearLayout.LayoutParams(-1, 0, 1));
            cols.addView(col, new LinearLayout.LayoutParams(0, -1, 1));
            lists[i] = l;
        }
        panel.addView(cols, match());
        ImageView close = iconButton(R.drawable.ic_pl_close, "Close", v -> closePanel());
        LayoutParams cp = new LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.END);
        cp.setMargins(0, dp(12), dp(16), 0);
        panel.addView(close, cp);
        addView(panel, match());
        setControlsShown(false);
        return lists;
    }

    // ── TV: zones, shelf rows, cards ─────────────────────────────────────────

    private LinearLayout tvShelfRow(String heading) {
        TextView h = text(15, 0xFFD8D8D8, true);
        h.setText(heading);
        h.setPadding(dp(4), dp(14), 0, dp(8));
        tvShelf.addView(h);
        HorizontalScrollView hsv = new HorizontalScrollView(activity);
        hsv.setHorizontalScrollBarEnabled(false);
        hsv.setClipToPadding(false);
        hsv.setPadding(dp(6), dp(6), dp(6), dp(6));
        LinearLayout l = row();
        hsv.addView(l);
        tvShelf.addView(hsv);
        tvShelfRows.add(l);
        return l;
    }

    private View addCard(LinearLayout list, String label, String badge, boolean selected, OnClickListener click) {
        LinearLayout c = new LinearLayout(activity);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(16), dp(12), dp(16), dp(12));
        c.setMinimumWidth(dp(160));
        TextView t = text(15, Color.WHITE, true);
        t.setText(label);
        t.setMaxLines(2);
        t.setEllipsize(TextUtils.TruncateAt.END);
        t.setMaxWidth(dp(240));
        c.addView(t);
        if (badge != null && !badge.isEmpty()) {
            TextView b = text(11, Color.WHITE, true);
            b.setText(badge);
            b.setPadding(dp(6), dp(2), dp(6), dp(2));
            b.setBackground(round(0xFF3A3A42, dp(3)));
            LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-2, -2);
            bp.topMargin = dp(6);
            c.addView(b, bp);
        }
        StateListDrawable bg = new StateListDrawable();
        GradientDrawable f = round(0xFF2C2C34, dp(8));
        f.setStroke(dp(3), Color.WHITE);
        GradientDrawable on = round(0xFF26262D, dp(8));
        on.setStroke(dp(2), RED);
        bg.addState(new int[]{android.R.attr.state_focused}, f);
        bg.addState(new int[]{android.R.attr.state_activated}, on);
        bg.addState(new int[]{}, round(0xFF1C1C22, dp(8)));
        c.setBackground(bg);
        c.setActivated(selected);
        if (selected) list.setTag(c);
        if (click != null) {
            c.setFocusable(true);
            c.setOnClickListener(click);
            c.setOnFocusChangeListener((x, has) ->
                    x.animate().scaleX(has ? 1.06f : 1f).scaleY(has ? 1.06f : 1f).setDuration(120).start());
        } else {
            c.setAlpha(0.7f);
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.setMargins(0, 0, dp(12), 0);
        list.addView(c, lp);
        return c;
    }

    private void tvHighlightScrub(boolean on) {
        if (seekRowView == null) return;
        seekRowView.setBackground(on ? round(0x26FFFFFF, dp(20)) : null);
        seek.setThumbTintList(ColorStateList.valueOf(on ? Color.WHITE : RED));
    }

    private void tvEnterScrub() {
        tvZone = 0;
        tvScrub = -1;
        tvHighlightScrub(true);
        requestFocus(); // nothing in the button row looks focused
    }

    private void tvEnterRow(View target) {
        tvZone = 1;
        tvScrub = -1;
        tvHighlightScrub(false);
        View t = target != null && target.isShown() && target.getParent() == bottomButtons ? target : tvPlayBtn;
        t.requestFocus();
    }

    /** Focus row `row`, or the nearest row in direction `dir` that has something to pick. */
    private boolean tvFocusShelf(int row, int dir) {
        for (int r = row; r >= 0 && r < tvShelfRows.size(); r += dir) {
            if (tvFocusShelf(r)) return true;
        }
        return false;
    }

    private boolean tvFocusShelf(int row) {
        if (row < 0 || row >= tvShelfRows.size()) return false;
        LinearLayout l = tvShelfRows.get(row);
        View sel = l.getTag() instanceof View ? (View) l.getTag() : null;
        if (sel == null || !sel.isFocusable()) {
            for (int i = 0; i < l.getChildCount(); i++) {
                if (l.getChildAt(i).isFocusable()) { sel = l.getChildAt(i); break; }
            }
        }
        if (sel == null) return false;
        tvZone = 2;
        tvHighlightScrub(false);
        sel.requestFocus();
        return true;
    }

    private int tvShelfRowOfFocus() {
        if (tvZone != 2) return -1;
        View f = findFocus();
        for (int i = 0; i < tvShelfRows.size(); i++) {
            for (View p = f; p != null && p != this; p = p.getParent() instanceof View ? (View) p.getParent() : null) {
                if (p == tvShelfRows.get(i)) return i;
            }
        }
        return 0;
    }

    /**
     * YouTube-TV-style remote handling.
     * Hidden: OK pauses + shows, ◀▶ seek 10 s, ▲▼ show.
     * Seek bar: ◀▶ scrub (faster when held), OK jumps / plays-pauses, ▲ hides, ▼ buttons.
     * Buttons / shelf: ◀▶ OK handled by Android focus; ▲▼ move between rows.
     */
    private boolean onTvKey(KeyEvent e) {
        int k = e.getKeyCode();
        boolean down = e.getAction() == KeyEvent.ACTION_DOWN;
        switch (k) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (down) { togglePlay(); setControlsShown(true); }
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                if (down) doubleTapSeek(10);
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                if (down) doubleTapSeek(-10);
                return true;
        }
        boolean up = k == KeyEvent.KEYCODE_DPAD_UP, dn = k == KeyEvent.KEYCODE_DPAD_DOWN;
        boolean left = k == KeyEvent.KEYCODE_DPAD_LEFT, right = k == KeyEvent.KEYCODE_DPAD_RIGHT;
        boolean ok = k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER;
        if (!(up || dn || left || right || ok)) return false;
        // buttons + shelf: Android moves focus sideways and clicks
        if (controlsShown && tvZone != 0 && (left || right || ok)) {
            scheduleHide();
            return false;
        }
        if (!down) return true;
        if (!controlsShown) {
            if (ok) {
                if (skipBtn.getVisibility() == VISIBLE) doSkip();
                else if (nextBox.getVisibility() == VISIBLE) fireNext();
                else { togglePlay(); setControlsShown(true); }
            } else if (left || right) {
                doubleTapSeek(left ? -10 : 10);
            } else {
                setControlsShown(true);
            }
            return true;
        }
        if (tvZone == 0) {
            if (left || right) {
                int step = 10 * (1 + Math.min(5, e.getRepeatCount() / 4));
                double base = tvScrub >= 0 ? tvScrub : cur;
                tvScrub = clamp((float) (base + (left ? -step : step)), 0f, (float) Math.max(0, dur - 1));
                if (dur > 0) seek.setProgress((int) (tvScrub / dur * 1000));
                timeLeft.setText(fmt(tvScrub) + " / " + fmt(dur));
                scheduleHide();
            } else if (ok) {
                if (tvScrub >= 0) { seekTo(tvScrub); tvScrub = -1; }
                else togglePlay();
                scheduleHide();
            } else if (up) {
                setControlsShown(false);
            } else {
                tvEnterRow(null);
                scheduleHide();
            }
            return true;
        }
        if (tvZone == 1) {
            if (up) tvEnterScrub();
            else if (panel != null) tvFocusShelf(0, 1);
            scheduleHide();
            return true;
        }
        int r = tvShelfRowOfFocus();
        if (up) {
            if (!tvFocusShelf(r - 1, -1)) closePanel();
        } else {
            tvFocusShelf(r + 1, 1);
        }
        return true;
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
        if (tv) {
            // shelf of cards under the buttons; `panel` is only a marker here
            tvOpener = findFocus();
            panel = new FrameLayout(activity);
            addView(panel, new LayoutParams(0, 0));
            tvShelf.removeAllViews();
            tvShelfRows.clear();
            tvShelf.setVisibility(VISIBLE);
            LinearLayout l = tvShelfRow(heading);
            post(() -> tvFocusShelf(0, 1));
            return l;
        }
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
        if (tv && panel != null) return addCard(list, label, badge, selected, click);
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
        if (tv) {
            tvShelf.removeAllViews();
            tvShelfRows.clear();
            tvShelf.setVisibility(GONE);
            if (controlsShown) tvEnterRow(tvOpener);
        }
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
        boolean was = controlsShown;
        controlsShown = show;
        if (tv && active) {
            if (show && !was) tvEnterScrub();
            if (!show) { tvScrub = -1; tvHighlightScrub(false); }
        }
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
        ui.postDelayed(hideRunnable, tv ? 5000 : HIDE_DELAY);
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
        if (tvPlayBtn != null) {
            ((ImageView) tvPlayBtn.getChildAt(0)).setImageResource(paused ? R.drawable.ic_pl_play : R.drawable.ic_pl_pause);
            ((TextView) tvPlayBtn.getChildAt(1)).setText(paused ? "Play" : "Pause");
        }
    }

    private void refreshMetaViews() {
        title.setText(meta.optString("title", ""));
        String sub = meta.optString("subtitle", "");
        coverTitle.setText(meta.optString("title", ""));
        coverSub.setText(sub);
        coverSub.setVisibility(sub.isEmpty() ? GONE : VISIBLE);
        if (coverLoading) coverStatus.setText(loadingText());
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
        if (tv) return onTvKey(e);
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
