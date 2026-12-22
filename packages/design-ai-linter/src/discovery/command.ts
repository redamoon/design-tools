import { Command, Option } from 'commander';

const collect = (value: string, previous: string[]) => [...previous, value];

export function registerDiscoverCommand(program: Command, version: string): void {
    program
        .command('discover')
        .description('Discover UI assets in an existing project (read-only, no tokens or API keys required)')
        .option('-p, --project <path>', 'project directory', '.')
        .addOption(new Option('--format <format>', 'output format').choices(['json']).default('json'))
        .option('-o, --output <path>', 'output file (default: stdout)')
        .option('--include <glob>', 'files to analyze, relative to the project (repeatable)', collect, [])
        .option('--exclude <glob>', 'additional files to exclude (repeatable)', collect, [])
        .option('--force', 'overwrite an existing dslint report', false)
        .action(async (opts) => {
            try {
                const { discover } = await import('./discover');
                const { assertWritableReport, writeReport } = await import('../analysis/writeReport');

                if (opts.output) await assertWritableReport(opts.output, opts.force);

                const result = await discover({
                    project: opts.project,
                    include: opts.include,
                    exclude: opts.exclude,
                    toolVersion: version
                });
                const json = JSON.stringify(result, null, 2) + '\n';

                // 標準出力はJSON専用にするため、進行状況は標準エラーに出す
                const { files, excluded, failures, tokens, components } = result.statistics;
                console.error(`🔍 対象 ${files}件 / 除外 ${excluded}件 / 失敗 ${failures}件`);
                if (tokens) console.error(`🎨 変数の定義 ${tokens.definition}件 / 参照 ${tokens.reference}件 / 生の値 ${tokens.literal}件 / コンポーネント ${components}件`);
                for (const warning of result.warnings) console.error(`⚠️  ${warning.message}`);

                if (opts.output) {
                    await writeReport(opts.output, json, opts.force);
                    console.error(`📄 レポートを ${opts.output} に書き込みました`);
                } else {
                    process.stdout.write(json);
                }
            } catch (error: unknown) {
                console.error('❌ エラー:', error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
