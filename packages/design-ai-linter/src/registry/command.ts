import { Command } from 'commander';
import type { LoadedRules, ResolvedRule, RuleState } from './ruleRegistry';

const LABELS: Record<RuleState, string> = {
    approved: '承認済み',
    draft: '未承認',
    rejected: '不採用',
    'needs-review': '要再確認',
    missing: '元の文章なし',
    unregistered: '未登録'
};

function printRules({ rules, skill, skillPath }: LoadedRules): void {
    for (const { state, rule, current, textChanged, enforceable } of rules) {
        const source = current ?? rule!.source;
        const method = !rule ? '' : enforceable ? ' / 自動判定に使用' : rule.evaluation.type === 'review' ? ' / 人が確認' : ' / 自動判定の候補';
        console.log(`[${LABELS[state]}] ${rule?.id ?? '-'}${method}${textChanged ? ' / 文章が変更されています' : ''}`);
        console.log(`    ${current ? `${skillPath}:${current.startLine}` : skillPath} ${source.text}`);
    }
    const notList = skill?.skipped.filter(({ reason }) => reason === 'not-list') ?? [];
    if (notList.length > 0) {
        console.error(`⚠️  ルールの見出しの下に、箇条書きではないため読み取らなかった箇所があります: ${notList.map(({ line }) => `${line}行目`).join('、')}`);
    }
    const sections = new Set(skill?.skipped.filter(({ reason }) => reason === 'not-rule-section').map(({ section }) => section || '（見出しなし）'));
    if (sections.size > 0) console.error(`ℹ️  ルールの見出しではないため対象外: ${[...sections].join('、')}`);
}

const isOutdated = ({ state, textChanged }: ResolvedRule) => textChanged || ['needs-review', 'missing', 'unregistered'].includes(state);

async function run(action: () => Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error: unknown) {
        console.error('❌ エラー:', error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}

export function registerRulesCommand(program: Command): void {
    const rules = program.command('rules').description('Manage design rules extracted from SKILL.md (no AI or API keys required)');
    const withPaths = (command: Command) => command
        .option('-p, --project <path>', 'project directory', '.')
        .option('--skill <path>', 'SKILL.md, relative to the project (default: skills/design-system/SKILL.md)')
        .option('--rules <path>', 'rules.json, relative to the project (default: skills/design-system/rules.json)');

    withPaths(rules.command('extract').description('Add rule candidates to rules.json as drafts (never approves them)'))
        .action(opts => run(async () => {
            const { extractRules } = await import('./ruleRegistry');
            const result = await extractRules(opts);
            printRules(result);
            console.error(result.written ? `📄 ${result.rulesPath} を更新しました。内容を確認し、採用するルールのstatusをapprovedにしてください` : `✅ ${result.rulesPath} に変更はありません`);
        }));

    withPaths(rules.command('check').description('Show rule states; exits with 1 if rules.json is out of date with SKILL.md'))
        .action(opts => run(async () => {
            const { loadRules } = await import('./ruleRegistry');
            const result = await loadRules(opts);
            if (!result.registry && !result.skill) {
                console.error(`ℹ️  ルールはありません（${result.skillPath}、${result.rulesPath}とも未作成）`);
                return;
            }
            printRules(result);
            const outdated = result.rules.filter(isOutdated).length;
            if (outdated > 0) {
                console.error(`❌ ${outdated}件の再確認が必要です。dslint rules extractを実行し、内容を確認してください`);
                process.exitCode = 1;
            } else if (result.registry && result.skill && result.registry.skill.hash !== result.skill.hash) {
                console.error('⚠️  ルール以外の箇所が変更されています。ルールの前提が変わっていないか確認してください');
            }
        }));
}
