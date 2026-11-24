package com.runconfig.netmon;

import java.lang.management.ManagementFactory;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/** Builds exact NDJSON wire records, retaining no application objects. */
public final class Events {
    private static final AtomicLong SEQUENCE = new AtomicLong();
    private static final String PID = ManagementFactory.getRuntimeMXBean().getName().split("@")[0];
    private static volatile Sender sender;
    private Events() { }

    public static void setSender(Sender value) { sender = value; }
    public static String nextId() { return PID + "-" + Long.toString(SEQUENCE.incrementAndGet(), 36); }
    public static void emit(Map<String, Object> event) {
        Sender target = sender;
        if (target != null) target.offer(Json.stringify(event));
    }
    public static String hello(String id) {
        Map<String, Object> event = event("hello");
        event.put("id", id);
        event.put("pid", Long.parseLong(PID));
        event.put("javaVersion", System.getProperty("java.version"));
        event.put("springBootVersion", null);
        event.put("agentVersion", "1.0.0");
        return Json.stringify(event);
    }
    public static Map<String, Object> event(String type) {
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        result.put("type", type);
        return result;
    }
    public static List<String[]> headers(List<String[]> input) { return input == null ? java.util.Collections.<String[]>emptyList() : input; }
    public static Map<String, Object> start(String id, String parentId, String direction, String client,
            String method, String url, long time, List<String[]> requestHeaders, Map<String, Object> timeouts) {
        Map<String, Object> e = event("start");
        e.put("x", id); e.put("parentId", parentId); e.put("direction", direction); e.put("client", client);
        e.put("method", method); e.put("url", url); e.put("startTime", time);
        e.put("thread", Thread.currentThread().getName()); e.put("requestHeaders", headers(requestHeaders)); e.put("timeouts", timeouts(timeouts));
        return e;
    }

    static final String[] TIMEOUT_KEYS = { "connectMs", "readMs", "writeMs", "callMs", "connectionRequestMs" };

    /**
     * C-3 requires a non-null {@code timeouts} to carry all five keys (the extension's parser rejects partial
     * objects and drops the whole exchange). Each client only knows a subset, so the shape is fixed here, once.
     */
    static Map<String, Object> timeouts(Map<String, Object> source) {
        if (source == null) return null;
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        for (String key : TIMEOUT_KEYS) {
            Object value = source.get(key);
            result.put(key, value instanceof Number ? value : null);
        }
        return result;
    }
    public static Map<String, Object> end(String id, Integer status, String error, double durationMs, Double ttfbMs,
            List<String[]> responseHeaders, Body requestBody, Body responseBody, String remote) {
        Map<String, Object> e = event("end");
        e.put("x", id); e.put("status", status); e.put("error", error); e.put("durationMs", durationMs);
        e.put("ttfbMs", ttfbMs); e.put("responseHeaders", headers(responseHeaders));
        e.put("requestBody", requestBody == null ? null : requestBody.toMap());
        e.put("responseBody", responseBody == null ? null : responseBody.toMap());
        e.put("remoteAddress", remote);
        return e;
    }
    public static void body(String id, String which, Body value) {
        Map<String, Object> e = event("body");
        e.put("x", id); e.put("which", which); e.put("body", value == null ? null : value.toMap()); emit(e);
    }
    public static void config(String springBootVersion, String serverPort, String contextPath,
            List<Map<String, Object>> properties, List<Map<String, Object>> system) {
        Map<String, Object> e = event("config");
        e.put("springBootVersion", springBootVersion); e.put("serverPort", serverPort); e.put("contextPath", contextPath);
        e.put("properties", properties); e.put("system", system); emit(e);
    }
    public static String stats(int queued, long dropped) {
        Map<String, Object> e = event("stats"); e.put("queued", queued); e.put("dropped", dropped); return Json.stringify(e);
    }
}
