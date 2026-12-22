import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { discover } from '../../src/discovery/discover';
import { extractRules, loadRules } from '../../src/registry/ruleRegistry';
import { RuleRegistry, ruleRegistrySchema } from '../../src/registry/schema';
import { parseSkill } from '../../src/registry/skillParser';

const REPO = path.resolve(__dirname, '../../../..');
const CLI = path.resolve(__dirname, '../../src/cli/cli.ts');
const TSX = pathToFileURL(require.resolve('tsx')).href;
const SKILL = 'skills/design-system/SKILL.md';
const RULES = 'skills/design-system/rules.json';
const HARDCODE = 'トークンをハードコードしない（色、スペーシング）。';
const NAMING = 'Semantic namingを優先する（見た目名より役割名）。';

let dir: string;
const at = (file: string) => path.join(dir, file);

function write(file: string, content: string) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), content);
}
const writeSkill = (...rules: string[]) => write(SKILL, `# Skill\n\n## Non-negotiable Rules\n${rules.map((rule, i) => `${i + 1}. ${rule}`).join('\n')}\n`);
const readRules = (): RuleRegistry => JSON.parse(fs.readFileSync(at(RULES), 'utf-8'));

function editRules(edit: (registry: RuleRegistry) => void) {
    const registry = readRules();
    edit(registry);
    write(RULES, JSON.stringify(registry));
}
const states = async () => (await loadRules({ project: dir })).rules.map(({ state, enforceable }) => `${state}${enforceable ? '*' : ''}`);
const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', TSX, CLI, ...args], { cwd: dir, encoding: 'utf-8' });

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-rules-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('parseSkill', () => {
    it('ルールの見出しの下にある箇条書きだけを、見出しと行範囲付きで読み取る', () => {
        const skill = parseSkill([
            '---', 'name: demo', 'version: "2.1"', '---', '',
            '# Design Rules', '',
            '- 題名の直下は対象外', '',
            '## ルール', '説明の段落', '',
            '- [ ] 一つ目', '  続きの行', '  - 補足', '- 二つ目', '',
            '### 色', '* 下位の見出し', '',
            '```md', '## Rules', '- コードブロックの中', '```', '',
            '<!--', '- コメントの中', '-->', '',
            '## Workflow', '1. 手順'
        ].join('\r\n'));
        expect(skill).toMatchObject({ name: 'demo', version: '2.1' });
        expect(skill.rules.map(({ section, startLine, endLine, text }) => [section.join('>'), startLine, endLine, text])).toEqual([
            ['Design Rules>ルール', 13, 15, '一つ目 続きの行 - 補足'],
            ['Design Rules>ルール', 16, 16, '二つ目'],
            ['Design Rules>ルール>色', 19, 19, '下位の見出し']
        ]);
        expect(skill.skipped.map(({ line, reason }) => `${line} ${reason}`)).toEqual([
            '8 not-rule-section', '11 not-list', '21 not-list', '31 not-rule-section'
        ]);
    });
});

describe('extractRules', () => {
    it('既存のSKILL.mdのハードコード禁止を、元の文章付きの未承認ルールにする', async () => {
        write(SKILL, fs.readFileSync(path.join(REPO, SKILL), 'utf-8'));
        const { registry } = await extractRules({ project: dir });
        expect(registry!.rules).toHaveLength(5);
        expect(registry!.rules.every(rule => rule.status === 'draft')).toBe(true);
        expect(registry!.rules[0]).toMatchObject({
            severity: 'error',
            evaluation: { type: 'deterministic', check: 'no-hardcoded-token', categories: ['color', 'spacing', 'typography', 'radius', 'shadow'] },
            source: { section: ['Design System Guardian Skill', 'Non-negotiable Rules'], startLine: 22, text: 'トークンをハードコードしない（色、スペーシング、タイポ、radius、shadow）。' }
        });
        expect(registry!.rules.slice(1).every(rule => rule.evaluation.type === 'review')).toBe(true);
        expect(ruleRegistrySchema.safeParse(readRules()).success).toBe(true);
    });

    it('書かれていない対象や重要度を補わない', async () => {
        write(SKILL, '# S\n## Rules\n- トークンをハードコードしない\n- 色をハードコードしてよい\n- 文字列をハードコードしない。影響を確認する\n- Never hardcode colors\n');
        const { registry } = await extractRules({ project: dir });
        expect(registry!.rules.map(rule => rule.evaluation)).toEqual([
            { type: 'review' }, { type: 'review' }, { type: 'review' },
            { type: 'deterministic', check: 'no-hardcoded-token', categories: ['color'] }
        ]);
        expect(registry!.rules.every(rule => rule.severity === null)).toBe(true);
    });

    it('人が決めた項目を保ち、変更がなければ書き込まない', async () => {
        writeSkill(HARDCODE, NAMING);
        await extractRules({ project: dir });
        editRules(({ rules }) => {
            Object.assign(rules[0], { id: 'no-hardcode', status: 'approved', severity: 'warning', note: '合意済み', appliesTo: { include: ['src/**'], exclude: [] } });
        });
        const before = fs.readFileSync(at(RULES), 'utf-8');
        expect((await extractRules({ project: dir })).written).toBe(false);
        expect(fs.readFileSync(at(RULES), 'utf-8')).toBe(before);

        writeSkill('新しいルール', NAMING, HARDCODE);
        const { registry } = await extractRules({ project: dir });
        expect(registry!.rules[0]).toMatchObject({ id: 'no-hardcode', status: 'approved', severity: 'warning', note: '合意済み', appliesTo: { include: ['src/**'] }, source: { startLine: 6 } });
        expect(registry!.rules[2]).toMatchObject({ status: 'draft', source: { text: '新しいルール' } });
    });

    it('文章が変わった承認済みルールは要再確認に戻し、承認を引き継がない', async () => {
        writeSkill(HARDCODE);
        await extractRules({ project: dir });
        editRules(({ rules }) => { rules[0].status = 'approved'; });
        writeSkill(HARDCODE.replace('しない', 'してもよい'));
        const { registry } = await extractRules({ project: dir });
        expect(registry!.rules).toHaveLength(1);
        expect(registry!.rules[0].status).toBe('needs-review');
        expect(await states()).toEqual(['needs-review']);
    });
});

describe('loadRules', () => {
    it('承認済みで文章が変わっていない決定的ルールだけを、自動判定に使う', async () => {
        writeSkill(HARDCODE, NAMING);
        expect(await states()).toEqual(['unregistered', 'unregistered']);
        await extractRules({ project: dir });
        expect(await states()).toEqual(['draft', 'draft']);

        editRules(({ rules }) => rules.forEach(rule => { rule.status = 'approved'; }));
        expect(await states()).toEqual(['approved*', 'approved']);

        writeSkill(HARDCODE.replace('スペーシング', '余白'), NAMING);
        expect(await states()).toEqual(['needs-review', 'approved']);

        writeSkill(NAMING, 'まったく別の内容');
        expect(await states()).toEqual(['missing', 'approved', 'unregistered']);

        fs.rmSync(at(SKILL));
        expect(await states()).toEqual(['missing', 'missing']);
    });

    it('見出しが変わった場合も再確認の対象にする', async () => {
        writeSkill(HARDCODE);
        await extractRules({ project: dir });
        editRules(({ rules }) => { rules[0].status = 'approved'; });
        write(SKILL, `# Skill\n\n## 任意のルール\n1. ${HARDCODE}\n`);
        expect(await states()).toEqual(['needs-review']);
    });

    it('SKILL.mdがなくてもエラーにせず、discoverも動く', async () => {
        write('src/a.css', '.a { color: #fff; }');
        expect(await loadRules({ project: dir })).toMatchObject({ registry: null, skill: null, rules: [] });
        expect((await discover({ project: dir, toolVersion: '0' })).statistics.tokens!.literal).toBe(1);
        expect(cli('rules', 'check').status).toBe(0);
    });

    it.each<[string, (registry: RuleRegistry) => void, RegExp]>([
        ['書き間違えた項目', ({ rules }) => { Object.assign(rules[0], { statsu: 'approved' }); }, /statsu/],
        ['知らない判定方法', ({ rules }) => { Object.assign(rules[0].evaluation, { check: 'unknown-check' }); }, /check/],
        ['重要度のない承認', ({ rules }) => { Object.assign(rules[0], { status: 'approved', severity: null }); }, /重要度/],
        ['IDの重複', ({ rules }) => { rules.push(rules[0]); }, /重複/]
    ])('%sはエラーにし、rules.jsonを上書きしない', async (_, edit, message) => {
        writeSkill(HARDCODE);
        await extractRules({ project: dir });
        editRules(edit);
        const before = fs.readFileSync(at(RULES), 'utf-8');
        await expect(extractRules({ project: dir })).rejects.toThrow(message);
        expect(fs.readFileSync(at(RULES), 'utf-8')).toBe(before);
    });

    it('プロジェクトの外と、想定外の拡張子を拒否する', async () => {
        writeSkill(HARDCODE);
        await expect(extractRules({ project: dir, rules: '../rules.json' })).rejects.toThrow('プロジェクトの外');
        await expect(extractRules({ project: dir, skill: '.env' })).rejects.toThrow('.md');
        fs.symlinkSync(os.tmpdir(), at('link'));
        await expect(extractRules({ project: dir, rules: 'link/rules.json' })).rejects.toThrow('プロジェクトの外');
    });
});

describe('dslint rules', () => {
    it('extractは.envを読まずrules.jsonだけを書き、checkは更新漏れを終了コード1で知らせる', () => {
        writeSkill(HARDCODE);
        write('.env', 'OPENAI_API_KEY=dummy');
        const extracted = cli('rules', 'extract');
        expect(extracted.status).toBe(0);
        expect(extracted.stdout).toContain(`[未承認]`);
        expect(extracted.stderr).not.toContain('injected env');
        expect(fs.readdirSync(at('skills/design-system')).sort()).toEqual(['SKILL.md', 'rules.json']);
        expect(cli('rules', 'check').status).toBe(0);

        writeSkill(HARDCODE, NAMING);
        const checked = cli('rules', 'check');
        expect(checked.status).toBe(1);
        expect(checked.stdout).toContain('[未登録]');
    });

    it('discover --forceで、承認の記録を上書きできない', () => {
        writeSkill(HARDCODE);
        cli('rules', 'extract');
        const before = fs.readFileSync(at(RULES), 'utf-8');
        expect(cli('discover', '--output', RULES, '--force').status).toBe(1);
        expect(fs.readFileSync(at(RULES), 'utf-8')).toBe(before);
    });
});
