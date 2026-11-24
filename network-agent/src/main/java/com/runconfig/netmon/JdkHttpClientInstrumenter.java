package com.runconfig.netmon;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class JdkHttpClientInstrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        // Only the implementation: HttpClientFacade delegates every call to HttpClientImpl, and HttpClientImpl.send
        // runs through the internal 4-arg sendAsync, so matching the facade or the 3-arg overload records one call
        // two or three times.
        return builder.type(named("jdk.internal.net.http.HttpClientImpl"))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> b, TypeDescription type,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        ClassFileLocator locator = ClassFileLocator.ForClassLoader.ofSystemLoader();
                        return b.visit(Advice.to(Sync.class, locator).on(named("send").and(isPublic()).and(takesArguments(2))))
                                .visit(Advice.to(Async.class, locator).on(named("sendAsync").and(isPublic()).and(takesArguments(2))));
                    }
                });
    }

    /** Marks that enter() bumped the outbound depth, so exit() undoes exactly what enter() did. */
    public static final class Call {
        // Public: the advice reading it is inlined into jdk.internal.net.http, outside this package.
        public final String id;
        Call(String id) { this.id = id; }
    }

    public static Call begin(Object client, Object request) {
        // Spring's JdkClientHttpRequestFactory / RestClient already hold the depth, so a nested send stays silent.
        if (!ExchangeContext.enterOutbound()) return new Call(null);
        try {
            if (WebClientInstrumenter.suppressJdkConnector()) return new Call(null);
            Object uri = ClientReflection.call(request, "uri");
            Object method = ClientReflection.call(request, "method");
            Map<String, Object> timeouts = ClientReflection.timeouts(client, false);
            Object timeout = ClientReflection.call(request, "timeout");
            if (timeout instanceof java.util.Optional) {
                Object duration = ((java.util.Optional<?>) timeout).orElse(null);
                if (duration != null) timeouts.put("callMs", ClientReflection.call(duration, "toMillis"));
            }
            return new Call(Recorder.startOutbound("jdk-httpclient", ClientReflection.text(method), ClientReflection.text(uri),
                    ClientReflection.headers(ClientReflection.call(request, "headers")), timeouts));
        } catch (Throwable ignored) {
            return new Call(null);
        }
    }

    /** Depth is thread-local and only guards the calling thread; the async completion runs elsewhere. */
    public static void leave(Call call) { if (call != null) ExchangeContext.exitOutbound(); }

    public static void finishAsync(final Call call, final Object request, Object result) {
        if (call == null || call.id == null || !(result instanceof CompletableFuture)) return;
        ((CompletableFuture<?>) result).whenComplete(new java.util.function.BiConsumer<Object, Throwable>() {
            public void accept(Object response, Throwable failure) { finish(call.id, request, response, failure); }
        });
    }

    public static void finish(String id, Object request, Object response, Throwable error) {
        if (id == null) return;
        Body requestBody = null;
        Object publisher = ClientReflection.call(request, "bodyPublisher");
        if (publisher instanceof java.util.Optional) {
            Object body = ((java.util.Optional<?>) publisher).orElse(null);
            if (body != null) requestBody = Body.unsupported(null, ClientReflection.length(ClientReflection.call(body, "contentLength")));
        }
        Body responseBody = null;
        Object value = ClientReflection.call(response, "body");
        BodyCapture capture = new BodyCapture();
        if (value instanceof String) capture.write(((String) value).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        else if (value instanceof byte[]) capture.write((byte[]) value);
        Object headers = ClientReflection.call(response, "headers");
        String contentType = null;
        Object first = ClientReflection.call(headers, "firstValue", "Content-Type");
        if (first instanceof java.util.Optional) contentType = ClientReflection.text(((java.util.Optional<?>) first).orElse(null));
        if (value instanceof String || value instanceof byte[]) responseBody = capture.toBody(contentType, null);
        else if (value != null) responseBody = Body.unsupported(contentType, -1);
        Recorder.end(id, ClientReflection.integer(ClientReflection.call(response, "statusCode")),
                error == null ? null : error.toString(), ClientReflection.headers(headers), requestBody, responseBody, null);
    }

    public static final class Sync {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static Call enter(@Advice.This Object client, @Advice.Argument(0) Object request) { return begin(client, request); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.Enter Call call, @Advice.Argument(0) Object request,
                @Advice.Return Object response, @Advice.Thrown Throwable error) {
            try { if (call != null) finish(call.id, request, response, error); }
            finally { leave(call); }
        }
    }
    public static final class Async {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static Call enter(@Advice.This Object client, @Advice.Argument(0) Object request) { return begin(client, request); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.Enter Call call, @Advice.Argument(0) Object request,
                @Advice.Return Object result, @Advice.Thrown Throwable error) {
            // Leave before attaching: the depth must be restored on this thread even if the future is already done.
            leave(call);
            if (call == null) return;
            if (error != null) finish(call.id, request, null, error);
            else finishAsync(call, request, result);
        }
    }
}
