package com.example.netmontest;

import com.runconfig.netmon.AgentMain;
import com.runconfig.netmon.testutil.AgentTestHarness;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import net.bytebuddy.agent.ByteBuddyAgent;
import org.apache.catalina.Context;
import org.apache.catalina.startup.Tomcat;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import static org.junit.jupiter.api.Assertions.*;

public class ServletJakartaTest {
    private static AgentTestHarness collector;
    private static Tomcat tomcat;
    private static int port;

    @BeforeAll static void start() throws Exception {
        collector = new AgentTestHarness();
        collector.installAgent();
        collector.awaitLines(line -> line.contains("\"type\":\"config\""), 5000);
        tomcat = new Tomcat();
        tomcat.setPort(0);
        tomcat.getConnector();
        Context context = tomcat.addContext("", System.getProperty("java.io.tmpdir"));
        Tomcat.addServlet(context, "echo", new HttpServlet() {
            protected void doPost(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setContentType("application/json");
                byte[] bytes = read(request.getInputStream());
                response.getOutputStream().write(bytes);
            }
        });
        context.addServletMappingDecoded("/echo", "echo");
        Tomcat.addServlet(context, "ignore", new HttpServlet() {
            protected void doPost(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setStatus(200);
            }
        });
        context.addServletMappingDecoded("/ignore", "ignore");
        Tomcat.addServlet(context, "async", new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) {
                jakarta.servlet.AsyncContext async = request.startAsync();
                async.start(() -> {
                    try {
                        Thread.sleep(120);
                        async.getResponse().getWriter().write("done");
                    } catch (Exception e) { throw new RuntimeException(e); }
                    finally { async.complete(); }
                });
            }
        }).setAsyncSupported(true);
        context.addServletMappingDecoded("/async", "async");
        Tomcat.addServlet(context, "exception", new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) {
                throw new IllegalStateException("test exception");
            }
        });
        context.addServletMappingDecoded("/exception", "exception");
        Tomcat.addServlet(context, "stream", new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setContentType("text/event-stream");
                response.getWriter().write("data: first\n\n");
                response.getWriter().flush();
                try { Thread.sleep(300); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                response.getWriter().write("data: second\n\n");
            }
        });
        context.addServletMappingDecoded("/stream", "stream");
        Tomcat.addServlet(context, "parent", new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                HttpURLConnection outbound = (HttpURLConnection) new URL("http://localhost:" + port + "/stream").openConnection();
                response.setStatus(outbound.getResponseCode());
            }
        });
        context.addServletMappingDecoded("/parent", "parent");
        tomcat.start();
        port = tomcat.getConnector().getLocalPort();
    }

    @AfterAll static void stop() throws Exception { tomcat.stop(); tomcat.destroy(); collector.close(); }

    @Test void capturesPostWithoutChangingEcho() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/echo").openConnection();
        connection.setDoOutput(true);
        connection.setRequestMethod("POST");
        connection.setRequestProperty("Content-Type", "application/json");
        connection.getOutputStream().write("{\"x\":1}".getBytes(StandardCharsets.UTF_8));
        assertEquals("{\"x\":1}", new String(read(connection.getInputStream()), StandardCharsets.UTF_8));
        String lines = String.join("\n", collector.awaitLines(line -> line.contains("\"responseBody\":") && line.contains("{\\\"x\\\":1}"), 5000));
        assertTrue(lines.contains("\"client\":\"servlet\""), lines);
        assertTrue(lines.contains("\"status\":200"), lines);
        assertTrue(lines.contains("\"requestBody\":") && lines.contains("\"responseBody\":"), lines);
    }

    @Test void unreadRequestBodyIsUnsupported() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/ignore").openConnection();
        connection.setDoOutput(true);
        connection.getOutputStream().write("hello".getBytes(StandardCharsets.UTF_8));
        assertEquals(200, connection.getResponseCode());
        String lines = String.join("\n", collector.awaitLines(line -> line.contains("\"requestBody\":") && line.contains("\"skipped\":\"unsupported\""), 5000));
        assertTrue(lines.contains("\"captured\":0"), lines);
    }

    @Test void asyncCompletionDeterminesEndDuration() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/async").openConnection();
        assertEquals("done", new String(read(connection.getInputStream()), StandardCharsets.UTF_8));
        collector.awaitLines(line -> line.contains("\"client\":\"servlet\"") && line.contains("/async\""), 5000);
        String start = collector.history().stream().filter(line -> line.contains("\"client\":\"servlet\"")
                && line.contains("/async\"")).findFirst().orElseThrow(() -> new AssertionError(collector.history()));
        java.util.regex.Matcher id = java.util.regex.Pattern.compile("\\\"x\\\":\\\"([^\\\"]+)").matcher(start);
        assertTrue(id.find(), start);
        String lines = collector.history().stream().filter(line -> line.contains("\"type\":\"end\"")
                && line.contains("\"x\":\"" + id.group(1) + "\"")).findFirst().orElseGet(() -> {
                    try { return String.join("\n", collector.awaitLines(line -> line.contains("\"type\":\"end\"")
                            && line.contains("\"x\":\"" + id.group(1) + "\""), 5000)); }
                    catch (java.io.IOException error) { throw new RuntimeException(error); }
                });
        assertTrue(lines.contains("\"status\":200"), lines);
        java.util.regex.Matcher duration = java.util.regex.Pattern.compile("\\\"durationMs\\\":([0-9.]+)").matcher(lines);
        assertTrue(duration.find(), lines);
        assertTrue(Double.parseDouble(duration.group(1)) >= 100, lines);
    }

    @Test void thrownServletExceptionStillReturns500() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/exception").openConnection();
        assertEquals(500, connection.getResponseCode());
        String lines = String.join("\n", collector.awaitLines(line -> line.contains("test exception") && line.contains("\"error\":"), 5000));
        assertTrue(lines.contains("IllegalStateException"), lines);
    }

    @Test void flushPassesThroughBeforeServletReturns() throws Exception {
        long start = System.nanoTime();
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/stream").openConnection();
        java.io.BufferedReader reader = new java.io.BufferedReader(new java.io.InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
        assertEquals("data: first", reader.readLine());
        assertTrue((System.nanoTime() - start) / 1000000 < 150, "first SSE event was buffered");
        reader.close();
    }

    @Test void outboundCallCarriesServletParentId() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/parent").openConnection();
        assertEquals(200, connection.getResponseCode());
        String lines;
        try { lines = String.join("\n", collector.awaitLines(line -> line.contains("\"direction\":\"outbound\"")
                && line.contains("\"parentId\":\"") && !line.contains("\"parentId\":null"), 5000)); }
        catch (Exception failure) { fail("events=" + collector.history(), failure); return; }
        assertTrue(lines.contains("\"client\":\"url-connection\""), lines);
    }

    private static byte[] read(InputStream stream) throws java.io.IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[1024];
        int count;
        while ((count = stream.read(chunk)) != -1) bytes.write(chunk, 0, count);
        return bytes.toByteArray();
    }
}
