package com.runconfig.netmon;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/** Applies the agent-side redaction policy before data enters the sender queue. */
public final class Masking {
    private static final Pattern SECRET = Pattern.compile("(?i)^(access_token|refresh_token|id_token|token|api_key|apikey|password|passwd|secret|client_secret)$");
    private static volatile boolean enabled = true;

    private Masking() { }
    public static void configure(boolean mask) { enabled = mask; }

    public static List<String[]> maskHeaders(List<String[]> headers) {
        if (headers == null) return null;
        List<String[]> result = new ArrayList<String[]>(headers.size());
        for (String[] header : headers) {
            String name = header[0];
            String key = name.toLowerCase(Locale.ROOT);
            boolean secret = key.equals("authorization") || key.equals("proxy-authorization") || key.equals("cookie")
                    || key.equals("set-cookie") || key.equals("x-api-key") || key.equals("x-auth-token");
            result.add(new String[] { name, enabled && secret ? "***" : header[1] });
        }
        return result;
    }

    public static String maskUrl(String url) {
        if (url == null || !enabled) return url;
        int query = url.indexOf('?');
        if (query < 0) return url;
        int fragment = url.indexOf('#', query);
        String end = fragment < 0 ? "" : url.substring(fragment);
        return url.substring(0, query + 1) + maskPairs(url.substring(query + 1, fragment < 0 ? url.length() : fragment)) + end;
    }

    public static String maskFormBody(String body) {
        return body == null || !enabled ? body : maskPairs(body);
    }

    private static String maskPairs(String pairs) {
        String[] parts = pairs.split("&", -1);
        for (int i = 0; i < parts.length; i++) {
            int equals = parts[i].indexOf('=');
            if (equals < 0) continue;
            String name = parts[i].substring(0, equals);
            try { name = java.net.URLDecoder.decode(name, "UTF-8"); }
            catch (java.io.UnsupportedEncodingException impossible) { throw new AssertionError(impossible); }
            if (SECRET.matcher(name).matches()) parts[i] = parts[i].substring(0, equals + 1) + "***";
        }
        StringBuilder result = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) result.append('&');
            result.append(parts[i]);
        }
        return result.toString();
    }
}
