import { readFileSync } from 'fs';
import { resolve } from 'path';

test('packages the network agent while excluding its sources', () => {
  const patterns = readFileSync(resolve(__dirname, '../.vscodeignore'), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const excluded = (file: string) => patterns.reduce((ignored, pattern) => {
    const negated = pattern.startsWith('!');
    const rule = negated ? pattern.slice(1) : pattern;
    const matches = rule === file || (rule.endsWith('/**') && file.startsWith(rule.slice(0, -2)))
      || (rule.endsWith('/') && file.startsWith(rule));
    return matches ? !negated : ignored;
  }, false);
  expect(patterns).toContain('network-agent/**');
  expect(excluded('network-agent/src/main/java/Agent.java')).toBe(true);
  expect(excluded('scripts/netmon-it.mjs')).toBe(true);
  expect(excluded('.omo/evidence/private.log')).toBe(true);
  expect(excluded('media/agent/rcm-network-agent.jar')).toBe(false);
});
