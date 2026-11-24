import { spawn, spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { resolve } from 'path';
import * as vscode from 'vscode';
import { NetworkMonitoringService } from '../src/services/NetworkMonitoringService';
import { toHar } from '../src/shared/har';
import { toCurl } from '../src/shared/curl';
import type { NetworkMonitorSnapshot } from '../src/shared/networkTypes';

const root = resolve(__dirname, '..');
const fixture = resolve(root, 'network-agent/it/boot3/target/app.jar');
const enabled = process.env.RCM_NETMON_E2E === '1' && existsSync(fixture)
  && spawnSync('java', ['-version'], { stdio: 'ignore' }).status === 0;

(enabled ? describe : describe.skip)('network monitor end-to-end', () => {
  test('captures and exports real servlet and outbound traffic', async () => {
    const service = new NetworkMonitoringService(vscode.Uri.file(root));
    const port = await service.listenPort();
    service.expect('e2e');
    const app = spawn('java', [`-javaagent:${service.agentPath}=port=${port},id=e2e,mask=1`,
      '-jar', fixture, '--server.port=0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    app.stdout.on('data', chunk => { output += String(chunk); });
    app.stderr.on('data', chunk => { output += String(chunk); });
    try {
      const appPort = await new Promise<number>((resolvePort, reject) => {
        const timer = setTimeout(() => reject(new Error(`Boot startup timed out: ${output}`)), 60000);
        const onData = () => {
          const match = output.match(/Tomcat started on port(?:\(s\))?:?\s*(\d+)/i);
          if (match && /Started \S+ in/.test(output)) {
            clearTimeout(timer);
            app.stdout.off('data', onData);
            resolvePort(Number(match[1]));
          }
        };
        app.stdout.on('data', onData);
        app.once('exit', code => { clearTimeout(timer); reject(new Error(`Boot exited ${code}: ${output}`)); });
      });
      const base = `http://127.0.0.1:${appPort}`;
      const echo = await fetch(`${base}/echo`, { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer secret',
      }, body: '{"message":"hello"}' });
      expect(await echo.text()).toBe('{"message":"hello"}');
      const outbound = await fetch(`${base}/outbound?target=${encodeURIComponent(`${base}/big`)}`);
      expect(outbound.status).toBe(200);
      await outbound.text();
      const direct = await fetch(`${base}/outbound-direct`);
      expect(direct.status).toBe(200);
      expect(await direct.text()).toBe('200');
      const snapshot = await new Promise<NetworkMonitorSnapshot>((resolveSnapshot, reject) => {
        const timer = setTimeout(() => { subscription.dispose(); reject(new Error(`Telemetry timed out: ${output}`)); }, 15000);
        const check = () => {
          const current = service.snapshot('e2e');
          const inbound = current?.exchanges.find(ex => ex.direction === 'inbound' && ex.url.includes('/outbound'));
          const linked = current?.exchanges.some(ex => ex.direction === 'outbound' && ex.parentId === inbound?.id && ex.state === 'complete');
          const post = current?.exchanges.some(ex => ex.method === 'POST' && ex.url.endsWith('/echo') && ex.state === 'complete');
          const directInbound = current?.exchanges.find(ex => ex.direction === 'inbound' && ex.url.includes('/outbound-direct') && ex.state === 'complete');
          const directDone = current?.exchanges.some(ex => ex.client === 'url-connection' && ex.parentId === directInbound?.id && ex.state === 'complete');
          if (current && linked && post && directDone && current.config?.properties.some(p => p.key === 'server.tomcat.connection-timeout')) {
            clearTimeout(timer); subscription.dispose(); resolveSnapshot(current);
          }
        };
        const subscription = service.onChanged(check);
        check();
      });
      const post = snapshot.exchanges.find(ex => ex.method === 'POST' && ex.url.endsWith('/echo'));
      expect(post).toBeDefined();
      if (!post) throw new Error('POST exchange missing');
      expect(post.requestHeaders).toContainEqual(['authorization', '***']);
      expect(toCurl(post)).toContain("curl -X 'POST'");
      expect(JSON.parse(JSON.stringify(toHar(snapshot, 'test'))).log.entries.length).toBeGreaterThanOrEqual(2);
      // A direct HttpURLConnection emits a partial timeouts object; it must survive parsing (F1-C1).
      const directInbound = snapshot.exchanges.find(ex => ex.direction === 'inbound' && ex.url.includes('/outbound-direct'));
      const urlConnection = snapshot.exchanges.filter(ex => ex.client === 'url-connection');
      expect(urlConnection).toHaveLength(1);
      expect(urlConnection[0]).toMatchObject({
        direction: 'outbound', method: 'GET', parentId: directInbound?.id, status: 200, state: 'complete',
        timeouts: { connectMs: 2000, readMs: 5000, writeMs: null, callMs: null, connectionRequestMs: null },
      });
      expect(urlConnection[0]?.url).toMatch(/\/hello$/);
      expect(service.state('e2e')?.status).toBe('live');
    } finally {
      service.dispose();
      if (app.exitCode === null && app.signalCode === null) {
        const stopped = new Promise<void>(resolveExit => app.once('exit', () => resolveExit()));
        app.kill('SIGTERM');
        const killer = setTimeout(() => app.kill('SIGKILL'), 5000);
        await stopped;
        clearTimeout(killer);
      }
    }
  }, 90000);
});
