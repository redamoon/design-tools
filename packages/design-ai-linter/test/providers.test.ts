import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCustomPrompt } from '../src/engine/aiRunner';
import { DEFAULT_MODELS, resolveProvider } from '../src/engine/providers';

const openai = vi.fn();
const gemini = vi.fn();
vi.mock('openai', () => ({ default: vi.fn().mockImplementation(function () { return { chat: { completions: { create: openai } } }; }) }));
vi.mock('@google/genai', () => ({ GoogleGenAI: vi.fn().mockImplementation(function () { return { models: { generateContent: gemini } }; }) }));

const setKeys = (openaiKey: string, geminiKey: string) => {
    vi.stubEnv('OPENAI_API_KEY', openaiKey);
    vi.stubEnv('GEMINI_API_KEY', geminiKey);
};

beforeEach(() => {
    openai.mockReset().mockResolvedValue({ choices: [{ message: { content: '{"a":1}' } }] });
    gemini.mockReset().mockResolvedValue({ text: '```json\n{"a":1}\n```' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('resolveProvider', () => {
    it.each([
        ['o', 'g', undefined, 'openai', DEFAULT_MODELS.openai],
        ['', 'g', undefined, 'gemini', DEFAULT_MODELS.gemini],
        ['o', 'g', 'gemini-x', 'gemini', 'gemini-x'],
        ['o', '', 'gemini-x', 'openai', 'gemini-x'],
        ['o', 'g', 'other', 'openai', 'other']
    ])('OpenAI=%s Gemini=%s model=%s なら %s', (openaiKey, geminiKey, model, name, expected) => {
        setKeys(openaiKey, geminiKey);
        const resolved = resolveProvider({ model });
        expect([resolved?.provider.name, resolved?.model]).toEqual([name, expected]);
    });

    it('引数のキーは、指定されたサービスで使う。キーがなければnull', () => {
        setKeys('o', '');
        expect(resolveProvider({ apiKey: 'k', provider: 'gemini' })?.provider.name).toBe('gemini');
        setKeys('', '');
        expect(resolveProvider({})).toBeNull();
    });
});

describe('アダプター', () => {
    const request = { model: 'm', system: 's', prompt: 'p', json: true };

    it('OpenAIにはJSON形式を指定し、文章の場合は指定しない', async () => {
        const { provider } = resolveProvider({ apiKey: 'k' })!;
        expect(await provider.complete(request)).toBe('{"a":1}');
        expect(openai).toHaveBeenCalledWith({
            model: 'm', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'p' }], response_format: { type: 'json_object' }
        });
        await provider.complete({ ...request, json: false });
        expect(openai.mock.lastCall?.[0]).not.toHaveProperty('response_format');
    });

    it('Geminiの応答を囲むコードブロックを外す', async () => {
        const { provider } = resolveProvider({ apiKey: 'k', provider: 'gemini' })!;
        expect(await provider.complete(request)).toBe('{"a":1}');
        expect(gemini).toHaveBeenCalledWith({ model: 'm', contents: ['s Do not use markdown code blocks.', 'p'] });
        gemini.mockResolvedValue({ text: '```text\nこんにちは\n```' });
        expect(await provider.complete({ ...request, json: false })).toBe('こんにちは');
    });

    it.each(['openai', 'gemini'] as const)('%s: 空の応答と失敗は例外にし、別のモデルに切り替えない', async (name) => {
        const { provider } = resolveProvider({ apiKey: 'k', provider: name })!;
        const mock = name === 'openai' ? openai : gemini;
        mock.mockResolvedValueOnce(name === 'openai' ? { choices: [] } : {});
        await expect(provider.complete(request)).rejects.toThrow('空のレスポンス');
        mock.mockReset().mockRejectedValue(new Error('429'));
        await expect(provider.complete(request)).rejects.toThrow('429');
        expect(mock).toHaveBeenCalledTimes(1);
    });
});

it('カスタムプロンプトは、トークンの値に含まれる$を置換の記号として扱わない', async () => {
    await runCustomPrompt('A {{TOKENS}} B', [{ type: 'color', name: 'c', rawValue: "$'$&" }], 'k');
    const prompt = openai.mock.lastCall?.[0].messages[1].content;
    expect(prompt).toContain("$'$&");
    expect(prompt).toMatch(/^A \[[\s\S]*\] B$/);
});
