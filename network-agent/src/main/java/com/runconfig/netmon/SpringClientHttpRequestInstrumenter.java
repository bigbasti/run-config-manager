package com.runconfig.netmon;

import java.io.InputStream;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.LinkedHashMap;
import java.util.WeakHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class SpringClientHttpRequestInstrumenter implements Instrumenter {
    private static final Map<Object, State> ACTIVE = Collections.synchronizedMap(new WeakHashMap<Object, State>());

    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(named("org.springframework.http.client.AbstractClientHttpRequest"))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        return type.visit(Advice.to(ExecuteAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("execute").and(takesArguments(0))));
                    }
                }).type(nameStartsWith("org.springframework.http.client.")
                        .and(hasSuperType(named("org.springframework.http.client.AbstractBufferingClientHttpRequest")))
                        .and(not(isAbstract())))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        return type.visit(Advice.to(BufferAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("executeInternal").and(takesArguments(2))));
                    }
                });
    }

    public static class ExecuteAdvice {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        public static String enter(@Advice.This Object request) {
            return SpringClientHttpRequestInstrumenter.start(request);
        }

        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        public static void exit(@Advice.This Object request, @Advice.Enter String id,
                @Advice.Return(readOnly = false, typing = net.bytebuddy.implementation.bytecode.assign.Assigner.Typing.DYNAMIC) Object response,
                @Advice.Thrown Throwable thrown) {
            response = SpringClientHttpRequestInstrumenter.finish(request, id, response, thrown);
        }
    }

    public static class BufferAdvice {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        public static void enter(@Advice.This Object request, @Advice.Argument(1) byte[] bytes) {
            SpringClientHttpRequestInstrumenter.buffer(request, bytes);
        }
    }

    public static String start(Object request) {
        if (!ExchangeContext.enterOutbound()) return null;
        try {
            Object headers = call(request, "getHeaders");
            String id = Recorder.startOutbound("spring-http-client", String.valueOf(call(request, "getMethod")),
                    String.valueOf(call(request, "getURI")), headerPairs(headers), requestTimeouts(request));
            ACTIVE.put(request, new State(id, contentType(headers), encoding(headers)));
            return id;
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static void buffer(Object request, byte[] bytes) {
        State state = ACTIVE.get(request);
        if (state == null || bytes == null) return;
        BodyCapture capture = new BodyCapture();
        capture.write(bytes);
        state.requestBody = capture.toBody(state.contentType, null);
    }

    private static Map<String, Object> requestTimeouts(Object request) {
        if (!request.getClass().getName().equals("org.springframework.http.client.HttpComponentsClientHttpRequest")) return null;
        try {
            java.lang.reflect.Field field = request.getClass().getDeclaredField("httpContext");
            field.setAccessible(true);
            Object context = field.get(request);
            Object config = ClientReflection.call(context, "getAttribute", "http.request-config");
            if (config == null) config = ClientReflection.call(context, "getRequestConfig");
            if (config == null) return null;
            Map<String, Object> timeouts = new LinkedHashMap<String, Object>();
            String[] methods = {"getConnectTimeout", "getResponseTimeout", "getConnectionRequestTimeout"};
            String[] keys = {"connectMs", "readMs", "connectionRequestMs"};
            for (int i = 0; i < methods.length; i++) {
                Object value = ClientReflection.call(ClientReflection.call(config, methods[i]), "toMilliseconds");
                timeouts.put(keys[i], value instanceof Number && ((Number) value).longValue() >= 0 ? value : null);
            }
            timeouts.put("writeMs", null);
            timeouts.put("callMs", null);
            return timeouts;
        } catch (ReflectiveOperationException ignored) { return null; }
    }

    public static Object finish(Object request, String id, Object response, Throwable thrown) {
        try {
            if (id == null) return response;
            State state = ACTIVE.remove(request);
            if (state == null) return response;
            if (thrown != null || response == null) {
                Recorder.end(id, null, thrown == null ? null : thrown.toString(), null, state.requestBody, null, null);
                return response;
            }
            Object raw = response;
            Object code = call(raw, "getStatusCode");
            int status = code instanceof Number ? ((Number) code).intValue() : ((Number) call(code, "value")).intValue();
            Object headers = call(raw, "getHeaders");
            List<String[]> pairs = headerPairs(headers);
            String type = contentType(headers);
            String contentEncoding = encoding(headers);
            BodyCapture capture = new BodyCapture();
            AtomicBoolean finished = new AtomicBoolean();
            Runnable complete = () -> {
                if (finished.compareAndSet(false, true))
                    Recorder.end(id, status, null, pairs, state.requestBody, capture.toBody(type, contentEncoding), null);
            };
            Class<?> api = Class.forName("org.springframework.http.client.ClientHttpResponse", false, raw.getClass().getClassLoader());
            return Proxy.newProxyInstance(api.getClassLoader(), new Class<?>[] {api}, (proxy, method, args) -> {
                if ("getBody".equals(method.getName())) {
                    InputStream body = (InputStream) invoke(raw, method, args);
                    return body == null ? null : new CapturingInputStream(body, capture, complete);
                }
                try { return invoke(raw, method, args); }
                finally { if ("close".equals(method.getName())) complete.run(); }
            });
        } catch (Throwable ignored) {
            Recorder.end(id, null, ignored.toString(), null, null, null, null);
            return response;
        } finally {
            ExchangeContext.exitOutbound();
        }
    }

    private static final class State {
        final String id;
        final String contentType;
        final String encoding;
        volatile Body requestBody;
        State(String id, String contentType, String encoding) {
            this.id = id; this.contentType = contentType; this.encoding = encoding;
            this.requestBody = Body.unsupported(contentType, -1);
        }
    }

    static Object call(Object target, String name) {
        try {
            Method method = publicMethod(target.getClass(), name);
            return method.invoke(target);
        }
        catch (ReflectiveOperationException e) { throw new IllegalStateException(e); }
    }

    private static Method publicMethod(Class<?> type, String name) throws NoSuchMethodException {
        if (java.lang.reflect.Modifier.isPublic(type.getModifiers())) {
            try { return type.getMethod(name); } catch (NoSuchMethodException ignored) { }
        }
        for (Class<?> api : type.getInterfaces()) {
            try { return publicMethod(api, name); } catch (NoSuchMethodException ignored) { }
        }
        if (type.getSuperclass() != null) return publicMethod(type.getSuperclass(), name);
        throw new NoSuchMethodException(name);
    }

    static Object invoke(Object target, Method method, Object[] args) throws Throwable {
        try {
            Method accessible = method;
            if (!java.lang.reflect.Modifier.isPublic(target.getClass().getModifiers())) {
                for (Class<?> api : target.getClass().getInterfaces()) {
                    try { accessible = api.getMethod(method.getName(), method.getParameterTypes()); break; }
                    catch (NoSuchMethodException ignored) { }
                }
            }
            return accessible.invoke(target, args);
        }
        catch (java.lang.reflect.InvocationTargetException e) { throw e.getCause(); }
    }

    static List<String[]> headerPairs(Object headers) {
        List<String[]> result = new ArrayList<String[]>();
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) headers).entrySet())
            for (Object value : (Iterable<?>) entry.getValue()) result.add(new String[] {String.valueOf(entry.getKey()), String.valueOf(value)});
        return result;
    }

    static String contentType(Object headers) { return first(headers, "Content-Type"); }
    static String encoding(Object headers) { return first(headers, "Content-Encoding"); }
    private static String first(Object headers, String name) {
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) headers).entrySet()) {
            if (name.equalsIgnoreCase(String.valueOf(entry.getKey()))) {
                Iterable<?> values = (Iterable<?>) entry.getValue();
                for (Object value : values) return String.valueOf(value);
            }
        }
        return null;
    }
}
