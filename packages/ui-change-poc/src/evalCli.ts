import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import { discover } from '../../design-ai-linter/src/discovery/discover';
import { createJevJudge, createOpenAIJudge, mockJudge } from './adapters';
import { casesSchema, evaluate, Price } from './evaluate';
import { buildQuestion, Judge } from './judge';
import { buildOntology, declarationSchema } from './ontology';

const ROOT = path.resolve(__dirname, '..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf-8'));

async function main() {
    const { values } = parseArgs({
        options: {
            judge: { type: 'string', multiple: true, default: ['mock'] },
            cases: { type: 'string', default: 'eval/cases.json' },
            'jev-model': { type: 'string', default: 'jev-1.16.0' },
            'openai-model': { type: 'string' },
            'openai-price': { type: 'string' },
            'min-confidence': { type: 'string', default: '0.5' },
            send: { type: 'boolean', default: false },
            output: { type: 'string' }
        }
    });
    const discovery = await discover({ project: path.join(ROOT, 'fixtures/app'), toolVersion: 'poc' });
    const ontology = buildOntology(discovery, declarationSchema.parse(readJson('fixtures/ontology.json')));
    const { cases } = casesSchema.parse(readJson(values.cases));
    const minConfidence = Number(values['min-confidence']);
    if (!(minConfidence >= 0 && minConfidence <= 1)) throw new Error('--min-confidenceは0から1で指定してください');

    const external = values.judge.filter(name => name !== 'mock');
    if (external.length > 0 && !values.send) {
        console.log('外部に送信する内容の例（まだ送信していません）:');
        console.log(JSON.stringify(buildQuestion(cases[0].request, ontology, true).question, null, 2));
        console.log(`\n送信先: ${external.join(', ')} / ${cases.length}件。実行するには--sendを付けてください`);
        return;
    }
    const need = (name: string) => {
        const value = process.env[name];
        if (!value) throw new Error(`環境変数 ${name} が必要です`);
        return value;
    };
    const plans: { judge: Judge; price: Price | null; withOntology: boolean }[] = [];
    for (const name of values.judge) {
        if (name === 'mock') {
            plans.push({ judge: mockJudge, price: null, withOntology: false }, { judge: mockJudge, price: null, withOntology: true });
        } else if (name === 'jev') {
            const judge = createJevJudge({ apiKey: need('TYPESAFE_API_KEY'), model: values['jev-model'] });
            // 通常料金。2026-12-31まではjev-1.16.0が半額
            const price = { input: 0.042, output: 0 };
            plans.push({ judge, price, withOntology: false }, { judge, price, withOntology: true });
        } else if (name === 'openai') {
            const model = values['openai-model'];
            if (!model) throw new Error('--openai-modelでモデルを指定してください');
            const [input, output] = (values['openai-price'] ?? '').split(',').map(Number);
            const price = values['openai-price'] && Number.isFinite(input) && Number.isFinite(output) ? { input, output } : null;
            plans.push({ judge: createOpenAIJudge({ apiKey: need('OPENAI_API_KEY'), model, timeoutMs: 30_000 }), price, withOntology: false });
        } else throw new Error(`不明な判定モデルです: ${name}`);
    }

    const reports = [];
    for (const { judge, ...options } of plans) reports.push(await evaluate(judge, ontology, cases, { ...options, minConfidence }));
    const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
    console.table(Object.fromEntries(reports.map(({ judge, withOntology, metrics: m }) => [`${judge} + Registry${withOntology ? ' + Ontology' : ''}`, {
        正解率: percent(m.accuracy), 候補再現率: percent(m.candidateRecall), 誤選択: m.wrongSelections, 保留率: percent(m.holdRate), 障害: m.errors, 制約違反: m.constraintViolations,
        'p50(ms)': m.latencyMs?.p50.toFixed(1) ?? '-', 'p95(ms)': m.latencyMs?.p95.toFixed(1) ?? '-', '費用(USD)': m.costUsd?.toFixed(6) ?? '-'
    }])));
    if (values.judge.includes('mock')) console.log('mockは動作確認用です。この数値はモデルの精度を示しません。');
    if (values.output) fs.writeFileSync(values.output, JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2) + '\n', { flag: 'wx' });
}

main().catch((error: unknown) => {
    console.error('❌', error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
