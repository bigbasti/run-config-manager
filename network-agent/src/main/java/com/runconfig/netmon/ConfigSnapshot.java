package com.runconfig.netmon;

import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.regex.Pattern;

/** Collects a bounded, redacted view without retaining application contexts. */
public final class ConfigSnapshot {
    // Boot 2.7: https://docs.spring.io/spring-boot/docs/2.7.18/reference/html/application-properties.html
    // Boot 3.5: https://docs.spring.io/spring-boot/3.5/appendix/application-properties/index.html
    // Cloud OpenFeign: https://docs.spring.io/spring-cloud-openfeign/reference/spring-cloud-openfeign.html
    // Legacy Feign: https://docs.spring.io/spring-cloud-openfeign/docs/3.1.9/reference/html/
    // Gateway: https://docs.spring.io/spring-cloud-gateway/reference/spring-cloud-gateway-server-webflux/http-timeouts-configuration.html
    private static final String[] KEYS = {
        "server.port", "server.tomcat.connection-timeout", "server.tomcat.keep-alive-timeout",
        "server.tomcat.threads.max", "server.tomcat.max-connections", "server.tomcat.accept-count",
        "server.jetty.connection-idle-timeout", "server.netty.connection-timeout", "server.netty.idle-timeout",
        "server.undertow.no-request-timeout", "spring.mvc.async.request-timeout",
        "spring.http.client.connect-timeout", "spring.http.client.read-timeout", "spring.http.client.factory",
        "spring.http.clients.connect-timeout", "spring.http.clients.read-timeout",
        "spring.cloud.openfeign.client.config.default.connect-timeout", "spring.cloud.openfeign.client.config.default.read-timeout",
        "spring.cloud.openfeign.client.config.default.connectTimeout", "spring.cloud.openfeign.client.config.default.readTimeout",
        "feign.client.config.default.connectTimeout", "feign.client.config.default.readTimeout",
        "spring.cloud.gateway.httpclient.connect-timeout", "spring.cloud.gateway.httpclient.response-timeout",
        "server.shutdown", "spring.lifecycle.timeout-per-shutdown-phase"
    };
    private static final String[] PREFIXES = {"server.", "spring.mvc.", "spring.webflux.", "spring.http.",
        "spring.cloud.openfeign.", "feign.", "spring.cloud.gateway.httpclient.", "resilience4j.",
        "spring.reactor.netty.", "spring.codec."};
    private static final String[] SYSTEM = {"http.proxyHost", "http.proxyPort", "https.proxyHost", "https.proxyPort",
        "http.nonProxyHosts", "sun.net.client.defaultConnectTimeout", "sun.net.client.defaultReadTimeout",
        "jdk.httpclient.connectionPoolSize", "jdk.httpclient.keepalive.timeout", "http.keepAlive", "http.maxConnections"};
    private static final String[] ENVIRONMENT = {"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"};
    private static final Pattern RELEVANT = Pattern.compile("(?i).*(timeout|keep-alive|max-connections|max-idle|pool|proxy).*");
    private static final Pattern SECRET = Pattern.compile("(?i).*(password|secret|token|credential|key)$");
    private static final Pattern USERINFO = Pattern.compile("(://)[^/@]*@");
    private static final Set<Object> SEEN = Collections.newSetFromMap(new WeakHashMap<Object, Boolean>());
    private static volatile boolean masking = true;
    private static final ClassValue<Map<String, Method>> METHODS = new ClassValue<Map<String, Method>>() {
        protected Map<String, Method> computeValue(Class<?> type) {
            Map<String, Method> methods = new LinkedHashMap<String, Method>();
            collectMethods(type, methods);
            return methods;
        }
    };
    private ConfigSnapshot() { }

    public static void start(boolean mask) {
        masking = mask;
        Events.config(null, null, null, Collections.<Map<String, Object>>emptyList(), system());
    }
    public static void refresh(Object context) throws Exception {
        if (invoke(context, "getParent") != null) return;
        synchronized (SEEN) { if (SEEN.contains(context)) return; }
        Object env = invoke(context, "getEnvironment");
        Object sources = invoke(env, "getPropertySources");
        Map<String, Map<String, Object>> properties = new LinkedHashMap<String, Map<String, Object>>();
        for (String key : KEYS) add(properties, env, sources, key);
        for (Object source : (Iterable<?>) sources) {
            Method names = METHODS.get(source.getClass()).get("getPropertyNames/0");
            if (names == null) continue;
            for (String key : (String[]) names.invoke(source)) {
                if (properties.size() >= 200) break;
                if (allowed(key) && RELEVANT.matcher(key).matches()) add(properties, env, sources, key);
            }
            if (properties.size() >= 200) break;
        }
        String version = null;
        try {
            Class<?> boot = Class.forName("org.springframework.boot.SpringBootVersion", false, context.getClass().getClassLoader());
            version = (String) boot.getMethod("getVersion").invoke(null);
        } catch (ClassNotFoundException ignored) { }
        String port = property(env, "local.server.port");
        if (port == null) port = property(env, "server.port");
        String path = property(env, "server.servlet.context-path");
        if (path == null) path = property(env, "spring.webflux.base-path");
        synchronized (SEEN) { if (!SEEN.add(context)) return; }
        Events.config(version, port, path, new ArrayList<Map<String, Object>>(properties.values()), system());
    }
    private static boolean allowed(String key) {
        for (String prefix : PREFIXES) if (key.startsWith(prefix)) return true;
        return false;
    }
    private static void add(Map<String, Map<String, Object>> output, Object env, Object sources, String key) throws Exception {
        if (output.containsKey(key) || output.size() >= 200) return;
        String value = property(env, key);
        if (value == null) return;
        String sourceName = null;
        for (Object source : (Iterable<?>) sources) {
            if (Boolean.TRUE.equals(invoke(source, "containsProperty", key))) {
                sourceName = (String) invoke(source, "getName"); break;
            }
        }
        Map<String, Object> row = new LinkedHashMap<String, Object>();
        row.put("key", key); row.put("value", masking && SECRET.matcher(key).matches() ? "***" : value);
        row.put("source", sourceName); output.put(key, row);
    }
    private static String property(Object env, String key) throws Exception { return (String) invoke(env, "getProperty", key); }
    private static List<Map<String, Object>> system() {
        List<Map<String, Object>> rows = new ArrayList<Map<String, Object>>();
        for (String key : SYSTEM) addSystem(rows, key, System.getProperty(key));
        for (String key : ENVIRONMENT) {
            String value = System.getenv(key);
            if (value != null && masking) value = USERINFO.matcher(value).replaceFirst("$1***@");
            addSystem(rows, key, value);
        }
        return rows;
    }
    private static void addSystem(List<Map<String, Object>> rows, String key, String value) {
        if (value == null) return;
        Map<String, Object> row = new LinkedHashMap<String, Object>();
        row.put("key", key); row.put("value", value); rows.add(row);
    }
    private static Object invoke(Object target, String name, Object... args) throws Exception {
        Method method = METHODS.get(target.getClass()).get(name + "/" + args.length);
        if (method == null) throw new NoSuchMethodException(name);
        return method.invoke(target, args);
    }
    private static void collectMethods(Class<?> type, Map<String, Method> result) {
        if (type == null) return;
        if (Modifier.isPublic(type.getModifiers())) {
            for (Method method : type.getDeclaredMethods()) {
                if (!Modifier.isPublic(method.getModifiers())) continue;
                String key = method.getName() + "/" + method.getParameterTypes().length;
                if (!result.containsKey(key)) result.put(key, method);
            }
        }
        for (Class<?> iface : type.getInterfaces()) collectMethods(iface, result);
        collectMethods(type.getSuperclass(), result);
    }
}
