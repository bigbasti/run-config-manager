package com.runconfig.netmon;

import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.*;

public final class ApacheHc5Instrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(hasSuperType(named("org.apache.hc.client5.http.classic.HttpClient")))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> b, TypeDescription type,
                            ClassLoader loader, JavaModule module, java.security.ProtectionDomain domain) {
                        return b.visit(Advice.to(Execute.class, ClassFileLocator.ForClassLoader.ofSystemLoader())
                                .on(named("doExecute").or(named("executeOpen"))));
                    }
                });
    }
    public static final class Execute {
        @Advice.OnMethodEnter(suppress = Throwable.class)
        static ApacheClientSupport.State enter(@Advice.AllArguments Object[] args) { return ApacheClientSupport.begin(args, true); }
        @Advice.OnMethodExit(onThrowable = Throwable.class, suppress = Throwable.class)
        static void exit(@Advice.Enter ApacheClientSupport.State state, @Advice.Return Object response,
                @Advice.Thrown Throwable error) { ApacheClientSupport.exit(state, response, error, true); }
    }
}
