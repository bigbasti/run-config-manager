package com.runconfig.netmon;

import com.runconfig.netmon.testutil.AgentTestHarness;
import com.runconfig.netmon.testutil.HiddenRequests;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Proxy;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.servlet.AsyncContext;
import javax.servlet.DispatcherType;
import javax.servlet.Filter;
import javax.servlet.FilterChain;
import javax.servlet.FilterConfig;
import javax.servlet.ServletException;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import net.bytebuddy.agent.ByteBuddyAgent;
import org.eclipse.jetty.server.Server;
import org.eclipse.jetty.server.ServerConnector;
import org.eclipse.jetty.servlet.ErrorPageErrorHandler;
import org.eclipse.jetty.servlet.FilterHolder;
import org.eclipse.jetty.servlet.ServletContextHandler;
import org.eclipse.jetty.servlet.ServletHolder;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class ServletJavaxTest {
    private static final Pattern ID = Pattern.compile("\"x\":\"([^\"]+)\"");
    private static AgentTestHarness collector;
    private static Server server;
    private static int port;

    @BeforeAll static void start() throws Exception {
        collector = new AgentTestHarness();
        AgentMain.start("port=" + collector.port() + ",id=javax,mask=1", ByteBuddyAgent.install());
        server = new Server(0);
        ServletContextHandler context = new ServletContextHandler(server, "/");
        context.addServlet(new ServletHolder(new HttpServlet() {
            protected void doPost(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setContentType("application/json");
                byte[] body = read(request.getInputStream());
                response.getOutputStream().write(body);
            }
        }), "/echo");
        context.addServlet(new ServletHolder(new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.sendError(418);
            }
        }), "/fail");
        context.addServlet(new ServletHolder(new HttpServlet() {
            protected void service(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setContentType("application/json");
                response.getWriter().write("{\"phantom\":\"error-page-body\"}");
            }
        }), "/error-page");
        ServletHolder async = new ServletHolder(new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                if (request.getDispatcherType() == DispatcherType.REQUEST) {
                    AsyncContext context = request.startAsync();
                    new Thread(context::dispatch).start();
                } else {
                    response.setContentType("application/json");
                    response.getWriter().write("{\"async\":\"dispatch-body\"}");
                }
            }
        });
        async.setAsyncSupported(true);
        context.addServlet(async, "/async");
        context.addServlet(new ServletHolder(new HttpServlet() {
            protected void doGet(HttpServletRequest request, HttpServletResponse response) throws java.io.IOException {
                response.setContentType("application/json");
                response.getWriter().write("{\"forwarded\":true}");
            }
        }), "/forward-target");
        context.addFilter(new FilterHolder(new Filter() {
            public void init(FilterConfig config) { }
            public void destroy() { }
            public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain) throws java.io.IOException {
                ((HttpServletResponse) response).sendError(401);
            }
        }), "/guarded/*", EnumSet.of(DispatcherType.REQUEST));
        context.addFilter(new FilterHolder(new Filter() {
            public void init(FilterConfig config) { }
            public void destroy() { }
            public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain) throws java.io.IOException, ServletException {
                request.getRequestDispatcher("/forward-target").forward(request, response);
            }
        }), "/spa/*", EnumSet.of(DispatcherType.REQUEST));
        ErrorPageErrorHandler errors = new ErrorPageErrorHandler();
        errors.addErrorPage(418, "/error-page");
        errors.addErrorPage(401, "/error-page");
        context.setErrorHandler(errors);
        server.start();
        port = ((ServerConnector) server.getConnectors()[0]).getLocalPort();
    }

    @AfterAll static void stop() throws Exception { server.stop(); collector.close(); }

    @Test void capturesJavaxPost() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/echo").openConnection();
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.getOutputStream().write("{\"a\":2}".getBytes(StandardCharsets.UTF_8));
        assertEquals("{\"a\":2}", new String(read(connection.getInputStream()), StandardCharsets.UTF_8));
        String lines = String.join("\n", collector.awaitLines(line -> line.contains("\"responseBody\":") && line.contains("{\\\"a\\\":2}"), 5000));
        assertTrue(lines.contains("\"client\":\"servlet\""), lines);
        assertTrue(lines.contains("\"status\":200"), lines);
    }

    @Test void errorDispatchDoesNotEmitPhantomExchange() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/fail").openConnection();
        assertEquals(418, connection.getResponseCode());
        assertTrue(new String(read(connection.getErrorStream()), StandardCharsets.UTF_8).contains("error-page-body"));
        List<String> window = exchangeWindow("/fail", "error-marker");
        List<String> starts = starts(window);
        assertEquals(1, starts.size(), String.join("\n", window));
        assertTrue(starts.get(0).contains("/fail"), starts.get(0));
        assertTrue(endFor(window, starts.get(0)).contains("\"status\":418"), String.join("\n", window));
        assertFalse(String.join("\n", window).contains("\"url\":\"null\""), String.join("\n", window));
    }

    @Test void asyncDispatchDoesNotEmitPhantomExchange() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/async").openConnection();
        assertEquals(200, connection.getResponseCode());
        assertEquals("{\"async\":\"dispatch-body\"}", new String(read(connection.getInputStream()), StandardCharsets.UTF_8));
        List<String> window = exchangeWindow("/async", "async-marker");
        List<String> starts = starts(window);
        assertEquals(1, starts.size(), String.join("\n", window));
        assertTrue(starts.get(0).contains("/async"), starts.get(0));
        assertTrue(endFor(window, starts.get(0)).contains("\"status\":200"), String.join("\n", window));
    }

    @Test void orphanErrorDispatchIsRecordedOnceUnderOriginalUrl() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/guarded/area?x=1").openConnection();
        assertEquals(401, connection.getResponseCode());
        assertTrue(new String(read(connection.getErrorStream()), StandardCharsets.UTF_8).contains("error-page-body"));
        List<String> window = exchangeWindow("/guarded/area", "orphan-error-marker");
        List<String> starts = starts(window);
        assertEquals(1, starts.size(), String.join("\n", window));
        assertTrue(starts.get(0).contains("\"url\":\"http://localhost:" + port + "/guarded/area"), starts.get(0));
        assertFalse(starts.get(0).contains("error-page"), starts.get(0));
        assertTrue(starts.get(0).contains("\"method\":\"GET\""), starts.get(0));
        assertTrue(endFor(window, starts.get(0)).contains("\"status\":401"), String.join("\n", window));
    }

    @Test void orphanForwardDispatchIsRecordedOnceUnderOriginalUrl() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/spa/page?q=1").openConnection();
        assertEquals(200, connection.getResponseCode());
        assertEquals("{\"forwarded\":true}", new String(read(connection.getInputStream()), StandardCharsets.UTF_8));
        List<String> window = exchangeWindow("/spa/page", "orphan-forward-marker");
        List<String> starts = starts(window);
        assertEquals(1, starts.size(), String.join("\n", window));
        assertTrue(starts.get(0).contains("\"url\":\"http://localhost:" + port + "/spa/page?q=1\""), starts.get(0));
        String end = endFor(window, starts.get(0));
        assertTrue(end.contains("\"status\":200") && end.contains("forwarded"), String.join("\n", window));
    }

    @Test void orphanUrlComesFromDispatchAttributes() throws Exception {
        assertOrphanUrl(DispatcherType.ERROR, "javax.servlet.error.request_uri", "/orphan-error", null,
                "http://h:8080/orphan-error\"");
        assertOrphanUrl(DispatcherType.FORWARD, "javax.servlet.forward.request_uri", "/orphan-forward", "a=1",
                "http://h:8080/orphan-forward?a=1\"");
    }

    private void assertOrphanUrl(DispatcherType type, String uriAttribute, String uri, String query, String expected) throws Exception {
        java.util.Map<String, Object> attributes = new java.util.HashMap<String, Object>();
        attributes.put(uriAttribute, uri);
        if (query != null) attributes.put("javax.servlet.forward.query_string", query);
        Object request = Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {HttpServletRequest.class}, (proxy, method, args) -> {
            switch (method.getName()) {
                case "getDispatcherType": return type;
                case "getRequestURL": return new StringBuffer("http://h:8080/error-dispatch-target");
                case "getQueryString": return "dispatch-target-query";
                case "getMethod": return "GET";
                case "getAttribute": return attributes.get(args[0]);
                case "setAttribute": attributes.put((String) args[0], args[1]); return null;
                default: return null;
            }
        });
        ServletSupport.State state = ServletSupport.start(request, null);
        assertNotNull(state, type.name());
        try { ServletSupport.finish(state, null); } finally { ExchangeContext.popInbound(); }
        assertEquals(state.id, attributes.get(ServletSupport.MARKER), "marker set");
        assertNull(ServletSupport.start(request, null), "second " + type + " dispatch skipped once marked");
        List<String> lines = collector.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + state.id + "\""), 5000);
        String start = "";
        for (String line : lines) if (line.contains("\"type\":\"start\"") && line.contains("\"x\":\"" + state.id + "\"")) start = line;
        assertTrue(start.contains("\"url\":\"" + expected), String.join("\n", lines));
    }

    @Test void markedRequestsSkipEveryRedispatch() throws Exception {
        for (DispatcherType type : DispatcherType.values()) {
            if (type == DispatcherType.REQUEST) continue;
            Object request = request(type, "already-recorded");
            assertNull(ServletSupport.start(request, null), type.name());
            assertNull(ExchangeContext.currentInbound(), type.name());
            assertNull(ServletSupport.start(HiddenRequests.wrap((HttpServletRequest) request, type), null), "non-public wrapper " + type);
            assertNull(ExchangeContext.currentInbound(), "non-public wrapper " + type);
        }
    }

    @Test void unmarkedAsyncAndIncludeAreNotRecorded() throws Exception {
        for (DispatcherType type : new DispatcherType[] {DispatcherType.ASYNC, DispatcherType.INCLUDE}) {
            Object request = request(type, null);
            assertNull(ServletSupport.start(request, null), type.name());
            assertNull(ServletSupport.start(HiddenRequests.wrap((HttpServletRequest) request, type), null), "non-public wrapper " + type);
            assertNull(ExchangeContext.currentInbound(), type.name());
        }
    }

    private Object request(DispatcherType type, String marker) {
        return Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {HttpServletRequest.class}, (proxy, method, args) -> {
            if ("getDispatcherType".equals(method.getName())) return type;
            if ("getAttribute".equals(method.getName()) && ServletSupport.MARKER.equals(args[0])) return marker;
            return null;
        });
    }

    /** Lines from the target request's start through a following marker POST's end, so late phantoms are seen. */
    private static List<String> exchangeWindow(String path, String marker) throws Exception {
        List<String> window = new ArrayList<String>(collector.awaitLines(line -> line.contains("\"type\":\"start\"") && line.contains(path), 5000));
        String id = id(window.get(window.size() - 1));
        window.addAll(collector.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\""), 5000));
        HttpURLConnection connection = (HttpURLConnection) new URL("http://localhost:" + port + "/echo").openConnection();
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.getOutputStream().write(("\"" + marker + "\"").getBytes(StandardCharsets.UTF_8));
        read(connection.getInputStream());
        window.addAll(collector.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains(marker), 5000));
        return window;
    }

    private static List<String> starts(List<String> window) {
        List<String> result = new ArrayList<String>();
        for (String line : window)
            if (line.contains("\"type\":\"start\"") && line.contains("\"direction\":\"inbound\"") && !line.contains("\"method\":\"POST\""))
                result.add(line);
        return result;
    }

    private static String endFor(List<String> window, String start) {
        String id = id(start);
        for (String line : window) if (line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\"")) return line;
        return "";
    }

    private static String id(String line) {
        Matcher matcher = ID.matcher(line);
        assertTrue(matcher.find(), line);
        return matcher.group(1);
    }

    private static byte[] read(InputStream stream) throws java.io.IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[1024];
        int count;
        while ((count = stream.read(chunk)) != -1) bytes.write(chunk, 0, count);
        return bytes.toByteArray();
    }
}
