import { Command, Option } from 'commander';

const collect = (value: string, previous: string[]) => [...previous, value];
export const formatRate = (rate: number | null) => rate === null ? '算出不可' : `${(Math.floor(rate * 1000) / 10).toFixed(1)}%`;

export function registerGapCommand(program: Command, version: string): void {
    program
        .command('gap')
        .description('Compare existing code with approved rules (read-only, no AI or API keys required)')
        .option('-p, --project <path>', 'project directory', '.')
        .addOption(new Option('--format <format>', 'output format').choices(['json']).default('json'))
        .option('-o, --output <path>', 'output file (default: stdout)')
        .option('--include <glob>', 'files to analyze, relative to the project (repeatable)', collect, [])
        .option('--exclude <glob>', 'additional files to exclude (repeatable)', collect, [])
        .option('--skill <path>', 'SKILL.md, relative to the project (default: skills/design-system/SKILL.md)')
        .option('--rules <path>', 'rules.json, relative to the project (default: skills/design-system/rules.json)')
        .option('--force', 'overwrite an existing dslint report', false)
        .action(async (opts) => {
            try {
                const { analyzeGap } = await import('./analyzeGap');
                const { assertWritableReport, writeReport } = await import('../analysis/writeReport');
                if (opts.output) await assertWritableReport(opts.output, opts.force);

                const result = await analyzeGap({ ...opts, toolVersion: version });
                const { pass, fail, review, unknown, notApplicable, complianceRate, coverage } = result.statistics;
                console.error(`📏 適合 ${pass}件 / 違反 ${fail}件 / 要確認 ${review}件 / 評価不能 ${unknown}件 / 適用外 ${notApplicable}件`);
                console.error(`   適合率 ${formatRate(complianceRate)} / 評価カバレッジ ${formatRate(coverage)}`);
                for (const warning of result.warnings) console.error(`⚠️  ${warning.message}`);

                const json = JSON.stringify(result, null, 2) + '\n';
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
