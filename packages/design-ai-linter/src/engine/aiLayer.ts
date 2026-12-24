import { CodeFile, Diagnostic, Token } from '../types';
import type { UnevaluatedRule } from './ruleStatus';

type Options = { candidates: Token[]; codeFiles?: CodeFile[]; customRules?: unknown; model?: string };

/** lintとfixに共通のAIルールの実行。評価できなかったルールも返す */
export async function runAILayer({ candidates, codeFiles, customRules, model }: Options): Promise<{ diagnostics: Diagnostic[]; unevaluated: UnevaluatedRule[] }> {
    const { semanticNamingRule } = await import('../rules/ai/semantic-naming');
    const { spacingConsistencyRule } = await import('../rules/ai/spacing-consistency');
    const { designComplexityRule } = await import('../rules/ai/design-complexity');
    const rules = [semanticNamingRule, spacingConsistencyRule, designComplexityRule];
    const customConfig = Array.isArray(customRules) ? customRules : [];
    const customIds = customConfig.map(config => String(config?.id));

    const skip = (reason: UnevaluatedRule['reason']) => ({
        diagnostics: [],
        unevaluated: [...rules.map(({ id }) => id), ...customIds].map(ruleId => ({ ruleId, status: 'skipped' as const, reason }))
    });
    if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
        console.log('ℹ️  AIルールをスキップします（OPENAI_API_KEYまたはGEMINI_API_KEYが見つかりません）');
        return skip('no-api-key');
    }
    if (candidates.length === 0) {
        console.log('ℹ️  AI分析の候補がありません。');
        return skip('no-candidates');
    }

    console.log(`🤖 Running AI Rules on ${candidates.length} candidates...`);
    const { evaluateAIRules } = await import('./aiRunner');
    const loadedIds = new Set<string>();
    if (customConfig.length > 0) {
        try {
            const { loadCustomRules } = await import('./customRuleLoader');
            const loaded = await loadCustomRules(customConfig, process.cwd());
            if (loaded.length > 0) {
                console.log(`✅ ${loaded.length}個のカスタムルールを読み込みました`);
                rules.push(...loaded);
                loaded.forEach(({ id }) => loadedIds.add(id));
            }
        } catch (error: unknown) {
            console.warn(`⚠️  カスタムルールの読み込み中にエラーが発生しました: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    const { diagnostics, unevaluated } = await evaluateAIRules(candidates, rules, undefined, 'openai', codeFiles, model);
    const notLoaded = customIds.filter(id => !loadedIds.has(id)).map(ruleId => ({ ruleId, status: 'failed' as const, reason: 'load-error' as const }));
    return { diagnostics, unevaluated: [...unevaluated, ...notLoaded] };
}
