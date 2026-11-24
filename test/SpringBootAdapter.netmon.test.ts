import * as fs from 'fs';

// os.platform() caches its value and the TS namespace export is not
// spy-able, so swap the module to steer the adapter's win32 branch.
let mockPlatform: NodeJS.Platform | undefined;
jest.mock('os', () => {
  const actual = jest.requireActual('os');
  return { ...actual, platform: () => mockPlatform ?? actual.platform() };
});
import { Uri } from 'vscode';
import type { WorkspaceFolder } from 'vscode';
import { SpringBootAdapter } from '../src/adapters/spring-boot/SpringBootAdapter';
import type { RunConfig } from '../src/shared/types';
import { buildNetworkAgentArg, groovySingleQuoted, quoteForMavenJvmArguments, quoteForSplitArgs } from '../src/services/networkMonitoring/buildNetworkAgentArg';
import { splitArgs } from '../src/adapters/npm/splitArgs';

const adapter = new SpringBootAdapter();
const folder: WorkspaceFolder = { uri: Uri.file('/ws'), name: 'ws', index: 0 };

function config(mode: 'gradle' | 'maven' | 'java-main'): Extract<RunConfig, { type: 'spring-boot' }> {
  return {
    id: 'abc', name: 'app', type: 'spring-boot', projectPath: '', workspaceFolder: '',
    env: {}, programArgs: '--server.port=8081', vmArgs: '-Xmx1g',
    typeOptions: {
      launchMode: mode, buildTool: mode === 'gradle' ? 'gradle' : 'maven',
      gradleCommand: './gradlew', profiles: 'dev', mainClass: 'com.example.App',
      classpath: '/app/classes', jdkPath: '', module: '', gradlePath: '', mavenPath: '', buildRoot: '',
    },
  };
}

describe('SpringBootAdapter baseline without network agent', () => {
  test('monitor and debug outputs remain unchanged across launch modes', async () => {
    const outputs = [];
    for (const mode of ['gradle', 'maven', 'java-main'] as const) {
      const cfg = config(mode);
      const result = await adapter.prepareLaunch(cfg, folder, {
        debug: true, debugPort: 5099, monitor: true, monitorPort: 33343,
      });
      const script = result.extraArgs?.[1];
      const body = script ? fs.readFileSync(script, 'utf8') : undefined;
      const command = adapter.buildCommand(result.cfg ?? cfg, folder);
      const debug = adapter.getDebugConfig(cfg, folder);
      outputs.push({ mode, ...result, extraArgs: script ? ['--init-script', '<script>'] : undefined, body, command, debug });
      if (script) fs.unlinkSync(script);
    }
    expect(outputs).toMatchInlineSnapshot(`
[
  {
    "body": "allprojects {
  afterEvaluate {
    tasks.matching { it.name == 'bootRun' }.configureEach {
      jvmArgs '-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=*:5099'
      jvmArgs '-Dcom.sun.management.jmxremote=true'
      jvmArgs '-Dcom.sun.management.jmxremote.port=33343'
      jvmArgs '-Dcom.sun.management.jmxremote.rmi.port=33343'
      jvmArgs '-Dcom.sun.management.jmxremote.local.only=true'
      jvmArgs '-Dcom.sun.management.jmxremote.authenticate=false'
      jvmArgs '-Dcom.sun.management.jmxremote.ssl=false'
      jvmArgs '-Djava.rmi.server.hostname=127.0.0.1'
    }
  }
}
",
    "command": {
      "args": [
        "bootRun",
        "--args='--spring.profiles.active=dev --server.port=8081'",
      ],
      "command": "./gradlew",
    },
    "debug": {
      "hostName": "localhost",
      "name": "app",
      "port": 5005,
      "request": "attach",
      "timeout": 60000,
      "type": "java",
    },
    "env": {
      "JAVA_TOOL_OPTIONS": "-Xmx1g",
    },
    "extraArgs": [
      "--init-script",
      "<script>",
    ],
    "mode": "gradle",
  },
  {
    "body": undefined,
    "cfg": {
      "env": {},
      "id": "abc",
      "name": "app",
      "programArgs": "--server.port=8081",
      "projectPath": "",
      "type": "spring-boot",
      "typeOptions": {
        "buildRoot": "",
        "buildTool": "maven",
        "classpath": "/app/classes",
        "gradleCommand": "./gradlew",
        "gradlePath": "",
        "jdkPath": "",
        "launchMode": "maven",
        "mainClass": "com.example.App",
        "mavenPath": "",
        "module": "",
        "profiles": "dev",
      },
      "vmArgs": "-Xmx1g -Dcom.sun.management.jmxremote=true -Dcom.sun.management.jmxremote.port=33343 -Dcom.sun.management.jmxremote.rmi.port=33343 -Dcom.sun.management.jmxremote.local.only=true -Dcom.sun.management.jmxremote.authenticate=false -Dcom.sun.management.jmxremote.ssl=false -Djava.rmi.server.hostname=127.0.0.1",
      "workspaceFolder": "",
    },
    "command": {
      "args": [
        "spring-boot:run",
        "-Dspring-boot.run.profiles=dev",
        "-Dspring-boot.run.arguments='--server.port=8081'",
        "-Dspring-boot.run.jvmArguments='-Xmx1g -Dcom.sun.management.jmxremote=true -Dcom.sun.management.jmxremote.port=33343 -Dcom.sun.management.jmxremote.rmi.port=33343 -Dcom.sun.management.jmxremote.local.only=true -Dcom.sun.management.jmxremote.authenticate=false -Dcom.sun.management.jmxremote.ssl=false -Djava.rmi.server.hostname=127.0.0.1'",
      ],
      "command": "mvn",
    },
    "debug": {
      "hostName": "localhost",
      "name": "app",
      "port": 5005,
      "request": "attach",
      "timeout": 60000,
      "type": "java",
    },
    "env": {},
    "extraArgs": undefined,
    "mode": "maven",
  },
  {
    "body": undefined,
    "cfg": {
      "env": {},
      "id": "abc",
      "name": "app",
      "programArgs": "--server.port=8081",
      "projectPath": "",
      "type": "spring-boot",
      "typeOptions": {
        "buildRoot": "",
        "buildTool": "maven",
        "classpath": "/app/classes",
        "gradleCommand": "./gradlew",
        "gradlePath": "",
        "jdkPath": "",
        "launchMode": "java-main",
        "mainClass": "com.example.App",
        "mavenPath": "",
        "module": "",
        "profiles": "dev",
      },
      "vmArgs": "-Xmx1g -Dcom.sun.management.jmxremote=true -Dcom.sun.management.jmxremote.port=33343 -Dcom.sun.management.jmxremote.rmi.port=33343 -Dcom.sun.management.jmxremote.local.only=true -Dcom.sun.management.jmxremote.authenticate=false -Dcom.sun.management.jmxremote.ssl=false -Djava.rmi.server.hostname=127.0.0.1",
      "workspaceFolder": "",
    },
    "command": {
      "args": [
        "-Xmx1g",
        "-Dcom.sun.management.jmxremote=true",
        "-Dcom.sun.management.jmxremote.port=33343",
        "-Dcom.sun.management.jmxremote.rmi.port=33343",
        "-Dcom.sun.management.jmxremote.local.only=true",
        "-Dcom.sun.management.jmxremote.authenticate=false",
        "-Dcom.sun.management.jmxremote.ssl=false",
        "-Djava.rmi.server.hostname=127.0.0.1",
        "-cp",
        "/app/classes",
        "-Dspring.profiles.active=dev",
        "com.example.App",
        "--server.port=8081",
      ],
      "command": "java",
    },
    "debug": {
      "args": "--server.port=8081",
      "classPaths": [
        "/app/classes",
      ],
      "console": "integratedTerminal",
      "env": {},
      "mainClass": "com.example.App",
      "modulePaths": [],
      "name": "app",
      "projectName": "",
      "request": "launch",
      "shortenCommandLine": "auto",
      "sourcePaths": [],
      "type": "java",
      "vmArgs": "-Xmx1g -Dspring.profiles.active=dev",
    },
    "env": {},
    "extraArgs": undefined,
    "mode": "java-main",
  },
]
`);
  });
});

describe('SpringBootAdapter network agent', () => {
  test('gradle forwards agent to bootRun only', async () => {
    const ctx = { debug: false, networkAgent: { jarPath: '/ext/media/agent/rcm-network-agent.jar', port: 5000, configId: 'abc', mask: true } };
    const result = await adapter.prepareLaunch(config('gradle'), folder, ctx);
    expect(result.extraArgs?.[0]).toBe('--init-script');
    const script = result.extraArgs?.[1];
    if (!script) throw new Error('missing init script');
    try {
      expect(fs.readFileSync(script, 'utf8')).toContain("jvmArgs '-javaagent:/ext/media/agent/rcm-network-agent.jar=port=5000,id=abc,mask=1'");
      expect(result.env?.JAVA_TOOL_OPTIONS).not.toContain('javaagent');
    } finally {
      fs.unlinkSync(script);
    }
  });

  test('gradle debug script puts the agent before JDWP and escapes Windows paths', async () => {
    const networkAgent = { jarPath: 'C:\\Users\\A B\\ext\\rcm-network-agent.jar', port: 5000, configId: 'abc', mask: true };
    const result = await adapter.prepareLaunch(config('gradle'), folder, { debug: true, debugPort: 5099, networkAgent });
    const script = result.extraArgs?.[1];
    if (!script) throw new Error('missing init script');
    try {
      const body = fs.readFileSync(script, 'utf8');
      const agent = "jvmArgs '-javaagent:C:\\\\Users\\\\A B\\\\ext\\\\rcm-network-agent.jar=port=5000,id=abc,mask=1'";
      expect(body).toContain(agent);
      expect(body.indexOf(agent)).toBeLessThan(body.indexOf('jvmArgs \'-agentlib:jdwp='));
    } finally {
      fs.unlinkSync(script);
    }
  });

  test('maven retains spaces and backslashes in the plugin argument', async () => {
    const networkAgent = { jarPath: 'C:\\Users\\A B\\x.jar', port: 5000, configId: 'abc', mask: true };
    const cfg = config('maven');
    const result = await adapter.prepareLaunch(cfg, folder, { debug: false, networkAgent });
    expect(adapter.buildCommand(result.cfg ?? cfg).args).toContain(
      `-Dspring-boot.run.jvmArguments='-Xmx1g "-javaagent:C:\\Users\\A B\\x.jar=port=5000,id=abc,mask=1"'`,
    );
  });

  test('maven wraps a spaced Unix path in the shell-quoted property', async () => {
    const networkAgent = { jarPath: '/p a/x.jar', port: 5000, configId: 'abc', mask: true };
    const cfg = config('maven');
    const result = await adapter.prepareLaunch(cfg, folder, { debug: false, networkAgent });
    expect(adapter.buildCommand(result.cfg ?? cfg).args).toContain(
      `-Dspring-boot.run.jvmArguments='-Xmx1g "-javaagent:/p a/x.jar=port=5000,id=abc,mask=1"'`,
    );
  });

  describe('java-main shell-ready args', () => {
    const setPlatform = (p: NodeJS.Platform) => { mockPlatform = p; };
    afterEach(() => { mockPlatform = undefined; });

    // Mirrors RunTerminal.spawnChild: the argv is joined with spaces and run
    // through `bash -c`, which re-splits it.
    const shellTokens = (cmd: { command: string; args: string[] }) => splitArgs([cmd.command, ...cmd.args].join(' '));

    test('a spaced agent jar path survives the shell join as one token', async () => {
      setPlatform('linux');
      const networkAgent = { jarPath: '/tmp/rcm ext dir/rcm-network-agent.jar', port: 5000, configId: 'abc', mask: true };
      const cfg = config('java-main');
      const result = await adapter.prepareLaunch(cfg, folder, { debug: false, networkAgent });
      const cmd = adapter.buildCommand(result.cfg ?? cfg);
      const agent = '-javaagent:/tmp/rcm ext dir/rcm-network-agent.jar=port=5000,id=abc,mask=1';
      expect(cmd.args).toContain(`'${agent}'`);
      expect(shellTokens(cmd)).toEqual([
        'java', '-Xmx1g', agent, '-cp', '/app/classes', '-Dspring.profiles.active=dev', 'com.example.App', '--server.port=8081',
      ]);
    });

    test('Windows agent path is single-quoted on POSIX and keeps its backslashes', async () => {
      setPlatform('darwin');
      const networkAgent = { jarPath: 'C:\\Users\\A B\\x.jar', port: 5000, configId: 'abc', mask: false };
      const cfg = config('java-main');
      const result = await adapter.prepareLaunch(cfg, folder, { debug: false, networkAgent });
      const cmd = adapter.buildCommand(result.cfg ?? cfg);
      expect(cmd.args).toContain(`'-javaagent:C:\\Users\\A B\\x.jar=port=5000,id=abc,mask=0'`);
      expect(shellTokens(cmd)).toContain('-javaagent:C:\\Users\\A B\\x.jar=port=5000,id=abc,mask=0');
    });

    test('a spaced classpath is quoted; whitespace-free elements are left alone', () => {
      setPlatform('linux');
      const cfg = config('java-main');
      cfg.vmArgs = '-Xmx1g -Dhome=$HOME';
      cfg.typeOptions.classpath = '/my app/classes:/lib/a.jar';
      const cmd = adapter.buildCommand(cfg);
      expect(cmd.args).toEqual([
        '-Xmx1g', '-Dhome=$HOME', '-cp', `'/my app/classes:/lib/a.jar'`,
        '-Dspring.profiles.active=dev', 'com.example.App', '--server.port=8081',
      ]);
      expect(shellTokens(cmd)).toContain('/my app/classes:/lib/a.jar');
    });

    test('quotes spaced program args and embedded single quotes on POSIX', () => {
      setPlatform('linux');
      const cfg = config('java-main');
      cfg.programArgs = `"--greeting=it's a b" --plain`;
      const cmd = adapter.buildCommand(cfg);
      expect(cmd.args.slice(-2)).toEqual([`'--greeting=it'\\''s a b'`, '--plain']);
    });

    test('win32 wraps spaced elements in double quotes and escapes embedded quotes', async () => {
      setPlatform('win32');
      const networkAgent = { jarPath: 'C:\\Users\\John Doe\\x.jar', port: 5000, configId: 'abc', mask: true };
      const cfg = config('java-main');
      cfg.typeOptions.classpath = 'C:\\my app\\classes;C:\\lib\\a.jar';
      cfg.programArgs = `'say "hi" there' --plain`;
      const result = await adapter.prepareLaunch(cfg, folder, { debug: false, networkAgent });
      const cmd = adapter.buildCommand(result.cfg ?? cfg);
      expect(cmd.args).toEqual([
        '-Xmx1g',
        '"-javaagent:C:\\Users\\John Doe\\x.jar=port=5000,id=abc,mask=1"',
        '-cp', '"C:\\my app\\classes;C:\\lib\\a.jar"',
        '-Dspring.profiles.active=dev', 'com.example.App',
        '"say \\"hi\\" there"', '--plain',
      ]);
    });
  });

  test('java-main debug preserves a quoted network agent argument', () => {
    const arg = '-javaagent:C:\\Users\\A B\\x.jar=port=5000,id=abc,mask=0';
    const debug = adapter.getDebugConfig(config('java-main'), folder, { networkAgentArg: arg });
    expect(debug.vmArgs).toBe(`-Xmx1g -Dspring.profiles.active=dev "${arg}"`);
  });

  test('invalid config identifiers are rejected', async () => {
    const networkAgent = { jarPath: '/agent.jar', port: 5000, configId: 'a b', mask: true };
    await expect(adapter.prepareLaunch(config('maven'), folder, { debug: false, networkAgent })).rejects.toThrow();
  });

  test('argument helpers preserve their parser-specific escapes', () => {
    const arg = '-javaagent:C:\\A B\\a"b\'c.jar=port=5000,id=abc,mask=1';
    expect(splitArgs(quoteForSplitArgs(arg))).toEqual([arg]);
    expect(groovySingleQuoted(arg)).toBe(`'-javaagent:C:\\\\A B\\\\a"b\\'c.jar=port=5000,id=abc,mask=1'`);
    expect(quoteForMavenJvmArguments('-javaagent:C:\\agent.jar')).toBe('-javaagent:C:\\agent.jar');
    expect(buildNetworkAgentArg({ jarPath: '/a.jar', port: 42, configId: 'a_b-1', mask: false }))
      .toBe('-javaagent:/a.jar=port=42,id=a_b-1,mask=0');
  });
});
