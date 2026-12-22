import fs from 'fs/promises';
import path from 'path';
import { TOOL_NAME } from './schema';

async function isDslintReport(file: string): Promise<boolean> {
    try {
        const json = JSON.parse(await fs.readFile(file, 'utf-8'));
        return json?.tool?.name === TOOL_NAME && typeof json?.schemaVersion === 'string';
    } catch {
        return false;
    }
}

/**
 * 書き込み先を検証する。時間のかかる解析の前に呼び、書き込めない指定を早く知らせる。
 * 既存ファイルは、forceが指定され、かつdslintのレポートである場合だけ上書きを許可する。
 */
export async function assertWritableReport(output: string, force: boolean): Promise<void> {
    const target = path.resolve(output);
    if (path.extname(target).toLowerCase() !== '.json') {
        throw new Error(`出力先には.jsonファイルを指定してください: ${output}`);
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
    if (!(await isDslintReport(target))) {
        throw new Error(`dslintのレポートではないため上書きしません: ${output}`);
    }
}

export async function writeReport(output: string, content: string, force: boolean): Promise<void> {
    await assertWritableReport(output, force);
    const target = path.resolve(output);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // forceなしでは、検証後に作られたファイルも上書きしない
    await fs.writeFile(target, content, { encoding: 'utf-8', flag: force ? 'w' : 'wx' });
}
