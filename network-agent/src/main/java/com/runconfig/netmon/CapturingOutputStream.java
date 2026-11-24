package com.runconfig.netmon;

import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/** Pass-through stream; the delegate always receives bytes before capture. */
public final class CapturingOutputStream extends FilterOutputStream {
    private final BodyCapture capture;
    private final Runnable completion;
    private final AtomicBoolean completed = new AtomicBoolean();
    public CapturingOutputStream(OutputStream delegate, BodyCapture capture, Runnable completion) {
        super(delegate); this.capture = capture; this.completion = completion;
    }
    public void write(int value) throws IOException { out.write(value); capture.write(value); }
    public void write(byte[] b, int off, int len) throws IOException { out.write(b, off, len); capture.write(b, off, len); }
    public void flush() throws IOException { out.flush(); }
    public void close() throws IOException { try { out.close(); } finally { complete(); } }
    private void complete() { if (completed.compareAndSet(false, true) && completion != null) completion.run(); }
}
