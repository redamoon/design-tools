import fs from 'fs/promises';
import path from 'path';
import { AnalysisResult, analysisResultSchema, SCHEMA_VERSION, TOOL_NAME } from '../analysis/schema';
import { collectFiles, DEFAULT_EXCLUDE, DEFAULT_INCLUDE, normalizePattern } from './collectFiles';

export type DiscoverOptions = {
    project: string;
    toolVersion: string;
    include?: string[];
    exclude?: string[];
};

/** プロジェクトを読み取り専用で調査する。ファイルの書き込みや外部通信はしない */
export async function discover(options: DiscoverOptions): Promise<AnalysisResult> {
    let root: string;
    try {
        root = await fs.realpath(options.project);
    } catch (error) {
        throw new Error(`プロジェクトが見つかりません: ${options.project}`, { cause: error });
    }
    if (!(await fs.stat(root)).isDirectory()) {
        throw new Error(`プロジェクトにはディレクトリを指定してください: ${options.project}`);
    }

    const include = options.include?.length ? options.include.map(normalizePattern) : DEFAULT_INCLUDE;
    const exclude = (options.exclude ?? []).map(normalizePattern);
    const collected = await collectFiles(root, { include, exclude });
    const files = collected.files.map(({ content: _content, ...file }) => file);

    const warnings: AnalysisResult['warnings'] = [{
        code: 'inventory-not-analyzed',
        message: 'トークンとコンポーネントの抽出は未対応です。inventoryのnullは「0件」ではなく「未解析」を表します。'
    }];
    if (files.length === 0) {
        warnings.push({ code: 'no-files', message: '解析対象のファイルが見つかりませんでした。' });
    }
    if (collected.failures.length > 0) {
        warnings.push({ code: 'incomplete-scan', message: `${collected.failures.length}件を読み取れませんでした。failuresを確認してください。` });
    }

    const filesByLanguage: AnalysisResult['statistics']['filesByLanguage'] = {};
    for (const file of files) {
        filesByLanguage[file.language] = (filesByLanguage[file.language] ?? 0) + 1;
    }

    return analysisResultSchema.parse({
        schemaVersion: SCHEMA_VERSION,
        kind: 'discovery',
        tool: { name: TOOL_NAME, version: options.toolVersion },
        generatedAt: new Date().toISOString(),
        project: { name: path.basename(root) || 'project' },
        scope: {
            include,
            exclude: [...DEFAULT_EXCLUDE, ...exclude],
            files,
            excluded: collected.excluded
        },
        inventory: { tokens: null, components: null },
        failures: collected.failures,
        unresolved: [],
        warnings,
        statistics: {
            files: files.length,
            bytes: files.reduce((sum, file) => sum + file.bytes, 0),
            lines: files.reduce((sum, file) => sum + file.lines, 0),
            filesByLanguage,
            excluded: collected.excluded.length,
            unmatched: collected.unmatched,
            failures: collected.failures.length,
            unresolved: 0
        }
    });
}
