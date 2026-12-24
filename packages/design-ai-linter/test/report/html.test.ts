import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import { JSDOM } from 'jsdom';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { discover } from '../../src/discovery/discover';
import { analyzeGap } from '../../src/gap/analyzeGap';
import { extractRules } from '../../src/registry/ruleRegistry';
import { renderHtml } from '../../src/report/htmlReport';

const FIXTURE = path.resolve(__dirname, '../fixtures/inventory-app');
const HOSTILE = '</script><img src=x onerror="window.hacked=1"><!--';

let dir: string;
const at = (file: string) => path.join(dir, file);
const open = (html: string) => new JSDOM(html, { runScripts: 'dangerously' }).window;

async function setup(rule = 'トークンをハードコードしない（色、余白）') {
    fs.cpSync(FIXTURE, dir, { recursive: true });
    fs.mkdirSync(at('skills/design-system'), { recursive: true });
    fs.writeFileSync(at('skills/design-system/SKILL.md'), `# S\n## Rules\n- ${rule}\n`);
    await extractRules({ project: dir });
    const file = at('skills/design-system/rules.json');
    const registry = JSON.parse(fs.readFileSync(file, 'utf-8'));
    Object.assign(registry.rules[0], { status: 'approved', severity: 'error' });
    fs.writeFileSync(file, JSON.stringify(registry));
}
const gap = () => analyzeGap({ project: dir, toolVersion: '1.0.0' });

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-html-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('renderHtml', () => {
    it('集計・一覧・絞り込みの件数がJSONと一致し、根拠を表示する', async () => {
        await setup();
        const result = await gap();
        const window = open(renderHtml(result));
        const { document } = window;
        const { statistics, findings } = result;
        const legend = document.querySelector('.legend')!.textContent!;
        for (const [label, count] of [['適合', statistics.pass], ['違反', statistics.fail], ['要確認', statistics.review], ['評価不能', statistics.unknown], ['適用外', statistics.notApplicable]]) {
            expect(legend).toContain(`${label} ${count}件`);
        }
        const section = document.getElementById('gap')!;
        const rows = () => [...section.querySelectorAll('.rows > li')];
        const select = (name: string, value: string) => {
            const element = section.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
            element.value = value;
            expect(element.value).toBe(value);
            element.dispatchEvent(new window.Event('change'));
        };
        expect(rows()).toHaveLength(findings.length);
        for (const verdict of ['fail', 'unknown', 'pass', 'review', 'not-applicable']) {
            select('verdict', verdict);
            expect(rows()).toHaveLength(findings.filter(finding => finding.verdict === verdict).length);
        }
        select('verdict', 'fail');
        select('file', 'src/page.css');
        select('category', 'color');
        expect(rows()).toHaveLength(findings.filter(f => f.verdict === 'fail' && f.location?.path === 'src/page.css' && f.category === 'color').length);

        const search = section.querySelector('input')!;
        search.value = '#1A73E8 page.css';
        search.dispatchEvent(new window.Event('input'));
        expect(rows()).toHaveLength(1);
        const details = rows()[0].querySelector('details')!;
        details.open = true;
        details.dispatchEvent(new window.Event('toggle'));
        expect(details.textContent).toContain('トークンをハードコードしない');
        expect(details.textContent).toContain('skills/design-system/SKILL.md:3');
        expect(details.textContent).toContain('--color-primary（src/tokens.css:2）');

        search.value = '存在しない';
        search.dispatchEvent(new window.Event('input'));
        expect(section.querySelector('[role=status]')!.textContent).toContain('一致するものはありません');
    });

    it('Discoveryのみでは、適合率と判定を表示しない', async () => {
        const result = await discover({ project: FIXTURE, toolVersion: '1.0.0' });
        const { document } = open(renderHtml(result));
        expect(document.getElementById('gap')).toBeNull();
        expect(document.getElementById('rules')).toBeNull();
        expect(document.getElementById('overview')!.textContent).toContain('適合率はありません');
        expect(document.getElementById('overview')!.textContent).not.toContain('%');
        const components = result.inventory.components!.length + result.inventory.externalComponents!.length;
        expect(document.querySelectorAll('#components .rows > li')).toHaveLength(components);
    });

    it('プロジェクト由来のHTMLやスクリプトを、文字として表示する', async () => {
        await setup(`トークンをハードコードしない（色） ${HOSTILE}`);
        const result = await gap();
        result.discovery.project.name = HOSTILE;
        result.findings[0].actual = HOSTILE;
        result.discovery.inventory.tokens![0].value = HOSTILE;
        result.discovery.inventory.components![0].name = HOSTILE;
        result.discovery.failures[0].detail = HOSTILE;
        result.discovery.unresolved[0].detail = HOSTILE;
        const window = open(renderHtml(result));
        window.document.querySelectorAll('details').forEach(details => {
            details.open = true;
            details.dispatchEvent(new window.Event('toggle'));
        });
        expect((window as unknown as { hacked?: number }).hacked).toBeUndefined();
        expect(window.document.querySelectorAll('img')).toHaveLength(0);
        expect(window.document.querySelectorAll('script')).toHaveLength(2);
        for (const id of ['rules', 'gap', 'tokens', 'components', 'limits']) {
            expect(window.document.getElementById(id)!.textContent, id).toContain(HOSTILE);
        }
        expect(window.document.querySelector('h1')!.textContent).toContain(HOSTILE);
    });

    it('外部への参照と絶対パスを含まず、通信を禁止する', async () => {
        await setup();
        const html = renderHtml(await gap());
        expect(html).toContain("default-src 'none'");
        expect(html).not.toMatch(/(?:src|href)="(?!#)|@import|url\(/);
        expect(html).not.toContain(dir);
        expect(html).not.toContain(fs.realpathSync(dir));
    });

    it('件数が多い場合は分けて表示する', async () => {
        fs.writeFileSync(at('a.css'), Array.from({ length: 120 }, (_, i) => `.a${i} { padding: ${i + 1}px; }`).join('\n'));
        const { document } = open(renderHtml(await discover({ project: dir, toolVersion: '1.0.0' })));
        const more = document.querySelector<HTMLButtonElement>('#tokens .more')!;
        const count = () => document.querySelectorAll('#tokens .rows > li').length;
        expect([count(), more.hidden]).toEqual([50, false]);
        more.click();
        expect(document.activeElement).toBe(document.querySelectorAll('#tokens summary')[50]);
        more.click();
        expect([count(), more.hidden]).toEqual([120, true]);
    });
});

describe('dslint report', () => {
    const cli = (...args: string[]) => spawnSync(process.execPath,
        ['--import', pathToFileURL(require.resolve('tsx')).href, path.resolve(__dirname, '../../src/cli/cli.ts'), ...args],
        { cwd: dir, encoding: 'utf-8' });

    it('保存したJSONから、直接出力したものと同じ内容のHTMLを作る', async () => {
        await setup();
        expect(cli('gap', '-o', 'reports/gap.json').status).toBe(0);
        expect(cli('report', '--input', 'reports/gap.json', '--format', 'html', '--output', 'reports/gap.html').status).toBe(0);
        const html = fs.readFileSync(at('reports/gap.html'), 'utf-8');
        expect(html).toBe(renderHtml(JSON.parse(fs.readFileSync(at('reports/gap.json'), 'utf-8'))));

        expect(cli('report', '-i', 'reports/gap.json', '-o', 'reports/gap.html').status).toBe(1);
        expect(cli('report', '-i', 'reports/gap.json', '-o', 'reports/gap.html', '--force').status).toBe(0);
        fs.writeFileSync(at('index.html'), '<!DOCTYPE html><title>app</title>');
        expect(cli('discover', '--format', 'html', '-o', 'index.html', '--force').status).toBe(1);
        expect(fs.readFileSync(at('index.html'), 'utf-8')).toContain('app');
    });

    it('dslintのレポートではないJSONと、集計が合わないJSONを拒否する', async () => {
        await setup();
        fs.writeFileSync(at('other.json'), '{"kind":"other"}');
        expect(cli('report', '-i', 'other.json').stderr).toContain('dslint gap');
        const result = await gap();
        result.statistics.pass += 1;
        fs.writeFileSync(at('bad.json'), JSON.stringify(result));
        const rejected = cli('report', '-i', 'bad.json');
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain('一致しません');
    });
});
