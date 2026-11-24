import * as vscode from 'vscode';
import type { RunConfigService } from '../services/RunConfigService';
import type { ConfigStore } from '../services/ConfigStore';
import type { ExecutionService } from '../services/ExecutionService';
import type { DebugService } from '../services/DebugService';
import type { AdapterRegistry } from '../adapters/AdapterRegistry';
import type { DockerService } from '../services/DockerService';
import type { GroupService } from '../services/GroupService';
import type { DependencyOrchestrator, OrchestrationStatus } from '../services/DependencyOrchestrator';
import type { NativeRunnerService } from '../services/NativeRunnerService';
import type { MonitoringService } from '../services/MonitoringService';
import type { NodeMonitoringService, NodeMonitoringState } from '../services/NodeMonitoringService';
import type { NetworkMonitoringService } from '../services/NetworkMonitoringService';
import { parseDependencyRef, rcmRef } from '../services/dependencyCandidates';
import { resolveBuildContext, resolveNpmContext, resolvePythonContext, resolveGoContext } from '../services/buildActions';
import { buildCommandPreview } from '../shared/buildCommandPreview';
import type { RunConfig, InvalidConfigEntry } from '../shared/types';
import { iconForConfig, brandIconUri } from './iconForConfig';
import { checkConfigHealth, peekConfigHealth, type ConfigHealth } from '../services/configHealth';
import type { CollapseStateStore } from '../services/CollapseStateStore';
import { log } from '../utils/logger';

export type Node =
  | { kind: 'folder'; folderKey: string; label: string }
  | { kind: 'typeGroup'; folderKey: string; type: RunConfig['type']; label: string; count: number }
  // User-defined folder (configs whose `group` matches `path` or some
  // descendant). Folder icon, listed BELOW the bare/ungrouped configs
  // so users see their loose configs first. Right-click actions: run
  // sequential/parallel, rename, delete (deletion only clears the
  // field — configs survive). `count` is the recursive count of
  // configs in this folder and all descendant folders, so the user
  // sees the full subtree size at a glance.
  | { kind: 'group'; folderKey: string; path: string; name: string; count: number }
  | { kind: 'config'; folderKey: string; config: RunConfig }
  // Visual gap rendered between the ungrouped section and the folder
  // section at the root. Empty label, no icon, non-interactive — just
  // a thin row that creates breathing room. VS Code has no native
  // separator for tree views, so we emit a TreeItem and lean on the
  // theme to make it disappear.
  | { kind: 'spacer'; folderKey: string }
  | { kind: 'invalid'; folderKey: string; entry: InvalidConfigEntry }
  // A dependency child under a config node. Four flavours:
  //   - rcm:   another run configuration defined in RCM.
  //   - launch/task: pointer into VS Code's native launch.json / tasks.json.
  //   - missing: the ref no longer resolves (renamed/removed).
  // The rootId is the RCM config the chain started from — we carry it so
  // orchestration status can be looked up without an extra search.
  | { kind: 'depRcm'; rootId: string; parentKey: string; ref: string; config: RunConfig; delaySeconds: number; depth: number }
  | { kind: 'depLaunch'; rootId: string; parentKey: string; ref: string; launchName: string; launchType?: string; delaySeconds: number; depth: number }
  | { kind: 'depTask'; rootId: string; parentKey: string; ref: string; source: string; taskName: string; delaySeconds: number; depth: number }
  | { kind: 'depMissing'; rootId: string; parentKey: string; ref: string; delaySeconds: number; depth: number };

// MIME type for drag transfers. Custom because we ship plain config
// ids — VS Code's text/uri-list isn't applicable. The receiving side
// is `handleDrop` further down; both sides see this same string.
const DND_MIME = 'application/vnd.code.tree.runconfigurations.config';

export class RunConfigTreeProvider implements vscode.TreeDataProvider<Node>, vscode.TreeDragAndDropController<Node> {
  // VS Code asks the controller declaratively which MIME types to
  // emit on drag and which to accept on drop.
  readonly dragMimeTypes = [DND_MIME];
  readonly dropMimeTypes = [DND_MIME];
  private emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  // Tracks which config ids have an in-flight health probe, so we don't kick
  // a second probe while the first is running (each render calls getTreeItem).
  private pendingHealthProbes = new Set<string>();

  constructor(
    private readonly store: ConfigStore,
    private readonly svc: RunConfigService,
    private readonly exec: ExecutionService,
    private readonly dbg: DebugService,
    private readonly registry: AdapterRegistry,
    // Needed so we can build absolute URIs to the bundled brand SVGs under
    // media/icons/. Passed in from extension.ts activate().
    private readonly extensionUri: vscode.Uri,
    // Running-state source for docker configs. Separate from ExecutionService
    // because start/stop semantics differ (no long-running task wrapper).
    private readonly docker: DockerService,
    private readonly orchestrator: DependencyOrchestrator,
    private readonly native: NativeRunnerService,
    private readonly groupSvc: GroupService,
    private readonly monitoring?: MonitoringService,
    // Persists user-chosen expand/collapse state for folder / typeGroup /
    // group rows so reloading VS Code restores the last view. Optional so
    // tests can construct the provider without a workspace state mock.
    private readonly collapseState?: CollapseStateStore,
    private readonly nodeMonitoring?: NodeMonitoringService,
    private readonly networkMonitoring?: NetworkMonitoringService,
  ) {
    store.onChange(() => this.refresh());
    exec.onRunningChanged(() => this.refresh());
    dbg.onRunningChanged(() => this.refresh());
    docker.onChanged(() => this.refresh());
    orchestrator.onChanged(() => this.refresh());
    native.onRunningChanged(() => this.refresh());
    groupSvc.onChanged(() => this.refresh());
    if (monitoring) {
      monitoring.onChanged(() => this.refresh());
    }
    if (nodeMonitoring) {
      nodeMonitoring.onChanged(() => this.refresh());
    }
    networkMonitoring?.onChanged(() => this.refresh());
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  // Resolves the collapsibleState for a row that defaults to expanded
  // but should remember the user's last expand/collapse choice across
  // reloads. Returns Expanded for never-touched nodes (preserving the
  // first-time-open UX) and the persisted choice otherwise.
  private resolveDefaultExpanded(id: string): vscode.TreeItemCollapsibleState {
    const stored = this.collapseState?.get(id);
    if (stored === 'collapsed') return vscode.TreeItemCollapsibleState.Collapsed;
    return vscode.TreeItemCollapsibleState.Expanded;
  }

  // Returns the persisted-state id for a node, or undefined if the node
  // type isn't one we persist. Used by the expand/collapse listeners
  // wired in extension.ts.
  collapseStateIdFor(n: Node): string | undefined {
    if (n.kind === 'folder') return `folder:${n.folderKey}`;
    if (n.kind === 'typeGroup') return `typeGroup:${n.folderKey}:${n.type}`;
    if (n.kind === 'group') return `group:${n.folderKey}:${n.path}`;
    return undefined;
  }

  getTreeItem(n: Node): vscode.TreeItem {
    if (n.kind === 'depRcm' || n.kind === 'depLaunch' || n.kind === 'depTask' || n.kind === 'depMissing') {
      return this.renderDepItem(n);
    }
    if (n.kind === 'folder') {
      const id = `folder:${n.folderKey}`;
      const item = new vscode.TreeItem(n.label, this.resolveDefaultExpanded(id));
      item.id = id;
      item.contextValue = 'folder';
      item.iconPath = new vscode.ThemeIcon('folder');
      return item;
    }
    if (n.kind === 'typeGroup') {
      const id = `typeGroup:${n.folderKey}:${n.type}`;
      const item = new vscode.TreeItem(n.label, this.resolveDefaultExpanded(id));
      item.id = id;
      item.description = `(${n.count})`;
      item.contextValue = 'typeGroup';
      // Brand icon from media/icons/ (the npm icon for plain npm groups;
      // the specific brand — Spring Boot, Tomcat, etc. — for every other
      // type). No sub-type detection here because a group spans multiple
      // configs that may belong to different frameworks. Use the shared
      // helper so gradle / java pick up their light-theme variants.
      item.iconPath = brandIconUri(iconForGroupType(n.type), this.extensionUri);
      return item;
    }
    if (n.kind === 'group') {
      const id = `group:${n.folderKey}:${n.path}`;
      const item = new vscode.TreeItem(n.name, this.resolveDefaultExpanded(id));
      item.description = `(${n.count})`;
      item.iconPath = new vscode.ThemeIcon('folder');
      // contextValue drives the right-click menu for group rows. We
      // also use it to gate the inline `+` button (Add subfolder /
      // Add config). Encode the path as a TreeItem `id` so the
      // command handler knows which node was clicked.
      item.contextValue = 'userGroup';
      item.id = id;
      item.tooltip = new vscode.MarkdownString(
        `**Folder: ${n.path}**\n\n${n.count} configuration${n.count === 1 ? '' : 's'} (incl. sub-folders).\n\n` +
        'Right-click to run all (sequential / parallel), rename, or delete the folder. ' +
        'Click the **+** icon to add a sub-folder or another configuration here. ' +
        'Deleting a folder keeps the configs — they just go back to the top level.',
      );
      return item;
    }
    if (n.kind === 'spacer') {
      // Visual gap separating ungrouped configs from the folders
      // section. VS Code's tree API has no native separator; we emit
      // an empty TreeItem and let it render as a blank row. The label
      // is a single thin space (zero-width characters get collapsed
      // by the tree's accessible-name logic, which would re-print the
      // previous row's label as the alt-text — annoying for a screen
      // reader). One real space is the smallest non-collapsing label.
      const item = new vscode.TreeItem(' ', vscode.TreeItemCollapsibleState.None);
      // contextValue blocks any right-click commands — nothing in
      // package.json targets this value.
      item.contextValue = 'spacer';
      return item;
    }
    if (n.kind === 'invalid') {
      const item = new vscode.TreeItem(n.entry.name, vscode.TreeItemCollapsibleState.None);
      const shortErr = n.entry.error.length > 80 ? n.entry.error.slice(0, 77) + '…' : n.entry.error;
      item.description = `(invalid — ${shortErr})`;
      item.tooltip = `${n.entry.error}\n\n${n.entry.rawText.slice(0, 400)}`;
      item.iconPath = new vscode.ThemeIcon('warning');
      item.contextValue = 'configInvalid';
      item.command = { command: 'runConfig.edit', title: 'Edit', arguments: [n] };
      return item;
    }

    // Docker configs have different lifecycle semantics than every other type
    // — start/stop aren't backed by a long-running task, running-state comes
    // from polling the daemon, and clicking the row should show logs rather
    // than open the editor. Render them down a separate short-circuit path.
    if (n.config.type === 'docker') {
      return this.renderDockerItem(n);
    }

    const preparing = this.exec.isPreparing(n.config.id);
    const debugging = this.dbg.isRunning(n.config.id);
    const running = this.exec.isRunning(n.config.id) || debugging;
    const started = this.exec.isStarted(n.config.id);
    const failed = this.exec.isFailed(n.config.id);
    const rebuilding = this.exec.isRebuilding(n.config.id);
    const reattached = this.exec.isReattached(n.config.id);
    const adapter = this.registry.get(n.config.type);
    const debuggable = adapter?.supportsDebug === true;
    // Stale-config check: consult the synchronous cache first; the async
    // probe (kicked off below when it hasn't run) refreshes the view once
    // the result is in. Keeps the initial render instant and the later
    // re-render updates the icon / tooltip in place.
    const folder = this.store.getFolder(n.folderKey);
    const health = folder ? peekConfigHealth(n.config, folder) : undefined;
    if (folder && health === undefined && !this.pendingHealthProbes.has(n.config.id)) {
      this.pendingHealthProbes.add(n.config.id);
      checkConfigHealth(n.config, folder)
        .catch(e => { log.warn(`configHealth probe failed for ${n.config.name}: ${(e as Error).message}`); return { healthy: true } as ConfigHealth; })
        .finally(() => {
          this.pendingHealthProbes.delete(n.config.id);
          this.refresh();
        });
    }
    const stale = health && health.healthy === false ? health : null;

    // Configs become collapsible when they either (a) declare dependencies
    // or (b) have a Maven/Gradle build tool the user can trigger via the
    // Clean/Build/Test shortcuts. While an orchestration is active for
    // this root we force Expanded; once it clears we revert to Collapsed.
    //
    // VS Code caches collapsibleState per node id. To make state changes
    // actually take effect we mint a different id whenever the active-flag
    // flips — the new id makes VS Code treat this as a fresh node and
    // respect the collapsibleState we set.
    const hasDeps = (n.config.dependsOn?.length ?? 0) > 0;
    // Build tool (maven/gradle) — surfaced via the contextValue suffix so
    // the right-click menu can light up Clean/Build/Test for JVM configs.
    // Not a reason to make the config row collapsible; those actions live
    // in the context menu, not in a sub-tree.
    const buildCtx = folder ? resolveBuildContext(n.config, folder) : null;
    const orchActive = this.orchPinned(n.config.id);
    const collapsibleState = !hasDeps
      ? vscode.TreeItemCollapsibleState.None
      : orchActive
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(n.config.name, collapsibleState);
    if (hasDeps) {
      // Reuse the same id normally so user-driven expand/collapse sticks,
      // but flip to a state-tagged id while orchestration is active so the
      // forced-expanded state wins. When the orchestration finishes the
      // id flips back → VS Code treats it as a different node again and
      // reverts to the stored default (collapsed).
      item.id = orchActive
        ? `config:${n.config.id}:orch`
        : `config:${n.config.id}`;
    }
    item.tooltip = new vscode.MarkdownString(
      `**${n.config.name}** _(${n.config.type})_\n\n` +
      (n.config.projectPath ? `Path: \`${n.config.projectPath}\`\n\n` : '') +
      `Command: \`${buildCommandPreview(n.config)}\`` +
      (stale ? `\n\n⚠ **Config may be stale.** ${stale.reason}` : '') +
      (preparing
        ? '\n\n_Preparing (running build / writing scaffold)…_'
        : rebuilding
        ? '\n\n_Rebuilding — dev server detected a file change._'
        : failed
        ? '\n\n_Startup failed — see terminal for details._'
        : reattached
        ? '\n\n_Reattached to a process that was running before the window reload. Live logs aren’t available; Stop will end the process._'
        : running && !started
        ? '\n\n_Starting…_'
        : started
        ? '\n\n_Running._'
        : ''),
    );
    // Visual states, in order of precedence:
    //   preparing  (blue sync-spin + "Preparing…")
    //   rebuilding (yellow sync-spin — dev server is recompiling on change)
    //   failed     (red error — log scanner matched a failure banner)
    //   starting   (loading-spin — running, no ready signal yet)
    //   started    (green debug-start — ready pattern matched; same play
    //               icon VS Code uses in its own Run & Debug view so the
    //               extension blends with the IDE)
    //   idle       (type icon)
    //
    // Rebuilding sits above failed because a user-initiated save-and-rebuild
    // is a transient in-flight state even if the previous build was red;
    // keeping the icon red while the dev server is actively working would
    // misrepresent the situation.
    // Group-run overlay: when a sequential group run has this config
    // queued ahead, show a clock icon so the user sees the pipeline. Once
    // the runner actually kicks it off, the per-service running state
    // (exec/docker) below takes over.
    const groupStatus = this.groupSvc.statusOfConfig(n.config.id);
    if (groupStatus === 'queued' && !running && !preparing) {
      item.iconPath = new vscode.ThemeIcon('clock', new vscode.ThemeColor('charts.foreground'));
      item.description = 'Queued';
    } else if (groupStatus === 'skipped') {
      item.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('charts.foreground'));
      item.description = 'Skipped';
    } else if (groupStatus === 'failed') {
      item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
      item.description = 'Failed';
    } else if (preparing) {
      item.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
      item.description = 'Preparing…';
    } else if (rebuilding) {
      item.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.yellow'));
      item.description = 'Rebuilding…';
    } else if (failed) {
      item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
      item.description = 'Failed';
    } else if (running && reattached) {
      // Reattached to a process that survived a reload. We know the port is
      // listening but never observed a readiness signal, so we render green
      // (it's serving) with a distinct "Reattached" label + plug glyph.
      item.iconPath = new vscode.ThemeIcon('plug', new vscode.ThemeColor('charts.green'));
      item.description = 'Reattached';
    } else if (running && !started) {
      item.iconPath = new vscode.ThemeIcon('loading~spin');
      item.description = 'Starting…';
    } else if (started) {
      // Debug session attached → green bug to mirror VS Code's own
      // debug-toolbar icon. Plain run → green play. Both share the same
      // green so colour-coded "running" reads consistently across the
      // sidebar; the glyph carries the mode signal.
      item.iconPath = debugging
        ? new vscode.ThemeIcon('debug', new vscode.ThemeColor('charts.green'))
        : new vscode.ThemeIcon('debug-start', new vscode.ThemeColor('charts.green'));
      item.description = debugging ? 'Debug' : undefined;
    } else if (stale) {
      // Idle + stale: surface the warning as the idle-state signal. The
      // tooltip explains; the description nudges the user to re-create the
      // config without claiming we'll do it for them.
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
      item.description = 'Stale — re-create to fix';
    } else if (this.exec.httpFlashOf(n.config.id)) {
      // Post-run flash for http-request configs: 3-second window where
      // we override the brand icon with the response-class indicator.
      // ExecutionService schedules the cleanup; we just render whatever
      // it's currently storing.
      const flash = this.exec.httpFlashOf(n.config.id)!;
      if (flash === 'success') {
        item.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'));
        item.description = '2xx';
      } else if (flash === 'warn') {
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
        item.description = '4xx';
      } else {
        item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
        item.description = 'Failed';
      }
    } else {
      // Idle — show the brand icon so the user can visually scan npm /
      // Angular / Spring Boot / Gradle / etc. at a glance. Brand icon
      // resolution sniffs config-file tell-tales + package.json scripts
      // for npm configs to pick the specific framework (Angular, Vite,
      // Next, Svelte, Vue, React, Node).
      item.iconPath = iconForConfig(n.config, folder, this.extensionUri);
      item.description = undefined;
    }
    // The contextValue encodes flags the context menu's `when` clauses
    // key on:
    //   - runtime state: Idle | Running
    //   - debuggability: debuggable adapters omit the NoDebug suffix
    //   - tool suffix:   `:maven`, `:gradle`, or `:npm` when resolvable
    //                    (context menu lights up tool-specific actions)
    //   - `:grouped` when the config belongs to a user group — toggles
    //     the Add-to-Group / Remove-from-Group menu entries.
    //   - `:springboot` identifies Spring Boot; `:netmon` identifies network monitoring.
    const baseContextValue = (preparing || running)
      ? debuggable ? 'configRunning' : 'configRunningNoDebug'
      : debuggable ? 'configIdle' : 'configIdleNoDebug';
    const npmCtx = !buildCtx && folder ? resolveNpmContext(n.config, folder) : null;
    const pythonCtx = !buildCtx && !npmCtx && folder ? resolvePythonContext(n.config, folder) : null;
    const goCtx = !buildCtx && !npmCtx && !pythonCtx && folder ? resolveGoContext(n.config, folder) : null;
    const toolSuffix = buildCtx
      ? `:${buildCtx.tool}`
      : npmCtx
        ? ':npm'
        : pythonCtx
          ? ':python'
          : goCtx
            ? ':go'
            : '';
    const groupSuffix = n.config.group ? ':grouped' : '';
    const nodeState = this.nodeMonitoring?.state(n.config.id);
    const nodeExtras = computeNodeRowExtras(n.config, nodeState);

    const monState = this.monitoring?.state(n.config.id);
    const monitoredSuffix = (monState || nodeState) ? ':monitored' : '';
    const networkState = this.networkMonitoring?.state(n.config.id);
    const typeSuffix = n.config.type === 'spring-boot' ? ':springboot' : '';
    const networkSuffix = networkState ? ':netmon' : '';
    item.contextValue = `${baseContextValue}${toolSuffix}${typeSuffix}${groupSuffix}${monitoredSuffix}${networkSuffix}`;
    // When monitoring is active, surface a live heap/CPU summary in the
    // row description. Updates each metric tick (1 s) via the onChanged
    // subscription wired in the constructor.
    if (monState && monState.history.length > 0) {
      const last = monState.history[monState.history.length - 1];
      const heapMb = (last.heapUsed / (1024 * 1024)).toFixed(0);
      const cpuPct = (last.cpuLoad * 100).toFixed(1);
      item.description = `${item.description ? `${item.description}  ` : ''}${heapMb} MB  ${cpuPct}%`;
    } else if (nodeExtras.description) {
      // Node monitoring description: RSS + CPU text, no sparkline.
      item.description = `${item.description ? `${item.description}  ` : ''}${nodeExtras.description}`;
    }
    if (networkState) {
      const errors = networkState.errorCount > 0 ? `, ${networkState.errorCount} err` : '';
      item.description = `${item.description ? `${item.description}  ` : ''}⇅ ${networkState.exchangeCount} req${errors}`;
    }
    // Click behavior: running/preparing configs reveal the task terminal;
    // idle configs open the editor. The inline Edit button always opens the
    // editor regardless of state.
    item.command = (running || preparing)
      ? { command: 'runConfig.reveal', title: 'Reveal terminal', arguments: [n] }
      : { command: 'runConfig.edit', title: 'Edit', arguments: [n] };
    return item;
  }

  private renderDockerItem(n: Extract<Node, { kind: 'config' }>): vscode.TreeItem {
    if (n.config.type !== 'docker') throw new Error('renderDockerItem: non-docker config');
    const to = n.config.typeOptions;
    const summary = this.docker.find(to.containerId);
    const running = this.docker.isRunning(to.containerId);
    // Docker configs can declare dependencies just like every other type;
    // mirror the regular config-row collapsibleState logic so the user can
    // expand the row to inspect the dep chain. Forced Expanded while the
    // orchestrator is active for this id.
    const hasDeps = (n.config.dependsOn?.length ?? 0) > 0;
    const orchActive = this.orchPinned(n.config.id);
    const collapsibleState = !hasDeps
      ? vscode.TreeItemCollapsibleState.None
      : orchActive
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(n.config.name, collapsibleState);
    if (hasDeps) {
      item.id = orchActive
        ? `config:${n.config.id}:orch`
        : `config:${n.config.id}`;
    }

    const tipLines = [
      `**${n.config.name}** _(docker)_`,
      '',
      `Container: \`${to.containerId.slice(0, 12) || '(none)'}\`${summary?.name ? ` (${summary.name})` : to.containerName ? ` (${to.containerName}, last seen)` : ''}`,
    ];
    if (summary) {
      tipLines.push(`Image: \`${summary.image}\``);
      tipLines.push(`Status: ${summary.status}`);
      if (summary.ports) tipLines.push(`Ports: \`${summary.ports}\``);
    } else if (this.docker.isAvailable() === false) {
      tipLines.push('');
      tipLines.push('⚠ Docker daemon unreachable.');
    } else if (to.containerId) {
      tipLines.push('');
      tipLines.push('⚠ Container not found. It may have been removed — re-create the config.');
    }
    tipLines.push('');
    tipLines.push('Click to open logs. Inline buttons: Run / Stop / Edit.');
    item.tooltip = new vscode.MarkdownString(tipLines.join('\n'));

    // Idle configs get the Docker brand SVG (media/icons/docker.svg),
    // matching how every other type renders when idle. Running state
    // overrides with the green debug-start play marker; "container missing" is
    // the one exception — the warning icon is more informative than the
    // brand icon when the saved id no longer exists on this machine.
    const folder = this.store.getFolder(n.folderKey);
    // `:grouped` suffix mirrors the config-row logic so the Add/Remove-to-
    // Group menu entries toggle correctly for docker configs too. Menu
    // `when` clauses in package.json accept both `dockerIdle` and
    // `dockerIdle:grouped` via an optional-tail regex.
    const groupSuffix = n.config.group ? ':grouped' : '';
    if (running) {
      item.iconPath = new vscode.ThemeIcon('debug-start', new vscode.ThemeColor('charts.green'));
      item.description = summary?.image ?? 'running';
      item.contextValue = `dockerRunning${groupSuffix}`;
    } else if (!summary && to.containerId) {
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
      item.description = 'not found';
      item.contextValue = `dockerIdle${groupSuffix}`;
    } else {
      item.iconPath = iconForConfig(n.config, folder, this.extensionUri);
      item.description = summary?.status || (summary?.state ?? 'stopped');
      item.contextValue = `dockerIdle${groupSuffix}`;
    }

    // Single click → open the log tail. Edit is available via the inline
    // button declared in package.json for dockerIdle/dockerRunning.
    item.command = {
      command: 'runConfig.viewDockerLogs',
      title: 'View logs',
      arguments: [n],
    };
    return item;
  }

  private renderDepItem(
    n: Extract<Node, { kind: 'depRcm' | 'depLaunch' | 'depTask' | 'depMissing' }>,
  ): vscode.TreeItem {
    const snap = this.orchestrator.snapshotOf(n.rootId);
    const status: OrchestrationStatus | undefined = snap?.statuses.get(n.ref);
    const reason = snap?.reasons.get(n.ref);
    const finished = snap?.finished === true;
    const delayLabel = n.delaySeconds > 0 ? ` · +${n.delaySeconds}s` : '';

    if (n.kind === 'depMissing') {
      const item = new vscode.TreeItem(n.ref, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
      item.description = 'missing dependency';
      item.tooltip = new vscode.MarkdownString(
        `**Missing dependency**\n\n` +
        `Ref: \`${n.ref}\`\n\n` +
        `This referenced config/launch/task could not be resolved — it may have been renamed or removed. ` +
        `Edit the parent config to fix.`,
      );
      item.contextValue = 'depMissing';
      return item;
    }

    if (n.kind === 'depLaunch') {
      const item = new vscode.TreeItem(n.launchName, vscode.TreeItemCollapsibleState.None);
      const running = this.native.isLaunchRunning(n.launchName);
      item.iconPath = iconForDepStatus(status, running, finished)
        ?? new vscode.ThemeIcon('debug-alt');
      item.description = `launch · ${n.launchType ?? 'launch'}${delayLabel}${running ? ' · running' : ''}`;
      item.tooltip = depTooltip('Launch configuration', n.launchName, status, reason, n.delaySeconds, running, finished);
      item.contextValue = running ? 'depLaunchRunning' : 'depLaunchIdle';
      return item;
    }

    if (n.kind === 'depTask') {
      const item = new vscode.TreeItem(n.taskName, vscode.TreeItemCollapsibleState.None);
      const running = this.native.isTaskRunning(n.source, n.taskName);
      item.iconPath = iconForDepStatus(status, running, finished)
        ?? new vscode.ThemeIcon('tools');
      item.description = `task · ${n.source}${delayLabel}${running ? ' · running' : ''}`;
      item.tooltip = depTooltip('Task', `${n.taskName} (${n.source})`, status, reason, n.delaySeconds, running, finished);
      item.contextValue = running ? 'depTaskRunning' : 'depTaskIdle';
      return item;
    }

    // depRcm — recurse by making this node collapsible if it has its own
    // deps. While the owning orchestration is active we force this node
    // Expanded so the whole tree opens up; when it clears we flip back to
    // Collapsed (the id change makes VS Code re-read the state — see the
    // config-node path above for the rationale).
    const cfg = n.config;
    const hasOwnDeps = (cfg.dependsOn?.length ?? 0) > 0;
    const folderForCfg = this.store.getFolder(this.folderKeyOf(cfg));
    const buildCtx = folderForCfg ? resolveBuildContext(cfg, folderForCfg) : null;
    const orchActive = this.orchPinned(n.rootId);
    const state = !hasOwnDeps
      ? vscode.TreeItemCollapsibleState.None
      : orchActive
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(cfg.name, state);
    if (hasOwnDeps) {
      item.id = orchActive
        ? `dep:${n.rootId}:${n.parentKey}:${cfg.id}:orch`
        : `dep:${n.rootId}:${n.parentKey}:${cfg.id}`;
    }
    const running = cfg.type === 'docker'
      ? this.docker.isRunning(cfg.typeOptions.containerId)
      : (this.exec.isRunning(cfg.id) || this.dbg.isRunning(cfg.id));
    item.iconPath = iconForDepStatus(status, running, finished)
      ?? iconForConfig(cfg, this.store.getFolder(this.folderKeyOf(cfg)), this.extensionUri);
    item.description = `${cfg.type}${delayLabel}${running ? ' · running' : ''}`;
    item.tooltip = depTooltip('Run configuration', cfg.name, status, reason, n.delaySeconds, running, finished);
    const depBase = running ? 'depRcmRunning' : 'depRcmIdle';
    item.contextValue = buildCtx ? `${depBase}:${buildCtx.tool}` : depBase;
    return item;
  }

  // Should the root row for `rootId` be forced open to show orchestration
  // state? True while the walk is in flight, and afterwards only for as long
  // as a broken dependency is still down. Once the user has repaired and
  // started everything the post-mortem has nothing left to say, so the row
  // goes back to normal user-driven collapse behaviour instead of staying
  // pinned open until the root is re-run.
  private orchPinned(rootId: string): boolean {
    const snap = this.orchestrator.snapshotOf(rootId);
    if (!snap) return false;
    if (!snap.finished) return true;
    return this.orchestrator.hasUnresolvedFailure(rootId);
  }

  // Best-effort lookup of which folder a RunConfig belongs to — used for
  // icon resolution on dep-rcm nodes. We match on the stored workspaceFolder
  // name first, then fall back to the first known folder.
  private folderKeyOf(cfg: RunConfig): string {
    const keys = this.store.folderKeys();
    const match = keys.find(k => this.store.getFolder(k)?.name === cfg.workspaceFolder);
    return match ?? keys[0] ?? '';
  }

  getChildren(parent?: Node): Node[] {
    if (!parent) {
      const keys = this.store.folderKeys();
      if (keys.length <= 1) {
        return keys.flatMap(key => this.rootNodes(key));
      }
      return keys.map(key => {
        const label = this.store.getFolder(key)?.name ?? key;
        return { kind: 'folder', folderKey: key, label } as const;
      });
    }
    if (parent.kind === 'folder') return this.rootNodes(parent.folderKey);
    if (parent.kind === 'typeGroup') {
      return this.configsOfType(parent.folderKey, parent.type);
    }
    if (parent.kind === 'group') {
      // Children are: every direct subfolder (rendered as another
      // group node) followed by every config whose `group` field
      // equals this exact path (i.e. directly belongs here, not in a
      // descendant). Subfolders first so the hierarchy reads top-down.
      const subFolders = this.groupSvc.childFolders(parent.folderKey, parent.path);
      const out: Node[] = [];
      for (const sub of subFolders) {
        out.push({
          kind: 'group',
          folderKey: parent.folderKey,
          path: sub,
          // Display only the trailing segment so the tree row reads
          // "API" rather than the redundant full "Backend/API".
          name: sub.slice(parent.path.length + 1),
          count: this.groupSvc.members(parent.folderKey, sub, { recursive: true }).length,
        });
      }
      for (const cfg of this.configsInGroup(parent.folderKey, parent.path)) {
        out.push(cfg);
      }
      return out;
    }
    if (parent.kind === 'config') {
      return this.depChildren(parent.config, parent.config.id, 1, parent.config.workspaceFolder);
    }
    if (parent.kind === 'depRcm') {
      // RCM-config deps can themselves have deps — recurse another level.
      return this.depChildren(parent.config, parent.rootId, parent.depth + 1, parent.config.workspaceFolder);
    }
    return [];
  }

  // ------- Drag-and-drop --------------------------------------------------
  //
  // Two payload kinds, both encoded as JSON inside the same MIME type:
  //   { kind: 'config', items: [{ folderKey, configId }, ...] }
  //   { kind: 'folder', folderKey, path }
  //
  // Drop semantics:
  //   - config → folder      = move into that folder.
  //   - config → typeGroup   = move to top-level.
  //   - config → other config= insert directly before that config
  //                            (also inheriting that config's group).
  //   - config → empty space = move to top-level, end of list.
  //   - folder → folder      = nest (target becomes the new parent).
  //   - folder → typeGroup
  //     / config / empty     = move folder back to top-level.
  //   - folder → self/desc.  = rejected (cycle).

  handleDrag(source: readonly Node[], data: vscode.DataTransfer): void {
    // We support dragging configs OR a single folder. Mixed drags
    // are unusual; we prefer the folder when the user picked one
    // (matching most file-explorer UIs that disallow mixed selection
    // when a folder is involved).
    const folder = source.find((n): n is Extract<Node, { kind: 'group' }> => n.kind === 'group');
    if (folder) {
      data.set(DND_MIME, new vscode.DataTransferItem(JSON.stringify({
        kind: 'folder' as const,
        folderKey: folder.folderKey,
        path: folder.path,
      })));
      return;
    }
    const configs = source.filter((n): n is Extract<Node, { kind: 'config' }> => n.kind === 'config');
    if (configs.length === 0) return;
    data.set(DND_MIME, new vscode.DataTransferItem(JSON.stringify({
      kind: 'config' as const,
      items: configs.map(n => ({ folderKey: n.folderKey, configId: n.config.id })),
    })));
  }

  async handleDrop(target: Node | undefined, data: vscode.DataTransfer): Promise<void> {
    const item = data.get(DND_MIME);
    if (!item) return;
    let payload: any;
    try { payload = JSON.parse(await item.asString()); }
    catch { return; }
    if (!payload || typeof payload !== 'object') return;

    if (payload.kind === 'folder') {
      await this.dropFolder(payload as { folderKey: string; path: string }, target);
      return;
    }
    if (payload.kind === 'config' && Array.isArray(payload.items)) {
      await this.dropConfigs(payload.items as Array<{ folderKey: string; configId: string }>, target);
      return;
    }
  }

  // Folder-drop: reparent the dragged folder under the target. Drops
  // on anything other than another folder land at top-level.
  private async dropFolder(
    src: { folderKey: string; path: string },
    target: Node | undefined,
  ): Promise<void> {
    if (target && 'folderKey' in target && target.folderKey !== src.folderKey) {
      log.warn(`Drop ignored: cross-workspace folder moves aren't supported`);
      return;
    }
    let newParent = '';
    if (target?.kind === 'group') newParent = target.path;
    // config / typeGroup / folder / undefined → top-level.
    try {
      await this.groupSvc.moveFolder(src.folderKey, src.path, newParent);
    } catch (e) {
      log.warn(`Drop folder failed: ${(e as Error).message}`);
      vscode.window.showErrorMessage(`Move folder failed: ${(e as Error).message}`);
    }
  }

  // Config-drop: reassign group + reorder in one shot. Reorder is
  // done via `moveConfigToIndex` which writes the configurations
  // array atomically. When dropping onto another config we insert
  // the dragged item BEFORE the target so the user sees the dragged
  // row land at the indicator position.
  private async dropConfigs(
    items: Array<{ folderKey: string; configId: string }>,
    target: Node | undefined,
  ): Promise<void> {
    for (const entry of items) {
      if (target && 'folderKey' in target && target.folderKey !== entry.folderKey) {
        log.warn(`Drop ignored: cross-folder moves aren't supported (${entry.folderKey} → ${target.folderKey})`);
        continue;
      }
      try {
        if (target?.kind === 'config') {
          // Insert before the target. Inherit its group so the dropped
          // config lands in the same context the user is pointing at.
          const file = this.store.getForFolder(entry.folderKey);
          const targetIdx = file.configurations.findIndex(c => c.id === target.config.id);
          if (targetIdx === -1) {
            log.warn(`Drop target not found in configurations array; skipping`);
            continue;
          }
          await this.svcReorder(entry.folderKey, entry.configId, targetIdx, target.config.group);
        } else {
          // folder / typeGroup / undefined: pure group reassign,
          // index defaults to "end" so the moved config sits at the
          // bottom of its new home.
          const file = this.store.getForFolder(entry.folderKey);
          const destGroup = target?.kind === 'group' ? target.path : '';
          await this.svcReorder(entry.folderKey, entry.configId, file.configurations.length, destGroup);
        }
      } catch (e) {
        log.warn(`Drop failed for config ${entry.configId}: ${(e as Error).message}`);
        vscode.window.showErrorMessage(`Move failed: ${(e as Error).message}`);
      }
    }
  }

  // Wrapper around RunConfigService.moveConfigToIndex so callers
  // here don't need to know the import; keeps the diff in this file
  // self-contained.
  private async svcReorder(folderKey: string, configId: string, idx: number, group: string | undefined): Promise<void> {
    await this.svc.moveConfigToIndex(folderKey, configId, idx, group || undefined);
  }

  // Build child nodes for a config whose dependsOn list is non-empty. Each
  // entry becomes a depRcm / depLaunch / depTask / depMissing node based on
  // what the ref resolves to. Depth is capped at 10 to guard against
  // pathological self-referencing configs (the orchestrator itself detects
  // cycles; this is a UI-only safety net).
  private depChildren(cfg: RunConfig, rootId: string, depth: number, folderName: string): Node[] {
    const deps = cfg.dependsOn ?? [];
    if (depth > 10) return [];
    const parentKey = cfg.id;
    const out: Node[] = [];
    for (const dep of deps) {
      const resolved = this.orchestrator.resolve(dep.ref, folderName);
      if (!resolved) {
        out.push({
          kind: 'depMissing',
          rootId,
          parentKey,
          ref: dep.ref,
          delaySeconds: dep.delaySeconds ?? 0,
          depth,
        });
        continue;
      }
      if (resolved.kind === 'rcm') {
        out.push({
          kind: 'depRcm',
          rootId,
          parentKey,
          ref: dep.ref,
          config: resolved.cfg,
          delaySeconds: dep.delaySeconds ?? 0,
          depth,
        });
      } else if (resolved.kind === 'launch') {
        out.push({
          kind: 'depLaunch',
          rootId,
          parentKey,
          ref: dep.ref,
          launchName: resolved.launch.name,
          launchType: resolved.launch.launchType,
          delaySeconds: dep.delaySeconds ?? 0,
          depth,
        });
      } else {
        out.push({
          kind: 'depTask',
          rootId,
          parentKey,
          ref: dep.ref,
          source: resolved.source,
          taskName: resolved.taskName,
          delaySeconds: dep.delaySeconds ?? 0,
          depth,
        });
      }
    }
    return out;
  }

  // Root (or per-folder) nodes:
  //   1. User groups first (alphabetical)
  //   2. Then type-groups (each type with >1 config)
  //   3. Single-config types render the config directly
  //   4. Invalid entries always last — they're anomalies
  //
  // Grouped configs are ONLY shown inside their group, never doubled up at
  // the top level. They also don't count toward type-group buckets so a
  // type with two configs where one is grouped renders as a single bare
  // config + the group (not a type-group of 1).
  private rootNodes(folderKey: string): Node[] {
    const file = this.store.getForFolder(folderKey);
    const invalid = this.store.invalidForFolder(folderKey);

    // Separate grouped vs ungrouped. Only ungrouped configs participate in
    // type-group bucketing — a config inside a user group never also shows
    // up under its type bucket.
    const groupedByName = new Map<string, RunConfig[]>();
    const ungrouped: RunConfig[] = [];
    for (const cfg of file.configurations) {
      const g = cfg.group?.trim();
      if (g) {
        const bucket = groupedByName.get(g) ?? [];
        bucket.push(cfg);
        groupedByName.set(g, bucket);
      } else {
        ungrouped.push(cfg);
      }
    }

    const byType = new Map<RunConfig['type'], RunConfig[]>();
    for (const cfg of ungrouped) {
      const bucket = byType.get(cfg.type) ?? [];
      bucket.push(cfg);
      byType.set(cfg.type, bucket);
    }

    const out: Node[] = [];

    // Render order at the root level (top to bottom):
    //   1. Type-buckets (groups of >1 of the same type) and bare
    //      ungrouped configs — the "normal" stuff users want at a
    //      glance, no folder click required.
    //   2. Invalid entries — anomalies the user needs to fix.
    //   3. A thin spacer row.
    //   4. Top-level folders (groups). They live at the bottom so the
    //      ungrouped section reads first; users with many folders
    //      don't have to scroll past them to find a loose config.
    for (const [type, bucket] of byType) {
      if (bucket.length > 1) {
        out.push({
          kind: 'typeGroup',
          folderKey,
          type,
          label: labelForType(type),
          count: bucket.length,
        });
      } else {
        for (const config of bucket) {
          out.push({ kind: 'config', folderKey, config });
        }
      }
    }
    for (const entry of invalid) {
      out.push({ kind: 'invalid', folderKey, entry });
    }

    // Top-level user folders (paths with no `/`). The recursive count
    // includes everything below — this folder's configs plus all
    // descendants — so the user sees the subtree size at a glance.
    // We rely on the GroupService to enumerate folders so explicitly-
    // created empty subfolders also show up.
    const topFolders = this.groupSvc.childFolders(folderKey, '');
    if (topFolders.length > 0 && out.length > 0) {
      // Spacer only when both sections actually have content — no
      // dangling blank row when the workspace has only folders, or
      // only loose configs.
      out.push({ kind: 'spacer', folderKey });
    }
    for (const path of topFolders) {
      out.push({
        kind: 'group',
        folderKey,
        path,
        name: path,
        count: this.groupSvc.members(folderKey, path, { recursive: true }).length,
      });
    }
    return out;
  }

  private configsInGroup(folderKey: string, groupName: string): Node[] {
    const file = this.store.getForFolder(folderKey);
    return file.configurations
      .filter(c => c.group === groupName)
      .map(config => ({ kind: 'config', folderKey, config } as const));
  }

  private configsOfType(folderKey: string, type: RunConfig['type']): Node[] {
    const file = this.store.getForFolder(folderKey);
    return file.configurations
      .filter(c => c.type === type && !c.group)
      .map(config => ({ kind: 'config', folderKey, config } as const));
  }
}

function labelForType(type: RunConfig['type']): string {
  switch (type) {
    case 'npm': return 'npm / Node.js';
    case 'spring-boot': return 'Spring Boot';
    case 'tomcat': return 'Tomcat';
    case 'quarkus': return 'Quarkus';
    case 'java': return 'Java Application';
    case 'python':       return 'Python';
    case 'maven-goal': return 'Maven Goal';
    case 'gradle-task': return 'Gradle Task';
    case 'custom-command': return 'Custom Command';
    case 'docker': return 'Docker';
    case 'http-request': return 'HTTP Requests';
    case 'go': return 'Go';
    default: return type;
  }
}

// Brand SVG basename for a type-group header. Per-config icons (including
// Angular / Vite / Next / etc. sub-type detection for npm) go through
// iconForConfig.
function iconForGroupType(type: string): string {
  switch (type) {
    case 'npm': return 'npm';
    case 'spring-boot': return 'spring-boot';
    case 'tomcat': return 'tomcat';
    case 'quarkus': return 'quarkus';
    case 'java': return 'java';
    case 'python':       return 'python';
    case 'maven-goal': return 'maven';
    case 'gradle-task': return 'gradle';
    case 'custom-command': return 'bash';
    case 'docker': return 'docker';
    case 'http-request': return 'http-request';
    case 'go': return 'go';
    default: return 'npm';
  }
}


// Which visual state a dependency row should paint. Pure so the precedence
// rules can be tested without a TreeItem; iconForDepStatus maps the result
// onto a ThemeIcon ('default' = fall back to the row's own type icon).
export type DepIconState =
  | 'waiting' | 'starting' | 'delaying' | 'running' | 'failed' | 'skipped' | 'default';

export function depIconState(
  status: OrchestrationStatus | undefined,
  runningNow: boolean,
  snapshotFinished: boolean,
): DepIconState {
  // No orchestration record at all — live state is the only truth.
  if (!status) return runningNow ? 'running' : 'default';

  // Orchestration still walking the graph. The recorded status IS the current
  // truth and expresses progress the live channels cannot ("queued behind an
  // earlier dep", "start issued, not up yet", "waiting out the edge delay"),
  // so it outranks runningNow here.
  if (!snapshotFinished) return status === 'idle' ? 'default' : status;

  // The run is over and this snapshot is a post-mortem we keep around only so
  // the user can see what broke. Live state wins from here: a dependency the
  // user repaired and started by hand must stop showing as failed without
  // needing the parent config re-run.
  if (runningNow) return 'running';
  if (status === 'failed') return 'failed';
  if (status === 'skipped') return 'skipped';
  // 'running'/'starting'/'delaying'/'waiting' recorded on a finished run for
  // something that is down now is equally stale — show the plain type icon.
  return 'default';
}

// Overlay the orchestration status on top of the default icon for a dep
// node. Returning undefined lets the caller fall back to its normal icon
// (launch/debug-alt, tools, brand SVG for rcm).
function iconForDepStatus(
  status: OrchestrationStatus | undefined,
  runningNow: boolean,
  snapshotFinished: boolean,
): vscode.ThemeIcon | undefined {
  switch (depIconState(status, runningNow, snapshotFinished)) {
    case 'waiting':
      return new vscode.ThemeIcon('clock', new vscode.ThemeColor('charts.foreground'));
    case 'starting':
      return new vscode.ThemeIcon('loading~spin');
    case 'delaying':
      return new vscode.ThemeIcon('watch', new vscode.ThemeColor('charts.yellow'));
    case 'running':
      return new vscode.ThemeIcon('debug-start', new vscode.ThemeColor('charts.green'));
    case 'failed':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
    case 'skipped':
      return new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('charts.foreground'));
    default:
      return undefined;
  }
}

function depTooltip(
  kind: string,
  label: string,
  status: OrchestrationStatus | undefined,
  reason: string | undefined,
  delaySeconds: number,
  runningNow: boolean,
  snapshotFinished: boolean,
): vscode.MarkdownString {
  const lines = [`**${kind}**: ${label}`];
  if (delaySeconds > 0) {
    lines.push(`\nDelay after start: ${delaySeconds}s`);
  }
  // Report the same state the icon paints — reusing depIconState keeps the
  // two from drifting apart.
  const shown = depIconState(status, runningNow, snapshotFinished);
  if (shown !== 'default') {
    lines.push(`\nStatus: _${shown}_`);
  }
  if (reason && (status === 'failed' || status === 'skipped')) {
    // The reason belongs to the run that produced the snapshot. If that run
    // is over and the dependency is back up, say so — otherwise a green row
    // carrying an old failure note reads like a live error.
    lines.push(snapshotFinished && shown === 'running'
      ? `\nPrevious run: ${reason}`
      : `\n${reason}`);
  }
  return new vscode.MarkdownString(lines.join('\n\n'));
}

// Pure helper: computes the Node-specific tree-row additions so they can be
// unit-tested without constructing the whole provider. RSS is the headline
// number; no sparkline (Node).
export function computeNodeRowExtras(
  _cfg: RunConfig,
  nodeState: NodeMonitoringState | undefined,
): { monitored: string; description: string } {
  const live = nodeState && nodeState.history.length > 0
    ? nodeState.history[nodeState.history.length - 1]
    : undefined;
  const monitored = nodeState ? ':monitored' : '';
  const description = live
    ? `${(live.rss / (1024 * 1024)).toFixed(0)} MB · ${live.cpuPercent.toFixed(1)}%`
    : '';
  return { monitored, description };
}
