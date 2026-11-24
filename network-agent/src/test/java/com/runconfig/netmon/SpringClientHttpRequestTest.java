package com.runconfig.netmon;

import com.runconfig.netmon.testutil.AgentTestHarness;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpHeaders;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestTemplate;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.core5.util.Timeout;
import static org.junit.jupiter.api.Assertions.*;

class SpringClientHttpRequestTest {
    @BeforeAll static void instrumentation() {
        net.bytebuddy.agent.ByteBuddyAgent.install();
        new ApacheHc5Instrumenter().apply(new SpringClientHttpRequestInstrumenter().apply(new net.bytebuddy.agent.builder.AgentBuilder.Default()
                .disableClassFormatChanges().with(net.bytebuddy.agent.builder.AgentBuilder.RedefinitionStrategy.RETRANSFORMATION)
                .ignore(net.bytebuddy.matcher.ElementMatchers.nameStartsWith("com.runconfig.netmon."))))
                .installOn(net.bytebuddy.agent.ByteBuddyAgent.getInstrumentation());
    }

    @Test void capturesRestTemplateResponseAndMasksHeaders() throws Exception {
        try (AgentTestHarness harness = new AgentTestHarness()) {
            Sender sender = new Sender(harness.port()); Events.setSender(sender); sender.start();
            String url = harness.serve(200, 0, "{\"ok\":true}".getBytes(StandardCharsets.UTF_8));
            HttpHeaders headers = new HttpHeaders(); headers.set("Authorization", "Bearer secret");
            String result = new RestTemplate().exchange(url, HttpMethod.GET, new HttpEntity<Void>(headers), String.class).getBody();
            assertEquals(0, ExchangeContext.outboundDepth());
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertEquals("{\"ok\":true}", result);
            assertEquals(1, count(lines, "\"client\":\"spring-http-client\""));
            assertTrue(join(lines).contains("\"Authorization\",\"***\""));
            assertTrue(join(lines).contains("\\\"ok\\\":true"));
        }
    }

    @Test void requestReflectionWorksForPackagePrivateImplementation() throws Exception {
        Object request = new org.springframework.http.client.SimpleClientHttpRequestFactory()
                .createRequest(java.net.URI.create("http://127.0.0.1/"), HttpMethod.GET);
        assertEquals("GET", String.valueOf(SpringClientHttpRequestInstrumenter.call(request, "getMethod")));
        assertEquals("http://127.0.0.1/", String.valueOf(SpringClientHttpRequestInstrumenter.call(request, "getURI")));
    }

    @Test void preservesServerErrorForCaller() throws Exception {
        try (AgentTestHarness harness = new AgentTestHarness()) {
            Sender sender = new Sender(harness.port()); Events.setSender(sender); sender.start();
            String url = harness.serve(500, 0, "failure".getBytes(StandardCharsets.UTF_8));
            assertThrows(HttpServerErrorException.class, () -> new RestTemplate().getForObject(url, String.class));
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertTrue(join(lines).contains("\"status\":500"));
        }
    }

    @Test void capturesBufferedPostBody() throws Exception {
        try (AgentTestHarness harness = new AgentTestHarness()) {
            Sender sender = new Sender(harness.port()); Events.setSender(sender); sender.start();
            String url = harness.serve(200, 0, null);
            HttpHeaders headers = new HttpHeaders(); headers.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
            String payload = "{\"password\":\"not-rewritten\"}";
            assertEquals(payload, new RestTemplate().postForObject(url, new HttpEntity<String>(payload, headers), String.class));
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertTrue(join(lines).contains("\\\"password\\\":\\\"not-rewritten\\\""));
            assertEquals(1, count(lines, "\"client\":\"spring-http-client\""));
        }
    }

    @Test void restTemplateOverApacheHc5MergesTimeoutsWithoutDuplicate() throws Exception {
        try (AgentTestHarness harness = new AgentTestHarness();
                org.apache.hc.client5.http.impl.classic.CloseableHttpClient client = HttpClients.custom()
                        .setDefaultRequestConfig(RequestConfig.custom().setConnectTimeout(Timeout.ofMilliseconds(321))
                                .setResponseTimeout(Timeout.ofMilliseconds(654)).build()).build()) {
            Sender sender = new Sender(harness.port()); Events.setSender(sender); sender.start();
            String url = harness.serve(200, 0, "ok".getBytes(StandardCharsets.UTF_8));
            RestTemplate template = new RestTemplate(new HttpComponentsClientHttpRequestFactory(client));
            assertEquals("ok", template.getForObject(url, String.class));
            List<String> lines = harness.awaitLines(line -> line.contains("\"type\":\"end\""), 5000);
            assertEquals(1, count(lines, "\"type\":\"start\""));
            assertTrue(join(lines).contains("\"client\":\"spring-http-client\""));
            assertTrue(join(lines).contains("\"connectMs\":321"), join(lines));
            assertTrue(join(lines).contains("\"readMs\":654"), join(lines));
        }
    }

    private static long count(List<String> lines, String token) { return lines.stream().filter(s -> s.contains(token)).count(); }
    private static String join(List<String> lines) { return String.join("\n", lines); }
}
