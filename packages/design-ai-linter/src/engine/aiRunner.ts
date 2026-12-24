import { AIRule, CodeFile, Diagnostic, LintContext, Token } from "../types";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { Provider, ProviderName, resolveProvider } from "./providers";
import { classifyError, REASON_LABELS, UnevaluatedRule } from "./ruleStatus";

// Load .env from project root if not already loaded
// This ensures env vars are available even when imported from different directories
if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
    // Try to find project root (where pnpm-workspace.yaml exists)
    let currentDir = __dirname;
    const root = path.parse(currentDir).root;
    
    while (currentDir !== root) {
        const pnpmWorkspacePath = path.join(currentDir, 'pnpm-workspace.yaml');
        if (fs.existsSync(pnpmWorkspacePath)) {
            const envPath = path.join(currentDir, '.env');
            if (fs.existsSync(envPath)) {
                dotenv.config({ path: envPath });
            }
            break;
        }
        currentDir = path.dirname(currentDir);
    }
}

const JSON_SYSTEM = 'You are an expert Design AI Linter. Output JSON only.';
const TEXT_SYSTEM = 'You are an expert Design AI Linter. Provide helpful and detailed responses.';

type Issue = Partial<Omit<Diagnostic, 'ruleId' | 'severity'>>;
type RuleResult = { issues: Issue[]; isPartial: boolean };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 評価できなかったルールを区別しない。区別が必要ならevaluateAIRulesを使う */
export async function runAIRules(...args: Parameters<typeof evaluateAIRules>): Promise<Diagnostic[]> {
    return (await evaluateAIRules(...args)).diagnostics;
}

export async function evaluateAIRules(
    tokens: Token[],
    rules: AIRule[],
    apiKey?: string,
    provider: ProviderName = 'openai',
    codeFiles?: CodeFile[],
    modelName?: string
): Promise<{ diagnostics: Diagnostic[]; unevaluated: UnevaluatedRule[] }> {
    const diagnostics: Diagnostic[] = [];
    const unevaluated: UnevaluatedRule[] = [];
    const resolved = resolveProvider({ apiKey, provider, model: modelName });
    if (!resolved) {
        console.warn("⚠️  AIルールをスキップします: OPENAI_API_KEYまたはGEMINI_API_KEYが設定されていません。");
        return { diagnostics, unevaluated: rules.map(({ id }) => ({ ruleId: id, status: 'skipped', reason: 'no-api-key' })) };
    }
    console.log(`🤖 AIプロバイダーを使用: ${resolved.provider.name.toUpperCase()}（モデル: ${resolved.model}）`);

    const context: LintContext = { tokens, codeFiles };
    for (const rule of rules) {
        try {
            console.log(`AIルールを実行中: ${rule.id}...`);
            const { issues, isPartial } = await evaluateRule(rule, context, resolved.provider, resolved.model);
            diagnostics.push(...issues.map(issue => toDiagnostic(rule, issue)));
            if (isPartial) unevaluated.push({ ruleId: rule.id, status: 'partial', reason: 'invalid-response' });
        } catch (error: unknown) {
            const reason = classifyError(error);
            console.error(`❌ AIルール ${rule.id} を評価できませんでした（${REASON_LABELS[reason]}）:`, messageOf(error));
            unevaluated.push({ ruleId: rule.id, status: 'failed', reason });
        }
    }
    return { diagnostics, unevaluated };
}

async function evaluateRule(rule: AIRule, context: LintContext, provider: Provider, model: string): Promise<RuleResult> {
    let answer: unknown = JSON.parse(await provider.complete({ model, system: JSON_SYSTEM, prompt: rule.prompt(context), json: true }));
    // issuesの配列だけを返すモデルがある
    if (Array.isArray(answer)) {
        console.warn(`⚠️  AIが配列を返しました。オブジェクト形式に変換します。`);
        answer = { issues: answer };
    }

    const parsed = rule.schema.safeParse(answer);
    if (parsed.success) {
        if (!Array.isArray(parsed.data?.issues)) throw new SyntaxError('応答にissuesがありません');
        return { issues: parsed.data.issues, isPartial: false };
    }
    const issues = (answer as { issues?: unknown } | null)?.issues;
    if (!Array.isArray(issues) || issues.some(issue => typeof issue !== 'object' || issue === null)) throw parsed.error;
    console.warn(`⚠️  スキーマバリデーションエラー: ${parsed.error.message}`);
    console.warn(`   レスポンスのissues配列を使用します。`);
    return { issues, isPartial: true };
}

function toDiagnostic(rule: AIRule, issue: Issue): Diagnostic {
    return {
        ruleId: rule.id,
        severity: rule.severity,
        message: issue.problem || issue.message || '',
        tokenName: issue.tokenName,
        suggestion: issue.suggestion,
        file: issue.file,
        line: issue.line !== undefined ? issue.line : null,
        problem: issue.problem,
        reason: issue.reason,
        suggestedToken: issue.suggestedToken,
        fixedCode: issue.fixedCode,
        impact: issue.impact
    };
}

export async function runCustomPrompt(
    promptText: string,
    tokens: Token[],
    apiKey?: string,
    provider: ProviderName = 'openai',
    outputJson: boolean = false,
    modelName?: string
): Promise<string> {
    const resolved = resolveProvider({ apiKey, provider, model: modelName });
    if (!resolved) throw new Error("OPENAI_API_KEYまたはGEMINI_API_KEYが設定されていません。");
    console.log(`🤖 AIプロバイダーを使用: ${resolved.provider.name.toUpperCase()}（モデル: ${resolved.model}）`);

    const tokensContext = JSON.stringify(tokens.map(({ name, type, rawValue }) => ({ name, type, value: rawValue })), null, 2);
    const prompt = promptText.includes('{{TOKENS}}')
        ? promptText.replace('{{TOKENS}}', () => tokensContext)
        : `${promptText}\n\nTokens:\n${tokensContext}`;
    return resolved.provider.complete({ model: resolved.model, system: outputJson ? JSON_SYSTEM : TEXT_SYSTEM, prompt, json: outputJson });
}
