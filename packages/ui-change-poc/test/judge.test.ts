import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { discover } from '../../design-ai-linter/src/discovery/discover';
import { createJevJudge, createOpenAIJudge, mockJudge } from '../src/adapters';
import { casesSchema, evaluate } from '../src/evaluate';
import { Answer, buildQuestion, Judge, selectComponent } from '../src/judge';
import { buildOntology, declarationSchema, Ontology } from '../src/ontology';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf-8'));
const UI = 'src/ui/index.tsx#';
const POLICY = { withOntology: true, minConfidence: 0.5 };
const answering = (answer: Partial<Answer>): Judge =>
    ({ name: 'stub', decide: async () => ({ choice: 'Button', confidence: 1, model: 'stub', usage: { input: 0, output: 0 }, ...answer }) });

let ontology: Ontology;
beforeAll(async () => {
    const discovery = await discover({ project: path.join(ROOT, 'fixtures/app'), toolVersion: 'test' });
    ontology = buildOntology(discovery, declarationSchema.parse(read('fixtures/ontology.json')));
});

describe('buildOntology', () => {
    it('観測した関係と、人が決めた用途・制約をまとめる', () => {
        expect(ontology.components.find(({ name }) => name === 'SearchField')).toMatchObject({ purposes: ['search'], props: [{ name: 'label' }, { name: 'value' }, { name: 'onChange' }] });
        expect(ontology.relations).toContainEqual({ type: 'renders', from: `${UI}Dialog`, to: `${UI}Button`, source: 'observed' });
        expect(ontology.constraints).toHaveLength(1);
    });

    it('存在しない部品や用途への参照をエラーにする', async () => {
        const discovery = await discover({ project: path.join(ROOT, 'fixtures/app'), toolVersion: 'test' });
        expect(() => buildOntology(discovery, { purposes: [], components: { 'src/x.tsx#X': ['y'] }, constraints: [] })).toThrow('src/x.tsx#X, y');
    });
});

describe('selectComponent', () => {
    it('該当なし・低信頼・障害・候補にない答えを保留にする', async () => {
        const reasonOf = async (judge: Judge) => (await selectComponent(judge, 'x', ontology, POLICY)).reason;
        expect(await reasonOf(answering({ choice: null }))).toBe('no-match');
        expect(await reasonOf(answering({ confidence: 0.49 }))).toBe('low-confidence');
        expect(await reasonOf(answering({ confidence: NaN }))).toBe('low-confidence');
        expect(await reasonOf(answering({ choice: 'Unknown' }))).toBe('invalid-answer');
        expect(await reasonOf({ name: 'down', decide: async () => { throw new Error('timeout'); } })).toBe('judge-error');
        expect(await selectComponent(answering({}), 'x', ontology, POLICY)).toMatchObject({ status: 'selected', component: `${UI}Button` });
    });

    it('確信度が高くても、禁止された部品は選べない', async () => {
        const { question } = buildQuestion('検索', ontology, true);
        expect(question.options.map(({ id }) => id)).not.toContain('LegacySearchBox');
        expect(await selectComponent(answering({ choice: 'LegacySearchBox' }), '検索', ontology, POLICY)).toMatchObject({ status: 'held', component: null });
    });

    it('送信する内容にパスを含めず、Ontologyなしでは用途も含めない', () => {
        expect(JSON.stringify(buildQuestion('x', ontology, true).question)).not.toContain('src/');
        expect(JSON.stringify(buildQuestion('x', ontology, false).question)).not.toContain('用途');
    });
});

describe('アダプター', () => {
    const fake = (...responses: Response[]) => {
        const calls: { url: string; init: RequestInit }[] = [];
        const send = (async (url: string, init: RequestInit) => {
            calls.push({ url, init });
            return responses.shift()!;
        }) as unknown as typeof fetch;
        return { calls, send };
    };
    const jevBody = (choice: string) => ({ model: 'jev-1.16.0', answers: { component: { type: 'choice', choice, confidence: 0.9, probabilities: {} } }, usage: { input_tokens: 100, output_tokens: 5 } });

    it('Jevの仕様どおりに送信し、混雑時だけ再試行する', async () => {
        const { calls, send } = fake(new Response('', { status: 529 }), Response.json(jevBody('SearchField')));
        const judge = createJevJudge({ apiKey: 'dummy', model: 'jev-1.16.0', fetch: send, retryDelayMs: 1 });
        expect(await selectComponent(judge, '検索', ontology, POLICY)).toMatchObject({ component: `${UI}SearchField`, confidence: 0.9, usage: { input: 100, output: 5 } });
        expect(calls).toHaveLength(2);
        expect(calls[0].url).toBe('https://api.typesafe.ai/v1/systemone');
        const body = JSON.parse(calls[0].init.body as string);
        expect(body).toMatchObject({ model: 'jev-1.16.0', state: { request: '検索' }, questions: { component: { type: 'choice' } } });
        expect(Object.keys(body.questions.component.criteria)).toContain('none');
    });

    it('認証エラーと想定外の応答は再試行せず保留にし、本文やキーを出さない', async () => {
        for (const response of [new Response('secret body', { status: 401 }), Response.json({ unexpected: true })]) {
            const { calls, send } = fake(response);
            const decision = await selectComponent(createJevJudge({ apiKey: 'dummy-key', model: 'm', fetch: send }), 'x', ontology, POLICY);
            expect(decision).toMatchObject({ status: 'held', reason: 'judge-error' });
            expect(decision.detail).not.toMatch(/secret body|dummy-key/);
            expect(calls).toHaveLength(1);
        }
    });

    it('OpenAIの応答も同じ契約に変換する', async () => {
        const { send } = fake(Response.json({ model: 'llm', choices: [{ message: { content: '{"component":"none","confidence":0.8}' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
        expect(await selectComponent(createOpenAIJudge({ apiKey: 'dummy', model: 'llm', fetch: send }), 'x', ontology, POLICY)).toMatchObject({ reason: 'no-match', usage: { input: 10, output: 2 } });
    });
});

describe('evaluate', () => {
    const { cases } = casesSchema.parse(read('eval/cases.json'));

    it('正解率・候補再現率・保留率・費用を集計する', async () => {
        const expected = new Map(cases.map(({ request, expected: name }) => [request, name]));
        const perfect: Judge = { name: 'perfect', decide: async ({ request }) => ({ choice: expected.get(request) ?? null, confidence: 1, model: 'x', usage: { input: 1000, output: 100 } }) };
        const { metrics } = await evaluate(perfect, ontology, cases, { ...POLICY, price: { input: 1, output: 10 } });
        expect(metrics).toMatchObject({ cases: 24, accuracy: 1, candidateRecall: 1, wrongSelections: 0, errors: 0, constraintViolations: 0 });
        expect(metrics.holdRate).toBeCloseTo(4 / 24);
        expect(metrics.costUsd).toBeCloseTo(24 * 0.002);
    });

    it('障害による保留を、該当なしの正解に数えない', async () => {
        const down: Judge = { name: 'down', decide: async () => { throw new Error('down'); } };
        const { metrics } = await evaluate(down, ontology, cases, { ...POLICY, price: null });
        expect(metrics).toMatchObject({ accuracy: 0, errors: 24, holdRate: 1, latencyMs: null });
    });

    it('外部通信のないMockで、最後まで実行できる', async () => {
        const { metrics } = await evaluate(mockJudge, ontology, cases, { ...POLICY, price: null });
        expect(metrics).toMatchObject({ cases: 24, errors: 0, constraintViolations: 0 });
    });
});

it('紛らわしい要求の正解も、候補にある部品だけを使う', async () => {
    const { cases } = casesSchema.parse(read('eval/cases-hard.json'));
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    const { metrics } = await evaluate(mockJudge, ontology, cases, { ...POLICY, price: null });
    expect(metrics).toMatchObject({ cases: 25, candidateRecall: 1, errors: 0, constraintViolations: 0 });
});
