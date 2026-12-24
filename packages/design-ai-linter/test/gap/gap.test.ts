import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { analyzeGap } from '../../src/gap/analyzeGap';
import { GapResult, gapResultSchema } from '../../src/gap/schema';
import { toDiagnostics } from '../../src/gap/toDiagnostics';
import { extractRules } from '../../src/registry/ruleRegistry';
import { Rule } from '../../src/registry/schema';
import { generatePRCommentReport } from '../../src/reporters';

const FIXTURE = path.resolve(__dirname, '../fixtures/inventory-app');
const SKILL = 'skills/design-system/SKILL.md';
const RULES = 'skills/design-system/rules.json';

let dir: string;
const at = (file: string) => path.join(dir, file);
function write(file: string, content: string) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), content);
}
/** 1件目: ハードコード禁止、2件目: 人が確認するルール */
async function setup(...edits: Partial<Rule>[]) {
    write(SKILL, '# Skill\n## Rules\n- トークンをハードコードしない（色、余白）\n- 役割名を優先する\n');
    await extractRules({ project: dir });
    const registry = JSON.parse(fs.readFileSync(at(RULES), 'utf-8'));
    edits.forEach((edit, i) => Object.assign(registry.rules[i], edit));
    write(RULES, JSON.stringify(registry));
}
const approved: Partial<Rule> = { id: 'no-hardcode', status: 'approved', severity: 'warning' };
const run = () => analyzeGap({ project: dir, toolVersion: '0.0.0' });
const lines = (result: GapResult, file?: string) => result.findings
    .filter(({ location }) => !file || location?.path === file)
    .map(({ verdict, reason, property, actual, location }) => `${location?.line ?? '-'} ${verdict} ${reason} ${property ?? '-'} ${actual ?? '-'}`);

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-gap-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('analyzeGap', () => {
    it('生の値・変数参照・代替値・未定義の変数・定義を区別する', async () => {
        await setup(approved);
        write('src/a.css', [
            ':root { --brand: #1A73E8; --alias: var(--brand); }',
            '.a { color: #1a73e8; padding: 8px; font-size: 16px; }',
            '.b { color: var(--brand); margin: var(--missing, 4px); }'
        ].join('\n'));
        const result = await run();
        expect(lines(result)).toEqual([
            '1 not-applicable definition - --brand: #1A73E8',
            '2 fail hardcoded-value color #1a73e8',
            '2 fail hardcoded-value padding 8px',
            '3 pass token-reference color --brand',
            '3 unknown undefined-variable margin --missing',
            '3 review fallback-value margin 4px'
        ]);
        expect(result.findings[1]).toMatchObject({
            ruleId: 'no-hardcode', severity: 'warning', expected: 'トークンをハードコードしない（色、余白）',
            candidates: [{ name: '--brand', path: 'src/a.css', line: 1 }]
        });
        expect(result.findings[2].candidates).toEqual([]);
        expect(result.statistics).toEqual({ pass: 1, fail: 2, review: 1, unknown: 1, notApplicable: 1, complianceRate: 1 / 3, coverage: 3 / 5 });
        expect(result.rules[0]).toMatchObject({ id: 'no-hardcode', state: 'approved', source: { startLine: 3 }, summary: { fail: 2 } });
    });

    it('動的なスタイルと構文エラーを評価不能にし、ルールに関係しない未解析は含めない', async () => {
        await setup(approved);
        fs.cpSync(path.join(FIXTURE, 'src'), at('src'), { recursive: true });
        const result = await run();
        expect(lines(result, 'src/App.tsx').filter(line => line.includes('unknown'))).toEqual([
            // widthの動的な値（22行目）と、解決できないimportは含まない
            '22 unknown unresolved - -', '22 unknown unresolved - -', '24 unknown unresolved - -'
        ]);
        expect(lines(result, 'src/broken.css')).toEqual(['- unknown analysis-failure - -']);
        expect(gapResultSchema.safeParse(JSON.parse(JSON.stringify(result))).success).toBe(true);
    });

    it('未承認のルールは評価せず、適合率を算出不可にする', async () => {
        await setup();
        write('src/a.css', '.a { color: #fff; }');
        const result = await run();
        expect(result.findings).toEqual([]);
        expect(result.statistics).toMatchObject({ pass: 0, complianceRate: null, coverage: null });
        expect(result.warnings.map(({ code }) => code)).toEqual(['unapproved-rules', 'no-compliance-rate']);
    });

    it('違反が0件の場合と、評価できない場合を区別する', async () => {
        await setup(approved);
        write('src/a.css', ':root { --c: #fff; } .a { color: var(--c); }');
        expect((await run()).statistics).toMatchObject({ fail: 0, complianceRate: 1, coverage: 1 });
        write('src/a.css', '.a { display: block; }');
        expect((await run()).statistics).toMatchObject({ fail: 0, complianceRate: null, coverage: null });
    });

    it('人が確認するルールは要確認、文章が変わったルールは評価不能にする', async () => {
        await setup(approved, { status: 'approved', severity: 'info' });
        write('src/a.css', '.a { color: #fff; }');
        write(SKILL, fs.readFileSync(at(SKILL), 'utf-8').replace('余白', '余白、影'));
        expect(lines(await run())).toEqual(['- unknown rule-changed - -', '- review manual-review - -']);
    });

    it('appliesToに含まれないファイルを適用外にする', async () => {
        await setup({ ...approved, appliesTo: { include: ['src/**'], exclude: ['**/legacy/**'] } });
        for (const file of ['src/a.css', 'src/legacy/b.css', 'other/c.css']) write(file, '.a { color: #fff; }');
        expect((await run()).findings.map(({ verdict, location }) => `${location!.path} ${verdict}`)).toEqual([
            'other/c.css not-applicable', 'src/a.css fail', 'src/legacy/b.css not-applicable'
        ]);
    });

    it('fingerprintは行がずれても変わらず、同じ内容が複数あれば順番を付ける', async () => {
        await setup(approved);
        write('src/a.css', '.a { color: #fff; }\n.b { color: #fff; }\n.c { color: #000; }');
        const before = (await run()).findings;
        write('src/a.css', '\n\n.a { color: #fff; }\n\n.b { color: #fff; }\n.c { color: #000; }');
        const after = (await run()).findings;
        expect(after.map(({ fingerprint }) => fingerprint)).toEqual(before.map(({ fingerprint }) => fingerprint));
        expect(before.map(({ occurrence }) => occurrence)).toEqual([{ index: 1, total: 2 }, { index: 2, total: 2 }, { index: 1, total: 1 }]);
        expect(new Set(before.map(({ fingerprint }) => fingerprint)).size).toBe(2);
    });

    it('tokens.jsonは候補の提示だけに使い、判定を変えない', async () => {
        await setup(approved);
        write('src/a.css', '.a { color: #fff; padding: 8px; margin: 9px; }');
        const before = await run();
        write('tokens.json', JSON.stringify({ color: { white: { $value: '#FFFFFF', $type: 'color' } }, spacing: { sm: { value: 8, type: 'float' } }, misc: { value: 9 } }));
        const after = await analyzeGap({ project: dir, toolVersion: '0.0.0', tokens: at('tokens.json') });
        expect(after.statistics).toEqual(before.statistics);
        expect(after.findings.map(({ candidates }) => candidates.map(({ name }) => name))).toEqual([['color.white'], ['spacing.sm'], []]);
        await expect(analyzeGap({ project: dir, toolVersion: '0.0.0', tokens: at('none.json') })).rejects.toThrow('トークンファイル');
    });

    it('違反だけを既存のDiagnosticに変換できる', async () => {
        await setup(approved);
        write('src/a.css', ':root { --c: #fff; }\n.a { color: #fff; }\n.b { color: var(--c); }');
        const diagnostics = toDiagnostics(await run());
        expect(diagnostics).toMatchObject([{ ruleId: 'no-hardcode', severity: 'warn', file: 'src/a.css', line: 2, suggestion: '同じ値の変数: --c' }]);
        expect(generatePRCommentReport(diagnostics)).toContain('no-hardcode');
    });
});

describe('dslint gap', () => {
    const cli = (...args: string[]) => spawnSync(process.execPath,
        ['--import', pathToFileURL(require.resolve('tsx')).href, path.resolve(__dirname, '../../src/cli/cli.ts'), 'gap', ...args],
        { cwd: dir, encoding: 'utf-8' });

    it('違反があっても終了コードは0で、標準出力にはJSONだけを出す', async () => {
        await setup(approved);
        write('.env', 'OPENAI_API_KEY=dummy');
        write('src/a.css', '.a { color: #fff; }');
        const result = cli();
        expect(result.status).toBe(0);
        expect(gapResultSchema.parse(JSON.parse(result.stdout)).statistics.fail).toBe(1);
        expect(result.stderr).toContain('適合率 0.0%');
        expect(result.stderr).not.toContain('injected env');
    });

    it('ルールがなくても動き、不正なrules.jsonはエラーにする', () => {
        write('src/a.css', '.a { color: #fff; }');
        const result = cli();
        expect(result.status).toBe(0);
        expect(result.stderr).toContain('算出不可');
        write(RULES, '{}');
        expect(cli().status).toBe(1);
    });
});
