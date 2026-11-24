import * as net from 'net';
import * as path from 'path';
import { once } from 'events';
import { Uri } from 'vscode';
import { NetworkMonitoringService } from '../src/services/NetworkMonitoringService';

const root = path.resolve(__dirname, '..');
const hello = (id: string, pid = 1) => ({ type: 'hello', id, pid, javaVersion: '17', springBootVersion: null, agentVersion: '1' });
const start = (x: string) => ({ type: 'start', x, parentId: null, direction: 'outbound', client: 'okhttp', method: 'GET', url: 'http://example.test/', startTime: 1, thread: 'main', requestHeaders: [], timeouts: null });
const end = (x: string, status: number | null = 200, error: string | null = null) => ({ type: 'end', x, status, error, durationMs: 5, ttfbMs: 2, responseHeaders: [], requestBody: null, responseBody: null, remoteAddress: null });
const body = (text: string) => ({ contentType: 'text/plain', size: Buffer.byteLength(text), captured: Buffer.byteLength(text), truncated: false, encoding: 'utf8', text, skipped: null });
const lines = (...messages: object[]) => messages.map(m => JSON.stringify(m) + '\n').join('');

async function connect(port: number): Promise<net.Socket> {
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  return socket;
}

function changed(svc: NetworkMonitoringService, id: string, predicate: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { subscription.dispose(); reject(new Error(`Timed out waiting for ${id}`)); }, 2000);
    const subscription = svc.onChanged(configId => {
      if (configId === id && predicate()) { clearTimeout(timer); subscription.dispose(); resolve(); }
    });
  });
}

describe('NetworkMonitoringService', () => {
  let svc: NetworkMonitoringService;
  afterEach(() => svc?.dispose());

  test('routes connections by id and shares the loopback listener', async () => {
    svc = new NetworkMonitoringService(Uri.file(root));
    const [port, samePort] = await Promise.all([svc.listenPort(), svc.listenPort()]);
    svc.expect('a'); svc.expect('b');
    const a = await connect(port); const b = await connect(port);
    const ready = changed(svc, 'b', () => svc.snapshot('b')?.exchanges.length === 1);
    a.write(lines(hello('a'), start('one'))); b.write(lines(hello('b'), start('two')));
    await ready;
    expect(port).toBe(samePort);
    expect(svc.snapshot('a')?.exchanges.map(e => e.id)).toEqual(['one']);
    expect(svc.snapshot('b')?.exchanges.map(e => e.id)).toEqual(['two']);
    expect(svc.agentPath).toBe(path.join(root, 'media', 'agent', 'rcm-network-agent.jar'));
  });

  test('rejects unknown and duplicate agents without replacing the live socket', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const unknown = await connect(port); const unknownClose = once(unknown, 'close'); unknown.write(lines(hello('unknown'))); await unknownClose;
    const first = await connect(port); const ready = changed(svc, 'a', () => svc.state('a')?.status === 'live');
    first.write(lines(hello('a', 1))); await ready;
    const second = await connect(port); const secondClose = once(second, 'close'); second.write(lines(hello('a', 2))); await secondClose;
    expect(svc.snapshot('a')?.hello?.pid).toBe(1);
  });

  test('rebinds after loss and does not let the old socket close reset a new run', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const first = await connect(port); let signal = changed(svc, 'a', () => svc.state('a')?.status === 'live');
    first.write(lines(hello('a', 1))); await signal;
    signal = changed(svc, 'a', () => svc.state('a')?.status === 'lost'); first.destroy(); await signal;
    const second = await connect(port); signal = changed(svc, 'a', () => svc.snapshot('a')?.hello?.pid === 2);
    second.write(lines(hello('a', 2))); await signal;
    expect(svc.state('a')?.status).toBe('live');
    svc.expect('a');
    expect(svc.state('a')?.status).toBe('connecting');
  });

  test('receives exchanges after a lost connection reconnects with hello', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const first = await connect(port); let signal = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 1);
    first.write(lines(hello('a'), start('before'))); await signal;
    signal = changed(svc, 'a', () => svc.state('a')?.status === 'lost'); first.destroy(); await signal;
    const second = await connect(port); signal = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 2);
    second.write(lines(hello('a'), start('after'), end('after'))); await signal;
    expect(svc.snapshot('a')).toMatchObject({ status: 'live', exchanges: [{ id: 'before' }, { id: 'after', status: 200, state: 'complete' }] });
  });

  test('merges end and body messages, timeout override, config, stats and errors', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const socket = await connect(port);
    const timeouts = { connectMs: 10, readMs: 20, writeMs: null, callMs: null, connectionRequestMs: null };
    const ready = changed(svc, 'a', () => svc.snapshot('a')?.dropped === 3);
    socket.write(lines(hello('a'), start('1'), start('2'), start('3'), end('1', 503), end('2', null, 'timeout'),
      { ...end('3'), timeouts }, { type: 'body', x: '1', which: 'response', body: body('hello') },
      { type: 'config', springBootVersion: '3', serverPort: '8080', contextPath: '', properties: [], system: [] },
      { type: 'stats', queued: 0, dropped: 3 }));
    await ready;
    const snap = svc.snapshot('a');
    expect(snap?.exchanges[0]).toMatchObject({ state: 'complete', status: 503, responseBody: { text: 'hello' } });
    expect(snap?.exchanges[1].state).toBe('error');
    expect(snap?.exchanges[2].timeouts).toEqual(timeouts);
    expect(snap?.config?.serverPort).toBe('8080');
    expect(svc.state('a')).toMatchObject({ configId: 'a', status: 'live', exchangeCount: 3, errorCount: 2 });
  });

  test('evicts the oldest exchange when more than 1000 starts arrive', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const socket = await connect(port); const ready = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 1001);
    socket.write(lines(hello('a'), ...Array.from({ length: 1001 }, (_, i) => start(String(i))))); await ready;
    expect(svc.snapshot('a')).toMatchObject({ totalSeen: 1001, exchanges: expect.arrayContaining([expect.objectContaining({ id: '1000' })]) });
    expect(svc.snapshot('a')?.exchanges).toHaveLength(1000);
    expect(svc.snapshot('a')?.exchanges[0].id).toBe('1');
  });

  test('evicts oldest body text by UTF-8 bytes and updates the budget on replacement', async () => {
    svc = new NetworkMonitoringService(Uri.file(root), { maxExchanges: 10, maxBodyBytes: 5 });
    const port = await svc.listenPort(); svc.expect('a'); const socket = await connect(port);
    const ready = changed(svc, 'a', () => svc.snapshot('a')?.exchanges[1]?.responseBody?.text === 'abc');
    socket.write(lines(hello('a'), start('1'), start('2'),
      { type: 'body', x: '1', which: 'request', body: body('éé') },
      { type: 'body', x: '2', which: 'response', body: body('abc') })); await ready;
    expect(svc.snapshot('a')?.exchanges[0].requestBody).toMatchObject({ text: null, evicted: true });
    expect(svc.snapshot('a')?.exchanges[1].responseBody?.text).toBe('abc');
    const replaced = changed(svc, 'a', () => svc.snapshot('a')?.exchanges[1]?.responseBody?.text === 'é');
    socket.write(lines({ type: 'body', x: '2', which: 'response', body: body('é') })); await replaced;
    expect(svc.snapshot('a')?.exchanges[1].responseBody?.text).toBe('é');
  });

  test('throttles rapid updates and delivers the final snapshot', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const socket = await connect(port); const events: string[] = []; svc.onChanged(id => events.push(id));
    const ready = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 50);
    socket.write(lines(hello('a'), ...Array.from({ length: 50 }, (_, i) => start(String(i))))); await ready;
    expect(events.length).toBeLessThanOrEqual(2);
    expect(svc.snapshot('a')?.totalSeen).toBe(50);
  });

  test('ignores malformed and unknown exchange messages, retains snapshot after detach and clears it', async () => {
    svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort(); svc.expect('a');
    const socket = await connect(port); const ready = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 1);
    socket.write(lines(hello('a')) + '{garbage\n' + lines(end('missing'), { type: 'body', x: 'missing', which: 'request', body: body('x') }, start('1'))); await ready;
    svc.detach('a'); expect(svc.state('a')).toBeUndefined();
    expect(svc.snapshot('a')).toMatchObject({ status: 'stopped', totalSeen: 1 });
    svc.clear('a'); expect(svc.snapshot('a')?.exchanges).toEqual([]);
    svc.forget('a'); expect(svc.snapshot('a')).toBeUndefined();
  });

  test('destroys a socket whose unterminated line exceeds the cap, before and after hello', async () => {
    svc = new NetworkMonitoringService(Uri.file(root), { maxExchanges: 10, maxBodyBytes: 1000, maxLineBytes: 64 });
    const port = await svc.listenPort(); svc.expect('a');
    const anonymous = await connect(port); const anonymousClose = once(anonymous, 'close');
    anonymous.write('x'.repeat(65)); await anonymousClose;
    const agent = await connect(port); const live = changed(svc, 'a', () => svc.state('a')?.status === 'live');
    agent.write(lines(hello('a'))); await live;
    const lost = changed(svc, 'a', () => svc.state('a')?.status === 'lost');
    agent.write('{"type":"start"'.padEnd(80, ' ')); await lost;
  });

  test('keeps lines at the cap and accepts them once terminated', async () => {
    svc = new NetworkMonitoringService(Uri.file(root), { maxExchanges: 10, maxBodyBytes: 1000, maxLineBytes: 4096 });
    const port = await svc.listenPort(); svc.expect('a'); const socket = await connect(port);
    const ready = changed(svc, 'a', () => svc.snapshot('a')?.totalSeen === 1);
    const line = lines(hello('a'), start('1'));
    socket.write(line.slice(0, 10)); socket.write(line.slice(10)); await ready;
    expect(svc.state('a')?.status).toBe('live');
  });

  test('destroys a connection that sends no hello within the timeout, but not a bound one', async () => {
    svc = new NetworkMonitoringService(Uri.file(root), { maxExchanges: 10, maxBodyBytes: 1000, helloTimeoutMs: 50 });
    const port = await svc.listenPort(); svc.expect('a');
    const silent = await connect(port); const silentClose = once(silent, 'close');
    const agent = await connect(port); const live = changed(svc, 'a', () => svc.state('a')?.status === 'live');
    agent.write(lines(hello('a'))); await live;
    await silentClose;
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(svc.state('a')?.status).toBe('live');
  });

  test('uses a 5 s hello timeout by default', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      svc = new NetworkMonitoringService(Uri.file(root)); const port = await svc.listenPort();
      const silent = net.connect(port, '127.0.0.1'); await once(silent, 'connect');
      const closed = once(silent, 'close');
      // Let the server-side 'connection' event run so its timer is registered.
      while (jest.getTimerCount() === 0) await new Promise(resolve => setImmediate(resolve));
      jest.advanceTimersByTime(4999);
      expect(silent.destroyed).toBe(false);
      jest.advanceTimersByTime(1);
      await closed;
    } finally {
      jest.useRealTimers();
    }
  });
});
