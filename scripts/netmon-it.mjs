#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? new URL('..', import.meta.url).pathname, '..');
const mvn = process.env.MVN || 'mvn';
const agent = resolve(root, 'media/agent/rcm-network-agent.jar');
const noListener = process.argv.includes('--no-listener');
const fixtures = ['boot2', 'boot3', 'boot3-webflux'];

function build(pom, args = []) {
  execFileSync(mvn, ['-q', '-f', resolve(root, pom), 'package', ...args], { cwd: root, stdio: 'inherit' });
}

function awaitCondition(test, label, timeout = 30000) {
  return new Promise((resolvePromise, reject) => {
    const deadline = Date.now() + timeout;
    const check = () => {
      try {
        const value = test();
        if (value) return resolvePromise(value);
      } catch (error) { return reject(error); }
      if (Date.now() >= deadline) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(check, 25);
    };
    check();
  });
}

async function runFixture(fixture) {
  const events = [];
  const sockets = new Set();
  const listener = createServer(socket => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    let pending = '';
    socket.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) if (line.trim()) events.push(JSON.parse(line));
    });
    socket.on('close', () => sockets.delete(socket));
  });
  let app;
  try {
    let receiverPort = 0;
    if (!noListener) {
      await new Promise((done, reject) => listener.once('error', reject).listen(0, '127.0.0.1', done));
      receiverPort = listener.address().port;
    } else {
      const probe = createServer();
      await new Promise(done => probe.listen(0, '127.0.0.1', done));
      receiverPort = probe.address().port;
      await new Promise(done => probe.close(done));
    }
    const java = fixture === 'boot2' && process.env.JAVA8_HOME ? resolve(process.env.JAVA8_HOME, 'bin/java') : 'java';
    console.log(`${fixture}: java=${java} receiver=${noListener ? 'absent' : receiverPort}`);
    app = spawn(java, [`-javaagent:${agent}=port=${receiverPort},id=it,mask=1`, '-jar', resolve(root, `network-agent/it/${fixture}/target/app.jar`), '--server.port=0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    app.stdout.on('data', chunk => { stdout += chunk; });
    app.stderr.on('data', chunk => { stderr += chunk; });
    app.once('exit', (code, signal) => { if (!stdout.includes('Started ')) console.error(`${fixture} exited ${code}/${signal}: ${stderr}\n${stdout}`); });
    const port = await awaitCondition(() => {
      if (app.exitCode !== null) throw new Error(`${fixture} exited: ${stderr}\n${stdout}`);
      if (!/Started \S+ in/.test(stdout)) return null;
      const match = stdout.match(/(?:Tomcat started on port|Netty started on port)(?:\(s\))?:?\s*(\d+)/i)
        ?? stdout.match(/Netty started on port (\d+)/i);
      return match && Number(match[1]);
    }, `${fixture} startup`, 60000);
    console.log(`${fixture}: startup port=${port}; telemetry=${JSON.stringify(events.map(event => event.type))}`);
    const base = `http://127.0.0.1:${port}`;
    const payload = '{"message":"hello"}';
    const echo = await fetch(`${base}/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' }, body: payload });
    assert.equal(echo.status, 200);
    assert.equal(await echo.text(), payload);
    const outbound = await fetch(`${base}/outbound?target=${encodeURIComponent(`${base}/big`)}`);
    assert.equal(outbound.status, 200, `${fixture}: outbound failed: ${await outbound.clone().text()} stderr=${stderr} stdout=${stdout}`);
    assert.equal((await outbound.text()).length, 307200);
    if (fixture === 'boot3') {
      const direct = await fetch(`${base}/outbound-direct`);
      assert.equal(direct.status, 200, `${fixture}: outbound-direct failed: ${await direct.clone().text()}`);
      assert.equal(await direct.text(), '200');
    }
    const notAllowed = await fetch(`${base}/echo`);
    assert.equal(notAllowed.status, 405);
    await notAllowed.text();
    if (fixture !== 'boot3-webflux') {
      const guarded = await fetch(`${base}/guarded`);
      assert.equal(guarded.status, 401);
      await guarded.text();
    }
    const big = await fetch(`${base}/big`);
    assert.equal(big.status, 200);
    assert.equal((await big.text()).length, 307200);
    const startedSse = performance.now();
    const sse = await fetch(`${base}/sse`);
    assert.equal(sse.status, 200);
    const first = await sse.body.getReader().read();
    assert.ok(first.value?.length, `${fixture}: no SSE chunk`);
    assert.ok(performance.now() - startedSse < 150, `${fixture}: SSE first chunk too slow`);
    if (noListener) {
      console.log(`${fixture}: app unaffected without receiver: OK`);
    } else {
      const starts = () => events.filter(event => event.type === 'start');
      const ends = () => events.filter(event => event.type === 'end');
      await awaitCondition(() => events.some(event => event.type === 'hello') && starts().some(event => event.url.includes('/echo')) && ends().length >= 3, `${fixture} telemetry: ${JSON.stringify(events)} stderr=${stderr}`);
      const inbound = starts().find(event => event.direction === 'inbound' && event.url.includes('/echo'));
      assert.ok(inbound, `${fixture}: inbound echo missing; starts=${JSON.stringify(starts())}`);
      assert.equal(inbound.client, fixture === 'boot3-webflux' ? 'webflux' : 'servlet');
      assert.ok(inbound.requestHeaders.some(([name, value]) => name.toLowerCase() === 'authorization' && value === '***'), `${fixture}: Authorization not masked`);
      if (fixture !== 'boot3-webflux') {
      await awaitCondition(() => events.some(event => event.type === 'config' && event.properties?.some(property => property.key === 'server.tomcat.connection-timeout' && property.value === '15s')), `${fixture} config; observed ${JSON.stringify(events.filter(event => event.type === 'config'))}; stderr=${stderr}`);
        const echoEnd = ends().find(event => event.x === inbound.x);
        assert.equal(echoEnd?.requestBody?.text, payload, `${fixture}: request body`);
        assert.equal(echoEnd?.responseBody?.text, payload, `${fixture}: response body`);
        const outboundInbound = starts().find(event => event.direction === 'inbound' && event.url.includes('/outbound'));
        assert.ok(starts().some(event => event.direction === 'outbound' && event.parentId === outboundInbound?.x), `${fixture}: outbound parentId`);
        const bigInbound = starts().find(event => event.direction === 'inbound' && event.url.endsWith('/big'));
        const bigEnd = ends().find(event => event.x === bigInbound?.x);
        assert.equal(bigEnd?.responseBody?.truncated, true, `${fixture}: big response not truncated`);
        assert.equal(bigEnd?.responseBody?.captured, 262144);
        // The error page is rendered before the 405 reaches the client, so a phantom ERROR-dispatch start
        // would already be queued ahead of the direct /big request that follows it.
        await awaitCondition(() => {
          const bigs = starts().filter(event => event.direction === 'inbound' && event.url.endsWith('/big'));
          return bigs.length >= 2 && ends().some(event => event.x === bigs[bigs.length - 1].x);
        }, `${fixture} direct /big end`);
        const getEcho = starts().filter(event => event.direction === 'inbound' && event.method === 'GET' && event.url.includes('/echo'));
        assert.equal(getEcho.length, 1, `${fixture}: expected one inbound GET /echo; starts=${JSON.stringify(starts())}`);
        assert.equal(ends().find(event => event.x === getEcho[0].x)?.status, 405, `${fixture}: GET /echo status`);
        const phantoms = starts().filter(event => event.direction === 'inbound' && (event.url === 'null' || event.url.includes('/error')));
        assert.equal(phantoms.length, 0, `${fixture}: phantom error-dispatch exchange: ${JSON.stringify(phantoms)}`);
        // A filter-only 401 reaches a servlet solely via the ERROR dispatch; it must still show once, under the real URL.
        const guarded = starts().filter(event => event.direction === 'inbound' && event.url === `${base}/guarded`);
        assert.equal(guarded.length, 1, `${fixture}: expected one inbound /guarded; starts=${JSON.stringify(starts())}`);
        assert.equal(ends().find(event => event.x === guarded[0].x)?.status, 401, `${fixture}: /guarded status`);
        if (fixture === 'boot3') {
          // A bare HttpURLConnection is recorded by the agent itself (not under a Spring client), exactly once,
          // and C-3 demands timeouts be null or carry all five keys (the extension drops partial objects).
          const directInbound = starts().find(event => event.direction === 'inbound' && event.url.includes('/outbound-direct'));
          assert.ok(directInbound, `${fixture}: inbound /outbound-direct missing`);
          const direct = await awaitCondition(() => {
            const found = starts().filter(event => event.client === 'url-connection');
            return found.length && ends().some(event => event.x === found[0].x) ? found : null;
          }, `${fixture} url-connection end; starts=${JSON.stringify(starts())}`);
          assert.equal(direct.length, 1, `${fixture}: expected exactly one url-connection start; got ${JSON.stringify(direct)}`);
          assert.equal(direct[0].parentId, directInbound.x, `${fixture}: url-connection parentId`);
          assert.equal(direct[0].url, `${base}/hello`);
          const { timeouts } = direct[0];
          if (timeouts !== null) {
            assert.deepEqual(Object.keys(timeouts).sort(), ['callMs', 'connectMs', 'connectionRequestMs', 'readMs', 'writeMs'], `${fixture}: timeouts keys ${JSON.stringify(timeouts)}`);
            for (const value of Object.values(timeouts)) assert.ok(value === null || typeof value === 'number', `${fixture}: timeouts value ${JSON.stringify(timeouts)}`);
          }
          assert.equal(ends().find(event => event.x === direct[0].x)?.status, 200, `${fixture}: url-connection status`);
        }
      }
      console.log(`${fixture}: hello, inbound, masking, capture: OK`);
    }
    assert.ok(!stderr.includes('[rcm-netmon]') && !stderr.includes('com.runconfig.netmon'), `${fixture}: agent stderr: ${stderr}`);
  } finally {
    if (app && app.exitCode === null) {
      app.kill('SIGTERM');
      await Promise.race([new Promise(done => app.once('exit', done)), new Promise(done => setTimeout(() => { app.kill('SIGKILL'); done(); }, 5000))]);
    }
    for (const socket of sockets) socket.destroy();
    if (listener.listening) await new Promise(done => listener.close(done));
  }
}

try {
  build('network-agent/pom.xml');
  copyFileSync(resolve(root, 'network-agent/target/rcm-network-agent.jar'), agent);
  for (const fixture of fixtures) build(`network-agent/it/${fixture}/pom.xml`, ['-DskipTests']);
  for (const fixture of fixtures) await runFixture(fixture);
  console.log('Agent integration: OK');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
