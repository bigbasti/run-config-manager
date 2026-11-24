package com.runconfig.netmon;

import java.lang.instrument.Instrumentation;
import net.bytebuddy.agent.builder.AgentBuilder;
import static net.bytebuddy.matcher.ElementMatchers.nameStartsWith;

/** Runs only after Premain has made the shaded jar bootstrap-visible. */
public final class AgentMain {
    private AgentMain() { }

    public static void start(String args, Instrumentation inst) {
        AgentArgs parsed = AgentArgs.parse(args);
        Masking.configure(parsed.mask);
        Sender sender = new Sender(parsed.port, parsed.id);
        Events.setSender(sender);
        AgentBuilder builder = new AgentBuilder.Default().disableClassFormatChanges()
                .with(AgentBuilder.RedefinitionStrategy.RETRANSFORMATION)
                .ignore(nameStartsWith("com.runconfig.netmon."));
        for (Instrumenter instrumenter : Instrumenters.ALL) builder = instrumenter.apply(builder);
        builder.installOn(inst);
        sender.start();
        ConfigSnapshot.start(parsed.mask);
    }
}
