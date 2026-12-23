import { createHash } from 'crypto';
import { AnalysisResult } from '../analysis/schema';
import { Comparison, GapResult, Summary } from '../gap/schema';
import { CLIENT_SCRIPT } from './htmlClient';
import { STYLE } from './htmlStyle';
import { CATEGORY_LABELS, CHANGE_LABELS, CHANGE_REASON_LABELS, formatLocation, formatRate, KIND_LABELS, RULE_STATE_LABELS, SEVERITY_LABELS, VERDICT_LABELS } from './labels';
import type { Report } from './loadReport';

export const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

/** 同じ文字列の繰り返しを1回にまとめ、件数が多いレポートのサイズを抑える */
function pack(items: Record<string, unknown>[]) {
    const keys = Object.keys(items[0] ?? {});
    const values: unknown[] = [];
    const indexes = new Map<unknown, number>();
    const rows = items.map(item => keys.map(key => {
        const value = item[key];
        let index = indexes.get(value);
        if (index === undefined) {
            index = values.push(value) - 1;
            indexes.set(value, index);
        }
        return index;
    }));
    return { keys, values, rows };
}

function clientData(discovery: AnalysisResult, gap: GapResult | null) {
    const { inventory } = discovery;
    const at = ({ path, line }: { path: string; line: number }) => `${path}:${line}`;
    const similarTo = (id: string) => (inventory.similarComponents ?? [])
        .filter(({ components }) => components.includes(id))
        .flatMap(({ components }) => components.filter(other => other !== id));
    const sourceOf = new Map(gap?.rules.map(({ id, source }) => [id, `${gap.registry?.skill?.path ?? 'SKILL.md'}:${source.startLine}`]));
    return {
        labels: {
            verdict: VERDICT_LABELS,
            severity: { ...SEVERITY_LABELS, none: '未設定' },
            category: { ...CATEGORY_LABELS, none: '対象なし' },
            kind: KIND_LABELS,
            status: CHANGE_LABELS,
            origin: { local: 'プロジェクト', external: '外部' }
        },
        findings: gap && pack(gap.findings.map(finding => ({
            verdict: finding.verdict, severity: finding.severity, category: finding.category, ruleId: finding.ruleId,
            property: finding.property, actual: finding.actual, expected: finding.expected, detail: finding.detail,
            path: finding.location?.path ?? null, place: formatLocation(finding.location), source: sourceOf.get(finding.ruleId) ?? null,
            candidates: finding.candidates.map(({ name, path, line }) => `${name}（${path}:${line}）`).join('、'),
            fingerprint: finding.fingerprint, index: finding.occurrence.index, total: finding.occurrence.total
        }))),
        changes: gap?.comparison && pack(gap.comparison.changes.map(change => ({
            status: change.status, reason: change.reason && CHANGE_REASON_LABELS[change.reason], ambiguous: change.ambiguous, isCurrent: change.isCurrent,
            severity: change.severity, category: change.category, ruleId: change.ruleId, property: change.property, actual: change.actual,
            path: change.location?.path ?? null, place: formatLocation(change.location)
        }))),
        tokens: pack((inventory.tokens ?? []).map(({ kind, category, property, name, value, inFallback, location }) =>
            ({ kind, category, property, name, value, inFallback, path: location.path, line: location.line }))),
        components: [
            ...(inventory.components ?? []).map(component => ({
                origin: 'local', name: component.name, path: component.location.path, exports: component.exports,
                props: component.props.map(({ name, required }) => required === null ? `${name}（型は未確認）` : required ? name : `${name}?`),
                propsResolved: component.propsResolved, dependencies: component.dependencies,
                similar: similarTo(component.id), usages: component.usages.map(({ location }) => at(location))
            })),
            ...(inventory.externalComponents ?? []).map(component => ({
                origin: 'external', name: component.name, module: component.module, exports: [],
                props: [...new Set(component.usages.flatMap(({ props }) => props))], dependencies: [], similar: [],
                usages: component.usages.map(({ location }) => at(location))
            }))
        ]
    };
}

const figure = (label: string, value: string | number, isMain = false) =>
    `<div${isMain ? ' class="main"' : ''}><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;

function verdictBar(summary: Summary): string {
    const parts = (['pass', 'fail', 'review', 'unknown'] as const).map(verdict => ({ verdict, count: summary[verdict] }));
    const total = parts.reduce((sum, { count }) => sum + count, 0);
    if (total === 0) return '';
    let x = 0;
    const rects = parts.filter(({ count }) => count > 0).map(({ verdict, count }) => {
        const width = count / total * 100;
        const rect = `<rect class="f-${verdict}" x="${x.toFixed(3)}%" width="${width.toFixed(3)}%" height="100%"><title>${VERDICT_LABELS[verdict]} ${count}件</title></rect>`;
        x += width;
        return rect;
    });
    const legend = parts.map(({ verdict, count }) => `<li><span class="badge verdict-${verdict}">${VERDICT_LABELS[verdict]} ${count}件</span></li>`);
    return `<svg class="bar" role="img" aria-label="判定の内訳: ${parts.map(({ verdict, count }) => `${VERDICT_LABELS[verdict]}${count}件`).join('、')}">${rects.join('')}</svg>
<ul class="legend">${legend.join('')}<li><span class="badge verdict-not-applicable">適用外 ${summary.notApplicable}件（比率に含めない）</span></li></ul>`;
}

function overview(discovery: AnalysisResult, gap: GapResult | null): string {
    const { statistics } = discovery;
    const warnings = (gap ?? discovery).warnings;
    const figures = gap
        ? [figure('適合率（適合 ÷ 適合と違反）', formatRate(gap.statistics.complianceRate), true), figure('評価カバレッジ（判定できた割合）', formatRate(gap.statistics.coverage), true),
            figure('違反', gap.statistics.fail, true),
            ...(gap.comparison ? [figure('新規の違反', gap.comparison.statistics.new, true)] : [])]
        : [figure('生の値', statistics.tokens?.literal ?? '未解析', true), figure('変数の参照', statistics.tokens?.reference ?? '未解析', true),
            figure('変数の定義', statistics.tokens?.definition ?? '未解析', true)];
    return `<section id="overview"><h2>概要</h2>
<dl class="figures">${figures.join('')}</dl>
${gap ? verdictBar(gap.statistics) : '<p>このレポートは現状の調査結果です。ルールとの比較はしていないため、適合率はありません。比較するには<code>dslint gap</code>を使います。</p>'}
${warnings.length > 0 ? `<ul class="warnings">${warnings.map(({ message }) => `<li>${escapeHtml(message)}</li>`).join('')}</ul>` : ''}
<dl class="figures">${figure('解析したファイル', statistics.files)}${figure('コンポーネント', statistics.components ?? '未解析')}${figure('解決できない箇所', statistics.unresolved)}${figure('解析の失敗', statistics.failures)}</dl></section>`;
}

function changesSection({ baseline, notices, statistics }: Comparison): string {
    const counts = (['new', 'existing', 'resolved', 'unverified'] as const).map(status => figure(CHANGE_LABELS[status], statistics[status]));
    return listSection('changes', 'ベースラインとの比較', `${escapeHtml(baseline.generatedAt)}時点の違反と比べた結果です。解消は、同じ条件で再評価して見つからなかったものだけです。`,
        { status: '変化', severity: '重要度', category: 'カテゴリ', file: 'ファイル' },
        `<dl class="figures">${counts.join('')}</dl>${notices.length > 0 ? `<ul class="warnings">${notices.map(notice => `<li>${escapeHtml(notice)}</li>`).join('')}</ul>` : ''}`);
}

function rulesSection(gap: GapResult): string {
    const rows = gap.rules.map(({ id, state, severity, evaluation, source, summary }) => {
        const evaluated = summary.pass + summary.fail + summary.review + summary.unknown > 0;
        const method = evaluation?.type === 'deterministic' ? '自動判定' : evaluation ? '人が確認' : '未設定';
        return `<tr><td>${escapeHtml(source.text)}<br><span class="note">${escapeHtml(id ?? '未登録')}・${escapeHtml(gap.registry?.skill?.path ?? 'SKILL.md')}:${source.startLine}</span></td>
<td><span class="badge state">${RULE_STATE_LABELS[state]}</span><br><span class="note">${method}・${severity ? SEVERITY_LABELS[severity] : '重要度未設定'}</span></td>
<td class="n">${state === 'approved' || evaluated ? `適合 ${summary.pass}<br>違反 ${summary.fail}<br>要確認 ${summary.review}<br>評価不能 ${summary.unknown}` : '評価していない'}</td></tr>`;
    });
    return `<section id="rules"><h2>ルールの状況</h2>
${gap.rules.length === 0 ? '<p>登録されたルールはありません。</p>' : `<div class="scroll"><table><thead><tr><th>ルール</th><th>状態</th><th class="n">判定</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`}
<p class="note">承認済みのルールだけを評価しています。</p></section>`;
}

function categoryTable(discovery: AnalysisResult): string {
    const tokens = discovery.inventory.tokens ?? [];
    const rows = Object.entries(CATEGORY_LABELS).map(([category, label]) => {
        const count = (kind: string) => tokens.filter(token => token.category === category && token.kind === kind).length;
        return { label, definition: count('definition'), reference: count('reference'), literal: count('literal') };
    });
    const max = Math.max(1, ...rows.map(({ literal }) => literal));
    return `<div class="scroll"><table><thead><tr><th>カテゴリ</th><th class="n">定義</th><th class="n">参照</th><th class="n">生の値</th><th aria-hidden="true"></th></tr></thead><tbody>${rows.map(row =>
        `<tr><th scope="row">${row.label}</th><td class="n">${row.definition}</td><td class="n">${row.reference}</td><td class="n">${row.literal}</td><td aria-hidden="true"><svg class="bar"><rect class="f-ink" width="${(row.literal / max * 100).toFixed(2)}%" height="100%"/></svg></td></tr>`).join('')}</tbody></table></div>`;
}

function listSection(id: string, title: string, note: string, filters: Record<string, string>, before = ''): string {
    const selects = Object.entries(filters).map(([name, label]) =>
        `<label for="${id}-${name}">${label}<select id="${id}-${name}" name="${name}"><option value="">すべて</option></select></label>`);
    return `<section id="${id}"><h2>${title}</h2><p>${note}</p>${before}
<div class="filters"><label class="search" for="${id}-search">検索<input id="${id}-search" type="search" autocomplete="off"></label>${selects.join('')}</div>
<p class="note" role="status"></p><ul class="rows"></ul><button type="button" class="more" hidden>さらに表示</button></section>`;
}

function limitsSection(discovery: AnalysisResult): string {
    const { failures, unresolved, scope } = discovery;
    const byCode = new Map<string, number>();
    for (const { code } of unresolved) byCode.set(code, (byCode.get(code) ?? 0) + 1);
    const list = (items: string[]) => items.length === 0 ? '<p>ありません。</p>'
        : `<ul>${items.slice(0, 200).map(item => `<li>${item}</li>`).join('')}</ul>${items.length > 200 ? `<p>ほか${items.length - 200}件はJSONで確認できます。</p>` : ''}`;
    return `<section id="limits"><h2>解析できなかった範囲</h2>
<p>ここにある箇所は、適合とも違反とも判断していません。</p>
<h3>読み取りまたは構文解析の失敗（${failures.length}件）</h3>${list(failures.map(({ path, code, detail }) => `<code>${escapeHtml(path)}</code> ${escapeHtml(code)}: ${escapeHtml(detail)}`))}
<h3>静的に解決できない箇所（${unresolved.length}件）</h3>${byCode.size > 0 ? `<p>${[...byCode].map(([code, count]) => `${escapeHtml(code)} ${count}件`).join('、')}</p>` : ''}
${list(unresolved.map(({ code, detail, location }) => `<code>${escapeHtml(`${location.path}:${location.line}`)}</code> ${escapeHtml(code)}: ${escapeHtml(detail)}`))}
<h3>対象の指定</h3><p>対象: ${scope.include.map(item => `<code>${escapeHtml(item)}</code>`).join('、')}<br>除外したファイルとディレクトリ: ${scope.excluded.length}件</p></section>`;
}

/** 外部通信をせず、1ファイルで完結するHTMLを作る */
export function renderHtml(report: Report): string {
    const gap = report.kind === 'gap' ? report : null;
    const discovery = report.kind === 'gap' ? report.discovery : report;
    const title = `${discovery.project.name} ${gap ? 'デザインルール比較' : 'UI資産の調査'}`;
    const sections: [string, string, string][] = [
        ['overview', '概要', overview(discovery, gap)],
        ...(gap ? [
            ...(gap.comparison ? [['changes', '比較', changesSection(gap.comparison)]] : []),
            ['rules', 'ルール', rulesSection(gap)],
            ['gap', '判定', listSection('gap', '判定の一覧', 'コードとルールを比べた結果です。行を開くと根拠を確認できます。',
                { verdict: '判定', severity: '重要度', category: 'カテゴリ', file: 'ファイル', rule: 'ルール' })]
        ] as [string, string, string][] : []),
        ['tokens', 'トークン', listSection('tokens', 'トークン', 'コードから観測した値です。承認済みのデザイントークンという意味ではありません。',
            { kind: '種類', category: 'カテゴリ', file: 'ファイル' }, categoryTable(discovery))],
        ['components', 'コンポーネント', listSection('components', 'コンポーネント', '似ているものは候補の提示です。統合すべきという判断ではありません。',
            { origin: '定義元', file: 'ファイル・パッケージ' })],
        ['limits', '解析の限界', limitsSection(discovery)]
    ];
    // "</script>"や"<!--"で埋め込みが途切れないように、"<"をすべてエスケープする
    const data = JSON.stringify(clientData(discovery, gap)).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="generator" content="dslint">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${hash(STYLE)}; script-src ${hash(CLIENT_SCRIPT)}; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header><h1>${escapeHtml(title)}</h1><p class="meta">${escapeHtml(discovery.generatedAt)}・dslint ${escapeHtml(discovery.tool.version)}・ファイル名やスタイルの値を含みます。共有する前に内容を確認してください。</p></header>
<nav aria-label="目次"><ul>${sections.map(([id, label]) => `<li><a href="#${id}">${label}</a></li>`).join('')}</ul></nav>
<main><noscript><p>一覧の表示と絞り込みにはJavaScriptが必要です。</p></noscript>
${sections.map(([, , html]) => html).join('\n')}</main>
<footer class="note">このファイルは外部と通信しません。</footer>
<script type="application/json" id="report-data">${data}</script>
<script>${CLIENT_SCRIPT}</script>
</body>
</html>
`;
}
