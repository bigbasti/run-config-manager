package com.runconfig.netmon;

import com.runconfig.netmon.testutil.AgentTestHarness;
import net.bytebuddy.agent.ByteBuddyAgent;
import org.junit.jupiter.api.Test;
import org.springframework.context.support.GenericApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.ConfigurableEnvironment;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import static org.junit.jupiter.api.Assertions.*;

class ConfigSnapshotTest {
    @Test void capturesRootRefreshAndSkipsChildren() throws Exception {
        try (AgentTestHarness server = new AgentTestHarness()) {
            AgentMain.start("port=" + server.port() + ",id=test,mask=1", ByteBuddyAgent.install());
            List<String> startup = server.awaitLines(s -> s.contains("\"type\":\"config\""), 5000);
            assertTrue(startup.get(startup.size() - 1).contains("\"properties\":[]"));

            GenericApplicationContext root = new GenericApplicationContext();
            Map<String, Object> values = new LinkedHashMap<String, Object>();
            values.put("server.tomcat.connection-timeout", "20s");
            values.put("spring.http.client.read-timeout", "5s");
            values.put("spring.cloud.openfeign.client.config.default.proxy-password", "abc");
            values.put("my.secret.token", "forbidden");
            values.put("server.port", "8080");
            root.getEnvironment().getPropertySources().addFirst(new MapPropertySource("test", values));
            root.getEnvironment().getPropertySources().addFirst(new PropertySource<Object>("non-enumerable", new Object()) {
                @Override public Object getProperty(String name) {
                    if ("spring.http.clients.connect-timeout".equals(name)) return "2s";
                    if ("spring.http.clients.read-timeout".equals(name)) return "7s";
                    return null;
                }
            });
            root.refresh();
            String line = server.awaitLines(s -> s.contains("\"type\":\"config\""), 5000).get(0);
            assertTrue(line.contains("\"key\":\"server.tomcat.connection-timeout\",\"value\":\"20s\",\"source\":\"test\""));
            assertTrue(line.contains("\"key\":\"spring.http.client.read-timeout\",\"value\":\"5s\""));
            assertTrue(line.contains("\"key\":\"spring.http.clients.connect-timeout\",\"value\":\"2s\",\"source\":\"non-enumerable\""));
            assertTrue(line.contains("\"key\":\"spring.http.clients.read-timeout\",\"value\":\"7s\",\"source\":\"non-enumerable\""));
            assertTrue(line.contains("\"key\":\"spring.cloud.openfeign.client.config.default.proxy-password\",\"value\":\"***\""));
            assertFalse(line.contains("forbidden"));
            assertTrue(line.contains("\"springBootVersion\":null"));
            GenericApplicationContext child = new GenericApplicationContext(root);
            child.refresh();
            GenericApplicationContext broken = new BrokenEnvironmentContext();
            broken.refresh();
            GenericApplicationContext next = new GenericApplicationContext();
            next.getEnvironment().getPropertySources().addFirst(new MapPropertySource("next", java.util.Collections.<String, Object>singletonMap("server.port", "9000")));
            next.refresh();
            String replacement = server.awaitLines(s -> s.contains("\"type\":\"config\""), 5000).get(0);
            assertTrue(replacement.contains("\"serverPort\":\"9000\""));
            child.close(); root.close(); broken.close(); next.close();
        }
    }

    static final class BrokenEnvironmentContext extends GenericApplicationContext {
        @Override public ConfigurableEnvironment getEnvironment() {
            for (StackTraceElement frame : Thread.currentThread().getStackTrace()) {
                if (frame.getClassName().equals(ConfigSnapshot.class.getName())) throw new IllegalStateException("test");
            }
            return super.getEnvironment();
        }
    }
}
