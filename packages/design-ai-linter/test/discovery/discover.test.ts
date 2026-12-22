import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { analysisResultSchema } from '../../src/analysis/schema';
import { MAX_FILE_BYTES } from '../../src/discovery/collectFiles';
import { discover } from '../../src/discovery/discover';

const FIXTURE = path.resolve(__dirname, '../fixtures/plain-app');

let base: string;
let project: string;

const write = (file: string, content: string | Buffer = '') => {
    const full = path.join(project, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
};
const run = (options: { include?: string[]; exclude?: string[] } = {}) =>
    discover({ project, toolVersion: 'test', ...options });
const paths = (items: Array<{ path: string }>) => items.map(item => item.path);

beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-discover-'));
    project = path.join(base, 'app');
    fs.cpSync(FIXTURE, project, { recursive: true });
});

afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
});

describe('discover', () => {
    it('デザインシステムのないアプリから、スキーマに合う結果を生成する', async () => {
        const result = await run();
        expect(analysisResultSchema.safeParse(result).success).toBe(true);
        expect(result.scope.files).toEqual([
            { path: 'src/App.tsx', language: 'typescript', bytes: expect.any(Number), lines: 5 },
            { path: 'src/styles.css', language: 'css', bytes: 45, lines: 4 }
        ]);
        expect(result.statistics).toMatchObject({
            files: 2, lines: 9, unmatched: 1, filesByLanguage: { typescript: 1, css: 1 }
        });
    });

    it('トークンとコンポーネントを抽出し、統計と一致させる', async () => {
        const result = await run();
        expect(result.inventory.tokens!.map(token => [token.kind, token.category, token.value])).toEqual([
            ['literal', 'spacing', '16px'], ['literal', 'color', '#333333'], ['literal', 'spacing', '16px']
        ]);
        expect(result.statistics.tokens).toEqual({ definition: 0, reference: 0, literal: 3 });
        expect(result.inventory.components!.map(item => item.id)).toEqual(['src/App.tsx#App']);
        expect(result.warnings).toEqual([]);
    });

    it('依存パッケージ・生成物・隠しディレクトリを除外し、理由を記録する', async () => {
        write('node_modules/lib/index.js');
        write('packages/a/dist/index.js');
        write('.next/app.js');
        write('src/vendor.min.css');
        const result = await run();
        expect(result.scope.excluded).toEqual([
            { path: '.next', type: 'directory', reason: 'default' },
            { path: 'node_modules', type: 'directory', reason: 'default' },
            { path: 'packages/a/dist', type: 'directory', reason: 'default' },
            { path: 'src/vendor.min.css', type: 'file', reason: 'default' }
        ]);
        expect(result.statistics.files).toBe(2);
    });

    it('.envや鍵は、includeで指定しても読み込まない', async () => {
        write('.env', 'API_KEY=super-secret');
        write('config/.ENV.local', 'API_KEY=super-secret');
        write('config/server.pem', 'super-secret');
        const result = await run({ include: ['**/*'] });
        expect(paths(result.scope.excluded.filter(e => e.reason === 'sensitive')))
            .toEqual(['.env', 'config/.ENV.local', 'config/server.pem']);
        expect(paths(result.scope.files)).toEqual(['package.json', 'src/App.tsx', 'src/styles.css']);
        expect(JSON.stringify(result)).not.toContain('super-secret');
    });

    it('シンボリックリンクをたどらず、プロジェクト外と循環を避ける', async () => {
        fs.mkdirSync(path.join(base, 'outside'));
        fs.writeFileSync(path.join(base, 'outside/secret.ts'), 'export {}');
        fs.symlinkSync(path.join(base, 'outside'), path.join(project, 'linked'));
        fs.symlinkSync(project, path.join(project, 'src/loop'));
        const result = await run();
        expect(result.scope.excluded).toEqual([
            { path: 'linked', type: 'symlink', reason: 'symlink' },
            { path: 'src/loop', type: 'symlink', reason: 'symlink' }
        ]);
        expect(result.statistics.files).toBe(2);
    });

    it('include / excludeをプロジェクトからの相対globとして扱う', async () => {
        write('src/legacy/old.css');
        write('other/a.css');
        const result = await run({ include: ['./src/**/*.css'], exclude: ['**/legacy/**'] });
        expect(paths(result.scope.files)).toEqual(['src/styles.css']);
        expect(result.scope.excluded).toEqual([{ path: 'src/legacy', type: 'directory', reason: 'user' }]);
        expect(result.scope.include).toEqual(['src/**/*.css']);
        expect(result.scope.exclude).toContain('**/legacy/**');
    });

    it.each(['../**/*.ts', '/etc/**', 'src/../../*.ts'])('プロジェクト外を指すglobを拒否する: %s', async (glob) => {
        await expect(run({ include: [glob] })).rejects.toThrow('相対パス');
        await expect(run({ exclude: [glob] })).rejects.toThrow('相対パス');
    });

    it('読み取れないファイルをfailuresと警告に残す', async () => {
        write('src/big.css', Buffer.alloc(MAX_FILE_BYTES + 1, 'a'));
        write('src/sjis.css', Buffer.from([0x83, 0x65, 0x83, 0x58]));
        const result = await run();
        expect(result.failures).toEqual([
            { path: 'src/big.css', code: 'too-large', detail: `${MAX_FILE_BYTES + 1} bytes` },
            { path: 'src/sjis.css', code: 'invalid-encoding', detail: expect.any(String) }
        ]);
        expect(paths(result.scope.files)).not.toContain('src/big.css');
        expect(result.warnings.map(w => w.code)).toContain('incomplete-scan');
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('権限のないディレクトリもfailuresに残す', async () => {
        write('locked/a.ts');
        fs.chmodSync(path.join(project, 'locked'), 0o000);
        try {
            const result = await run();
            expect(result.failures).toEqual([{ path: 'locked', code: 'read-error', detail: 'EACCES' }]);
        } finally {
            fs.chmodSync(path.join(project, 'locked'), 0o755);
        }
    });

    it('対象が0件なら警告する', async () => {
        const result = await run({ include: ['none/**'] });
        expect(result.warnings.map(w => w.code)).toContain('no-files');
    });

    it('絶対パスとソースの本文を結果に含めない', async () => {
        const json = JSON.stringify(await run());
        expect(json).not.toContain(base);
        expect(json).not.toContain(fs.realpathSync(base));
        expect(json).not.toContain('保存');
    });

    it('存在しないプロジェクトやファイルの指定はエラーにする', async () => {
        await expect(discover({ project: path.join(base, 'none'), toolVersion: 'test' })).rejects.toThrow('見つかりません');
        await expect(discover({ project: path.join(project, 'package.json'), toolVersion: 'test' })).rejects.toThrow('ディレクトリ');
    });
});

describe('analysisResultSchema', () => {
    it('絶対パス・ルート外のパス・件数の不一致・未知の版を拒否する', async () => {
        const valid = await run();
        const withPath = (value: string) => ({
            ...valid, scope: { ...valid.scope, files: valid.scope.files.map(f => ({ ...f, path: value })) }
        });
        expect(analysisResultSchema.safeParse(withPath('/etc/passwd')).success).toBe(false);
        expect(analysisResultSchema.safeParse(withPath('C:\\app\\a.ts')).success).toBe(false);
        expect(analysisResultSchema.safeParse(withPath('../a.ts')).success).toBe(false);
        expect(analysisResultSchema.safeParse({ ...valid, statistics: { ...valid.statistics, files: 99 } }).success).toBe(false);
        expect(analysisResultSchema.safeParse({ ...valid, schemaVersion: '2.0' }).success).toBe(false);
    });
});
