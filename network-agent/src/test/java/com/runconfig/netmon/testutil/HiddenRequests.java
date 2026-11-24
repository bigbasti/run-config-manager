package com.runconfig.netmon.testutil;

import javax.servlet.DispatcherType;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletRequestWrapper;

/** Mirrors Tomcat's package-private ApplicationHttpRequest, which wraps the request on non-REQUEST dispatches. */
public final class HiddenRequests {
    private HiddenRequests() { }

    public static HttpServletRequest wrap(HttpServletRequest request, DispatcherType type) {
        return new Hidden(request, type);
    }

    static final class Hidden extends HttpServletRequestWrapper {
        private final DispatcherType type;
        Hidden(HttpServletRequest request, DispatcherType type) { super(request); this.type = type; }
        @Override public DispatcherType getDispatcherType() { return type; }
    }
}
