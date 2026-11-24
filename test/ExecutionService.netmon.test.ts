import * as vscode from 'vscode';
import { ExecutionService } from '../src/services/ExecutionService';
import { AdapterRegistry } from '../src/adapters/AdapterRegistry';
import { SpringBootAdapter } from '../src/adapters/spring-boot/SpringBootAdapter';
import { NpmAdapter } from '../src/adapters/npm/NpmAdapter';
import { NetworkMonitoringService } from '../src/services/NetworkMonitoringService';
import type { RunConfig } from '../src/shared/types';
import { __networkMonitorConfiguration } from '../__mocks__/vscode';

const folder = { uri: vscode.Uri.file('/ws'), name: 'ws', index: 0 };
const cfg = { id: 'net-run', name: 'app', type: 'spring-boot', projectPath: '', workspaceFolder: '', typeOptions: { launchMode: 'maven', buildTool: 'maven' } } as RunConfig;

test('network run supplies the agent and registers it before starting the task', async () => {
  const registry = new AdapterRegistry();
  const adapter = new SpringBootAdapter();
  registry.register(adapter);
  const prepare = jest.spyOn(adapter, 'prepareLaunch').mockResolvedValue({});
  jest.spyOn(adapter, 'buildCommand').mockReturnValue({ command: 'java', args: [] });
  const service = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  jest.spyOn(service, 'listenPort').mockResolvedValue(6123);
  const expected = jest.spyOn(service, 'expect');
  const task = jest.spyOn(vscode.tasks, 'executeTask');
  const exec = new ExecutionService(registry, undefined, undefined, undefined, undefined, service);
  await exec.run(cfg, folder, { networkMonitor: true });
  expect(prepare.mock.calls[0][2].networkAgent).toEqual({ jarPath: service.agentPath, port: 6123, configId: cfg.id, mask: true });
  expect(expected.mock.invocationCallOrder[0]).toBeLessThan(task.mock.invocationCallOrder[0]);
  expect(exec.isNetworkMonitored(cfg.id)).toBe(true);
  await exec.stop(cfg.id);
  expect(service.state(cfg.id)).toBeUndefined();
  exec.dispose(); service.dispose();
});

test('network monitoring is ignored for npm configurations', async () => {
  const registry = new AdapterRegistry();
  const adapter = new NpmAdapter(); registry.register(adapter);
  jest.spyOn(adapter, 'prepareLaunch').mockResolvedValue({});
  jest.spyOn(adapter, 'buildCommand').mockReturnValue({ command: 'npm', args: [] });
  const network = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  const listen = jest.spyOn(network, 'listenPort');
  const exec = new ExecutionService(registry, undefined, undefined, undefined, undefined, network);
  const npm = { id: 'net-npm', name: 'npm', type: 'npm', projectPath: '', workspaceFolder: '', typeOptions: { scriptName: 'dev', packageManager: 'npm', nodePath: '' } } as RunConfig;
  await exec.run(npm, folder, { networkMonitor: true });
  expect(listen).not.toHaveBeenCalled();
  await exec.stop(npm.id); exec.dispose(); network.dispose();
});

test('network monitoring overrides JVM monitoring and respects masking setting', async () => {
  const registry = new AdapterRegistry();
  const adapter = new SpringBootAdapter(); registry.register(adapter);
  const prepare = jest.spyOn(adapter, 'prepareLaunch').mockResolvedValue({});
  jest.spyOn(adapter, 'buildCommand').mockReturnValue({ command: 'java', args: [] });
  const network = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  jest.spyOn(network, 'listenPort').mockResolvedValue(6123);
  const jvm = { attach: jest.fn(), detach: jest.fn() };
  __networkMonitorConfiguration.set('maskSensitiveData', false);
  const exec = new ExecutionService(registry, jvm as never, undefined, undefined, undefined, network);
  await exec.run(cfg, folder, { networkMonitor: true, monitor: true });
  expect(prepare.mock.calls[0][2]).toMatchObject({ monitor: false, networkAgent: { mask: false } });
  expect(vscode.window.showWarningMessage).toHaveBeenCalledWith('Network monitoring and JVM monitoring cannot run together — starting with Network Monitor only.');
  expect(jvm.attach).not.toHaveBeenCalled();
  await exec.stop(cfg.id); exec.dispose(); network.dispose(); __networkMonitorConfiguration.clear();
});

test('run continues without an agent when the network listener fails', async () => {
  const registry = new AdapterRegistry();
  const adapter = new SpringBootAdapter(); registry.register(adapter);
  const prepare = jest.spyOn(adapter, 'prepareLaunch').mockResolvedValue({});
  jest.spyOn(adapter, 'buildCommand').mockReturnValue({ command: 'java', args: [] });
  const network = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  jest.spyOn(network, 'listenPort').mockRejectedValue(new Error('unavailable'));
  const exec = new ExecutionService(registry, undefined, undefined, undefined, undefined, network);
  const execution = await exec.run(cfg, folder, { networkMonitor: true });
  expect(execution).toBeDefined();
  expect(prepare.mock.calls[0][2].networkAgent).toBeUndefined();
  expect(vscode.window.showWarningMessage).toHaveBeenCalledWith('Network monitor unavailable: unavailable');
  await exec.stop(cfg.id); exec.dispose(); network.dispose();
});
