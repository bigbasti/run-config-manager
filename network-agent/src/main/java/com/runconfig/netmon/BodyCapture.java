package com.runconfig.netmon;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/** Bounded tee sink; size keeps increasing after captured bytes reach 256 KiB. */
public final class BodyCapture {
    public static final int MAX_BODY = 262144;
    private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    private long size;

    public synchronized void write(int value) {
        size++;
        if (bytes.size() < MAX_BODY) bytes.write(value);
    }

    public synchronized void write(byte[] buffer, int offset, int length) {
        size += length;
        bytes.write(buffer, offset, Math.min(length, MAX_BODY - bytes.size()));
    }

    public void write(byte[] buffer) { write(buffer, 0, buffer.length); }

    public synchronized Body toBody(String contentType, String contentEncoding) {
        byte[] raw = bytes.toByteArray();
        boolean truncated = size > MAX_BODY;
        String mime = contentType == null ? null : contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        String encoding = contentEncoding == null ? "" : contentEncoding.trim().toLowerCase(Locale.ROOT);
        boolean compressed = encoding.equals("gzip") || encoding.equals("deflate");
        if (compressed && truncated) return new Body(contentType, size, raw.length, true, "none", null, "compressed-truncated");
        if (compressed) {
            try {
                InputStream stream = encoding.equals("gzip") ? new GZIPInputStream(new ByteArrayInputStream(raw))
                        : new InflaterInputStream(new ByteArrayInputStream(raw));
                ByteArrayOutputStream decoded = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = stream.read(chunk)) != -1) {
                    decoded.write(chunk, 0, Math.min(n, MAX_BODY - decoded.size()));
                    if (decoded.size() == MAX_BODY) {
                        truncated = stream.read() != -1;
                        break;
                    }
                }
                stream.close();
                raw = decoded.toByteArray();
            } catch (IOException e) {
                return new Body(contentType, size, bytes.size(), truncated, "none", null, "unsupported");
            }
        }
        boolean textLike = mime == null ? sniff(raw) : mime.startsWith("text/") || mime.endsWith("+json")
                || mime.endsWith("+xml") || mime.equals("application/json") || mime.equals("application/xml")
                || mime.equals("application/x-www-form-urlencoded") || mime.equals("application/javascript")
                || mime.equals("application/graphql") || mime.equals("application/x-ndjson");
        if (!textLike) return new Body(contentType, size, bytes.size(), truncated, "none", null, "binary");
        Charset charset = StandardCharsets.UTF_8;
        if (contentType != null) {
            for (String param : contentType.split(";")) {
                String trimmed = param.trim();
                if (trimmed.toLowerCase(Locale.ROOT).startsWith("charset=")) {
                    try { charset = Charset.forName(trimmed.substring(8).replace("\"", "")); }
                    catch (RuntimeException ignored) { return new Body(contentType, size, bytes.size(), truncated, "none", null, "unsupported"); }
                }
            }
        }
        String text = new String(raw, charset);
        if ("application/x-www-form-urlencoded".equals(mime)) text = Masking.maskFormBody(text);
        return new Body(contentType, size, bytes.size(), truncated, "utf8", text, null);
    }

    private static boolean sniff(byte[] raw) {
        int sample = Math.min(512, raw.length);
        if (sample == 0) return true;
        int printable = 0;
        for (int i = 0; i < sample; i++) {
            int c = raw[i] & 255;
            if (c >= 32 && c != 127 || c == 9 || c == 10 || c == 13 || c >= 128 && c <= 191) printable++;
        }
        return printable * 100 >= sample * 95;
    }
}
