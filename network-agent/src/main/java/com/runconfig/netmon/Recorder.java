package com.runconfig.netmon;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Advice-facing JDK-only facade. Start/end are safe to call from different threads. */
public final class Recorder {
    static final int MAX_PENDING = 10000;
    // Exchanges whose end never fires (unread HttpURLConnection, abandoned streams) would otherwise pin entries
    // forever; insertion order makes the eldest entry the cheapest eviction victim.
    private static final Map<String, Long> STARTS = new LinkedHashMap<String, Long>(256, 0.75f, false) {
        protected boolean removeEldestEntry(Map.Entry<String, Long> eldest) { return size() > MAX_PENDING; }
    };
    private Recorder() { }
    public static String startOutbound(String client, String method, String url, List<String[]> headers, Map<String, Object> timeouts) {
        return start("outbound", client, method, url, headers, timeouts);
    }
    public static String startInbound(String client, String method, String url, List<String[]> headers) {
        return start("inbound", client, method, url, headers, null);
    }
    private static String start(String direction, String client, String method, String url, List<String[]> headers, Map<String, Object> timeouts) {
        String id = Events.nextId();
        long start = System.currentTimeMillis();
        synchronized (STARTS) { STARTS.put(id, System.nanoTime()); }
        Events.emit(Events.start(id, "outbound".equals(direction) ? ExchangeContext.currentInbound() : null,
                direction, client, method, Masking.maskUrl(url), start, Masking.maskHeaders(headers), timeouts));
        return id;
    }
    public static void end(String id, Integer status, String error, List<String[]> respHeaders, Body req, Body resp, String remote) {
        Long start;
        synchronized (STARTS) { start = STARTS.remove(id); }
        if (start == null) return;
        double duration = (System.nanoTime() - start) / 1000000.0;
        Events.emit(Events.end(id, status, error, duration, null, Masking.maskHeaders(respHeaders), req, resp, remote));
    }
    public static void body(String id, String which, Body value) { Events.body(id, which, value); }

    static boolean isPending(String id) { synchronized (STARTS) { return STARTS.containsKey(id); } }
    static int pendingCount() { synchronized (STARTS) { return STARTS.size(); } }
}
