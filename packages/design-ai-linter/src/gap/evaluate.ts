import { createHash } from 'crypto';
import picomatch from 'picomatch';
import { AnalysisResult, TokenObservation } from '../analysis/schema';
import { categoryOf, categoryOfDefinition } from '../discovery/scanners/cssValue';
import { ResolvedRule } from '../registry/ruleRegistry';
import { Rule } from '../registry/schema';
import type { Token } from '../types';
import { Finding } from './schema';

type Draft = Omit<Finding, 'fingerprint' | 'occurrence' | 'ruleId' | 'severity' | 'expected'> & { identity: unknown[] };

/** スタイルの値を見落としている可能性がある未解析。importやコンポーネントの未解決は値の判定に影響しない */
const STYLE_CODES = new Set(['dynamic-class', 'dynamic-style', 'dynamic-value', 'utility-class', 'css-in-js', 'sass-mixin', 'unsupported-function', 'unsupported-language']);
const isVariable = (property: string | null | undefined) => /^(--|\$)/.test(property ?? '');

function normalizeValue(value: string): string {
    const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
    return /^#[0-9a-f]{3,4}$/.test(text) ? `#${[...text.slice(1)].map(c => c + c).join('')}` : text;
}

/** Figmaなどから書き出したトークンを、値で引けるようにする。用途を判断できないものは使わない */
function externalCandidates(tokens: Token[]): Map<string, Finding['candidates']> {
    const byValue = new Map<string, Finding['candidates']>();
    for (const { name, rawValue } of tokens) {
        if (typeof rawValue !== 'string' && typeof rawValue !== 'number') continue;
        const value = typeof rawValue === 'number' ? `${rawValue}px` : rawValue;
        const category = categoryOfDefinition(name.replace(/\./g, '-'), value);
        if (category === 'other') continue;
        const key = `${category} ${normalizeValue(value)}`;
        byValue.set(key, [...(byValue.get(key) ?? []), { name, path: null, line: null }]);
    }
    return byValue;
}

function evaluateTokens(categories: string[], discovery: AnalysisResult, externalTokens: Token[]): Draft[] {
    const tokens = discovery.inventory.tokens ?? [];
    const drafts: Draft[] = [];
    const defined = new Set<string>();
    const definitionsByValue = externalCandidates(externalTokens);
    for (const token of tokens) {
        if (token.kind !== 'definition') continue;
        defined.add(token.name!);
        const key = `${token.category} ${normalizeValue(token.value!)}`;
        const candidates = definitionsByValue.get(key) ?? [];
        if (!candidates.some(candidate => candidate.name === token.name)) {
            definitionsByValue.set(key, [...candidates, { name: token.name!, path: token.location.path, line: token.location.line }]);
        }
    }

    const judge = (token: TokenObservation): Pick<Draft, 'verdict' | 'reason' | 'detail'> => {
        if (token.kind === 'definition' || isVariable(token.property)) return { verdict: 'not-applicable', reason: 'definition', detail: '変数の定義' };
        if (token.kind === 'reference') {
            return defined.has(token.name!)
                ? { verdict: 'pass', reason: 'token-reference', detail: '変数を参照している。変数がデザイントークンとして承認済みかは確認していない' }
                : { verdict: 'unknown', reason: 'undefined-variable', detail: '変数の定義が解析範囲に見つからない' };
        }
        return token.inFallback
            ? { verdict: 'review', reason: 'fallback-value', detail: '変数の代替値に生の値を使っている' }
            : { verdict: 'fail', reason: 'hardcoded-value', detail: '生の値を直接書いている' };
    };
    for (const token of tokens) {
        if (!categories.includes(token.category)) continue;
        drafts.push({
            ...judge(token),
            category: token.category,
            property: token.property,
            actual: token.kind === 'definition' ? `${token.name}: ${token.value}` : token.value ?? token.name,
            candidates: token.kind === 'literal' ? definitionsByValue.get(`${token.category} ${normalizeValue(token.value!)}`) ?? [] : [],
            location: token.location,
            identity: [token.kind, token.category, token.property, token.name, token.value, token.inFallback]
        });
    }

    for (const { code, detail, property, location } of discovery.unresolved) {
        if (!STYLE_CODES.has(code) || isVariable(property)) continue;
        const category = property === undefined ? null : categoryOf(property);
        if (category !== null && !categories.includes(category)) continue;
        drafts.push({
            verdict: 'unknown', reason: 'unresolved', category, property: property ?? null,
            actual: null, detail: `${code}: ${detail}`, candidates: [], location, identity: [code, detail]
        });
    }
    for (const { path, code, detail } of discovery.failures) {
        drafts.push({
            verdict: 'unknown', reason: 'analysis-failure', category: null, property: null,
            actual: null, detail: `${code}: ${detail}`, candidates: [], location: { path, line: null, column: null }, identity: [code]
        });
    }
    return drafts;
}

const wholeRule = (verdict: Draft['verdict'], reason: Draft['reason'], detail: string): Draft =>
    ({ verdict, reason, category: null, property: null, actual: null, detail, candidates: [], location: null, identity: [reason] });

/** appliesToに含まれないファイルの指摘を適用外にする */
function applyScope(rule: Rule, drafts: Draft[]): Draft[] {
    const { include, exclude } = rule.appliesTo;
    const included = include.length > 0 ? picomatch(include) : () => true;
    const excluded = exclude.length > 0 ? picomatch(exclude) : () => false;
    return drafts.map(draft => {
        const path = draft.location?.path;
        // 読み取れなかったディレクトリは、中に対象のファイルがないとは言い切れない
        if (!path || draft.reason === 'analysis-failure' && !excluded(path) || included(path) && !excluded(path)) return draft;
        return { ...draft, verdict: 'not-applicable', reason: 'out-of-scope', detail: 'ルールの適用対象外のファイル' };
    });
}

/** 1つのルールを評価する。承認されていないルールは評価しない */
export function evaluateRule({ state, rule, enforceable }: ResolvedRule, discovery: AnalysisResult, externalTokens: Token[] = []): Finding[] {
    if (!rule) return [];
    let drafts: Draft[] = [];
    if (state === 'needs-review' || (state === 'missing' && ['approved', 'needs-review'].includes(rule.status))) {
        drafts = [wholeRule('unknown', 'rule-changed', state === 'missing' ? '承認したルールの文章がSKILL.mdに見つからない' : '承認後にルールの文章が変わったため、再確認が必要')];
    } else if (state === 'approved') {
        drafts = enforceable && rule.evaluation.type === 'deterministic'
            ? applyScope(rule, evaluateTokens(rule.evaluation.categories, discovery, externalTokens))
            : [wholeRule('review', 'manual-review', '自動では判定できないため、人の確認が必要')];
    }

    const fingerprints = drafts.map(({ identity, location }) =>
        createHash('sha256').update(JSON.stringify([rule.id, location?.path ?? null, ...identity])).digest('hex').slice(0, 16));
    const totals = new Map<string, number>();
    for (const fingerprint of fingerprints) totals.set(fingerprint, (totals.get(fingerprint) ?? 0) + 1);
    const seen = new Map<string, number>();
    return drafts.map(({ identity: _identity, ...draft }, i) => {
        const fingerprint = fingerprints[i];
        const index = (seen.get(fingerprint) ?? 0) + 1;
        seen.set(fingerprint, index);
        return { fingerprint, occurrence: { index, total: totals.get(fingerprint)! }, ruleId: rule.id, severity: rule.severity, expected: rule.source.text, ...draft };
    });
}
