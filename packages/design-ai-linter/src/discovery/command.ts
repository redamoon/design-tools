import { Command } from 'commander';
import { formatOption, produceReport, runCommand } from '../report/output';

const collect = (value: string, previous: string[]) => [...previous, value];

export function registerDiscoverCommand(program: Command, version: string): void {
    program
        .command('discover')
        .description('Discover UI assets in an existing project (read-only, no tokens or API keys required)')
        .option('-p, --project <path>', 'project directory', '.')
        .addOption(formatOption(['json', 'html', 'markdown'], 'json'))
        .option('-o, --output <path>', 'output file (default: stdout)')
        .option('--include <glob>', 'files to analyze, relative to the project (repeatable)', collect, [])
        .option('--exclude <glob>', 'additional files to exclude (repeatable)', collect, [])
        .option('--force', 'overwrite an existing dslint report', false)
        .action(opts => runCommand(() => produceReport(opts, async () => {
            const { discover } = await import('./discover');
            const result = await discover({ project: opts.project, include: opts.include, exclude: opts.exclude, toolVersion: version });

            // 標準出力はレポート専用にするため、進行状況は標準エラーに出す
            const { files, excluded, failures, tokens, components } = result.statistics;
            console.error(`🔍 対象 ${files}件 / 除外 ${excluded}件 / 失敗 ${failures}件`);
            if (tokens) console.error(`🎨 変数の定義 ${tokens.definition}件 / 参照 ${tokens.reference}件 / 生の値 ${tokens.literal}件 / コンポーネント ${components}件`);
            for (const warning of result.warnings) console.error(`⚠️  ${warning.message}`);
            return result;
        })));
}
