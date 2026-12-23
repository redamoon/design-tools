import { z } from 'zod';
import { relativePath, tokenCategorySchema } from '../analysis/schema';

/** 互換性のない変更をするときは上げる */
export const REGISTRY_VERSION = '1.0';

const sha256 = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const ruleCategorySchema = tokenCategorySchema.exclude(['other']);

/** 判定方式。基準が文章だけでは決まらないルールは、人が確認するreviewとする */
export const evaluationSchema = z.discriminatedUnion('type', [
    z.strictObject({
        type: z.literal('deterministic'),
        check: z.literal('no-hardcoded-token'),
        categories: z.array(ruleCategorySchema).min(1)
    }),
    z.strictObject({ type: z.literal('review') })
]);

export const ruleSourceSchema = z.strictObject({
    /** 見出しの階層 */
    section: z.array(z.string()),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    text: z.string().min(1),
    /** 見出しと文章のハッシュ。承認した内容が変わっていないかの確認に使う */
    hash: sha256
});

export const ruleSchema = z.strictObject({
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'IDは英小文字・数字・ハイフンで指定してください'),
    /** approvedは人だけが設定する */
    status: z.enum(['draft', 'approved', 'rejected', 'needs-review']),
    /** nullは未決定。承認する前に決める */
    severity: z.enum(['error', 'warning', 'info']).nullable(),
    /** 適用するファイルのglob。includeが空なら限定しない */
    appliesTo: z.strictObject({ include: z.array(z.string()), exclude: z.array(z.string()) }),
    evaluation: evaluationSchema,
    source: ruleSourceSchema,
    note: z.string().optional()
}).superRefine((rule, ctx) => {
    if (rule.status === 'approved' && rule.severity === null) {
        ctx.addIssue({ code: 'custom', path: ['severity'], message: '承認するルールには重要度が必要です' });
    }
});

/** 人が編集するファイルのため、書き間違いに気付けるよう未知の項目はエラーにする */
export const ruleRegistrySchema = z.strictObject({
    schemaVersion: z.literal(REGISTRY_VERSION),
    kind: z.literal('rule-registry'),
    skill: z.strictObject({
        path: relativePath,
        name: z.string().nullable(),
        version: z.string().nullable(),
        hash: sha256
    }),
    rules: z.array(ruleSchema)
}).superRefine((registry, ctx) => {
    const seen = new Set<string>();
    registry.rules.forEach((rule, index) => {
        if (seen.has(rule.id)) ctx.addIssue({ code: 'custom', path: ['rules', index, 'id'], message: `IDが重複しています: ${rule.id}` });
        seen.add(rule.id);
    });
});

export type Rule = z.infer<typeof ruleSchema>;
export type RuleSource = z.infer<typeof ruleSourceSchema>;
export type RuleRegistry = z.infer<typeof ruleRegistrySchema>;
