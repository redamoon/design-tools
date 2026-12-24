import { SCHEMA_VERSION, TOOL_NAME } from '../analysis/schema';
import { loadTokensFromJson } from '../adapters/tokensJsonAdapter';
import { compareWithBaseline, loadBaseline } from '../baseline/baseline';
import { discover, DiscoverOptions } from '../discovery/discover';
import { loadRules, RuleOptions } from '../registry/ruleRegistry';
import { evaluateRule } from './evaluate';
import { GapResult, gapResultSchema, summarize } from './schema';

/** 現状（コード）と、承認済みのルールを比較する。読み取り専用で、外部通信もしない */
export async function analyzeGap(options: DiscoverOptions & RuleOptions & { baseline?: string; tokens?: string }): Promise<GapResult> {
    const baseline = options.baseline === undefined ? null : await loadBaseline(options.baseline);
    const externalTokens = options.tokens === undefined ? [] : await loadTokensFromJson(options.tokens).catch(error => {
        throw new Error(`トークンファイルを読み取れません: ${options.tokens}`, { cause: error });
    });
    const loaded = await loadRules(options);
    const discovery = await discover(options);

    const evaluated = loaded.rules.map(resolved => ({ resolved, findings: evaluateRule(resolved, discovery, externalTokens) }));
    const findings = evaluated.flatMap(rule => rule.findings);
    const statistics = summarize(findings);

    const countOf = (...states: string[]) => loaded.rules.filter(({ state }) => states.includes(state)).length;
    const warnings: GapResult['warnings'] = [];
    if (loaded.rules.length === 0) warnings.push({ code: 'no-rules', message: 'ルールがないため、比較していません。dslint rules extractでSKILL.mdからルールを登録してください。' });
    const unapproved = countOf('draft', 'unregistered');
    if (unapproved > 0) warnings.push({ code: 'unapproved-rules', message: `未承認のルールが${unapproved}件あり、評価していません。` });
    const changed = countOf('needs-review', 'missing');
    if (changed > 0) warnings.push({ code: 'changed-rules', message: `再確認が必要なルールが${changed}件あります。dslint rules checkで確認してください。` });
    if (statistics.complianceRate === null) warnings.push({ code: 'no-compliance-rate', message: '自動判定できた箇所がないため、適合率は算出できません。' });
    warnings.push(...discovery.warnings);

    const result: Omit<GapResult, 'comparison'> = {
        schemaVersion: SCHEMA_VERSION,
        kind: 'gap',
        tool: { name: TOOL_NAME, version: options.toolVersion },
        generatedAt: discovery.generatedAt,
        discovery,
        registry: loaded.registry && {
            path: loaded.rulesPath,
            skill: loaded.skill && { path: loaded.skillPath, name: loaded.skill.name, version: loaded.skill.version, hash: loaded.skill.hash }
        },
        rules: evaluated.map(({ resolved: { state, rule, current }, findings: ruleFindings }) => ({
            id: rule?.id ?? null,
            state,
            severity: rule?.severity ?? null,
            evaluation: rule?.evaluation ?? null,
            appliesTo: rule?.appliesTo ?? null,
            source: current ?? rule!.source,
            summary: summarize(ruleFindings)
        })),
        findings,
        warnings,
        statistics
    };
    return gapResultSchema.parse({ ...result, comparison: baseline && compareWithBaseline(result, baseline) });
}
