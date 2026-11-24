package com.runconfig.netmon;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.Reader;
import java.io.Writer;
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import net.bytebuddy.ByteBuddy;
import net.bytebuddy.description.modifier.Visibility;
import net.bytebuddy.dynamic.loading.ClassLoadingStrategy;
import net.bytebuddy.implementation.InvocationHandlerAdapter;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class ServletSupport {
    private ServletSupport() { }

    public static final class State {
        public Object request;
        public Object response;
        final Object originalRequest;
        final Object originalResponse;
        final String id;
        final BodyCapture requestBody = new BodyCapture();
        final BodyCapture responseBody = new BodyCapture();
        final AtomicBoolean completed = new AtomicBoolean();
        State(Object request, Object response, Object originalRequest, Object originalResponse, String id) {
            this.request = request; this.response = response;
            this.originalRequest = originalRequest; this.originalResponse = originalResponse; this.id = id;
        }
    }

    static final String MARKER = "com.runconfig.netmon.exchangeId";

    public static State start(Object request, Object response) throws Exception { return start(request, response, null); }

    /** {@code afterStart} lets tests inject a failure after the start line is emitted; production passes null. */
    static State start(Object request, Object response, Runnable afterStart) throws Exception {
        // The container re-enters service() for ERROR/ASYNC/FORWARD/INCLUDE dispatches after the REQUEST
        // dispatch popped its inbound. A request attribute (survives dispatch wrappers and ASYNC threads) marks
        // the exchange as recorded so those re-dispatches don't emit phantoms. ERROR/FORWARD without the marker
        // are orphans (a filter ended the REQUEST dispatch: sendError 401/403, filter exception, SPA forward),
        // recorded once under the original URI. ASYNC always follows a recorded REQUEST and INCLUDE is a fragment
        // of an enclosing dispatch, so both are skipped. Servlet 2.x has no getDispatcherType (null = REQUEST).
        Object dispatcher = invoke(request, "getDispatcherType");
        String dispatcherType = dispatcher == null ? "REQUEST" : String.valueOf(dispatcher);
        boolean orphan = !"REQUEST".equals(dispatcherType);
        if (orphan && (!"ERROR".equals(dispatcherType) && !"FORWARD".equals(dispatcherType)
                || invoke(request, "getAttribute", MARKER) != null)) return null;
        ClassLoader loader = request.getClass().getClassLoader();
        String prefix = interfaceNamed(request.getClass(), "javax.servlet.http.HttpServletRequest") != null
                ? "javax.servlet" : "jakarta.servlet";
        Class<?> requestType = Class.forName(prefix + ".http.HttpServletRequest", false, loader);
        Class<?> responseType = Class.forName(prefix + ".http.HttpServletResponse", false, loader);
        String url = String.valueOf(invoke(request, "getRequestURL"));
        Object query = invoke(request, "getQueryString");
        if (orphan) {
            Object uri = invoke(request, "getAttribute", prefix + ("ERROR".equals(dispatcherType) ? ".error" : ".forward") + ".request_uri");
            if (uri != null) {
                int host = url.indexOf("://");
                int slash = host < 0 ? -1 : url.indexOf('/', host + 3);
                url = (slash < 0 ? url : url.substring(0, slash)) + uri;
                query = invoke(request, "getAttribute", prefix + ".forward.query_string");
            }
        }
        String path = url + (query == null ? "" : "?" + query);
        String id = Recorder.startInbound("servlet", String.valueOf(invoke(request, "getMethod")), path, headers(request));
        // The start line is already on the wire: any failure from here on must close the exchange, otherwise the
        // extension shows it as pending forever and Recorder keeps its entry.
        try {
            if (afterStart != null) afterStart.run();
            invoke(request, "setAttribute", MARKER, id);
            State state = new State(null, null, request, response, id);
            Object wrappedRequest = Proxy.newProxyInstance(loader, new Class<?>[] {requestType}, new Handler(request, state, true));
            Object wrappedResponse = Proxy.newProxyInstance(loader, new Class<?>[] {responseType}, new Handler(response, state, false));
            state.request = wrappedRequest;
            state.response = wrappedResponse;
            ExchangeContext.pushInbound(id);
            return state;
        } catch (Throwable failure) {
            invoke(request, "removeAttribute", MARKER);
            Recorder.end(id, null, "rcm-netmon: capture aborted: " + failure, null, null, null, null);
            throw failure;
        }
    }

    public static void finish(State state, Throwable thrown) throws Exception {
        if (Boolean.TRUE.equals(invoke(state.originalRequest, "isAsyncStarted"))) {
            Object async = invoke(state.originalRequest, "getAsyncContext");
            ClassLoader loader = state.originalRequest.getClass().getClassLoader();
            String prefix = interfaceNamed(state.originalRequest.getClass(), "javax.servlet.http.HttpServletRequest") != null
                    ? "javax.servlet" : "jakarta.servlet";
            Class<?> listener = Class.forName(prefix + ".AsyncListener", false, loader);
            Object callback = Proxy.newProxyInstance(loader, new Class<?>[] {listener}, (proxy, method, args) -> {
                if (method.getName().startsWith("on") && !"onStartAsync".equals(method.getName())) {
                    Throwable error = thrown;
                    if ("onError".equals(method.getName()) && args != null && args.length > 0) {
                        Object candidate = invoke(args[0], "getThrowable");
                        if (candidate instanceof Throwable) error = (Throwable) candidate;
                    }
                    complete(state, error);
                }
                return null;
            });
            async.getClass().getMethod("addListener", listener).invoke(async, callback);
        } else complete(state, thrown);
    }

    private static void complete(State state, Throwable thrown) {
        if (!state.completed.compareAndSet(false, true)) return;
        Object status = invoke(state.originalResponse, "getStatus");
        Object length = invoke(state.originalRequest, "getContentLengthLong");
        Body request = state.requestBody.toBody(string(invoke(state.originalRequest, "getContentType")),
                string(invoke(state.originalRequest, "getHeader", "Content-Encoding")));
        if (request.captured == 0 && length instanceof Number && ((Number) length).longValue() > 0)
            request = new Body(string(invoke(state.originalRequest, "getContentType")), ((Number) length).longValue(), 0, false, "none", null, "unsupported");
        Body response = state.responseBody.toBody(string(invoke(state.originalResponse, "getContentType")), null);
        Recorder.end(state.id, status instanceof Number ? ((Number) status).intValue() : null,
                thrown == null ? null : thrown.toString(), responseHeaders(state.originalResponse), request, response, null);
    }

    private static String string(Object value) { return value == null ? null : String.valueOf(value); }

    private static Class<?> interfaceNamed(Class<?> type, String name) {
        if (type == null) return null;
        for (Class<?> iface : type.getInterfaces()) {
            if (iface.getName().equals(name)) return iface;
            Class<?> nested = interfaceNamed(iface, name);
            if (nested != null) return nested;
        }
        return interfaceNamed(type.getSuperclass(), name);
    }

    private static Object invoke(Object target, String name, Object... args) {
        try {
            for (Method method : target.getClass().getMethods())
                if (method.getName().equals(name) && method.getParameterCount() == args.length) {
                    Method callable = publicMethod(target.getClass(), method);
                    return (callable == null ? method : callable).invoke(target, args);
                }
        } catch (Exception ignored) { }
        return null;
    }

    // Containers pass non-public wrappers (Tomcat's ApplicationHttpRequest on ERROR/ASYNC/FORWARD dispatch);
    // reflecting through their own class throws IllegalAccessException, so call via a public supertype.
    private static Method publicMethod(Class<?> type, Method method) {
        if (type == null) return null;
        if (Modifier.isPublic(type.getModifiers())) {
            try {
                Method candidate = type.getMethod(method.getName(), method.getParameterTypes());
                if (Modifier.isPublic(candidate.getDeclaringClass().getModifiers())) return candidate;
            } catch (NoSuchMethodException ignored) { }
        }
        for (Class<?> iface : type.getInterfaces()) {
            Method found = publicMethod(iface, method);
            if (found != null) return found;
        }
        return publicMethod(type.getSuperclass(), method);
    }

    private static List<String[]> headers(Object request) {
        List<String[]> result = new ArrayList<String[]>();
        Object names = invoke(request, "getHeaderNames");
        if (names instanceof Enumeration) {
            Enumeration<?> keys = (Enumeration<?>) names;
            while (keys.hasMoreElements()) {
                String key = String.valueOf(keys.nextElement());
                Object values = invoke(request, "getHeaders", key);
                if (values instanceof Enumeration) {
                    Enumeration<?> entries = (Enumeration<?>) values;
                    while (entries.hasMoreElements()) result.add(new String[] {key, String.valueOf(entries.nextElement())});
                }
            }
        }
        return result;
    }

    private static List<String[]> responseHeaders(Object response) {
        Object names = invoke(response, "getHeaderNames");
        if (!(names instanceof Iterable)) return Collections.emptyList();
        List<String[]> result = new ArrayList<String[]>();
        for (Object name : (Iterable<?>) names) {
            Object values = invoke(response, "getHeaders", name);
            if (values instanceof Iterable) for (Object value : (Iterable<?>) values)
                result.add(new String[] {String.valueOf(name), String.valueOf(value)});
        }
        return result;
    }

    private static final ClassValue<Constructor<?>> STREAMS = new ClassValue<Constructor<?>>() {
        protected Constructor<?> computeValue(Class<?> base) {
            try {
                Class<?> generated = new ByteBuddy().subclass(base)
                        .defineField("rcmHandler", InvocationHandler.class, Visibility.PUBLIC)
                        .method(isAbstract().or(namedOneOf("read", "write", "flush", "close", "isReady", "isFinished", "setReadListener", "setWriteListener")))
                        .intercept(InvocationHandlerAdapter.toField("rcmHandler"))
                        .make().load(base.getClassLoader(), ClassLoadingStrategy.Default.INJECTION).getLoaded();
                return generated.getConstructor();
            } catch (Exception e) { throw new IllegalStateException(e); }
        }
    };

    private static Object stream(Object source, Class<?> base, BodyCapture capture, boolean input) throws Exception {
        Object result = STREAMS.get(base).newInstance();
        result.getClass().getField("rcmHandler").set(result, (InvocationHandler) (proxy, method, args) -> {
            try {
                Method target = source.getClass().getMethod(method.getName(), method.getParameterTypes());
                Object value = target.invoke(source, args);
                if (input && "read".equals(method.getName()) && value instanceof Integer) {
                    int count = (Integer) value;
                    if (args == null || args.length == 0) { if (count >= 0) capture.write(count); }
                    else if (count > 0) capture.write((byte[]) args[0], args.length == 1 ? 0 : (Integer) args[1], count);
                } else if (!input && "write".equals(method.getName())) {
                    if (args[0] instanceof Integer) capture.write((Integer) args[0]);
                    else if (args[0] instanceof byte[]) capture.write((byte[]) args[0], args.length == 1 ? 0 : (Integer) args[1],
                            args.length == 1 ? ((byte[]) args[0]).length : (Integer) args[2]);
                }
                return value;
            } catch (java.lang.reflect.InvocationTargetException e) { throw e.getCause(); }
        });
        return result;
    }

    private static final class Handler implements InvocationHandler {
        private final Object original;
        private final State state;
        private final boolean input;
        Handler(Object original, State state, boolean input) { this.original = original; this.state = state; this.input = input; }
        public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
            try {
                Object result = method.invoke(original, args);
                if (input && "getInputStream".equals(method.getName()))
                    return stream(result, method.getReturnType(), state.requestBody, true);
                if (!input && "getOutputStream".equals(method.getName()))
                    return stream(result, method.getReturnType(), state.responseBody, false);
                if (input && "getReader".equals(method.getName())) return new BufferedReader(new Reader() {
                    private final Reader delegate = (Reader) result;
                    public int read(char[] chars, int offset, int length) throws IOException {
                        int count = delegate.read(chars, offset, length);
                        if (count > 0) state.requestBody.write(new String(chars, offset, count)
                                .getBytes(charset(original)));
                        return count;
                    }
                    public void close() throws IOException { delegate.close(); }
                });
                if (!input && "getWriter".equals(method.getName())) return new PrintWriter(new Writer() {
                    private final Writer delegate = (Writer) result;
                    public void write(char[] chars, int offset, int length) throws IOException {
                        delegate.write(chars, offset, length);
                        state.responseBody.write(new String(chars, offset, length).getBytes(charset(original)));
                    }
                    public void flush() throws IOException { delegate.flush(); }
                    public void close() throws IOException { delegate.close(); }
                });
                return result;
            } catch (java.lang.reflect.InvocationTargetException e) { throw e.getCause(); }
        }
    }

    private static String charset(Object message) {
        String value = string(invoke(message, "getCharacterEncoding"));
        return value == null ? "UTF-8" : value;
    }

}
