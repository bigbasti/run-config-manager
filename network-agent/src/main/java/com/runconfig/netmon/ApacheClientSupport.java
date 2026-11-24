package com.runconfig.netmon;

import java.io.InputStream;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class ApacheClientSupport {
    private ApacheClientSupport() { }

    public static final class State {
        final String id;
        final Body requestBody;
        State(String id, Body requestBody) { this.id = id; this.requestBody = requestBody; }
    }

    /**
     * Always enters the outbound depth and always returns a non-null marker, so {@link #exit} can undo exactly
     * what this did. Only the outermost call records (id != null): HC5's executeOpen delegates to doExecute,
     * CloseableHttpClient.execute(..., handler) overloads delegate to either, and a Spring
     * HttpComponentsClientHttpRequestFactory above already holds the depth (the Spring layer wins).
     */
    public static State begin(Object[] arguments, boolean hc5) {
        if (!ExchangeContext.enterOutbound()) {
            try {
                Object nested = request(arguments);
                if (nested != null) ExchangeContext.pendingTimeouts(timeouts(nested, hc5));
            } catch (Throwable ignored) { }
            return new State(null, null);
        }
        try { return record(arguments, hc5); }
        catch (Throwable ignored) { return new State(null, null); }
    }

    public static void exit(State state, Object response, Throwable error, boolean hc5) {
        if (state == null) return;
        try { finish(state, response, error, hc5); }
        catch (Throwable ignored) { }
        finally { ExchangeContext.exitOutbound(); }
    }

    private static Object request(Object[] arguments) {
        Object request = null;
        for (Object arg : arguments) {
            if (arg == null) continue;
            if (ClientReflection.call(arg, "getRequestLine") != null || ClientReflection.call(arg, "getMethod") != null
                    && ClientReflection.call(arg, "getUri") != null) request = arg;
        }
        return request;
    }

    private static State record(Object[] arguments, boolean hc5) {
        Object request = null;
        Object host = null;
        for (Object arg : arguments) {
            if (arg == null) continue;
            if (ClientReflection.call(arg, "getRequestLine") != null || ClientReflection.call(arg, "getMethod") != null
                    && ClientReflection.call(arg, "getUri") != null) request = arg;
            if (arg.getClass().getName().endsWith("HttpHost")) host = arg;
        }
        if (request == null) return new State(null, null);
        Map<String, Object> timeouts = timeouts(request, hc5);
        Object line = ClientReflection.call(request, "getRequestLine");
        String method = ClientReflection.text(ClientReflection.call(line, "getMethod"));
        if (method == null) method = ClientReflection.text(ClientReflection.call(request, "getMethod"));
        Object uri = ClientReflection.call(request, "getURI");
        if (uri == null) uri = ClientReflection.call(request, "getUri");
        if (uri == null) uri = ClientReflection.call(line, "getUri");
        String url = String.valueOf(uri);
        if (host != null && !url.startsWith("http")) url = host.toString() + url;
        Object entity = ClientReflection.call(request, "getEntity");
        Body body = entity == null ? null : requestBody(entity);
        String id = Recorder.startOutbound(hc5 ? "apache-hc5" : "apache-hc4", method, url,
                ClientReflection.headers(request), timeouts);
        return new State(id, body);
    }

    /**
     * A repeatable entity (StringEntity, ByteArrayEntity, ...) can be written twice, so a private copy into memory
     * leaves the bytes on the wire untouched. Non-repeatable or large/unknown-length entities are never touched.
     */
    static Body requestBody(Object entity) {
        String contentType = headerValue(ClientReflection.call(entity, "getContentType"));
        long length = ClientReflection.length(ClientReflection.call(entity, "getContentLength"));
        if (Boolean.TRUE.equals(ClientReflection.call(entity, "isRepeatable")) && length >= 0 && length <= BodyCapture.MAX_BODY) {
            final BodyCapture capture = new BodyCapture();
            java.io.OutputStream sink = new java.io.OutputStream() {
                public void write(int value) { capture.write(value); }
                public void write(byte[] buffer, int offset, int count) { capture.write(buffer, offset, count); }
            };
            ClientReflection.call(entity, "writeTo", sink);
            Body captured = capture.toBody(contentType, headerValue(ClientReflection.call(entity, "getContentEncoding")));
            if (captured.size == length) return captured;
        }
        return Body.unsupported(contentType, length);
    }

    /** HC4 returns a Header ("Content-Type: x"), HC5 a plain String. */
    private static String headerValue(Object value) {
        if (value == null || value instanceof String) return (String) value;
        Object inner = ClientReflection.call(value, "getValue");
        return inner == null ? String.valueOf(value) : String.valueOf(inner);
    }

    static Map<String, Object> timeouts(Object request, boolean hc5) {
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        Object config = ClientReflection.call(request, "getConfig");
        if (config == null) return result;
        String[] names = hc5 ? new String[] { "getConnectTimeout", "getResponseTimeout", "getConnectionRequestTimeout" }
                : new String[] { "getConnectTimeout", "getSocketTimeout", "getConnectionRequestTimeout" };
        String[] keys = { "connectMs", "readMs", "connectionRequestMs" };
        for (int i = 0; i < names.length; i++) {
            Object value = ClientReflection.call(config, names[i]);
            if (hc5) value = ClientReflection.call(value, "toMilliseconds");
            Integer millis = ClientReflection.integer(value);
            result.put(keys[i], millis == null || millis < 0 ? null : millis);
        }
        return result;
    }

    public static void finish(State state, Object response, Throwable error, boolean hc5) {
        if (state == null || state.id == null) return;
        Object code = ClientReflection.call(response, "getCode");
        if (code == null) {
            Object status = ClientReflection.call(response, "getStatusLine");
            code = ClientReflection.call(status, "getStatusCode");
        }
        Object entity = ClientReflection.call(response, "getEntity");
        if (entity == null || error != null) {
            Recorder.end(state.id, ClientReflection.integer(code), error == null ? null : error.toString(),
                    ClientReflection.headers(response), state.requestBody, null, null);
            return;
        }
        try {
            Class<?> iface = Class.forName(hc5 ? "org.apache.hc.core5.http.HttpEntity" : "org.apache.http.HttpEntity",
                    false, entity.getClass().getClassLoader());
            Object wrapped = Proxy.newProxyInstance(entity.getClass().getClassLoader(), new Class<?>[] { iface },
                    new EntityHandler(entity, state, response, code));
            for (Method method : response.getClass().getMethods()) {
                if (method.getName().equals("setEntity") && method.getParameterTypes().length == 1) {
                    method.invoke(response, wrapped);
                    return;
                }
            }
        } catch (Exception ignored) { }
        Recorder.end(state.id, ClientReflection.integer(code), null, ClientReflection.headers(response),
                state.requestBody, Body.unsupported(null, ClientReflection.length(ClientReflection.call(entity, "getContentLength"))), null);
    }

    private static final class EntityHandler implements InvocationHandler {
        private final Object entity;
        private final State state;
        private final Object response;
        private final Object code;
        private final BodyCapture capture = new BodyCapture();
        EntityHandler(Object entity, State state, Object response, Object code) {
            this.entity = entity; this.state = state; this.response = response; this.code = code;
        }
        public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
            Object value;
            try { value = method.invoke(entity, args); }
            catch (java.lang.reflect.InvocationTargetException e) { throw e.getCause(); }
            if (method.getName().equals("getContent") && value instanceof InputStream) {
                return new CapturingInputStream((InputStream) value, capture, () -> Recorder.end(state.id,
                        ClientReflection.integer(code), null, ClientReflection.headers(response), state.requestBody,
                        capture.toBody(headerValue(ClientReflection.call(entity, "getContentType")), null), null));
            }
            return value;
        }
    }
}
