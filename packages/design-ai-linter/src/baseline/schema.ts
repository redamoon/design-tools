import { z } from 'zod';
import { relativePath, SCHEMA_VERSION, TOOL_NAME } from '../analysis/schema';
import { findingSchema, gapRuleSchema } from '../gap/schema';

/** 比較に必要な項目だけを残した指摘。違反と、評価不能の件数の変化を調べるために使う */
const baselineFindingSchema = findingSchema.pick({
    fingerprint: true, ruleId: true, verdict: true, severity: true, category: true, property: true, actual: true, location: true
});

export const baselineSchema = z.object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    kind: z.literal('baseline'),
    tool: z.object({ name: z.literal(TOOL_NAME), version: z.string() }),
    /** 基準にした比較結果の日時 */
    generatedAt: z.iso.datetime(),
    scope: z.object({ include: z.array(z.string()), exclude: z.array(z.string()) }),
    /** 解析できなかったファイル・ディレクトリ */
    failures: z.array(z.union([relativePath, z.literal('.')])),
    rules: z.array(gapRuleSchema.pick({ id: true, state: true, evaluation: true, appliesTo: true }).extend({ hash: z.string() })),
    findings: z.array(baselineFindingSchema)
});

export type Baseline = z.infer<typeof baselineSchema>;
