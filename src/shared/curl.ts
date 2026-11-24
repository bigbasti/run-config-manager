import type { NetworkExchange } from './networkTypes';

function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function toCurl(ex: NetworkExchange): string {
  // Inbound methods come verbatim from the remote request line, and RFC 9110 tokens may contain
  // shell metacharacters, so the method is quoted like everything else.
  const parts = [`curl -X ${quote(ex.method)} ${quote(ex.url)}`];
  for (const [name, value] of ex.requestHeaders) {
    if (/^(host|content-length)$/i.test(name)) continue;
    parts.push(`-H ${quote(`${name}: ${value}`)}`);
  }
  if (ex.requestBody?.text != null) parts.push(`--data-raw ${quote(ex.requestBody.text)}`);
  const command = parts.join(' \\\n  ');
  const reason = ex.requestBody?.truncated ? 'truncated' : ex.requestBody?.skipped;
  return reason ? `${command}\n# body omitted (${reason})` : command;
}
