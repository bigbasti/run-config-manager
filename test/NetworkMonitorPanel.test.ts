import * as vscode from 'vscode';
import { NetworkMonitorPanel } from '../src/ui/NetworkMonitorPanel';
import { NetworkMonitoringService } from '../src/services/NetworkMonitoringService';
import type { RunConfig } from '../src/shared/types';
import type { NetworkExchange, NetworkMonitorSnapshot } from '../src/shared/networkTypes';

const cfg = { id: 'net-panel', name: 'App', type: 'spring-boot', projectPath: '', workspaceFolder: '', typeOptions: {} } as RunConfig;

test('opening a configuration twice reuses its panel and disposal releases it', () => {
  const disposed = new vscode.EventEmitter<void>();
  const panel = {
    reveal: jest.fn(), onDidDispose: disposed.event, visible: true, onDidChangeViewState: new vscode.EventEmitter<unknown>().event,
    webview: { html: '', cspSource: 'vscode:', onDidReceiveMessage: jest.fn(), postMessage: jest.fn() },
  };
  jest.spyOn(vscode.window, 'createWebviewPanel').mockReturnValue(panel as never);
  const service = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  service.expect(cfg.id);
  NetworkMonitorPanel.open(cfg, vscode.Uri.file('/extension'), service);
  NetworkMonitorPanel.open(cfg, vscode.Uri.file('/extension'), service);
  expect(panel.reveal).toHaveBeenCalledTimes(1);
  expect(panel.webview.html).toContain('data-view="network"');
  expect(panel.webview.html).toMatch(/nonce="[A-Za-z0-9]+"/);
  expect(panel.webview.html).not.toContain('unsafe-eval');
  disposed.fire();
  expect(NetworkMonitorPanel.isOpen(cfg.id)).toBe(false);
  service.dispose();
});

test('exports HAR and handles a cancelled save', async () => {
  const disposed = new vscode.EventEmitter<void>();
  let receive: (message: unknown) => Promise<void> = async () => {};
  const panel = { reveal: jest.fn(), onDidDispose: disposed.event, visible: true, onDidChangeViewState: new vscode.EventEmitter<unknown>().event,
    webview: { html: '', cspSource: 'vscode:', onDidReceiveMessage: (handler: typeof receive) => { receive = handler; }, postMessage: jest.fn() } };
  jest.spyOn(vscode.window, 'createWebviewPanel').mockReturnValue(panel as never);
  const save = jest.spyOn(vscode.window, 'showSaveDialog');
  const write = jest.spyOn(vscode.workspace.fs, 'writeFile');
  const service = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  service.expect(cfg.id);
  NetworkMonitorPanel.open(cfg, vscode.Uri.file('/extension'), service);
  save.mockResolvedValueOnce(undefined);
  await receive({ cmd: 'net.exportHar' });
  expect(write).not.toHaveBeenCalled();
  save.mockResolvedValueOnce(vscode.Uri.file('/test.har'));
  await receive({ cmd: 'net.exportHar' });
  const content = await vscode.workspace.fs.readFile(vscode.Uri.file('/test.har'));
  expect(JSON.parse(Buffer.from(content).toString()).log.version).toBe('1.2');
  disposed.fire();
  service.dispose();
  save.mockRestore();
  write.mockRestore();
});

test('copies cURL for the selected exchange', async () => {
  const disposed = new vscode.EventEmitter<void>();
  let receive: (message: unknown) => Promise<void> = async () => {};
  const panel = { reveal: jest.fn(), onDidDispose: disposed.event, visible: true, onDidChangeViewState: new vscode.EventEmitter<unknown>().event,
    webview: { html: '', cspSource: 'vscode:', onDidReceiveMessage: (handler: typeof receive) => { receive = handler; }, postMessage: jest.fn() } };
  jest.spyOn(vscode.window, 'createWebviewPanel').mockReturnValue(panel as never);
  const service = new NetworkMonitoringService(vscode.Uri.file('/extension'));
  service.expect(cfg.id);
  const snapshot = service.snapshot(cfg.id);
  if (!snapshot) throw new Error('missing fixture snapshot');
  snapshot.exchanges.push({ id: 'one', parentId: null, direction: 'outbound', client: 'url-connection', method: 'GET', url: 'https://example.com/', startTime: 0, thread: '', requestHeaders: [], responseHeaders: [], status: 200, error: null, durationMs: 1, ttfbMs: 1, requestBody: null, responseBody: null, remoteAddress: null, timeouts: null, state: 'complete' });
  jest.spyOn(service, 'snapshot').mockReturnValue(snapshot);
  NetworkMonitorPanel.open(cfg, vscode.Uri.file('/extension'), service);
  await receive({ cmd: 'net.copyCurl', exchangeId: 'one' });
  expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith("curl -X 'GET' 'https://example.com/'");
  disposed.fire();
  service.dispose();
});

describe('snapshot posting and on-demand exchange bodies', () => {
  const textBody = (text: string) => ({ contentType: 'application/json', size: text.length, captured: text.length, truncated: false, encoding: 'utf8' as const, text, skipped: null });
  const fullExchange: NetworkExchange = { id: 'one', parentId: null, direction: 'outbound', client: 'url-connection', method: 'POST', url: 'https://example.com/', startTime: 0, thread: '', requestHeaders: [], responseHeaders: [], status: 200, error: null, durationMs: 1, ttfbMs: 1, requestBody: textBody('{"req":1}'), responseBody: textBody('{"res":2}'), remoteAddress: null, timeouts: null, state: 'complete' };
  const fullSnapshot: NetworkMonitorSnapshot = { configId: cfg.id, status: 'live', hello: null, config: null, exchanges: [fullExchange], dropped: 0, totalSeen: 1 };

  function setup() {
    const disposed = new vscode.EventEmitter<void>();
    const viewState = new vscode.EventEmitter<{ webviewPanel: { visible: boolean } }>();
    const changed = new vscode.EventEmitter<string>();
    let receive: (message: unknown) => Promise<void> = async () => {};
    const panel = { reveal: jest.fn(), onDidDispose: disposed.event, visible: true, onDidChangeViewState: viewState.event,
      webview: { html: '', cspSource: 'vscode:', onDidReceiveMessage: (handler: typeof receive) => { receive = handler; }, postMessage: jest.fn() } };
    jest.spyOn(vscode.window, 'createWebviewPanel').mockReturnValue(panel as never);
    const service = { onChanged: changed.event, snapshot: jest.fn(() => fullSnapshot), clear: jest.fn() } as unknown as NetworkMonitoringService;
    NetworkMonitorPanel.open(cfg, vscode.Uri.file('/extension'), service);
    const posted = () => panel.webview.postMessage.mock.calls.map(([m]) => m as { cmd: string; [k: string]: unknown });
    return { panel, viewState, changed, posted, receive: (m: unknown) => receive(m), dispose: () => disposed.fire() };
  }

  test('list snapshots strip body text but keep its metadata', () => {
    const { posted, dispose } = setup();
    const [first] = posted();
    expect(first?.cmd).toBe('net.snapshot');
    const body = (first?.snapshot as NetworkMonitorSnapshot).exchanges[0]?.responseBody;
    expect(body).toEqual({ contentType: 'application/json', size: 9, captured: 9, truncated: false, encoding: 'utf8', text: null, skipped: null, textOmitted: true });
    expect(fullExchange.responseBody?.text).toBe('{"res":2}');
    dispose();
  });

  test('skips posting while hidden and posts one fresh snapshot when revealed', () => {
    const { panel, viewState, changed, posted, dispose } = setup();
    panel.webview.postMessage.mockClear();
    panel.visible = false;
    changed.fire(cfg.id); changed.fire(cfg.id);
    viewState.fire({ webviewPanel: panel });
    expect(posted()).toEqual([]);
    panel.visible = true;
    viewState.fire({ webviewPanel: panel });
    expect(posted().map(m => m.cmd)).toEqual(['net.snapshot']);
    changed.fire('other-config');
    expect(posted()).toHaveLength(1);
    dispose();
    viewState.fire({ webviewPanel: panel });
    expect(posted()).toHaveLength(1);
  });

  test('answers getExchange with the full exchange, or null when it is gone', async () => {
    const { panel, posted, receive, dispose } = setup();
    panel.webview.postMessage.mockClear();
    await receive({ cmd: 'net.getExchange', exchangeId: 'one', revision: 'r1' });
    await receive({ cmd: 'net.getExchange', exchangeId: 'missing' });
    await receive({ cmd: 'net.getExchange' });
    expect(posted()).toEqual([
      { cmd: 'net.exchange', configId: cfg.id, exchangeId: 'one', revision: 'r1', exchange: fullExchange },
      { cmd: 'net.exchange', configId: cfg.id, exchangeId: 'missing', revision: undefined, exchange: null },
    ]);
    dispose();
  });

  test('Copy as cURL uses the full request body, not the stripped list copy', async () => {
    const { receive, dispose } = setup();
    await receive({ cmd: 'net.copyCurl', exchangeId: 'one' });
    expect(vscode.env.clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining(`--data-raw '{"req":1}'`));
    dispose();
  });

  test('copies a full body from the store for the row context menu', async () => {
    const { receive, dispose } = setup();
    await receive({ cmd: 'net.copyBody', exchangeId: 'one', which: 'response' });
    expect(vscode.env.clipboard.writeText).toHaveBeenLastCalledWith('{"res":2}');
    (vscode.env.clipboard.writeText as jest.Mock).mockClear();
    await receive({ cmd: 'net.copyBody', exchangeId: 'missing', which: 'response' });
    expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    dispose();
  });

  test('HAR export carries the full body text', async () => {
    const { receive, dispose } = setup();
    jest.spyOn(vscode.window, 'showSaveDialog').mockResolvedValueOnce(vscode.Uri.file('/full.har'));
    await receive({ cmd: 'net.exportHar' });
    const har = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file('/full.har'))).toString());
    expect(har.log.entries[0].request.postData.text).toBe('{"req":1}');
    expect(har.log.entries[0].response.content.text).toBe('{"res":2}');
    dispose();
  });
});
