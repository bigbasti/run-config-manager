package com.runconfig.netmon;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class SenderReconnectTest {
    @Test void reconnectSendsHelloBeforeResumingEvents() throws Exception {
        try (ServerSocket listener = new ServerSocket(0)) {
            listener.setSoTimeout(8000);
            Sender sender = new Sender(listener.getLocalPort(), "reconnect");
            sender.start();
            try (Socket first = listener.accept()) {
                first.setSoTimeout(3000);
                BufferedReader input = new BufferedReader(new InputStreamReader(first.getInputStream(), StandardCharsets.UTF_8));
                assertTrue(input.readLine().contains("\"type\":\"hello\""));
                first.setSoLinger(true, 0);
            }
            sender.offer("{\"type\":\"trigger\"}");
            try (Socket second = listener.accept()) {
                second.setSoTimeout(3000);
                BufferedReader input = new BufferedReader(new InputStreamReader(second.getInputStream(), StandardCharsets.UTF_8));
                sender.offer("{\"type\":\"start\",\"x\":\"after-reconnect\"}");
                String hello = input.readLine();
                assertTrue(hello.contains("\"type\":\"hello\""), hello);
                assertTrue(hello.contains("\"id\":\"reconnect\""), hello);
                assertEquals("{\"type\":\"start\",\"x\":\"after-reconnect\"}", input.readLine());
            }
        }
    }
}
