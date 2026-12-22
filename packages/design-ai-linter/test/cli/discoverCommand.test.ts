import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { analysisResultSchema } from '../../src/analysis/schema';

const CLI = path.resolve(__dirname, '../../src/cli/cli.ts');
const TSX = pathToFileURL(require.resolve('tsx')).href;
const FIXTURE = path.resolve(__dirname, '../fixtures/plain-app');

let dir: string;

const at = (file: string) => path.join(dir, file);
const read = (file: string) => fs.readFileSync(at(file), 'utf-8');

function run(...args: string[]) {
    return spawnSync(process.execPath, ['--import', TSX, CLI, 'discover', ...args], { cwd: dir, encoding: 'utf-8' });
}

/** .gitを含む全ファイルの内容 */
function snapshot(): Record<string, string> {
    return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath, entry.name))
        .sort()
        .map(file => [path.relative(dir, file), fs.readFileSync(file, 'base64')]));
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-discover-cli-'));
    fs.cpSync(FIXTURE, dir, { recursive: true });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('dslint discover', () => {
    it('--outputなしでは、標準出力にJSONだけを出し、.envも読み込まない', () => {
        fs.writeFileSync(at('.env'), 'OPENAI_API_KEY=dummy');
        const result = run();
        expect(result.status).toBe(0);
        expect(analysisResultSchema.safeParse(JSON.parse(result.stdout)).success).toBe(true);
        expect(result.stderr).not.toContain('injected env');
    });

    it('指定した出力だけを書き込み、ソース・.gitignore・Gitの状態を変えない', () => {
        fs.writeFileSync(at('.gitignore'), 'node_modules\n');
        execFileSync('git', ['init', '-q'], { cwd: dir });
        execFileSync('git', ['add', 'src/App.tsx'], { cwd: dir });
        const before = snapshot();

        const result = run('--project', '.', '--format', 'json', '--output', './reports/discovery.json');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('');

        const { [path.join('reports', 'discovery.json')]: report, ...after } = snapshot();
        expect(after).toEqual(before);
        expect(analysisResultSchema.safeParse(JSON.parse(Buffer.from(report, 'base64').toString())).success).toBe(true);
    });

    it('既存レポートの上書きには--forceが必要', () => {
        expect(run('-o', 'report.json').status).toBe(0);
        const first = read('report.json');

        const refused = run('-o', 'report.json');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('--force');
        expect(read('report.json')).toBe(first);

        expect(run('-o', 'report.json', '--force').status).toBe(0);
        expect(read('report.json')).not.toBe(first);
    });

    it.each(['package.json', 'src/App.tsx', 'linked.json', '.git/report.json'])('--forceでも書き込まない: %s', (output) => {
        fs.symlinkSync(at('package.json'), at('linked.json'));
        const before = snapshot();
        expect(run('-o', output, '--force').status).toBe(1);
        expect(snapshot()).toEqual(before);
    });

    it('未対応の形式と存在しないプロジェクトは1', () => {
        expect(run('--format', 'html').status).toBe(1);
        expect(run('--project', 'none').status).toBe(1);
    });
});
