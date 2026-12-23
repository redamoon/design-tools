import fs from 'fs/promises';
import path from 'path';
import { TOOL_NAME } from './schema';

export type ReportFormat = 'json' | 'html' | 'markdown';
/** ベースラインは、レポートの出力で誤って上書きしないように区別する */
type FileType = ReportFormat | 'baseline';

const HTML_MARKER = `<meta name="generator" content="${TOOL_NAME}">`;

function reportKind(content: string): string | null {
    try {
        const json = JSON.parse(content);
        return json?.tool?.name === TOOL_NAME && typeof json?.schemaVersion === 'string' ? String(json.kind) : null;
    } catch {
        return null;
    }
}

const FORMATS: Record<FileType, { extension: string; isReport: (content: string) => boolean }> = {
    json: { extension: '.json', isReport: content => !['baseline', null].includes(reportKind(content)) },
    baseline: { extension: '.json', isReport: content => reportKind(content) === 'baseline' },
    markdown: { extension: '.md', isReport: content => content.startsWith(`<!-- ${TOOL_NAME}-report -->`) },
    html: { extension: '.html', isReport: content => content.slice(0, 1000).includes(HTML_MARKER) }
};

/**
 * 書き込み先を検証する。時間のかかる解析の前に呼び、書き込めない指定を早く知らせる。
 * 既存ファイルは、forceが指定され、かつ同じ形式のdslintのレポートである場合だけ上書きを許可する。
 */
export async function assertWritableReport(output: string, force: boolean, format: FileType = 'json'): Promise<void> {
    const target = path.resolve(output);
    const { extension, isReport } = FORMATS[format];
    if (path.extname(target).toLowerCase() !== extension) {
        throw new Error(`出力先には${extension}ファイルを指定してください: ${output}`);
    }
    if (target.split(path.sep).some(segment => segment.toLowerCase() === '.git')) {
        throw new Error(`.gitの中には出力できません: ${output}`);
    }

    const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!stat) return;
    if (!stat.isFile()) {
        throw new Error(`出力先が通常のファイルではありません: ${output}`);
    }
    if (!force) {
        throw new Error(`出力先が既に存在します。上書きする場合は--forceを指定してください: ${output}`);
    }
    if (!isReport(await fs.readFile(target, 'utf-8'))) {
        throw new Error(`${format === 'baseline' ? 'dslintのベースライン' : 'dslintのレポート'}ではないため上書きしません: ${output}`);
    }
}

export async function writeReport(output: string, content: string, force: boolean, format: FileType = 'json'): Promise<void> {
    await assertWritableReport(output, force, format);
    const target = path.resolve(output);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // forceなしでは、検証後に作られたファイルも上書きしない
    await fs.writeFile(target, content, { encoding: 'utf-8', flag: force ? 'w' : 'wx' });
}
