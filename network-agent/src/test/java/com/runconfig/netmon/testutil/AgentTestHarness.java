package com.runconfig.netmon.testutil;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.File;
import java.lang.instrument.Instrumentation;
import java.net.InetSocketAddress;
import java.net.URL;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.jar.JarOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.stream.Stream;
import net.bytebuddy.agent.ByteBuddyAgent;
import net.bytebuddy.agent.builder.AgentBuilder;

/** Test-scope TCP NDJSON collector; future instrumentation tests can attach the agent to its port. */
public final class AgentTestHarness implements AutoCloseable {
    private final ServerSocket listener;
    private Socket socket;
    private BufferedReader reader;
    private HttpServer target;
    private final List<String> history = new ArrayList<String>();

    public AgentTestHarness() throws IOException { listener = new ServerSocket(0); }
    public int port() { return listener.getLocalPort(); }
    public void installAgent() throws Exception {
        Instrumentation instrumentation = ByteBuddyAgent.install();
        URL byteBuddy = AgentBuilder.class.getProtectionDomain().getCodeSource().getLocation();
        instrumentation.appendToBootstrapClassLoaderSearch(new JarFile(new File(byteBuddy.toURI())));
        Path classes = Paths.get("target/classes");
        Path agentJar = Files.createTempFile("rcm-netmon-test", ".jar");
        try (JarOutputStream out = new JarOutputStream(Files.newOutputStream(agentJar));
                Stream<Path> paths = Files.walk(classes)) {
            for (Path path : (Iterable<Path>) paths.filter(Files::isRegularFile)::iterator) {
                out.putNextEntry(new JarEntry(classes.relativize(path).toString().replace(File.separatorChar, '/')));
                Files.copy(path, out);
                out.closeEntry();
            }
        }
        instrumentation.appendToBootstrapClassLoaderSearch(new JarFile(agentJar.toFile()));
        if (Class.forName("com.runconfig.netmon.AgentMain", true, null).getClassLoader() != null)
            throw new IllegalStateException("agent is not bootstrap-loaded");
        Class.forName("com.runconfig.netmon.AgentMain", true, null)
                .getMethod("start", String.class, Instrumentation.class)
                .invoke(null, "port=" + port() + ",id=t,mask=1", instrumentation);
    }
    public String serve(int status, int delayMs, byte[] response, String... extraHeaders) throws IOException {
        if (target != null) target.stop(0);
        target = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        target.createContext("/", exchange -> {
            try {
                ByteArrayOutputStream request = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int count;
                while ((count = exchange.getRequestBody().read(buffer)) != -1) request.write(buffer, 0, count);
                if (delayMs > 0) Thread.sleep(delayMs);
                byte[] body = response == null ? request.toByteArray() : response;
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                for (int i = 0; i + 1 < extraHeaders.length; i += 2) exchange.getResponseHeaders().set(extraHeaders[i], extraHeaders[i + 1]);
                // -1 = "Content-Length: 0"; the JDK server treats 0 as chunked.
                exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
                try (OutputStream out = exchange.getResponseBody()) { out.write(body); }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                exchange.close();
            } finally { exchange.close(); }
        });
        target.start();
        return "http://127.0.0.1:" + target.getAddress().getPort() + "/";
    }
    public List<String> awaitLines(Predicate<String> until, int timeoutMs) throws IOException {
        listener.setSoTimeout(timeoutMs);
        if (socket == null) {
            socket = listener.accept();
            reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
        }
        socket.setSoTimeout(timeoutMs);
        List<String> lines = new ArrayList<String>();
        String line;
        while ((line = reader.readLine()) != null) {
            history.add(line);
            lines.add(line);
            if (until.test(line)) return lines;
        }
        throw new IOException("agent disconnected before expected line");
    }
    public List<String> history() { return new ArrayList<String>(history); }
    public void close() throws IOException {
        if (target != null) target.stop(0);
        if (socket != null) socket.close();
        listener.close();
    }
}
