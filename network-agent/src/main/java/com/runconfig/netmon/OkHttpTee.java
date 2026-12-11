package com.runconfig.netmon;

import java.io.OutputStream;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * An OkHttp response whose body is copied while the application reads it (OkHttp 3 / 4, okio 1-3,
 * all by reflection: the application's own classes).
 *
 * <p>The body's {@code okio.BufferedSource} is wrapped in an {@code okio.Source} proxy that passes
 * every {@code read} through and copies the bytes it returned into a bounded {@link BodyCapture};
 * {@code Okio.buffer} of it becomes the body of {@code response.newBuilder().body(…).build()}. The
 * proxy reads only when the application asks for bytes, and returns what the upstream source
 * returns: nothing is read ahead (a streaming response reaches the application as it comes). At
 * EOF or close, exactly once, the captured body is recorded ({@link Recorder#body}).
 *
 * <p>Any reflective step that fails makes {@link #wrap} return {@code null}: the caller keeps the
 * original response and records no body.
 */
public final class OkHttpTee {
    private OkHttpTee() { }

    public static Object wrap(Object response, Object responseBody, final String id, final String contentType, final String encoding) {
        try {
            ClassLoader loader = responseBody.getClass().getClassLoader();
            Class<?> sourceType = Class.forName("okio.Source", false, loader);
            Class<?> bufferedSourceType = Class.forName("okio.BufferedSource", false, loader);
            Class<?> bufferType = Class.forName("okio.Buffer", false, loader);
            Class<?> okio = Class.forName("okio.Okio", false, loader);
            Class<?> bodyType = Class.forName("okhttp3.ResponseBody", false, loader);
            Class<?> mediaType = Class.forName("okhttp3.MediaType", false, loader);

            final Method copyTo = bufferType.getMethod("copyTo", OutputStream.class, long.class, long.class);
            final Method size = bufferType.getMethod("size");
            Method buffer = okio.getMethod("buffer", sourceType);
            Method create = null;
            for (Method m : bodyType.getMethods()) {
                Class<?>[] p = m.getParameterTypes();
                if (m.getName().equals("create") && Modifier.isStatic(m.getModifiers()) && p.length == 3
                        && p[0] == mediaType && p[1] == long.class && p[2] == bufferedSourceType) { create = m; break; }
            }
            if (create == null) return null;

            final Object upstream = bodyType.getMethod("source").invoke(responseBody);
            final Method upstreamRead = bufferedSourceType.getMethod("read", bufferType, long.class);
            final Method upstreamTimeout = sourceType.getMethod("timeout");
            final BodyCapture capture = new BodyCapture();
            final AtomicBoolean done = new AtomicBoolean();
            final Runnable complete = new Runnable() {
                public void run() {
                    if (done.compareAndSet(false, true)) {
                        try { Recorder.body(id, "response", capture.toBody(contentType, encoding)); } catch (Throwable ignored) { }
                    }
                }
            };
            final OutputStream into = new OutputStream() {
                public void write(int b) { capture.write(b); }
                public void write(byte[] b, int off, int len) { capture.write(b, off, len); }
            };
            InvocationHandler handler = new InvocationHandler() {
                public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
                    String name = method.getName();
                    try {
                        if (name.equals("read") && args != null && args.length == 2) {
                            Object sink = args[0];
                            long n = ((Number) upstreamRead.invoke(upstream, sink, args[1])).longValue();
                            if (n < 0) complete.run();
                            else if (n > 0 && !done.get()) {
                                try {
                                    long total = ((Number) size.invoke(sink)).longValue();
                                    copyTo.invoke(sink, into, total - n, n);
                                } catch (Throwable ignored) { }
                            }
                            return n;
                        }
                        if (name.equals("close") && (args == null || args.length == 0)) {
                            // Through the public java.io.Closeable interface (the source's class may not be public).
                            try { ((java.io.Closeable) upstream).close(); return null; } finally { complete.run(); }
                        }
                        if (name.equals("timeout") && (args == null || args.length == 0)) return upstreamTimeout.invoke(upstream);
                        if (name.equals("toString") && (args == null || args.length == 0)) return "rcm-netmon(" + upstream + ")";
                        if (name.equals("hashCode") && (args == null || args.length == 0)) return System.identityHashCode(proxy);
                        if (name.equals("equals") && args != null && args.length == 1) return proxy == args[0];
                        return method.invoke(upstream, args);
                    } catch (InvocationTargetException e) {
                        throw e.getCause();
                    }
                }
            };
            Object tee = Proxy.newProxyInstance(sourceType.getClassLoader(), new Class<?>[] { sourceType }, handler);
            Object buffered = buffer.invoke(null, tee);
            Object media = bodyType.getMethod("contentType").invoke(responseBody);
            long length = ((Number) bodyType.getMethod("contentLength").invoke(responseBody)).longValue();
            Object body = create.invoke(null, media, length, buffered);
            Object builder = response.getClass().getMethod("newBuilder").invoke(response);
            builder.getClass().getMethod("body", bodyType).invoke(builder, body);
            return builder.getClass().getMethod("build").invoke(builder);
        } catch (Throwable e) {
            return null;
        }
    }
}
