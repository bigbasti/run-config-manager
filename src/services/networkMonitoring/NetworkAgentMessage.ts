import { z } from 'zod';

const clientKind = z.enum([
  'servlet', 'webflux', 'spring-http-client', 'webclient', 'apache-hc4',
  'apache-hc5', 'okhttp', 'jdk-httpclient', 'url-connection',
]);
const headers = z.array(z.tuple([z.string(), z.string()]));
// Each client only knows some of its timeouts (URLConnection has no write/call/pool timeout,
// Apache without a RequestConfig sends `{}`), so absent keys are normalised to null rather
// than rejecting the line and with it the whole exchange.
const timeoutMs = z.number().nullable().default(null);
const timeouts = z.object({
  connectMs: timeoutMs, readMs: timeoutMs, writeMs: timeoutMs, callMs: timeoutMs,
  connectionRequestMs: timeoutMs,
});
const body = z.object({
  contentType: z.string().nullable(), size: z.number(), captured: z.number(),
  truncated: z.boolean(), encoding: z.enum(['utf8', 'none']),
  text: z.string().nullable(),
  skipped: z.enum(['binary', 'compressed-truncated', 'unsupported']).nullable(),
  evicted: z.boolean().optional(),
});
const hello = z.object({
  type: z.literal('hello'), id: z.string(), pid: z.number(), javaVersion: z.string(),
  springBootVersion: z.string().nullable(), agentVersion: z.string(),
});
const start = z.object({
  type: z.literal('start'), x: z.string(), parentId: z.string().nullable(),
  direction: z.enum(['inbound', 'outbound']), client: clientKind, method: z.string(),
  url: z.string(), startTime: z.number(), thread: z.string(), requestHeaders: headers,
  timeouts: timeouts.nullable(),
});
const end = z.object({
  type: z.literal('end'), x: z.string(), status: z.number().nullable(),
  error: z.string().nullable(), durationMs: z.number(), ttfbMs: z.number().nullable(),
  responseHeaders: headers, requestBody: body.nullable(), responseBody: body.nullable(),
  remoteAddress: z.string().nullable(), timeouts: timeouts.nullable().optional(),
});
const bodyMessage = z.object({
  type: z.literal('body'), x: z.string(), which: z.enum(['request', 'response']), body,
});
const config = z.object({
  type: z.literal('config'), springBootVersion: z.string().nullable(),
  serverPort: z.string().nullable(), contextPath: z.string().nullable(),
  properties: z.array(z.object({ key: z.string(), value: z.string(), source: z.string() })),
  system: z.array(z.object({ key: z.string(), value: z.string() })),
});
const stats = z.object({ type: z.literal('stats'), queued: z.number(), dropped: z.number() });
const message = z.discriminatedUnion('type', [hello, start, end, bodyMessage, config, stats]);

export type ClientKind = z.infer<typeof clientKind>;
export type NetTimeouts = z.infer<typeof timeouts>;
export type NetBody = z.infer<typeof body>;
export type NetHello = z.infer<typeof hello>;
export type NetStart = z.infer<typeof start>;
export type NetEnd = z.infer<typeof end>;
export type NetBodyMsg = z.infer<typeof bodyMessage>;
export type NetConfig = z.infer<typeof config>;
export type NetStats = z.infer<typeof stats>;
export type NetworkAgentMessage = z.infer<typeof message>;

export function parseNetworkAgentLine(line: string): NetworkAgentMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = message.safeParse(value);
  return parsed.success ? parsed.data : null;
}
