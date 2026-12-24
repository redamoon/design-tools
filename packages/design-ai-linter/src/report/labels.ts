import type { Change, Finding, GapResult, Verdict } from '../gap/schema';

export const VERDICT_LABELS: Record<Verdict, string> = {
    fail: '違反', review: '要確認', unknown: '評価不能', pass: '適合', 'not-applicable': '適用外'
};
export const SEVERITY_LABELS = { error: 'エラー', warning: '警告', info: '情報' } as const;
export const CATEGORY_LABELS: Record<string, string> = {
    color: '色', spacing: '余白', typography: '文字', radius: '角丸', shadow: '影', other: 'その他'
};
export const RULE_STATE_LABELS: Record<GapResult['rules'][number]['state'], string> = {
    approved: '承認済み', draft: '未承認', rejected: '不採用', 'needs-review': '要再確認', missing: '元の文章なし', unregistered: '未登録'
};
export const CHANGE_LABELS: Record<Change['status'], string> = { new: '新規', unverified: '比較不能', existing: '既存', resolved: '解消' };
export const CHANGE_REASON_LABELS: Record<NonNullable<Change['reason']>, string> = {
    'rule-changed': 'ルールが変わったため',
    'not-in-baseline': 'ベースラインの作成時に解析していないファイルのため',
    'not-analyzed': '今回は解析していないファイルのため',
    'became-unknown': '同じファイルに評価できない箇所が増えたため'
};
export const KIND_LABELS = { definition: '定義', reference: '参照', literal: '生の値' } as const;

/** 100%未満の値を100%に見せないため、切り捨てる */
export const formatRate = (rate: number | null) => rate === null ? '算出不可' : `${(Math.floor(rate * 1000) / 10).toFixed(1)}%`;

export const formatCandidate = ({ name, path, line }: Finding['candidates'][number]) => `${name}（${path === null ? 'トークンファイル' : `${path}:${line}`}）`;

export function formatLocation(location: Finding['location']): string {
    if (!location) return 'ルール全体';
    return location.line === null ? location.path : `${location.path}:${location.line}`;
}
