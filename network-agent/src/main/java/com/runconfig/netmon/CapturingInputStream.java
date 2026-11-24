package com.runconfig.netmon;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/** Pass-through stream; completion runs at EOF or close exactly once. */
public final class CapturingInputStream extends FilterInputStream {
    private final BodyCapture capture;
    private final Runnable completion;
    private final AtomicBoolean completed = new AtomicBoolean();
    public CapturingInputStream(InputStream delegate, BodyCapture capture, Runnable completion) {
        super(delegate); this.capture = capture; this.completion = completion;
    }
    public int read() throws IOException {
        int result = in.read();
        if (result < 0) complete(); else capture.write(result);
        return result;
    }
    public int read(byte[] b, int off, int len) throws IOException {
        int count = in.read(b, off, len);
        if (count < 0) complete(); else if (count > 0) capture.write(b, off, count);
        return count;
    }
    public void close() throws IOException { try { in.close(); } finally { complete(); } }
    private void complete() { if (completed.compareAndSet(false, true) && completion != null) completion.run(); }
}
