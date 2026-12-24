import fs from 'fs/promises';
import { z } from 'zod';
import { AnalysisResult, analysisResultSchema, SCHEMA_VERSION } from '../analysis/schema';
import { GapResult, gapResultSchema } from '../gap/schema';

export type Report = AnalysisResult | GapResult;

export async function loadReport(input: string): Promise<Report> {
    let json: { kind?: unknown; schemaVersion?: unknown } | null;
    try {
        json = JSON.parse(await fs.readFile(input, 'utf-8'));
    } catch (error) {
        const reason = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ファイルが見つかりません' : 'JSONとして読み取れません';
        throw new Error(`${reason}: ${input}`, { cause: error });
    }
    if (json?.kind !== 'discovery' && json?.kind !== 'gap') {
        throw new Error(`dslint discoverまたはdslint gapのJSONを指定してください: ${input}`);
    }
    if (json.schemaVersion !== SCHEMA_VERSION) {
        throw new Error(`対応していないバージョンのレポートです（${String(json.schemaVersion)}）。同じバージョンのdslintで作り直してください: ${input}`);
    }
    const result = json.kind === 'gap' ? gapResultSchema.safeParse(json) : analysisResultSchema.safeParse(json);
    if (!result.success) throw new Error(`${input} の内容が正しくありません:\n${z.prettifyError(result.error)}`);
    return result.data;
}
