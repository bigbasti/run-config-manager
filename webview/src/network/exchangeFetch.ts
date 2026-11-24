// Pure helpers for fetching full exchange bodies on demand. List snapshots carry body metadata
// only (`textOmitted`), so the detail pane asks the extension for the full exchange.
import type { ExchangeBody, NetworkExchange } from '../../../src/shared/networkTypes';

function bodyKey(body: ExchangeBody | null): string {
  if (!body) return '-';
  return [body.size, body.captured, body.truncated, body.skipped, body.evicted ?? false, body.textOmitted ?? body.text != null].join(',');
}

/** Changes whenever the exchange completes or a body arrives, is replaced or is evicted. */
export function bodyRevision(ex: NetworkExchange): string {
  return `${ex.id}|${ex.state}|${bodyKey(ex.requestBody)}|${bodyKey(ex.responseBody)}`;
}

export function needsFullExchange(ex: NetworkExchange): boolean {
  return ex.requestBody?.textOmitted === true || ex.responseBody?.textOmitted === true;
}

/** A fetched exchange, tagged with the list revision it was requested for. */
export interface FetchedExchange {
  readonly id: string;
  readonly revision: string;
  readonly exchange: NetworkExchange | null;
}

export function isDetailLoading(ex: NetworkExchange, fetched: FetchedExchange | null): boolean {
  return needsFullExchange(ex) && (fetched?.id !== ex.id || fetched.revision !== bodyRevision(ex));
}

/**
 * The list row with its stripped bodies replaced by the fetched ones. A previous fetch for the
 * same exchange is kept while a refresh is in flight, so the pane doesn't flash empty.
 */
export function withFetchedBodies(ex: NetworkExchange, fetched: FetchedExchange | null): NetworkExchange {
  const full = fetched?.id === ex.id ? fetched.exchange : null;
  if (!full) return ex;
  const pick = (listBody: ExchangeBody | null, fullBody: ExchangeBody | null): ExchangeBody | null =>
    listBody?.textOmitted && fullBody ? fullBody : listBody;
  return { ...ex, requestBody: pick(ex.requestBody, full.requestBody), responseBody: pick(ex.responseBody, full.responseBody) };
}
