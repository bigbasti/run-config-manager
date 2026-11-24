package com.runconfig.netmon;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;

import static net.bytebuddy.matcher.ElementMatchers.*;

public final class UrlConnectionInstrumenter implements Instrumenter {
    private static final Map<Object, State> STATES = new WeakHashMap<Object, State>();
    // The agent's own getResponseCode/getHeaderField calls re-enter the instrumented methods (and the JDK's
    // getResponseCode itself calls getInputStream); advice must ignore those nested calls.
    private static final ThreadLocal<Boolean> INTERNAL = new ThreadLocal<Boolean>();

    public static boolean internal() { return INTERNAL.get() != null; }

    static final String HTTPS_DELEGATE = "sun.net.www.protocol.https.AbstractDelegateHttpsURLConnection";

    /**
     * HttpsURLConnectionImpl (the object the app holds) forwards connect/getOutputStream/getInputStream/
     * getErrorStream/getResponseCode/... to an internal AbstractDelegateHttpsURLConnection subclass. Only the outer
     * object may record, otherwise every HTTPS call starts two exchanges and the outer one never ends.
     */
    private static final ClassValue<Boolean> HTTPS_DELEGATES = new ClassValue<Boolean>() {
        protected Boolean computeValue(Class<?> type) {
            for (Class<?> current = type; current != null; current = current.getSuperclass())
                if (HTTPS_DELEGATE.equals(current.getName())) return Boolean.TRUE;
            return Boolean.FALSE;
        }
    };

    private static final net.bytebuddy.matcher.ElementMatcher<TypeDescription> HTTPS_OUTER =
            hasSuperType(named("javax.net.ssl.HttpsURLConnection"));

    static boolean httpsDelegate(Object connection) { return HTTPS_DELEGATES.get(connection.getClass()); }

    public AgentBuilder apply(AgentBuilder builder) {
        // The matcher exclusion only drops the delegates' own declared methods. getInputStream/getOutputStream/
        // getErrorStream are inherited from sun.net.www.protocol.http.HttpURLConnection, whose (advised) bytecode
        // runs with this == delegate, so begin() also checks the runtime class.
        return builder.type(hasSuperType(named("java.net.HttpURLConnection"))
                        .and(not(hasSuperType(named(HTTPS_DELEGATE)))))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> b, TypeDescription type,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        ClassFileLocator locator = ClassFileLocator.ForClassLoader.ofSystemLoader();
                        DynamicType.Builder<?> result = b;
                        // HttpsURLConnectionImpl's header getters forward to the delegate, which connects without
                        // passing any advised method of the outer object; the later stream read would then find
                        // the outer already connected (request properties unreadable) and suppress the call.
                        // Plain sun.net.www.protocol.http.HttpURLConnection is not affected: its getters call its
                        // own advised getInputStream() before connecting.
                        if (HTTPS_OUTER.matches(type))
                            result = result.visit(Advice.to(HeaderTouch.class, locator).on(namedOneOf("getHeaderField",
                                    "getHeaderFields", "getHeaderFieldKey", "getHeaderFieldInt", "getHeaderFieldLong",
                                    "getHeaderFieldDate", "getContentType", "getContentLength", "getContentLengthLong",
                                    "getContentEncoding", "getDate", "getLastModified", "getExpiration")));
                        return result.visit(Advice.to(Enter.class, locator).on(named("connect").and(takesArguments(0))))
                                .visit(Advice.to(Output.class, locator).on(named("getOutputStream").and(takesArguments(0))))
                                .visit(Advice.to(Input.class, locator).on(named("getInputStream").or(named("getErrorStream")).and(takesArguments(0))))
                                .visit(Advice.to(Code.class, locator).on(named("getResponseCode").and(takesArguments(0))));
                    }
                });
    }

    public static final class State {
        public final String id;
        public final BodyCapture request = new BodyCapture();
        public final BodyCapture response = new BodyCapture();
        final String requestContentType;
        final String requestContentEncoding;
        boolean finished;
        State(String id, String requestContentType, String requestContentEncoding) {
            this.id = id; this.requestContentType = requestContentType; this.requestContentEncoding = requestContentEncoding;
        }
    }

    /**
     * Marks a connection first used under an outer client (e.g. RestTemplate's SimpleClientHttpRequest). That
     * client reads the body after its own execute() has left the depth, so without this the later getInputStream
     * would start a second, duplicate exchange.
     */
    private static final State SUPPRESSED = new State(null, null, null);

    public static State begin(HttpURLConnection connection) { return begin(connection, false); }

    /** {@code output}: called from getOutputStream, where the JDK turns a doOutput GET into POST right after. */
    public static State begin(HttpURLConnection connection, boolean output) {
        if (internal() || httpsDelegate(connection)) return null;
        synchronized (STATES) {
            State existing = STATES.get(connection);
            if (existing == SUPPRESSED) return null;
            if (existing != null) return existing;
            if (ExchangeContext.outboundDepth() > 0) {
                STATES.put(connection, SUPPRESSED);
                Map<String, Object> timeouts = new LinkedHashMap<String, Object>();
                timeouts.put("connectMs", connection.getConnectTimeout());
                timeouts.put("readMs", connection.getReadTimeout());
                ExchangeContext.pendingTimeouts(timeouts);
                return null;
            }
            Map<String, Object> timeouts = new LinkedHashMap<String, Object>();
            timeouts.put("connectMs", connection.getConnectTimeout());
            timeouts.put("readMs", connection.getReadTimeout());
            List<String[]> headers = new ArrayList<String[]>();
            // getRequestProperties() throws IllegalStateException once connected. begin() runs on the first
            // connect/getOutputStream/getInputStream entry, i.e. still unconnected, so a connection that is already
            // connected here was opened where the agent did not see it (before premain): it is not recorded, and
            // marking it keeps every later call on it silent and cheap.
            try {
                for (Map.Entry<String, List<String>> entry : connection.getRequestProperties().entrySet())
                    if (entry.getKey() != null && entry.getValue() != null)
                        for (String value : entry.getValue()) headers.add(new String[] { entry.getKey(), value });
            } catch (IllegalStateException connected) {
                STATES.put(connection, SUPPRESSED);
                return null;
            }
            // Captured now (not at end) because the properties are unreadable by then; the body needs them for
            // C-4 form masking and C-5 text/charset/gzip handling.
            String method = connection.getRequestMethod();
            if (output && "GET".equals(method) && connection.getDoOutput()) method = "POST";
            State state = new State(Recorder.startOutbound("url-connection", method,
                    connection.getURL().toString(), headers, timeouts),
                    header(headers, "Content-Type"), header(headers, "Content-Encoding"));
            STATES.put(connection, state);
            return state;
        }
    }

    public static void finish(HttpURLConnection connection, State state, Throwable error) {
        if (state == null) return;
        synchronized (state) {
            if (state.finished) return;
            state.finished = true;
        }
        Integer status = null;
        List<String[]> headers = new ArrayList<String[]>();
        String responseType = null;
        String responseEncoding = null;
        if (error == null) {
            INTERNAL.set(Boolean.TRUE);
            try {
                try { status = connection.getResponseCode(); } catch (Exception ignored) { }
                responseType = connection.getContentType();
                responseEncoding = connection.getHeaderField("Content-Encoding");
                for (Map.Entry<String, List<String>> entry : connection.getHeaderFields().entrySet()) {
                    if (entry.getKey() != null && entry.getValue() != null)
                        for (String value : entry.getValue()) headers.add(new String[] { entry.getKey(), value });
                }
            } finally { INTERNAL.remove(); }
        }
        Recorder.end(state.id, status, error == null ? null : error.toString(), headers,
                state.request.toBody(state.requestContentType, state.requestContentEncoding),
                state.response.toBody(responseType, responseEncoding), null);
    }

    private static String header(List<String[]> headers, String name) {
        for (String[] pair : headers) if (name.equalsIgnoreCase(pair[0])) return pair[1];
        return null;
    }

    /**
     * HEAD, 204, 304 and Content-Length: 0 carry no body, so nothing would ever reach stream EOF/close; end the
     * exchange as soon as the status is known. Anything else keeps waiting for the stream.
     */
    public static void responseCode(HttpURLConnection connection, State state, int code) {
        if (state == null || internal()) return;
        boolean bodyless = code == 204 || code == 304 || "HEAD".equalsIgnoreCase(connection.getRequestMethod());
        if (!bodyless) {
            INTERNAL.set(Boolean.TRUE);
            try { bodyless = "0".equals(trim(connection.getHeaderField("Content-Length"))); }
            finally { INTERNAL.remove(); }
        }
        if (bodyless) finish(connection, state, null);
    }

    /**
     * java.net.HttpURLConnection is loaded before the agent and is not retransformed, so its getResponseCode() is
     * not advised; but it calls the (advised) sun getInputStream(), so the response is checked here instead.
     */
    public static void responseArrived(HttpURLConnection connection, State state) {
        if (state == null || internal()) return;
        int code;
        INTERNAL.set(Boolean.TRUE);
        try { code = connection.getResponseCode(); }
        catch (Exception ignored) { return; }
        finally { INTERNAL.remove(); }
        responseCode(connection, state, code);
    }

    private static String trim(String value) { return value == null ? null : value.trim(); }

    /**
     * The JDK reports 4xx/5xx from getInputStream as FileNotFoundException / "Server returned HTTP response code";
     * the response did arrive and its body is read via getErrorStream, so that is not a transport failure.
     */
    public static boolean httpStatusError(Throwable error) {
        if (error instanceof java.io.FileNotFoundException) return true;
        String message = error == null ? null : error.getMessage();
        return error instanceof java.io.IOException && message != null && message.startsWith("Server returned HTTP response code");
    }

    public static Runnable completion(final HttpURLConnection connection, final State state) {
        return new Runnable() { public void run() { finish(connection, state, null); } };
    }

    public static final class Enter {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static void enter(@Advice.This HttpURLConnection connection) { begin(connection); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.This HttpURLConnection connection, @Advice.Thrown Throwable error) {
            if (error != null) finish(connection, begin(connection), error);
        }
    }
    /**
     * Enter-only: records the start (with request headers, before the delegate connects). It never wraps or
     * completes; the stream/getResponseCode advice does that. begin() returns the existing state on later calls
     * and null under INTERNAL (the agent's own header reads in finish()), so repeated getters are no-ops.
     */
    public static final class HeaderTouch {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static void enter(@Advice.This HttpURLConnection connection) { begin(connection, false); }
    }

    public static final class Output {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static State enter(@Advice.This HttpURLConnection connection) { return begin(connection, true); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.This HttpURLConnection connection, @Advice.Enter State state,
                @Advice.Return(readOnly = false) OutputStream stream, @Advice.Thrown Throwable error) {
            if (error != null) finish(connection, state, error);
            else if (state != null && stream != null)
                stream = new CapturingOutputStream(stream, state.request, null);
        }
    }
    public static final class Input {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static State enter(@Advice.This HttpURLConnection connection) { return begin(connection); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.This HttpURLConnection connection, @Advice.Enter State state,
                @Advice.Return(readOnly = false) InputStream stream, @Advice.Thrown Throwable error) {
            if (error != null) { if (!httpStatusError(error)) finish(connection, state, error); }
            else {
                if (state != null && stream != null && !(stream instanceof CapturingInputStream))
                    stream = new CapturingInputStream(stream, state.response, completion(connection, state));
                responseArrived(connection, state);
            }
        }
    }
    public static final class Code {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static State enter(@Advice.This HttpURLConnection connection) { return begin(connection); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.This HttpURLConnection connection, @Advice.Enter State state,
                @Advice.Return int code, @Advice.Thrown Throwable error) {
            if (error != null) finish(connection, state, error);
            else responseCode(connection, state, code);
        }
    }
}
