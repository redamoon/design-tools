import fs from 'fs/promises';
import picomatch from 'picomatch';
import { z } from 'zod';
import { SCHEMA_VERSION } from '../analysis/schema';
import type { Change, Comparison, GapResult } from '../gap/schema';
import { Baseline, baselineSchema } from './schema';

export function createBaseline(gap: GapResult): Baseline {
    return baselineSchema.parse({
        schemaVersion: gap.schemaVersion,
        kind: 'baseline',
        tool: gap.tool,
        generatedAt: gap.generatedAt,
        scope: gap.discovery.scope,
        failures: gap.discovery.failures.map(({ path }) => path),
        rules: gap.rules.map(rule => ({ ...rule, hash: rule.source.hash })),
        findings: gap.findings.filter(({ verdict }) => verdict === 'fail' || verdict === 'unknown')
    });
}

export async function loadBaseline(file: string): Promise<Baseline> {
    let json: { kind?: unknown; schemaVersion?: unknown } | null;
    try {
        json = JSON.parse(await fs.readFile(file, 'utf-8'));
    } catch (error) {
        const reason = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ベースラインが見つかりません' : 'ベースラインをJSONとして読み取れません';
        throw new Error(`${reason}: ${file}`, { cause: error });
    }
    if (json?.kind !== 'baseline' || json.schemaVersion !== SCHEMA_VERSION) {
        throw new Error(`対応しているベースラインではありません。dslint baselineで作成してください: ${file}`);
    }
    const result = baselineSchema.safeParse(json);
    if (!result.success) throw new Error(`${file} の内容が正しくありません:\n${z.prettifyError(result.error)}`);
    return result.data;
}

type Scope = Pick<Baseline, 'scope' | 'failures'>;

/** そのファイルが存在すれば、必ず解析できていた条件かどうか */
function createCoverage({ scope, failures }: Scope): (path: string) => boolean {
    const included = picomatch(scope.include, { dot: true });
    const excluded = scope.exclude.length > 0 ? picomatch(scope.exclude, { dot: true }) : () => false;
    return path => included(path) && !excluded(path)
        && !failures.some(failed => failed === '.' || failed === path || path.startsWith(`${failed}/`));
}

const groupBy = <T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> => {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const key = keyOf(item);
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return groups;
};

/**
 * 違反をベースラインと比べる。
 * 解消（resolved）は、同じ条件で再評価して見つからなかった場合だけにする。
 * 条件が変わって比べられないものは、新規とも解消とも扱わずunverifiedにする。
 */
export function compareWithBaseline(gap: Omit<GapResult, 'comparison'>, baseline: Baseline): Comparison {
    const current: Scope = { scope: gap.discovery.scope, failures: gap.discovery.failures.map(({ path }) => path) };
    const coveredNow = createCoverage(current);
    const coveredBefore = createCoverage(baseline);

    const ruleKey = (rule: Pick<Baseline['rules'][number], 'state' | 'evaluation' | 'appliesTo' | 'hash'>) =>
        JSON.stringify([rule.state, rule.hash, rule.evaluation, rule.appliesTo]);
    const rulesBefore = new Map(baseline.rules.map(rule => [rule.id, ruleKey(rule)]));
    const rulesNow = new Map(gap.rules.map(rule => [rule.id, ruleKey({ ...rule, hash: rule.source.hash })]));
    const isSameRule = (id: string) => rulesNow.has(id) && rulesNow.get(id) === rulesBefore.get(id);

    type Item = Baseline['findings'][number];
    const placeOf = ({ ruleId, location }: Item) => JSON.stringify([ruleId, location?.path]);
    const countUnknown = (findings: Item[]) => {
        const groups = groupBy(findings.filter(({ verdict }) => verdict === 'unknown'), placeOf);
        return (item: Item) => groups.get(placeOf(item))?.length ?? 0;
    };
    const unknownBefore = countUnknown(baseline.findings);
    const unknownNow = countUnknown(gap.findings);

    const before = groupBy(baseline.findings.filter(({ verdict }) => verdict === 'fail'), ({ fingerprint }) => fingerprint);
    const now = groupBy(gap.findings.filter(({ verdict }) => verdict === 'fail'), ({ fingerprint }) => fingerprint);
    const changes: Change[] = [];
    const add = (item: Item, status: Change['status'], reason: Change['reason'], isCurrent: boolean, ambiguous: boolean) => {
        const { fingerprint, ruleId, severity, category, property, actual, location } = item;
        changes.push({ status, reason, isCurrent, ambiguous, fingerprint, ruleId, severity, category, property, actual, location });
    };

    for (const fingerprint of new Set([...now.keys(), ...before.keys()])) {
        const items = now.get(fingerprint) ?? [];
        const previous = before.get(fingerprint) ?? [];
        // 同じ内容が複数あり件数が変わった場合、どれが増減したかは特定できない
        const ambiguous = items.length !== previous.length && Math.max(items.length, previous.length) > 1;
        items.forEach((item, i) => {
            if (i < previous.length) return add(item, 'existing', null, true, ambiguous);
            if (!isSameRule(item.ruleId)) return add(item, 'unverified', 'rule-changed', true, ambiguous);
            if (!coveredBefore(item.location!.path)) return add(item, 'unverified', 'not-in-baseline', true, ambiguous);
            add(item, 'new', null, true, ambiguous);
        });
        previous.slice(items.length).forEach(item => {
            if (!isSameRule(item.ruleId)) return add(item, 'unverified', 'rule-changed', false, ambiguous);
            if (!coveredNow(item.location!.path)) return add(item, 'unverified', 'not-analyzed', false, ambiguous);
            // 生の値が動的な書き方に変わっただけの可能性がある
            if (unknownNow(item) > unknownBefore(item)) return add(item, 'unverified', 'became-unknown', false, ambiguous);
            add(item, 'resolved', null, false, ambiguous);
        });
    }

    const notices: string[] = [];
    if (JSON.stringify([baseline.scope.include, baseline.scope.exclude]) !== JSON.stringify([current.scope.include, current.scope.exclude])) {
        notices.push('ベースラインと対象範囲の指定が異なります。範囲外の違反は比較不能にしています。');
    }
    const changedRules = [...new Set([...rulesBefore.keys(), ...rulesNow.keys()])].filter(id => id !== null && !isSameRule(id));
    if (changedRules.length > 0) notices.push(`ベースラインから変わったルールがあります: ${changedRules.join('、')}`);
    if (baseline.tool.version !== gap.tool.version) {
        notices.push(`dslintのバージョンが異なります（${baseline.tool.version} → ${gap.tool.version}）。検出方法の違いが差分に含まれる可能性があります。`);
    }

    const count = (status: Change['status']) => changes.filter(change => change.status === status).length;
    return {
        baseline: { generatedAt: baseline.generatedAt, toolVersion: baseline.tool.version },
        notices,
        newFailures: current.failures.filter(path => !baseline.failures.includes(path)),
        changes,
        statistics: { new: count('new'), existing: count('existing'), resolved: count('resolved'), unverified: count('unverified') }
    };
}
