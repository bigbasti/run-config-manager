export interface NetworkAgentOptions {
  readonly jarPath: string;
  readonly port: number;
  readonly configId: string;
  readonly mask: boolean;
}

export function buildNetworkAgentArg(a: NetworkAgentOptions): string {
  if (!/^[A-Za-z0-9_-]+$/.test(a.configId)) {
    throw new TypeError('Invalid network agent config ID');
  }
  return `-javaagent:${a.jarPath}=port=${a.port},id=${a.configId},mask=${a.mask ? 1 : 0}`;
}

export function quoteForSplitArgs(arg: string): string {
  return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function quoteForMavenJvmArguments(arg: string): string {
  // RunArguments delegates to Plexus translateCommandline: quotes group tokens,
  // while backslashes are literal, not escapes. https://codehaus-plexus.github.io/plexus-utils/xref/org/codehaus/plexus/util/cli/CommandLineUtils.html
  return /\s/.test(arg) ? `"${arg}"` : arg;
}

export function groovySingleQuoted(arg: string): string {
  return `'${arg.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}
