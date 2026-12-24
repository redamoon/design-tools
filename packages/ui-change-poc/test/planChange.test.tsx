import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import { JSDOM } from 'jsdom';
import os from 'os';
import path from 'path';
import type { ComponentType } from 'react';
import type { AnalysisResult } from '../../design-ai-linter/src/analysis/schema';
import { discover } from '../../design-ai-linter/src/discovery/discover';
import { assertPreserved } from '../src/applyPatch';
import { Constraint, declarationSchema } from '../src/ontology';
import { Operation, Plan, planSchema } from '../src/patchIr';
import { ChangeResult, planChange } from '../src/planChange';
import { renderPreview, writeVariants } from '../src/preview';
import { applyInWorktree } from '../src/worktree';

const PACKAGE = path.resolve(__dirname, '..');
const ROOT = path.join(PACKAGE, 'fixtures/app');
const UI = 'src/ui/index.tsx#';
const readPlan = (name: string) => planSchema.parse(JSON.parse(fs.readFileSync(path.join(PACKAGE, `plans/${name}.json`), 'utf-8')));

let discovery: AnalysisResult;
let constraints: Constraint[];
beforeAll(async () => {
    discovery = await discover({ project: ROOT, toolVersion: 'test' });
    ({ constraints } = declarationSchema.parse(JSON.parse(fs.readFileSync(path.join(PACKAGE, 'fixtures/ontology.json'), 'utf-8'))));
});

const temporary: string[] = [];
const makeTemp = (prefix: string) => {
    const dir = fs.mkdtempSync(prefix);
    temporary.push(dir);
    return dir;
};
afterEach(() => {
    for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const run = (plan: Plan) => planChange(ROOT, plan, discovery, constraints);
const ready = (result: ChangeResult) => {
    if (result.status !== 'ready') throw new Error(result.reason);
    return result;
};
const SEARCH = readPlan('add-search').operations[0] as Extract<Operation, { op: 'insert' }>;
const MOVE = readPlan('move-register').operations[0] as Extract<Operation, { op: 'move' }>;
const codeOf = (...operations: Operation[]) => {
    const result = run({ id: 'x', request: 'x', operations });
    return result.status === 'held' ? result.code : result.status;
};

describe('保留の条件', () => {
    it('未知の要求・禁止された部品・足りないpropsを保留にする', () => {
        expect(run(readPlan('unknown-chart'))).toMatchObject({ status: 'held', code: 'unknown-component' });
        expect(codeOf({ ...SEARCH, componentId: `${UI}Chart` })).toBe('unknown-component');
        expect(codeOf({ ...SEARCH, componentId: `${UI}LegacySearchBox` })).toBe('constraint');
        expect(codeOf({ ...SEARCH, props: { label: { literal: '検索' } } })).toBe('missing-prop');
    });

    it('アンカーが曖昧、または見つからない場合を保留にする', () => {
        expect(codeOf({ ...SEARCH, anchor: { tag: 'Button' }, position: 'before' })).toBe('anchor-ambiguous');
        expect(codeOf({ ...SEARCH, anchor: { tag: 'Sidebar' } })).toBe('anchor-not-found');
    });

    it('条件付きの要素・繰り返しの中・自分自身の中への移動を保留にする', () => {
        expect(codeOf({ ...MOVE, source: { tag: 'Button', text: '条件を消す' } })).toBe('unsafe-position');
        expect(codeOf({ ...MOVE, source: { tag: 'Button', text: '絞り込む' } })).toBe('unsafe-position');
        expect(codeOf({ ...MOVE, source: { tag: 'Toolbar' }, anchor: { tag: 'span' } })).toBe('unsafe-position');
        expect(codeOf({ ...SEARCH, anchor: { tag: 'Button', text: '条件を消す' }, position: 'before' })).toBe('unsafe-position');
    });

    it('存在しない変数や、型の合わない値を保留にする', () => {
        expect(codeOf({ ...SEARCH, props: { ...SEARCH.props, value: { ref: 'keyword' } } })).toBe('type-error');
        expect(codeOf({ ...SEARCH, props: { ...SEARCH.props, onChange: { ref: 'query' } } })).toBe('type-error');
    });

    it('保護対象と解析対象外のファイルを変更しない', () => {
        expect(codeOf({ ...SEARCH, file: 'src/missing.tsx' })).toBe('file-not-found');
        const app = makeTemp(path.join(os.tmpdir(), 'ui-protected-'));
        fs.mkdirSync(path.join(app, 'src/auth'), { recursive: true });
        fs.writeFileSync(path.join(app, 'src/auth/Login.tsx'), 'export const Login = () => <main />;');
        const files = [...discovery.scope.files, { path: 'src/auth/Login.tsx', language: 'typescript' as const, bytes: 1, lines: 1 }];
        const result = planChange(app, { id: 'x', request: 'x', operations: [{ ...SEARCH, file: 'src/auth/Login.tsx' }] }, { ...discovery, scope: { ...discovery.scope, files } }, constraints);
        expect(result).toMatchObject({ status: 'held', code: 'protected-file' });
    });

    it('計画には、処理のコードやアプリの外のパスを書けない', () => {
        const parse = (operation: object) => planSchema.safeParse({ id: 'x', request: 'x', operations: [operation] }).success;
        expect(parse(SEARCH)).toBe(true);
        expect(parse({ ...SEARCH, props: { onChange: { ref: 'fetch("/api")' } } })).toBe(false);
        expect(parse({ ...SEARCH, file: '../other/App.tsx' })).toBe(false);
    });

    it('既存のハンドラーや処理が変わることを検出する', () => {
        const before = 'const n = 1;\nexport const A = () => <button onClick={() => save(n)}>x</button>;';
        expect(() => assertPreserved('a.tsx', before, before.replace('save(n)', 'save(2)'), 1)).toThrow('失われます');
        expect(() => assertPreserved('a.tsx', before, before.replace('n = 1', 'n = 2'), 0)).toThrow('画面の構造以外');
        expect(() => assertPreserved('a.tsx', before, before.replace('<button', '<button disabled={true}'), 0)).toThrow('計画にない');
        expect(() => assertPreserved('a.tsx', before, before, 0)).not.toThrow();
    });
});

describe('置き換え', () => {
    it('属性と子要素を引き継ぎ、必要なimportを加える', () => {
        const { changes } = ready(run({ id: 'x', request: 'x', operations: [{ op: 'replace', file: 'src/App.tsx', source: { tag: 'Button', text: '登録' }, componentId: `${UI}DangerButton`, props: {} }] }));
        expect(changes[0].after).toContain('<DangerButton onClick={register}>登録</DangerButton>');
        expect(changes[0].after).toContain("import { Button, DangerButton, Tabs, Toolbar } from './ui';");
    });

    it('既存の属性は上書きしない', () => {
        expect(codeOf({ op: 'replace', file: 'src/App.tsx', source: { tag: 'Button', text: '登録' }, componentId: `${UI}DangerButton`, props: { onClick: { ref: 'setQuery' } } })).toBe('behavior-changed');
    });
});

/** 変更後のアプリを実際に動かす */
async function open(changes: Extract<ChangeResult, { status: 'ready' }>['changes'], key: 'before' | 'after') {
    const variants = writeVariants(ROOT, changes, makeTemp(path.join(PACKAGE, 'test/.variant-')));
    const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { default: App } = await import(/* @vite-ignore */ path.join(variants[key], 'src/App.tsx')) as { default: ComponentType };
    const root = createRoot(window.document.getElementById('root')!);
    await act(async () => root.render(createElement(App)));
    const { document } = window;
    return {
        items: () => [...document.querySelectorAll('li')].map(item => item.firstChild!.textContent),
        focusOrder: () => [...document.querySelectorAll('button, input')].map(element => element.closest('label')?.textContent || element.textContent),
        click: (text: string) => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === text)!.click()),
        type: (value: string) => act(async () => {
            const input = document.querySelector('input')!;
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new window.Event('input', { bubbles: true }));
        }),
        close: () => act(async () => root.unmount())
    };
}

describe('変更後の動作', () => {
    const ALL = ['青木商店', '石田工業', '上野デザイン'];

    it.each(['add-search', 'move-register'])('%s: 登録・絞り込み・条件の解除が、変更前と同じように動く', async name => {
        const { changes } = ready(run(readPlan(name)));
        for (const key of ['before', 'after'] as const) {
            const app = await open(changes, key);
            expect(app.items()).toEqual(ALL);
            await app.click('登録');
            expect(app.items()).toEqual([...ALL, '新規顧客4']);
            await app.click('絞り込む');
            expect(app.items()).toEqual(['青木商店']);
            await app.click('条件を消す');
            expect(app.items()).toHaveLength(4);
            await app.close();
        }
    });

    it('追加した検索欄で絞り込め、フォーカス順は見た目の順になる', async () => {
        const app = await open(ready(run(readPlan('add-search'))).changes, 'after');
        expect(app.focusOrder()).toEqual(['一覧', '設定', '顧客を検索', '絞り込む', '絞り込む', '絞り込む', '登録', '条件を消す']);
        await app.type('石田');
        expect(app.items()).toEqual(['石田工業']);
        await app.close();
    });

    it('移動した登録ボタンのフォーカス順が、移動先の位置になる', async () => {
        const app = await open(ready(run(readPlan('move-register'))).changes, 'after');
        expect(app.focusOrder()).toEqual(['一覧', '設定', '登録', '絞り込む', '絞り込む', '絞り込む', '条件を消す']);
        await app.close();
    });
});

describe('承認と適用', () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8' });

    it('承認した差分だけを専用worktreeに書き込み、元の作業ツリーを変えない', () => {
        const base = makeTemp(path.join(os.tmpdir(), 'ui-change-'));
        const app = path.join(base, 'repo/app');
        fs.cpSync(ROOT, app, { recursive: true });
        // reactの型は、元のパッケージのものを使う
        fs.symlinkSync(path.join(PACKAGE, 'node_modules'), path.join(base, 'node_modules'));
        git(app, 'init', '-q');
        git(app, 'add', '.');
        git(app, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'init');

        const result = ready(planChange(app, readPlan('add-search'), discovery, constraints));
        const destination = path.join(base, 'worktree');
        expect(() => applyInWorktree(app, result, 'wrong', destination)).toThrow('一致しません');
        expect(fs.existsSync(destination)).toBe(false);

        const { branch, diff } = applyInWorktree(app, result, result.approval, destination);
        expect(branch).toBe(`ui-change/add-search-${result.approval}`);
        expect(diff.split('\n').filter(line => /^[+-](?![+-])/.test(line))).toHaveLength(3);
        expect(git(app, 'status', '--porcelain')).toBe('');
        expect(fs.readFileSync(path.join(app, 'src/App.tsx'), 'utf-8')).toBe(result.changes[0].before);

        fs.appendFileSync(path.join(app, 'src/App.tsx'), '\n// 作業中\n');
        const dirty = ready(planChange(app, readPlan('add-search'), discovery, constraints));
        expect(dirty.approval).not.toBe(result.approval);
        expect(() => applyInWorktree(app, dirty, dirty.approval, path.join(base, 'other'))).toThrow('コミットしていない変更');
    });

    it('保留中の計画は、承認しても適用できない', () => {
        expect(() => applyInWorktree(ROOT, run(readPlan('unknown-chart')), '', '/nonexistent')).toThrow('保留中');
    });

    it('プレビューに含まれるHTMLを、実行されない形で埋め込む', () => {
        const result = ready(run(readPlan('add-search')));
        result.plan.request = '<script>window.hacked = 1</script>';
        const { window } = new JSDOM(renderPreview(result, { before: '"><script>window.hacked = 1</script>', after: '' }, '<b>'), { runScripts: 'dangerously' });
        expect((window as unknown as { hacked?: number }).hacked).toBeUndefined();
        expect(window.document.querySelectorAll('script, b')).toHaveLength(0);
        expect([...window.document.querySelectorAll('iframe')].every(frame => frame.getAttribute('sandbox') === '')).toBe(true);
    });
});
