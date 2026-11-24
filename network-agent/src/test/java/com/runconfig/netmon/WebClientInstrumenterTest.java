package com.runconfig.netmon;

import com.runconfig.netmon.testutil.AgentTestHarness;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.web.reactive.function.client.WebClient;
import static org.junit.jupiter.api.Assertions.*;

class WebClientInstrumenterTest {
    private static AgentTestHarness harness;
    @BeforeAll static void instrumentation() throws Exception {
        harness = new AgentTestHarness();
        harness.installAgent();
    }
    @AfterAll static void close() throws Exception { harness.close(); }

    @Test void capturesResponseWithoutConsumingBody() throws Exception {
        {
            String url = harness.serve(200, 0, "{\"ok\":true}".getBytes(StandardCharsets.UTF_8));
            String body = WebClient.builder().clientConnector(new JdkClientHttpConnector()).build()
                    .get().uri(url).retrieve().bodyToMono(String.class).block(Duration.ofSeconds(5));
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertEquals("{\"ok\":true}", body);
            assertTrue(String.join("\n", lines).contains("\"client\":\"webclient\""));
            assertTrue(String.join("\n", lines).contains("\"status\":200"));
            assertEquals(1, lines.stream().filter(line -> line.contains("\"type\":\"start\"")).count(), lines.toString());
        }
    }

    @Test void recordsCancellationWhenTimeoutElapses() throws Exception {
        {
            String url = harness.serve(200, 2000, "late".getBytes(StandardCharsets.UTF_8));
            assertThrows(RuntimeException.class, () -> WebClient.builder().clientConnector(new JdkClientHttpConnector())
                    .build().get().uri(url).retrieve().bodyToMono(String.class).timeout(Duration.ofMillis(200)).block());
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertTrue(String.join("\n", lines).contains("\"error\":\"cancelled\""));
        }
    }
}
