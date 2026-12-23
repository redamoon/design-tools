import { Command } from 'commander';
import { assertWritableReport, writeReport } from '../analysis/writeReport';
import { runCommand } from '../report/output';

export function registerBaselineCommand(program: Command): void {
    program
        .command('baseline')
        .description('Save a gap JSON as the baseline for later comparisons')
        .requiredOption('-i, --input <path>', 'JSON created by dslint gap')
        .requiredOption('-o, --output <path>', 'baseline file')
        .option('--force', 'overwrite an existing baseline', false)
        .action(opts => runCommand(async () => {
            const { loadReport } = await import('../report/loadReport');
            const { createBaseline } = await import('./baseline');
            await assertWritableReport(opts.output, opts.force, 'baseline');
            const report = await loadReport(opts.input);
            if (report.kind !== 'gap') throw new Error(`dslint gapのJSONを指定してください: ${opts.input}`);
            const baseline = createBaseline(report);
            await writeReport(opts.output, JSON.stringify(baseline, null, 2) + '\n', opts.force, 'baseline');
            console.error(`📌 違反${report.statistics.fail}件をベースラインとして ${opts.output} に保存しました`);
            if (report.statistics.complianceRate === null) console.error('⚠️  自動判定できた箇所がないため、今後の違反は比較不能になる可能性があります');
        }));
}
