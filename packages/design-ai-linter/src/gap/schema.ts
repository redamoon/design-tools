import { z } from 'zod';
import { analysisResultSchema, relativePath, SCHEMA_VERSION, tokenCategorySchema, TOOL_NAME } from '../analysis/schema';
import { evaluationSchema, ruleSchema, ruleSourceSchema } from '../registry/schema';

/**
 * pass: 適合 / fail: 違反 / review: 人の確認が必要 / unknown: 評価できない / not-applicable: 適用外
 * 評価できなかったものをpassにしない。
 */
export const verdictSchema = z.enum(['pass', 'fail', 'review', 'unknown', 'not-applicable']);

export const reasonSchema = z.enum([
    'token-reference', 'hardcoded-value',
    'fallback-value', 'manual-review',
    'undefined-variable', 'unresolved', 'analysis-failure', 'rule-changed',
    'definition', 'out-of-scope'
]);

export const findingSchema = z.object({
    /** 行番号を含まない識別子。同じファイルに同じ内容が複数あると同じ値になる */
    fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
    /** 同じfingerprintの中での順番。totalが2以上なら、どれがどれに対応するかは特定できない */
    occurrence: z.object({ index: z.number().int().positive(), total: z.number().int().positive() }),
    ruleId: z.string(),
    verdict: verdictSchema,
    reason: reasonSchema,
    severity: z.enum(['error', 'warning', 'info']).nullable(),
    category: tokenCategorySchema.nullable(),
    property: z.string().nullable(),
    /** コードに書かれている内容 */
    actual: z.string().nullable(),
    /** ルールが求める内容 */
    expected: z.string(),
    detail: z.string(),
    /** 同じ値を持つ変数。承認済みのトークンとは限らない。トークンファイルから見つけた場合、pathとlineはnull */
    candidates: z.array(z.object({ name: z.string(), path: relativePath.nullable(), line: z.number().int().positive().nullable() })),
    /** ルール全体への指摘ではnull */
    location: z.object({
        path: z.union([relativePath, z.literal('.')]),
        line: z.number().int().positive().nullable(),
        column: z.number().int().positive().nullable()
    }).nullable()
});

const count = z.number().int().nonnegative();
export const summarySchema = z.object({
    pass: count,
    fail: count,
    review: count,
    unknown: count,
    notApplicable: count,
    /** pass / (pass + fail)。分母が0ならnull（算出不可） */
    complianceRate: z.number().min(0).max(1).nullable(),
    /** (pass + fail) / (pass + fail + review + unknown)。分母が0ならnull */
    coverage: z.number().min(0).max(1).nullable()
});

export const gapRuleSchema = z.object({
    /** rules.jsonに未登録ならnull */
    id: z.string().nullable(),
    state: z.enum(['approved', 'draft', 'rejected', 'needs-review', 'missing', 'unregistered']),
    severity: z.enum(['error', 'warning', 'info']).nullable(),
    evaluation: evaluationSchema.nullable(),
    appliesTo: ruleSchema.shape.appliesTo.nullable(),
    source: ruleSourceSchema,
    summary: summarySchema
});

export type Finding = z.infer<typeof findingSchema>;
export type Verdict = z.infer<typeof verdictSchema>;
export type Summary = z.infer<typeof summarySchema>;

export function summarize(findings: Pick<Finding, 'verdict'>[]): Summary {
    const counts = { pass: 0, fail: 0, review: 0, unknown: 0, 'not-applicable': 0 };
    for (const { verdict } of findings) counts[verdict] += 1;
    const { pass, fail, review, unknown } = counts;
    const evaluated = pass + fail;
    const total = evaluated + review + unknown;
    return {
        pass, fail, review, unknown, notApplicable: counts['not-applicable'],
        complianceRate: evaluated === 0 ? null : pass / evaluated,
        coverage: total === 0 ? null : evaluated / total
    };
}

/** ベースラインと比べた違反の変化 */
export const changeSchema = findingSchema.pick({
    fingerprint: true, ruleId: true, severity: true, category: true, property: true, actual: true, location: true
}).extend({
    status: z.enum(['new', 'existing', 'resolved', 'unverified']),
    /** unverifiedの理由。それ以外ではnull */
    reason: z.enum(['rule-changed', 'not-in-baseline', 'not-analyzed', 'became-unknown']).nullable(),
    /** 現在の違反ならtrue、ベースラインにだけある違反ならfalse */
    isCurrent: z.boolean(),
    /** 同じ内容が複数あり、どれが増減したかを特定できない */
    ambiguous: z.boolean()
});

export const comparisonSchema = z.object({
    baseline: z.object({ generatedAt: z.iso.datetime(), toolVersion: z.string() }),
    notices: z.array(z.string()),
    /** ベースラインの作成後に解析できなくなったファイル・ディレクトリ */
    newFailures: z.array(z.string()),
    changes: z.array(changeSchema),
    statistics: z.object({ new: count, existing: count, resolved: count, unverified: count })
});

export type Change = z.infer<typeof changeSchema>;
export type Comparison = z.infer<typeof comparisonSchema>;

export const gapResultSchema = z.object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    kind: z.literal('gap'),
    tool: z.object({ name: z.literal(TOOL_NAME), version: z.string() }),
    generatedAt: z.iso.datetime(),
    /** 比較に使った解析結果 */
    discovery: analysisResultSchema,
    registry: z.object({
        path: relativePath,
        skill: z.object({ path: relativePath, name: z.string().nullable(), version: z.string().nullable(), hash: z.string() }).nullable()
    }).nullable(),
    rules: z.array(gapRuleSchema),
    findings: z.array(findingSchema),
    warnings: z.array(z.object({ code: z.string(), message: z.string() })),
    statistics: summarySchema,
    /** ベースラインを指定しなければnull */
    comparison: comparisonSchema.nullable()
}).superRefine((result, ctx) => {
    if (JSON.stringify(summarize(result.findings)) !== JSON.stringify(result.statistics)) {
        ctx.addIssue({ code: 'custom', path: ['statistics'], message: '明細の集計と一致しません' });
    }
    if (!result.comparison) return;
    const { changes, statistics } = result.comparison;
    for (const status of ['new', 'existing', 'resolved', 'unverified'] as const) {
        if (changes.filter(change => change.status === status).length !== statistics[status]) {
            ctx.addIssue({ code: 'custom', path: ['comparison', 'statistics', status], message: '明細の集計と一致しません' });
        }
    }
    if (changes.filter(({ isCurrent }) => isCurrent).length !== result.statistics.fail) {
        ctx.addIssue({ code: 'custom', path: ['comparison', 'changes'], message: '現在の違反の件数と一致しません' });
    }
});

export type GapResult = z.infer<typeof gapResultSchema>;
