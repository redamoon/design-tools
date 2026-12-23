import { Change, GapResult } from '../gap/schema';
import { AnalysisResult } from '../analysis/schema';
import { CATEGORY_LABELS, CHANGE_LABELS, CHANGE_REASON_LABELS, formatLocation, formatRate, RULE_STATE_LABELS, SEVERITY_LABELS, VERDICT_LABELS } from './labels';
import type { Report } from './loadReport';

export const MARKDOWN_MARKER = '<!-- dslint-report -->';
const LIMIT = 100;

/**
 * 記号を打ち消し、見出し・リンク・HTMLとして解釈されないようにする。
 * GitHubは文字参照を戻してからメンションを判定するため、"@"の後にはゼロ幅スペースを入れる。
 */
const text = (value: unknown) => String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()#+!|~]/g, '\\$&')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/@/g, '@\u200b').replace(/:\/\//g, '&#58;//');

/** 値の中のバッククォートより長い区切りで囲む */
function code(value: unknown): string {
    const content = String(value).replace(/\s+/g, ' ');
    const fence = '`'.repeat(Math.max(0, ...(content.match(/`+/g) ?? []).map(run => run.length)) + 1);
    return fence.length > 1 ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}

function list<T>(items: T[], format: (item: T) => string): string[] {
    const lines = items.slice(0, LIMIT).map(item => `- ${format(item)}`);
    if (items.length > LIMIT) lines.push(`- ほか${items.length - LIMIT}件（JSONまたはHTMLで確認できます）`);
    return lines;
}

const what = ({ property, actual }: Pick<Change, 'property' | 'actual'>) => code(`${property ? `${property}: ` : ''}${actual}`);

function gapLines(gap: GapResult): string[] {
    const { statistics: s, comparison } = gap;
    const lines = [
        '## 概要', '',
        `- 適合率: **${formatRate(s.complianceRate)}**`,
        `- 評価カバレッジ: **${formatRate(s.coverage)}**`,
        `- ${VERDICT_LABELS.pass} ${s.pass}件 / ${VERDICT_LABELS.fail} ${s.fail}件 / ${VERDICT_LABELS.review} ${s.review}件 / ${VERDICT_LABELS.unknown} ${s.unknown}件 / ${VERDICT_LABELS['not-applicable']} ${s.notApplicable}件`, ''
    ];
    if (comparison) {
        const c = comparison.statistics;
        lines.push('## ベースラインとの比較', '', `新規 ${c.new}件 / 既存 ${c.existing}件 / 解消 ${c.resolved}件 / 比較不能 ${c.unverified}件（基準: ${comparison.baseline.generatedAt}）`, '');
        if (comparison.notices.length > 0) lines.push(...list(comparison.notices, text), '');
        for (const status of ['new', 'resolved', 'unverified'] as const) {
            const changes = comparison.changes.filter(change => change.status === status);
            if (changes.length === 0) continue;
            lines.push(`### ${CHANGE_LABELS[status]}（${changes.length}件）`, '',
                ...list(changes, change => `${code(formatLocation(change.location))} ${what(change)}${change.reason ? `（${CHANGE_REASON_LABELS[change.reason]}）` : ''}`), '');
        }
    }
    lines.push('## ルールの状況', '', ...list(gap.rules, ({ id, state, severity, source, summary }) =>
        `**${RULE_STATE_LABELS[state]}** ${text(source.text)}（${code(id ?? '未登録')}${severity ? `・${SEVERITY_LABELS[severity]}` : ''}${state === 'approved' ? `・違反${summary.fail}件` : ''}）`));
    if (gap.rules.length === 0) lines.push('登録されたルールはありません。');
    for (const [verdict, title] of [['fail', '違反'], ['review', '要確認'], ['unknown', '評価不能']] as const) {
        const findings = gap.findings.filter(finding => finding.verdict === verdict);
        if (findings.length === 0) continue;
        lines.push('', `## ${title}（${findings.length}件）`, '', ...list(findings, finding =>
            `${code(formatLocation(finding.location))} ${finding.actual ? what(finding) : ''} ${text(finding.detail)}${
                finding.candidates.length > 0 ? `。同じ値の変数の候補: ${finding.candidates.map(({ name }) => code(name)).join('、')}` : ''}`));
    }
    return [...lines, ''];
}

function discoveryLines(discovery: AnalysisResult): string[] {
    const { statistics, inventory, failures, unresolved } = discovery;
    const count = (category: string, kind: string) => (inventory.tokens ?? []).filter(token => token.category === category && token.kind === kind).length;
    return [
        '## UI資産', '',
        `- 解析したファイル: ${statistics.files}件`,
        `- コンポーネント: ${statistics.components ?? '未解析'}${statistics.components === null ? '' : '件'}`, '',
        '| カテゴリ | 変数の定義 | 変数の参照 | 生の値 |', '|---|---:|---:|---:|',
        ...Object.entries(CATEGORY_LABELS).map(([category, label]) => `| ${label} | ${count(category, 'definition')} | ${count(category, 'reference')} | ${count(category, 'literal')} |`), '',
        '観測した値は、承認済みのデザイントークンを意味しません。', '',
        '## 解析できなかった範囲', '',
        `- 読み取りまたは構文解析の失敗: ${failures.length}件`,
        `- 静的に解決できない箇所: ${unresolved.length}件`,
        ...list(failures, ({ path, code: reason, detail }) => `${code(path)} ${text(`${reason}: ${detail}`)}`), ''
    ];
}

export function renderMarkdown(report: Report): string {
    const discovery = report.kind === 'gap' ? report.discovery : report;
    const title = report.kind === 'gap' ? 'デザインルール比較' : 'UI資産の調査';
    return [
        MARKDOWN_MARKER, `# ${text(discovery.project.name)} ${title}`, '', `${discovery.generatedAt}・dslint ${text(discovery.tool.version)}`, '',
        ...(report.kind === 'gap' ? gapLines(report) : ['ルールとの比較はしていないため、適合率はありません。', '']),
        ...discoveryLines(discovery)
    ].join('\n');
}
