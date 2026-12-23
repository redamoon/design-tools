import fs from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import { REGISTRY_VERSION, Rule, RuleRegistry, ruleRegistrySchema, RuleSource } from './schema';
import { ParsedSkill, parseSkill } from './skillParser';

export const DEFAULT_SKILL_PATH = 'skills/design-system/SKILL.md';
export const DEFAULT_RULES_PATH = 'skills/design-system/rules.json';

/**
 * approved: 承認済みで、承認時から文章が変わっていない
 * draft / rejected: 未承認 / 不採用
 * needs-review: 承認または不採用にした後で文章が変わった
 * missing: SKILL.mdに元の文章がない
 * unregistered: SKILL.mdにあるが、rules.jsonに登録されていない
 */
export type RuleState = 'approved' | 'draft' | 'rejected' | 'needs-review' | 'missing' | 'unregistered';

export type ResolvedRule = {
    state: RuleState;
    /** unregisteredではnull */
    rule: Rule | null;
    /** 現在のSKILL.mdでの位置と文章。missingではnull */
    current: RuleSource | null;
    textChanged: boolean;
    /** 違反の自動判定に使ってよいか */
    enforceable: boolean;
};

export type LoadedRules = {
    skillPath: string;
    rulesPath: string;
    registry: RuleRegistry | null;
    skill: ParsedSkill | null;
    rules: ResolvedRule[];
};

export type RuleOptions = { project: string; skill?: string; rules?: string };

/** 2文字ずつに分けた一致率（0〜1） */
function similarity(a: string, b: string): number {
    const pairs = (text: string) => new Set(Array.from({ length: Math.max(text.length - 1, 1) }, (_, i) => text.slice(i, i + 2)));
    const [left, right] = [pairs(a), pairs(b)];
    return (2 * [...left].filter(pair => right.has(pair)).length) / (left.size + right.size);
}

/** 登録済みのルールと現在の文章を対応付ける。完全一致を優先し、残りは似ているものから組にする */
function matchSources(rules: Rule[], sources: RuleSource[]): Map<Rule, RuleSource> {
    const matched = new Map<Rule, RuleSource>();
    const rest = new Set(sources);
    const pair = (rule: Rule, source: RuleSource) => {
        matched.set(rule, source);
        rest.delete(source);
    };
    for (const rule of rules) {
        const same = [...rest].find(source => source.hash === rule.source.hash);
        if (same) pair(rule, same);
    }
    const candidates = rules.filter(rule => !matched.has(rule))
        .flatMap(rule => [...rest].map(source => ({ rule, source, score: similarity(rule.source.text, source.text) })))
        .filter(({ score }) => score >= 0.5)
        .sort((a, b) => b.score - a.score);
    for (const { rule, source } of candidates) {
        if (!matched.has(rule) && rest.has(source)) pair(rule, source);
    }
    return matched;
}

export function resolveRules(registry: RuleRegistry | null, skill: ParsedSkill | null): ResolvedRule[] {
    const rules = registry?.rules ?? [];
    const sources = skill?.rules ?? [];
    const matched = matchSources(rules, sources);
    const resolved = rules.map((rule): ResolvedRule => {
        const current = matched.get(rule) ?? null;
        const textChanged = current !== null && current.hash !== rule.source.hash;
        const state = !current ? 'missing' : textChanged && rule.status !== 'draft' ? 'needs-review' : rule.status;
        return { state, rule, current, textChanged, enforceable: state === 'approved' && rule.evaluation.type === 'deterministic' };
    });
    const registered = new Set(matched.values());
    for (const current of sources) {
        if (!registered.has(current)) resolved.push({ state: 'unregistered', rule: null, current, textChanged: false, enforceable: false });
    }
    return resolved;
}

const CATEGORY_WORDS = {
    color: /色|カラー|colou?r/i,
    spacing: /スペーシング|余白|spacing/i,
    typography: /タイポ|フォント|文字(?!列)|typograph|font/i,
    radius: /角丸|radius|radii/i,
    shadow: /影(?!響)|シャドウ|shadow/i
};

/** 文章に書かれている範囲だけで判定方式の案を作る。対象が書かれていなければreviewにする */
function proposeEvaluation(text: string): Rule['evaluation'] {
    const prohibitsHardcoding = /ハードコード.{0,8}(しない|禁止|避け|せず)|(do not|don't|never|avoid|no)\b.{0,20}hard-?cod/i.test(text);
    const categories = (Object.keys(CATEGORY_WORDS) as (keyof typeof CATEGORY_WORDS)[]).filter(key => CATEGORY_WORDS[key].test(text));
    return prohibitsHardcoding && categories.length > 0
        ? { type: 'deterministic', check: 'no-hardcoded-token', categories }
        : { type: 'review' };
}

function createDraft(source: RuleSource, usedIds: Set<string>): Rule {
    const base = `skill-${source.hash.slice('sha256:'.length, 'sha256:'.length + 8)}`;
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    const isMandatory = source.section.some(heading => /non-negotiable|\bmust\b|必須|禁止/i.test(heading));
    return {
        id,
        status: 'draft',
        severity: isMandatory ? 'error' : null,
        appliesTo: { include: [], exclude: [] },
        evaluation: proposeEvaluation(source.text),
        source
    };
}

/** SKILL.mdの内容を反映する。新しいルールは必ずdraftになり、人が決めた項目は変えない */
export function updateRegistry(registry: RuleRegistry | null, skill: ParsedSkill, skillPath: string): RuleRegistry {
    const resolved = resolveRules(registry, skill);
    const usedIds = new Set(registry?.rules.map(rule => rule.id));
    return ruleRegistrySchema.parse({
        schemaVersion: REGISTRY_VERSION,
        kind: 'rule-registry',
        skill: { path: skillPath, name: skill.name, version: skill.version, hash: skill.hash },
        rules: resolved.map(({ state, rule, current }) => {
            if (!rule) return createDraft(current!, usedIds);
            return current ? { ...rule, status: state, source: current } : rule;
        })
    });
}

/** プロジェクト内の実際のパスを返す。シンボリックリンクで外に出るものは拒否する */
async function resolveInside(project: string, file: string, extension: string): Promise<{ absolute: string; relative: string }> {
    const root = await fs.realpath(project).catch(error => {
        throw new Error(`プロジェクトが見つかりません: ${project}`, { cause: error });
    });
    const isInside = (target: string) => {
        const relative = path.relative(root, target);
        return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    };
    const absolute = path.resolve(root, file);
    if (path.extname(absolute).toLowerCase() !== extension) throw new Error(`${extension}ファイルを指定してください: ${file}`);

    let existing = absolute;
    let real: string | null = null;
    while (real === null && isInside(existing)) {
        real = await fs.realpath(existing).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
        });
        existing = path.dirname(existing);
    }
    if (real === null || !isInside(real)) throw new Error(`プロジェクトの外のファイルは指定できません: ${file}`);
    return { absolute, relative: path.relative(root, absolute).split(path.sep).join('/') };
}

async function readOptional(file: string): Promise<string | null> {
    return fs.readFile(file, 'utf-8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
}

function parseRegistry(content: string, file: string): RuleRegistry {
    let json: unknown;
    try {
        json = JSON.parse(content);
    } catch (error) {
        throw new Error(`${file} をJSONとして読み取れません: ${(error as Error).message}`, { cause: error });
    }
    const result = ruleRegistrySchema.safeParse(json);
    if (!result.success) throw new Error(`${file} の内容が正しくありません:\n${z.prettifyError(result.error)}`);
    return result.data;
}

/** rules.jsonとSKILL.mdを読み、現在の状態を求める。どちらもなければ空の結果を返す */
export async function loadRules(options: RuleOptions): Promise<LoadedRules> {
    const rulesFile = await resolveInside(options.project, options.rules ?? DEFAULT_RULES_PATH, '.json');
    const registryContent = await readOptional(rulesFile.absolute);
    const registry = registryContent === null ? null : parseRegistry(registryContent, rulesFile.relative);

    const skillFile = await resolveInside(options.project, options.skill ?? registry?.skill.path ?? DEFAULT_SKILL_PATH, '.md');
    const skillContent = await readOptional(skillFile.absolute);
    const skill = skillContent === null ? null : parseSkill(skillContent);

    return { skillPath: skillFile.relative, rulesPath: rulesFile.relative, registry, skill, rules: resolveRules(registry, skill) };
}

/** SKILL.mdの内容をrules.jsonに反映する。変更がなければ書き込まない */
export async function extractRules(options: RuleOptions): Promise<LoadedRules & { written: boolean }> {
    const before = await loadRules(options);
    if (!before.skill) throw new Error(`SKILL.mdが見つかりません: ${before.skillPath}`);
    if (before.skill.rules.length === 0 && !before.registry) {
        throw new Error(`${before.skillPath} からルールを読み取れませんでした。「Rules」や「ルール」を含む見出しの下に、箇条書きで記載してください。`);
    }
    const registry = updateRegistry(before.registry, before.skill, before.skillPath);
    const written = JSON.stringify(registry) !== JSON.stringify(before.registry);
    if (written) {
        const { absolute } = await resolveInside(options.project, before.rulesPath, '.json');
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, JSON.stringify(registry, null, 2) + '\n', 'utf-8');
    }
    return { ...before, registry, rules: resolveRules(registry, before.skill), written };
}
