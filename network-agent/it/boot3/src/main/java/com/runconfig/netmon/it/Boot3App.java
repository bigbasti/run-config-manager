package com.runconfig.netmon.it;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.concurrent.TimeUnit;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@SpringBootApplication
@RestController
public class Boot3App {
    public static void main(String[] args) { SpringApplication.run(Boot3App.class, args); }

    /** Ends the REQUEST dispatch in a filter (like a security 401), so only the ERROR dispatch reaches a servlet. */
    @Bean
    public OncePerRequestFilter guardFilter() {
        return new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                    throws ServletException, java.io.IOException {
                if ("/guarded".equals(request.getRequestURI())) response.sendError(401);
                else chain.doFilter(request, response);
            }
        };
    }

    @PostMapping(value = "/echo", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String echo(@RequestBody String body) { return body; }

    @GetMapping("/outbound")
    public String outbound(@RequestParam String target) { return new RestTemplate().getForObject(URI.create(target), String.class); }

    @GetMapping(value = "/hello", produces = MediaType.TEXT_PLAIN_VALUE)
    public String hello() { return "hello"; }

    /**
     * Exactly one outbound call through a bare HttpURLConnection (no Spring client on top), so the e2e tests see
     * the agent's own url-connection record and its timeouts shape. Responds with the upstream status as text.
     */
    @GetMapping(value = "/outbound-direct", produces = MediaType.TEXT_PLAIN_VALUE)
    public String outboundDirect(@RequestParam(required = false) String target, HttpServletRequest request) throws java.io.IOException {
        String url = target != null ? target : "http://127.0.0.1:" + request.getLocalPort() + "/hello";
        HttpURLConnection connection = (HttpURLConnection) URI.create(url).toURL().openConnection();
        connection.setConnectTimeout(2000);
        connection.setReadTimeout(5000);
        try {
            int status = connection.getResponseCode();
            InputStream body = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (body != null) try (InputStream in = body) { in.readAllBytes(); }
            return Integer.toString(status);
        } finally {
            connection.disconnect();
        }
    }

    @GetMapping(value = "/sse", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter sse() {
        SseEmitter emitter = new SseEmitter(5000L);
        Thread worker = new Thread(() -> {
            try {
                for (int i = 0; i < 3; i++) {
                    emitter.send(SseEmitter.event().data("event-" + i));
                    TimeUnit.MILLISECONDS.sleep(50);
                }
                emitter.complete();
            } catch (Exception failure) { emitter.completeWithError(failure); }
        }, "it-sse");
        worker.setDaemon(true);
        worker.start();
        return emitter;
    }

    @GetMapping(value = "/big", produces = MediaType.APPLICATION_JSON_VALUE)
    public String big() { return "{\"data\":\"" + repeat('x', 307189) + "\"}"; }

    private static String repeat(char value, int count) {
        char[] chars = new char[count];
        java.util.Arrays.fill(chars, value);
        return new String(chars);
    }
}
