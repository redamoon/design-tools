import { z } from 'zod';

/**
 * discover / gap / report で共有する解析結果のスキーマ。
 * 互換性のない変更をするときはSCHEMA_VERSIONを上げる。
 */
export const SCHEMA_VERSION = '1.0';
export const TOOL_NAME = 'dslint';

/** プロジェクトルートからの相対パス。区切りは常に"/"で、絶対パスやルート外を許可しない */
export const relativePath = z.string().min(1).refine(
    value => !/^([/\\]|[A-Za-z]:[/\\])/.test(value) && !value.split('/').includes('..'),
    { message: 'プロジェクト内の相対パスである必要があります' }
);

const count = z.number().int().nonnegative();

export const languageSchema = z.enum(['typescript', 'javascript', 'css', 'scss', 'sass', 'less', 'other']);

export const tokenCategorySchema = z.enum(['color', 'spacing', 'typography', 'radius', 'shadow', 'other']);

export const sourceLocationSchema = z.object({
    path: relativePath,
    line: z.number().int().positive(),
    column: z.number().int().positive()
});

/** コードから観測した値。承認済みのデザイントークンを意味しない */
export const tokenObservationSchema = z.object({
    status: z.literal('observed'),
    /** definition: 変数の定義 / reference: 変数の参照 / literal: 生の値 */
    kind: z.enum(['definition', 'reference', 'literal']),
    category: tokenCategorySchema,
    /** CSSプロパティ（kebab-case）。同じ値でも用途が違えば別の観測として扱う。定義ではnull */
    property: z.string().nullable(),
    /** "--x"や"$x"などの変数名。生の値ではnull */
    name: z.string().nullable(),
    /** コードに書かれた値。参照ではnull */
    value: z.string().nullable(),
    /** var(--x, 値)の代替値として書かれているか */
    inFallback: z.boolean(),
    location: sourceLocationSchema
});

/** "相対パス#コンポーネント名" */
const componentId = z.string().min(1);

export const componentUsageSchema = z.object({
    location: sourceLocationSchema,
    /** この要素を描画しているコンポーネント。コンポーネントの外ではnull */
    renderedBy: componentId.nullable(),
    /** JSX上で直近の親にあたるコンポーネントのタグ名 */
    jsxParent: z.string().nullable(),
    props: z.array(z.string()),
    hasSpread: z.boolean()
});

export const componentObservationSchema = z.object({
    id: componentId,
    name: z.string(),
    /** 公開名。default exportは"default"。空なら未公開 */
    exports: z.array(z.string()),
    props: z.array(z.object({ name: z.string(), required: z.boolean().nullable() })),
    /** falseの場合、型を静的に解決しきれずpropsに漏れがあり得る */
    propsResolved: z.boolean(),
    location: sourceLocationSchema,
    /** 描画しているプロジェクト内コンポーネント */
    dependencies: z.array(componentId),
    usages: z.array(componentUsageSchema)
});

export const externalComponentSchema = z.object({
    name: z.string(),
    module: z.string(),
    usages: z.array(componentUsageSchema)
});

/** 似ている可能性の提示のみ。統合すべきという判断ではない */
export const similarComponentsSchema = z.object({
    status: z.literal('candidate'),
    components: z.array(componentId).min(2),
    reasons: z.array(z.enum(['same-name', 'similar-name', 'similar-props']))
});

/** nullは「未解析」、空配列は「解析した結果0件」を表す */
export const inventorySchema = z.object({
    tokens: z.array(tokenObservationSchema).nullable(),
    components: z.array(componentObservationSchema).nullable(),
    externalComponents: z.array(externalComponentSchema).nullable(),
    similarComponents: z.array(similarComponentsSchema).nullable()
});

export const analysisResultSchema = z.object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    kind: z.literal('discovery'),
    tool: z.object({ name: z.literal(TOOL_NAME), version: z.string() }),
    generatedAt: z.iso.datetime(),
    project: z.object({ name: z.string() }),
    scope: z.object({
        include: z.array(z.string()),
        exclude: z.array(z.string()),
        files: z.array(z.object({
            path: relativePath,
            language: languageSchema,
            bytes: count,
            lines: count
        })),
        /** 除外したディレクトリは1件として記録し、中は走査しない */
        excluded: z.array(z.object({
            path: relativePath,
            type: z.enum(['file', 'directory', 'symlink']),
            reason: z.enum(['default', 'sensitive', 'symlink', 'user'])
        }))
    }),
    inventory: inventorySchema,
    /** 読み取りまたは構文解析ができなかったファイル・ディレクトリ */
    failures: z.array(z.object({
        path: z.union([relativePath, z.literal('.')]),
        code: z.enum(['read-error', 'too-large', 'invalid-encoding', 'parse-error']),
        detail: z.string()
    })),
    /** 読み取れたが、静的に解決できなかった箇所 */
    unresolved: z.array(z.object({
        code: z.string(),
        detail: z.string(),
        /** 対象のCSSプロパティ。特定できなければ省略する */
        property: z.string().optional(),
        location: sourceLocationSchema
    })),
    warnings: z.array(z.object({ code: z.string(), message: z.string() })),
    statistics: z.object({
        files: count,
        bytes: count,
        lines: count,
        filesByLanguage: z.partialRecord(languageSchema, count),
        excluded: count,
        /** 走査したが、includeに一致しなかったファイル数 */
        unmatched: count,
        failures: count,
        unresolved: count,
        tokens: z.object({ definition: count, reference: count, literal: count }).nullable(),
        components: count.nullable()
    })
}).superRefine((result, ctx) => {
    const expected = {
        files: result.scope.files.length,
        excluded: result.scope.excluded.length,
        failures: result.failures.length,
        unresolved: result.unresolved.length
    };
    for (const [key, value] of Object.entries(expected)) {
        if (result.statistics[key as keyof typeof expected] !== value) {
            ctx.addIssue({ code: 'custom', path: ['statistics', key], message: `明細の件数（${value}）と一致しません` });
        }
    }
});

export type AnalysisResult = z.infer<typeof analysisResultSchema>;
export type Language = z.infer<typeof languageSchema>;
export type Inventory = z.infer<typeof inventorySchema>;
export type SourceLocation = z.infer<typeof sourceLocationSchema>;
export type TokenObservation = z.infer<typeof tokenObservationSchema>;
export type ComponentObservation = z.infer<typeof componentObservationSchema>;
export type ComponentUsage = z.infer<typeof componentUsageSchema>;
export type ExternalComponent = z.infer<typeof externalComponentSchema>;
export type SimilarComponents = z.infer<typeof similarComponentsSchema>;
export type Unresolved = AnalysisResult['unresolved'][number];
export type Failure = AnalysisResult['failures'][number];
