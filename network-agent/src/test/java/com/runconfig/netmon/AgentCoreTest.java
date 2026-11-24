package com.runconfig.netmon;

import static org.junit.jupiter.api.Assertions.*;
import org.junit.jupiter.api.Test;
import java.io.*;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.GZIPOutputStream;

class AgentCoreTest {
    @Test void argsAndJson() {
        AgentArgs args = AgentArgs.parse("port=1234,id=t,mask=0,unknown=ok");
        assertEquals(1234, args.port);
        assertFalse(args.mask);
        assertThrows(IllegalArgumentException.class, () -> AgentArgs.parse("garbage"));
        assertThrows(IllegalArgumentException.class, () -> AgentArgs.parse("id=t"));
        assertEquals("\"\\\"\\\\\\n\\u0000\\u2028😀\"", Json.stringify("\"\\\n\0\u2028😀"));
    }

    @Test void maskingAndRecorder() throws Exception {
        Masking.configure(true);
        for (String key : Arrays.asList("Authorization", "PROXY-AUTHORIZATION", "cookie", "set-cookie", "X-Api-Key", "x-auth-token")) {
            assertEquals("***", Masking.maskHeaders(Collections.singletonList(new String[] {key, "secret"})).get(0)[1]);
        }
        assertEquals("/a?token=***&x=1", Masking.maskUrl("/a?token=a&x=1"));
        assertEquals("password=***&x=1", Masking.maskFormBody("password=a&x=1"));
        try (ServerSocket listener = new ServerSocket(0)) {
            listener.setSoTimeout(2000);
            Sender sender = new Sender(listener.getLocalPort());
            Events.setSender(sender);
            sender.start();
            ExchangeContext.pushInbound("parent");
            String id = Recorder.startOutbound("url-connection", "GET", "/?token=x", Collections.singletonList(new String[] {"Authorization", "secret"}), null);
            ExchangeContext.popInbound();
            Recorder.end(id, 200, null, null, null, null, null);
            try (Socket socket = listener.accept(); BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))) {
                String start = reader.readLine();
                assertTrue(start.contains("\"parentId\":\"parent\""));
                assertTrue(start.contains("\"url\":\"/?token=***\""));
                assertTrue(start.contains("\"Authorization\",\"***\""));
                assertTrue(reader.readLine().contains("\"status\":200"));
            }
        }
    }

    @Test void bodyBoundaryCompressionAndSniff() throws Exception {
        BodyCapture cap = new BodyCapture();
        byte[] source = new byte[262145]; Arrays.fill(source, (byte) 'a');
        cap.write(source, 0, 262144);
        assertFalse(cap.toBody("text/plain", null).truncated);
        cap.write(source[262144]);
        Body body = cap.toBody("text/plain", null);
        assertEquals(262144, body.captured);
        assertEquals(262145, body.size);
        assertTrue(body.truncated);
        BodyCapture binary = new BodyCapture(); binary.write(new byte[] {0, 1, 2});
        assertEquals("binary", binary.toBody(null, null).skipped);
        BodyCapture latin = new BodyCapture(); latin.write(new byte[] {(byte) 0xe9});
        assertEquals("é", latin.toBody("text/plain; charset=ISO-8859-1", null).text);
        ByteArrayOutputStream packed = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(packed)) { gzip.write("hello".getBytes(StandardCharsets.UTF_8)); }
        BodyCapture compressed = new BodyCapture(); compressed.write(packed.toByteArray());
        assertEquals("hello", compressed.toBody("text/plain", "gzip").text);
        BodyCapture oversized = new BodyCapture(); oversized.write(new byte[262145]);
        assertEquals("compressed-truncated", oversized.toBody("text/plain", "gzip").skipped);
    }

    @Test void streamsPassThroughAndCompletionOnce() throws Exception {
        BodyCapture capture = new BodyCapture();
        ByteArrayOutputStream delegate = new ByteArrayOutputStream();
        int[] callbacks = {0};
        CapturingOutputStream output = new CapturingOutputStream(delegate, capture, () -> callbacks[0]++);
        output.write(new byte[] {65, 66}); output.flush();
        assertArrayEquals(new byte[] {65, 66}, delegate.toByteArray());
        output.close(); output.close();
        assertEquals(1, callbacks[0]);
        assertEquals("AB", capture.toBody("text/plain", null).text);
        BodyCapture readCapture = new BodyCapture();
        CapturingInputStream input = new CapturingInputStream(new ByteArrayInputStream(new byte[] {67}), readCapture, () -> callbacks[0]++);
        assertEquals(67, input.read()); assertEquals(-1, input.read()); input.close();
        assertEquals(2, callbacks[0]);
    }

    @Test void senderDoesNotBlockWithoutListener() throws Exception {
        int port;
        try (ServerSocket socket = new ServerSocket(0)) { port = socket.getLocalPort(); }
        Sender sender = new Sender(port);
        long start = System.nanoTime();
        for (int i = 0; i < 20000; i++) sender.offer("{}");
        assertTrue((System.nanoTime() - start) / 1000000 < 200);
        assertTrue(sender.dropped() >= 10000);
        sender.start();
    }
}
