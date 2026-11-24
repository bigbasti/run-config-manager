package com.runconfig.netmon;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.servlet.DispatcherType;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** Runs without an installed agent (own surefire fork): no sender, so emit() is a no-op and only state is checked. */
final class RecorderLimitsTest {
    @Test void pendingStartsAreBoundedEvictingTheOldest() {
        List<String> ids = new ArrayList<String>();
        for (int i = 0; i < Recorder.MAX_PENDING + 50; i++)
            ids.add(Recorder.startOutbound("url-connection", "GET", "http://x/" + i, null, null));
        assertEquals(Recorder.MAX_PENDING, Recorder.pendingCount());
        assertFalse(Recorder.isPending(ids.get(0)));
        assertFalse(Recorder.isPending(ids.get(49)));
        assertTrue(Recorder.isPending(ids.get(ids.size() - Recorder.MAX_PENDING)));
        assertTrue(Recorder.isPending(ids.get(ids.size() - 1)));
        Recorder.end(ids.get(ids.size() - 1), 200, null, null, null, null, null);
        assertEquals(Recorder.MAX_PENDING - 1, Recorder.pendingCount());
        for (String id : ids) Recorder.end(id, 200, null, null, null, null, null);
        assertEquals(0, Recorder.pendingCount());
    }

    @Test void timeoutsAreNormalisedToAllFiveKeys() {
        Map<String, Object> partial = new LinkedHashMap<String, Object>();
        partial.put("readMs", 200);
        partial.put("connectMs", 0);
        partial.put("bogus", 1);
        Map<String, Object> start = Events.start("1-a", null, "outbound", "url-connection", "GET", "http://x/", 0L, null, partial);
        assertEquals("{\"connectMs\":0,\"readMs\":200,\"writeMs\":null,\"callMs\":null,\"connectionRequestMs\":null}",
                Json.stringify(start.get("timeouts")));
        Map<String, Object> empty = Events.start("1-b", null, "outbound", "apache-hc4", "GET", "http://x/", 0L, null,
                new LinkedHashMap<String, Object>());
        assertEquals("{\"connectMs\":null,\"readMs\":null,\"writeMs\":null,\"callMs\":null,\"connectionRequestMs\":null}",
                Json.stringify(empty.get("timeouts")));
        assertNull(Events.start("1-c", null, "inbound", "servlet", "GET", "http://x/", 0L, null, null).get("timeouts"));
    }

    @Test void servletStartFailureAfterStartLineDoesNotLeak() {
        Map<String, Object> attributes = new LinkedHashMap<String, Object>();
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] { HttpServletRequest.class }, (proxy, method, args) -> {
                    switch (method.getName()) {
                        case "getDispatcherType": return DispatcherType.REQUEST;
                        case "getRequestURL": return new StringBuffer("http://localhost/leak");
                        case "getMethod": return "GET";
                        case "getHeaderNames": return Collections.emptyEnumeration();
                        case "setAttribute": attributes.put((String) args[0], args[1]); return null;
                        case "removeAttribute": attributes.remove(args[0]); return null;
                        case "getAttribute": return attributes.get(args[0]);
                        default: return null;
                    }
                });
        HttpServletResponse response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] { HttpServletResponse.class }, (proxy, method, args) -> null);
        int before = Recorder.pendingCount();
        IllegalStateException failure = assertThrows(IllegalStateException.class,
                () -> ServletSupport.start(request, response, () -> { throw new IllegalStateException("boom"); }));
        assertEquals("boom", failure.getMessage());
        assertEquals(before, Recorder.pendingCount());
        assertNull(ExchangeContext.currentInbound());
        assertNull(attributes.get(ServletSupport.MARKER));
    }
}
