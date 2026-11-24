package com.runconfig.netmon;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;

/** Servlet-thread correlation and nested client suppression; reactive flows do not inherit this context. */
public final class ExchangeContext {
    private static final ThreadLocal<Deque<String>> INBOUND = new ThreadLocal<Deque<String>>() {
        protected Deque<String> initialValue() { return new ArrayDeque<String>(); }
    };
    private static final ThreadLocal<Integer> DEPTH = new ThreadLocal<Integer>() {
        protected Integer initialValue() { return 0; }
    };
    private static final ThreadLocal<Map<String, Object>> TIMEOUTS = new ThreadLocal<Map<String, Object>>();
    private ExchangeContext() { }
    public static String currentInbound() { return INBOUND.get().peek(); }
    public static void pushInbound(String id) { INBOUND.get().push(id); }
    public static void popInbound() { if (!INBOUND.get().isEmpty()) INBOUND.get().pop(); }
    public static boolean enterOutbound() {
        int depth = DEPTH.get();
        DEPTH.set(depth + 1);
        return depth == 0;
    }
    public static void exitOutbound() { DEPTH.set(Math.max(0, DEPTH.get() - 1)); }
    public static int outboundDepth() { return DEPTH.get(); }
    public static void pendingTimeouts(Map<String, Object> timeouts) { TIMEOUTS.set(timeouts); }
    public static Map<String, Object> takePendingTimeouts() {
        Map<String, Object> value = TIMEOUTS.get();
        TIMEOUTS.remove();
        return value;
    }
}
