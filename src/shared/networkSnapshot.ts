import type { ExchangeBody, NetworkExchange, NetworkMonitorSnapshot } from './networkTypes';

function stripBody(body: ExchangeBody | null): ExchangeBody | null {
  if (body?.text == null) return body;
  return { ...body, text: null, textOmitted: true };
}

function stripExchange(ex: NetworkExchange): NetworkExchange {
  if (ex.requestBody?.text == null && ex.responseBody?.text == null) return ex;
  return { ...ex, requestBody: stripBody(ex.requestBody), responseBody: stripBody(ex.responseBody) };
}

/** Snapshot for the request list: body metadata only, so a change tick never clones up to 50 MiB of text. */
export function toListSnapshot(snapshot: NetworkMonitorSnapshot): NetworkMonitorSnapshot {
  return { ...snapshot, exchanges: snapshot.exchanges.map(stripExchange) };
}
