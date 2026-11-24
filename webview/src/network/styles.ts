import type { CSSProperties } from 'react';

export const muted: CSSProperties = { color: 'var(--vscode-descriptionForeground)' };
export const errorColor = 'var(--vscode-errorForeground, #f44747)';
export const border = '1px solid var(--vscode-editorWidget-border, #444)';
export const tableStyle: CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };
export const cell: CSSProperties = { padding: '3px 8px', borderBottom: '1px solid var(--vscode-widget-border, transparent)', verticalAlign: 'top', textAlign: 'left' };

export function tabButton(active: boolean): CSSProperties {
  return {
    border: 'none', background: 'transparent', padding: '6px 12px', cursor: 'pointer', borderRadius: 0,
    borderBottom: active ? '2px solid var(--vscode-focusBorder, #007acc)' : '2px solid transparent',
    color: active ? 'var(--vscode-foreground)' : 'var(--vscode-descriptionForeground)',
    fontWeight: active ? 600 : 400,
  };
}

export function chip(active: boolean): CSSProperties {
  return {
    padding: '2px 8px', borderRadius: 10, fontSize: 12, cursor: 'pointer',
    border: '1px solid var(--vscode-editorWidget-border, #444)',
    background: active ? 'var(--vscode-button-background)' : 'transparent',
    color: active ? 'var(--vscode-button-foreground)' : 'var(--vscode-foreground)',
  };
}
