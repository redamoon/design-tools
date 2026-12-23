import { z } from 'zod';
import { buildQuestion, Decision, Judge, selectComponent } from './judge';
import { Ontology, violatedConstraints } from './ontology';

export const casesSchema = z.object({
    note: z.string(),
    cases: z.array(z.object({ id: z.string(), request: z.string(), expected: z.string().nullable() })).min(1)
});
export type Case = z.infer<typeof casesSchema>['cases'][number];
/** 100万トークンあたりの米ドル */
export type Price = { input: number; output: number };

export type Metrics = {
    cases: number;
    /** 正しい部品の選択と、該当なしの要求の保留を正解とする */
    accuracy: number;
    /** 正解の部品が候補に含まれていた割合 */
    candidateRecall: number;
    wrongSelections: number;
    /** 保留した割合。障害による保留を含む */
    holdRate: number;
    errors: number;
    /** 禁止された部品を選んだ件数。0でなければならない */
    constraintViolations: number;
    latencyMs: { p50: number; p95: number } | null;
    costUsd: number | null;
};

const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];

export async function evaluate(judge: Judge, ontology: Ontology, cases: Case[], options: { withOntology: boolean; minConfidence: number; price: Price | null }) {
    const idOf = (name: string) => {
        const found = ontology.components.filter(component => component.name === name);
        if (found.length !== 1) throw new Error(`正解の部品を特定できません: ${name}`);
        return found[0].id;
    };
    const results: (Case & { decision: Decision; correct: boolean })[] = [];
    // 応答時間を正しく測るため、1件ずつ実行する
    for (const item of cases) {
        const decision = await selectComponent(judge, item.request, ontology, options);
        const correct = item.expected === null
            ? decision.status === 'held' && decision.reason !== 'judge-error'
            : decision.component === idOf(item.expected);
        results.push({ ...item, decision, correct });
    }
    const candidates = new Set(buildQuestion('', ontology, options.withOntology).idOf.values());
    const labeled = cases.filter(({ expected }) => expected !== null);
    const count = (test: (result: (typeof results)[number]) => boolean) => results.filter(test).length;
    const latencies = results.filter(({ decision }) => decision.reason !== 'judge-error').map(({ decision }) => decision.latencyMs).sort((a, b) => a - b);
    const metrics: Metrics = {
        cases: results.length,
        accuracy: count(({ correct }) => correct) / results.length,
        candidateRecall: labeled.length === 0 ? 1 : labeled.filter(({ expected }) => candidates.has(idOf(expected!))).length / labeled.length,
        wrongSelections: count(({ decision, correct }) => decision.status === 'selected' && !correct),
        holdRate: count(({ decision }) => decision.status === 'held') / results.length,
        errors: count(({ decision }) => decision.reason === 'judge-error'),
        constraintViolations: count(({ decision }) => decision.component !== null && violatedConstraints(ontology.constraints, decision.component).length > 0),
        latencyMs: latencies.length === 0 ? null : { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
        costUsd: options.price && results.reduce((sum, { decision: { usage } }) => sum + (usage.input * options.price!.input + usage.output * options.price!.output) / 1e6, 0)
    };
    return { judge: judge.name, withOntology: options.withOntology, minConfidence: options.minConfidence, metrics, results };
}
