import { z } from 'zod';

/**
 * discover / gap / report で共有する解析結果のスキーマ。
 * 互換性のない変更をするときはSCHEMA_VERSIONを上げる。
 */
export const SCHEMA_VERSION = '1.0';
export const TOOL_NAME = 'dslint';

/** プロジェクトルートからの相対パス。区切りは常に"/"で、絶対パスやルート外を許可しない */
const relativePath = z.string().min(1).refine(
    value => !/^([/\\]|[A-Za-z]:[/\\])/.test(value) && !value.split('/').includes('..'),
    { message: 'プロジェクト内の相対パスである必要があります' }
);

const count = z.number().int().nonnegative();

export const languageSchema = z.enum(['typescript', 'javascript', 'css', 'scss', 'sass', 'less', 'other']);

export const sourceLocationSchema = z.object({
    path: relativePath,
    line: z.number().int().positive(),
    column: z.number().int().positive()
});

/** コードから観測した値。承認済みのデザイントークンを意味しない */
export const tokenObservationSchema = z.object({
    status: z.literal('observed'),
    kind: z.enum(['definition', 'reference', 'literal']),
    category: z.enum(['color', 'spacing', 'typography', 'radius', 'shadow', 'other']),
    /** CSSプロパティなどの用途。同じ値でも用途が違えば別の観測として扱う */
    property: z.string().nullable(),
    /** CSS変数などの名前。生の値の場合はnull */
    name: z.string().nullable(),
    value: z.string().nullable(),
    location: sourceLocationSchema
});

export const componentObservationSchema = z.object({
    name: z.string(),
    exported: z.boolean(),
    props: z.array(z.string()),
    location: sourceLocationSchema,
    usages: z.array(sourceLocationSchema)
});

/** nullは「未解析」、空配列は「解析した結果0件」を表す */
export const inventorySchema = z.object({
    tokens: z.array(tokenObservationSchema).nullable(),
    components: z.array(componentObservationSchema).nullable()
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
    /** 読み取れなかったファイル・ディレクトリ */
    failures: z.array(z.object({
        path: z.union([relativePath, z.literal('.')]),
        code: z.enum(['read-error', 'too-large', 'invalid-encoding']),
        detail: z.string()
    })),
    /** 読み取れたが、静的に解決できなかった箇所 */
    unresolved: z.array(z.object({
        code: z.string(),
        detail: z.string(),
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
        unresolved: count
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
