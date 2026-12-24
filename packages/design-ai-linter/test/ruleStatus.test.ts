import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { z } from 'zod';
import { evaluateAIRules } from '../src/engine/aiRunner';
import { runAILayer } from '../src/engine/aiLayer';
import { classifyError } from '../src/engine/ruleStatus';
import { generatePRCommentReport } from '../src/reporters';

const mockCreate = vi.fn();
vi.mock('openai', () => ({
    default: vi.fn().mockImplementation(function () { return { chat: { completions: { create: mockCreate } } }; })
}));

const tokens = [{ type: 'color', name: 'color.primary', rawValue: '#000' }];
const rule = {
    id: 'r', description: '', severity: 'warn' as const, prompt: () => 'p',
    schema: z.object({ issues: z.array(z.object({ problem: z.string() })) })
};
const answer = (content: string) => ({ choices: [{ message: { content } }] });
const evaluate = () => evaluateAIRules(tokens, [rule]);

beforeEach(() => {
    mockCreate.mockReset();
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    vi.stubEnv('GEMINI_API_KEY', '');
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('AIルールの評価状態', () => {
    it('成功して指摘が0件なら、評価できなかったルールはない', async () => {
        mockCreate.mockResolvedValue(answer('{"issues":[]}'));
        expect(await evaluate()).toEqual({ diagnostics: [], unevaluated: [] });
    });

    it.each([
        ['利用枠', Object.assign(new Error('You exceeded your current quota'), { status: 429 }), 'quota'],
        ['認証', Object.assign(new Error('Incorrect API key provided: sk-abc'), { status: 401 }), 'auth'],
        ['モデル', Object.assign(new Error('The model does not exist'), { status: 404 }), 'model-unavailable'],
        ['通信', new Error('Connection error.'), 'error']
    ])('%sの失敗を、指摘0件と区別する', async (_name, error, reason) => {
        mockCreate.mockRejectedValue(error);
        expect(await evaluate()).toEqual({ diagnostics: [], unevaluated: [{ ruleId: 'r', status: 'failed', reason }] });
    });

    it.each(['Invalid JSON', '', '{"message":"ok"}', 'null'])('読み取れない応答は失敗にする: %s', async (content) => {
        mockCreate.mockResolvedValue(answer(content));
        expect((await evaluate()).unevaluated).toEqual([{ ruleId: 'r', status: 'failed', reason: 'invalid-response' }]);
    });

    it('issuesが任意のスキーマでも、issuesがない応答を指摘0件として扱わない', async () => {
        mockCreate.mockResolvedValue(answer('{}'));
        const { unevaluated } = await evaluateAIRules(tokens, [{ ...rule, schema: z.object({ issues: z.array(z.any()).optional() }) }]);
        expect(unevaluated).toEqual([{ ruleId: 'r', status: 'failed', reason: 'invalid-response' }]);
    });

    it('スキーマに合わない応答は指摘を残し、一部のみ確認とする', async () => {
        mockCreate.mockResolvedValue(answer('{"issues":[{"message":"形式違い"}]}'));
        const { diagnostics, unevaluated } = await evaluate();
        expect(diagnostics.map(({ message }) => message)).toEqual(['形式違い']);
        expect(unevaluated).toEqual([{ ruleId: 'r', status: 'partial', reason: 'invalid-response' }]);
    });

    it('スキーマに合わない応答の処理中に失敗したら、1件の失敗にまとめる', async () => {
        mockCreate.mockResolvedValue(answer('{"issues":[null]}'));
        expect((await evaluate()).unevaluated).toMatchObject([{ ruleId: 'r', status: 'failed' }]);
    });

    it('1つのルールが失敗しても、ほかのルールの結果は残す', async () => {
        mockCreate.mockResolvedValueOnce(answer('{"issues":[{"problem":"x"}]}')).mockResolvedValue(answer('x'));
        const { diagnostics, unevaluated } = await evaluateAIRules(tokens, [rule, { ...rule, id: 's' }]);
        expect(diagnostics).toHaveLength(1);
        expect(unevaluated.map(({ ruleId }) => ruleId)).toEqual(['s']);
    });

    it('元のエラーをたどって分類する', () => {
        expect(classifyError(new Error('失敗', { cause: Object.assign(new Error('x'), { status: 429 }) }))).toBe('quota');
        expect(classifyError('unknown')).toBe('error');
        expect(classifyError(undefined)).toBe('error');
    });
});

describe('runAILayer', () => {
    const customRules = [{ id: 'custom', prompt: 'none.md', schema: 'none.js' }];

    it('キーや対象がなければ、カスタムルールも含めて未実行と記録する', async () => {
        const noTokens = await runAILayer({ candidates: [], customRules });
        expect(noTokens.unevaluated).toHaveLength(4);
        expect(noTokens.unevaluated.every(({ status, reason }) => status === 'skipped' && reason === 'no-candidates')).toBe(true);
        vi.stubEnv('OPENAI_API_KEY', '');
        const noKey = await runAILayer({ candidates: tokens, customRules });
        expect(noKey.unevaluated.at(-1)).toEqual({ ruleId: 'custom', status: 'skipped', reason: 'no-api-key' });
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it('読み込めなかったカスタムルールを記録する', async () => {
        mockCreate.mockResolvedValue(answer('{"issues":[],"score":100,"summary":"","proposals":[]}'));
        expect((await runAILayer({ candidates: tokens, customRules })).unevaluated).toEqual([{ ruleId: 'custom', status: 'failed', reason: 'load-error' }]);
    });
});

it('PRコメントは、失敗があれば問題なしと表示せず、すべて評価できれば従来と同じにする', () => {
    const failed = generatePRCommentReport([], [{ ruleId: 'r', status: 'failed', reason: 'quota' }]);
    expect(failed).not.toContain('✔');
    expect(failed).toContain('- r: 評価不能（利用枠またはレート制限を超えた）');
    expect(generatePRCommentReport([])).toBe('### 🎨 AI Design Lint 結果\n\n✔ 問題は見つかりませんでした。');
});

describe('CLI', () => {
    it.each(['lint', 'fix'])('%s: APIが失敗しても終了コードは0のまま、評価不能を表示し、キーの情報をレポートに残さない', async (command) => {
        // 外部には通信せず、ローカルのサーバーで認証エラーを返す
        const server = http.createServer((_request, response) => {
            response.writeHead(401, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-secret', code: 'invalid_api_key' } }));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dslint-status-'));
        try {
            fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ color: { brand: { value: '#1A73E8', type: 'color' } } }));
            const child = spawn(process.execPath, [
                '--import', pathToFileURL(require.resolve('tsx')).href, path.resolve(__dirname, '../src/cli/cli.ts'),
                command, '--files', 'src/**/*.css', '--json', 'report.json', '--pr-comment', '--model', 'test-model'
            ], { cwd: dir, env: { ...process.env, OPENAI_API_KEY: 'sk-secret', OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } });
            let stdout = '';
            child.stdout.on('data', chunk => { stdout += chunk; });
            expect(await new Promise(resolve => child.on('close', resolve))).toBe(0);
            const report = fs.readFileSync(path.join(dir, 'report.json'), 'utf-8');
            expect(JSON.parse(report)).toEqual({
                issues: [],
                summary: { total: 0, errors: 0, warnings: 0, info: 0 },
                unevaluatedRules: ['ai-semantic-naming', 'ai-spacing-consistency', 'ai-design-complexity'].map(ruleId => ({ ruleId, status: 'failed', reason: 'auth' }))
            });
            expect(stdout).toContain('評価不能（認証に失敗した）');
            expect(stdout).not.toContain('✔ 問題は見つかりませんでした');
            expect(report).not.toContain('sk-secret');
        } finally {
            server.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
