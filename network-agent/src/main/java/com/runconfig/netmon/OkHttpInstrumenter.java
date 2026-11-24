package com.runconfig.netmon;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.implementation.bytecode.assign.Assigner;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class OkHttpInstrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(named("okhttp3.RealCall").or(named("okhttp3.internal.connection.RealCall")))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> b, TypeDescription type,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        ClassFileLocator locator = ClassFileLocator.ForClassLoader.ofSystemLoader();
                        return b.visit(Advice.to(Sync.class, locator).on(named("execute").and(takesArguments(0))))
                                .visit(Advice.to(Async.class, locator).on(named("enqueue").and(takesArguments(1))));
                    }
                });
    }

    public static final class State {
        final String id;
        final Body requestBody;
        State(String id, Body requestBody) { this.id = id; this.requestBody = requestBody; }
    }

    public static State begin(Object call) {
        if (ExchangeContext.outboundDepth() > 0) return null;
        Object request = ClientReflection.call(call, "request");
        if (request == null) return null;
        Object headers = ClientReflection.call(request, "headers");
        List<String[]> pairs = new ArrayList<String[]>();
        Integer size = ClientReflection.integer(ClientReflection.call(headers, "size"));
        if (size != null) for (int i = 0; i < size; i++)
            pairs.add(new String[] { ClientReflection.text(ClientReflection.call(headers, "name", i)),
                    ClientReflection.text(ClientReflection.call(headers, "value", i)) });
        Object body = ClientReflection.call(request, "body");
        Body requestBody = body == null ? null : Body.unsupported(ClientReflection.text(ClientReflection.call(body, "contentType")),
                ClientReflection.length(ClientReflection.call(body, "contentLength")));
        Object client = ClientReflection.call(call, "client");
        String id = Recorder.startOutbound("okhttp", ClientReflection.text(ClientReflection.call(request, "method")),
                ClientReflection.text(ClientReflection.call(request, "url")), pairs, ClientReflection.timeouts(client, true));
        return new State(id, requestBody);
    }

    public static void finish(State state, Object response, Throwable error) {
        if (state == null) return;
        Object responseBody = ClientReflection.call(response, "body");
        Object peek = ClientReflection.call(response, "peekBody", (long) BodyCapture.MAX_BODY);
        Object bytes = ClientReflection.call(peek, "bytes");
        Body body = null;
        if (bytes instanceof byte[]) {
            BodyCapture capture = new BodyCapture();
            capture.write((byte[]) bytes);
            String contentType = ClientReflection.text(ClientReflection.call(responseBody, "contentType"));
            Body observed = capture.toBody(contentType, null);
            long length = ClientReflection.length(ClientReflection.call(responseBody, "contentLength"));
            body = new Body(contentType, length < 0 ? -1 : length, observed.captured,
                    length > BodyCapture.MAX_BODY || length < 0 && observed.captured == BodyCapture.MAX_BODY,
                    observed.encoding, observed.text, observed.skipped);
        }
        List<String[]> headers = new ArrayList<String[]>();
        Object source = ClientReflection.call(response, "headers");
        Integer size = ClientReflection.integer(ClientReflection.call(source, "size"));
        if (size != null) for (int i = 0; i < size; i++)
            headers.add(new String[] { ClientReflection.text(ClientReflection.call(source, "name", i)),
                    ClientReflection.text(ClientReflection.call(source, "value", i)) });
        Recorder.end(state.id, ClientReflection.integer(ClientReflection.call(response, "code")),
                error == null ? null : error.toString(), headers, state.requestBody, body, null);
    }

    public static Object wrapCallback(final Object original, final State state, ClassLoader loader) throws ClassNotFoundException {
        Class<?> callbackType = Class.forName("okhttp3.Callback", false, loader);
        return Proxy.newProxyInstance(callbackType.getClassLoader(), new Class<?>[] { callbackType }, new InvocationHandler() {
            public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
                try { return method.invoke(original, args); }
                catch (java.lang.reflect.InvocationTargetException e) { throw e.getCause(); }
                finally {
                    if (method.getName().equals("onResponse")) finish(state, args[1], null);
                    else if (method.getName().equals("onFailure")) finish(state, null, (Throwable) args[1]);
                }
            }
        });
    }

    public static final class Sync {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static State enter(@Advice.This Object call) { return begin(call); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.Enter State state, @Advice.Return Object response, @Advice.Thrown Throwable error) {
            finish(state, response, error);
        }
    }
    public static final class Async {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static State enter(@Advice.This Object call, @Advice.Argument(value = 0, readOnly = false, typing = Assigner.Typing.DYNAMIC) Object callback) throws ClassNotFoundException {
            State state = begin(call);
            if (state != null) callback = wrapCallback(callback, state, call.getClass().getClassLoader());
            return state;
        }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.Enter State state, @Advice.Thrown Throwable error) {
            if (error != null) finish(state, null, error);
        }
    }
}
