package com.runconfig.netmon;

import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import net.bytebuddy.implementation.bytecode.assign.Assigner;
import java.security.ProtectionDomain;

import static net.bytebuddy.matcher.ElementMatchers.*;

public final class ServletInstrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(hasSuperType(named("javax.servlet.http.HttpServlet"))
                .or(hasSuperType(named("jakarta.servlet.http.HttpServlet"))))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, ProtectionDomain domain) {
                        return type.visit(Advice.to(ServiceAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("service").and(takesArguments(2))
                                .and(takesArgument(0, named("javax.servlet.ServletRequest")
                                        .or(named("jakarta.servlet.ServletRequest"))))));
                    }
                });
    }

    public static final class ServiceAdvice {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        public static ServletSupport.State enter(@Advice.Argument(value = 0, readOnly = false, typing = Assigner.Typing.DYNAMIC) Object request,
                @Advice.Argument(value = 1, readOnly = false, typing = Assigner.Typing.DYNAMIC) Object response) throws Exception {
            if (ExchangeContext.currentInbound() != null) return null;
            ServletSupport.State state = ServletSupport.start(request, response);
            if (state != null) {
                request = state.request;
                response = state.response;
            }
            return state;
        }

        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        public static void exit(@Advice.Enter ServletSupport.State state, @Advice.Thrown Throwable thrown) throws Exception {
            if (state == null) return;
            try { ServletSupport.finish(state, thrown); }
            finally { ExchangeContext.popInbound(); }
        }
    }
}
