import { Option } from 'commander';
import { assertWritableReport, ReportFormat, writeReport } from '../analysis/writeReport';
import type { Report } from './loadReport';

export type OutputOptions = { format: ReportFormat; output?: string; force: boolean };

export const formatOption = (choices: ReportFormat[], fallback: ReportFormat) =>
    new Option('--format <format>', 'output format').choices(choices).default(fallback);

export async function render(report: Report, format: ReportFormat): Promise<string> {
    if (format === 'html') return (await import('./htmlReport')).renderHtml(report);
    if (format === 'markdown') return (await import('./markdownReport')).renderMarkdown(report);
    return JSON.stringify(report, null, 2) + '\n';
}

/** 出力先を先に検証してから結果を作り、書き込む。標準出力には結果だけを出す */
export async function produceReport(options: OutputOptions, create: () => Promise<Report>): Promise<void> {
    if (options.output) await assertWritableReport(options.output, options.force, options.format);
    const content = await render(await create(), options.format);
    if (!options.output) {
        process.stdout.write(content);
        return;
    }
    await writeReport(options.output, content, options.force, options.format);
    console.error(`📄 レポートを ${options.output} に書き込みました`);
}

export async function runCommand(action: () => Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error: unknown) {
        console.error('❌ エラー:', error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
