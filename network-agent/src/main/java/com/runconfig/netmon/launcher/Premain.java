package com.runconfig.netmon.launcher;

import java.lang.instrument.Instrumentation;
import java.lang.reflect.InvocationTargetException;
import java.io.File;
import java.util.jar.JarFile;

/** Bootstrap-only entry point: never links an application or Byte Buddy class. */
public final class Premain {
    private Premain() { }

    public static void premain(String args, Instrumentation inst) {
        try {
            File jar = new File(Premain.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            inst.appendToBootstrapClassLoaderSearch(new JarFile(jar));
            Class.forName("com.runconfig.netmon.AgentMain", true, null)
                    .getMethod("start", String.class, Instrumentation.class).invoke(null, args, inst);
        } catch (Throwable t) {
            if (t instanceof InvocationTargetException && ((InvocationTargetException) t).getCause() != null) {
                t = ((InvocationTargetException) t).getCause();
            }
            System.err.println("[rcm-netmon] disabled: " + t);
        }
    }
}
