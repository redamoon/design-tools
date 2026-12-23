import { Command } from 'commander';
import { formatRate } from '../report/labels';
import { formatOption, produceReport, runCommand } from '../report/output';

const collect = (value: string, previous: string[]) => [...previous, value];

export function registerGapCommand(program: Command, version: string): void {
    program
        .command('gap')
        .description('Compare existing code with approved rules (read-only, no AI or API keys required)')
        .option('-p, --project <path>', 'project directory', '.')
        .addOption(formatOption(['json', 'html', 'markdown'], 'json'))
        .option('-o, --output <path>', 'output file (default: stdout)')
        .option('--include <glob>', 'files to analyze, relative to the project (repeatable)', collect, [])
        .option('--exclude <glob>', 'additional files to exclude (repeatable)', collect, [])
        .option('--skill <path>', 'SKILL.md, relative to the project (default: skills/design-system/SKILL.md)')
        .option('--rules <path>', 'rules.json, relative to the project (default: skills/design-system/rules.json)')
        .option('--baseline <path>', 'compare with a baseline created by dslint baseline')
        .option('--force', 'overwrite an existing dslint report', false)
        .action(opts => runCommand(() => produceReport(opts, async () => {
            const { analyzeGap } = await import('./analyzeGap');
            const result = await analyzeGap({
                project: opts.project, include: opts.include, exclude: opts.exclude, skill: opts.skill, rules: opts.rules, baseline: opts.baseline, toolVersion: version
            });
            const { pass, fail, review, unknown, notApplicable, complianceRate, coverage } = result.statistics;
            console.error(`📏 適合 ${pass}件 / 違反 ${fail}件 / 要確認 ${review}件 / 評価不能 ${unknown}件 / 適用外 ${notApplicable}件`);
            console.error(`   適合率 ${formatRate(complianceRate)} / 評価カバレッジ ${formatRate(coverage)}`);
            if (result.comparison) {
                const { new: added, existing, resolved, unverified } = result.comparison.statistics;
                console.error(`📌 ベースライン比較: 新規 ${added}件 / 既存 ${existing}件 / 解消 ${resolved}件 / 比較不能 ${unverified}件`);
                for (const notice of result.comparison.notices) console.error(`⚠️  ${notice}`);
            }
            for (const warning of result.warnings) console.error(`⚠️  ${warning.message}`);
            return result;
        })));
}
