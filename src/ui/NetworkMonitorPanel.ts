import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import type { RunConfig } from '../shared/types';
import { toHar } from '../shared/har';
import { toCurl } from '../shared/curl';
import { toListSnapshot } from '../shared/networkSnapshot';
import type { NetworkMonitoringService } from '../services/NetworkMonitoringService';
import { loadWebviewAssets } from './webviewAssets';

const messageSchema = z.discriminatedUnion('cmd', [
  z.object({ cmd: z.literal('net.clear') }),
  z.object({ cmd: z.literal('net.exportHar') }),
  z.object({ cmd: z.literal('net.copyCurl'), exchangeId: z.string() }),
  z.object({ cmd: z.literal('net.getExchange'), exchangeId: z.string(), revision: z.string().max(1024).optional() }),
  z.object({ cmd: z.literal('net.copyText'), text: z.string() }),
  z.object({ cmd: z.literal('net.copyBody'), exchangeId: z.string(), which: z.enum(['request', 'response']) }),
  z.object({ cmd: z.literal('net.openInEditor'), exchangeId: z.string(), which: z.enum(['request', 'response']) }),
]);

export class NetworkMonitorPanel {
  private static readonly instances = new Map<string, NetworkMonitorPanel>();
  private readonly panel: vscode.WebviewPanel;

  private constructor(private readonly cfg: RunConfig, extensionUri: vscode.Uri, private readonly svc: NetworkMonitoringService) {
    this.panel = vscode.window.createWebviewPanel('rcmNetworkMonitor', `Network: ${cfg.name}`, vscode.ViewColumn.Beside, {
      enableScripts: true, retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media', 'webview')],
    });
    const assets = loadWebviewAssets(extensionUri.fsPath);
    const nonce = randomBytes(24).toString('hex');
    const source = this.panel.webview.cspSource;
    const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    this.panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${source} 'unsafe-inline'; img-src ${source} data:; script-src 'nonce-${nonce}' ${source};">
<style>${assets.css}</style><title>Network: ${escape(cfg.name)}</title></head><body>
<div id="root" data-view="network" data-config-id="${escape(cfg.id)}" data-config-name="${escape(cfg.name)}"></div>
<script nonce="${nonce}">${assets.js}</script></body></html>`;
    this.panel.webview.onDidReceiveMessage((msg: unknown) => this.onMessage(msg));
    const subscription = svc.onChanged(id => { if (id === cfg.id) this.pushSnapshot(); });
    // Hidden ticks are skipped (retainContextWhenHidden keeps the webview alive), so catch up on reveal.
    const viewState = this.panel.onDidChangeViewState(e => { if (e.webviewPanel.visible) this.pushSnapshot(); });
    this.panel.onDidDispose(() => { subscription.dispose(); viewState.dispose(); NetworkMonitorPanel.instances.delete(cfg.id); });
    this.pushSnapshot();
  }

  static open(cfg: RunConfig, extensionUri: vscode.Uri, svc: NetworkMonitoringService): void {
    const existing = this.instances.get(cfg.id);
    if (existing) { existing.panel.reveal(vscode.ViewColumn.Beside); return; }
    this.instances.set(cfg.id, new NetworkMonitorPanel(cfg, extensionUri, svc));
  }

  static isOpen(id: string): boolean { return this.instances.has(id); }

  private pushSnapshot(): void {
    if (!this.panel.visible) return;
    const snapshot = this.svc.snapshot(this.cfg.id);
    if (snapshot) void this.panel.webview.postMessage({ cmd: 'net.snapshot', snapshot: toListSnapshot(snapshot) });
  }

  private async onMessage(input: unknown): Promise<void> {
    const parsed = messageSchema.safeParse(input);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.cmd) {
      case 'net.clear': this.svc.clear(this.cfg.id); return;
      case 'net.copyText': await vscode.env.clipboard.writeText(msg.text); return;
      case 'net.copyBody': {
        const exchange = this.svc.snapshot(this.cfg.id)?.exchanges.find(ex => ex.id === msg.exchangeId);
        const text = (msg.which === 'request' ? exchange?.requestBody : exchange?.responseBody)?.text;
        if (text == null) return;
        await vscode.env.clipboard.writeText(text);
        return;
      }
      case 'net.getExchange': {
        const exchange = this.svc.snapshot(this.cfg.id)?.exchanges.find(ex => ex.id === msg.exchangeId) ?? null;
        void this.panel.webview.postMessage({ cmd: 'net.exchange', configId: this.cfg.id, exchangeId: msg.exchangeId, revision: msg.revision, exchange });
        return;
      }
      case 'net.exportHar': {
        const snapshot = this.svc.snapshot(this.cfg.id);
        if (!snapshot) return;
        const target = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.join(os.tmpdir(), `${this.cfg.name.replace(/\W+/g, '-')}-${Date.now()}.har`)),
          filters: { HAR: ['har'] },
        });
        if (!target) return;
        const version = vscode.extensions.getExtension('SebastianGross.run-config-manager')?.packageJSON.version ?? '0.0.0';
        await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(toHar(snapshot, version), null, 2)));
        const choice = await vscode.window.showInformationMessage(`HAR written to ${target.fsPath}`, 'Reveal in Explorer');
        if (choice === 'Reveal in Explorer') void vscode.commands.executeCommand('revealFileInOS', target);
        return;
      }
      case 'net.copyCurl': {
        const exchange = this.svc.snapshot(this.cfg.id)?.exchanges.find(ex => ex.id === msg.exchangeId);
        if (!exchange) return;
        await vscode.env.clipboard.writeText(toCurl(exchange));
        vscode.window.setStatusBarMessage('cURL copied', 2000);
        return;
      }
      case 'net.openInEditor': {
        const exchange = this.svc.snapshot(this.cfg.id)?.exchanges.find(ex => ex.id === msg.exchangeId);
        const body = msg.which === 'request' ? exchange?.requestBody : exchange?.responseBody;
        if (body?.text == null) return;
        const contentType = body.contentType?.toLowerCase() ?? '';
        const language = contentType.includes('json') ? 'json' : contentType.includes('xml') ? 'xml' : 'plaintext';
        const doc = await vscode.workspace.openTextDocument({ content: body.text, language });
        await vscode.window.showTextDocument(doc);
        return;
      }
      default: { const exhaustive: never = msg; return exhaustive; }
    }
  }
}
