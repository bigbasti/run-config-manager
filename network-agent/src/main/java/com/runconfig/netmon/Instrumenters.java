package com.runconfig.netmon;

import java.util.Arrays;
import java.util.List;

/** Later client/server instrumentation tasks register implementations here. */
public final class Instrumenters {
    public static final List<Instrumenter> ALL = Arrays.<Instrumenter>asList(
            new SpringClientHttpRequestInstrumenter(), new WebClientInstrumenter(),
            new UrlConnectionInstrumenter(), new JdkHttpClientInstrumenter(),
            new ApacheHc4Instrumenter(), new ApacheHc5Instrumenter(), new OkHttpInstrumenter(),
            new ServletInstrumenter(), new WebFluxInstrumenter(), new ConfigSnapshotInstrumenter());
    private Instrumenters() { }
}
