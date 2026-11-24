package com.runconfig.netmon.it;

import java.net.URI;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import javax.servlet.FilterChain;
import javax.servlet.ServletException;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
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
public class Boot2App {
    public static void main(String[] args) { SpringApplication.run(Boot2App.class, args); }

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
