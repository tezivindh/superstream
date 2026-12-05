package app.superstream.player;

import android.net.Uri;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.TransferListener;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Lets ExoPlayer play any audio language of a multi-audio MPEG-TS stream.
 *
 * Some servers ship one HLS stream whose TS segments carry several audio
 * tracks (e.g. Hindi, Tamil, Telugu… as separate PIDs). ExoPlayer's HLS path
 * keeps only one audio stream per chunk (the lowest PID of a stream type), so
 * only the first language ever plays. This DataSource wrapper:
 *  - parses PAT/PMT of TS segments once to learn the audio PIDs + languages
 *  - swaps the PID field of TS packet headers between the slot PID ExoPlayer
 *    reads (lowest audio PID) and the chosen language's PID
 * Only packet-header PID bits change; PAT/PMT contents and payloads don't.
 * Playlists, non-TS and encrypted data (no sync byte) pass through untouched.
 */
@UnstableApi
final class TsAudioSwapDataSource implements DataSource {

    private static final String TAG = "TsAudioSwap";
    private static final int PACKET = 188;

    /** Audio streams of the current title and the chosen one (shared, thread-safe). */
    static final class State {
        static final class Stream {
            final int pid, type;
            final String lang; // 2-letter where known, else raw code or ""
            Stream(int pid, int type, String lang) { this.pid = pid; this.type = type; this.lang = lang; }
        }

        volatile List<Stream> audio = Collections.emptyList(); // same type, sorted by PID
        volatile int slotPid = -1;   // PID ExoPlayer plays (lowest audio PID)
        volatile int target = -1;    // PID to play instead; -1 = the slot's own language
        volatile String preferred;   // 2-letter preferred language, or null
        volatile boolean userChose;  // a manual pick wins over the preference
        volatile Runnable onDiscovered;
        private final Set<String> tsUris = Collections.synchronizedSet(new LinkedHashSet<>());

        /** PID currently heard. */
        int playingPid() { return target > 0 ? target : slotPid; }

        void onPmt(List<Stream> list) {
            if (list.size() < 2 || !audio.isEmpty()) return;
            int slot = list.get(0).pid;
            for (Stream s : list) {
                // swapping only rewrites the low byte: all PIDs must share the high bits
                if ((s.pid >> 8) != (slot >> 8)) return;
            }
            audio = Collections.unmodifiableList(list);
            slotPid = slot;
            String pref = preferred;
            if (!userChose && pref != null) {
                for (Stream s : list) {
                    if (pref.equals(s.lang)) { target = s.pid == slot ? -1 : s.pid; break; }
                }
            }
            Log.i(TAG, "audio streams: " + list.size() + ", playing PID " + playingPid());
            Runnable r = onDiscovered;
            if (r != null) r.run();
        }

        void markTs(Uri uri) {
            if (uri == null) return;
            if (tsUris.size() > 200) tsUris.clear();
            tsUris.add(uri.toString());
        }

        boolean isTs(Uri uri) { return uri != null && tsUris.contains(uri.toString()); }
    }

    /** ISO 639-2 (as in TS language descriptors) → ISO 639-1. */
    private static final Map<String, String> ISO3 = new HashMap<>();
    static {
        String[] pairs = {
            "hin", "hi", "tam", "ta", "tel", "te", "mal", "ml", "kan", "kn", "ben", "bn", "mar", "mr",
            "guj", "gu", "pan", "pa", "urd", "ur", "ori", "or", "eng", "en", "jpn", "ja", "kor", "ko",
            "zho", "zh", "chi", "zh", "spa", "es", "fra", "fr", "fre", "fr", "deu", "de", "ger", "de",
            "ita", "it", "por", "pt", "rus", "ru", "ara", "ar", "tur", "tr", "tha", "th", "ind", "id",
            "vie", "vi", "pol", "pl", "nld", "nl", "dut", "nl",
        };
        for (int i = 0; i < pairs.length; i += 2) ISO3.put(pairs[i], pairs[i + 1]);
    }

    static String toIso2(String code) {
        if (code == null) return "";
        String c = code.trim().toLowerCase(Locale.ROOT);
        if (c.length() == 2) return c;
        String m = ISO3.get(c);
        return m != null ? m : c;
    }

    /** "Tamil" for "ta"; the code in capitals when unknown. */
    static String displayName(String lang, int index) {
        if (lang == null || lang.isEmpty() || "und".equals(lang)) return "Audio " + (index + 1);
        String name = new Locale(lang).getDisplayLanguage(Locale.ENGLISH);
        return name == null || name.isEmpty() || name.equalsIgnoreCase(lang)
                ? lang.toUpperCase(Locale.ROOT) : name;
    }

    static final class Factory implements DataSource.Factory {
        private final DataSource.Factory upstream;
        private final State state;
        Factory(DataSource.Factory upstream, State state) { this.upstream = upstream; this.state = state; }
        @NonNull @Override public DataSource createDataSource() {
            return new TsAudioSwapDataSource(upstream.createDataSource(), state);
        }
    }

    private final DataSource upstream;
    private final State state;
    private final byte[] pkt = new byte[PACKET];
    private long pos;
    private boolean decided, ts;
    private int pmtPid = -1;
    private int swapped;
    private Uri uri;

    private TsAudioSwapDataSource(DataSource upstream, State state) {
        this.upstream = upstream;
        this.state = state;
    }

    @Override public void addTransferListener(@NonNull TransferListener l) { upstream.addTransferListener(l); }

    @Override
    public long open(@NonNull DataSpec spec) throws IOException {
        pos = spec.position;
        uri = spec.uri;
        decided = false;
        ts = false;
        pmtPid = -1;
        swapped = 0;
        if (spec.position % PACKET != 0 && state.isTs(spec.uri)) { decided = true; ts = true; }
        return upstream.open(spec);
    }

    @Override
    public int read(@NonNull byte[] buf, int off, int len) throws IOException {
        int n = upstream.read(buf, off, len);
        if (n > 0) process(buf, off, n);
        return n;
    }

    private void process(byte[] buf, int off, int n) {
        for (int i = 0; i < n; i++, pos++) {
            int k = (int) (pos % PACKET);
            byte b = buf[off + i];
            if (!decided) {
                decided = true;
                ts = k == 0 && b == 0x47;
                if (ts) state.markTs(uri);
            }
            if (!ts) return;
            if (k == 0 && b != 0x47) { ts = false; return; } // lost sync: stop touching bytes
            pkt[k] = b;
            if (k == 2) {
                int t = state.target, a = state.slotPid;
                if (t > 0 && a > 0 && t != a) {
                    int pid = ((pkt[1] & 0x1f) << 8) | (b & 0xff);
                    if (pid == a) { buf[off + i] = (byte) (t & 0xff); swapped++; }
                    else if (pid == t) buf[off + i] = (byte) (a & 0xff);
                }
            } else if (k == PACKET - 1) {
                onPacket();
            }
        }
    }

    /** PAT → PMT PID; PMT → audio streams (only until discovered). */
    private void onPacket() {
        if (!state.audio.isEmpty()) return;
        if ((pkt[1] & 0x40) == 0) return; // not a section start
        int pid = ((pkt[1] & 0x1f) << 8) | (pkt[2] & 0xff);
        if (pid != 0 && pid != pmtPid) return;
        int afc = (pkt[3] >> 4) & 3;
        if ((afc & 1) == 0) return; // no payload
        int s = 4;
        if ((afc & 2) != 0) s += 1 + (pkt[4] & 0xff);
        if (s >= PACKET) return;
        s += 1 + (pkt[s] & 0xff); // pointer field
        if (s + 12 > PACKET) return;
        int secLen = ((pkt[s + 1] & 0x0f) << 8) | (pkt[s + 2] & 0xff);
        int end = Math.min(s + 3 + secLen - 4, PACKET);
        if (pid == 0) {
            for (int i = s + 8; i + 4 <= end; i += 4) {
                int prog = ((pkt[i] & 0xff) << 8) | (pkt[i + 1] & 0xff);
                if (prog != 0) { pmtPid = ((pkt[i + 2] & 0x1f) << 8) | (pkt[i + 3] & 0xff); break; }
            }
            return;
        }
        int progInfo = ((pkt[s + 10] & 0x0f) << 8) | (pkt[s + 11] & 0xff);
        List<State.Stream> all = new ArrayList<>();
        for (int i = s + 12 + progInfo; i + 5 <= end; ) {
            int type = pkt[i] & 0xff;
            int epid = ((pkt[i + 1] & 0x1f) << 8) | (pkt[i + 2] & 0xff);
            int esLen = ((pkt[i + 3] & 0x0f) << 8) | (pkt[i + 4] & 0xff);
            String lang = "";
            for (int d = i + 5; d + 2 <= Math.min(i + 5 + esLen, end); d += 2 + (pkt[d + 1] & 0xff)) {
                if ((pkt[d] & 0xff) == 0x0a && d + 5 <= end) {
                    lang = toIso2(new String(new char[]{(char) pkt[d + 2], (char) pkt[d + 3], (char) pkt[d + 4]}));
                }
            }
            if (isAudio(type)) all.add(new State.Stream(epid, type, lang));
            i += 5 + esLen;
        }
        if (all.size() < 2) return;
        Collections.sort(all, (x, y) -> x.pid - y.pid);
        // ExoPlayer plays the lowest PID of its stream type: offer that type only
        int slotType = all.get(0).type;
        List<State.Stream> same = new ArrayList<>();
        for (State.Stream st : all) if (st.type == slotType) same.add(st);
        state.onPmt(same);
    }

    private static boolean isAudio(int type) {
        return type == 0x03 || type == 0x04 || type == 0x0f || type == 0x11 || type == 0x81 || type == 0x87;
    }

    @Nullable @Override public Uri getUri() { return upstream.getUri(); }

    @NonNull @Override public Map<String, List<String>> getResponseHeaders() { return upstream.getResponseHeaders(); }

    @Override
    public void close() throws IOException {
        if (swapped > 0) Log.d(TAG, "segment: swapped " + swapped + " audio packets to PID " + state.target);
        upstream.close();
    }
}
