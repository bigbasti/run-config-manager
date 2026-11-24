package com.runconfig.netmon;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class WebClientInstrumenter implements Instrumenter {
    private static final AtomicInteger IN_FLIGHT = new AtomicInteger();

    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(named("org.springframework.web.reactive.function.client.ExchangeFunctions$DefaultExchangeFunction"))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        return type.visit(Advice.to(ExchangeAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("exchange").and(takesArguments(1))));
                    }
                });
    }

    public static boolean suppressJdkConnector() {
        if (IN_FLIGHT.get() == 0) return false;
        for (StackTraceElement frame : Thread.currentThread().getStackTrace())
            if (frame.getClassName().equals("org.springframework.http.client.reactive.JdkClientHttpConnector")) return true;
        return false;
    }

    public static class ExchangeAdvice {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        public static String enter(@Advice.Argument(0) Object request) {
            return WebClientInstrumenter.start(request);
        }

        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        public static void exit(@Advice.Enter String id,
                @Advice.Return(readOnly = false, typing = net.bytebuddy.implementation.bytecode.assign.Assigner.Typing.DYNAMIC) Object mono,
                @Advice.Thrown Throwable thrown) {
            mono = WebClientInstrumenter.finish(id, mono, thrown);
        }
    }

    public static String start(Object request) {
        try {
            if (request == null) return null;
            String id = Recorder.startOutbound("webclient", String.valueOf(SpringClientHttpRequestInstrumenter.call(request, "method")),
                    String.valueOf(SpringClientHttpRequestInstrumenter.call(request, "url")),
                    SpringClientHttpRequestInstrumenter.headerPairs(SpringClientHttpRequestInstrumenter.call(request, "headers")), null);
            IN_FLIGHT.incrementAndGet();
            return id;
        } catch (Throwable ignored) { return null; }
    }

    public static Object finish(String id, Object mono, Throwable thrown) {
        if (id == null) return mono;
        try {
            if (thrown != null || mono == null) {
                IN_FLIGHT.decrementAndGet();
                Recorder.end(id, null, thrown == null ? null : thrown.toString(), null, Body.unsupported(null, -1), null, null);
                return mono;
            }
            AtomicBoolean complete = new AtomicBoolean();
            Consumer<Object> onNext = response -> {
                if (!complete.compareAndSet(false, true)) return;
                try {
                    Object status = SpringClientHttpRequestInstrumenter.call(SpringClientHttpRequestInstrumenter.call(response, "statusCode"), "value");
                    Object headers = SpringClientHttpRequestInstrumenter.call(SpringClientHttpRequestInstrumenter.call(response, "headers"), "asHttpHeaders");
                    Recorder.end(id, ((Number) status).intValue(), null, SpringClientHttpRequestInstrumenter.headerPairs(headers),
                            Body.unsupported(null, -1), null, null);
                } catch (Throwable ignored) {
                    Recorder.end(id, null, ignored.toString(), null, Body.unsupported(null, -1), null, null);
                } finally {
                    IN_FLIGHT.decrementAndGet();
                }
            };
            Consumer<Throwable> onError = error -> {
                if (complete.compareAndSet(false, true)) {
                    Recorder.end(id, null, error.toString(), null, Body.unsupported(null, -1), null, null);
                    IN_FLIGHT.decrementAndGet();
                }
            };
            Runnable onCancel = () -> {
                if (complete.compareAndSet(false, true)) {
                    Recorder.end(id, null, "cancelled", null, Body.unsupported(null, -1), null, null);
                    IN_FLIGHT.decrementAndGet();
                }
            };
            try {
                Class<?> monoApi = Class.forName("reactor.core.publisher.Mono", false, mono.getClass().getClassLoader());
                mono = monoApi.getMethod("doOnNext", Consumer.class).invoke(mono, onNext);
                mono = monoApi.getMethod("doOnError", Consumer.class).invoke(mono, onError);
                mono = monoApi.getMethod("doOnCancel", Runnable.class).invoke(mono, onCancel);
            } catch (ReflectiveOperationException e) {
                onError.accept(e);
            }
            return mono;
        } catch (Throwable ignored) {
            Recorder.end(id, null, ignored.toString(), null, Body.unsupported(null, -1), null, null);
            IN_FLIGHT.decrementAndGet();
            return mono;
        }
    }
}
