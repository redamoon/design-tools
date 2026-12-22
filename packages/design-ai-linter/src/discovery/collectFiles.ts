import fs from 'fs/promises';
import path from 'path';
import picomatch from 'picomatch';
import { AnalysisResult, Language } from '../analysis/schema';
import { parsePathConfig, PathConfig } from './scanners/moduleResolver';

export const DEFAULT_INCLUDE = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,css,scss,sass,less}'];

/** 依存パッケージ・生成物・ツール用の隠しファイルとディレクトリ */
export const DEFAULT_EXCLUDE = [
    '**/.*',
    '**/{node_modules,bower_components,vendor}/**',
    '**/{dist,build,out,coverage,storybook-static}/**',
    '**/*.min.{js,css}',
    '**/*.generated.*'
];

/** includeの指定に関わらず、内容を読み込まないファイル */
const SENSITIVE = ['**/.env', '**/.env.*', '**/.npmrc', '**/*.{pem,key,p12,pfx}'];

const PATH_CONFIG = /(?:^|\/)(?:tsconfig(?:\.app)?|jsconfig)\.json$/;

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const LANGUAGES: Record<string, Language> = {
    '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
    '.css': 'css', '.scss': 'scss', '.sass': 'sass', '.less': 'less'
};

type Scope = AnalysisResult['scope'];

export type SourceFile = Scope['files'][number] & { content: string };

export type CollectedFiles = {
    files: SourceFile[];
    excluded: Scope['excluded'];
    failures: AnalysisResult['failures'];
    unmatched: number;
    /** importの別名を解決するための設定。解析対象の件数には含めない */
    pathConfigs: PathConfig[];
};

export type CollectOptions = { include: string[]; exclude: string[] };

/** プロジェクト外を指すパターンを拒否し、先頭の"./"を取り除く */
export function normalizePattern(pattern: string): string {
    const normalized = pattern.replace(/^(\.\/)+/, '');
    if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(normalized) ||
        normalized.split('/').includes('..')) {
        throw new Error(`globはプロジェクト内の相対パスで指定してください: ${pattern}`);
    }
    return normalized;
}

/** OSのエラーメッセージは絶対パスを含むため、コードだけを取り出す */
function errorCode(error: unknown): string {
    return (error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';
}

export const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export async function collectFiles(root: string, options: CollectOptions): Promise<CollectedFiles> {
    const matcher = (patterns: string[]) => picomatch(patterns, { dot: true });
    const isIncluded = matcher(options.include);
    const isSensitive = picomatch(SENSITIVE, { dot: true, nocase: true });
    const isDefaultExcluded = matcher(DEFAULT_EXCLUDE);
    const isUserExcluded = options.exclude.length > 0 ? matcher(options.exclude) : () => false;

    const result: CollectedFiles = { files: [], excluded: [], failures: [], unmatched: 0, pathConfigs: [] };

    const exclusionReason = (relative: string) => {
        if (isSensitive(relative)) return 'sensitive';
        if (isDefaultExcluded(relative)) return 'default';
        if (isUserExcluded(relative)) return 'user';
        return null;
    };

    async function visitFile(relative: string): Promise<void> {
        const reason = exclusionReason(relative);
        if (reason === 'sensitive') {
            result.excluded.push({ path: relative, type: 'file', reason });
            return;
        }
        if (!reason && PATH_CONFIG.test(relative)) {
            const content = await fs.readFile(path.join(root, relative), 'utf-8').catch(() => null);
            const config = content === null ? null : parsePathConfig(relative, content);
            if (config) result.pathConfigs.push(config);
        }
        if (!isIncluded(relative)) {
            result.unmatched += 1;
            return;
        }
        if (reason) {
            result.excluded.push({ path: relative, type: 'file', reason });
            return;
        }

        try {
            const fullPath = path.join(root, relative);
            const { size } = await fs.stat(fullPath);
            if (size > MAX_FILE_BYTES) {
                result.failures.push({ path: relative, code: 'too-large', detail: `${size} bytes` });
                return;
            }
            const buffer = await fs.readFile(fullPath);
            let content: string;
            try {
                content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
            } catch {
                result.failures.push({ path: relative, code: 'invalid-encoding', detail: 'UTF-8として読み取れません' });
                return;
            }
            result.files.push({
                path: relative,
                language: LANGUAGES[path.extname(relative).toLowerCase()] ?? 'other',
                bytes: buffer.length,
                lines: content === '' ? 0 : content.replace(/\r?\n$/, '').split('\n').length,
                content
            });
        } catch (error) {
            result.failures.push({ path: relative, code: 'read-error', detail: errorCode(error) });
        }
    }

    async function visitDirectory(directory: string): Promise<void> {
        let entries;
        try {
            entries = await fs.readdir(path.join(root, directory), { withFileTypes: true });
        } catch (error) {
            result.failures.push({ path: directory || '.', code: 'read-error', detail: errorCode(error) });
            return;
        }

        for (const entry of entries) {
            const relative = directory ? `${directory}/${entry.name}` : entry.name;
            if (entry.isSymbolicLink()) {
                // プロジェクト外の読み取りと循環を防ぐため、リンクはたどらない
                result.excluded.push({ path: relative, type: 'symlink', reason: 'symlink' });
            } else if (entry.isDirectory()) {
                const reason = exclusionReason(relative);
                if (reason) result.excluded.push({ path: relative, type: 'directory', reason });
                else await visitDirectory(relative);
            } else if (entry.isFile()) {
                await visitFile(relative);
            }
        }
    }

    await visitDirectory('');
    result.files.sort(byPath);
    result.excluded.sort(byPath);
    result.failures.sort(byPath);
    result.pathConfigs.sort((a, b) => (a.directory < b.directory ? -1 : 1));
    return result;
}
