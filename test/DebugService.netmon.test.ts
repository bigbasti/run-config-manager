import * as vscode from 'vscode';
import { DebugService } from '../src/services/DebugService';
import { AdapterRegistry } from '../src/adapters/AdapterRegistry';
import { SpringBootAdapter } from '../src/adapters/spring-boot/SpringBootAdapter';
import type { RunConfig } from '../src/shared/types';

const folder = { uri: vscode.Uri.file('/ws'), name: 'ws', index: 0 };
const cfg = { id: 'net-debug', name: 'app', type: 'spring-boot', projectPath: '', workspaceFolder: '', typeOptions: { launchMode: 'java-main', mainClass: 'com.example.App', classpath: '', jdkPath: '', profiles: '' } } as RunConfig;

test('java-main debugging launches with agent and detaches on termination', async () => {
  const registry = new AdapterRegistry();
  registry.register(new SpringBootAdapter());
  const monitor = { listenPort: jest.fn().mockResolvedValue(6123), agentPath: '/extension/agent.jar', expect: jest.fn(), detach: jest.fn() };
  jest.spyOn(vscode.extensions, 'getExtension').mockReturnValue({} as never);
  const start = jest.spyOn(vscode.debug, 'startDebugging').mockResolvedValue(true);
  const debug = new DebugService(registry, undefined, undefined, monitor);
  expect(await debug.debug(cfg, folder, { networkMonitor: true })).toBe(true);
  const conf = start.mock.calls[0][1];
  if (typeof conf === 'string') throw new Error('expected inline debug configuration');
  expect(conf.vmArgs).toContain('-javaagent:/extension/agent.jar=port=6123,id=net-debug,mask=1');
  expect(monitor.expect).toHaveBeenCalledWith(cfg.id);
  debug['handleEnd'](cfg.name);
  expect(monitor.detach).toHaveBeenCalledWith(cfg.id);
  debug.dispose();
});

test('maven attach forwards network monitoring to execution', async () => {
  const registry = new AdapterRegistry();
  const adapter = new SpringBootAdapter(); registry.register(adapter);
  jest.spyOn(adapter, 'getDebugConfig').mockReturnValue({ type: 'java', request: 'attach', name: cfg.name, port: 5005, projectName: 'app' });
  jest.spyOn(vscode.extensions, 'getExtension').mockReturnValue({} as never);
  const exec = { run: jest.fn().mockResolvedValue(undefined) };
  const debug = new DebugService(registry, exec as never);
  const maven = { ...cfg, typeOptions: { ...cfg.typeOptions, launchMode: 'maven' } } as RunConfig;
  await debug.debug(maven, folder, { networkMonitor: true });
  expect(exec.run).toHaveBeenCalledWith(expect.anything(), folder, expect.objectContaining({ networkMonitor: true }));
  debug.dispose();
});
