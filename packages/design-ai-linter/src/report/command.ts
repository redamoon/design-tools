import { Command } from 'commander';
import { formatOption, produceReport, runCommand } from './output';

export function registerReportCommand(program: Command): void {
    program
        .command('report')
        .description('Render a saved discovery or gap JSON as a standalone HTML or Markdown file')
        .requiredOption('-i, --input <path>', 'JSON created by dslint discover or dslint gap')
        .addOption(formatOption(['html', 'markdown'], 'html'))
        .option('-o, --output <path>', 'output file (default: stdout)')
        .option('--force', 'overwrite an existing dslint report', false)
        .action(opts => runCommand(() => produceReport(opts, async () => (await import('./loadReport')).loadReport(opts.input))));
}
