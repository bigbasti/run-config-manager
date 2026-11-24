package com.runconfig.netmon;

/** Parsed once at agent startup; unknown future keys are deliberately ignored. */
public final class AgentArgs {
    public final int port;
    public final String id;
    public final boolean mask;

    private AgentArgs(int port, String id, boolean mask) {
        this.port = port;
        this.id = id;
        this.mask = mask;
    }

    public static AgentArgs parse(String raw) {
        String id = null;
        int port = 0;
        boolean mask = true;
        if (raw != null) {
            for (String part : raw.split(",")) {
                int separator = part.indexOf('=');
                if (separator < 0) continue;
                String key = part.substring(0, separator);
                String value = part.substring(separator + 1);
                if ("id".equals(key)) id = value;
                if ("port".equals(key)) {
                    try { port = Integer.parseInt(value); }
                    catch (NumberFormatException e) { throw new IllegalArgumentException("invalid port", e); }
                }
                if ("mask".equals(key)) {
                    if (!"0".equals(value) && !"1".equals(value)) throw new IllegalArgumentException("invalid mask");
                    mask = "1".equals(value);
                }
            }
        }
        if (port < 1 || port > 65535 || id == null || id.isEmpty()) throw new IllegalArgumentException("port and id required");
        return new AgentArgs(port, id, mask);
    }
}
