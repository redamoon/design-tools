import type { GapResult } from './schema';

export type Gate = { status: 'passed' | 'failed' | 'undetermined'; reasons: string[] };

/** 新規の違反がないことを確認できた場合だけpassedにする。既存の違反だけでは失敗させない */
export function evaluateGate({ comparison, rules, findings }: GapResult): Gate {
    if (!comparison) return { status: 'undetermined', reasons: ['ベースラインと比較していません'] };
    const { changes, statistics } = comparison;
    if (statistics.new > 0) return { status: 'failed', reasons: [`新規の違反が${statistics.new}件あります`] };

    const reasons: string[] = [];
    if (!rules.some(({ state, evaluation }) => state === 'approved' && evaluation?.type === 'deterministic')) {
        reasons.push('自動判定できる承認済みのルールがありません');
    }
    const changedRules = findings.filter(({ reason }) => reason === 'rule-changed').length;
    if (changedRules > 0) reasons.push(`承認後に変わり、再確認が必要なルールが${changedRules}件あります`);
    const unverified = changes.filter(({ status, isCurrent }) => status === 'unverified' && isCurrent).length;
    if (unverified > 0) reasons.push(`新規か既存かを比較できない違反が${unverified}件あります。内容を確認し、ベースラインを更新してください`);
    if (comparison.newFailures.length > 0) {
        reasons.push(`ベースラインの作成後に解析できなくなったファイルが${comparison.newFailures.length}件あります: ${comparison.newFailures.slice(0, 5).join('、')}`);
    }
    return { status: reasons.length > 0 ? 'undetermined' : 'passed', reasons };
}
