import type { NetworkExchange, NetworkMonitorSnapshot } from './networkTypes';

function harEntry(ex: NetworkExchange) {
  const duration = ex.durationMs ?? 0;
  const wait = ex.ttfbMs ?? duration;
  let queryString: { name: string; value: string }[] = [];
  try {
    queryString = Array.from(new URL(ex.url).searchParams, ([name, value]) => ({ name, value }));
  } catch {
    queryString = [];
  }
  return {
    startedDateTime: new Date(ex.startTime).toISOString(),
    time: duration,
    request: {
      method: ex.method, url: ex.url, httpVersion: 'HTTP/1.1',
      headers: ex.requestHeaders.map(([name, value]) => ({ name, value })),
      queryString, cookies: [], headersSize: -1, bodySize: ex.requestBody?.size ?? -1,
      ...(ex.requestBody?.text != null ? {
        postData: { mimeType: ex.requestBody.contentType ?? '', text: ex.requestBody.text },
      } : {}),
    },
    response: {
      status: ex.status ?? 0, statusText: '', httpVersion: 'HTTP/1.1',
      headers: ex.responseHeaders.map(([name, value]) => ({ name, value })), cookies: [],
      content: {
        size: ex.responseBody?.size ?? -1, mimeType: ex.responseBody?.contentType ?? '',
        ...(ex.responseBody?.text != null ? { text: ex.responseBody.text } : {}),
        ...(ex.responseBody?.truncated ? { comment: 'truncated' } : {}),
      },
      redirectURL: '', headersSize: -1, bodySize: ex.responseBody?.size ?? -1,
    },
    cache: {}, timings: { send: 0, wait, receive: Math.max(0, duration - wait) },
    _direction: ex.direction, _client: ex.client, _error: ex.error,
  };
}

export function toHar(snapshot: NetworkMonitorSnapshot, creatorVersion: string): object {
  return {
    log: {
      version: '1.2', creator: { name: 'Run Configuration Manager', version: creatorVersion },
      pages: [], entries: snapshot.exchanges.filter(ex => ex.state !== 'pending').map(harEntry),
    },
  };
}
