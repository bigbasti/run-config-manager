import * as vscode from 'vscode';
import { RunConfigTreeProvider } from '../src/ui/RunConfigTreeProvider';
import type { RunConfig } from '../src/shared/types';

test('renders Spring Boot network status and refreshes when it changes', () => {
  const config: RunConfig = {
    id: 'net', name: 'app', type: 'spring-boot', projectPath: '', workspaceFolder: '',
    typeOptions: { launchMode: 'java-main', buildTool: 'maven' },
  } as RunConfig;
  const event = jest.fn();
  const store = { onChange: event, getFolder: () => undefined };
  const exec = { onRunningChanged: event, isPreparing: () => false, isRunning: () => true,
    isStarted: () => true, isFailed: () => false, isRebuilding: () => false, isReattached: () => false };
  const dbg = { onRunningChanged: event, isRunning: () => false };
  const network = { onChanged: event, state: () => ({ configId: 'net', status: 'live', startTime: 0, exchangeCount: 3, errorCount: 1 }) };
  const provider = new RunConfigTreeProvider(store as any, {} as any, exec as any, dbg as any,
    { get: () => ({ supportsDebug: true }) } as any, vscode.Uri.file('/ext'), { onChanged: event } as any,
    { onChanged: event, snapshotOf: () => undefined } as any, { onRunningChanged: event } as any,
    { onChanged: event, statusOfConfig: () => undefined } as any, undefined, undefined, undefined, network as any);
  const item = provider.getTreeItem({ kind: 'config', folderKey: '/ws', config });
  expect(item.contextValue).toBe('configRunning:springboot:netmon');
  expect(item.description).toContain('⇅ 3 req, 1 err');
  expect(network.onChanged).toHaveBeenCalled();
});
