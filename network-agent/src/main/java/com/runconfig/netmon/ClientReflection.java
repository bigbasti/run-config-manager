package com.runconfig.netmon;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class ClientReflection {
    private ClientReflection() { }

    static Object call(Object target, String name, Object... args) {
        if (target == null) return null;
        for (Method method : target.getClass().getMethods()) {
            if (!method.getName().equals(name) || method.getParameterTypes().length != args.length) continue;
            try { return method.invoke(target, args); }
            catch (Exception ignored) {
                Class<?> parent = target.getClass().getSuperclass();
                while (parent != null) {
                    try { return parent.getMethod(name, method.getParameterTypes()).invoke(target, args); }
                    catch (Exception inaccessible) { parent = parent.getSuperclass(); }
                }
                for (Class<?> iface : target.getClass().getInterfaces()) {
                    try { return iface.getMethod(name, method.getParameterTypes()).invoke(target, args); }
                    catch (Exception inaccessible) { }
                }
            }
        }
        return null;
    }

    static List<String[]> headers(Object source) {
        if (source == null) return Collections.emptyList();
        List<String[]> result = new ArrayList<String[]>();
        Object map = call(source, "map");
        if (map instanceof Map) {
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) map).entrySet()) {
                if (entry.getValue() instanceof Iterable)
                    for (Object value : (Iterable<?>) entry.getValue()) result.add(new String[] { String.valueOf(entry.getKey()), String.valueOf(value) });
            }
        } else {
            Object values = call(source, "toMultimap");
            if (values instanceof Map) return headersMap((Map<?, ?>) values);
            Object raw = call(source, "getAllHeaders");
            // HC4 names it getAllHeaders(); HC5 only has getHeaders().
            if (raw == null) raw = call(source, "getHeaders");
            Object[] array = raw instanceof Object[] ? (Object[]) raw : null;
            if (array != null) for (Object header : array)
                result.add(new String[] { String.valueOf(call(header, "getName")), String.valueOf(call(header, "getValue")) });
        }
        return result;
    }

    static List<String[]> headersMap(Map<?, ?> map) {
        List<String[]> result = new ArrayList<String[]>();
        for (Map.Entry<?, ?> entry : map.entrySet())
            if (entry.getValue() instanceof Iterable)
                for (Object value : (Iterable<?>) entry.getValue()) result.add(new String[] { String.valueOf(entry.getKey()), String.valueOf(value) });
        return result;
    }

    static String text(Object value) { return value == null ? null : String.valueOf(value); }
    static Integer integer(Object value) { return value instanceof Number ? ((Number) value).intValue() : null; }
    static long length(Object value) { return value instanceof Number ? ((Number) value).longValue() : -1; }
    static Map<String, Object> timeouts(Object client, boolean okhttp) {
        Map<String, Object> result = new LinkedHashMap<String, Object>();
        if (okhttp) {
            result.put("connectMs", call(client, "connectTimeoutMillis"));
            result.put("readMs", call(client, "readTimeoutMillis"));
            result.put("writeMs", call(client, "writeTimeoutMillis"));
            result.put("callMs", call(client, "callTimeoutMillis"));
        } else {
            Object timeout = call(client, "connectTimeout");
            Object value = timeout instanceof java.util.Optional ? ((java.util.Optional<?>) timeout).orElse(null) : timeout;
            result.put("connectMs", value instanceof java.time.Duration ? ((java.time.Duration) value).toMillis() : value);
        }
        return result;
    }
}
