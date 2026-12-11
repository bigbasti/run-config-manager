package com.runconfig.netmon;

import com.runconfig.netmon.testutil.AgentTestHarness;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.URI;
import java.net.URL;
import java.io.ByteArrayInputStream;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.apache.http.entity.InputStreamEntity;
import org.apache.http.client.methods.HttpPost;
import okhttp3.Callback;
import okhttp3.Response;
import org.apache.http.impl.client.HttpClients;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

final class OutboundClientsTest {
    private static AgentTestHarness harness;
    private static String nextEnd(String url) throws Exception {
        String start = harness.history().stream().filter(line -> line.contains("\"type\":\"start\"") && line.contains(url))
                .reduce((first, last) -> last).orElseGet(() -> {
                    try { return harness.awaitLines(line -> line.contains("\"type\":\"start\"") && line.contains(url), 5000)
                .stream().filter(line -> line.contains("\"type\":\"start\"") && line.contains(url))
                .reduce((first, last) -> last).orElseThrow(AssertionError::new); }
                    catch (Exception error) { throw new RuntimeException(error); }
                });
        String id = start.split("\"x\":\"")[1].split("\"")[0];
        return harness.history().stream().filter(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\""))
                .findFirst().orElseGet(() -> {
                    try { return harness.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\""), 5000)
                .stream().filter(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\""))
                .findFirst().orElseThrow(AssertionError::new); }
                    catch (Exception error) { throw new RuntimeException(error); }
                });
    }

    @BeforeAll static void install() throws Exception {
        harness = new AgentTestHarness();
        harness.installAgent();
        harness.awaitLines(line -> line.contains("\"type\":\"hello\""), 10000);
    }

    @Test void urlConnectionCapturesJsonResponse() throws Exception {
        String url = harness.serve(200, 0, "{\"ok\":true}".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestProperty("Authorization", "Bearer x");
        byte[] response;
        try (InputStream input = connection.getInputStream()) { response = readAll(input); }
        List<String> events;
        try { events = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000); }
        catch (Exception failure) { fail("events=" + harness.history(), failure); return; }
        assertEquals("{\"ok\":true}", new String(response, StandardCharsets.UTF_8));
        assertTrue(events.toString().contains("\"client\":\"url-connection\""), events.toString());
        assertTrue(events.toString().contains("\"status\":200"), events.toString());
        assertTrue(events.toString().contains("\"text\":\"{\\\"ok\\\":true}\""), events.toString());
        assertFalse(events.toString().contains("Bearer x"), events.toString());
    }

    @Test void jdkHttpClientCapturesSyncAndAsync() throws Exception {
        String url = harness.serve(200, 0, "{\"jdk\":1}".getBytes(StandardCharsets.UTF_8));
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofMillis(900)).build();
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).build();
        assertEquals(200, client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode());
        List<String> first;
        try { first = harness.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains("\"status\":200"), 5000); }
        catch (Exception failure) { fail("events=" + harness.history(), failure); return; }
        assertTrue(harness.history().toString().contains("\"client\":\"jdk-httpclient\""), first.toString());
        assertEquals(200, client.sendAsync(request, HttpResponse.BodyHandlers.ofString()).get(5, TimeUnit.SECONDS).statusCode());
        List<String> second = harness.awaitLines(line -> line.contains("\"type\":\"end\"") && line.contains("\"status\":200"), 5000);
        assertTrue(second.toString().contains("\"status\":200"), second.toString());
    }

    @Test void jdkHttpClientMasksAuthorization() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).header("Authorization", "Bearer private").build();
        assertEquals(200, HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString()).statusCode());
        String event = nextEnd(url);
        assertTrue(harness.history().toString().contains("\"Authorization\",\"***\""), event);
        assertFalse(harness.history().toString().contains("Bearer private"), event);
    }

    @Test void closedCollectorPortDoesNotDelayHttpCalls() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        int closedPort;
        try (ServerSocket socket = new ServerSocket(0)) { closedPort = socket.getLocalPort(); }
        Sender disconnected = new Sender(closedPort);
        disconnected.start();
        disconnected.offer("{\"type\":\"hello\"}");
        long start = System.nanoTime();
        long baseline = medianGetMillis(url, 20);
        long monitored = medianGetMillis(url, 20);
        long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        assertTrue(monitored - baseline < 50, "median overhead=" + (monitored - baseline));
        assertTrue(elapsed < 1000, "20 calls took " + elapsed + "ms");
    }

    private static long medianGetMillis(String url, int count) throws Exception {
        long[] durations = new long[count];
        for (int i = 0; i < count; i++) {
            long start = System.nanoTime();
            HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
            try (InputStream input = connection.getInputStream()) { readAll(input); }
            durations[i] = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        }
        Arrays.sort(durations);
        return durations[count / 2];
    }

    @Test void apacheHc4CapturesResponse() throws Exception {
        String url = harness.serve(200, 0, "{\"hc4\":1}".getBytes(StandardCharsets.UTF_8));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(new org.apache.http.client.methods.HttpGet(url))) {
            assertEquals(200, response.getStatusLine().getStatusCode());
            assertEquals("{\"hc4\":1}", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        List<String> events = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
        assertTrue(harness.history().toString().contains("\"client\":\"apache-hc4\""), events.toString());
    }

    @Test void apacheHc5CapturesResponse() throws Exception {
        String url = harness.serve(200, 0, "{\"hc5\":1}".getBytes(StandardCharsets.UTF_8));
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault();
                org.apache.hc.client5.http.impl.classic.CloseableHttpResponse response = client.execute(new org.apache.hc.client5.http.classic.methods.HttpGet(url))) {
            assertEquals(200, response.getCode());
            assertEquals("{\"hc5\":1}", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        List<String> events = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
        assertTrue(harness.history().toString().contains("\"client\":\"apache-hc5\""), events.toString());
    }

    @Test void okHttpCapturesResponse() throws Exception {
        String url = harness.serve(200, 0, "{\"okhttp\":1}".getBytes(StandardCharsets.UTF_8));
        OkHttpClient client = new OkHttpClient();
        okhttp3.Call call = client.newCall(new Request.Builder().url(url).build());
        try (okhttp3.Response response = call.execute()) {
            assertEquals(200, response.code());
            assertEquals("{\"okhttp\":1}", response.body().string());
        }
        List<String> events = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
        assertTrue(harness.history().toString().contains("\"client\":\"okhttp\""), events.toString());
    }

    /**
     * Review of l0ng-ai/openidea-plugins#657: the agent must not read an OkHttp response body ahead of
     * the application. A server sends the headers and one SSE event, then keeps the stream open until
     * the test releases it: execute() and the first event must be available before the stream ends,
     * and the body is still recorded once the application has read it to the end.
     */
    @Test void okHttpStreamingResponseIsNotReadAhead() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        ServerSocket server = new ServerSocket(0, 50, java.net.InetAddress.getLoopbackAddress());
        Thread serving = new Thread(() -> {
            try (java.net.Socket socket = server.accept()) {
                java.io.BufferedReader in = new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                String line;
                while ((line = in.readLine()) != null && !line.isEmpty()) { }
                java.io.OutputStream out = socket.getOutputStream();
                String first = "data: hello\n\n";
                out.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n"
                        + Integer.toHexString(first.length()) + "\r\n" + first + "\r\n").getBytes(StandardCharsets.US_ASCII));
                out.flush();
                release.await(10, TimeUnit.SECONDS);
                String last = "data: bye\n\n";
                out.write((Integer.toHexString(last.length()) + "\r\n" + last + "\r\n0\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                out.flush();
            } catch (Exception ignored) {
            } finally {
                try { server.close(); } catch (java.io.IOException ignored) { }
            }
        });
        serving.start();
        String url = "http://127.0.0.1:" + server.getLocalPort() + "/events";
        OkHttpClient client = new OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build();
        long t0 = System.nanoTime();
        try (okhttp3.Response response = client.newCall(new Request.Builder().url(url).build()).execute()) {
            long executeMs = (System.nanoTime() - t0) / 1_000_000;
            assertTrue(executeMs < 1500, "execute() waited for the stream: " + executeMs + " ms");
            okio.BufferedSource source = response.body().source();
            assertEquals("data: hello", source.readUtf8LineStrict());
            long firstEventMs = (System.nanoTime() - t0) / 1_000_000;
            assertTrue(firstEventMs < 1500, "the first event waited for the stream: " + firstEventMs + " ms");
            assertEquals(1, release.getCount(), "the stream is still open");
            // Status and headers are recorded right away; the body only once it is read.
            String end = nextEnd(url);
            assertTrue(end.contains("\"status\":200"), end);
            release.countDown();
            assertEquals("", source.readUtf8LineStrict());
            assertEquals("data: bye", source.readUtf8LineStrict());
            source.readUtf8();
        }
        serving.join(5000);
        String id = startsFor(url).get(0).split("\"x\":\"")[1].split("\"")[0];
        List<String> bodies = harness.awaitLines(line -> line.contains("\"type\":\"body\"") && line.contains("\"x\":\"" + id + "\""), 5000);
        String body = bodies.stream().filter(line -> line.contains("\"x\":\"" + id + "\"")).findFirst().orElseThrow(AssertionError::new);
        assertTrue(body.contains("\"which\":\"response\"") && body.contains("data: hello\\n\\ndata: bye"), body);
    }

    /** The body an application reads in full is recorded as before (after the end event). */
    @Test void okHttpRecordsTheBodyTheApplicationReads() throws Exception {
        String url = harness.serve(200, 0, "{\"teed\":true}".getBytes(StandardCharsets.UTF_8));
        try (okhttp3.Response response = new OkHttpClient().newCall(new Request.Builder().url(url).build()).execute()) {
            assertEquals("{\"teed\":true}", response.body().string());
        }
        nextEnd(url);
        String id = startsFor(url).get(0).split("\"x\":\"")[1].split("\"")[0];
        String body = harness.awaitLines(line -> line.contains("\"type\":\"body\"") && line.contains("\"x\":\"" + id + "\""), 5000)
                .stream().filter(line -> line.contains("\"x\":\"" + id + "\"")).findFirst().orElseThrow(AssertionError::new);
        assertTrue(body.contains("\"text\":\"{\\\"teed\\\":true}\""), body);
    }

    @Test void urlConnectionReportsReadTimeout() throws Exception {
        String url = harness.serve(200, 2000, "late".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setReadTimeout(200);
        assertThrows(java.net.SocketTimeoutException.class, connection::getInputStream);
        String event = nextEnd(url);
        assertTrue(event.contains("SocketTimeoutException"), event);
        assertTrue(harness.history().toString().contains("\"readMs\":200"), event);
    }

    @Test void urlConnectionTruncatesCaptureWithoutTruncatingClient() throws Exception {
        byte[] body = new byte[307200]; Arrays.fill(body, (byte) 'a');
        String url = harness.serve(200, 0, body);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        byte[] received;
        try (InputStream input = connection.getInputStream()) { received = readAll(input); }
        assertArrayEquals(body, received);
        String event = nextEnd(url);
        assertTrue(event.contains("\"size\":307200,\"captured\":262144,\"truncated\":true"));
    }

    @Test void apacheHc4PreservesNonRepeatableEntity() throws Exception {
        String url = harness.serve(200, 0, null);
        byte[] payload = "single-use-body".getBytes(StandardCharsets.UTF_8);
        HttpPost post = new HttpPost(url);
        post.setEntity(new InputStreamEntity(new ByteArrayInputStream(payload), payload.length));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(post)) {
            assertArrayEquals(payload, readAll(response.getEntity().getContent()));
        }
        String event = nextEnd(url);
        assertTrue(event.contains("\"skipped\":\"unsupported\""), event);
    }

    @Test void okHttpAsyncCompletesAndMasksAuthorization() throws Exception {
        String url = harness.serve(200, 0, "async".getBytes(StandardCharsets.UTF_8));
        CountDownLatch done = new CountDownLatch(1);
        new OkHttpClient().newCall(new Request.Builder().url(url).header("Authorization", "Bearer private").build())
                .enqueue(new Callback() {
                    public void onFailure(okhttp3.Call call, java.io.IOException error) { done.countDown(); }
                    public void onResponse(okhttp3.Call call, Response response) throws java.io.IOException {
                        try (Response value = response) { assertEquals("async", value.body().string()); }
                        finally { done.countDown(); }
                    }
                });
        assertTrue(done.await(5, TimeUnit.SECONDS));
        String event;
        try { event = nextEnd(url); }
        catch (Exception failure) { fail("events=" + harness.history(), failure); return; }
        assertTrue(harness.history().toString().contains("\"client\":\"okhttp\""), event);
        assertFalse(harness.history().toString().contains("Bearer private"), event);
    }

    private static final String ALL_NULL_TIMEOUTS =
            "\"timeouts\":{\"connectMs\":null,\"readMs\":null,\"writeMs\":null,\"callMs\":null,\"connectionRequestMs\":null}";

    private static List<String> startsFor(String url) {
        return harness.history().stream().filter(line -> line.contains("\"type\":\"start\"") && line.contains("\"url\":\"" + url + "\""))
                .collect(Collectors.toList());
    }

    private static List<String> endsFor(String id) {
        return harness.history().stream().filter(line -> line.contains("\"type\":\"end\"") && line.contains("\"x\":\"" + id + "\""))
                .collect(Collectors.toList());
    }

    private static String idOf(String line) { return line.split("\"x\":\"")[1].split("\"")[0]; }

    /** Events are FIFO: once a later call's end is read, every line emitted for earlier calls has been read too. */
    private static void flush() throws Exception {
        String url = harness.serve(200, 0, "sentinel".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try (InputStream input = connection.getInputStream()) { readAll(input); }
        nextEnd(url);
    }

    @Test void urlConnectionTimeoutsCarryAllFiveKeys() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(700);
        connection.setReadTimeout(900);
        try (InputStream input = connection.getInputStream()) { readAll(input); }
        nextEnd(url);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("\"timeouts\":{\"connectMs\":700,\"readMs\":900,\"writeMs\":null,\"callMs\":null,\"connectionRequestMs\":null}"), start);
    }

    @Test void apacheHc4WithoutRequestConfigSendsFiveNullTimeouts() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(new org.apache.http.client.methods.HttpGet(url))) {
            readAll(response.getEntity().getContent());
        }
        nextEnd(url);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("\"client\":\"apache-hc4\""), start);
        assertTrue(start.contains(ALL_NULL_TIMEOUTS), start);
    }

    @Test void apacheHc4TimeoutsFromRequestConfig() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        org.apache.http.client.methods.HttpGet get = new org.apache.http.client.methods.HttpGet(url);
        get.setConfig(org.apache.http.client.config.RequestConfig.custom()
                .setConnectTimeout(1100).setSocketTimeout(2200).setConnectionRequestTimeout(330).build());
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(get)) {
            readAll(response.getEntity().getContent());
        }
        nextEnd(url);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("\"timeouts\":{\"connectMs\":1100,\"readMs\":2200,\"writeMs\":null,\"callMs\":null,\"connectionRequestMs\":330}"), start);
    }

    @Test void apacheHc4PostCapturesRepeatableEntityAndMasksAuthorization() throws Exception {
        String url = harness.serve(200, 0, null);
        HttpPost post = new HttpPost(url);
        post.setHeader("Authorization", "Bearer hc4-secret");
        post.setEntity(new org.apache.http.entity.StringEntity("{\"hc4\":\"post\"}", org.apache.http.entity.ContentType.APPLICATION_JSON));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(post)) {
            assertEquals("{\"hc4\":\"post\"}", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        String event = nextEnd(url);
        assertTrue(event.contains("\"requestBody\":{\"contentType\":\"application/json; charset=UTF-8\",\"size\":14,\"captured\":14"), event);
        assertTrue(event.contains("\"text\":\"{\\\"hc4\\\":\\\"post\\\"}\""), event);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("[\"Authorization\",\"***\"]"), start);
        assertFalse(harness.history().toString().contains("hc4-secret"));
    }

    @Test void apacheHc5PostCapturesRepeatableEntityAndMasksAuthorization() throws Exception {
        String url = harness.serve(200, 0, null);
        org.apache.hc.client5.http.classic.methods.HttpPost post = new org.apache.hc.client5.http.classic.methods.HttpPost(url);
        post.setHeader("Authorization", "Bearer hc5-secret");
        post.setEntity(new org.apache.hc.core5.http.io.entity.StringEntity("{\"hc5\":\"post\"}",
                org.apache.hc.core5.http.ContentType.APPLICATION_JSON));
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault();
                org.apache.hc.client5.http.impl.classic.CloseableHttpResponse response = client.execute(post)) {
            assertEquals("{\"hc5\":\"post\"}", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        String event = nextEnd(url);
        assertTrue(event.contains("\"text\":\"{\\\"hc5\\\":\\\"post\\\"}\""), event);
        assertTrue(event.contains("\"size\":14,\"captured\":14"), event);
        String start = startsFor(url).get(startsFor(url).size() - 1);
        assertTrue(start.contains("\"client\":\"apache-hc5\""), start);
        assertTrue(start.contains("[\"Authorization\",\"***\"]"), start);
        assertTrue(start.contains(ALL_NULL_TIMEOUTS), start);
        assertFalse(harness.history().toString().contains("hc5-secret"));
    }

    @Test void okHttpSyncMasksAuthorization() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        try (okhttp3.Response response = new OkHttpClient().newCall(new Request.Builder().url(url)
                .header("Authorization", "Bearer ok-secret").build()).execute()) {
            assertEquals("ok", response.body().string());
        }
        nextEnd(url);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("[\"Authorization\",\"***\"]"), start);
        assertTrue(start.contains("\"connectionRequestMs\":null}"), start);
        assertFalse(harness.history().toString().contains("ok-secret"));
    }

    @Test void urlConnectionPostCapturesRequestBody() throws Exception {
        String url = harness.serve(201, 0, null);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        try (java.io.OutputStream output = connection.getOutputStream()) { output.write("{\"posted\":1}".getBytes(StandardCharsets.UTF_8)); }
        assertEquals(201, connection.getResponseCode());
        try (InputStream input = connection.getInputStream()) {
            assertEquals("{\"posted\":1}", new String(readAll(input), StandardCharsets.UTF_8));
        }
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":201"), event);
        assertTrue(event.contains("\"requestBody\":{\"contentType\":\"application/json\",\"size\":12,\"captured\":12,\"truncated\":false,\"encoding\":\"utf8\",\"text\":\"{\\\"posted\\\":1}\""), event);
        assertTrue(event.contains("\"responseBody\":{\"contentType\":\"application/json\""), event);
        assertTrue(startsFor(url).get(0).contains("\"method\":\"POST\""));
    }

    @Test void urlConnectionOpenedUnderOuterClientStaysSilentWhenReadLater() throws Exception {
        // RestTemplate's SimpleClientHttpRequest connects inside its execute() (depth held) but the caller reads
        // the body afterwards, when the depth is already back to 0: that read must not start a second row.
        String url = harness.serve(200, 0, "outer".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        assertTrue(ExchangeContext.enterOutbound());
        try { assertEquals(200, connection.getResponseCode()); }
        finally { ExchangeContext.exitOutbound(); }
        try (InputStream input = connection.getInputStream()) {
            assertEquals("outer", new String(readAll(input), StandardCharsets.UTF_8));
        }
        flush();
        assertEquals(0, startsFor(url).size(), harness.history().toString());
    }

    private static javax.net.ssl.SSLContext tlsContext(java.nio.file.Path keystore, boolean server) throws Exception {
        javax.net.ssl.SSLContext context = javax.net.ssl.SSLContext.getInstance("TLS");
        if (server) {
            java.security.KeyStore store = java.security.KeyStore.getInstance("PKCS12");
            try (InputStream in = java.nio.file.Files.newInputStream(keystore)) { store.load(in, "changeit".toCharArray()); }
            javax.net.ssl.KeyManagerFactory keys = javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm());
            keys.init(store, "changeit".toCharArray());
            context.init(keys.getKeyManagers(), null, null);
        } else {
            // Trust-all is fine here: the server is a throwaway self-signed loopback listener created by this test.
            context.init(null, new javax.net.ssl.TrustManager[] { new javax.net.ssl.X509TrustManager() {
                public void checkClientTrusted(java.security.cert.X509Certificate[] chain, String type) { }
                public void checkServerTrusted(java.security.cert.X509Certificate[] chain, String type) { }
                public java.security.cert.X509Certificate[] getAcceptedIssuers() { return new java.security.cert.X509Certificate[0]; }
            } }, null);
        }
        return context;
    }

    /** Throwaway self-signed loopback HTTPS server (keytool-generated key) plus a client socket factory trusting it. */
    private static final class Tls implements AutoCloseable {
        final com.sun.net.httpserver.HttpsServer server;
        final javax.net.ssl.SSLSocketFactory client;
        final String base;
        Tls() throws Exception {
            java.nio.file.Path keystore = java.nio.file.Files.createTempDirectory("rcm-netmon-tls").resolve("server.p12");
            Process keytool = new ProcessBuilder(java.nio.file.Paths.get(System.getProperty("java.home"), "bin", "keytool").toString(),
                    "-genkeypair", "-alias", "test", "-keyalg", "RSA", "-keysize", "2048", "-validity", "2",
                    "-dname", "CN=localhost", "-ext", "san=ip:127.0.0.1", "-storetype", "PKCS12",
                    "-keystore", keystore.toString(), "-storepass", "changeit", "-keypass", "changeit")
                    .redirectErrorStream(true).start();
            String keytoolOutput = new String(readAll(keytool.getInputStream()), StandardCharsets.UTF_8);
            assertTrue(keytool.waitFor(60, TimeUnit.SECONDS) && keytool.exitValue() == 0, keytoolOutput);
            server = com.sun.net.httpserver.HttpsServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
            server.setHttpsConfigurator(new com.sun.net.httpserver.HttpsConfigurator(tlsContext(keystore, true)));
            server.createContext("/", exchange -> {
                try {
                    byte[] request = readAll(exchange.getRequestBody());
                    byte[] body = request.length == 0 ? "{\"tls\":true}".getBytes(StandardCharsets.UTF_8) : request;
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, body.length);
                    try (java.io.OutputStream out = exchange.getResponseBody()) { out.write(body); }
                } catch (Exception failure) { throw new java.io.IOException(failure); }
                finally { exchange.close(); }
            });
            server.start();
            client = tlsContext(keystore, false).getSocketFactory();
            base = "https://127.0.0.1:" + server.getAddress().getPort();
        }
        javax.net.ssl.HttpsURLConnection open(String url) throws Exception {
            javax.net.ssl.HttpsURLConnection connection = (javax.net.ssl.HttpsURLConnection) new URL(url).openConnection();
            connection.setSSLSocketFactory(client);
            connection.setHostnameVerifier((host, session) -> true);
            return connection;
        }
        public void close() { server.stop(0); }
    }

    /** Exactly one start (url-connection, carrying the given request header) and one 200 end per URL. */
    private static void assertOneUrlConnectionExchange(String url, String requestHeader) throws Exception {
        List<String> starts = startsFor(url);
        assertEquals(1, starts.size(), harness.history().toString());
        assertTrue(starts.get(0).contains("\"client\":\"url-connection\""), starts.get(0));
        if (requestHeader != null) assertTrue(starts.get(0).contains(requestHeader), starts.get(0));
        List<String> ends = endsFor(idOf(starts.get(0)));
        assertEquals(1, ends.size(), harness.history().toString());
        assertTrue(ends.get(0).contains("\"status\":200"), ends.get(0));
    }

    @Test void httpsUrlConnectionRecordsExactlyOneExchangeForGetAndPost() throws Exception {
        try (Tls tls = new Tls()) {
            String getUrl = tls.base + "/get";
            javax.net.ssl.HttpsURLConnection get = tls.open(getUrl);
            try (InputStream input = get.getInputStream()) {
                assertEquals("{\"tls\":true}", new String(readAll(input), StandardCharsets.UTF_8));
            }

            String postUrl = tls.base + "/post";
            javax.net.ssl.HttpsURLConnection post = tls.open(postUrl);
            post.setRequestMethod("POST");
            post.setDoOutput(true);
            post.setRequestProperty("Content-Type", "application/json");
            try (java.io.OutputStream output = post.getOutputStream()) { output.write("{\"sent\":1}".getBytes(StandardCharsets.UTF_8)); }
            try (InputStream input = post.getInputStream()) {
                assertEquals("{\"sent\":1}", new String(readAll(input), StandardCharsets.UTF_8));
            }

            nextEnd(getUrl);
            nextEnd(postUrl);
            flush();
            assertOneUrlConnectionExchange(getUrl, null);
            assertOneUrlConnectionExchange(postUrl, null);
            String postEnd = endsFor(idOf(startsFor(postUrl).get(0))).get(0);
            assertTrue(postEnd.contains("\"requestBody\":{\"contentType\":\"application/json\",\"size\":10,\"captured\":10"), postEnd);
            assertTrue(postEnd.contains("\"text\":\"{\\\"sent\\\":1}\""), postEnd);
        }
    }

    @Test void httpsHeaderGetterFirstThenReadRecordsExactlyOneExchange() throws Exception {
        try (Tls tls = new Tls()) {
            String headerUrl = tls.base + "/header-first";
            javax.net.ssl.HttpsURLConnection byHeader = tls.open(headerUrl);
            byHeader.setRequestProperty("X-Probe", "header-first");
            assertEquals("application/json", byHeader.getHeaderField("Content-Type"));
            try (InputStream input = byHeader.getInputStream()) {
                assertEquals("{\"tls\":true}", new String(readAll(input), StandardCharsets.UTF_8));
            }

            String lengthUrl = tls.base + "/length-first";
            javax.net.ssl.HttpsURLConnection byLength = tls.open(lengthUrl);
            byLength.setRequestProperty("X-Probe", "length-first");
            assertEquals(12, byLength.getContentLength());
            assertEquals("application/json", byLength.getContentType());
            try (InputStream input = byLength.getInputStream()) {
                assertEquals("{\"tls\":true}", new String(readAll(input), StandardCharsets.UTF_8));
            }

            nextEnd(headerUrl);
            nextEnd(lengthUrl);
            flush();
            // The start carries the request headers: it was recorded before the delegate connected.
            assertOneUrlConnectionExchange(headerUrl, "[\"X-Probe\",\"header-first\"]");
            assertOneUrlConnectionExchange(lengthUrl, "[\"X-Probe\",\"length-first\"]");
            String end = endsFor(idOf(startsFor(headerUrl).get(0))).get(0);
            assertTrue(end.contains("\"text\":\"{\\\"tls\\\":true}\""), end);
        }
    }

    @Test void httpHeaderGetterFirstThenReadRecordsExactlyOneExchange() throws Exception {
        String url = harness.serve(200, 0, "{\"plain\":1}".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestProperty("X-Probe", "plain-header-first");
        assertEquals("application/json", connection.getHeaderField("Content-Type"));
        assertEquals(11, connection.getContentLength());
        try (InputStream input = connection.getInputStream()) {
            assertEquals("{\"plain\":1}", new String(readAll(input), StandardCharsets.UTF_8));
        }
        nextEnd(url);
        flush();
        assertOneUrlConnectionExchange(url, "[\"X-Probe\",\"plain-header-first\"]");
    }

    @Test void urlConnectionImplicitPostIsRecordedAsPost() throws Exception {
        String url = harness.serve(200, 0, null);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setDoOutput(true);
        try (java.io.OutputStream output = connection.getOutputStream()) { output.write("implicit".getBytes(StandardCharsets.UTF_8)); }
        try (InputStream input = connection.getInputStream()) { assertEquals("implicit", new String(readAll(input), StandardCharsets.UTF_8)); }
        assertEquals("POST", connection.getRequestMethod());
        nextEnd(url);
        String start = startsFor(url).get(0);
        assertTrue(start.contains("\"method\":\"POST\""), start);
    }

    @Test void urlConnectionFormPostMasksSecretParams() throws Exception {
        String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        try (java.io.OutputStream output = connection.getOutputStream()) {
            output.write("password=hunter2&x=1".getBytes(StandardCharsets.UTF_8));
        }
        try (InputStream input = connection.getInputStream()) { readAll(input); }
        String event = nextEnd(url);
        assertTrue(event.contains("\"requestBody\":{\"contentType\":\"application/x-www-form-urlencoded\""), event);
        assertTrue(event.contains("\"text\":\"password=***&x=1\""), event);
        assertFalse(harness.history().toString().contains("hunter2"), harness.history().toString());
    }

    @Test void urlConnectionDecodesGzipJsonResponse() throws Exception {
        ByteArrayOutputStream compressed = new ByteArrayOutputStream();
        try (java.util.zip.GZIPOutputStream gzip = new java.util.zip.GZIPOutputStream(compressed)) {
            gzip.write("{\"gz\":true}".getBytes(StandardCharsets.UTF_8));
        }
        String url = harness.serve(200, 0, compressed.toByteArray(), "Content-Encoding", "gzip");
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        byte[] received;
        try (InputStream input = connection.getInputStream()) { received = readAll(input); }
        // The app still gets the raw gzip bytes; only the recorded copy is decoded.
        assertArrayEquals(compressed.toByteArray(), received);
        String event = nextEnd(url);
        assertTrue(event.contains("\"responseBody\":{\"contentType\":\"application/json\",\"size\":" + received.length), event);
        assertTrue(event.contains("\"encoding\":\"utf8\",\"text\":\"{\\\"gz\\\":true}\""), event);
    }

    @Test void urlConnection404ReadsErrorStream() throws Exception {
        String url = harness.serve(404, 0, "{\"missing\":true}".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        assertThrows(java.io.FileNotFoundException.class, connection::getInputStream);
        assertEquals(404, connection.getResponseCode());
        try (InputStream error = connection.getErrorStream()) {
            assertEquals("{\"missing\":true}", new String(readAll(error), StandardCharsets.UTF_8));
        }
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":404"), event);
        assertTrue(event.contains("\"error\":null"), event);
        assertTrue(event.contains("\"text\":\"{\\\"missing\\\":true}\""), event);
        flush();
        assertEquals(1, endsFor(idOf(event)).size(), harness.history().toString());
    }

    @Test void urlConnectionHeadEndsAtResponseCode() throws Exception {
        String url = harness.serve(200, 0, "ignored".getBytes(StandardCharsets.UTF_8));
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod("HEAD");
        assertEquals(200, connection.getResponseCode());
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":200"), event);
        connection.getInputStream().close();
        flush();
        assertEquals(1, endsFor(idOf(event)).size(), harness.history().toString());
    }

    @Test void urlConnection204EndsAtResponseCode() throws Exception {
        String url = harness.serve(204, 0, new byte[0]);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        assertEquals(204, connection.getResponseCode());
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":204"), event);
        flush();
        assertEquals(1, endsFor(idOf(event)).size(), harness.history().toString());
    }

    @Test void urlConnectionZeroContentLengthEndsOnceAtResponseCode() throws Exception {
        String url = harness.serve(200, 0, new byte[0]);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        assertEquals(200, connection.getResponseCode());
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":200"), event);
        // Reading the (empty) stream afterwards reaches EOF and closes it: that must not emit a second end.
        try (InputStream input = connection.getInputStream()) { assertEquals(0, readAll(input).length); }
        flush();
        assertEquals(1, endsFor(idOf(event)).size(), harness.history().toString());
    }

    @Test void jdkHttpClientSendRecordsExactlyOneStart() throws Exception {
        String url = harness.serve(200, 0, "once".getBytes(StandardCharsets.UTF_8));
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofMillis(800)).build();
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(3)).build();
        assertEquals("once", client.send(request, HttpResponse.BodyHandlers.ofString()).body());
        String event = nextEnd(url);
        assertTrue(event.contains("\"text\":\"once\""), event);
        flush();
        List<String> starts = startsFor(url);
        assertEquals(1, starts.size(), starts.toString());
        assertTrue(starts.get(0).contains("\"timeouts\":{\"connectMs\":800,\"readMs\":null,\"writeMs\":null,\"callMs\":3000,\"connectionRequestMs\":null}"), starts.get(0));
        assertEquals(1, endsFor(idOf(starts.get(0))).size());
        assertEquals(0, ExchangeContext.outboundDepth());
    }

    @Test void jdkHttpClientSendAsyncRecordsExactlyOneStart() throws Exception {
        String url = harness.serve(200, 0, "async-once".getBytes(StandardCharsets.UTF_8));
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).build();
        assertEquals("async-once", HttpClient.newHttpClient().sendAsync(request, HttpResponse.BodyHandlers.ofString())
                .get(5, TimeUnit.SECONDS).body());
        // The exit advice runs on this thread before the future completes elsewhere; depth must be back at 0.
        assertEquals(0, ExchangeContext.outboundDepth());
        String event = nextEnd(url);
        assertTrue(event.contains("\"status\":200"), event);
        flush();
        List<String> starts = startsFor(url);
        assertEquals(1, starts.size(), starts.toString());
        assertTrue(starts.get(0).contains("\"client\":\"jdk-httpclient\""), starts.get(0));
        assertEquals(1, endsFor(idOf(starts.get(0))).size());
    }

    @Test void jdkHttpClientInsideOuterClientIsSuppressed() throws Exception {
        String url = harness.serve(200, 0, "nested".getBytes(StandardCharsets.UTF_8));
        HttpRequest request = HttpRequest.newBuilder(URI.create(url)).build();
        assertTrue(ExchangeContext.enterOutbound());
        try { assertEquals("nested", HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString()).body()); }
        finally { ExchangeContext.exitOutbound(); }
        assertEquals(0, ExchangeContext.outboundDepth());
        flush();
        assertEquals(0, startsFor(url).size(), harness.history().toString());
    }

    private static void assertExactlyOneExchange(String url, String client) throws Exception {
        nextEnd(url);
        flush();
        List<String> starts = startsFor(url);
        assertEquals(1, starts.size(), starts.toString());
        assertTrue(starts.get(0).contains("\"client\":\"" + client + "\""), starts.get(0));
        assertEquals(1, endsFor(idOf(starts.get(0))).size(), harness.history().toString());
        assertEquals(0, ExchangeContext.outboundDepth());
    }

    @Test void apacheHc4PlainExecuteRecordsExactlyOneExchange() throws Exception {
        String url = harness.serve(200, 0, "hc4-plain".getBytes(StandardCharsets.UTF_8));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault();
                org.apache.http.client.methods.CloseableHttpResponse response = client.execute(new org.apache.http.client.methods.HttpGet(url))) {
            assertEquals("hc4-plain", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        assertExactlyOneExchange(url, "apache-hc4");
    }

    @Test void apacheHc4HandlerExecuteRecordsExactlyOneExchange() throws Exception {
        String url = harness.serve(200, 0, "hc4-handler".getBytes(StandardCharsets.UTF_8));
        try (org.apache.http.impl.client.CloseableHttpClient client = HttpClients.createDefault()) {
            String body = client.execute(new org.apache.http.client.methods.HttpGet(url),
                    response -> org.apache.http.util.EntityUtils.toString(response.getEntity()));
            assertEquals("hc4-handler", body);
        }
        assertExactlyOneExchange(url, "apache-hc4");
    }

    @SuppressWarnings("deprecation")
    @Test void apacheHc5PlainExecuteRecordsExactlyOneExchange() throws Exception {
        String url = harness.serve(200, 0, "hc5-plain".getBytes(StandardCharsets.UTF_8));
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault();
                org.apache.hc.client5.http.impl.classic.CloseableHttpResponse response = client.execute(new org.apache.hc.client5.http.classic.methods.HttpGet(url))) {
            assertEquals("hc5-plain", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        assertExactlyOneExchange(url, "apache-hc5");
    }

    @Test void apacheHc5HandlerExecuteRecordsExactlyOneExchange() throws Exception {
        String url = harness.serve(200, 0, "hc5-handler".getBytes(StandardCharsets.UTF_8));
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault()) {
            String body = client.execute(new org.apache.hc.client5.http.classic.methods.HttpGet(url),
                    response -> org.apache.hc.core5.http.io.entity.EntityUtils.toString(response.getEntity()));
            assertEquals("hc5-handler", body);
        }
        assertExactlyOneExchange(url, "apache-hc5");
    }

    @Test void apacheHc5ExecuteOpenRecordsExactlyOneExchange() throws Exception {
        // executeOpen delegates to doExecute; both are instrumented, only the outer one may record.
        String url = harness.serve(200, 0, "hc5-open".getBytes(StandardCharsets.UTF_8));
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault();
                org.apache.hc.core5.http.ClassicHttpResponse response = client.executeOpen(null, new org.apache.hc.client5.http.classic.methods.HttpGet(url), null)) {
            assertEquals("hc5-open", new String(readAll(response.getEntity().getContent()), StandardCharsets.UTF_8));
        }
        assertExactlyOneExchange(url, "apache-hc5");
    }

    @Test void apacheHc5TransportFailureKeepsDepthBalanced() throws Exception {
        int closedPort;
        try (ServerSocket socket = new ServerSocket(0)) { closedPort = socket.getLocalPort(); }
        String url = "http://127.0.0.1:" + closedPort + "/refused";
        try (org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = org.apache.hc.client5.http.impl.classic.HttpClients.createDefault()) {
            assertThrows(java.io.IOException.class, () -> client.execute(new org.apache.hc.client5.http.classic.methods.HttpGet(url),
                    response -> org.apache.hc.core5.http.io.entity.EntityUtils.toString(response.getEntity())));
        }
        assertEquals(0, ExchangeContext.outboundDepth());
        String event = nextEnd(url);
        assertTrue(event.contains("ConnectException") || event.contains("HttpHostConnectException"), event);
        flush();
        assertEquals(1, startsFor(url).size(), harness.history().toString());
    }

    private static byte[] readAll(InputStream input) throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return output.toByteArray();
    }
}
