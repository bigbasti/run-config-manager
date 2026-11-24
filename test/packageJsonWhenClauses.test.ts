import * as fs from 'fs';
import * as path from 'path';

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const entries: { command: string; when: string }[] = manifest.contributes.menus['view/item/context'];

function visible(context: string): Set<string> {
  return new Set(entries.filter(entry => {
    const patterns = [...entry.when.matchAll(/viewItem =~ \/(.+?)\/(?:\s|$)/g)];
    return patterns.length > 0 && patterns.every(match => new RegExp(match[1]).test(context));
  }).map(entry => entry.command));
}

test.each([
  ['configIdle:maven', false],
  ['configIdle:maven:springboot', true],
  ['configIdle:gradle:springboot:grouped', true],
  ['configIdle:springboot', true],
  ['configIdleNoDebug:npm', false],
  ['configIdle:python', false],
  ['configIdle:go:grouped', false],
])('network run visibility for %s', (context, expected) => {
  expect(visible(context).has('runConfig.runNetworkMonitored')).toBe(expected);
});

test.each([
  ['configRunning:maven:springboot:netmon', true],
  ['configRunning:gradle:springboot:grouped:netmon', true],
  ['configRunning:maven:springboot:monitored', false],
  ['configRunning:maven:springboot', false],
])('running actions remain visible for %s', (context, network) => {
  const commands = visible(context);
  expect(commands.has('runConfig.stop')).toBe(true);
  expect(commands.has('runConfig.restart')).toBe(true);
  expect(commands.has('runConfig.openNetworkMonitor')).toBe(network);
});

test('preserves JVM monitoring and Maven build actions', () => {
  expect(visible('configIdle:maven').has('runConfig.runMonitored')).toBe(true);
  expect(visible('configIdle:maven:springboot').has('runConfig.runMonitored')).toBe(true);
  expect(visible('configRunning:maven:springboot:netmon').has('runConfig.buildAction.maven.build')).toBe(true);
});
