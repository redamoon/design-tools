import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { ChangeResult, FileChange } from './planChange';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const STYLE = 'body{font:16px/1.6 system-ui,sans-serif;margin:12px;color:#191919;background:#fff}.toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:end;padding:12px 0}.field{display:grid}.button{padding:8px 16px;border:1px solid #666;border-radius:4px;background:#fff}.primary{background:#0b57b7;color:#fff}input{font:inherit;padding:6px;max-width:100%}footer{display:flex;gap:8px}';

/** 変更前と変更後のアプリを、別の一時フォルダーに用意する */
export function writeVariants(root: string, changes: FileChange[], directory: string): { before: string; after: string } {
    const variants = { before: path.join(directory, 'before'), after: path.join(directory, 'after') };
    for (const [key, target] of Object.entries(variants) as ['before' | 'after', string][]) {
        fs.cpSync(root, target, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
        for (const change of changes) fs.writeFileSync(path.join(target, change.path), change[key]);
    }
    return variants;
}

/** 別プロセスで静的なHTMLにする。アプリを起動しないため、操作の結果は表示しない */
export function renderStatic(app: string): string {
    const script = `const React=require('react');const{renderToStaticMarkup}=require('react-dom/server');const m=require(${JSON.stringify(path.join(app, 'src/App.tsx'))});process.stdout.write(renderToStaticMarkup(React.createElement(m.default)))`;
    return execFileSync(process.execPath, ['--import', 'tsx', '-e', script], { cwd: path.resolve(__dirname, '..'), encoding: 'utf-8', env: { ...process.env, TSX_TSCONFIG_PATH: path.join(app, 'tsconfig.json') } });
}

export function unifiedDiff(variants: { before: string; after: string }, changes: FileChange[]): string {
    return changes.map(({ path: file }) => {
        const { stdout } = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', path.join(variants.before, file), path.join(variants.after, file)], { encoding: 'utf-8' });
        return `--- a/${file}\n+++ b/${file}\n${stdout.slice(stdout.indexOf('@@'))}`;
    }).join('\n');
}

const frame = (title: string, html: string, width: number) =>
    `<figure><figcaption>${title}</figcaption><iframe sandbox="" title="${title}" width="${width}" height="420" srcdoc="${escapeHtml(`<!DOCTYPE html><meta name="viewport" content="width=device-width"><style>${STYLE}</style>${html}`)}"></iframe></figure>`;

export function renderPreview(result: Extract<ChangeResult, { status: 'ready' }>, html: { before: string; after: string }, diff: string): string {
    return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>変更案 ${escapeHtml(result.plan.id)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src about:">
<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui,sans-serif;margin:0 auto;padding:24px 16px;max-width:1240px}figure{margin:0}.pair{display:flex;gap:16px;overflow-x:auto}.wide{flex-direction:column}iframe{border:1px solid #888;background:#fff}pre{overflow-x:auto;padding:12px;border:1px solid #888}</style></head><body>
<h1>${escapeHtml(result.plan.request)}</h1>
<p>まだ適用していません。承認する場合の番号: <code>${result.approval}</code></p>
<h2>スマートフォン（375px）</h2><div class="pair">${frame('変更前（375px）', html.before, 375)}${frame('変更後（375px）', html.after, 375)}</div>
<h2>PC（1000px）</h2><div class="pair wide">${frame('変更前（1000px）', html.before, 1000)}${frame('変更後（1000px）', html.after, 1000)}</div>
<p>初期表示だけの静的なプレビューです。スタイルは確認用で、実際の画面とは異なります。</p>
<h2>差分</h2><pre>${escapeHtml(diff)}</pre></body></html>
`;
}
