import fs from 'fs/promises';
import path from 'path';
import { AnalysisResult, analysisResultSchema, SCHEMA_VERSION, TokenObservation, TOOL_NAME } from '../analysis/schema';
import { byPath, collectFiles, DEFAULT_EXCLUDE, DEFAULT_INCLUDE, normalizePattern } from './collectFiles';
import { scanInventory } from './scanInventory';

export type DiscoverOptions = {
    project: string;
    toolVersion: string;
    include?: string[];
    exclude?: string[];
};

function countKinds(tokens: TokenObservation[]) {
    const count = { definition: 0, reference: 0, literal: 0 };
    for (const token of tokens) count[token.kind] += 1;
    return count;
}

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

    const scan = scanInventory(collected.files, collected.pathConfigs);
    const failures = [...collected.failures, ...scan.failures].sort(byPath);

    const warnings: AnalysisResult['warnings'] = [];
    if (files.length === 0) {
        warnings.push({ code: 'no-files', message: '解析対象のファイルが見つかりませんでした。' });
    }
    if (failures.length > 0) {
        warnings.push({ code: 'incomplete-scan', message: `${failures.length}件を読み取りまたは解析できませんでした。failuresを確認してください。` });
    }
    if (scan.unresolved.length > 0) {
        warnings.push({ code: 'unresolved', message: `${scan.unresolved.length}箇所を静的に解決できませんでした。unresolvedを確認してください。` });
    }

    // 通常のユーティリティクラスは1件ずつ記録しないため、評価していないことを知らせる
    if (collected.files.some(({ language, content }) => language === 'css' && /@tailwind\s|@import\s+["']tailwindcss|@theme\b/.test(content))) {
        warnings.push({ code: 'tailwind-not-analyzed', message: 'Tailwind CSSのユーティリティクラスは解析していません。件数や適合率に含まれないため、結果はプロジェクト全体を表しません。' });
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
        inventory: scan.inventory,
        failures,
        unresolved: scan.unresolved,
        warnings,
        statistics: {
            files: files.length,
            bytes: files.reduce((sum, file) => sum + file.bytes, 0),
            lines: files.reduce((sum, file) => sum + file.lines, 0),
            filesByLanguage,
            excluded: collected.excluded.length,
            unmatched: collected.unmatched,
            failures: failures.length,
            unresolved: scan.unresolved.length,
            tokens: countKinds(scan.inventory.tokens),
            components: scan.inventory.components.length
        }
    });
}
