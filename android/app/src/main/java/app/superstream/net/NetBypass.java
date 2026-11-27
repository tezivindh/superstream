package app.superstream.net;

import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Dns;
import okhttp3.Headers;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Works around ISP DNS blocking (Jio answers blocked hosts such as
 * api.themoviedb.org with a sinkhole address).
 *
 * For every host a WebView requests, the system DNS answer is checked once.
 * If it is a known sinkhole (or the lookup fails), the host is resolved over
 * DNS-over-HTTPS (Cloudflare, then Google) and the request is performed here
 * with OkHttp and handed back to the WebView. Unblocked hosts are untouched.
 */
public final class NetBypass {

    private static final String TAG = "NetBypass";

    /** Addresses Jio's resolver returns for blocked domains. */
    private static final Set<String> SINKHOLES = new HashSet<>(Arrays.asList(
            "49.44.79.236",
            "2405:200:1607:2820:41:0:0:36"));

    private static final Map<String, Boolean> bypassCache = new ConcurrentHashMap<>();
    private static final Map<String, List<InetAddress>> dohCache = new ConcurrentHashMap<>();

    private static final OkHttpClient dohClient = new OkHttpClient.Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .build();

    private static final OkHttpClient client = new OkHttpClient.Builder()
            .dns(NetBypass::resolve)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build();

    private NetBypass() {}

    /** Shared client with the DoH fallback (used by the native video player). */
    public static OkHttpClient httpClient() {
        return client;
    }

    /** True when this host's system DNS answer is blocked. Cached per host. */
    public static boolean needsBypass(String host) {
        if (host == null || host.isEmpty() || host.equals("localhost")) return false;
        Boolean cached = bypassCache.get(host);
        if (cached != null) return cached;
        boolean blocked;
        try {
            InetAddress[] addrs = InetAddress.getAllByName(host);
            blocked = false;
            for (InetAddress a : addrs) {
                if (SINKHOLES.contains(a.getHostAddress())) {
                    blocked = true;
                    break;
                }
            }
        } catch (UnknownHostException e) {
            // Unresolvable via the ISP: try DoH; only bypass if DoH knows it.
            blocked = !dohLookup(host).isEmpty();
        }
        if (blocked) Log.i(TAG, "ISP DNS blocks " + host + " -> using DNS-over-HTTPS");
        bypassCache.put(host, blocked);
        return blocked;
    }

    /** OkHttp DNS: DoH for blocked hosts, system DNS otherwise. */
    private static List<InetAddress> resolve(String host) throws UnknownHostException {
        if (needsBypass(host)) {
            List<InetAddress> r = dohLookup(host);
            if (!r.isEmpty()) return r;
        }
        return Dns.SYSTEM.lookup(host);
    }

    private static List<InetAddress> dohLookup(String host) {
        List<InetAddress> cached = dohCache.get(host);
        if (cached != null) return cached;
        List<InetAddress> out = new ArrayList<>();
        String[] endpoints = {"https://1.1.1.1/dns-query", "https://8.8.8.8/resolve"};
        for (String ep : endpoints) {
            for (String type : new String[] {"A", "AAAA"}) {
                try {
                    Request req = new Request.Builder()
                            .url(ep + "?name=" + host + "&type=" + type)
                            .header("Accept", "application/dns-json")
                            .build();
                    try (Response res = dohClient.newCall(req).execute()) {
                        if (!res.isSuccessful() || res.body() == null) continue;
                        JSONArray ans = new JSONObject(res.body().string()).optJSONArray("Answer");
                        for (int i = 0; ans != null && i < ans.length(); i++) {
                            JSONObject a = ans.getJSONObject(i);
                            int t = a.optInt("type");
                            if (t == 1 || t == 28) { // A / AAAA (skip CNAME records)
                                InetAddress ip = InetAddress.getByName(a.getString("data"));
                                if (!SINKHOLES.contains(ip.getHostAddress())) out.add(ip);
                            }
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "DoH " + ep + " " + type + " " + host + ": " + e.getMessage());
                }
            }
            if (!out.isEmpty()) break;
        }
        // IPv4 first: many emulators / networks have no IPv6 route.
        Collections.sort(out, (a, b) -> Integer.compare(a.getAddress().length, b.getAddress().length));
        if (!out.isEmpty()) dohCache.put(host, out);
        return out;
    }

    private static final Set<String> SKIP_REQUEST_HEADERS = new HashSet<>(Arrays.asList(
            "accept-encoding", "host", "connection", "content-length"));
    // content-type is passed via WebResourceResponse(mime, charset); repeating
    // it in the header map makes WebView send it twice ("a, a; charset=...").
    private static final Set<String> SKIP_RESPONSE_HEADERS = new HashSet<>(Arrays.asList(
            "content-encoding", "content-length", "transfer-encoding", "connection", "content-type"));

    /**
     * Performs a WebView request through OkHttp. Returns null for requests
     * that cannot be replayed (bodies are not exposed by WebView), letting the
     * WebView try on its own.
     */
    public static WebResourceResponse proxy(WebResourceRequest req) {
        String method = req.getMethod().toUpperCase(Locale.ROOT);
        if (!method.equals("GET") && !method.equals("HEAD") && !method.equals("OPTIONS")) return null;
        String url = req.getUrl().toString();
        try {
            Request.Builder b = new Request.Builder().url(url).method(method, null);
            for (Map.Entry<String, String> h : req.getRequestHeaders().entrySet()) {
                if (SKIP_REQUEST_HEADERS.contains(h.getKey().toLowerCase(Locale.ROOT))) continue;
                b.header(h.getKey(), h.getValue());
            }
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null && !cookies.isEmpty()) b.header("Cookie", cookies);

            Response res = client.newCall(b.build()).execute();

            Headers rh = res.headers();
            for (String c : rh.values("Set-Cookie")) CookieManager.getInstance().setCookie(url, c);

            Map<String, String> headers = new HashMap<>();
            for (String name : rh.names()) {
                String lower = name.toLowerCase(Locale.ROOT);
                if (SKIP_RESPONSE_HEADERS.contains(lower) || lower.equals("set-cookie")) continue;
                headers.put(name, String.join(", ", rh.values(name)));
            }

            String contentType = res.header("Content-Type", "application/octet-stream");
            String mime = contentType.split(";")[0].trim();
            String charset = null;
            for (String part : contentType.split(";")) {
                part = part.trim();
                if (part.toLowerCase(Locale.ROOT).startsWith("charset=")) charset = part.substring(8);
            }

            int code = res.code();
            // WebResourceResponse rejects 3xx (redirects are already followed).
            if (code >= 300 && code < 400) code = 200;
            String reason = res.message().isEmpty() ? "OK" : res.message();
            return new WebResourceResponse(mime, charset, code, reason, headers,
                    res.body() != null ? res.body().byteStream() : new ByteArrayInputStream(new byte[0]));
        } catch (Exception e) {
            Log.w(TAG, "proxy failed " + url + ": " + e.getMessage());
            return null;
        }
    }

    /** Convenience for WebViewClient.shouldInterceptRequest. */
    public static WebResourceResponse intercept(WebResourceRequest req) {
        String scheme = req.getUrl().getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return null;
        if (!needsBypass(req.getUrl().getHost())) return null;
        return proxy(req);
    }
}
