package com.runconfig.netmon;

import net.bytebuddy.agent.builder.AgentBuilder;

/** A separately installable set of name-matched, inline Byte Buddy advice. */
public interface Instrumenter {
    AgentBuilder apply(AgentBuilder builder);
}
