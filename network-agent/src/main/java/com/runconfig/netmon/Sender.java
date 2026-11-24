package com.runconfig.netmon;

import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/** Nonblocking producer queue with one reconnecting daemon and bounded retries. */
public final class Sender {
    private final int port;
    private final String hello;
    private final ArrayBlockingQueue<String> queue = new ArrayBlockingQueue<String>(10000);
    private final AtomicLong dropped = new AtomicLong();
    private volatile boolean stopped;
    private volatile Thread worker;

    public Sender(int port) { this(port, null); }
    public Sender(int port, String id) { this.port = port; this.hello = id == null ? null : Events.hello(id); }
    public boolean offer(String line) {
        if (stopped || !queue.offer(line)) { dropped.incrementAndGet(); return false; }
        return true;
    }
    public long dropped() { return dropped.get(); }
    public int queued() { return queue.size(); }
    public void start() {
        if (worker != null) return;
        Thread thread = new Thread(new Runnable() { public void run() { sendLoop(); } }, "rcm-netmon-sender");
        thread.setDaemon(true);
        worker = thread;
        thread.start();
    }

    private void sendLoop() {
        int failures = 0;
        long lastStats = System.nanoTime();
        long previousDropped = 0;
        int previousQueued = 0;
        while (failures < 10 && !stopped) {
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress("127.0.0.1", port), 1000);
                failures = 0;
                BufferedWriter out = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
                if (hello != null) { out.write(hello); out.newLine(); out.flush(); }
                while (!stopped) {
                    String line = queue.poll(500, TimeUnit.MILLISECONDS);
                    if (line != null) { out.write(line); out.newLine(); out.flush(); }
                    long now = System.nanoTime();
                    if (now - lastStats >= TimeUnit.SECONDS.toNanos(5)) {
                        int queued = queue.size();
                        long count = dropped.get();
                        if (queued != previousQueued || count != previousDropped) {
                            out.write(Events.stats(queued, count)); out.newLine(); out.flush();
                            previousQueued = queued; previousDropped = count;
                        }
                        lastStats = now;
                    }
                }
            } catch (IOException e) {
                failures++;
                if (failures >= 10) break;
                long delay = Math.min(30, 1L << Math.min(failures - 1, 5));
                try { Thread.sleep(TimeUnit.SECONDS.toMillis(delay)); }
                catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); break; }
            } catch (InterruptedException e) { Thread.currentThread().interrupt(); break; }
        }
        stopped = true;
        queue.clear();
    }
}
