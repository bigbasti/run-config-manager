package com.runconfig.netmon;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.security.ProtectionDomain;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.implementation.bytecode.assign.Assigner;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class WebFluxInstrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(named("org.springframework.web.server.adapter.HttpWebHandlerAdapter"))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, ProtectionDomain domain) {
                        return type.visit(Advice.to(HandleAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("handle").and(takesArguments(2))
                                .and(takesArgument(0, named("org.springframework.http.server.reactive.ServerHttpRequest")))));
                    }
                });
    }

    public static final class HandleAdvice {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        public static String enter(@Advice.Argument(0) Object request) {
            Object method = call(request, "getMethod");
            Object uri = call(request, "getURI");
            String id = Recorder.startInbound("webflux", String.valueOf(method), String.valueOf(uri), headers(call(request, "getHeaders")));
            return id;
        }

        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        public static void exit(@Advice.Enter String id, @Advice.Argument(1) Object response,
                @Advice.Return(readOnly = false, typing = Assigner.Typing.DYNAMIC) Object result,
                @Advice.Thrown Throwable thrown) throws Exception {
            if (id == null) return;
            if (thrown != null || result == null) { end(id, response, thrown == null ? "no publisher" : thrown.toString()); return; }
            Class<?> mono = Class.forName("reactor.core.publisher.Mono", false, result.getClass().getClassLoader());
            result = mono.getMethod("doFinally", Consumer.class).invoke(result, new Terminal(id, response));
        }
    }

    public static final class Terminal implements Consumer<Object> {
        private final String id;
        private final Object response;

        public Terminal(String id, Object response) { this.id = id; this.response = response; }

        public void accept(Object signal) {
            String name = String.valueOf(signal);
            end(id, response, "ON_ERROR".equals(name) || "CANCEL".equals(name) ? name : null);
        }
    }

    public static void end(String id, Object response, String error) {
        Object code = call(response, "getStatusCode");
        Object value = call(code, "value");
        Integer status = value instanceof Number ? ((Number) value).intValue() : null;
        if (status == null) {
            Object raw = call(response, "getRawStatusCode");
            if (raw instanceof Number) status = ((Number) raw).intValue();
        }
        Recorder.end(id, status, error, headers(call(response, "getHeaders")), Body.unsupported(null, -1), Body.unsupported(null, -1), null);
    }

    public static Object call(Object target, String name) {
        if (target == null) return null;
        try { return target.getClass().getMethod(name).invoke(target); }
        catch (ReflectiveOperationException ignored) { return null; }
    }

    public static List<String[]> headers(Object value) {
        List<String[]> result = new ArrayList<String[]>();
        if (value instanceof Map) for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
            Object values = entry.getValue();
            if (values instanceof Iterable) for (Object item : (Iterable<?>) values)
                result.add(new String[] {String.valueOf(entry.getKey()), String.valueOf(item)});
        }
        return result;
    }
}
