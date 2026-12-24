import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

// 既存CLIの外部契約を固定する回帰テスト（Issue #4）。
// 仕様の一覧と背景は docs/cli-baseline.md を参照。

const CLI = path.resolve(__dirname, '../../src/cli/cli.ts');
const TSX = pathToFileURL(require.resolve('tsx')).href;
const SECRET_KEYS = ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'FIGMA_FILE_KEY', 'FIGMA_ACCESS_TOKEN'];

const TOKENS = {
    color: {
        first: { value: '#111111', type: 'color' },
        brand: { value: '#1A73E8', type: 'color' }
    },
    spacing: { md: { value: 16, type: 'spacing' } }
};

let dir: string;

function write(file: string, content: string | object) {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
}

function run(...args: string[]) {
    const env = { ...process.env };
    // 外部サービスを呼ばないよう、AI/Figmaの認証情報は必ず外す
    for (const key of SECRET_KEYS) delete env[key];
    const result = spawnSync(process.execPath, ['--import', TSX, CLI, ...args], { cwd: dir, env, encoding: 'utf-8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function report(...args: string[]) {
    const result = run(...args, '--json', 'report.json');
    return { ...result, json: JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf-8')) };
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-contract-'));
    write('tokens.json', TOKENS);
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('終了コード', () => {
    it('問題なしは0', () => {
        const result = run('lint', '--files', 'src/**/*.css');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('✔ 問題は見つかりませんでした');
    });

    it.each(['lint', 'fix'])('%s: 警告のみは0', (command) => {
        write('src/a.css', '.a { color: #222222; }');
        const result = run(command, '--files', 'src/**/*.css');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('raw-color: Raw color #222222 should use a design token');
    });

    it.each(['lint', 'fix'])('%s: errorが1件でもあれば1', (command) => {
        write('tokens.json', { color: { Bad_Name: { value: '#fff', type: 'color' } } });
        const result = run(command, '--files', 'src/**/*.css');
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('naming-convention');
    });

    it('トークンファイルなし・未知のオプション・認証情報なしのsyncは1', () => {
        expect(run('lint', '--source', 'none.json').status).toBe(1);
        expect(run('lint', '--unknown').status).toBe(1);
        const sync = run('sync');
        expect(sync.status).toBe(1);
        expect(sync.stderr).toContain('Figmaファイルキーとアクセストークンが必要です');
    });

    it('--jsonの出力先ディレクトリが無ければ1で、作成もしない', () => {
        expect(run('lint', '--json', 'no/dir/report.json').status).toBe(1);
        expect(fs.existsSync(path.join(dir, 'no'))).toBe(false);
    });
});

describe('設定と対象ファイル', () => {
    it('設定ファイルがなければ警告して既定値で続行する', () => {
        const result = run('lint', '--files', 'src/**/*.css');
        expect(result.status).toBe(0);
        expect(result.stderr).toContain('デフォルト設定を使用します');
    });

    it('設定ファイルのsource・files・ruleを使う', () => {
        write('config/tokens.json', TOKENS);
        write('src/a.css', '.a { color: #222222; }');
        write('custom.json', {
            source: { path: './config/tokens.json' },
            files: 'src/**/*.css',
            rules: { 'raw-color': { severity: 'error', enabled: true } }
        });
        const result = run('lint', '--config', 'custom.json');
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('./config/tokens.json');
    });

    it('lintの既定はステージ済みのみ、fixの既定は全ファイル', () => {
        execFileSync('git', ['init', '-q'], { cwd: dir });
        write('src/staged.css', '.a { color: #222222; }');
        write('src/untracked.css', '.a { color: #333333; }');
        execFileSync('git', ['add', 'src/staged.css'], { cwd: dir });

        const files = (json: { issues: Array<{ file: string }> }) => json.issues.map(i => i.file).sort();
        expect(files(report('lint').json)).toEqual(['src/staged.css']);
        expect(files(report('lint', '--staged').json)).toEqual(['src/staged.css']);
        expect(files(report('fix').json)).toEqual(['src/staged.css', 'src/untracked.css']);
    });
});

describe('--commit-diff', () => {
    const git = (...args: string[]) => execFileSync('git', [
        '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args
    ], { cwd: dir });

    beforeEach(() => {
        git('init', '-q');
        write('src/a.css', '.a { color: red; }');
        git('add', 'src/a.css');
        git('commit', '-q', '--no-verify', '-m', 'first');
        write('src/a.css', '.a { color: #222222; }');
        git('commit', '-q', '--no-verify', '-am', 'second');
    });

    it.each(['HEAD~1..HEAD', 'HEAD~1 HEAD'])('%s の変更ファイルだけを対象にする', (range) => {
        write('src/untracked.css', '.a { color: #333333; }');
        const { status, json } = report('lint', '--commit-diff', range);
        expect(status).toBe(0);
        expect(json.issues.map((i: { file: string }) => i.file)).toEqual(['src/a.css']);
    });

    it('存在しない範囲は警告し、0件として0で終わる', () => {
        const result = run('lint', '--commit-diff', 'no-such-ref..HEAD');
        expect(result.status).toBe(0);
        expect(result.stderr).toContain('Gitコマンドの実行に失敗しました');
    });

    it.each([
        'HEAD; touch pwned',
        'HEAD$(touch pwned)',
        'HEAD`touch pwned`',
        '--output=pwned'
    ])('値をコマンドやgitのオプションとして実行しない: %s', (range) => {
        run('lint', `--commit-diff=${range}`);
        expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
    });
});

describe('出力形式', () => {
    it('--jsonはissuesとsummaryを出力する', () => {
        write('src/a.css', '.a { color: #222222; }');
        const { json } = report('lint', '--files', 'src/**/*.css');
        expect(json).toEqual({
            issues: [{
                file: 'src/a.css',
                line: 1,
                problem: 'raw color #222222',
                reason: 'Design tokens should be used instead of raw color values for consistency',
                suggestedToken: 'color.first',
                fixedCode: '.a { color: var(--color-first); }',
                impact: 'Medium',
                ruleId: 'raw-color',
                message: 'Raw color #222222 should use a design token',
                severity: 'warn'
            }],
            summary: { total: 1, errors: 0, warnings: 1, info: 0 },
            // AIのキーがないため未実行。指摘0件と区別する（Issue #29）
            unevaluatedRules: ['ai-semantic-naming', 'ai-spacing-consistency', 'ai-design-complexity']
                .map(ruleId => ({ ruleId, status: 'skipped', reason: 'no-api-key' }))
        });
    });

    it('--pr-commentは標準出力にMarkdownを追加する', () => {
        write('src/a.css', '.a { color: #222222; }');
        const { stdout } = run('lint', '--files', 'src/**/*.css', '--pr-comment');
        expect(stdout).toContain('### 🎨 AI Design Lint 結果');
        expect(stdout).toContain('⚠️ **警告**: 1件');
        expect(stdout).toContain('#### 📄 src/a.css');
        expect(stdout).toContain('- **推奨トークン**: `color.first`');
    });

    it('fixは提案のみで、ソースを書き換えない', () => {
        const source = '.a { color: #222222; }';
        write('src/a.css', source);
        run('fix', '--files', 'src/**/*.css');
        expect(fs.readFileSync(path.join(dir, 'src/a.css'), 'utf-8')).toBe(source);
    });
});
