package com.runconfig.netmon;

import java.util.LinkedHashMap;
import java.util.Map;

/** Immutable wire body; size is the number of source bytes seen (-1 if unknown). */
public final class Body {
    public final String contentType;
    public final long size;
    public final int captured;
    public final boolean truncated;
    public final String encoding;
    public final String text;
    public final String skipped;

    public Body(String contentType, long size, int captured, boolean truncated, String encoding, String text, String skipped) {
        this.contentType = contentType;
        this.size = size;
        this.captured = captured;
        this.truncated = truncated;
        this.encoding = encoding;
        this.text = text;
        this.skipped = skipped;
    }

    public static Body unsupported(String contentType, long size) {
        return new Body(contentType, size, 0, false, "none", null, "unsupported");
    }

    public Map<String, Object> toMap() {
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("contentType", contentType);
        map.put("size", size);
        map.put("captured", captured);
        map.put("truncated", truncated);
        map.put("encoding", encoding);
        map.put("text", text);
        map.put("skipped", skipped);
        return map;
    }
}
