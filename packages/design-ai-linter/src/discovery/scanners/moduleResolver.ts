import path from 'path';
import ts from 'typescript';

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export type PathConfig = { directory: string; baseUrl: string | null; paths: Array<[pattern: string, targets: string[]]> };
export type Resolution = { type: 'file'; path: string } | { type: 'external' } | { type: 'unresolved' };

/** tsconfig / jsconfigのbaseUrlとpathsだけを読む。extendsはたどらない */
export function parsePathConfig(configPath: string, content: string): PathConfig | null {
    const { config } = ts.parseConfigFileTextToJson(configPath, content);
    const options = config?.compilerOptions;
    if (!options || (typeof options.baseUrl !== 'string' && typeof options.paths !== 'object')) return null;
    const paths = Object.entries(options.paths ?? {}).filter((entry): entry is [string, string[]] =>
        Array.isArray(entry[1]) && entry[1].every(target => typeof target === 'string'));
    return {
        directory: path.posix.dirname(configPath),
        baseUrl: typeof options.baseUrl === 'string' ? options.baseUrl : null,
        paths
    };
}

export function createResolver(files: Iterable<string>, configs: PathConfig[]) {
    const known = new Set(files);
    // 近いディレクトリの設定を優先する
    const ordered = [...configs].sort((a, b) => b.directory.length - a.directory.length);

    const findFile = (candidate: string): string | null => {
        const base = path.posix.normalize(candidate);
        const stem = base.replace(/\.[mc]?jsx?$/, '');
        const candidates = [base, ...EXTENSIONS.map(ext => base + ext), ...EXTENSIONS.map(ext => stem + ext), ...EXTENSIONS.map(ext => `${base}/index${ext}`)];
        return candidates.find(file => known.has(file)) ?? null;
    };

    return (from: string, module: string): Resolution => {
        if (/^\.\.?(?:\/|$)/.test(module)) {
            const file = findFile(path.posix.join(path.posix.dirname(from), module));
            return file ? { type: 'file', path: file } : { type: 'unresolved' };
        }

        const config = ordered.find(({ directory }) => directory === '.' || from.startsWith(`${directory}/`));
        if (config) {
            const base = path.posix.join(config.directory, config.baseUrl ?? '.');
            let matchedPattern = false;
            for (const [pattern, targets] of config.paths) {
                const [prefix, suffix] = pattern.split('*');
                const wildcard = pattern.includes('*');
                if (wildcard ? !(module.startsWith(prefix) && module.endsWith(suffix) && module.length >= prefix.length + suffix.length) : module !== pattern) continue;
                // "*"だけのパターンは、npmパッケージにも一致するため別名とみなさない
                if (pattern !== '*') matchedPattern = true;
                const rest = wildcard ? module.slice(prefix.length, module.length - suffix.length) : '';
                for (const target of targets) {
                    const file = findFile(path.posix.join(base, target.replace('*', () => rest)));
                    if (file) return { type: 'file', path: file };
                }
            }
            if (matchedPattern) return { type: 'unresolved' };
            if (config.baseUrl !== null) {
                const file = findFile(path.posix.join(base, module));
                if (file) return { type: 'file', path: file };
            }
        }
        // npmのパッケージ名として成立しないものは、設定を読めなかった別名とみなす
        return /^(?:@[a-z0-9~_-][\w.~-]*\/[\w.~-]+|[a-z0-9_-][\w.~-]*|node:[\w/]+)(?:\/.*)?$/i.test(module) ? { type: 'external' } : { type: 'unresolved' };
    };
}
