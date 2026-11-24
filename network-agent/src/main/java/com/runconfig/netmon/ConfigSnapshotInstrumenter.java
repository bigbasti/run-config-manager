package com.runconfig.netmon;

import java.security.ProtectionDomain;
import net.bytebuddy.agent.builder.AgentBuilder;
import net.bytebuddy.asm.Advice;
import net.bytebuddy.description.type.TypeDescription;
import net.bytebuddy.dynamic.DynamicType;
import net.bytebuddy.dynamic.ClassFileLocator;
import net.bytebuddy.utility.JavaModule;
import static net.bytebuddy.matcher.ElementMatchers.named;
import static net.bytebuddy.matcher.ElementMatchers.takesArguments;

/** Hooks the common refresh completion point without linking Spring into the agent. */
public final class ConfigSnapshotInstrumenter implements Instrumenter {
    public AgentBuilder apply(AgentBuilder builder) {
        return builder.type(named("org.springframework.context.support.AbstractApplicationContext"))
                .transform(new AgentBuilder.Transformer() {
                    public DynamicType.Builder<?> transform(DynamicType.Builder<?> type, TypeDescription description,
                            ClassLoader loader, JavaModule module, ProtectionDomain domain) {
                        return type.visit(Advice.to(RefreshAdvice.class, ClassFileLocator.ForClassLoader.ofSystemLoader()).on(named("finishRefresh").and(takesArguments(0))));
                    }
                });
    }
    public static final class RefreshAdvice {
        @Advice.OnMethodExit(suppress = Throwable.class)
        public static void exit(@Advice.This Object context) {
            try { ConfigSnapshot.refresh(context); } catch (Throwable ignored) { }
        }
    }
}
