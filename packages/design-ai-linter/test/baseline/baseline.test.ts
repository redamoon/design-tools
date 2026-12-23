import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import { JSDOM } from 'jsdom';
import { fromMarkdown } from 'mdast-util-from-markdown';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { createBaseline } from '../../src/baseline/baseline';
import { analyzeGap } from '../../src/gap/analyzeGap';
import { GapResult } from '../../src/gap/schema';
import { extractRules } from '../../src/registry/ruleRegistry';
import { RuleRegistry } from '../../src/registry/schema';
import { renderHtml } from '../../src/report/htmlReport';
import { renderMarkdown } from '../../src/report/markdownReport';

const RULES = 'skills/design-system/rules.json';
let dir: string;
const at = (file: string) => path.join(dir, file);
function write(file: string, content: string) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), content);
}
function editRules(edit: (registry: RuleRegistry) => void) {
    const registry = JSON.parse(fs.readFileSync(at(RULES), 'utf-8'));
    edit(registry);
    write(RULES, JSON.stringify(registry));
}
const run = (options: { baseline?: string; include?: string[]; exclude?: string[] } = {}) => analyzeGap({ project: dir, toolVersion: '1.0.0', ...options });
async function save(options = {}) {
    write('baseline.json', JSON.stringify(createBaseline(await run(options))));
}
const compare = (options = {}) => run({ baseline: at('baseline.json'), ...options });
const changes = ({ comparison }: GapResult) => comparison!.changes
    .map(({ status, reason, actual, location }) => `${status} ${location!.path}:${location!.line} ${actual}${reason ? ` ${reason}` : ''}`).sort();

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-baseline-'));
    write('skills/design-system/SKILL.md', '# S\n## Rules\n- トークンをハードコードしない（色、余白）\n');
    await extractRules({ project: dir });
    editRules(({ rules }) => { Object.assign(rules[0], { id: 'no-hardcode', status: 'approved', severity: 'error' }); });
    write('src/a.css', '.a { color: #111; }\n.b { padding: 4px; }\n');
    write('src/b.css', '.a { color: #222; }\n');
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('ベースライン比較', () => {
    it('行のずれは既存、増えた違反は新規、なくなった違反は解消にする', async () => {
        await save();
        write('src/a.css', '\n\n\n.x { margin: 9px; }\n.a { color: #111; }\n');
        write('src/new.css', '.n { color: #333; }');
        fs.rmSync(at('src/b.css'));
        expect(changes(await compare())).toEqual([
            'existing src/a.css:5 #111', 'new src/a.css:4 9px', 'new src/new.css:1 #333',
            'resolved src/a.css:2 4px', 'resolved src/b.css:1 #222'
        ]);
    });

    it('除外したファイルと構文エラーのファイルは、解消ではなく比較不能にする', async () => {
        await save();
        write('src/a.css', '.a { color: #111; ');
        expect(changes(await compare({ exclude: ['src/b.css'] }))).toEqual([
            'unverified src/a.css:1 #111 not-analyzed', 'unverified src/a.css:2 4px not-analyzed', 'unverified src/b.css:1 #222 not-analyzed'
        ]);
        expect((await compare({ exclude: ['src/b.css'] })).comparison!.notices).toHaveLength(1);
    });

    it('基準の作成時に解析していないファイルの違反は、新規にしない', async () => {
        write('src/a.css', '.a { color: #111; ');
        await save({ exclude: ['src/b.css'] });
        write('src/a.css', '.a { color: #111; }');
        expect(changes(await compare())).toEqual([
            'unverified src/a.css:1 #111 not-in-baseline', 'unverified src/b.css:1 #222 not-in-baseline'
        ]);
    });

    it('動的な書き方に変わって消えた違反は、解消にしない', async () => {
        write('src/c.tsx', "export const C = () => <p style={{ color: '#444' }} />;");
        await save();
        write('src/c.tsx', 'export const C = ({ c }: { c: string }) => <p style={{ color: c }} />;');
        expect(changes(await compare())).toContain('unverified src/c.tsx:1 #444 became-unknown');
    });

    it('ルールが変わった場合、増減した違反を比較不能にする', async () => {
        await save();
        editRules(({ rules }) => { Object.assign(rules[0].evaluation, { categories: ['color', 'typography'] }); });
        write('src/b.css', '.a { color: #222; font-size: 10px; }');
        const result = await compare();
        expect(changes(result)).toEqual([
            'existing src/a.css:1 #111', 'existing src/b.css:1 #222',
            'unverified src/a.css:2 4px rule-changed', 'unverified src/b.css:1 10px rule-changed'
        ]);
        expect(result.comparison!.notices[0]).toContain('no-hardcode');

        editRules(({ rules }) => { rules[0].status = 'rejected'; });
        expect((await compare()).comparison!.statistics).toEqual({ new: 0, existing: 0, resolved: 0, unverified: 3 });
    });

    it('同じ内容が複数ある場合は、件数の差で判断し、特定できないことを示す', async () => {
        write('src/a.css', '.a { color: #111; }\n.b { color: #111; }');
        await save();
        expect((await compare()).comparison!.changes.some(({ ambiguous }) => ambiguous)).toBe(false);
        write('src/a.css', '.a { color: #111; }\n.b { color: #111; }\n.c { color: #111; }');
        const added = (await compare()).comparison!;
        expect(added.statistics).toEqual({ new: 1, existing: 3, resolved: 0, unverified: 0 });
        expect(added.changes.filter(({ ambiguous }) => ambiguous)).toHaveLength(3);
        write('src/a.css', '.a { color: #111; }');
        expect((await compare()).comparison!.statistics).toEqual({ new: 0, existing: 2, resolved: 1, unverified: 0 });
    });
});

describe('レポートへの反映', () => {
    it('Markdown・HTML・JSONの集計が一致する', async () => {
        await save();
        write('src/a.css', '.a { color: #111; }\n.c { color: #555; }');
        const result = await compare();
        const { statistics, comparison } = result;
        expect(comparison!.statistics).toEqual({ new: 1, existing: 2, resolved: 1, unverified: 0 });

        const markdown = renderMarkdown(result);
        expect(markdown).toContain('新規 1件 / 既存 2件 / 解消 1件 / 比較不能 0件');
        expect(markdown).toContain(`適合 ${statistics.pass}件 / 違反 ${statistics.fail}件 / 要確認 ${statistics.review}件`);
        expect(markdown).toContain('### 新規（1件）\n\n- `src/a.css:2` `color: #555`');

        const { document } = new JSDOM(renderHtml(result), { runScripts: 'dangerously' }).window;
        expect([...document.querySelectorAll('#changes .figures dd')].map(node => node.textContent)).toEqual(['1', '2', '1', '0']);
        expect(document.querySelectorAll('#changes .rows > li')).toHaveLength(4);
    });

    it('Markdownでも、プロジェクト由来の文字列を記法として解釈させない', async () => {
        const result = await run();
        const hostile = '`` <img src=x> [a](https://example.com) @someone | *x*\n# 見出し';
        result.findings[0].actual = hostile;
        result.rules[0].source.text = hostile;
        result.discovery.project.name = hostile;
        const markdown = renderMarkdown(result);
        const types = new Set<string>();
        const headings: string[] = [];
        const texts: string[] = [];
        const visit = (node: { type: string; value?: string; children?: unknown[]; depth?: number }) => {
            types.add(node.type);
            if (node.type === 'text') texts.push(node.value!);
            if (node.type === 'heading') headings.push(String(node.depth));
            (node.children as (typeof node)[] | undefined)?.forEach(visit);
        };
        visit(fromMarkdown(markdown.replace(/^<!--.*-->\n/, '')) as Parameters<typeof visit>[0]);
        for (const type of ['html', 'link', 'image', 'emphasis']) expect(types.has(type), type).toBe(false);
        expect(headings.filter(depth => depth === '1')).toHaveLength(1);
        expect(texts.join('\n')).not.toContain('@someone');
    });
});

describe('dslint baseline', () => {
    const cli = (...args: string[]) => spawnSync(process.execPath,
        ['--import', pathToFileURL(require.resolve('tsx')).href, path.resolve(__dirname, '../../src/cli/cli.ts'), ...args],
        { cwd: dir, encoding: 'utf-8' });

    it('明示した場合だけ基準を保存・更新し、レポートの出力では上書きしない', () => {
        expect(cli('gap', '-o', 'gap.json').status).toBe(0);
        expect(cli('baseline', '-i', 'gap.json', '-o', 'base.json').status).toBe(0);
        const before = fs.readFileSync(at('base.json'), 'utf-8');
        expect(cli('baseline', '-i', 'gap.json', '-o', 'base.json').status).toBe(1);
        expect(cli('gap', '-o', 'base.json', '--force').status).toBe(1);
        expect(cli('baseline', '-i', 'gap.json', '-o', 'gap.json', '--force').status).toBe(1);

        const compared = cli('gap', '--baseline', 'base.json', '--format', 'markdown', '-o', 'gap.md');
        expect(compared.status).toBe(0);
        expect(compared.stderr).toContain('新規 0件 / 既存 3件');
        expect(fs.readFileSync(at('base.json'), 'utf-8')).toBe(before);
        expect(cli('baseline', '-i', 'gap.json', '-o', 'base.json', '--force').status).toBe(0);
    });

    it('ベースラインがない、または形式が違う場合はエラーにする', () => {
        expect(cli('gap', '--baseline', 'none.json').status).toBe(1);
        write('other.json', '{}');
        expect(cli('gap', '--baseline', 'other.json').stderr).toContain('dslint baseline');
    });

    it('--fail-on-newは、既存の違反だけなら0、新規の違反は2、確認できなければ3にする', () => {
        cli('gap', '-o', 'gap.json');
        cli('baseline', '-i', 'gap.json', '-o', 'base.json');
        const gate = (...args: string[]) => cli('gap', '--baseline', 'base.json', '--fail-on-new', '-o', 'out.json', '--force', ...args);
        expect(gate().status).toBe(0);
        expect(cli('gap', '--fail-on-new').status).toBe(1);

        write('src/new.css', '.n { color: #333; }');
        expect(gate().status).toBe(2);
        expect(JSON.parse(fs.readFileSync(at('out.json'), 'utf-8')).comparison.statistics.new).toBe(1);
        expect(cli('gap', '--baseline', 'base.json', '-o', 'out.json', '--force').status).toBe(0);
        // レポートを書き込めない場合は、新規の違反があっても実行エラーとして扱う
        expect(cli('gap', '--baseline', 'base.json', '--fail-on-new', '-o', 'out.json').status).toBe(1);

        write('src/new.css', '.n { color: #333; ');
        const broken = gate();
        expect(broken.status).toBe(3);
        expect(broken.stderr).toContain('src/new.css');
        fs.rmSync(at('src/new.css'));

        editRules(({ rules }) => { rules[0].status = 'draft'; });
        expect(gate().status).toBe(3);
    });
});
