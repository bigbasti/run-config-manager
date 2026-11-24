import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AdapterRegistry } from '../src/adapters/AdapterRegistry';
import { SpringBootAdapter } from '../src/adapters/spring-boot/SpringBootAdapter';
import { ExecutionService } from '../src/services/ExecutionService';
import { NetworkMonitoringService } from '../src/services/NetworkMonitoringService';
import type { RunConfig } from '../src/shared/types';

test('java-main network run launches the agent from a directory containing spaces', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rcm ext dir '));
  const agentDir = path.join(directory, 'media', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '../media/agent/rcm-network-agent.jar'), path.join(agentDir, 'rcm-network-agent.jar'));
  const folder = { uri: vscode.Uri.file(directory), name: 'probe', index: 0 };
  const cfg: Extract<RunConfig, { type: 'spring-boot' }> = {
    id: 'probe', name: 'probe', type: 'spring-boot', projectPath: '', workspaceFolder: '', env: {}, vmArgs: '', programArgs: '',
    typeOptions: { launchMode: 'java-main', buildTool: 'maven', gradleCommand: './gradlew', profiles: '', mainClass: '-version', classpath: '', jdkPath: '', module: '', gradlePath: '', mavenPath: '', buildRoot: '' },
  };
  const registry = new AdapterRegistry(); registry.register(new SpringBootAdapter());
  const network = new NetworkMonitoringService(vscode.Uri.file(directory));
  const exec = new ExecutionService(registry, undefined, undefined, undefined, undefined, network);
  try {
    const execution = await exec.run(cfg, folder, { networkMonitor: true });
    if (!execution) throw new Error('task was not created');
    const custom = execution.task.execution as unknown as { callback: () => Promise<vscode.Pseudoterminal> };
    const terminal = await custom.callback();
    let output = '';
    terminal.onDidWrite(chunk => { output += chunk; });
    const result = new Promise<number | void>(resolve => terminal.onDidClose?.(resolve));
    terminal.open(undefined);
    expect(await result).toBe(0);
    expect(output).toMatch(/(?:openjdk|java) version/i);
    expect(output).not.toContain('Error opening zip file');
  } finally {
    await exec.stop(cfg.id); exec.dispose(); network.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 15000);
