package com.runconfig.netmon.it;

import java.time.Duration;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

@SpringBootApplication
@RestController
public class WebFluxApp {
    public static void main(String[] args) { SpringApplication.run(WebFluxApp.class, args); }

    @PostMapping(value = "/echo", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public Mono<String> echo(@RequestBody Mono<String> body) { return body; }

    @GetMapping("/outbound")
    public Mono<String> outbound(@RequestParam String target) {
        return WebClient.builder().codecs(configurer -> configurer.defaultCodecs().maxInMemorySize(512 * 1024))
                .build().get().uri(target).retrieve().bodyToMono(String.class);
    }

    @GetMapping(value = "/sse", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public Flux<String> sse() { return Flux.interval(Duration.ofMillis(50)).take(3).map(i -> "event-" + i); }

    @GetMapping(value = "/big", produces = MediaType.APPLICATION_JSON_VALUE)
    public String big() { return "{\"data\":\"" + "x".repeat(307189) + "\"}"; }
}
